package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

// FileRef describes an uploaded file.
type FileRef struct {
	Name string `json:"name"`           // original filename
	Path string `json:"path"`           // absolute server path
	URL  string `json:"url"`            // relative URL for browser to fetch thumbnail
	Size int64  `json:"size"`           // bytes
	Type string `json:"type,omitempty"` // MIME type
}

// UserMessage is a text message with optional file attachments from the browser.
// ID is assigned when the message enters the system (via ReceiveUserMessage) and
// is echoed back on the matching userMessagesConsumed event so the browser can
// flip the bubble's "pending" state once the agent has actually drained it.
type UserMessage struct {
	ID    string    `json:"id,omitempty"`
	Text  string    `json:"text"`
	Files []FileRef `json:"files,omitempty"`
	// Template, when non-empty, is a per-message wrapper the browser attached
	// from its localStorage "message style" setting. It only affects what the
	// agent sees (applied in FormatMessages) — the displayed bubble always
	// shows the raw Text. A "{{message}}" placeholder is substituted with the
	// message; if absent, the template is prepended as a preamble.
	Template string `json:"template,omitempty"`
	// Notes are things that happened in the chat since the agent last heard
	// from the user, e.g. a tool page running a tool (step 2 of MCP Apps).
	// They ride with the next delivered batch, on its first message.
	Notes []string `json:"notes,omitempty"`
	// From names who wrote it, in a shared chat (profile.go).
	From string `json:"from,omitempty"`
	// Sender says who that is to the agent: "" for the user (label.go).
	Sender string `json:"sender,omitempty"`
	// FromSession is the address of the agent session that wrote it, if one did.
	FromSession string `json:"from_session,omitempty"`
}

// Event represents a chat event sent to browser clients.
//
// For userMessage events, ID is the message's unique ID (so the browser can
// tag the bubble). For userMessagesConsumed events, IDs lists the message IDs
// the agent has just drained from the queue (or that the server consumed
// inline via the permission/ack paths) — that is a HAND-OVER, not a receipt.
// For userMessagesRead events, IDs lists the messages a later agent-chat tool
// call has proven actually reached the agent; only then does the browser render
// the bubble as read.
type Event struct {
	Type         string    `json:"type"`          // "agentMessage", "userMessage", "userMessagesConsumed", "userMessagesRead"
	Seq          int64     `json:"seq"`           // monotonic sequence number
	ID           string    `json:"id,omitempty"`  // userMessage: the message's unique ID
	IDs          []string  `json:"ids,omitempty"` // userMessagesConsumed / userMessagesRead: which IDs
	Text         string    `json:"text,omitempty"`
	QuickReplies []string  `json:"quick_replies,omitempty"`
	Files        []FileRef `json:"files,omitempty"`
	Timestamp    int64     `json:"ts,omitempty"` // Unix milliseconds
	// From, on a userMessage in a shared chat, names who wrote it, as they were
	// called at the time (profile.go).
	From string `json:"from,omitempty"`
	// FromID is the writer's ChatProfile.ID, shared or not.
	FromID string `json:"from_id,omitempty"`
	// Sender, on a userMessage, is "" for the user, senderTeammate or
	// senderSession. A session has its address and name in the two fields after
	// it, not in From: From marks the chat as shared between people.
	Sender      string `json:"sender,omitempty"`
	FromSession string `json:"from_session,omitempty"`
	SessionName string `json:"session_name,omitempty"`
	// Profile is the person a "profile" event introduces, or who a "joined" or
	// "left" event is about (presence.go).
	Profile *ChatProfile `json:"profile,omitempty"`
	// Was, on a "profile" event in a shared chat, is the name the person had
	// until now. Only then does the event show, as "Was is now Name".
	Was string `json:"was,omitempty"`

	// AgentToolSeq + AgentToolName stamp events with the per-tool ordinal of
	// the MCP call that produced them, so consumers (e.g. swe-swe-server's
	// /api/fork resolver) can locate the matching tool_use/function_call in
	// the agent's own .jsonl without resorting to text correlation.
	//
	// For "agentMessage" events: the Nth call to AgentToolName that emitted
	// this bubble (send_message, send_progress, send_verbal_reply, etc.).
	// For "userMessagesConsumed" events: the Nth check_messages call that
	// drained the listed IDs.
	// Zero / empty means "unstamped" -- legacy events or server-side ack
	// paths that didn't originate from an MCP tool call.
	AgentToolSeq  int64  `json:"agent_tool_seq,omitempty"`
	AgentToolName string `json:"agent_tool_name,omitempty"`

	// FilePaths lists the workspace files and directories Text names, so the
	// browser can turn a bare `client-dist/app.js` into a Files-pane link
	// without being able to stat anything itself. Filled in on the copy the
	// bus keeps and broadcasts (see annotateFilePaths) and deliberately never
	// written to the JSONL — it is a rendering aid, not part of the record.
	FilePaths []FilePath `json:"file_paths,omitempty"`

	// App is the tool page of an "mcpApp" event (see mcpapp.go).
	App *McpApp `json:"app,omitempty"`
	// AppCall is a page's tool run of an "mcpAppCall" event (mcpappcall.go).
	AppCall *McpAppCall `json:"appCall,omitempty"`
}

// ExportResult carries the bytes a browser POSTed back for an export request,
// or an error string if the browser reported failure.
type ExportResult struct {
	HTML  []byte
	Error string
}

// ExportHandle is returned by CreateExport. Read from Ch to wait for the
// browser to POST the rendered HTML back to /api/export.
type ExportHandle struct {
	Token string
	Ch    chan ExportResult
}

// EventBus fans out events to WebSocket subscribers, carries the user-message
// queue, and maintains an in-memory event log for browser reconnect.
type EventBus struct {
	shared    atomic.Bool // see profile.go
	presence  presence    // see presence.go
	profileMu sync.Mutex
	profiles  map[string]ChatProfile // last published, by id (guarded by profileMu)

	notesMu sync.Mutex
	notes   []string // waiting for the next delivery to the agent (AddAgentNote)

	mu               sync.RWMutex
	subscribers      map[chan Event]struct{}
	eventLog         []Event  // session event log for reconnect replay
	nextSeq          int64    // next sequence number (guarded by mu)
	lastQuickReplies []string // last quick_replies sent to browser (nil = agent working)

	exportMu       sync.Mutex
	pendingExports map[string]chan ExportResult // export token -> channel

	transientMu   sync.RWMutex
	transientSubs map[chan any]struct{} // per-connection writeCh sinks for non-logged broadcasts

	msgQueue  chan UserMessage // queued user messages from browser
	lastVoice bool             // whether the last consumed user message was voice

	// limbo retains the last batch of user messages handed to the agent whose
	// receipt no later MCP call has confirmed. A blocking send_message can be
	// orphaned by the harness (e.g. Claude Code's 30-min stdio idle abort,
	// which sends NO notifications/cancelled), so a delivered batch may have
	// gone to a dead request ID; check_messages redelivers limbo instead of
	// letting the reply vanish. Every new delivery overwrites (supersedes) it.
	limboMu sync.Mutex
	limbo   []UserMessage

	// unprovenIDs are message IDs handed to the agent (userMessagesConsumed
	// published) with no proof they actually arrived. Breaking out of a
	// blocking send_message client-side leaves a zombie waiter that still
	// drains the queue, so a hand-over alone must not render as "read". The
	// agent's next agent-chat tool call IS the proof (ProveDelivery), which
	// promotes them with userMessagesRead. Deliberately separate from limbo:
	// send_message/send_verbal_reply skip AckLimbo (they may be a recap after
	// a lost delivery) but they DO prove the previous delivery.
	unprovenMu  sync.Mutex
	unprovenIDs []string

	// activeWait is the cancel handle of the current blocking wait. The
	// harness serializes agent-chat calls, so a NEW call arriving proves any
	// still-blocked previous call is dead client-side; cancelling it stops
	// the zombie from stealing a user reply it can no longer deliver.
	waitMu     sync.Mutex
	activeWait *waitHandle

	logFile *os.File   // optional JSONL event log on disk
	logMu   sync.Mutex // guards logFile writes
}

// NewEventBus creates a new EventBus.
func NewEventBus() *EventBus {
	return &EventBus{
		subscribers:    make(map[chan Event]struct{}),
		pendingExports: make(map[string]chan ExportResult),
		transientSubs:  make(map[chan any]struct{}),
		msgQueue:       make(chan UserMessage, 256),
	}
}

// NewEventBusWithLog creates an EventBus that also appends events to a JSONL file.
// If the file already exists, its events are loaded into memory so browsers get
// full history across server restarts.
func NewEventBusWithLog(path string) (*EventBus, error) {
	// Load existing events from the log file.
	events, maxSeq, lastQR := loadEventLog(path)

	// Resume MCP tool-call counters from whatever the on-disk events already
	// stamped so post-restart events keep counting from where they left off.
	// Without this, the first post-restart send_message would re-stamp 1 and
	// collide with the existing #1 in the agent's .jsonl.
	SeedToolCounters(events)

	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return nil, err
	}
	eb := &EventBus{
		subscribers:      make(map[chan Event]struct{}),
		pendingExports:   make(map[string]chan ExportResult),
		transientSubs:    make(map[chan any]struct{}),
		msgQueue:         make(chan UserMessage, 256),
		logFile:          f,
		eventLog:         events,
		nextSeq:          maxSeq,
		lastQuickReplies: lastQR,
	}
	eb.restoreProfiles(events)
	eb.restorePresence(events)
	// Re-enqueue messages that were still pending when the server stopped. The
	// event log survives a restart but the in-memory queue does not, so without
	// this a pending userMessage becomes a "ghost" bubble: the browser replays it
	// from the log as still-pending, yet it's absent from the queue, so the agent
	// can never drain it and an "unsend" (Delete) finds nothing in the queue to
	// remove and so never publishes userMessageDeleted — the bubble reappears on
	// every reload. Rehydrating restores the queue so pending truly means pending.
	for _, m := range pendingUserMessages(events) {
		select {
		case eb.msgQueue <- m:
		default:
		}
	}
	// Hand-overs recorded in the restored log are NOT carried forward as
	// unproven: a restart says nothing about whether the agent received them,
	// and the first post-restart tool call would otherwise emit receipts for
	// long-settled bubbles.
	eb.clearUnproven()
	return eb, nil
}

// pendingUserMessages scans a restored event log and returns the user messages
// that are still pending — broadcast (userMessage) but neither consumed
// (userMessagesConsumed) nor withdrawn (userMessageDeleted). Order is preserved
// so the rehydrated queue matches the order the browser replays pending bubbles.
// Messages without an ID (legacy LogUserMessage path) are skipped: they can be
// neither consumed-by-id nor unsent, so they never render as pending bubbles.
func pendingUserMessages(events []Event) []UserMessage {
	consumed := make(map[string]bool)
	deleted := make(map[string]bool)
	for _, e := range events {
		switch e.Type {
		case "userMessagesConsumed":
			for _, id := range e.IDs {
				consumed[id] = true
			}
		case "userMessageDeleted":
			if e.ID != "" {
				deleted[e.ID] = true
			}
		}
	}
	var pending []UserMessage
	machines := make(map[string]string) // by profile id
	for _, e := range events {
		if e.Type == "profile" && e.Profile != nil {
			machines[e.Profile.ID] = e.Profile.Machine
		}
		if e.Type != "userMessage" || e.ID == "" {
			continue
		}
		if consumed[e.ID] || deleted[e.ID] {
			continue
		}
		pending = append(pending, UserMessage{ID: e.ID, Text: e.Text, Files: e.Files,
			From: e.From, Sender: loggedSender(e, machines), FromSession: e.FromSession})
	}
	return pending
}

// loadEventLog reads a JSONL event log file and returns the parsed events,
// the highest sequence number found, and the reconstructed lastQuickReplies.
func loadEventLog(path string) ([]Event, int64, []string) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, nil
	}
	defer f.Close()

	var events []Event
	var maxSeq int64
	var lastQR []string
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		var ev Event
		if err := json.Unmarshal(scanner.Bytes(), &ev); err != nil {
			continue // skip malformed lines
		}
		events = append(events, ev)
		if ev.Seq > maxSeq {
			maxSeq = ev.Seq
		}
		// Reconstruct lastQuickReplies state.
		if len(ev.QuickReplies) > 0 {
			lastQR = ev.QuickReplies
		}
		if ev.Type == "userMessage" {
			lastQR = nil
		}
	}
	return events, maxSeq, lastQR
}

// writeToLog marshals an event to JSON and appends it to the log file.
func (eb *EventBus) writeToLog(event Event) {
	eb.logMu.Lock()
	defer eb.logMu.Unlock()
	if eb.logFile == nil {
		return
	}
	data, err := json.Marshal(event)
	if err != nil {
		return
	}
	data = append(data, '\n')
	eb.logFile.Write(data)
	eb.logFile.Sync()
}

// Close flushes and closes the log file.
func (eb *EventBus) Close() {
	eb.logMu.Lock()
	defer eb.logMu.Unlock()
	if eb.logFile != nil {
		eb.logFile.Sync()
		eb.logFile.Close()
		eb.logFile = nil
	}
}

// PushMessage queues a user message from the browser. The ID will be assigned
// automatically; callers that need to broadcast the userMessage event with the
// matching ID should use ReceiveUserMessage instead.
func (eb *EventBus) PushMessage(text string, files []FileRef) {
	eb.pushUserMessage(UserMessage{ID: uuid.New().String(), Text: text, Files: files})
}

// pushUserMessage enqueues a pre-built UserMessage (used by ReceiveUserMessage,
// which generates the ID up front so the broadcast and the queue carry the
// same ID).
func (eb *EventBus) pushUserMessage(msg UserMessage) {
	if msg.ID == "" {
		msg.ID = uuid.New().String()
	}
	select {
	case eb.msgQueue <- msg:
	default:
		// queue full, drop oldest
		select {
		case <-eb.msgQueue:
		default:
		}
		eb.msgQueue <- msg
	}
}

// ReceiveUserMessage is the canonical entry point for a user-originated
// message: it publishes the userMessage event first (so every browser sees the
// bubble before any consumption signal) and then queues the message for the
// agent. The returned ID is the same one carried by the userMessage event and
// the eventual userMessagesConsumed event.
func (eb *EventBus) ReceiveUserMessage(text string, files []FileRef, template string) string {
	return eb.ReceiveUserCommand(by{}, "", text, files, template)
}

// ReceiveUserCommand is ReceiveUserMessage for a `/clear-and-then …` or
// `/compact-and-then …`. The broadcast — and so the bubble and the chat log —
// carries the command as typed, the evidence a log read months later needs to
// show that the agent was reset here and how; the queued copy is the
// instruction alone, because an agent handed "/clear-and-then fix it" would
// wonder what to do with the first word. An empty command is an ordinary
// message. from is who wrote it, if known.
func (eb *EventBus) ReceiveUserCommand(from by, command, text string, files []FileRef, template string) string {
	shown := command
	if shown != "" && text != "" {
		shown += " "
	}
	shown += text
	id := uuid.New().String()
	// The broadcast event carries the raw text only — the browser bubble must
	// show what the user actually typed. The template rides on the queued
	// UserMessage so it wraps the text only when the agent drains it.
	eb.Publish(from.sign(Event{Type: "userMessage", ID: id, Text: shown, Files: files}))
	eb.pushUserMessage(UserMessage{ID: id, Text: text, Files: files, Template: template,
		From: from.name, Sender: from.sender, FromSession: from.session})
	return id
}

// PublishConsumedUserMessage is for paths where the server itself consumes a
// message without ever putting it in the agent queue (the permission-prompt
// interceptor and the ack-reply path). It broadcasts the userMessage event,
// then immediately broadcasts userMessagesConsumed for the same ID so the
// browser never shows a stuck "pending" bubble.
// The server reading the message IS the receipt here (no agent round-trip can
// confirm it later), so it also broadcasts userMessagesRead — otherwise these
// bubbles would sit at "handed over, unacknowledged" forever.
func (eb *EventBus) PublishConsumedUserMessage(from by, text string, files []FileRef) string {
	id := uuid.New().String()
	eb.Publish(from.sign(Event{Type: "userMessage", ID: id, Text: text, Files: files}))
	eb.Publish(Event{Type: "userMessagesConsumed", IDs: []string{id}})
	eb.Publish(Event{Type: "userMessagesRead", IDs: []string{id}})
	return id
}

// publishConsumed fans out a userMessagesConsumed event for the given message
// IDs. No-op when the slice is empty. toolName + toolSeq stamp the event with
// the MCP call that caused the drain (so /api/fork can map a userMessage
// bubble back to the agent-side tool_use). Pass empty/zero for unstamped
// (server-acked) drains.
func (eb *EventBus) publishConsumed(msgs []UserMessage, toolName string, toolSeq int64) {
	if len(msgs) == 0 {
		return
	}
	ids := make([]string, 0, len(msgs))
	for _, m := range msgs {
		if m.ID != "" {
			ids = append(ids, m.ID)
		}
	}
	if len(ids) == 0 {
		return
	}
	eb.Publish(Event{
		Type:          "userMessagesConsumed",
		IDs:           ids,
		AgentToolName: toolName,
		AgentToolSeq:  toolSeq,
	})
	// Handed over, not proven read. The agent's next agent-chat call promotes
	// these via ProveDelivery; until then the browser shows them as delivered
	// but unacknowledged, with the interrupt escape hatch still attached.
	eb.unprovenMu.Lock()
	eb.unprovenIDs = append(eb.unprovenIDs, ids...)
	eb.unprovenMu.Unlock()
}

// ProveDelivery promotes every handed-over-but-unproven message to "read" by
// broadcasting userMessagesRead. Called at the top of every agent-chat tool
// handler: the call itself is the proof that the agent is alive on this channel
// and therefore that the previous hand-over reached it. No-op when nothing is
// awaiting proof.
func (eb *EventBus) ProveDelivery() {
	eb.unprovenMu.Lock()
	ids := eb.unprovenIDs
	eb.unprovenIDs = nil
	eb.unprovenMu.Unlock()
	if len(ids) == 0 {
		return
	}
	eb.Publish(Event{Type: "userMessagesRead", IDs: ids})
}

// clearUnproven drops the unproven set without publishing. Used on startup
// rehydration: a restart is not evidence of a live disconnect, and hand-overs
// restored from the log must not produce receipts for historic bubbles.
func (eb *EventBus) clearUnproven() {
	eb.unprovenMu.Lock()
	eb.unprovenIDs = nil
	eb.unprovenMu.Unlock()
}

// PublishToolMarker records an MCP tool invocation that ticked its per-tool
// ordinal counter but produced no user-visible event (e.g. send_message
// rejected in voice mode, or check_messages draining an empty queue). The
// agent's own .jsonl still has a tool_use entry for these calls, so without a
// marker the on-disk event log would under-count that tool and SeedToolCounters
// would recover an ordinal lower than the agent's actual count after a restart.
//
// The marker carries only the stamp; it is not a bubble. Both the browser event
// switches (client-dist/app.js) and the markdown exporter (renderChatMarkdown)
// ignore unknown event types, so a toolMarker renders nothing.
func (eb *EventBus) PublishToolMarker(toolName string, toolSeq int64) {
	eb.Publish(Event{Type: "toolMarker", AgentToolName: toolName, AgentToolSeq: toolSeq})
}

// AddAgentNote holds text for the agent until the user's next delivered
// message. It is not a message: it never wakes a waiting tool call and never
// counts as queued.
func (eb *EventBus) AddAgentNote(text string) {
	eb.notesMu.Lock()
	eb.notes = append(eb.notes, text)
	eb.notesMu.Unlock()
}

// attachNotes moves waiting notes onto the first message of a non-empty batch.
func (eb *EventBus) attachNotes(msgs []UserMessage) {
	if len(msgs) == 0 {
		return
	}
	eb.notesMu.Lock()
	notes := eb.notes
	eb.notes = nil
	eb.notesMu.Unlock()
	if len(notes) > 0 {
		msgs[0].Notes = append(append([]string(nil), msgs[0].Notes...), notes...)
	}
}

// DrainMessages returns all currently queued messages, or nil if none are queued.
// Unstamped variant for callers that don't have an MCP tool ordinal to attach.
func (eb *EventBus) DrainMessages() []UserMessage {
	return eb.DrainMessagesStamped("", 0)
}

// DrainMessagesStamped is DrainMessages plus a tool-name/ordinal stamp on the
// resulting userMessagesConsumed event.
func (eb *EventBus) DrainMessagesStamped(toolName string, toolSeq int64) []UserMessage {
	var msgs []UserMessage
	for {
		select {
		case msg := <-eb.msgQueue:
			msgs = append(msgs, msg)
		default:
			eb.attachNotes(msgs)
			eb.publishConsumed(msgs, toolName, toolSeq)
			if len(msgs) > 0 {
				eb.SetLimbo(msgs)
			}
			return msgs
		}
	}
}

// DrainMessagesProven is DrainMessagesStamped for callers that hand the batch
// straight back as the return value of a call that is executing right now
// (check_messages, and the barge-in appended to a returning send_progress).
//
// The deferred promotion the unproven set exists for guards ONE shape: a wait
// parked inside a blocking send_message, which a client-side break-out turns
// into a zombie that still drains the queue. An inline drain cannot be in that
// state — the handler is running, so the agent is alive at that instant — so
// deferring these to the next tool call only adds visible lag to every bubble.
// The residual risk is the response dying in flight, which limbo redelivery
// already recovers.
func (eb *EventBus) DrainMessagesProven(toolName string, toolSeq int64) []UserMessage {
	msgs := eb.DrainMessagesStamped(toolName, toolSeq)
	// No-op when the drain was empty: nothing was registered unproven.
	eb.ProveDelivery()
	return msgs
}

// WaitForMessages waits for at least one queued message, drains any additional,
// and returns them.
func (eb *EventBus) WaitForMessages(ctx context.Context) ([]UserMessage, error) {
	return eb.WaitForMessagesStamped(ctx, "", 0)
}

// WaitForMessagesStamped is WaitForMessages plus a tool-name/ordinal stamp on
// the resulting userMessagesConsumed event.
func (eb *EventBus) WaitForMessagesStamped(ctx context.Context, toolName string, toolSeq int64) ([]UserMessage, error) {
	var msgs []UserMessage
	select {
	case msg := <-eb.msgQueue:
		msgs = append(msgs, msg)
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	// drain any additional queued messages
	for {
		select {
		case msg := <-eb.msgQueue:
			msgs = append(msgs, msg)
		default:
			eb.attachNotes(msgs)
			eb.publishConsumed(msgs, toolName, toolSeq)
			eb.SetLimbo(msgs)
			return msgs, nil
		}
	}
}

// SetLimbo replaces the un-acked delivery buffer. Called on every delivery to
// the agent; a newer batch supersedes an older one.
func (eb *EventBus) SetLimbo(msgs []UserMessage) {
	eb.limboMu.Lock()
	eb.limbo = append([]UserMessage(nil), msgs...)
	eb.limboMu.Unlock()
}

// AckLimbo clears the un-acked delivery buffer. Called by tool entries that
// imply the agent is actively working (send_progress etc.) — the previous
// delivery evidently arrived.
func (eb *EventBus) AckLimbo() {
	eb.limboMu.Lock()
	eb.limbo = nil
	eb.limboMu.Unlock()
}

// Limbo returns a copy of the un-acked delivery buffer.
func (eb *EventBus) Limbo() []UserMessage {
	eb.limboMu.Lock()
	defer eb.limboMu.Unlock()
	if eb.limbo == nil {
		return nil
	}
	return append([]UserMessage(nil), eb.limbo...)
}

// waitHandle identifies one blocking wait so a stale end func can't cancel a
// successor (cancel funcs aren't comparable; pointers are).
type waitHandle struct{ cancel context.CancelFunc }

// BeginBlockingWait registers a blocking wait as THE active waiter, cancelling
// any previous one (see activeWait). It returns a derived context to block on
// and an end func the caller must defer; the end func only deregisters this
// wait, never a successor's.
func (eb *EventBus) BeginBlockingWait(ctx context.Context) (context.Context, func()) {
	wctx, cancel := context.WithCancel(ctx)
	h := &waitHandle{cancel: cancel}
	eb.waitMu.Lock()
	if eb.activeWait != nil {
		eb.activeWait.cancel()
	}
	eb.activeWait = h
	eb.waitMu.Unlock()
	return wctx, func() {
		eb.waitMu.Lock()
		if eb.activeWait == h {
			eb.activeWait = nil
		}
		eb.waitMu.Unlock()
		cancel()
	}
}

// CancelActiveWait cancels the current blocking wait, if any. Called at every
// MCP tool entry: a new call proves the previously blocked call is dead
// client-side (zombie), and a dead call must not consume user messages.
func (eb *EventBus) CancelActiveWait() {
	eb.waitMu.Lock()
	if eb.activeWait != nil {
		eb.activeWait.cancel()
		eb.activeWait = nil
	}
	eb.waitMu.Unlock()
}

// HasActiveWait reports whether an agent is currently parked in a blocking
// wait, i.e. whether a message pushed right now would be handed to it.
//
// This is what an external orchestrator needs to know before deciding to poke
// the agent's terminal: with no active wait the message lands in the queue and
// nothing tells the agent to look, so it sits unread indefinitely. The browser
// UI covers this by typing a check_messages nudge itself, which leaves
// headless callers (MCP, automation) with no wake-up at all.
func (eb *EventBus) HasActiveWait() bool {
	eb.waitMu.Lock()
	defer eb.waitMu.Unlock()
	return eb.activeWait != nil
}

// SetLastVoice records whether the last consumed user messages contained voice input.
func (eb *EventBus) SetLastVoice(voice bool) {
	eb.mu.Lock()
	eb.lastVoice = voice
	eb.mu.Unlock()
}

// LastVoice returns true if the last consumed user messages contained voice input.
func (eb *EventBus) LastVoice() bool {
	eb.mu.RLock()
	defer eb.mu.RUnlock()
	return eb.lastVoice
}

// LastQuickReplies returns the last quick_replies sent to the browser, or nil
// if the agent is currently working (no pending quick replies).
func (eb *EventBus) LastQuickReplies() []string {
	eb.mu.RLock()
	defer eb.mu.RUnlock()
	return eb.lastQuickReplies
}

// HasQueuedMessages returns true if there are user messages waiting in the queue.
func (eb *EventBus) HasQueuedMessages() bool {
	return len(eb.msgQueue) > 0
}

// HasHistory reports whether anything but people coming and going has been
// logged this session. A fresh chat (no agent messages, draws, or progress yet)
// returns false — used to decide whether to seed welcome quick replies on
// connect.
func (eb *EventBus) HasHistory() bool {
	eb.mu.RLock()
	defer eb.mu.RUnlock()
	for _, e := range eb.eventLog {
		switch e.Type {
		case "profile", eventJoined, eventLeft:
		default:
			return true
		}
	}
	return false
}

// RemoveFromQueue atomically pulls every queued message, drops the one with
// the matching ID, and re-enqueues the rest in their original order. Returns
// true if the target ID was found and removed. Used by the "unsend" flow so
// the agent never sees a withdrawn message. Distinct from drain: nothing is
// "consumed" here — withdrawn messages should fire userMessageDeleted, not
// userMessagesConsumed.
func (eb *EventBus) RemoveFromQueue(targetID string) bool {
	if targetID == "" {
		return false
	}
	var keep []UserMessage
	found := false
	for {
		select {
		case msg := <-eb.msgQueue:
			if msg.ID == targetID {
				found = true
				continue
			}
			keep = append(keep, msg)
		default:
			for _, m := range keep {
				eb.msgQueue <- m
			}
			return found
		}
	}
}

// messageTemplatePlaceholder is the marker older clients put in a message-style
// template where the message went. It is dropped (see messageStyle), as the
// client itself does: the template is a style either way.
const messageTemplatePlaceholder = "{{message}}"

// messageStyle returns the message-style text for a batch: the latest
// message's non-blank template, with any legacy "{{message}}" marker dropped.
// Later wins, as with any other instruction in a batch.
//
// The style is delivered once, AFTER the messages and labelled as not part of
// them (the "style-note" block). 0.19.0 pasted it above the user's words with
// only a blank line between; a style ending in an instruction then ran into a
// message starting "Discuss how do we support this", and the agent read "this"
// as the style and answered the wrong question.
func messageStyle(msgs []UserMessage) string {
	for i := len(msgs) - 1; i >= 0; i-- {
		t := strings.TrimSpace(strings.ReplaceAll(msgs[i].Template, messageTemplatePlaceholder, ""))
		if t != "" {
			return t
		}
	}
	return ""
}

// formatWords joins the words of messages from one sender, with their
// attachments.
func formatWords(msgs []UserMessage) string {
	var data formatMessagesData
	for _, m := range msgs {
		isVoice := m.isVoice()
		text := m.Text
		if isVoice {
			text = strings.TrimPrefix(text, voicePrefix)
		}
		data.Messages = append(data.Messages, messageData{Text: text, IsVoice: isVoice})
		for _, f := range m.Files {
			mime := f.Type
			if mime == "" {
				mime = "application/octet-stream"
			}
			data.Files = append(data.Files, fileData{Path: f.Path, Type: mime, Size: formatSize(f.Size)})
		}
	}
	return execTemplate("format-messages", data)
}

// withNotesAndStyle puts what is nobody's message around the messages: the
// notes from tool pages before them, the user's message style after them.
func withNotesAndStyle(msgs []UserMessage, out string) string {
	var notes []string
	for _, m := range msgs {
		notes = append(notes, m.Notes...)
	}
	if len(notes) > 0 {
		out = "Meanwhile, from tool pages:\n- " + strings.Join(notes, "\n- ") + "\n\n" + out
	}
	if style := messageStyle(msgs); style != "" {
		out += "\n\n" + execTemplate("style-note", styleNoteData{Style: style})
	}
	return out
}

// Subscribe returns a buffered channel that receives all published events.
// Call Unsubscribe when done.
func (eb *EventBus) Subscribe() chan Event {
	ch := make(chan Event, 64)
	eb.mu.Lock()
	eb.subscribers[ch] = struct{}{}
	eb.mu.Unlock()
	return ch
}

// WaitForSubscriber polls until at least one subscriber is connected,
// or the context is cancelled, or 30 seconds elapse.
func (eb *EventBus) WaitForSubscriber(ctx context.Context) error {
	for {
		eb.mu.RLock()
		n := len(eb.subscribers)
		eb.mu.RUnlock()
		if n > 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(30 * time.Second):
			return fmt.Errorf("timed out waiting for browser to connect")
		case <-time.After(100 * time.Millisecond):
			// poll again
		}
	}
}

// Unsubscribe removes a subscriber channel.
func (eb *EventBus) Unsubscribe(ch chan Event) {
	eb.mu.Lock()
	delete(eb.subscribers, ch)
	eb.mu.Unlock()
}

// ResetLog clears the event log.
func (eb *EventBus) ResetLog() {
	eb.mu.Lock()
	eb.eventLog = nil
	eb.mu.Unlock()
}

// Publish sends an event to all subscribers and appends to the event log.
func (eb *EventBus) Publish(event Event) {
	event, _ = secrets.redactEvent(event)
	if event.Timestamp == 0 {
		event.Timestamp = time.Now().UnixMilli()
	}
	// Annotated once, here, outside the lock — the stat syscalls must not be
	// held across it. `event` stays clean for writeToLog below.
	stored := annotateFilePaths(event)

	eb.mu.Lock()
	eb.nextSeq++
	stored.Seq = eb.nextSeq
	event.Seq = stored.Seq
	eb.eventLog = append(eb.eventLog, stored)

	// Track lastQuickReplies for new browser state.
	if len(stored.QuickReplies) > 0 {
		eb.lastQuickReplies = stored.QuickReplies
	}
	if stored.Type == "userMessage" {
		eb.lastQuickReplies = nil
	}

	for ch := range eb.subscribers {
		select {
		case ch <- stored:
		default:
		}
	}
	eb.mu.Unlock()
	eb.writeToLog(event)
}

// LogUserMessage appends a user message event to the log for reconnect replay.
func (eb *EventBus) LogUserMessage(text string, files []FileRef) {
	evt, _ := secrets.redactEvent(Event{Type: "userMessage", Text: text, Files: files, Timestamp: time.Now().UnixMilli()})
	stored := annotateFilePaths(evt)
	eb.mu.Lock()
	eb.eventLog = append(eb.eventLog, stored)
	eb.mu.Unlock()
	eb.writeToLog(evt)
}

// EventsSince returns all events with Seq > cursor.
func (eb *EventBus) EventsSince(cursor int64) []Event {
	eb.mu.RLock()
	defer eb.mu.RUnlock()
	// Find the first event with Seq > cursor using the fact that seqs are monotonic.
	start := 0
	for i, e := range eb.eventLog {
		if e.Seq > cursor {
			start = i
			break
		}
		// If we reach the end without finding, start = len (returns empty).
		if i == len(eb.eventLog)-1 {
			start = len(eb.eventLog)
		}
	}
	if len(eb.eventLog) == 0 {
		return nil
	}
	result := make([]Event, len(eb.eventLog)-start)
	copy(result, eb.eventLog[start:])
	return result
}

// History returns a copy of the event log.
func (eb *EventBus) History() []Event {
	eb.mu.RLock()
	defer eb.mu.RUnlock()
	log := make([]Event, len(eb.eventLog))
	copy(log, eb.eventLog)
	return log
}

// SubscribeTransient registers a per-connection sink for transient (non-logged,
// non-replayed) broadcasts. The caller is responsible for unsubscribing on
// disconnect.
func (eb *EventBus) SubscribeTransient(ch chan any) {
	eb.transientMu.Lock()
	eb.transientSubs[ch] = struct{}{}
	eb.transientMu.Unlock()
}

// UnsubscribeTransient removes a transient sink.
func (eb *EventBus) UnsubscribeTransient(ch chan any) {
	eb.transientMu.Lock()
	delete(eb.transientSubs, ch)
	eb.transientMu.Unlock()
}

// PublishTransient fans out a payload to every transient subscriber. Skipped
// silently if a subscriber's buffer is full — transient messages are a "best
// effort" channel by design.
func (eb *EventBus) PublishTransient(payload any) int {
	eb.transientMu.RLock()
	defer eb.transientMu.RUnlock()
	delivered := 0
	for ch := range eb.transientSubs {
		select {
		case ch <- payload:
			delivered++
		default:
		}
	}
	return delivered
}

// TransientSubscriberCount returns the number of currently connected transient
// sinks (≈ number of browser tabs).
func (eb *EventBus) TransientSubscriberCount() int {
	eb.transientMu.RLock()
	defer eb.transientMu.RUnlock()
	return len(eb.transientSubs)
}

// CreateExport registers a pending export request and returns a handle whose
// Ch will receive the rendered HTML once a browser POSTs to /api/export.
func (eb *EventBus) CreateExport() ExportHandle {
	token := uuid.New().String()
	ch := make(chan ExportResult, 1)

	eb.exportMu.Lock()
	eb.pendingExports[token] = ch
	eb.exportMu.Unlock()

	return ExportHandle{Token: token, Ch: ch}
}

// ResolveExport completes a pending export with the given result. Returns true
// if the token matched a pending export.
func (eb *EventBus) ResolveExport(token string, result ExportResult) bool {
	eb.exportMu.Lock()
	ch, ok := eb.pendingExports[token]
	if ok {
		delete(eb.pendingExports, token)
	}
	eb.exportMu.Unlock()

	if !ok {
		return false
	}
	select {
	case ch <- result:
	default:
	}
	return true
}

// CancelExport removes a pending export without delivering a result. Use this
// in defer to clean up after timeout/error paths in the caller.
func (eb *EventBus) CancelExport(token string) {
	eb.exportMu.Lock()
	delete(eb.pendingExports, token)
	eb.exportMu.Unlock()
}
