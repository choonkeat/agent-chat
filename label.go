package main

// label.go -- telling the agent who each message is from.
//
//	User said: ...                      the person on the session's own machine
//	Another user, Ann, said: ...        a teammate, on another machine
//	Another agent session wrote this (mybox/1234, reply via send_chat_message): ...
//
// The label comes before the message and is written here, not in the rules
// template: a rules file of the user's own must not lose it. swe-swe's Stop
// hook finds the start of a turn by these words, so keep them.

import (
	"regexp"
	"strings"
)

// Who a message is from, in Event.Sender and UserMessage.Sender. Empty is the
// user. A connection without swe-swe's sender key counts as the user's.
const (
	senderTeammate = "teammate"
	senderSession  = "session"
)

const (
	voicePrefix = "\U0001f3a4 "
	saidVerb    = "said"
)

// isVoice: a session cannot speak, and must not switch the chat to voice.
func (m UserMessage) isVoice() bool {
	return m.Sender != senderSession && strings.HasPrefix(m.Text, voicePrefix)
}

const maxAddress = 200

var notInAddress = regexp.MustCompile(`[^A-Za-z0-9._/-]+`)

// sessionSender signs a message pushed by swe-swe's server. No name and no
// address means the user's own words, e.g. from the homepage.
func sessionSender(name, address string) by {
	if name == "" && address == "" {
		return by{}
	}
	address = notInAddress.ReplaceAllString(address, "")
	if len(address) > maxAddress {
		address = address[:maxAddress]
	}
	if name = cleanSender(name); name == "" {
		name = address
	}
	if name == "" {
		name = "Another session"
	}
	return by{sender: senderSession, session: address, sessionName: name}
}

// loggedSender is Event.Sender, worked out for a message that was saved before
// there was one. Those with a name were all written by people: a teammate's
// profile has a machine, and a name without a profile is a machine's.
func loggedSender(e Event, machines map[string]string) string {
	if e.Sender == "" && e.From != "" && (e.FromID == "" || machines[e.FromID] != "") {
		return senderTeammate
	}
	return e.Sender
}

// notInLabel ends a label or a part of it, so a name cannot hold it.
var notInLabel = regexp.MustCompile(`[\s:：,()]+`)

// label is what comes before a message. verb is "responded" for the user's
// answer to a waiting send_message; nobody else's message is that answer.
func (m UserMessage) label(verb string) string {
	switch m.Sender {
	case senderTeammate:
		if name := strings.TrimSpace(notInLabel.ReplaceAllString(m.From, " ")); name != "" {
			return "Another user, " + name + ", said:"
		}
		return "Another user said:"
	case senderSession:
		if m.FromSession != "" {
			return "Another agent session wrote this (" + m.FromSession + ", reply via send_chat_message):"
		}
		return "Another agent session wrote this:"
	}
	return userLabel(verb)
}

func userLabel(verb string) string { return "User " + verb + ":" }

// labelled lays out a batch. Messages from one sender share a label; with
// several senders, every message has its own.
func labelled(msgs []UserMessage, verb string) string {
	oneSender := true
	for _, m := range msgs {
		oneSender = oneSender && m.label(verb) == msgs[0].label(verb)
	}
	var parts []string
	if oneSender {
		parts = []string{msgs[0].label(verb) + " " + formatWords(msgs)}
	} else {
		for _, m := range msgs {
			parts = append(parts, m.label(verb)+" "+formatWords([]UserMessage{m}))
		}
	}
	return withNotesAndStyle(msgs, strings.Join(parts, "\n\n"))
}

// executeLine is the line after a batch. "This IS the user's message" is only
// for a batch that is all the user's. The others have blocks of their own, so a
// rules file from before them cannot claim a teammate's words for the user.
func executeLine(msgs []UserMessage, verb, form string) string {
	users := 0
	for _, m := range msgs {
		if m.Sender == "" {
			users++
		}
	}
	if users == len(msgs) {
		return execTemplate("execute-not-echo"+form, nil)
	}
	return execTemplate("execute-not-echo-others"+form, othersData{Mixed: users > 0, UserLabel: userLabel(verb)})
}
