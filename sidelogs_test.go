package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// swe-swe freezes a side chat's log when the ORIGINAL chat's log is committed
// (Ask aside phase 4), and re-opens it when the side chat is brought back
// again. Both go through the orchestrator endpoint, so they must never touch
// the agent's wait state -- the side agent may be blocked on send_message.

func newSideStream(t *testing.T) (*chatLogStream, string, []Event) {
	t.Helper()
	dir := t.TempDir()
	s, err := newChatLogStream(dir, "sess-side", "", "claude", "v1 (abc)", nil, time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("newChatLogStream: %v", err)
	}
	t.Cleanup(s.Close)
	history := []Event{{Type: "userMessage", Text: "side question", Timestamp: 1000}}
	s.HandleEvent(history[0])
	return s, dir, history
}

func TestOrchestratorChatlogCloseNamesAndFreezes(t *testing.T) {
	s, dir, history := newSideStream(t)
	out, err := orchestratorChatlogClose(s, "Why backoff", history, dir)
	if err != nil {
		t.Fatalf("close: %v", err)
	}
	var got struct {
		Paths []string `json:"paths"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("not JSON: %v (%s)", err, out)
	}
	if len(got.Paths) == 0 || got.Paths[0] != "2026-12-19-01-why-backoff.md" {
		t.Errorf("paths = %v, want the .md first, relative to cwd", got.Paths)
	}
	if !s.Status().Stopped {
		t.Error("log not frozen")
	}
	// Already titled: the title passed is ignored, never a rename.
	if _, err := orchestratorChatlogClose(s, "Something else", history, dir); err != nil {
		t.Errorf("second close with another title: %v (want the existing name kept)", err)
	}
	if !strings.HasSuffix(s.MDPath(), "why-backoff.md") {
		t.Errorf("renamed to %s", s.MDPath())
	}
}

func TestOrchestratorChatlogReopenBackfills(t *testing.T) {
	s, dir, history := newSideStream(t)
	if _, err := orchestratorChatlogClose(s, "Why backoff", history, dir); err != nil {
		t.Fatal(err)
	}
	frozen := Event{Type: "agentMessage", Text: "said while frozen", Timestamp: 2000}
	s.HandleEvent(frozen)
	history = append(history, frozen)

	out, err := orchestratorChatlogReopen(s, history)
	if err != nil || !strings.Contains(out, "reopened") {
		t.Fatalf("reopen: %q %v", out, err)
	}
	data, _ := os.ReadFile(filepath.Join(dir, "2026-12-19-01-why-backoff.md"))
	if !strings.Contains(string(data), "said while frozen") {
		t.Errorf("frozen-period message not backfilled:\n%s", data)
	}
	if s.Status().Stopped {
		t.Error("still frozen after reopen")
	}
	// Not frozen: nothing to do.
	if out, err := orchestratorChatlogReopen(s, history); err != nil || !strings.Contains(out, "not frozen") {
		t.Errorf("reopen of an open log: %q %v", out, err)
	}
}

// A discarded log stays discarded: Bring back must not resurrect it.
func TestOrchestratorChatlogReopenLeavesDiscarded(t *testing.T) {
	s, _, history := newSideStream(t)
	if err := s.Optout(); err != nil {
		t.Fatal(err)
	}
	out, err := orchestratorChatlogReopen(s, history)
	if err != nil || !strings.Contains(out, "discarded") {
		t.Errorf("reopen of a discarded log: %q %v", out, err)
	}
	if _, err := os.Stat(s.MDPath()); err == nil {
		t.Error("discarded .md came back")
	}
}

func TestOrchestratorChatlogDisabled(t *testing.T) {
	if _, err := orchestratorChatlogClose(nil, "x", nil, "/"); err == nil {
		t.Error("close with export off: want error")
	}
	if out, err := orchestratorChatlogReopen(nil, nil); err != nil || !strings.Contains(out, "not enabled") {
		t.Errorf("reopen with export off: %q %v", out, err)
	}
}
