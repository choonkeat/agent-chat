package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// profileRoom serves one chat that any number of pages can join.
func profileRoom(t *testing.T) (join func(key string) *profilePage) {
	t.Helper()
	old := bus
	bus = NewEventBus()
	srv := httptest.NewServer(http.HandlerFunc(handleWebSocket))
	t.Cleanup(func() { srv.Close(); bus = old })
	return func(key string) *profilePage {
		t.Helper()
		hdr := http.Header{}
		if key != "" {
			hdr.Set(senderKeyHeader, key)
		}
		c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), hdr)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		p := &profilePage{t: t, c: c}
		p.until("historyEnd")
		p.until("secretPending") // the page now gets broadcasts
		return p
	}
}

type profilePage struct {
	t    *testing.T
	c    *websocket.Conn
	seen []map[string]any
}

func (p *profilePage) send(frame string) {
	p.t.Helper()
	if err := p.c.WriteMessage(websocket.TextMessage, []byte(frame)); err != nil {
		p.t.Fatal(err)
	}
}

// until reads up to the next frame of a type, noting all it passes.
func (p *profilePage) until(typ string) map[string]any {
	p.t.Helper()
	p.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		_, b, err := p.c.ReadMessage()
		if err != nil {
			p.t.Fatalf("waiting for %s: %v", typ, err)
		}
		var m map[string]any
		json.Unmarshal(b, &m)
		p.seen = append(p.seen, m)
		if m["type"] == typ {
			return m
		}
	}
}

func (p *profilePage) saw(typ string) bool {
	for _, m := range p.seen {
		if m["type"] == typ {
			return true
		}
	}
	return false
}

func TestSoloChatKeepsNamesOut(t *testing.T) {
	ben := profileRoom(t)("")
	ben.send(`{"type":"profile","id":"b1","name":"Ben","icon":"#0f766e"}`)
	ben.send(`{"type":"typing","on":true}`)
	ben.send(`{"type":"message","text":"hi"}`)
	m := ben.until("userMessage")
	if m["from"] != nil || m["from_id"] != "b1" {
		t.Errorf("message: %v", m)
	}
	if !ben.saw("profile") || ben.saw("typing") || ben.saw("shared") {
		t.Errorf("saw %v", ben.seen)
	}
	if got := labelled(bus.DrainMessages(), saidVerb); got != "User said: hi" {
		t.Errorf("the agent receives %q", got)
	}
}

func TestSharedChatNamesEveryone(t *testing.T) {
	join := profileRoom(t)
	ben := join("")
	ben.send(`{"type":"profile","id":"b1","name":"Ben","icon":"#0f766e"}`)
	ann := join("k1")
	if ann.seen[0]["shared"] != true || ann.seen[0]["teammate"] != true {
		t.Errorf("Ann's handshake: %v", ann.seen[0])
	}
	ben.until("shared")
	ann.send(`{"type":"sender","key":"k1","name":"Office"}`)
	ann.send(`{"type":"profile","id":"a1","name":"Ann"}`)
	ann.send(`{"type":"message","text":"one"}`)
	who := ben.until("profile")["profile"].(map[string]any)
	if who["name"] != "Ann" || who["machine"] != "Office" {
		t.Errorf("Ann's profile: %v", who)
	}
	if m := ben.until("userMessage"); m["from"] != "Ann" || m["from_id"] != "a1" {
		t.Errorf("Ann's message: %v", m)
	}
	ben.send(`{"type":"message","text":"two"}`)
	ann.until("userMessage")
	if m := ann.until("userMessage"); m["from"] != "Ben" {
		t.Errorf("Ben's message: %v", m)
	}
	if got := labelled(bus.DrainMessages(), saidVerb); got != "Another user, Ann, said: one\n\nUser said: two" {
		t.Errorf("the agent receives %q", got)
	}
}

func TestProfileIsPublishedOnlyWhenItChanges(t *testing.T) {
	ben := profileRoom(t)("")
	for _, f := range []string{
		`{"type":"profile","id":"b1","name":"Ben"}`, `{"type":"message","text":"1"}`, `{"type":"message","text":"2"}`,
		`{"type":"profile","id":"b1","name":"Benny"}`, `{"type":"message","text":"3"}`,
		`{"type":"profile","id":"","name":"Nobody"}`, `{"type":"message","text":"4"}`,
	} {
		ben.send(f)
	}
	for i := 0; i < 4; i++ {
		ben.until("userMessage")
	}
	var names []string
	for _, e := range bus.History() {
		if e.Type == "profile" {
			names = append(names, e.Profile.Name)
		}
	}
	if strings.Join(names, ",") != "Ben,Benny" {
		t.Errorf("published %v", names)
	}
}

func TestTyping(t *testing.T) {
	join := profileRoom(t)
	ben, ann := join(""), join("k1")
	ann.send(`{"type":"sender","key":"k1","name":"Office"}`)
	ann.send(`{"type":"typing","on":true}`)
	m := ben.until("typing")
	if who := m["who"].(map[string]any); m["on"] != true || who["name"] != "Office" {
		t.Errorf("without a username: %v", m)
	}
	ann.send(`{"type":"typing","on":false}`)
	ben.until("typing")
	ann.send(`{"type":"profile","id":"a1","name":"Ann"}`)
	ann.send(`{"type":"typing","on":true}`)
	if who := ben.until("typing")["who"].(map[string]any); who["name"] != "Ann" || who["id"] != "a1" || who["machine"] != "Office" {
		t.Errorf("who: %v", who)
	}
	ann.c.Close()
	if m := ben.until("typing"); m["on"] != false {
		t.Errorf("after leaving: %v", m)
	}
	if n := len(bus.History()); n != 0 {
		t.Errorf("typing was logged: %d events", n)
	}
}

func TestARenameIsALineOfItsOwn(t *testing.T) {
	join := profileRoom(t)
	ben, ann := join(""), join("k")
	ann.send(`{"type":"sender","key":"k","name":"Office"}`)
	ann.send(`{"type":"profile","id":"a1","name":"User4821"}`)
	ann.send(`{"type":"profile","id":"a1","name":"User4822"}`) // has written nothing yet
	ann.send(`{"type":"message","text":"hi"}`)
	if m := ben.until("profile"); m["was"] != nil || m["profile"].(map[string]any)["name"] != "User4822" {
		t.Errorf("first: %v", m)
	}
	ann.send(`{"type":"profile","id":"a1","name":"User4822","icon":"#0f766e"}`)
	if m := ben.until("profile"); m["was"] != nil {
		t.Errorf("a new icon shows a line: %v", m)
	}
	ann.send(`{"type":"profile","id":"a1","name":"A_n","icon":"#0f766e"}`)
	if m := ben.until("profile"); m["was"] != "User4822" { // at once, without a message
		t.Errorf("rename: %v", m)
	}
	var st renderState
	h := bus.History()
	got := ""
	for _, e := range h {
		got += renderChatBubble(e, &st, nil)
	}
	if want := "<small>from User4822</small><br>\n**USER**\n\n> hi\n\n<small>User4822 is now A&#95;n</small><br>\n\n"; got != want {
		t.Errorf("log: %q", got)
	}
}

func TestARenameAloneIsNotShown(t *testing.T) {
	join := profileRoom(t)
	ben := join("")
	ben.send(`{"type":"profile","id":"b1","name":"User1"}`)
	ben.send(`{"type":"message","text":"hi"}`)
	ben.until("profile")
	ben.send(`{"type":"profile","id":"b1","name":"Ben"}`)
	if m := ben.until("profile"); m["was"] != nil {
		t.Errorf("shown in a chat of one: %v", m)
	}
}

func TestProfilesSurviveARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "events.jsonl")
	b, err := NewEventBusWithLog(path)
	if err != nil {
		t.Fatal(err)
	}
	ann := ChatProfile{ID: "a1", Name: "Ann", Machine: "Office"}
	b.PublishProfile(ann)
	b.ReceiveUserCommand(by{name: "Ann", id: "a1", sender: senderTeammate}, "", "hi", nil, "")
	b.Close()
	if b, err = NewEventBusWithLog(path); err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	if !b.Shared() {
		t.Error("forgot that the chat is shared")
	}
	b.PublishProfile(ann)
	if n := len(b.History()); n != 2 {
		t.Errorf("published an unchanged profile again: %d events", n)
	}
}

func TestCleanProfile(t *testing.T) {
	photo := "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString([]byte("x"))
	for in, want := range map[string]string{
		"#0f766e": "#0f766e", "\U0001F98A": "\U0001F98A", photo: photo,
		"red": "red", "#12": "", "data:image/svg+xml;base64,eA==": "", "data:image/png;base64,\"><b>": "",
		"<b>": "", strings.Repeat("x", 17): "", "data:image/png;base64," + strings.Repeat("A", maxProfileIcon): "",
	} {
		if p, ok := cleanProfile("a", "Ann", in); !ok || p.Icon != want {
			t.Errorf("%.40q: %.40q, %v", in, p.Icon, ok)
		}
	}
	for _, id := range []string{"", "a b", strings.Repeat("a", 65)} {
		if _, ok := cleanProfile(id, "Ann", ""); ok {
			t.Errorf("id %q accepted", id)
		}
	}
	if _, ok := cleanProfile("a", " \n ", ""); ok {
		t.Error("empty name accepted")
	}
	if p, _ := cleanProfile("a", strings.Repeat("n", 60)+"]", ""); len(p.Name) != maxProfileName {
		t.Errorf("name: %q", p.Name)
	}
}

func TestChatAgent(t *testing.T) {
	for in, want := range map[string]string{"": "claude", "codex": "codex", "x\ny z": "xy-z"} {
		t.Setenv(agentEnvKey, in)
		if got := chatAgent(); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}
