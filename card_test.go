package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A "card" is something an embedder (swe-swe) posts into this chat for the
// USER, not for the agent: Bring back drops one into the original chat when a
// side conversation reports back. It is not a user message, so it never goes
// to the agent's queue; the user reads it and sends the summary themselves.

func sampleCard() Card {
	return Card{
		Kind:         "bringBack",
		ChildSession: "child-uuid",
		ChildURL:     "/session/child-uuid?assistant=claude&session=chat",
		LogPath:      "agent-chats/2026-12/17-02-why-backoff.md",
		Quote:        "> - **Retry** the request with `backoff`",
		MessageCount: 6,
		Summary:      "Backoff avoids hammering a struggling server.\nA fixed delay is fine for one retry.",
	}
}

func TestPostCardPublishesCardEvent(t *testing.T) {
	bus := NewEventBus()
	if err := postCard(bus, sampleCard()); err != nil {
		t.Fatalf("postCard: %v", err)
	}
	events := bus.EventsSince(0)
	if len(events) != 1 {
		t.Fatalf("events = %d, want 1", len(events))
	}
	e := events[0]
	if e.Type != "card" || e.Card == nil || *e.Card != sampleCard() {
		t.Errorf("event = %+v card=%+v", e, e.Card)
	}
	if e.Timestamp == 0 {
		t.Error("card event has no timestamp")
	}
	// Not for the agent: nothing is queued for check_messages.
	if bus.HasActiveWait() {
		t.Error("posting a card must not touch the agent's wait state")
	}
	for _, ev := range events {
		if ev.Type == "userMessage" {
			t.Errorf("a card must not become a user message: %+v", ev)
		}
	}
}

// Cards are part of the record: a reload (or a restarted agent-chat) shows
// them again.
func TestPostCardPersists(t *testing.T) {
	logPath := filepath.Join(t.TempDir(), "events.jsonl")
	bus, err := NewEventBusWithLog(logPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := postCard(bus, sampleCard()); err != nil {
		t.Fatal(err)
	}
	reloaded, err := NewEventBusWithLog(logPath)
	if err != nil {
		t.Fatal(err)
	}
	var found *Card
	for _, e := range reloaded.EventsSince(0) {
		if e.Type == "card" {
			found = e.Card
		}
	}
	if found == nil || *found != sampleCard() {
		t.Errorf("card not replayed from the event log, got %+v", found)
	}
}

func TestPostCardRejectsIncompleteCards(t *testing.T) {
	bus := NewEventBus()
	for name, mutate := range map[string]func(*Card){
		"unknown kind":  func(c *Card) { c.Kind = "other" },
		"no child url":  func(c *Card) { c.ChildURL = "" },
		"blank summary": func(c *Card) { c.Summary = "  \n" },
	} {
		c := sampleCard()
		mutate(&c)
		if err := postCard(bus, c); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
	if n := len(bus.EventsSince(0)); n != 0 {
		t.Errorf("rejected cards must publish nothing, got %d events", n)
	}
}

// The md chat log carries the card, with the side log's path: that is how a
// later commit of THIS log finds the side logs it links (Phase 4).
func TestCardChatLogBlock(t *testing.T) {
	st := &renderState{}
	got := renderChatBubble(Event{Type: "card", Timestamp: 5000, Card: ptrCard(sampleCard())}, st, nil)
	for _, want := range []string{
		"**SIDE CONVERSATION**",
		"[side session](/session/child-uuid?assistant=claude&session=chat)",
		"agent-chats/2026-12/17-02-why-backoff.md",
		"6 messages",
		"> - **Retry** the request with `backoff`",
		"Backoff avoids hammering a struggling server.",
		"A fixed delay is fine for one retry.",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("chat-log block missing %q:\n%s", want, got)
		}
	}
	if renderChatBubble(Event{Type: "card"}, &renderState{}, nil) != "" {
		t.Error("a card event without a card should render nothing")
	}
}

// The streaming export writes cards as they arrive.
func TestChatLogStreamWritesCards(t *testing.T) {
	dir := t.TempDir()
	s, err := newChatLogStream(dir, "sess-uuid-card", "", "claude", "v1 (abc)", nil, time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	s.HandleEvent(Event{Type: "userMessage", Text: "hello", Timestamp: 1000, Seq: 1})
	s.HandleEvent(Event{Type: "card", Timestamp: 2000, Seq: 2, Card: ptrCard(sampleCard())})
	got, err := os.ReadFile(s.MDPath())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(got), "**SIDE CONVERSATION**") || !strings.Contains(string(got), "17-02-why-backoff.md") {
		t.Errorf("streamed md has no card block:\n%s", got)
	}
}

func ptrCard(c Card) *Card { return &c }
