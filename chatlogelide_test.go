package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func elideEvents(t *testing.T, events []Event, images map[string]string) (full, elided string) {
	t.Helper()
	full = renderChatMarkdown(events, chatExportMeta{Title: "T", Date: "2026-11-29", Index: "01"}, images)
	elided, err := elideChatLog(full, "/logs/x.md")
	if err != nil {
		t.Fatal(err)
	}
	return full, elided
}

// lineOf is the 1-based line of the first line equal to want.
func lineOf(t *testing.T, text, want string) int {
	t.Helper()
	for i, l := range strings.Split(text, "\n") {
		if l == want {
			return i + 1
		}
	}
	t.Fatalf("no line %q", want)
	return 0
}

func wantContains(t *testing.T, text string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(text, w) {
			t.Errorf("missing %q in:\n%s", w, text)
		}
	}
}

func TestElideKeepsUserCutsAgent(t *testing.T) {
	long := "START " + strings.Repeat("é", 400) + " which one, (a) or (b)?"
	user := "first\n\n**USER**\n\n**AGENT**\n> quoted\n" + strings.Repeat("u", 500)
	full, got := elideEvents(t, []Event{
		{Type: "userMessage", Text: user, Timestamp: 1000},
		{Type: "agentMessage", Text: "progress one", Timestamp: 2000},
		{Type: "agentMessage", Text: long, Timestamp: 3000, QuickReplies: []string{"Both", "two\nlines"}},
		{Type: "userMessage", Text: "Both", Timestamp: 4000},
		{Type: "verbalReply", Text: "spoken", Timestamp: 5000},
		{Type: "userMessage", Text: "go", Timestamp: 6000},
		{Type: "agentMessage", Text: "LAST " + long, Timestamp: 7000, QuickReplies: []string{"Commit"}},
		{Type: "userMessage", Text: "/clear-and-then carry on", Timestamp: 8000},
	}, nil)

	// A pasted turn marker stays inside the user's message.
	wantContains(t, got, blockquoteText(user), "\n> Both\n", "\n> go\n", "> /clear-and-then carry on\n",
		"[Quick replies]\n- Both\n- two\nlines\n", "which one, (a) or (b)?",
		fmt.Sprintf("USER (line %d):\n> first", lineOf(t, full, "**USER**")),
		"Full log: /logs/x.md")
	if n := strings.Count(got, "\nUSER (line "); n != 4 {
		t.Errorf("%d user turns, want 4", n)
	}
	// Two bubbles, one mark: from the first turn line to the last reply line.
	wantContains(t, got,
		fmt.Sprintf("[agent: lines %d-%d cut, ends with]", lineOf(t, full, "**AGENT**"), lineOf(t, full, "lines")))
	if strings.Contains(got, "progress one") {
		t.Error("earlier bubble of a run was kept")
	}
	wantContains(t, got, " whole]\n> spoken\n")
	// The last exchange is whole even though a user turn follows it.
	wantContains(t, got, "):\n> LAST START ")
	if strings.Count(got, "START") != 1 {
		t.Error("only the last exchange may keep its start")
	}
	if strings.Contains(got, "<small>took") || strings.Contains(got, "�") {
		t.Errorf("elapsed line or split rune leaked:\n%s", got)
	}
	// The queue is the only carrier of the instruction (double-answer bug).
	wantContains(t, got, "This is history only. What to do next comes from check_messages.")
	if strings.Contains(strings.ToLower(got), "instruction") {
		t.Error("the copy must not name an instruction")
	}
}

func TestElideAttachments(t *testing.T) {
	img := FileRef{Name: `a "b".png`, Path: "/u/a", Type: "image/png"}
	txt := FileRef{Name: "n.txt", Path: "/u/n", Type: "text/plain"}
	images := map[string]string{"/u/a": "./assets/a.png", "/u/n": "./assets/n.txt"}
	_, got := elideEvents(t, []Event{
		{Type: "userMessage", Text: "see", Files: []FileRef{img, txt}},
		{Type: "agentMessage", Files: []FileRef{img}},
		{Type: "userMessage", Text: "ok\n</div>", Files: nil},
		{Type: "agentMessage", Text: "done"},
	}, images)
	wantContains(t, got, "> see\n", "](/logs/assets/a.png)\n", "> [n.txt](/logs/assets/n.txt)\n",
		"cut, ends with]\n(attachments only)", "> ok\n> </div>\n")
	if strings.Contains(got, "<img") || strings.Contains(got, "<div") {
		t.Errorf("image markup kept:\n%s", got)
	}
}

func TestElideUnparseable(t *testing.T) {
	for _, md := range []string{"", "# notes\n\nhello\n", "**USER**\n\n> hi\n\n## Appendix\n", "| **USER** | hi |\n"} {
		if _, err := elideChatLog(md, "/x.md"); !errors.Is(err, errUnparseableChatLog) {
			t.Errorf("%q: err = %v", md, err)
		}
	}
}

func TestWriteElided(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	s, err := newChatLogStream(filepath.Join(t.TempDir(), "agent-chats"), "sess1", "", "claude", "v1", nil, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	s.HandleEvent(Event{Type: "userMessage", Text: "hi"})
	if got := s.WriteElided(); got != "" {
		t.Errorf("a short log was cut: %s", got)
	}
	for i := 0; i < 3; i++ {
		s.HandleEvent(Event{Type: "agentMessage", Text: strings.Repeat("word ", 500)})
		s.HandleEvent(Event{Type: "userMessage", Text: fmt.Sprintf("turn %d", i)})
	}
	// A symlink planted at the name is replaced, not written through.
	victim := filepath.Join(t.TempDir(), "victim")
	os.WriteFile(victim, []byte("keep"), 0644)
	dst := filepath.Join(tmp, "agent-chat-elided-sess1.md")
	if err := os.Symlink(victim, dst); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if got := s.WriteElided(); got != dst {
			t.Fatalf("path = %q, want %q", got, dst)
		}
	}
	if b, _ := os.ReadFile(victim); string(b) != "keep" {
		t.Error("wrote through the symlink")
	}
	fi, err := os.Lstat(dst)
	if err != nil || fi.Mode() != 0600 {
		t.Errorf("mode = %v, %v", fi.Mode(), err)
	}
	if ents, _ := os.ReadDir(tmp); len(ents) != 1 {
		t.Errorf("stray temp files: %v", ents)
	}
	b, _ := os.ReadFile(dst)
	wantContains(t, string(b), "> turn 2\n", "Full log: "+s.MDPath())

	if err := s.Optout(); err != nil {
		t.Fatal(err)
	}
	if got := s.WriteElided(); got != "" {
		t.Errorf("deleted log still gave %q", got)
	}
}
