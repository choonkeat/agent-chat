package main

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func setLeftAfter(t *testing.T, d time.Duration) {
	old := leftAfter
	leftAfter = d
	t.Cleanup(func() { leftAfter = old })
}

// peopleLines is the chat log's lines about people, in order.
func peopleLines(b *EventBus) string {
	var st renderState
	var out []string
	for _, e := range b.History() {
		switch e.Type {
		case "profile", eventJoined, eventLeft:
			if s := renderChatBubble(e, &st, nil); s != "" {
				out = append(out, strings.TrimSuffix(strings.TrimPrefix(s, "<small>"), "</small><br>\n\n"))
			}
		}
	}
	return strings.Join(out, ", ")
}

func wantLines(t *testing.T, b *EventBus, want string) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if peopleLines(b) == want {
			return
		}
	}
	t.Fatalf("got %q, want %q", peopleLines(b), want)
}

// conns waits until n teammates' pages are counted in.
func waitConns(t *testing.T, n int) {
	t.Helper()
	got := -1
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		got = 0
		bus.presence.mu.Lock()
		for _, a := range bus.presence.people {
			got += a.conns
		}
		bus.presence.mu.Unlock()
		if got == n {
			return
		}
	}
	t.Fatalf("%d connections, want %d", got, n)
}

func TestJoinedAndLeft(t *testing.T) {
	setLeftAfter(t, 300*time.Millisecond)
	join := profileRoom(t)
	ben := join("")
	ben.send(`{"type":"profile","id":"b1","name":"Ben"}`)
	visit := func(id string) *profilePage {
		p := join("k")
		p.send(`{"type":"sender","key":"k","name":"Office"}`)
		p.send(`{"type":"profile","id":"` + id + `","name":"Ann"}`)
		return p
	}
	ann := visit("a1")
	if m := ben.until("joined"); m["profile"].(map[string]any)["name"] != "Ann" {
		t.Errorf("joined: %v", m)
	}
	phone := visit("a2") // the same person
	waitConns(t, 2)
	ann.c.Close()
	waitConns(t, 1)
	time.Sleep(2 * leftAfter)
	wantLines(t, bus, "Ann joined")
	phone.c.Close()
	waitConns(t, 0)
	ann = visit("a1") // back before the chat said she left
	waitConns(t, 1)
	time.Sleep(2 * leftAfter)
	wantLines(t, bus, "Ann joined")
	ann.c.Close()
	wantLines(t, bus, "Ann joined, Ann left")
	visit("a2")
	wantLines(t, bus, "Ann joined, Ann left, Ann joined")
	if got := bus.DrainMessages(); len(got) != 0 {
		t.Errorf("the agent receives %v", got)
	}
	if bus.HasHistory() {
		t.Error("people coming and going count as a conversation")
	}
}

func TestLeftUsesTheNewestName(t *testing.T) {
	setLeftAfter(t, 50*time.Millisecond)
	ann := profileRoom(t)("k")
	ann.send(`{"type":"sender","key":"k","name":"Office"}`)
	ann.send(`{"type":"typing","on":true}`) // a page without a username
	ann.until("joined")
	ann.send(`{"type":"profile","id":"a1","name":"User1"}`)
	ann.send(`{"type":"profile","id":"a1","name":"Ann"}`)
	wantLines(t, bus, "Office joined, User1 is now Ann")
	ann.c.Close()
	wantLines(t, bus, "Office joined, User1 is now Ann, Ann left")
}

func TestPresenceSurvivesARestart(t *testing.T) {
	setLeftAfter(t, 300*time.Millisecond)
	path := filepath.Join(t.TempDir(), "events.jsonl")
	old := bus
	t.Cleanup(func() { bus = old })
	start := func() {
		b, err := NewEventBusWithLog(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { b.Close() })
		bus = b
	}
	arrive := func(id, name string) *wsSender {
		s := &wsSender{key: "k", name: "Office", profile: ChatProfile{ID: id, Name: name}}
		s.arrive()
		return s
	}
	start()
	arrive("a1", "Ann")
	arrive("a2", "Ann") // her phone
	arrive("c1", "Cat")
	arrive("d1", "Dan")
	start()
	arrive("a2", "Ann")
	arrive("d1", "Daniel") // the same person by another name
	wantLines(t, bus, "Ann joined, Cat joined, Dan joined, Dan is now Daniel, Cat left")
	time.Sleep(2 * leftAfter)
	arrive("c1", "Cat")
	wantLines(t, bus, "Ann joined, Cat joined, Dan joined, Dan is now Daniel, Cat left, Cat joined")
}

func TestLeftAfterFromEnv(t *testing.T) {
	for in, want := range map[string]time.Duration{"": 5 * time.Minute, "2s": 2 * time.Second, "x": 5 * time.Minute, "-1s": 5 * time.Minute} {
		if got := leftAfterFromEnv(in); got != want {
			t.Errorf("%q: %s", in, got)
		}
	}
}
