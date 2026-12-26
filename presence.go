package main

// presence.go -- "Ann joined" and "Ann left", for the teammates in a shared
// chat, on the page and in the chat log. The agent is not told.
//
// The log decides what to say. Somebody who opens the chat has "joined", unless
// the log already has them in it. Somebody without a connection for leftAfter
// has "left", so a short dropout says nothing. A restart reads the same log and
// needs no rule of its own: whoever was in the chat has leftAfter to come back.
//
// A person is a profile id, or the same name on the same machine: one person's
// laptop and phone. People on the session's own machine are left out, because a
// shared chat stays shared and their visits would fill it.

import (
	"log"
	"os"
	"sync"
	"time"
)

const (
	eventJoined = "joined"
	eventLeft   = "left"
)

// leftAfterEnvKey shortens the wait for the E2E tests ("2s").
const leftAfterEnvKey = "AGENT_CHAT_LEFT_AFTER"

var leftAfter = leftAfterFromEnv(os.Getenv(leftAfterEnvKey))

func leftAfterFromEnv(s string) time.Duration {
	const normal = 5 * time.Minute
	if s == "" {
		return normal
	}
	d, err := time.ParseDuration(s)
	if err != nil || d <= 0 {
		log.Printf("%s=%q is not a duration like 5m; using %s", leftAfterEnvKey, s, normal)
		return normal
	}
	return d
}

// presence is the teammates the log has mentioned.
type presence struct {
	mu     sync.Mutex
	people []*attendee
}

type attendee struct {
	who   ChatProfile // as last seen, without the icon
	ids   map[string]bool
	in    bool // what the log says
	conns int
	gone  time.Time // when the last connection closed
}

// find returns nil for somebody the log has not mentioned.
func (p *presence) find(who ChatProfile) *attendee {
	for _, a := range p.people {
		if a.ids[who.ID] {
			return a
		}
	}
	for _, a := range p.people {
		if a.who.Name == who.Name && a.who.Machine == who.Machine {
			return a
		}
	}
	return nil
}

func (p *presence) add() *attendee {
	a := &attendee{ids: map[string]bool{}}
	p.people = append(p.people, a)
	return a
}

func (a *attendee) update(who ChatProfile) {
	who.Icon = ""
	a.who = who
	if who.ID != "" {
		a.ids[who.ID] = true
	}
}

// arrive counts a connection in, once it is known whose it is. Later calls keep
// the name up to date.
func (s *wsSender) arrive() {
	if s.key == "" {
		return
	}
	who := s.current()
	if who.Name == "" {
		who.Name = s.name // a page that has no username
	}
	if who.Name == "" {
		return
	}
	bus.PublishProfile(s.current())
	p := &bus.presence
	p.mu.Lock()
	defer p.mu.Unlock()
	if s.attendee == nil {
		if s.attendee = p.find(who); s.attendee == nil {
			s.attendee = p.add()
		}
		s.attendee.conns++
	}
	a := s.attendee
	a.update(who)
	if !a.in {
		a.in = true
		bus.publishPresence(eventJoined, a)
	}
}

// depart counts the connection out again.
func (s *wsSender) depart() {
	if s.attendee == nil {
		return
	}
	p := &bus.presence
	p.mu.Lock()
	defer p.mu.Unlock()
	if s.attendee.conns--; s.attendee.conns == 0 {
		bus.awaitReturn(s.attendee)
	}
}

// awaitReturn says that a has left, unless they are back in time. The caller
// holds presence.mu.
func (eb *EventBus) awaitReturn(a *attendee) {
	gone := time.Now()
	a.gone = gone
	time.AfterFunc(leftAfter, func() {
		eb.presence.mu.Lock()
		defer eb.presence.mu.Unlock()
		// A later departure has a wait of its own.
		if a.in && a.conns == 0 && a.gone.Equal(gone) {
			a.in = false
			eb.publishPresence(eventLeft, a)
		}
	})
}

func (eb *EventBus) publishPresence(typ string, a *attendee) {
	who := a.who
	eb.Publish(Event{Type: typ, Profile: &who})
}

// restorePresence picks up where a restarted chat left off.
func (eb *EventBus) restorePresence(events []Event) {
	p := &eb.presence
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, e := range events {
		if e.Profile == nil {
			continue
		}
		a := p.find(*e.Profile)
		switch e.Type {
		case eventJoined, eventLeft:
			if a == nil {
				a = p.add()
			}
			a.in = e.Type == eventJoined
			eb.shared.Store(true)
		case "profile": // a new name, or the same person's second device
			if a == nil {
				continue
			}
		default:
			continue
		}
		a.update(*e.Profile)
	}
	for _, a := range p.people {
		if a.in {
			eb.awaitReturn(a)
		}
	}
}
