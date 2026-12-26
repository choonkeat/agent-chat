# Agent Chat

An MCP server that gives your AI agent a rich chat interface. Instead of reading raw tool calls in a terminal, your users get a rendered conversation with markdown, code blocks, quick reply buttons, and voice support.

This is the MCP that powers the **Agent Chat** tab in [swe-swe](https://swe-swe.netlify.app/).

<table>
<tr>
<td><strong>Agent Terminal</strong></td>
<td><strong>Agent Chat</strong></td>
</tr>
<tr>
<td><img src="www/screenshot-terminal.png" alt="Agent Terminal — raw tool calls and diffs" width="480"></td>
<td><img src="www/screenshot-chat.png" alt="Agent Chat — rich rendered conversation" width="480"></td>
</tr>
</table>

Same conversation, two views. The terminal shows MCP tool calls and code diffs. Agent Chat renders the same content as a rich, interactive chat.

## Features

- **Rich markdown** — messages render with full markdown, syntax-highlighted code blocks, and blockquotes
- **File drag & drop** — drop files into the chat to share them with the agent
- **Images in messages** — agents can include screenshots and images inline
- **Voice conversation** — speak to your agent and hear responses via text-to-speech. A message is sent after 10 quiet seconds, with a soft sound after 3; talk again and the words are added. Say "wait" or "hold on" for as long as you need and "send it" when done, or "stop stop stop" to end the mode
- **Speak messages aloud** — keep typing and hear the agent's replies and progress updates, and messages from others with their name: main text only, no code, tables or web addresses. Turning it on or off applies to every session; the one you looked at last does the speaking, once you have tapped or typed in it. Come back to another one and it reads the newest message you missed there. On phones and tablets the screen stays on meanwhile (inside swe-swe, once it allows this). Both modes are in the menu behind the conversation icon, with the voice and speed
- **Quick replies** — agents can offer clickable response buttons for common actions
- **Permission prompts in chat** — when Claude Code is launched with `--dangerously-load-development-channels server:swe-swe-agent-chat`, tool-use permission prompts are intercepted from stdin and surfaced as Allow/Deny quick replies in the chat UI (and spoken aloud in voice mode), instead of blocking on a TUI prompt

## How it works

Agent Chat runs as an MCP server alongside your AI agent. The agent calls tools like `send_message`, `send_progress`, and `check_messages` to communicate with the user through a browser-based chat UI.

```
Agent (Claude, etc.)
  │
  ├─ send_message("Here's what I found...")  →  Chat UI shows rich message
  ├─ send_progress("Working on it...")       →  Chat UI shows progress indicator
  └─ check_messages()                        ←  Chat UI returns user's reply
```

## MCP Tools

| Tool | Description |
|------|-------------|
| `send_message` | Send a message and wait for user response. Supports quick reply buttons. |
| `send_verbal_reply` | Send a spoken reply in voice mode (text-to-speech). |
| `send_progress` | Send a non-blocking progress update. |
| `send_verbal_progress` | Send a non-blocking spoken progress update. |
| `check_messages` | Non-blocking check for queued user messages. |
| `request_secret` | Ask the user for a secret (API key, password, private key) in a pop-up. The value never comes back to the agent; see [Secrets](#secrets). |
| `set_chat_title` | Name the streaming chat-log export (see below): renames the auto-written `…-untitled.md` to `…-{slugified-title}.md` and rewrites its header. Call again anytime to rename; also re-enables the export after `chatlog_optout`. |
| `chatlog_close` | Close out the streaming chat-log export for a clean git commit: freezes this session's `.md` (kept, unlike `chatlog_optout`), regenerates `index.html`, and returns the exact paths to `git add` (gitignored generated files left out). Requires a `title` while the file is still untitled; never renames an already-titled file. `set_chat_title` re-opens with a full-history backfill. |
| `chatlog_optout` | Stop the streaming chat-log export for this session and delete its `.md` (assets are left — content-sha names may be shared; `index.html` regenerated). |
| `export_chat_md` | Manually export the current chat as a markdown file (script-style `**USER**` / `**AGENT**` markers that render as iMessage-style left/right bubbles via a sibling `index.html` and as a normal markdown doc on GitHub/GitLab). Writes `./agent-chats/YYYY-MM-DD-NN-{title}.md`, archives attachments to `./agent-chats/assets/` per `AGENT_CHAT_EXPORT_ASSETS` (or its `assets` param; default `none` = placeholders), refreshes `viewer.css` / `viewer.js`, and regenerates the chat-archive `index.html`. The manual escape hatch when the streaming export (below) is enabled. |

## Secrets

The agent calls `request_secret` with a name and a reason. A pop-up over the
chat takes the value, hidden as dots, several lines allowed. The value is kept
in agent-chat's memory until agent-chat stops. It is never put in the chat, the
chat log, the event log or the tool result. The agent then runs one command
with it:

```
agent-chat with-secret STRIPE_KEY -- sh -c 'curl -H "Authorization: Bearer $STRIPE_KEY" https://api.stripe.com/v1/balance'
```

The command gets the secret as an environment variable, and exact copies of it
(for a multi-line secret, also each line of 8 or more characters) are replaced
with `[STRIPE_KEY hidden]` in what it prints.

The chat hides saved secrets too. Any message that contains one, from the agent
or the user, is shown and recorded with `[STRIPE_KEY hidden]` instead: on screen,
in the event log, in the streamed chat log and so in exports and downloads. Its
base64 and URL-encoded forms are hidden as well. If the secret was already in
the chat before it was saved, saving it cleans those earlier copies, reloads
open pages and posts a note: copies already committed, downloaded or exported
are not changed, so rotate it. Not covered: secrets shorter than 8 characters
(the pop-up says so), other changed forms, attachments, and tool pages' own
content. The agent still receives what the user typed. After agent-chat
restarts it has forgotten the secret, so it can no longer hide new copies.

`with-secret` fetches the value from agent-chat over a socket file that only
your account can open, not over the chat port. There is one in a private
`agent-chat-<user id>` folder in the temp folder and one in agent-chat's cache
folder; either is enough, so a home folder on a network disk or shared between
containers does not break it. Agent-chat checks that one works before it shows
the pop-up. On Linux and macOS, agent-chat
also checks which program is asking and answers only programs started by its
own agent: agent-chat's session leader, normally the agent itself. Agents in
other sessions on the same machine are refused. On Windows the socket file is
the only check.

When agent-chat is started by something other than the agent, it takes that
starter as its agent. In swe-swe's MCP-less mode (`--without-mcp`), swe-swe
starts agent-chat, so every swe-swe session passes the check, and on a host
install anything else started from the same terminal as swe-swe may pass too.
Other user accounts are still refused by the socket file. If agent-chat leads
its own session (started with `setsid`), it gives secrets to no one.

This prevents accidental leaks, not deliberate ones. The agent runs as the same
user, so it can have a command write the secret to a file, send it somewhere or
print it in a changed form. Prefer a secret you can rotate or a key with
limited scope, and open the chat over https when it is not on your own machine.

## Chat commands

Typed by the user in the chat input, handled by the browser — these never reach
the agent as messages. They need agent-chat to be running inside a host that
owns the agent's terminal (swe-swe); standalone, they report that and do
nothing.

| Command | Effect |
|---------|--------|
| `stop` (also `wait`, `cancel`, `hold on`, `abort`, `halt`, `pause`) | Interrupts the agent's current turn and nudges it to `check_messages`. |
| `/clear-and-then <instruction>` | Resets the agent's context, then hands it `<instruction>`. The message is recorded as typed — command and all — in the chat and the streaming chat log, so a log read later shows where the agent was reset; the agent itself is handed only `<instruction>`, from the message queue. It comes back with a line naming a shortened copy of the log as its context, so the conversation survives the reset even though the agent's own memory does not. The copy keeps every user message and the last exchange whole, and cuts each earlier agent turn to its last 300 characters and quick replies, with line numbers into the full log, which the line also names. It is a private file in the temp directory, rewritten at each reset; a short log, or one that cannot be parsed, is read in full instead. A bare `/clear` resets with no follow-up instruction, and is recorded too. Requires the streaming export (below); without it the reset still happens but the earlier conversation is gone. See `docs/adr/2026-08-02-clear-prefix-context-reset.md`. |
| `/compact-and-then <instruction>` | Same sequence as `/clear-and-then`, but the agent summarises its context instead of losing it. Recorded the same way; the agent is woken with the ordinary nudge once the summary has had time to finish — there is no chat-log resume line, because the summary is the context. A bare `/compact` summarises with no follow-up instruction. |
| `/` at the start of a message | Offers the four commands above, ahead of whatever the `/` autocomplete provider (if any) returns. Elsewhere in a message `/` means whatever the provider says, or nothing. |
| `clear context` → `yes` | The older confirm-then-reset flow. Resets only; nothing is handed back. |

## Streaming chat-log export

Set `AGENT_CHAT_EXPORT_DIR` (e.g. `agent-chats`, resolved relative to the
working directory — it cannot escape it, except that an absolute path may point
into the main checkout of the same git repo, so worktree sessions can share one
archive) and the markdown archive writes
itself, no `export_chat_md` call needed:

- **Every chat bubble is appended to `{date}-{NN}-untitled.md` the moment it
  happens** (`{date}-{NN}-untitled-{SESSION_UUID}.md` when a `SESSION_UUID`
  env var identifies the host session), and its attachments are handled at
  that same moment, while the upload files still exist.
- **Attachments are NOT archived by default** — screenshots grow a repo (or
  its git-LFS quota) fast. `AGENT_CHAT_EXPORT_ASSETS` picks what happens:
  - `none` (default): images and binary files become `[image.png #3]`
    placeholders, numbered per chat; plain-text attachments (pasted long text)
    are still copied, since they are part of the conversation.
  - `small`: PNG/JPEG images are downscaled to 1280px on the long edge and
    re-encoded (JPEG; PNG when transparent), only when that is smaller.
  - `original`: every attachment copied byte-for-byte (the pre-0.15 behaviour).

  Copied files go into the `assets/` directory beside the `.md` (content-sha
  filenames). `export_chat_md` follows the same setting; its `assets`
  parameter overrides it for one export.
- **A new chat is filed the way the archive already is.**
  A chat can live flat in the archive root, or one directory per month:

  ```
  agent-chats/
    index.html                     ← landing page, always at the root
    assets/viewer.css, viewer.js   ← one copy for the whole archive
    2026-08-15-01-some-title.md    ← flat
    assets/2026-08-15-01-1-{sha}.png
    2026-08/                       ← month layout
      15-01-another-title.md
      assets/2026-08-15-01-2-{sha}.png
  ```

  Listing, session resume and daily `NN` numbering all read both shapes, so a
  mixed archive is correct. Where a *new* export goes follows the archive:
  flat until the archive holds at least one chat in a month directory, by
  month from then on. So one person migrating (below) and committing switches
  every copy that writes to that archive, with nothing to set per machine.
  Pin it with `-chatlog-layout=flat` or `=month` (or
  `AGENT_CHAT_CHATLOG_LAYOUT`) — pin `flat` while anyone still runs a copy too
  old to see month directories: such a copy regenerating `index.html` drops
  every file it cannot see.
- **`agent-chat migrate-chatlogs`** files an existing flat archive by month —
  it prints the `git mv` lines, and `-apply` runs them and regenerates
  `index.html`. Attachments keep their full-date basenames and are routed by
  what the markdown links to, so migrating rewrites no file content and a
  chat's `./assets/…` links resolve identically on GitHub and in the viewer.
- The agent names the file via `set_chat_title` (renames + header rewrite;
  callable again to rename). `chatlog_optout` stops the export for the session
  and deletes its `.md`.
- To commit the archive without it going dirty on the next reply, the agent
  calls `chatlog_close` (optionally titling in the same call), which freezes
  the `.md` and returns the exact paths to `git add`. Freezing loses nothing:
  the JSONL event log keeps recording, and `set_chat_title` re-opens the
  export with a full-history rewrite that backfills anything that arrived
  while frozen.
- `index.html` — the archive landing page — is **regenerated from the `.md`
  files on disk**, never patched incrementally. That makes it merge-friendly:
  on a git conflict in `index.html`, accept either side (or delete the file);
  the next export regenerates it correctly. Duplicate daily `NN`s from
  parallel branches are fine — the regenerated index lists both, and
  content-sha asset names never clobber.
- `index.html` is a **tracked** file, so it is only rewritten when the export
  set changes in a committable way: `chatlog_close`, `chatlog_optout`,
  `export_chat_md`, or a `set_chat_title` that renames an export already in
  the manifest. Streaming appends never touch it, and still-`untitled`
  exports are never listed — otherwise every live session would leave the
  working tree dirty with links to untracked files that `set_chat_title` is
  about to rename.
- **The three generated files stay out of git in a new archive.** When
  agent-chat creates the archive directory inside a git repo, it also writes
  `agent-chats/.gitignore`:

  ```
  /index.html
  /assets/viewer.css
  /assets/viewer.js
  ```

  Nothing else under `assets/` is generated — attachments cannot be rebuilt,
  so never ignore the directory. `-chatlog-gitignore=off` (or
  `AGENT_CHAT_CHATLOG_GITIGNORE=off`) keeps the file from being written, for
  a team that wants the bubble view committed: it then exists in a fresh
  clone and on a site published straight from the repo, which an ignored one
  does not.

  An ignored `index.html` is regenerated every time agent-chat starts with
  the streaming export on (the viewer files always are), so chats a
  `git pull` brought in are listed without anyone exporting. That runs in the
  background; the chat does not wait for it. `chatlog_close` leaves ignored
  files out of the paths it returns, and includes the `.gitignore`.
- **An archive that already exists is never switched** — an ignore rule does
  nothing to files git already tracks, and a teammate on agent-chat ≤ 0.16.0
  gets those three paths from `chatlog_close`, which `git add` refuses once
  they are ignored. To switch one deliberately, after everyone has updated:
  add the `.gitignore` above, then
  `git rm --cached agent-chats/index.html agent-chats/assets/viewer.css agent-chats/assets/viewer.js`.
- The header comment carries a `session:` line, so a restarted process
  (same `AGENT_CHAT_EVENT_LOG`) resumes appending to its own file instead of
  minting a new one.
- Nothing is ever auto-committed — the export sits in the working tree.

## Installation

Add as an MCP server to Claude Code:

```bash
claude mcp add agent-chat -- npx -y @choonkeat/agent-chat
```

Or run standalone (HTTP-only mode):

```bash
npx -y @choonkeat/agent-chat --no-stdio-mcp
```

The chat UI opens automatically in your browser.

### Environment variables

| Variable | Description |
|----------|-------------|
| `AGENT_CHAT_PORT` | Fixed port for the HTTP server (default: random) |
| `AGENT_CHAT_EVENT_LOG` | Path to a JSONL file for event persistence across restarts |
| `AGENT_CHAT_EXPORT_DIR` | Directory for the streaming markdown chat-log export: relative to cwd, or an absolute path inside cwd or the main checkout of its git repo. Unset = disabled; a refused folder is reported in the chat |
| `AGENT_CHAT_EXPORT_ASSETS` | What chat-log exports do with attachments: `none` (default — placeholders; text files still copied), `small` (images downscaled to 1280px), `original` (byte-for-byte) |
| `AGENT_CHAT_CHATLOG_GITIGNORE` | `on` (default) or `off`: whether a newly created chat-log archive inside a git repo gets a `.gitignore` for its three generated files. Same as `-chatlog-gitignore` |
| `AGENT_CHAT_PROMPTS_FILE` | Path to an editable copy of the text wrapped around each user message ([`prompts/agent-reply.tmpl`](prompts/agent-reply.tmpl)). Missing or blank: filled with the built-in rules. Reread on every message; a broken file falls back to the built-in rules and says so in the chat |
| `AGENT_CHAT_UPLOAD_MAX_MB` | Largest file the paperclip / paste upload accepts, in megabytes (decimals allowed). Unset, empty or `0` = no limit (default). Too-large files are refused in the page before sending, and with HTTP 413 by the server; the file chip shows the reason |
| `AGENT_CHAT_DISABLE` | Set to any value to disable tools and HTTP server |

## License

MIT
