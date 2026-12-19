package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Side-conversation logs (Ask aside phase 4). When the ORIGINAL chat's log is
// committed, swe-swe freezes each side chat brought back to it so the same
// commit carries a clean copy; when a frozen side chat is brought back again,
// swe-swe re-opens it. Both are orchestrator calls: unlike the agent-facing
// chatlog_close they never touch the wait state, because the side agent may
// be blocked on send_message at that moment.

// Reopen re-arms a log frozen by chatlog_close, rewriting it from full
// history so messages from the frozen period are backfilled. A log that is
// not frozen, or was discarded (chatlog_optout), is left as it is.
func (s *chatLogStream) Reopen(history []Event) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.optedOut:
		return "chat log was discarded; left discarded", nil
	case !s.stopped:
		return "chat log is not frozen; nothing to reopen", nil
	}
	if err := s.setTitleLocked(s.meta.Slug, history); err != nil {
		return "", err
	}
	return "chat log reopened: " + s.mdPath, nil
}

// orchestratorChatlogClose freezes the log and returns {"paths": [...]}
// relative to cwd when inside it. title names a still-untitled log; an
// already-titled log keeps its name whatever is passed.
func orchestratorChatlogClose(s *chatLogStream, title string, history []Event, cwd string) (string, error) {
	if s == nil {
		return "", fmt.Errorf("streaming chat-log export is not enabled (AGENT_CHAT_EXPORT_DIR unset)")
	}
	if s.Status().Titled {
		title = ""
	}
	paths, err := s.CloseOut(title, history)
	if err != nil {
		return "", err
	}
	for i, p := range paths {
		if rel, err := filepath.Rel(cwd, p); err == nil && !strings.HasPrefix(rel, "..") {
			paths[i] = rel
		}
	}
	data, err := json.Marshal(map[string][]string{"paths": paths})
	return string(data), err
}

func orchestratorChatlogReopen(s *chatLogStream, history []Event) (string, error) {
	if s == nil {
		return "streaming chat-log export is not enabled; nothing to reopen", nil
	}
	return s.Reopen(history)
}

func registerSideLogTools(server *mcp.Server, bus *EventBus) {
	type closeParams struct {
		Title string `json:"title,omitempty" jsonschema:"Names the log only while it is still untitled; an already-titled log keeps its name"`
	}
	mcp.AddTool(server, &mcp.Tool{
		Name:        "chatlog_close",
		Description: "Freeze this session's streaming chat-log export so it can be committed (same as the agent's chatlog_close, without touching the agent's wait state). Returns JSON {\"paths\": [...]} to git add, relative to this agent-chat's working directory when inside it.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *closeParams) (*mcp.CallToolResult, any, error) {
		cwd, _ := os.Getwd()
		out, err := orchestratorChatlogClose(chatStream, params.Title, bus.History(), cwd)
		if err != nil {
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "error: " + err.Error()}}, IsError: true}, nil, nil
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: out}}}, nil, nil
	})
	type reopenParams struct{}
	mcp.AddTool(server, &mcp.Tool{
		Name:        "chatlog_reopen",
		Description: "Re-open a chat log frozen by chatlog_close, rewriting it from full history (messages sent while frozen are backfilled). A log that is not frozen, or was discarded, is left alone.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, params *reopenParams) (*mcp.CallToolResult, any, error) {
		out, err := orchestratorChatlogReopen(chatStream, bus.History())
		if err != nil {
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: "error: " + err.Error()}}, IsError: true}, nil, nil
		}
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: out}}}, nil, nil
	})
}
