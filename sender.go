package main

// sender.go -- whose machine a message came from, in a chat that swe-swe shares
// with other machines through its team portal.
//
// Only the server in front of agent-chat can say it. swe-swe opens the /ws
// connection of a teammate's browser itself and gives it a key in a header,
// which a browser can neither set on a WebSocket nor see. It then names the
// machine with {"type":"sender","key":...,"name":...} before the first message
// and again whenever the machine is renamed. The same frame from a browser has
// no valid key and is ignored, as is a name inside a message.

import (
	"crypto/subtle"
	"net/http"
	"strings"
	"unicode"
)

// senderKeyHeader is set by swe-swe's server on a teammate's /ws connection.
const senderKeyHeader = "X-Swe-Swe-Sender-Key"

const maxSenderLen = 80

// wsSender is the sender of one /ws connection. No name means the machine the
// session runs on, or a swe-swe that does not say. A username from the page
// (profile.go) is shown in place of the machine's name.
type wsSender struct {
	key, name string
	profile   ChatProfile // what the page says (profile.go)
	isTyping  bool
	attendee  *attendee // presence.go
}

func newWSSender(r *http.Request) *wsSender {
	return &wsSender{key: r.Header.Get(senderKeyHeader)}
}

func (s *wsSender) set(key, name string) {
	if s.key != "" && subtle.ConstantTimeCompare([]byte(key), []byte(s.key)) == 1 {
		s.name = cleanSender(name)
	}
}

// cleanSender keeps a name on one line, free of invisible characters, and
// unable to close the brackets it is shown to the agent in.
func cleanSender(name string) string {
	name = strings.TrimSpace(strings.Map(func(r rune) rune {
		switch {
		case r == '[':
			return '('
		case r == ']':
			return ')'
		case !unicode.IsPrint(r):
			return -1
		}
		return r
	}, name))
	if r := []rune(name); len(r) > maxSenderLen {
		name = string(r[:maxSenderLen])
	}
	return name
}
