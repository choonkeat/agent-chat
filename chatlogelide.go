package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// After a `/clear-and-then` the fresh agent re-reads the conversation. Most of
// a chat log is what the agent said, and most of that is not needed to carry
// on, so it is given a copy with every user message whole and the agent's
// turns cut down to how each one ended. Line numbers point back into the full
// log, which stays the record.

// elidedTailRunes is how much of the agent bubble just before a user message
// survives: enough to hold the question that a "Do it" or "Both" answers.
const elidedTailRunes = 300

var errUnparseableChatLog = errors.New("not a chat log this version can cut")

// chatLogBubble is one turn of an exported .md. Line numbers are 1-based.
type chatLogBubble struct {
	user        bool
	line        int      // the **USER** / **AGENT** line
	end         int      // last non-blank line
	body        []string // blockquote lines, one level of `> ` removed
	attachments []string // readable references to the attached files
	replies     []string // quick-reply lines, `- ` kept
}

var (
	// The exact lines imageBlock writes.
	exportImageRe = regexp.MustCompile(`^<a href="(\./assets/[^"]+)" style="[^"]*"><img src="[^"]+" alt="([^"]*)" style="[^"]*"></a>$`)
	exportFileRe  = regexp.MustCompile(`^\[([^\]]*)\]\((\./assets/[^)]+)\)$`)
)

const exportImagesOpen = `<div style="display:flex;flex-wrap:wrap;gap:8px;">`

// parseChatLog splits an exported .md into bubbles. It is strict: any line
// renderChatBubble could not have written (hand-edited or legacy logs) is an
// error, because guessing could drop something the user said.
func parseChatLog(md, assetBase string) ([]chatLogBubble, error) {
	lines := strings.Split(md, "\n")
	at := func(i int) string {
		if i < 0 || i >= len(lines) {
			return ""
		}
		return lines[i]
	}
	// Content is `> `-quoted so a pasted **USER** never sits at column 0; the
	// neighbours are checked as well because quick replies are not quoted.
	starts := func(i int) bool {
		if l := lines[i]; l != "**USER**" && l != "**AGENT**" {
			return false
		}
		prev := at(i - 1)
		return at(i+1) == "" && (prev == "" || isElapsedLine(prev))
	}

	var bubbles []chatLogBubble
	var b *chatLogBubble
	inReplies := false
	for i, l := range lines {
		if starts(i) {
			bubbles = append(bubbles, chatLogBubble{user: l == "**USER**", line: i + 1, end: i + 1})
			b = &bubbles[len(bubbles)-1]
			inReplies = false
			continue
		}
		if b == nil || l == "" {
			continue // the file header, or spacing
		}
		if isElapsedLine(l) && i+1 < len(lines) && starts(i+1) {
			continue // belongs to the bubble below
		}
		switch {
		case inReplies:
			b.replies = append(b.replies, l) // a multi-line reply runs on unquoted
		case l == ">":
			b.body = append(b.body, "")
		case strings.HasPrefix(l, "> "):
			text := l[2:]
			if m := exportImageRe.FindStringSubmatch(text); m != nil {
				b.attachments = append(b.attachments, fmt.Sprintf("[image: %s](%s)", m[2], filepath.Join(assetBase, m[1])))
				b.body = trimImagesOpen(b.body)
			} else if m := exportFileRe.FindStringSubmatch(text); m != nil {
				b.body = append(b.body, fmt.Sprintf("[%s](%s)", m[1], filepath.Join(assetBase, m[2])))
			} else if text == "</div>" && len(b.attachments) > 0 {
				// closes the images div
			} else {
				b.body = append(b.body, text)
			}
		case l == "[Quick replies]" && !b.user:
			inReplies = true
		default:
			return nil, fmt.Errorf("%w: line %d", errUnparseableChatLog, i+1)
		}
		b.end = i + 1
	}
	if len(bubbles) == 0 {
		return nil, fmt.Errorf("%w: no turns", errUnparseableChatLog)
	}
	return bubbles, nil
}

func isElapsedLine(l string) bool {
	return strings.HasPrefix(l, "<small>took ") && strings.HasSuffix(l, "</small><br>")
}

// trimImagesOpen drops the div line (and the blank above it) that introduced
// the image just read.
func trimImagesOpen(body []string) []string {
	if n := len(body); n > 0 && body[n-1] == exportImagesOpen {
		body = body[:n-1]
		if n = len(body); n > 0 && body[n-1] == "" {
			body = body[:n-1]
		}
	}
	return body
}

// elideChatLog returns the cut-down copy of the chat log md, whose full text
// is at fullPath.
func elideChatLog(md, fullPath string) (string, error) {
	assetBase := filepath.Dir(fullPath)
	bubbles, err := parseChatLog(md, assetBase)
	if err != nil {
		return "", err
	}

	// The instruction being handed over is recorded before the agent resumes,
	// so the last exchange is found by the last agent message, not by the end
	// of the file.
	last := len(bubbles) - 1
	for last >= 0 && bubbles[last].user {
		last--
	}

	var out strings.Builder
	fmt.Fprintf(&out, "Earlier conversation with the user, shortened. Full log: %s\n\n", fullPath)
	out.WriteString("Every user message is here whole. Most of what the agent said is cut; each\n" +
		"[agent: lines ...] mark gives its lines in the full log and how it ended. Something\n" +
		"the user agreed to with a short \"yes\" may be inside a cut: open those lines, or\n" +
		"search the full log for agreed rules, errors and decisions, before relying on memory.\n" +
		"This is history only. What to do next comes from check_messages.\n\n")

	for i := 0; i < len(bubbles); {
		if bubbles[i].user {
			writeWholeBubble(&out, "USER", bubbles[i])
			i++
			continue
		}
		j := i
		for j+1 < len(bubbles) && !bubbles[j+1].user {
			j++
		}
		if i <= last && last <= j {
			for _, b := range bubbles[i : j+1] {
				writeWholeBubble(&out, "AGENT", b)
			}
		} else {
			writeCutRun(&out, bubbles[i:j+1])
		}
		i = j + 1
	}
	return out.String(), nil
}

func writeWholeBubble(out *strings.Builder, who string, b chatLogBubble) {
	fmt.Fprintf(out, "%s (line %d):\n", who, b.line)
	if text := append(append([]string{}, b.body...), b.attachments...); len(text) > 0 {
		out.WriteString(blockquoteText(strings.Join(text, "\n")) + "\n")
	}
	writeReplies(out, b)
	out.WriteString("\n")
}

func writeCutRun(out *strings.Builder, run []chatLogBubble) {
	b := run[len(run)-1]
	text := strings.TrimSpace(strings.Join(b.body, "\n"))
	r := []rune(text)
	cut := len(r) > elidedTailRunes
	if cut {
		text = "..." + string(r[len(r)-elidedTailRunes:])
	}
	how := "cut, ends with"
	if len(run) == 1 && !cut && len(b.attachments) == 0 {
		how = "whole"
	}
	fmt.Fprintf(out, "[agent: lines %d-%d %s]\n", run[0].line, b.end, how)
	if text != "" {
		out.WriteString(blockquoteText(text) + "\n")
	} else {
		out.WriteString("(attachments only)\n")
	}
	writeReplies(out, b)
	out.WriteString("\n")
}

func writeReplies(out *strings.Builder, b chatLogBubble) {
	if len(b.replies) > 0 {
		out.WriteString("[Quick replies]\n" + strings.Join(b.replies, "\n") + "\n")
	}
}

// WriteElided writes the cut-down copy of this session's log to a private temp
// file and returns its path, or "" when the full log should be read instead:
// it cannot be read or parsed, or cutting it would not make it smaller. It
// lives outside the export directory because that one is tracked by git.
func (s *chatLogStream) WriteElided() string {
	s.mu.Lock()
	mdPath, session := s.mdPath, s.meta.Session
	data, err := os.ReadFile(mdPath)
	s.mu.Unlock()
	if err != nil {
		return ""
	}
	if abs, err := filepath.Abs(mdPath); err == nil {
		mdPath = abs
	}
	text, err := elideChatLog(string(data), mdPath)
	if err != nil {
		log.Printf("agent-chat: chat log not shortened, the full one will be read: %v", err)
		return ""
	}
	if len(text) >= len(data) {
		return ""
	}
	dst, err := writePrivateTemp("agent-chat-elided-"+slugifyTitle(session)+".md", text)
	if err != nil {
		log.Printf("agent-chat: chat log not shortened, the full one will be read: %v", err)
		return ""
	}
	return dst
}

// writePrivateTemp replaces name in the temp directory with text. Created
// under a random name (mode 0600) and renamed into place: the temp directory
// is shared, so a file or symlink someone else left at that name must be
// replaced, never written through.
func writePrivateTemp(name, text string) (string, error) {
	f, err := os.CreateTemp("", "agent-chat-elided-*.partial")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name()) // no-op once renamed
	_, err = f.WriteString(text)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", err
	}
	dst, err := filepath.Abs(filepath.Join(os.TempDir(), name))
	if err != nil {
		return "", err
	}
	return dst, os.Rename(f.Name(), dst)
}
