package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Card is the payload of a "card" event: something an embedder posts into
// this chat for the USER to read, not a message for the agent. The only kind
// today is "bringBack": swe-swe's Bring back, reporting a side conversation
// (started with Ask aside from this chat) back to it.
//
// A card never enters the agent's queue. The browser shows it and, when it
// arrives live, puts the summary in the text box; the user edits and sends
// that, so the agent sees the link and summary as the user's own message.
type Card struct {
	Kind         string `json:"kind"`
	ChildSession string `json:"child_session,omitempty"`
	ChildURL     string `json:"child_url"`
	LogPath      string `json:"log_path,omitempty"`
	Quote        string `json:"quote,omitempty"`
	MessageCount int    `json:"message_count,omitempty"`
	Summary      string `json:"summary"`
}

// postCard validates c and publishes it as a persisted "card" event.
func postCard(bus *EventBus, c Card) error {
	if c.Kind != "bringBack" {
		return fmt.Errorf("unknown card kind %q (want bringBack)", c.Kind)
	}
	if strings.TrimSpace(c.ChildURL) == "" {
		return fmt.Errorf("child_url is required")
	}
	if strings.TrimSpace(c.Summary) == "" {
		return fmt.Errorf("summary is required")
	}
	bus.Publish(Event{Type: "card", Card: &c})
	return nil
}

// cardChatLogBlock is the card in the md chat log. The side log's path is
// written out in full: committing this log later reads it back from here.
func cardChatLogBlock(c *Card) string {
	var b strings.Builder
	head := "[side session](" + c.ChildURL + ")"
	if c.MessageCount > 0 {
		head += fmt.Sprintf(" · %d messages", c.MessageCount)
	}
	if c.LogPath != "" {
		head += " · log: `" + c.LogPath + "`"
	}
	b.WriteString(head)
	if q := strings.TrimSpace(c.Quote); q != "" {
		b.WriteString("\n\nQuote:\n\n" + q)
	}
	b.WriteString("\n\nSummary:\n\n" + strings.TrimSpace(c.Summary))
	return "**SIDE CONVERSATION**\n\n" + blockquoteText(b.String()) + "\n\n"
}

// registerCardTool adds post_card to the orchestrator server (the embedder's
// endpoint, never the agent's).
func registerCardTool(server *mcp.Server, bus *EventBus) {
	mcp.AddTool(server, &mcp.Tool{
		Name:        "post_card",
		Description: "Post a card into this chat for the user (not the agent): kind=bringBack reports a side conversation back to the chat it was started from. Shown in the chat, kept in the chat log, and when it arrives live its summary is put in the user's text box for them to edit and send. Never queued for the agent.",
	}, func(ctx context.Context, req *mcp.CallToolRequest, c *Card) (*mcp.CallToolResult, any, error) {
		if err := postCard(bus, *c); err != nil {
			return &mcp.CallToolResult{
				Content: []mcp.Content{&mcp.TextContent{Text: "error: " + err.Error()}},
				IsError: true,
			}, nil, nil
		}
		data, _ := json.Marshal(map[string]string{"status": "card posted"})
		return &mcp.CallToolResult{
			Content: []mcp.Content{&mcp.TextContent{Text: string(data)}},
		}, nil, nil
	})
}
