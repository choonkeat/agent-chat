package main

// profile.go -- who wrote a message, in a chat that several people share.
//
// swe-swe's page hands the chat page the person's username and icon, and the
// chat page sends them on as {"type":"profile",...}. They are what the person
// says they are: nothing here proves a name. The machine a connection comes
// from is still the server's word alone (sender.go).
//
// A chat counts as shared once a teammate's machine has connected to it, or its
// log holds a message with a name. Only then do names reach the chat log and
// the agent. The recording always keeps the writer's id, so a page can put
// names to messages written before the first teammate came.

import (
	"encoding/base64"
	"os"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	maxProfileID   = 64
	maxProfileName = 40
	maxProfileIcon = 24 << 10
	maxEmojiRunes  = 16
)

// ChatProfile is one person in the chat. Machine is empty for the machine the
// session runs on.
type ChatProfile struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Icon    string `json:"icon,omitempty"` // "#rrggbb", an emoji, or a small data:image
	Machine string `json:"machine,omitempty"`
}

var (
	profileIDRe    = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	profileColorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	profilePhotoRe = regexp.MustCompile(`^data:image/(?:png|jpeg|webp);base64,`)
)

// cleanProfile returns ok=false for a profile that cannot be used. An icon it
// does not like is dropped; the page then draws the name's first letter.
func cleanProfile(id, name, icon string) (ChatProfile, bool) {
	name = cleanSender(name)
	if r := []rune(name); len(r) > maxProfileName {
		name = string(r[:maxProfileName])
	}
	if name == "" || len(id) > maxProfileID || !profileIDRe.MatchString(id) {
		return ChatProfile{}, false
	}
	return ChatProfile{ID: id, Name: name, Icon: cleanIcon(icon)}, true
}

func cleanIcon(icon string) string {
	switch {
	case len(icon) > maxProfileIcon || !utf8.ValidString(icon):
		return ""
	case profileColorRe.MatchString(icon):
		return icon
	case strings.HasPrefix(icon, "data:"):
		head := profilePhotoRe.FindString(icon)
		if head == "" {
			return ""
		}
		if _, err := base64.StdEncoding.DecodeString(icon[len(head):]); err != nil {
			return ""
		}
		return icon
	case utf8.RuneCountInString(icon) > maxEmojiRunes || strings.ContainsAny(icon, "<>&\"' \t\r\n#"):
		return ""
	}
	return icon
}

// agentEnvKey names the agent of this chat ("codex", "gemini", ...). swe-swe
// sets it.
const agentEnvKey = "AGENT_CHAT_AGENT"

// chatAgent is the agent named at the top of the chat log.
func chatAgent() string {
	if a := strings.Join(strings.Fields(cleanSender(os.Getenv(agentEnvKey))), "-"); a != "" {
		return a
	}
	return "claude"
}

// by is who a message is from: the name shown with it, and the person's id. A
// session has its own name and address instead.
type by struct {
	name, id             string
	sender               string // label.go
	session, sessionName string
}

// sign puts the writer on a userMessage event.
func (b by) sign(e Event) Event {
	e.From, e.FromID, e.Sender = b.name, b.id, b.sender
	e.FromSession, e.SessionName = b.session, b.sessionName
	return e
}

// author is what a message from this connection is signed with.
func (s *wsSender) author() by {
	b := by{name: s.name, id: s.profile.ID}
	if s.profile.ID != "" {
		b.name = s.profile.Name
	}
	if !bus.Shared() {
		b.name = ""
	}
	if s.key != "" {
		b.sender = senderTeammate
	}
	return b
}

// current is the connection's profile with the machine it is on.
func (s *wsSender) current() ChatProfile {
	p := s.profile
	p.Machine = s.name
	return p
}

// typing is broadcast to every page, and never logged. A page leaves out its
// own.
func (s *wsSender) typing(on bool) {
	if on == s.isTyping && !on {
		return
	}
	if on && !bus.Shared() {
		return
	}
	who := s.current()
	who.Icon = ""
	if who.ID == "" {
		if s.name == "" {
			return // nobody we could name
		}
		who.Name = s.name
	}
	s.isTyping = on
	bus.PublishTransient(map[string]any{"type": "typing", "on": on, "who": who})
}

// Shared reports whether more than this machine takes part in the chat.
func (eb *EventBus) Shared() bool { return eb.shared.Load() }

// SetShared marks the chat as shared for good and tells every open page.
func (eb *EventBus) SetShared() {
	if eb.shared.CompareAndSwap(false, true) {
		eb.PublishTransient(map[string]any{"type": "shared"})
	}
}

// PublishProfile records a person ahead of their message: the first time, and
// again whenever their name, icon or machine changed.
func (eb *EventBus) PublishProfile(p ChatProfile) {
	if p.ID == "" {
		return
	}
	eb.profileMu.Lock()
	defer eb.profileMu.Unlock()
	old := eb.profiles[p.ID]
	if old == p {
		return
	}
	if eb.profiles == nil {
		eb.profiles = map[string]ChatProfile{}
	}
	eb.profiles[p.ID] = p
	e := Event{Type: "profile", Profile: &p}
	if old.Name != p.Name && eb.Shared() {
		e.Was = old.Name
	}
	eb.Publish(e)
}

// UpdateProfile is PublishProfile for somebody the log already knows: a teammate
// who has joined (presence.go), or anybody who has written here.
func (eb *EventBus) UpdateProfile(p ChatProfile) {
	eb.profileMu.Lock()
	_, known := eb.profiles[p.ID]
	eb.profileMu.Unlock()
	if known {
		eb.PublishProfile(p)
	}
}

// restoreProfiles picks up where a restarted chat left off.
func (eb *EventBus) restoreProfiles(events []Event) {
	for _, e := range events {
		if e.Type == "profile" && e.Profile != nil {
			if eb.profiles == nil {
				eb.profiles = map[string]ChatProfile{}
			}
			eb.profiles[e.Profile.ID] = *e.Profile
		}
		if e.From != "" {
			eb.shared.Store(true)
		}
	}
}
