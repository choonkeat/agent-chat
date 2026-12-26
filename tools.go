package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Per-process ordinal counters for each MCP tool whose call surfaces in the
// agent's own .jsonl. Stamped onto the matching event when the tool fires so
// downstream consumers (swe-swe-server's /api/fork resolver) can correlate a
// chat bubble with its tool_use_id / call_id in the agent's rollout.
//
// On agent-chat restart these are seeded from the existing event log via
// SeedToolCounters so the next stamped event continues the agent's own count.
var (
	sendMessageCount        atomic.Int64
	sendProgressCount       atomic.Int64
	sendVerbalReplyCount    atomic.Int64
	sendVerbalProgressCount atomic.Int64
	checkMessagesCount      atomic.Int64
)

// SeedToolCounters scans events and advances each tool counter past the
// highest AgentToolSeq it sees for that tool. Call once after the on-disk
// event log has been loaded, before any tool handler can fire.
func SeedToolCounters(events []Event) {
	var sm, sp, svr, svp, cm int64
	for _, e := range events {
		switch e.AgentToolName {
		case "send_message":
			if e.AgentToolSeq > sm {
				sm = e.AgentToolSeq
			}
		case "send_progress":
			if e.AgentToolSeq > sp {
				sp = e.AgentToolSeq
			}
		case "send_verbal_reply":
			if e.AgentToolSeq > svr {
				svr = e.AgentToolSeq
			}
		case "send_verbal_progress":
			if e.AgentToolSeq > svp {
				svp = e.AgentToolSeq
			}
		case "check_messages":
			if e.AgentToolSeq > cm {
				cm = e.AgentToolSeq
			}
		}
	}
	sendMessageCount.Store(sm)
	sendProgressCount.Store(sp)
	sendVerbalReplyCount.Store(svr)
	sendVerbalProgressCount.Store(svp)
	checkMessagesCount.Store(cm)
}

// isVoiceMessage returns true if any message is a voice message.
func isVoiceMessage(msgs []UserMessage) bool {
	for _, m := range msgs {
		if m.isVoice() {
			return true
		}
	}
	return false
}

// voiceSuffix returns the appropriate reply instruction suffix.
func voiceSuffix(msgs []UserMessage) string {
	return execTemplate("reply-instructions", replyInstructionsData{IsVoice: isVoiceMessage(msgs)})
}

// voiceSuffixShort is the one-line restatement of voiceSuffix used on repeat
// deliveries. See deliveryGuidance.
func voiceSuffixShort(msgs []UserMessage) string {
	return execTemplate("reply-instructions-short", replyInstructionsData{IsVoice: isVoiceMessage(msgs)})
}

// guidanceDeliveries counts how many times the reply guidance has been
// appended to a user message in this process. Measured over 89 real sessions,
// two thirds of everything agent-chat returned to the agent was this block
// repeated verbatim, so only every fullGuidanceEvery-th delivery carries the
// full text; the rest carry the one-line restatement. It refreshes rather than
// firing once because the agent's context can be compacted mid-session, which
// would silently drop a single early copy.
var guidanceDeliveries atomic.Int64

const fullGuidanceEvery = 10

// deliveryGuidance is the block appended after every user message handed to the
// agent (via send_message / send_verbal_reply return, check_messages, or a
// barge-in append) so the framing is uniform regardless of delivery path.
//
// verb is the one the messages were labelled with (see labelled).
func deliveryGuidance(msgs []UserMessage, verb string) string {
	if guidanceDeliveries.Add(1)%fullGuidanceEvery == 1 {
		return executeLine(msgs, verb, "") + "\n\n" + voiceSuffix(msgs)
	}
	return executeLine(msgs, verb, "-short") + "\n\n" + voiceSuffixShort(msgs)
}

// delivered is a batch as the agent receives it: every message under its
// sender, then what to do with them.
func delivered(msgs []UserMessage, verb string) string {
	return labelled(msgs, verb) + "\n\n" + deliveryGuidance(msgs, verb)
}

// executeNotEchoGuidance is the full form carried by every fullGuidanceEvery-th
// delivery (see deliveryGuidance). The wording was added after observing the
// agent reply "OK." to substantive user requests; uniform delivery prevents the
// bypass where a path-specific wrapper is missing.
// The text lives in prompts/agent-reply.tmpl so AGENT_CHAT_PROMPTS_FILE can
// override it; this is the built-in rendering, kept for tests.
var executeNotEchoGuidance = builtinText("execute-not-echo")

// executeNotEchoShort is the repeat-delivery form of executeNotEchoGuidance.
var executeNotEchoShort = builtinText("execute-not-echo-short")

// progressAck is send_progress's return value when no barge-in is riding along.
// It is deliberately two characters: the tool fired ~900 times across 89 real
// sessions and the long-form nudge it used to carry ("use send_message to
// present final results…") is already in send_message's own tool description
// and in the reply guidance, so every repetition was dead weight in context.
const progressAck = "ok"

// emptyQueueGuidance is returned from check_messages when the queue is empty.
// The literal `{"queue":"empty"}` shape is kept so any programmatic check still
// works, but extra guidance is appended to stop the agent from sending a
// vacuous "Queue is empty." reply to the user — which was observed when an
// agent treated the empty-queue payload as the body of a send_message reply.
// Built-in rendering of the "empty-queue" template; see executeNotEchoGuidance.
var emptyQueueGuidance = builtinText("empty-queue")

// composeCheckMessagesResult builds the check_messages result from the fresh
// queue drain plus any un-acked limbo batch (see EventBus.SetLimbo). A limbo
// batch was already handed to the agent once, but that delivery may have died
// in transit (harness idle abort, stdio reset), so it is redelivered behind a
// sentinel with ignore-if-already-handled framing. Fresh messages lead: they
// are the authoritative current instruction.
func composeCheckMessagesResult(limbo, fresh []UserMessage) string {
	redelivery := ""
	if len(limbo) > 0 {
		redelivery = "---REDELIVERY---\nRedelivering earlier message(s) whose delivery to you may have been lost in transit (e.g. a timed-out send_message). If you have already seen and handled these, ignore them — do NOT re-execute or re-reply. Otherwise act on them now.\n" + labelled(limbo, saidVerb)
	}
	switch {
	case len(fresh) == 0 && len(limbo) == 0:
		return execTemplate("empty-queue", nil)
	case len(fresh) == 0:
		return redelivery + "\n\n" + deliveryGuidance(limbo, saidVerb)
	case len(limbo) == 0:
		return delivered(fresh, saidVerb)
	default:
		return delivered(fresh, saidVerb) + "\n\n" + redelivery
	}
}

// progressKeepaliveInterval is how often a blocking tool call emits an MCP
// progress notification to keep the in-flight request alive. Claude Code's
// stdio idle timeout (CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT, default 30 min)
// aborts calls that send no response or progress for the window — and the
// abort sends no notifications/cancelled, orphaning the server-side wait. A
// periodic progress ping resets that window (verified empirically), so a
// send_message can block on a human indefinitely. Clients that ignore
// progress simply see harmless extra notifications.
var progressKeepaliveInterval = 60 * time.Second

// progressNotifier is the slice of *mcp.ServerSession used by the keepalive
// (an interface so tests can observe notifications without MCP plumbing).
type progressNotifier interface {
	NotifyProgress(context.Context, *mcp.ProgressNotificationParams) error
}

// startProgressKeepalive emits notifications/progress on token every interval
// until the returned stop func is called or ctx is cancelled.
func startProgressKeepalive(ctx context.Context, session progressNotifier, token any, interval time.Duration, message string) (stop func()) {
	done := make(chan struct{})
	var once sync.Once
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		var n float64
		for {
			select {
			case <-ticker.C:
				n++
				session.NotifyProgress(ctx, &mcp.ProgressNotificationParams{
					ProgressToken: token,
					Progress:      n,
					Message:       message,
				})
			case <-ctx.Done():
				return
			case <-done:
				return
			}
		}
	}()
	return func() { once.Do(func() { close(done) }) }
}

// keepaliveForRequest starts a progress keepalive for an in-flight tool call,
// or returns a no-op stopper when the client sent no progress token.
func keepaliveForRequest(ctx context.Context, req *mcp.CallToolRequest, message string) (stop func()) {
	if req == nil || req.Session == nil || req.Params == nil {
		return func() {}
	}
	token := req.Params.GetProgressToken()
	if token == nil {
		return func() {}
	}
	return startProgressKeepalive(ctx, req.Session, token, progressKeepaliveInterval, message)
}

// appendBargeIn drains any queued user messages and appends them to text with a
// sentinel header so the agent reads them as a fresh user instruction without
// having to poll via check_messages. Returns text unchanged when the queue is
// empty.
func appendBargeIn(bus *EventBus, text string) string {
	// Proven: these messages leave on this call's return value, so the bubble
	// goes read now rather than waiting for the agent's next call.
	msgs := bus.DrainMessagesProven("", 0)
	if len(msgs) == 0 {
		return text
	}
	bus.SetLastVoice(isVoiceMessage(msgs))
	return text + "\n\n---BARGE-IN---\n" + delivered(msgs, saidVerb)
}

// userRespondedText is what every blocking tool hands back when the user
// replies: the formatted messages, the do-not-echo guidance, and the reply
// instructions in text or voice form.
func userRespondedText(msgs []UserMessage) string {
	return delivered(msgs, "responded")
}

// waitForUserReply parks on the message queue until the user says something,
// then formats it. THE reply path — send_message and send_verbal_reply both
// take it, so every reply is an ordinary user message: it queues,
// it carries attachments and the message-style template, it can be unsent, it
// is redelivered if the call that was waiting for it died, and its bubble goes
// through the same unread-until-proven states as any other.
//
// The caller must already be inside BeginBlockingWait, and must pass its own
// tool name/ordinal so the consumed event points at the call that drained it.
func waitForUserReply(ctx context.Context, bus *EventBus, toolName string, toolSeq int64) (string, error) {
	msgs, err := bus.WaitForMessagesStamped(ctx, toolName, toolSeq)
	if err != nil {
		return "", fmt.Errorf("waiting for user message: %w", err)
	}
	bus.SetLastVoice(isVoiceMessage(msgs))
	return userRespondedText(msgs), nil
}

// MessageParams are the parameters for the send_message tool.
type MessageParams struct {
	Text             string   `json:"text"`
	QuickReply       string   `json:"first_quick_reply"`
	MoreQuickReplies []string `json:"more_quick_replies,omitempty"`
	ImageURLs        []string `json:"image_urls,omitempty"`
}

// VerbalReplyParams are the parameters for the send_verbal_reply tool.
type VerbalReplyParams struct {
	Text             string   `json:"text"`
	QuickReply       string   `json:"first_quick_reply"`
	MoreQuickReplies []string `json:"more_quick_replies,omitempty"`
	ImageURLs        []string `json:"image_urls,omitempty"`
}

// resolveImageFiles copies local image files into the upload directory and returns FileRefs.
func resolveImageFiles(paths []string) []FileRef {
	var refs []FileRef
	for _, p := range paths {
		if p == "" {
			continue
		}
		src, err := os.Open(p)
		if err != nil {
			continue
		}

		info, err := src.Stat()
		if err != nil {
			src.Close()
			continue
		}

		base := filepath.Base(p)
		prefix := uuid.New().String()[:8]
		savedName := prefix + "-" + base
		destPath := filepath.Join(uploadDir, savedName)

		dst, err := os.Create(destPath)
		if err != nil {
			src.Close()
			continue
		}

		if _, err := io.Copy(dst, src); err != nil {
			dst.Close()
			src.Close()
			continue
		}
		dst.Close()
		src.Close()

		mimeType := mime.TypeByExtension(filepath.Ext(base))
		if mimeType == "" {
			mimeType = "image/png"
		}

		refs = append(refs, FileRef{
			Name: base,
			Path: destPath,
			URL:  "/uploads/" + savedName,
			Size: info.Size(),
			Type: mimeType,
		})
	}
	return refs
}

// slugifyTitle normalises an agent-supplied title into a filesystem-safe
// kebab-case slug: lowercased, with each run of non-[a-z0-9] characters
// collapsed to a single dash, and leading/trailing dashes trimmed.
func slugifyTitle(title string) string {
	var b strings.Builder
	prevDash := true // treat start as if preceded by a dash so we trim leading dashes
	for _, r := range title {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			prevDash = false
		case r >= 'A' && r <= 'Z':
			b.WriteRune(r + ('a' - 'A'))
			prevDash = false
		default:
			if !prevDash {
				b.WriteByte('-')
				prevDash = true
			}
		}
	}
	out := b.String()
	for strings.HasSuffix(out, "-") {
		out = out[:len(out)-1]
	}
	return out
}

// nextDailyIndex returns the next per-day running index for the archive at
// root: max(NN)+1 over that date's exports, or 1 when the date has none.
//
// Both layouts are counted — `{YYYY-MM}/{DD}-NN-…` and any legacy flat
// `{YYYY-MM-DD}-NN-…` still awaiting migration — so a session started before
// the archive is migrated cannot mint an NN that a flat file already used.
func nextDailyIndex(root, date string) int {
	maxIdx := maxDailyIndex(root, date+"-")
	if month := monthOf(date); month != "" {
		if n := maxDailyIndex(filepath.Join(root, month), dayOf(date)+"-"); n > maxIdx {
			maxIdx = n
		}
	}
	return maxIdx + 1
}

// maxDailyIndex returns the largest NN among dir's `{prefix}NN-…` files, or 0.
func maxDailyIndex(dir, prefix string) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	maxIdx := 0
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasPrefix(name, prefix) {
			continue
		}
		rest := name[len(prefix):]
		dash := strings.IndexByte(rest, '-')
		// Require NN to be 2 or 3 digits followed by '-'; this avoids treating
		// a slug like "1234567890-foo" as an index.
		if dash != 2 && dash != 3 {
			continue
		}
		nStr := rest[:dash]
		n, err := strconv.Atoi(nStr)
		if err != nil || n < 1 {
			continue
		}
		if n > maxIdx {
			maxIdx = n
		}
	}
	return maxIdx
}

func registerTools(server *mcp.Server, bus *EventBus) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        "send_message",
		Description: "The ONLY channel the user sees in text mode. Use it for EVERY user-visible message: questions, status, final answers, errors, acknowledgments. Plain text in your response is invisible to the user — if you don't call send_message, the user sees nothing. Blocks until the user responds; the user's reply is RETURNED by this call as `User responded: …` — that IS the message. A message from somebody else can end the wait too; it says so (`Another user, NAME, said: …` or `Another agent session wrote this (…): …`) and is not the user's reply. This tool is TERMINAL: call it when the task is COMPLETE, when you need a decision only the user can make, or to confirm before a risky/destructive step. But if you have promised an artifact and can safely continue, you are NOT blocked — do not finalize and do not ask permission to keep going; keep the same turn alive, execute the work, and send non-blocking send_progress updates at least every 60 seconds. Ending your turn SUSPENDS execution — there is no background worker, so a premature send_message silently pauses unfinished work. Always end a *completed* task by calling send_message with the result and waiting; never end your turn silently. You do NOT need to poll for user messages — any barge-in the user sends while you are working will be appended to the next send_progress return after a `---BARGE-IN---` sentinel.\n\n`first_quick_reply` is a SINGLE plain string — the primary suggested reply shown to the user (e.g. \"Yes, proceed\"). `more_quick_replies` is an array of additional option strings (e.g. [\"Wait\", \"Cancel\"]). Do NOT pass a JSON-encoded array as `first_quick_reply`; it must be a plain string.\n\nOptionally pass `image_urls` with an array of absolute paths to local image files (e.g., screenshots) to include them inline in the message.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *MessageParams) (*mcp.CallToolResult, any, error) {
		// Tick the ordinal regardless of whether we actually publish a bubble:
		// the corresponding tool_use entry IS written to the agent's .jsonl
		// even for the voice-mode-rejection branch, so the .jsonl-side count
		// and the stamp-side count must advance together.
		toolSeq := sendMessageCount.Add(1)

		// This call is the agent's proof of life on the channel: whatever was
		// handed over earlier really did arrive, so promote those bubbles from
		// "delivered" to "read" before anything can return early (voice-mode
		// rejection below).
		//
		// A new call also proves any previously blocked call is dead
		// client-side; kill it before it can steal the next user reply. No
		// AckLimbo here: this call might be a recap after a lost delivery, and
		// its own successful return overwrites limbo anyway.
		bus.ProveDelivery()
		bus.CancelActiveWait()

		// Reject send_message when user is in voice mode — agent must use send_verbal_reply
		if bus.LastVoice() {
			// Marker keeps the on-disk count aligned with the agent's .jsonl,
			// which records this tool_use despite the early return.
			bus.PublishToolMarker("send_message", toolSeq)
			return &mcp.CallToolResult{
				Content: []mcp.Content{
					&mcp.TextContent{Text: "ERROR: The user is in voice mode. Use send_verbal_reply instead of send_message to respond."},
				},
				IsError: true,
			}, nil, nil
		}

		// Lazily start HTTP server + open browser
		if err := ensureHTTPServer(); err != nil {
			return nil, nil, fmt.Errorf("failed to start chat server: %w", err)
		}

		// Open browser if not already opened this session
		httpMu.Lock()
		shouldOpen := uiURL != "" && !browserOpened
		if shouldOpen {
			openBrowser(uiURL)
			browserOpened = true
		}
		httpMu.Unlock()

		// Wait for at least one viewer (browser) to be connected
		if err := bus.WaitForSubscriber(ctx); err != nil {
			return nil, nil, fmt.Errorf("waiting for browser: %w", err)
		}

		replies := append([]string{params.QuickReply}, params.MoreQuickReplies...)
		files := resolveImageFiles(params.ImageURLs)

		// If user already sent messages, strip quick_replies and return
		// queued messages immediately — the replies would be stale.
		// Register as THE active waiter (cancellable by the next call) and
		// keep the in-flight MCP request alive past harness idle timeouts.
		waitCtx, endWait := bus.BeginBlockingWait(ctx)
		defer endWait()
		stopKeepalive := keepaliveForRequest(waitCtx, req, "waiting for user reply")
		defer stopKeepalive()

		if bus.HasQueuedMessages() {
			bus.Publish(Event{Type: "agentMessage", Text: params.Text, Files: files, AgentToolSeq: toolSeq, AgentToolName: "send_message"})
			text, err := waitForUserReply(waitCtx, bus, "send_message", toolSeq)
			if err != nil {
				return nil, nil, err
			}
			if uiURL != "" {
				text += "\nChat UI: " + uiURL
			}
			return &mcp.CallToolResult{
				Content: []mcp.Content{
					&mcp.TextContent{Text: text},
				},
			}, nil, nil
		}

		bus.Publish(Event{Type: "agentMessage", Text: params.Text, QuickReplies: replies, Files: files, AgentToolSeq: toolSeq, AgentToolName: "send_message"})

		text, err := waitForUserReply(waitCtx, bus, "send_message", toolSeq)
		if err != nil {
			return nil, nil, err
		}
		if uiURL != "" {
			text += "\nChat UI: " + uiURL
		}

		return &mcp.CallToolResult{
			Content: []mcp.Content{
				&mcp.TextContent{Text: text},
			},
		}, nil, nil
	})

	mcp.AddTool(server, &mcp.Tool{
		Name:        "send_verbal_reply",
		Description: "Send a spoken reply to the user in voice mode. Use this tool when the user's message starts with 🎙 (microphone emoji), indicating they are using voice input. Keep replies conversational, concise, and plain text only — no markdown, no code blocks, no links. The text will be spoken aloud via browser text-to-speech. After speaking, the browser automatically listens for the user's next voice input.\n\nThis tool is TERMINAL: call it when the task is COMPLETE, when you need a decision only the user can make, or to confirm before a risky/destructive step. But if you can safely continue the work, you are NOT blocked — keep the same turn alive and send non-blocking send_verbal_progress updates at least every 60 seconds instead. Ending your turn SUSPENDS execution; there is no background worker.\n\n`first_quick_reply` is a SINGLE plain string — the primary suggested reply shown to the user (e.g. \"Yes, proceed\"). `more_quick_replies` is an array of additional option strings. Do NOT pass a JSON-encoded array as `first_quick_reply`; it must be a plain string.\n\nOptionally pass `image_urls` with an array of absolute paths to local image files (e.g., screenshots) to include them inline in the message.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *VerbalReplyParams) (*mcp.CallToolResult, any, error) {
		toolSeq := sendVerbalReplyCount.Add(1)
		bus.ProveDelivery()
		bus.CancelActiveWait()

		if err := ensureHTTPServer(); err != nil {
			return nil, nil, fmt.Errorf("failed to start chat server: %w", err)
		}

		httpMu.Lock()
		shouldOpen := uiURL != "" && !browserOpened
		if shouldOpen {
			openBrowser(uiURL)
			browserOpened = true
		}
		httpMu.Unlock()

		if err := bus.WaitForSubscriber(ctx); err != nil {
			return nil, nil, fmt.Errorf("waiting for browser: %w", err)
		}

		replies := append([]string{params.QuickReply}, params.MoreQuickReplies...)
		files := resolveImageFiles(params.ImageURLs)

		waitCtx, endWait := bus.BeginBlockingWait(ctx)
		defer endWait()
		stopKeepalive := keepaliveForRequest(waitCtx, req, "waiting for user reply")
		defer stopKeepalive()

		// If user already sent messages, strip quick_replies and return
		// queued messages immediately — the replies would be stale.
		if bus.HasQueuedMessages() {
			bus.Publish(Event{Type: "verbalReply", Text: params.Text, Files: files, AgentToolSeq: toolSeq, AgentToolName: "send_verbal_reply"})
			text, err := waitForUserReply(waitCtx, bus, "send_verbal_reply", toolSeq)
			if err != nil {
				return nil, nil, err
			}
			if uiURL != "" {
				text += "\nChat UI: " + uiURL
			}
			return &mcp.CallToolResult{
				Content: []mcp.Content{
					&mcp.TextContent{Text: text},
				},
			}, nil, nil
		}

		bus.Publish(Event{Type: "verbalReply", Text: params.Text, QuickReplies: replies, Files: files, AgentToolSeq: toolSeq, AgentToolName: "send_verbal_reply"})

		text, err := waitForUserReply(waitCtx, bus, "send_verbal_reply", toolSeq)
		if err != nil {
			return nil, nil, err
		}
		if uiURL != "" {
			text += "\nChat UI: " + uiURL
		}

		return &mcp.CallToolResult{
			Content: []mcp.Content{
				&mcp.TextContent{Text: text},
			},
		}, nil, nil
	})

	// ProgressParams are the parameters for the send_progress tool.
	type ProgressParams struct {
		Text      string   `json:"text"`
		ImageURLs []string `json:"image_urls,omitempty"`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "send_progress",
		Description: "Send a progress update to the chat UI without blocking. Use this for status updates (e.g., 'Working on it...', 'Found 3 matching files') when you want to keep the user informed but don't need a response. Unlike send_message, this returns immediately and is NON-TERMINAL: it does not end your turn and does not wait for the user. This is the correct tool whenever work remains — after it returns, immediately continue making tool calls in the same turn. Use it at least every 60 seconds during long work. If the user has sent a barge-in message since your last tool call, it will be appended to this call's return value after a `---BARGE-IN---` sentinel — treat that as a new instruction.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *ProgressParams) (*mcp.CallToolResult, any, error) {
		toolSeq := sendProgressCount.Add(1)
		// A progress update means the agent is actively working: kill any
		// orphaned blocking wait and ack the previous delivery as received.
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()

		if err := ensureHTTPServer(); err != nil {
			return nil, nil, fmt.Errorf("failed to start chat server: %w", err)
		}

		files := resolveImageFiles(params.ImageURLs)
		bus.Publish(Event{Type: "agentMessage", Text: params.Text, Files: files, AgentToolSeq: toolSeq, AgentToolName: "send_progress"})

		ack := appendBargeIn(bus, progressAck)
		return &mcp.CallToolResult{
			Content: []mcp.Content{
				&mcp.TextContent{Text: ack},
			},
		}, nil, nil
	})

	// VerbalProgressParams are the parameters for the send_verbal_progress tool.
	type VerbalProgressParams struct {
		Text      string   `json:"text"`
		ImageURLs []string `json:"image_urls,omitempty"`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "send_verbal_progress",
		Description: "Send a spoken progress update to the user in voice mode without blocking. Use this for non-blocking status updates that should be spoken aloud (e.g., 'Looking into that now', 'Found the issue'). Unlike send_verbal_reply, this returns immediately without waiting for a response and is NON-TERMINAL: it does not end your turn. This is the correct tool whenever work remains — after it returns, immediately continue making tool calls in the same turn. The text will be spoken via browser text-to-speech. Keep it conversational, concise, and plain text only — no markdown, no code blocks, no links. If the user has sent a barge-in message since your last tool call, it will be appended to this call's return value after a `---BARGE-IN---` sentinel — treat that as a new instruction.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *VerbalProgressParams) (*mcp.CallToolResult, any, error) {
		toolSeq := sendVerbalProgressCount.Add(1)
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()

		if err := ensureHTTPServer(); err != nil {
			return nil, nil, fmt.Errorf("failed to start chat server: %w", err)
		}

		files := resolveImageFiles(params.ImageURLs)
		bus.Publish(Event{Type: "verbalReply", Text: params.Text, Files: files, AgentToolSeq: toolSeq, AgentToolName: "send_verbal_progress"})

		ack := appendBargeIn(bus, "Verbal progress sent. If you've finished your task, use send_verbal_reply to present final results and wait for the user's next request.")
		return &mcp.CallToolResult{
			Content: []mcp.Content{
				&mcp.TextContent{Text: ack},
			},
		}, nil, nil
	})

	type EmptyParams struct{}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "check_messages",
		Description: "Drain pending user messages from the queue. Returns user messages prefixed with `User said: …` when present; messages from anybody else start with `Another user, NAME, said: …` or `Another agent session wrote this (…): …`. When the queue is empty, returns `{\"queue\":\"empty\"}` followed by guidance NOT to send a user-visible reply just to report the empty state — return to your previous task or wait silently. The result may also carry a `---REDELIVERY---` section repeating earlier message(s) whose delivery to you may have been lost (e.g. a timed-out send_message) — ignore any you have already handled.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *EmptyParams) (*mcp.CallToolResult, any, error) {
		// Tick per call (empty or not) so the ordinal stays aligned with the
		// .jsonl-side count of check_messages tool_use entries.
		toolSeq := checkMessagesCount.Add(1)
		// Promote the PREVIOUS hand-over (a batch a parked send_message drained,
		// which only a later call like this one can vouch for). The fresh batch
		// below proves itself: DrainMessagesProven marks it read on the spot,
		// because it leaves on this call's return value.
		bus.ProveDelivery()
		bus.CancelActiveWait()
		// Capture limbo BEFORE draining — a non-empty drain overwrites it.
		// Un-acked limbo gets redelivered: if the call that first carried it
		// died in transit, this is the recovery path; if not, the sentinel
		// framing tells the agent to ignore the duplicate.
		limbo := bus.Limbo()
		fresh := bus.DrainMessagesProven("check_messages", toolSeq)
		if len(fresh) == 0 {
			// Empty drain publishes no userMessagesConsumed event, so record a
			// marker to keep the on-disk count aligned with the agent's .jsonl.
			bus.PublishToolMarker("check_messages", toolSeq)
		} else {
			bus.SetLastVoice(isVoiceMessage(fresh))
		}
		result := composeCheckMessagesResult(limbo, fresh)
		if len(limbo) > 0 {
			// The union just delivered becomes the new un-acked batch.
			bus.SetLimbo(append(limbo, fresh...))
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{
				&mcp.TextContent{Text: result},
			},
		}, nil, nil
	})

	type RequestSecretParams struct {
		Name   string `json:"name" jsonschema:"Environment variable name the command will read, capital letters, digits and _ (e.g. STRIPE_KEY)"`
		Reason string `json:"reason" jsonschema:"One short plain sentence shown to the user: what you need it for"`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "request_secret",
		Description: "Ask the user for a secret (API key, password, private key). Use this instead of asking them to type it in the chat. A pop-up takes the value; it is kept in agent-chat's memory until agent-chat stops and is NEVER returned to you. Blocks until the user saves or cancels. The result gives the `agent-chat with-secret NAME -- command` line that runs one command with the secret as environment variable NAME and hides exact copies of it in the output. Do not print, encode, or write the secret to a file. Ask again with the same name to replace it.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *RequestSecretParams) (*mcp.CallToolResult, any, error) {
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()
		// Neither the bad name nor the reason is echoed in an error.
		if !validSecretName(params.Name) {
			return nil, nil, errors.New("name must start with a capital letter and use only capital letters, digits and _ (max 64)")
		}
		reason := strings.TrimSpace(params.Reason)
		if reason == "" || len(reason) > secretMaxReason {
			return nil, nil, fmt.Errorf("reason is required, at most %d characters", secretMaxReason)
		}
		if err := ensureHTTPServer(); err != nil {
			return nil, nil, fmt.Errorf("failed to start chat server: %w", err)
		}
		if port := uiPort(); port != 0 {
			if err := ensureSecretSocket(port); err != nil {
				return nil, nil, fmt.Errorf("the user was not asked: with-secret could not fetch the secret afterwards, because no socket file works on this machine: %w", err)
			}
		}
		stopKeepalive := keepaliveForRequest(ctx, req, "waiting for the user to enter a secret")
		defer stopKeepalive()
		if err := bus.WaitForSubscriber(ctx); err != nil {
			return nil, nil, fmt.Errorf("waiting for browser: %w", err)
		}
		r := secrets.request(params.Name, reason)
		bus.PublishTransient(secrets.pendingMessage())
		saved, err := secrets.wait(ctx, r)
		if err != nil {
			return nil, nil, fmt.Errorf("the pop-up is still open; call request_secret again with the same name to keep waiting: %w", err)
		}
		text := params.Name + " was not provided: the user pressed Cancel. Do not ask again unless they say so."
		if saved {
			text = params.Name + " is saved. You cannot see it. Run a command with it like this:\n" + withSecretLine(params.Name) +
				"\nThe command reads it as the environment variable " + params.Name + "; use single quotes so your own shell does not expand it."
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: text}}}, nil, nil
	})

	type SetChatTitleParams struct {
		Title string `json:"title" jsonschema:"Short human-readable chat title (e.g. 'Auth bug fix'). Slugified for the filename."`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "set_chat_title",
		Description: "Name the streaming chat-log export (enabled when AGENT_CHAT_EXPORT_DIR is set). Call it once the task at hand is clear — the auto-written ./agent-chats/YYYY-MM-DD-NN-untitled.md is renamed to …-{slugified-title}.md and its header rewritten; call again anytime to rename. Titles are per-session; keep them short and descriptive (e.g. 'Auth bug fix').",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *SetChatTitleParams) (*mcp.CallToolResult, any, error) {
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()
		if chatStream == nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: chatLogOffError("error: streaming chat-log export is disabled — set AGENT_CHAT_EXPORT_DIR to enable it (export_chat_md still works for manual exports)")}},
				IsError: true,
			}, nil, nil
		}
		events := bus.History()
		// Whether the index needs rewriting is decided against the name the
		// file had BEFORE the rename: only an export already in the manifest
		// (i.e. previously closed out, and probably committed) would be left
		// pointing at a filename that no longer exists. An export still
		// private to this session is left out of the tracked index.html.
		published := indexReferencesMD(chatStream.Dir(), chatStream.MDPath())
		if err := chatStream.SetTitle(params.Title, events); err != nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "error: " + err.Error()}},
				IsError: true,
			}, nil, nil
		}
		if published {
			if err := regenerateIndexHTML(chatStream.Dir()); err != nil {
				return nil, nil, err
			}
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: "Chat log renamed to " + chatStream.MDPath()}},
		}, nil, nil
	})

	type ChatlogCloseParams struct {
		Title string `json:"title,omitempty" jsonschema:"Chat title, REQUIRED only while the export is still untitled (names it in the same call). An already-titled export ignores a matching title and errors on a different one — retitle deliberately with set_chat_title instead."`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "chatlog_close",
		Description: "Close out the streaming chat-log export so the archive can be git-committed cleanly: freezes this session's .md (no further appends — later messages are backfilled from history if set_chat_title re-opens it; the JSONL event log keeps recording regardless), regenerates index.html one last time, and returns the exact paths to `git add` (gitignored viewer files are left out). If the export is still untitled, `title` is REQUIRED and names it in the same call; an already-titled export is never renamed here. Idempotent. Typical close-out: deliver the final answer → chatlog_close → git add the returned paths → commit.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *ChatlogCloseParams) (*mcp.CallToolResult, any, error) {
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()
		if chatStream == nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: chatLogOffError("error: streaming chat-log export is not enabled (AGENT_CHAT_EXPORT_DIR unset) — nothing to close")}},
				IsError: true,
			}, nil, nil
		}
		events := bus.History()
		paths, err := chatStream.CloseOut(params.Title, events)
		if err != nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "error: " + err.Error()}},
				IsError: true,
			}, nil, nil
		}
		// Relative paths are friendlier for git add; fall back to absolute.
		if cwd, err := os.Getwd(); err == nil {
			for i, p := range paths {
				if rel, err := filepath.Rel(cwd, p); err == nil && !strings.HasPrefix(rel, "..") {
					paths[i] = rel
				}
			}
		}
		text := "Streaming chat-log export closed — the .md is frozen (set_chat_title re-opens it with full backfill; the JSONL event log keeps recording). Commit exactly these paths:\n" + strings.Join(paths, "\n")
		if cwd, err := os.Getwd(); err == nil && !isInside(cwd, chatStream.Dir()) {
			text += fmt.Sprintf("\n\nThey are outside this working directory: run git from the log folder, `git -C %s add ...`.", chatStream.Dir())
		}
		// Commit time is the one moment the user is already looking at the
		// archive, so it is where a pending layout migration is worth naming —
		// once, as a suggestion, never as something this tool does on its own.
		if n := legacyChatExportCount(chatStream.Dir()); n > 0 {
			text += fmt.Sprintf("\n\nNote: %d older chat(s) still sit flat in the archive root. `agent-chat migrate-chatlogs` prints the `git mv` lines to file them by month (add -apply to run them). Offer it to the user as a SEPARATE commit — never fold it into this one.", n)
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: text}},
		}, nil, nil
	})

	mcp.AddTool(server, &mcp.Tool{
		Name:        "chatlog_optout",
		Description: "Stop the streaming chat-log export for this session and delete its .md file (assets are left alone — their content-sha names may be shared by other sessions; index.html is regenerated). Use when the user asks not to archive this conversation. Re-enable later by calling set_chat_title.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *EmptyParams) (*mcp.CallToolResult, any, error) {
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()
		if chatStream == nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: chatLogOffError("error: streaming chat-log export is not enabled (AGENT_CHAT_EXPORT_DIR unset) — nothing to opt out of")}},
				IsError: true,
			}, nil, nil
		}
		if err := chatStream.Optout(); err != nil {
			return nil, nil, err
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: "Streaming chat-log export stopped and this session's .md deleted. Call set_chat_title to re-enable."}},
		}, nil, nil
	})

	type ExportChatMDParams struct {
		Title     string `json:"title" jsonschema:"Short kebab-case slug describing the chat (e.g. 'auth-bug-fix'). Used to name the output file."`
		TargetDir string `json:"target_dir,omitempty" jsonschema:"Optional override directory. If set, must resolve inside the current working directory. Defaults to ./agent-chats."`
		Assets    string `json:"assets,omitempty" jsonschema:"Optional override for this export only: none (attachments become [name #N] placeholders; text files still copied), small (images downscaled to 1280px), or original (byte-for-byte). Defaults to AGENT_CHAT_EXPORT_ASSETS, which defaults to none."`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "export_chat_md",
		Description: "Manually export the current chat as a markdown file (script-style: `**USER**` / `**AGENT**` markers with `> ` blockquoted bodies, elapsed-time annotations, and trailing `[Quick replies]` blocks) for review on GitHub/GitLab and viewing in a sibling bubble UI. NOTE: when AGENT_CHAT_EXPORT_DIR is set the chat log auto-exports continuously (see set_chat_title) — this tool is the manual escape hatch for a custom target_dir or a forced full export. Writes ./agent-chats/YYYY-MM-DD-NN-{title}.md, copies attachments into ./agent-chats/assets/ per `assets` (default none: `[name #N]` placeholders; content-sha filenames, relative-path links from the .md), refreshes viewer.css/viewer.js, and regenerates ./agent-chats/index.html — the chat-archive landing page — from the .md files on disk (newest first). Path safety: target_dir cannot escape cwd.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *ExportChatMDParams) (*mcp.CallToolResult, any, error) {
		bus.ProveDelivery()
		bus.CancelActiveWait()
		bus.AckLimbo()
		cwd, err := os.Getwd()
		if err != nil {
			return nil, nil, fmt.Errorf("get cwd: %w", err)
		}
		cwdClean := filepath.Clean(cwd)

		slug := slugifyTitle(params.Title)
		if slug == "" {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "error: title is required (a short kebab-case slug, e.g. 'auth-bug-fix')"}},
				IsError: true,
			}, nil, nil
		}

		var rootDir string
		if params.TargetDir != "" {
			rootDir = params.TargetDir
			if !filepath.IsAbs(rootDir) {
				rootDir = filepath.Join(cwd, rootDir)
			}
			rootDir = filepath.Clean(rootDir)
			rel, err := filepath.Rel(cwdClean, rootDir)
			if err != nil || strings.HasPrefix(rel, "..") || rel == ".." {
				return &mcp.CallToolResult{
					Content: []mcp.Content{&mcp.TextContent{Text: fmt.Sprintf("error: target_dir %q is outside the current working directory %q", params.TargetDir, cwdClean)}},
					IsError: true,
				}, nil, nil
			}
		} else {
			rootDir = filepath.Join(cwd, "agent-chats")
		}

		mode := chatAssetMode
		if params.Assets != "" {
			var ok bool
			if mode, ok = parseAssetMode(params.Assets); !ok {
				return &mcp.CallToolResult{
					Content: []mcp.Content{&mcp.TextContent{Text: fmt.Sprintf("error: assets %q must be one of none, small, original", params.Assets)}},
					IsError: true,
				}, nil, nil
			}
		}

		events := bus.History()
		mdPath, warnings, err := runChatMarkdownExport(rootDir, slug, events, chatAgent(), version+" ("+commit+")", mode, time.Now())
		if err != nil {
			return nil, nil, err
		}

		summary := fmt.Sprintf("Exported chat to %s. Open %s in a browser to browse the archive.",
			mdPath, filepath.Join(rootDir, "index.html"))
		if len(warnings) > 0 {
			summary += fmt.Sprintf("\n\n%d warning(s):\n- %s", len(warnings), strings.Join(warnings, "\n- "))
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: summary}},
		}, nil, nil
	})
}

// registerOrchestratorTools registers tools on a separate MCP server for
// external orchestrators (e.g. swe-swe server) to interact with the chat.
// chatNudgeText is the line typed into an agent's terminal to make it notice a
// queued chat message. agent-chat owns the wording: the browser reads it from
// the page config (CHAT_NUDGE_TEXT) and an embedder that nudges headlessly reads
// it from agent_waiting's "nudge" field, so a change here reaches both without
// either having to be told. It names the MCP server because an agent handed
// several tool groups at once has more than one plausible send_message to pick
// from. It is the one wake-up line for every path — first message, interrupt,
// stop word, /compact, and the tail of the /clear resume line — so the fallback
// sentence covers a nudge that races the drain: the agent that finds the queue
// empty still acts on the message that woke it, but not twice.
const chatNudgeText = "agent-chat mcp: check_messages and report progress before you start. If nothing new comes back, the last user message is your instruction, unless you are already on it"

// agentWaitingJSON is agent_waiting's reply: whether a pushed message would be
// read now, and the exact line to type if it would not.
func agentWaitingJSON(bus *EventBus) ([]byte, error) {
	return json.Marshal(map[string]any{
		"waiting": bus.HasActiveWait(),
		"nudge":   chatNudgeText,
	})
}

func registerOrchestratorTools(server *mcp.Server, bus *EventBus) {
	type PushMessageParams struct {
		Text  string       `json:"text" jsonschema:"Message text to inject into the chat"`
		Files []PushedFile `json:"files,omitempty" jsonschema:"Files to attach, already uploaded to an agent-chat on this machine"`
		// Set by swe-swe's server when another agent session sends the message.
		FromName    string `json:"from_name,omitempty" jsonschema:"Name of the agent session that wrote the message. Without from_name and from_session the message is the user's own."`
		FromSession string `json:"from_session,omitempty" jsonschema:"Address of that session, for a reply"`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "send_chat_message",
		Description: "Send a message into the agent's chat queue, as if a user sent it from the browser, or as another agent session's when from_session says so.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *PushMessageParams) (*mcp.CallToolResult, any, error) {
		if params.Text == "" && len(params.Files) == 0 {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "error: text is required"}},
				IsError: true,
			}, nil, nil
		}
		text, files := adoptAsideFiles(params.Text)
		text, pushed := adoptPushedFiles(text, params.Files)
		files = append(files, pushed...)
		bus.ReceiveUserCommand(sessionSender(params.FromName, params.FromSession), "", text, files, "")
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: "message pushed"}},
		}, nil, nil
	})

	// agent_waiting lets an orchestrator tell "the agent will receive this"
	// from "this is sitting in a queue nobody is reading". A message pushed
	// while no agent is parked stays unread until something types into the
	// agent's terminal -- the browser UI does that itself, so headless callers
	// (MCP, automation) otherwise have no wake-up at all.
	//
	// Deliberately does NOT cancel the active wait the way agent-facing tools
	// do: asking the question must not consume the answer.
	mcp.AddTool(server, &mcp.Tool{
		Name:        "agent_waiting",
		Description: "Report whether an agent is currently parked in a blocking send_message, i.e. whether a message pushed now would be delivered to it rather than left unread in the queue. Poll this after send_chat_message to decide whether the agent needs to be woken.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *struct{}) (*mcp.CallToolResult, any, error) {
		data, err := agentWaitingJSON(bus)
		if err != nil {
			return nil, nil, fmt.Errorf("marshal agent_waiting: %w", err)
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(data)}},
		}, nil, nil
	})

	type GetHistoryParams struct {
		Cursor int64 `json:"cursor,omitempty" jsonschema:"Return events with seq > cursor. 0 returns all."`
	}

	mcp.AddTool(server, &mcp.Tool{
		Name:        "get_chat_history",
		Description: "Get chat event history. Returns all events since the given cursor (sequence number).",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *GetHistoryParams) (*mcp.CallToolResult, any, error) {
		events := bus.EventsSince(params.Cursor)
		data, err := json.Marshal(events)
		if err != nil {
			return nil, nil, fmt.Errorf("marshal events: %w", err)
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(data)}},
		}, nil, nil
	})

	type EmptyParams struct{}

	// chatlog_status / chatlog_optout are mirrored here for orchestrators that
	// need to offer "discard or commit this chat log?" at end-of-session. They
	// deliberately do NOT touch the bus wait state the way the agent-facing
	// copies do: an orchestrator asking about the log must never cancel a
	// send_message the agent is currently blocked on.
	mcp.AddTool(server, &mcp.Tool{
		Name:        "chatlog_status",
		Description: "Report this session's streaming chat-log export: whether it is enabled, the current .md path, whether it has been titled, stopped or opted out, and whether the file is still on disk. The path MOVES when set_chat_title renames an untitled export, so re-read it rather than caching. This is the only reliable way to map a session to its .md -- the filename carries the host session uuid only while untitled, and the `session:` header is a hash of the event-log path, not the host session id.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *EmptyParams) (*mcp.CallToolResult, any, error) {
		data, err := json.Marshal(chatStream.Status())
		if err != nil {
			return nil, nil, fmt.Errorf("marshal status: %w", err)
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(data)}},
		}, nil, nil
	})

	mcp.AddTool(server, &mcp.Tool{
		Name:        "chatlog_optout",
		Description: "Stop this session's streaming chat-log export and delete its .md file (assets are left alone -- their content-sha names may be shared by other sessions; index.html is regenerated). Idempotent. Use when the user chooses to discard the chat log, e.g. while ending the session.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *EmptyParams) (*mcp.CallToolResult, any, error) {
		if chatStream == nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "streaming chat-log export is not enabled — nothing to discard"}},
			}, nil, nil
		}
		if chatStream.Status().OptedOut {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "chat log was already discarded"}},
			}, nil, nil
		}
		if err := chatStream.Optout(); err != nil {
			return nil, nil, err
		}
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: "chat log discarded: export stopped and this session's .md deleted"}},
		}, nil, nil
	})
}
