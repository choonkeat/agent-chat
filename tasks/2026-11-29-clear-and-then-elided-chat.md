# `/clear-and-then`: resume from an elided chat log

## Why
After `/clear-and-then X` the browser types `resume <chatlog> - read the whole file
for context. ...` (`typeClearResumeLine`, client-dist/app.js). Measured on 5 real
resets: the read costs 6-10k tokens, and grows with the chat (largest log, 106 KB,
would be ~42k). The fixed 48-57k startup floor is separate and out of scope.

User-approved design (2026-11-29): keep every user message, cut agent parts.

Measured on 243 logs (2,222 user bubbles; ~2.4 bytes/token):

| kept | median | p90 | max |
|---|---|---|---|
| everything | 11 KB | 36 KB | 106 KB |
| user only | 0.9 KB | 3 KB | 8.7 KB |
| user + last 300 chars of the agent bubble just before each | 2.7 KB | 7 KB | 21 KB |

14% of user bubbles are <40 chars ("Do it", "Both"), meaningless without the
question before them, so the third row is the design. These numbers exclude the
markers and the uncut last exchange; re-measure the real output.

## What the resumed agent reads
    USER (line 15): Discuss @tasks/...
    [agent: lines 20-55 cut, ends with: "...choose one. (a) ... (b) ..."]
    USER (line 57): Both: update file, then Phase 3

1. Every user message in full, with its line number in the full log.
2. Each run of agent bubbles becomes one marker: line range in the full log, plus the
   last ~300 chars of the final agent bubble and its `[Quick replies]` list.
3. The last exchange before the reset uncut. The new `/clear-and-then X` bubble
   is already in the log by then (record precedes resume), so "last" means
   the last agent message before it.
4. A header naming the full log and saying: open the cut lines or search the full
   file for agreed rules, errors, decisions. A rule the agent proposed and the user
   accepted with "yes" can still sit inside a cut.

## Build
- A Go function over the `.md` text (source: `renderChatBubble` in chatlogexport.go,
  `chatlogstream.go`). Bubbles start at a line exactly `**USER**` / `**AGENT**`;
  content is `> `-quoted, so a pasted `**USER**` must not be taken as a bubble. Handle
  assets/images, legacy logs, verbal bubbles, unparseable files (fall back to the
  full path).
- Write the copy to a temp file outside agent-chats/ (the export folder is git-tracked).
  Mode 0600, per-session name, overwritten each reset.
- `/api/chatlog-path` (`handleChatlogPath`, main.go) returns it additively, `path`
  unchanged; `typeClearResumeLine` uses it when present, else today's line.
- New resume line: read the elided file whole, the full log is at <path>, then the nudge.
  Keep: no `@`, filename fetched at clear time, and the instruction comes from
  the queue only. The last user entry in the copy IS the instruction as recorded:
  the double-answer bug in docs/adr/2026-08-02-clear-prefix-context-reset.md must not
  come back, so do not call the file the instruction.
- `/compact-and-then` is unchanged.
- Must work with any swe-swe: no swe-swe change needed.

## Tests and docs
- Go unit tests for the function; E2E for the typed line; then `make test` (warm CDP
  and free $PORT first, see CLAUDE.md).
- Amend the ADR, README `/clear-and-then` row, CHANGELOG. If agent-received text
  changes, run `make agent-sees` and commit it.
- Verify live: do a real `/clear-and-then` in a demo, check the agent's first reads and
  the token count in the jsonl.

## Out of scope
Pointing at Claude's own jsonl (Claude-only, needs swe-swe help). The fork link loading
pre-clear context (separate swe-swe bug).
