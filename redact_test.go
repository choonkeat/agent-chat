package main

import (
	"encoding/base64"
	"encoding/json"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

// saveSecretViaPopup answers a request the way the pop-up does.
func saveSecretViaPopup(t *testing.T, name, value string) {
	t.Helper()
	r := secrets.request(name, "x")
	if w := postSecret(secretBody(r.ID, value), nil); w.Code != 200 {
		t.Fatalf("save: %d %s", w.Code, w.Body)
	}
}

// leaksIn names every place that still holds the secret, in any of the forms
// redaction covers.
func leaksIn(places map[string]string) []string {
	forms := []string{
		fakeSecret,
		base64.StdEncoding.EncodeToString([]byte(fakeSecret)),
		url.QueryEscape(fakeSecret),
	}
	var out []string
	for where, s := range places {
		for _, f := range forms {
			if strings.Contains(s, f) {
				out = append(out, where+" has "+f)
			}
		}
	}
	return out
}

func historyText(t *testing.T) string {
	t.Helper()
	j, err := json.Marshal(bus.History())
	if err != nil {
		t.Fatal(err)
	}
	// Undo JSON's escaping so the plain value is searchable.
	var events []Event
	json.Unmarshal(j, &events)
	var b strings.Builder
	for _, e := range events {
		b.WriteString(e.Text + "\n" + strings.Join(e.QuickReplies, "\n") + "\n")
		if e.AppCall != nil {
			b.WriteString(e.AppCall.Summary + "\n" + e.AppCall.Line + "\n" + string(e.AppCall.Arguments) + "\n")
		}
		if e.App != nil {
			b.WriteString(string(e.App.Arguments) + "\n" + string(e.App.Result) + "\n")
		}
	}
	return b.String()
}

// diskText reads the event log back through a fresh bus, as a restart does.
func diskText(t *testing.T, eventLog string) string {
	t.Helper()
	events, _, _ := loadEventLog(eventLog)
	var b strings.Builder
	for _, e := range events {
		b.WriteString(e.Text + "\n" + strings.Join(e.QuickReplies, "\n") + "\n")
		if e.AppCall != nil {
			b.WriteString(e.AppCall.Summary + "\n" + string(e.AppCall.Arguments) + "\n")
		}
	}
	return b.String()
}

// Once saved, a secret in any later message is shown as "[NAME hidden]":
// on screen, in the history and in the event log.
func TestRedactLaterMessages(t *testing.T) {
	eventLog, _ := withFreshSecrets(t)
	saveSecretViaPopup(t, "K", fakeSecret)
	b64 := base64.StdEncoding.EncodeToString([]byte(fakeSecret))
	bus.Publish(Event{Type: "agentMessage", Text: "raw " + fakeSecret + " b64 " + b64 + " url " + url.QueryEscape(fakeSecret), QuickReplies: []string{"use " + fakeSecret}})
	bus.ReceiveUserMessage("mine: "+fakeSecret, nil, "")
	bus.Publish(Event{Type: "mcpAppCall", AppCall: &McpAppCall{Tool: "t", Summary: "got " + fakeSecret, Line: fakeSecret, Arguments: json.RawMessage(`{"key":` + mustJSON(fakeSecret) + `}`)}})

	if leaks := leaksIn(map[string]string{"history": historyText(t), "event log": diskText(t, eventLog)}); len(leaks) > 0 {
		t.Fatal(leaks)
	}
	if h := historyText(t); strings.Count(h, "[K hidden]") < 7 {
		t.Errorf("want every copy replaced:\n%s", h)
	}
}

// The agent still gets what the user typed: only the record is redacted.
func TestRedactLeavesAgentCopy(t *testing.T) {
	withFreshSecrets(t)
	saveSecretViaPopup(t, "K", fakeSecret)
	bus.ReceiveUserMessage("mine: "+fakeSecret, nil, "")
	msgs := bus.DrainMessages()
	if len(msgs) != 1 || !strings.Contains(msgs[0].Text, fakeSecret) {
		t.Fatalf("agent copy changed: %+v", msgs)
	}
}

// A secret shorter than 8 characters would blank out ordinary words, so it is
// not hidden in the chat.
func TestRedactSkipsShortSecrets(t *testing.T) {
	withFreshSecrets(t)
	saveSecretViaPopup(t, "PIN", "admin1")
	bus.Publish(Event{Type: "agentMessage", Text: "user admin1"})
	if h := historyText(t); !strings.Contains(h, "user admin1") {
		t.Fatalf("short secret hidden: %s", h)
	}
}

// A secret already in the chat before it was saved is cleaned out of the
// history, the event log and the streamed chat log, open pages are told to
// reload, and the chat says to rotate it.
func TestRedactPastOnSave(t *testing.T) {
	eventLog, _ := withFreshSecrets(t)
	dir := t.TempDir()
	stream, err := newChatLogStream(dir, "sess-redact", "", "claude", "v1", nil, time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	oldStream := chatStream
	chatStream = stream
	t.Cleanup(func() { stream.Close(); chatStream = oldStream })
	sub := bus.Subscribe()
	go func() {
		for e := range sub {
			stream.HandleEvent(e)
		}
	}()
	t.Cleanup(func() { bus.Unsubscribe(sub); close(sub) })
	live := make(chan any, 16)
	bus.SubscribeTransient(live)

	bus.ReceiveUserMessage("here it is:\n"+fakeSecret, nil, "")
	bus.Publish(Event{Type: "agentMessage", Text: "thanks"})
	waitFor(t, func() bool { b, _ := os.ReadFile(stream.MDPath()); return strings.Contains(string(b), "thanks") })
	if b, _ := os.ReadFile(stream.MDPath()); !strings.Contains(string(b), fakeSecret) {
		t.Fatal("setup: the chat log should hold the secret before Save")
	}

	saveSecretViaPopup(t, "K", fakeSecret)

	md, _ := os.ReadFile(stream.MDPath())
	if leaks := leaksIn(map[string]string{"history": historyText(t), "event log": diskText(t, eventLog), "chat log": string(md)}); len(leaks) > 0 {
		t.Fatal(leaks)
	}
	// The "K provided" line was on its way to the chat log during the rewrite:
	// it must appear once, not twice.
	waitFor(t, func() bool { b, _ := os.ReadFile(stream.MDPath()); return strings.Contains(string(b), "rotate") })
	time.Sleep(50 * time.Millisecond)
	md, _ = os.ReadFile(stream.MDPath())
	if n := strings.Count(string(md), "K provided"); n != 1 {
		t.Errorf("%d copies of the provided line:\n%s", n, md)
	}
	if !strings.Contains(string(md), "[K hidden]") || !strings.Contains(string(md), "thanks") {
		t.Errorf("chat log lost content:\n%s", md)
	}
	if !strings.Contains(historyText(t), "rotate") {
		t.Errorf("chat does not say to rotate it:\n%s", historyText(t))
	}
	reload := false
	for len(live) > 0 {
		if m, ok := (<-live).(map[string]any); ok && m["type"] == "historyRedacted" {
			reload = true
		}
	}
	if !reload {
		t.Error("open pages were not told to reload")
	}

	// The chat log keeps streaming after the rewrite.
	bus.Publish(Event{Type: "agentMessage", Text: "after the rewrite"})
	waitFor(t, func() bool {
		b, _ := os.ReadFile(stream.MDPath())
		return strings.Contains(string(b), "after the rewrite")
	})
	// And a restart reads the cleaned log.
	b2, err := NewEventBusWithLog(eventLog)
	if err != nil {
		t.Fatal(err)
	}
	defer b2.Close()
	for _, e := range b2.History() {
		if strings.Contains(e.Text, fakeSecret) {
			t.Fatalf("restart restored the secret: %q", e.Text)
		}
	}
}

// Nothing to clean: no reload, no rotate note.
func TestRedactPastNothingFound(t *testing.T) {
	withFreshSecrets(t)
	live := make(chan any, 16)
	bus.SubscribeTransient(live)
	bus.Publish(Event{Type: "agentMessage", Text: "hello"})
	saveSecretViaPopup(t, "K", fakeSecret)
	for len(live) > 0 {
		if m, ok := (<-live).(map[string]any); ok && m["type"] == "historyRedacted" {
			t.Fatal("reload sent with nothing to clean")
		}
	}
	if strings.Contains(historyText(t), "rotate") {
		t.Error("rotate note with nothing found")
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if ok() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timed out")
}

// An event still on its way to the chat log when the file is rewritten is
// already in the rewrite: it must not be added a second time, and a copy
// published before the secret was saved is hidden on the way in.
func TestChatLogRewriteSkipsEventsInFlight(t *testing.T) {
	withFreshSecrets(t)
	stream, err := newChatLogStream(t.TempDir(), "sess-flight", "", "claude", "v1", nil, time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	inFlight := Event{Type: "agentMessage", Seq: 2, Text: "late " + fakeSecret, Timestamp: 2000}
	saveSecretViaPopup(t, "K", fakeSecret)
	redacted, _ := secrets.redactEvent(inFlight)
	if err := stream.Rewrite([]Event{{Type: "userMessage", Seq: 1, Text: "hi", Timestamp: 1000}, redacted}); err != nil {
		t.Fatal(err)
	}
	stream.HandleEvent(inFlight)
	stream.HandleEvent(Event{Type: "agentMessage", Seq: 3, Text: "next " + fakeSecret, Timestamp: 3000})
	md, _ := os.ReadFile(stream.MDPath())
	if n := strings.Count(string(md), "late "); n != 1 {
		t.Errorf("%d copies of the in-flight event:\n%s", n, md)
	}
	if strings.Contains(string(md), fakeSecret) || !strings.Contains(string(md), "next [K hidden]") {
		t.Errorf("chat log:\n%s", md)
	}
}
