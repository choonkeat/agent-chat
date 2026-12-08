package main

// Saved secrets are hidden in the chat's record: every event published on the
// bus has each saved value replaced with "[NAME hidden]" before it is shown,
// kept in the history, written to the event log or streamed to the chat log.
// Saving a secret also cleans copies already there (redactPast), for a value
// the user pasted into the chat before the agent asked for it.
//
// Covered forms: the value, each line of a multi-line value (8+ characters),
// and its base64 and URL encodings. Not covered: other changed forms, files
// and images, tool pages' own HTML, and secrets under 8 characters, which
// would blank out ordinary words. Messages queued for the agent keep what the
// user typed; only the record is redacted.

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// redactMinLen: shorter secrets are not hidden in the chat.
const redactMinLen = 8

// redactPairs lists find/replace pairs for every saved secret long enough to
// hide, longest first so a longer form wins over a shorter one inside it.
func redactPairs(values map[string]string) []string {
	type pair struct{ find, show string }
	var pairs []pair
	seen := map[string]bool{}
	for name, v := range values {
		if len(strings.TrimSpace(v)) < redactMinLen {
			continue
		}
		show := "[" + name + " hidden]"
		add := func(s string) {
			if len(strings.TrimSpace(s)) >= redactMinLen && !seen[s] {
				seen[s] = true
				pairs = append(pairs, pair{s, show})
			}
		}
		for _, p := range maskPatterns(name, v) {
			add(string(p.find))
		}
		t := strings.TrimRight(v, "\n")
		for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
			add(enc.EncodeToString([]byte(t)))
		}
		add(url.QueryEscape(t))
		add(url.PathEscape(t))
	}
	sort.SliceStable(pairs, func(i, j int) bool {
		if len(pairs[i].find) != len(pairs[j].find) {
			return len(pairs[i].find) > len(pairs[j].find)
		}
		return pairs[i].find < pairs[j].find
	})
	out := make([]string, 0, 2*len(pairs))
	for _, p := range pairs {
		out = append(out, p.find, p.show)
	}
	return out
}

// rebuildRedactor refreshes the replacer after a save. Caller holds s.mu.
func (s *secretStore) rebuildRedactor() {
	pairs := redactPairs(s.values)
	if len(pairs) == 0 {
		s.redactor.Store(nil)
		return
	}
	s.redactor.Store(strings.NewReplacer(pairs...))
}

// redactText hides saved secrets in one string.
func (s *secretStore) redactText(t string) string {
	r := s.redactor.Load()
	if r == nil || t == "" {
		return t
	}
	return r.Replace(t)
}

// redactEvent returns e with saved secrets hidden, and whether anything
// changed. e's slices and pointers are never modified in place.
func (s *secretStore) redactEvent(e Event) (Event, bool) {
	if s.redactor.Load() == nil {
		return e, false
	}
	changed := false
	str := func(t string) string {
		r := s.redactText(t)
		if r != t {
			changed = true
		}
		return r
	}
	raw := func(m json.RawMessage) json.RawMessage {
		r, ok := s.redactJSON(m)
		if ok {
			changed = true
		}
		return r
	}
	e.Text = str(e.Text)
	if len(e.QuickReplies) > 0 {
		qr := make([]string, len(e.QuickReplies))
		for i, q := range e.QuickReplies {
			qr[i] = str(q)
		}
		e.QuickReplies = qr
	}
	if e.App != nil {
		a := *e.App
		a.Arguments, a.Result = raw(a.Arguments), raw(a.Result)
		e.App = &a
	}
	if e.AppCall != nil {
		c := *e.AppCall
		c.Arguments = raw(c.Arguments)
		c.Summary, c.Line = str(c.Summary), str(c.Line)
		e.AppCall = &c
	}
	return e, changed
}

// redactJSON hides secrets in the strings of a JSON value. The original bytes
// come back untouched when nothing matched.
func (s *secretStore) redactJSON(m json.RawMessage) (json.RawMessage, bool) {
	if len(m) == 0 {
		return m, false
	}
	d := json.NewDecoder(bytes.NewReader(m))
	d.UseNumber()
	var v any
	if d.Decode(&v) != nil {
		return m, false
	}
	changed := false
	var walk func(any) any
	walk = func(v any) any {
		switch x := v.(type) {
		case string:
			r := s.redactText(x)
			if r != x {
				changed = true
			}
			return r
		case []any:
			for i := range x {
				x[i] = walk(x[i])
			}
		case map[string]any:
			for k := range x {
				x[k] = walk(x[k])
			}
		}
		return v
	}
	v = walk(v)
	if !changed {
		return m, false
	}
	out, err := json.Marshal(v)
	if err != nil {
		return m, false
	}
	return out, true
}

// redactPast hides saved secrets in everything published before they were
// saved: the in-memory history, then the event log on disk (rewritten in
// place). Returns how many events changed.
func (eb *EventBus) redactPast(redact func(Event) (Event, bool)) int {
	n := 0
	eb.mu.Lock()
	for i, e := range eb.eventLog {
		if r, ok := redact(e); ok {
			eb.eventLog[i] = r
			n++
		}
	}
	eb.mu.Unlock()
	if n > 0 {
		if err := eb.redactLogFile(redact); err != nil {
			log.Printf("agent-chat: hiding a secret in the event log: %v", err)
		}
	}
	return n
}

// redactLogFile rewrites the JSONL log with redact applied to each event.
// Writes wait meanwhile, so no event is lost between the read and the swap.
func (eb *EventBus) redactLogFile(redact func(Event) (Event, bool)) error {
	eb.logMu.Lock()
	defer eb.logMu.Unlock()
	if eb.logFile == nil {
		return nil
	}
	path := eb.logFile.Name()
	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	fi, err := in.Stat()
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".redact-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // a no-op once renamed
	w := bufio.NewWriter(tmp)
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 0, 64*1024), 64*1024*1024)
	for sc.Scan() {
		line := sc.Bytes()
		var ev Event
		if json.Unmarshal(line, &ev) == nil {
			if r, ok := redact(ev); ok {
				if b, err := json.Marshal(r); err == nil {
					line = b
				}
			}
		}
		w.Write(line)
		w.WriteByte('\n')
	}
	if err := sc.Err(); err != nil {
		tmp.Close()
		return err
	}
	if err := w.Flush(); err != nil {
		tmp.Close()
		return err
	}
	tmp.Chmod(fi.Mode().Perm())
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	tmp.Close()
	if err := os.Rename(tmp.Name(), path); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		return fmt.Errorf("reopen: %w", err)
	}
	eb.logFile.Close()
	eb.logFile = f
	return nil
}

// Rewrite rebuilds the chat log file from history (already redacted), under
// its current name, and keeps streaming to it if it was. A deleted log
// (chatlog_optout) is left alone.
func (s *chatLogStream) Rewrite(history []Event) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.optedOut || s.mdPath == "" {
		return nil
	}
	if _, err := os.Stat(s.mdPath); err != nil {
		return nil
	}
	var st renderState
	var b strings.Builder
	b.WriteString(renderChatMarkdown(nil, s.meta, nil))
	var last int64
	for _, e := range history {
		b.WriteString(renderChatBubble(e, &st, s.imageMap))
		if e.Seq > last {
			last = e.Seq
		}
	}
	tmp := s.mdPath + ".redact"
	if err := os.WriteFile(tmp, []byte(b.String()), 0644); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, s.mdPath); err != nil {
		os.Remove(tmp)
		return err
	}
	if s.f != nil {
		f, err := os.OpenFile(s.mdPath, os.O_WRONLY|os.O_APPEND, 0644)
		if err != nil {
			return err
		}
		s.f.Close()
		s.f = f
	}
	s.st = st
	s.lastSeq = last
	return nil
}

// hidePastCopies runs after a secret is saved: it cleans earlier copies and,
// if there were any, reloads open pages and tells the user to rotate it.
func hidePastCopies(name string) {
	n := bus.redactPast(secrets.redactEvent)
	if n == 0 {
		return
	}
	if chatStream != nil {
		if err := chatStream.Rewrite(bus.History()); err != nil {
			log.Printf("agent-chat: hiding a secret in the chat log: %v", err)
		}
	}
	bus.PublishTransient(map[string]any{"type": "historyRedacted"})
	word := "message"
	if n > 1 {
		word = "messages"
	}
	bus.Publish(Event{Type: "agentMessage", Text: fmt.Sprintf(
		"%s was already in %d earlier chat %s. It is now hidden there and in this chat's saved logs. Copies already committed, downloaded or exported are not changed, so rotate this secret if any exist.",
		name, n, word)})
}
