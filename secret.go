package main

// Secrets the user types into a pop-up in the chat page.
//
// The agent calls request_secret with a name and a reason. The browser shows
// the pop-up and POSTs the value to /api/secret, apart from chat messages.
// The value lives only in this process's memory, until it exits: it is never
// published on the event bus, so it cannot reach the chat history, the event
// log, the chat log export or an agent's tool result. `agent-chat with-secret`
// (withsecret.go) fetches it to run one command with it.
//
// This prevents accidental leaks. It does not stop an agent that sets out to
// read the value: the agent runs as the same user and can run with-secret.
//
// Saved values are also hidden in the chat's record (redact.go).

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/google/uuid"
)

const (
	secretPath = "/api/secret"
	// Linux caps one environment string at 128 KiB; stay well inside it.
	secretMaxBytes  = 64 << 10
	secretMaxReason = 500
)

var secretNameRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)

func validSecretName(name string) bool { return secretNameRe.MatchString(name) }

// secretRequest is one pop-up waiting for the user. Only the exported fields
// are sent to browsers.
type secretRequest struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Reason string `json:"reason"`

	done    chan struct{} // closed once answered
	saved   bool          // valid after done is closed
	waiters int
}

type secretStore struct {
	mu      sync.Mutex
	values  map[string]string
	pending []*secretRequest
	// redactor hides the saved values in what the bus publishes (redact.go).
	redactor atomic.Pointer[strings.Replacer]
}

func newSecretStore() *secretStore {
	return &secretStore{values: map[string]string{}}
}

// secrets is this process's store.
var secrets = newSecretStore()

var errSecretGone = errors.New("this request was already answered")

// request returns the pending request for name, adding it if there is none, so
// an agent that asks again after a dropped call gets the pop-up already shown.
func (s *secretStore) request(name, reason string) *secretRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, r := range s.pending {
		if r.Name == name {
			r.Reason = reason
			r.waiters++
			return r
		}
	}
	r := &secretRequest{ID: uuid.New().String(), Name: name, Reason: reason, done: make(chan struct{}), waiters: 1}
	s.pending = append(s.pending, r)
	return r
}

// wait blocks until r is answered. A cancelled ctx leaves the pop-up up: the
// user may be halfway through typing.
func (s *secretStore) wait(ctx context.Context, r *secretRequest) (saved bool, err error) {
	defer func() {
		s.mu.Lock()
		r.waiters--
		s.mu.Unlock()
	}()
	select {
	case <-r.done:
		return r.saved, nil
	case <-ctx.Done():
		return false, ctx.Err()
	}
}

// answer resolves request id: value saves, nil cancels. heard reports whether
// a tool call was still waiting for it.
func (s *secretStore) answer(id string, value *string) (name string, heard bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, r := range s.pending {
		if r.ID != id {
			continue
		}
		s.pending = append(s.pending[:i:i], s.pending[i+1:]...)
		if value != nil {
			s.values[r.Name] = *value
			s.rebuildRedactor()
			r.saved = true
		}
		close(r.done)
		return r.Name, r.waiters > 0, nil
	}
	return "", false, errSecretGone
}

func (s *secretStore) get(name string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.values[name]
	return v, ok
}

// names lists what is saved, never the values.
func (s *secretStore) names() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, 0, len(s.values))
	for n := range s.values {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// pendingMessage is the WebSocket message listing every open request. Sent
// whole each time, so a browser that missed one catches up on the next.
func (s *secretStore) pendingMessage() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	list := make([]secretRequest, 0, len(s.pending))
	for _, r := range s.pending {
		list = append(list, secretRequest{ID: r.ID, Name: r.Name, Reason: r.Reason})
	}
	return map[string]any{"type": "secretPending", "requests": list}
}

// cleanSecret drops the stray line ending a paste often brings. A multi-line
// secret (a key file) keeps its own.
func cleanSecret(v string) string {
	v = strings.ReplaceAll(v, "\r\n", "\n")
	trimmed := strings.TrimRight(v, "\n")
	if strings.Contains(trimmed, "\n") {
		return v
	}
	return trimmed
}

// handleSecret is the pop-up's POST: {id, value} saves, {id, cancel:true}
// cancels. Error texts must never include the request body.
func handleSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	if !mcpAppFromChatPage(w, r, true) {
		return
	}
	var b struct {
		ID     string `json:"id"`
		Value  string `json:"value"`
		Cancel bool   `json:"cancel"`
	}
	// JSON escaping can grow the value up to 6x.
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 6*secretMaxBytes+4096)).Decode(&b) != nil {
		http.Error(w, "unreadable or too large", http.StatusBadRequest)
		return
	}
	var value *string
	if !b.Cancel {
		v := cleanSecret(b.Value)
		if strings.Trim(v, "\n") == "" || len(v) > secretMaxBytes || strings.Contains(v, "\x00") {
			http.Error(w, "the secret is empty, too large, or contains a zero byte", http.StatusBadRequest)
			return
		}
		value = &v
	}
	name, heard, err := secrets.answer(b.ID, value)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	outcome := name + " cancelled"
	if value != nil {
		outcome = name + " provided"
	}
	bus.Publish(Event{Type: "agentMessage", Text: outcome})
	if value != nil {
		hidePastCopies(name)
	}
	if !heard {
		bus.AddAgentNote("The call that asked for it had ended, but the user has now answered the pop-up: " + outcome + ".")
	}
	bus.PublishTransient(secrets.pendingMessage())
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
