# Changelog

All notable changes to agent-chat are documented in this file.

## [0.33.0] — 2026-12-26

### Changes
- **Come back to a chat and it reads the newest message you missed there**, once,
  with Speak messages aloud on. Older ones are skipped. A chat you have not
  tapped yet reads it after your first tap.

## [0.32.0] — 2026-12-26

### Changes
- **Conversation mode no longer rushes you**: your message goes after 10 quiet
  seconds, with a soft sound after 3. Keep talking and the new words are added.
  The words so far show above the text box.
- **Say "wait" or "hold on" for as long as you need**, then "send it". Pause
  briefly before each. "Hold on" and "wait" on their own no longer interrupt the
  agent; "stop" still does.
- **"Um" and "uh" are left out** of spoken messages.
- **Spoken replies wait** until you have sent the message you are in the middle
  of.

### Fixes
- **Spoken words are kept** if the browser stops listening by itself. If the mic
  stops working, they move to the text box.
- **The mic is off while a message's "Speak aloud" plays**, so it no longer
  hears it.

## [0.31.0] — 2026-12-26

### Changes
- **Speak messages aloud is now one setting for all your sessions**: turn it on
  or off in one and the others follow. Only the session you looked at last
  speaks. A new session needs one tap before the browser allows sound; its
  speaker icon is faded until then.
- **The screen stays on while messages are read aloud**, on phones and tablets,
  until 30 minutes pass without a message, tap or speech (inside swe-swe, needs
  a newer swe-swe).
- **Progress updates and messages from other people are read too**, other
  people's with their name first.
- **Voice and speed are in the conversation icon's menu**, with a new 1.12x
  speed. "Speaking messages aloud" and "Ready" now use your speed too.
- **Failed speech is tried once more**, from the last word reached where the
  browser reports words, or else from the part that failed.

### Fixes
- **Settings carry over between sessions that each have their own web address**,
  such as through the swe-swe tunnel. This covers voice, speed, message style
  and the ding.
- **Stopping the speech yourself** no longer counts as an error.

## [0.30.0] — 2026-12-26

### Changes
- **The mic icon is now a conversation icon with two choices**: Conversation
  mode (voice mode as before) and Speak messages aloud.
- **Speak messages aloud**: keep typing and hear the replies, with the mic off.
  It skips code, tables and web addresses. Typing or tapping the chat stops the
  speech, and the agent keeps working.
- **"Ann joined" and "Ann left"** appear in a shared chat and in its saved log.
  "Left" shows after 5 minutes without a connection.

## [0.29.0] — 2026-12-26

### Changes
- **When another agent session writes in your chat, everyone gets a name and
  icon**: that session has a robot and "(session)" after its name, also in saved
  chats.

## [0.28.0] — 2026-12-26

### Changes
- **A shared swe-swe chat shows who is who**: teammates on the left, each with
  their username and icon, and the agent with its logo (needs a newer swe-swe).
- **A name change** during a shared chat gets its own line, "User4821 is now
  Ann", in the chat and the saved log.
- **"Ann is typing"** appears above the text box in a shared chat.
- **Saved chat logs** show the same names, and the agent's real name instead of
  always "claude" (needs a newer swe-swe).
- **"Agent stuck?" now offers Look and Nudge**: Look opens the agent's terminal,
  and Nudge stops its current work so it reads your messages.
- **The agent is told who each message is from**: you, another user by name, or
  another agent session, whose name shows on its message in the chat (sessions
  need a newer swe-swe).

### Fixes
- **Chats in a git worktree save their log** when `AGENT_CHAT_EXPORT_DIR` points
  into the repo's main folder, and a chat that cannot save its log now says so.

## [0.27.0] — 2026-12-25

### Changes
- **`/`, `@` and `:` lists work in the swe-swe homepage text box** (needs a
  newer swe-swe).
- **Teammates' messages show whose machine they came from** in shared swe-swe
  sessions (needs a newer swe-swe).

### Fixes
- **File names are links even in messages sent before the page was opened.**

## [0.26.0] — 2026-12-24

### Changes
- **Text box for the swe-swe homepage.** The homepage can show just the
  chat's text box, with attachments and the mic, before any session is
  running. Send starts a session with your message and files. If it cannot
  start, your text and files stay in the box with the reason. Needs a
  swe-swe that supports it; older swe-swe never shows it.
- **Session links open in the same page on the homepage.** When the chat is
  shown there, clicking a link to a swe-swe session no longer opens a new
  tab. Needs a swe-swe that supports it.

### Fixes
- **The text box fits its contents on phones.** An empty box now shows the
  whole hint when it wraps to a second line, and the box is resized when
  you rotate the screen.

## [0.25.0] — 2026-12-20

### Changes
- **Ask aside uses the main text box.** It no longer opens a small box of
  its own, so you can attach files, paste and use the mic. Your half-typed
  draft and its files are put away, and come back when you send or cancel.
- **Attached files show in the side chat.** Files sent with Ask aside
  appear there as a thumbnail, preview or link. The side chat keeps its own
  copy of each one.
- **Shorter first message in a side chat.** It is now a link to the
  original chat's log, the quote and your question, without labels.
- **Bring back is removed.** The button, its card and the drafted summary
  are gone. So are the tools swe-swe used for it and for side-conversation
  logs: post_card, chatlog_close and chatlog_reopen. The agent's own
  chatlog_close stays. A simpler way for one session to refer to another
  will come later.

### Fixes
- **Draft reply and Ask aside stay clear of the phone's Copy menu.** On
  touch screens they go on the opposite side of the selected text and do
  not cover it. When there is no room above, they are cut off by the edge
  of the screen instead of hidden, so you can scroll to them.
- **Numbered lists keep their numbers when quoted.** Quoting part of a list
  now keeps the numbers shown on the page.
- **Saved secrets work on network disks and shared home folders.** A saved
  secret could not be used when its connection file in the home folder was
  dead. There is now a second one in a private temporary folder, and each
  is tried. If neither works, the request fails before asking you to type
  the secret.

## [0.24.0] — 2026-12-19

### Changes
- **Side-conversation logs stay in step with the original chat.** Two new
  tools for swe-swe: chatlog_close and chatlog_reopen. When the original
  chat's log is committed, swe-swe freezes each side chat's log. When a
  side chat is brought back again, it re-opens that log. Neither changes
  whether the agent is waiting for you, and a discarded log stays
  discarded. Needs a swe-swe that uses them.

## [0.23.0] — 2026-12-18

### Changes
- **Ask aside.** Select text in a message: next to Draft reply, an Ask
  aside button opens a small box with the quote and a field for your
  question. Send opens a new tab with a fresh session that already has the
  quote, your question and this chat's log, so this chat is not
  interrupted. Shown only when the host app (swe-swe) says it has the page
  this opens; older swe-swe never shows the button.
- **Bring back.** A side session started with Ask aside has a Bring back
  button at the top. It asks that session's agent to write a short summary
  and send it to the chat it came from, where it shows as a card. When the
  card arrives, a draft with its link, log and summary is put at the end of
  your text box to edit and send. The chat log records it as a side
  conversation with the side log's path. Needs a swe-swe that supports it.

### Fixes
- **Back within a quarter second after a server restart.** The page used to
  retry on a doubling wait (1 s, 2 s, 4 s ...), so a server back after
  about a second was only noticed at 3 s. The first 15 seconds of an outage
  now retry every quarter second. Failed retries no longer fill the chat
  with "Disconnected".

## [0.22.0] — 2026-12-12

### Changes
- **Rename an uploaded file.** Tap a file you have not sent yet and pick
  Rename. The saved copy is renamed too, so the agent sees the new name.
  Cancel, Escape or a tap outside the box leaves the name as it was.
- **Harder to delete a file by accident.** In that menu, Delete now sits
  below a line, items are taller, and Delete asks for a second tap.
- **Cheaper `/clear-and-then`.** The reset agent now reads a shortened copy
  of the chat instead of the whole log. Every message you sent and the last
  exchange are kept whole. Earlier agent messages are cut to how they ended,
  with line numbers into the full log so the agent can look things up. Across
  153 real logs the typical size went from 10.7 KB to 4.5 KB.
- **Sturdier uploads.** Files now go up in 5 MB pieces. A piece that fails
  is sent again on its own, up to 8 times with longer waits between, so a
  dropped connection or a tunnel cutting off a long upload no longer loses
  the file. A failure gives a readable reason instead of an HTML page.
- **Upload progress you can read.** A file's box fills with blue from left
  to right as its bytes go, with the percentage at the end of the box where
  it is never cut off. A file on its way has a dashed outline; a finished
  one is solid and shows a tick for two seconds. A stuck upload stops
  filling, turns striped and says "retry 2/8".
- **Stuck uploads are spotted by watching the bytes.** When nothing has
  moved for 15 seconds, the piece is sent again. This also covers a phone
  that paused the page while another app was open: the upload picks up
  within a second of coming back, instead of sitting still for up to two
  minutes.
- **Delete on a half-sent file frees its space at once.** The part already
  on the server is deleted straight away, instead of lingering for a day.
- **Why a file failed, in full.** Tap a stuck or red file: the menu's first
  line says why (for example "no answer from the server, try 3 of 8"),
  above Retry, View and Delete. The file's name no longer has the reason
  squeezed onto it.
- **Videos show a picture.** A video attachment shows its first frame with a
  round play button in the middle, both before sending and in the chat. A
  video the browser cannot show (often iPhone .mov in Chrome) shows its name
  under the play button instead.
- **Uploads are checked end to end.** The page works out the file's SHA-256
  as it sends, and the server compares it with what it saved before the
  agent can see the file. A mismatch is refused: "file arrived damaged".
- **Retry a failed upload.** Tap a red file and pick Retry. It carries on
  from the last piece that arrived.
- **"Unquote" after "Quote it",** so a quote can be taken back with a tap.
- **Undo a quick reply added to the box.** After Shift-click, Cmd/Ctrl-click
  or long-press on a quick reply, Ctrl/Cmd+Z takes the text back out.
- **Give the agent a password without it showing in the chat.** The agent
  can ask for a secret (a password or key): a pop-up takes it, hidden as
  dots, with an eye button to show what you typed. It stays only in
  agent-chat's memory, never in the chat, its log or an export. The agent
  runs one command with it through `agent-chat with-secret NAME -- command`,
  and any copy of it in that command's output reads "[NAME hidden]". Only
  programs started from the agent's own session can fetch it.
- **Secrets are hidden wherever they turn up.** A saved secret anywhere in
  the chat -- on screen, in the history, the log or a download -- reads
  "[NAME hidden]", including its base64 and web-address forms. Saving one
  also cleans copies already there, and the chat suggests changing it.
  Secrets under 8 characters are not hidden; the pop-up says so.
- **"Agent stuck?" link.** When a message has gone unread for a minute, a
  link to the agent's terminal shows beside the loading dots, where the
  host app turns it on.

### Fixes
- **The secret pop-up's Cancel and Save stay in view** on a short screen or
  with a phone keyboard open.
- **A message with a saved secret in it no longer sticks as unread.** It
  stayed dim with a second copy drawn below it, and the text box stayed
  locked, until the page was reloaded.

## [0.21.1] — 2026-11-28

### Fixes
- **Paste buttons go away once you move on.** "Quote it" and "Paste as
  attachment instead" stayed on screen as long as the pasted text was
  untouched, even while you typed something else below it, so it was
  unclear what they would act on. Typing anything now hides them, and
  Esc hides them without changing the text.

## [0.21.0] — 2026-11-28

### Changes
- **What's new panel.** A sparkle button next to download shows the
  newest 3 releases from this changelog. A red dot on it means a release
  came out since you last opened the panel in this browser. The first
  time a browser sees it, no dot shows: only later releases light it.
- **Turn a paste into an attachment.** Pasting 5 or more lines that stay
  in the text box now shows a "Paste as attachment instead (N lines)"
  button. Tap it to move the text out of the box into a .txt attachment.
  The button goes away when you send, edit the pasted text, or paste
  again.
- **Quote what you paste.** A paste that starts on a line of its own (in
  an empty box, or after pressing Enter) shows a "Quote it" button, even
  for a single line. Tap it to mark the pasted text as a quote: each line
  gets `> ` in front. Ctrl+Z undoes it. A paste that carries on a line you
  already typed does not show the button.
- **Tap an attachment for its menu.** Attachments waiting to be sent no
  longer have an x. Tapping one opens a menu: Move into chat, View and
  Delete for text files; View and Delete for others. Move into chat puts
  the text back where the cursor is, and offers the attachment button
  again so you can undo it. Very large text (8000+ bytes) asks for a
  second tap first. View opens your local copy in a new tab.

### Fixes
- **Links no longer swallow the end of a sentence.** A web address at the
  end of a sentence took the full stop, comma or question mark into the
  link. Brackets that belong to the address are kept.
- **A double quote in a link or image can no longer break the message's
  layout.** A `"` in a web address or image description could spill
  extra markup into the rendered message.
- **Long attachment names wrap inside the bubble** instead of widening it
  and making the chat page scroll sideways.

## [0.20.0] — 2026-11-21

### Changes
- **Tool pages (MCP Apps) show in the chat.** Start a tool server through
  the new `agent-chat wrap` command, e.g. `claude mcp add cal --
  agent-chat wrap --name cal -- <server command>`, and when one of its
  tools returns a page, the page appears in the chat as its own bubble.
  The page runs sandboxed, takes the chat's colours and fonts in both
  themes, and can open http/https links. Text it sends becomes a chat
  message, but only while the page has focus. Nothing changes for tool
  servers that aren't wrapped.
- **Buttons in a tool page can run that server's tools.** The first time,
  the page's bubble asks "Let the <name> page run its tools?" with Allow /
  Deny, plus Always Allow if you allowed it in an earlier session.
  Settings has "Forget allowed tool programs" to clear those answers. Only
  tools the server marks as usable by pages can run, one at a time. Each
  run shows a line in the chat ("📱 cal page ran book_slot (...):
  Pencilled in"), and the same line goes to the agent with your next
  message under "Meanwhile, from tool pages:". A run does not wake the
  agent by itself.
- **`agent-chat wrap` never breaks the tool it wraps.** Its traffic passes
  through unchanged. If the chat isn't running, or something in the extras
  fails, the tool works as before, just without pages. `agent-chat wrap
  --version` prints the version and starts nothing. `agent-chat -h` now
  lists the subcommands, so a launcher can check for `wrap` safely first:
  an older agent-chat ignores the bare word `wrap` and starts a full chat
  server instead.
- **Recall your earlier messages into the text box.** Ctrl+R, Up with the
  cursor at the very start, or Backspace in an empty box (on a phone)
  lists your own messages in this chat, newest first. Type to filter, then
  pick one to fill the box. Ctrl+R again steps to the next older match.
  Escape, a tap outside, or Backspace before typing anything closes it.

## [0.19.1] — 2026-11-15

### Fixes
- **The message style no longer runs into your words.** The Message-style
  setting was pasted above your message with only a blank line between, so
  a style ending in an instruction ran straight into a message like "Discuss
  how do we support this", and the agent answered the style instead of you.
  Your words now come first, exactly as typed, and the style comes once
  after them: `(Reply style your user set in settings, not part of their
  message:) ...`. A style saved with the old `{{message}}` marker is treated
  the same way. `User said:` / `User responded:` are unchanged, so swe-swe's
  Stop hook keeps working on every released swe-swe.
- **A reply-rules file missing a block no longer loses your message.** With
  `AGENT_CHAT_PROMPTS_FILE` set, a block the file lacked fell back to the
  built-in one without its data: `<no value>` for the style, and an empty
  message when `format-messages` was missing. A rules file made before this
  release has no `style-note` block and now gets the built-in one.

## [0.19.0] — 2026-11-15

### Changes
- **Shift-, cmd- or ctrl-click a quick reply to draft it** instead of
  sending it. On a phone, press and hold for half a second. The reply's
  text is added to the end of the text box so it can be edited or combined
  first. While the key is held (or the finger is down), the reply buttons
  show a trailing "..." and a dashed border; they do not change size.
- **`AGENT_CHAT_UPLOAD_MAX_MB` sets the largest file you can attach**, in
  megabytes (decimals allowed). Unset, empty or `0` means no limit, which
  is now the default; it used to be a fixed 50 MB. A file over the limit is
  refused in the page before anything is sent, and by the server too. The
  file's label says why: "too large (65.2 MB); limit is 50.0 MB". Large
  uploads with no limit are held on disk while they arrive, then deleted.

## [0.18.0] — 2026-11-04

### Changes
- **`[[name]]` links to a file by name.** In a chat bubble, `[[parse-dont-validate]]`
  shows as a link with its brackets dimmed, so the syntax stays visible; a
  click opens the Files tab, where md-serve finds the file: one match opens
  it, none or several show the finder with the name filled in. Needs md-serve
  with the `/_md-serve-resolve` route (newer than 0.10.0); without it the link
  gives a 404. Only active when embedded with a Files tab (`files_url`);
  `[[name]]` inside backticks or a code block stays plain text.
- **"Draft reply" quotes a selection into the text box.** Select text inside
  one bubble and a "Draft reply" button appears under it. It adds the
  selection to the end of the draft as a `> ` quote, then a blank line with
  the cursor on it, so an answer is not pulled into the quote and two quotes
  in a row do not merge. A whole bubble quotes its markdown source exactly; a
  partial selection is turned back into markdown (lists, bold, code, links,
  code blocks, tables, nested quotes, and `[[name]]` / `@path` file links as
  typed). A selection spanning two bubbles gets no button.
- **`--autocomplete-header-env 'Name: ENV_VAR'` sends a header read from
  the environment** with each autocomplete request, so swe-swe can pass its
  session key without putting it on the command line, where any process can
  read it.

### Fixes
- **A quoted code block no longer shows `> ` inside the code.** Each line of
  a fenced block inside a `>` quote kept its `> ` in the code box, plus a
  stray `>` row from the closing fence.

## [0.17.1] — 2026-10-16

### Fixes
- **Typed text survives other messages arriving.** Every user message the
  server broadcast emptied the text box, whoever sent it, so a message pushed
  in by swe-swe's `send_chat_message`, another tab, or a reconnect's replay
  erased an unsent prompt. The box is now only unlocked when this browser's
  own message comes back, and never emptied there.
- **Typed text survives a reload.** An unsent draft is kept in
  `localStorage`, one per session, and put back when the page opens with an
  empty box. Emptying the box deletes the copy at once, so sent words never
  return. Copies older than 7 days, and all but the newest 20, are pruned.
- **Paths that end a sentence are linked.** `see client-dist/app.js.` never
  linked because the trailing `.` vetoed the match; a trailing run of `.`,
  `-`, `~` or `@` now vetoes only when a path character follows it.
- **Dunder paths are not cut up by emphasis.** Confirmed paths containing
  `_` or `*` are hidden from the bold/italic rules, so `pkg/__init__.py` no
  longer renders as a bold "init".

## [0.17.0] — 2026-10-03

### Changes
- **A new chat archive keeps its three generated files out of git.**
  `index.html`, `assets/viewer.css` and `assets/viewer.js` are rewritten by
  agent-chat itself, so committing them only bought merge conflicts and a
  dirty working tree. When agent-chat creates the archive directory inside a
  git repo it now also writes `agent-chats/.gitignore` naming those three.
  Attachments under `assets/` are not generated and stay tracked.
  `-chatlog-gitignore=off` (or `AGENT_CHAT_CHATLOG_GITIGNORE=off`) keeps the
  file from being written, for a team that wants the bubble view present in a
  fresh clone or on a site published straight from the repo.
- **An archive that already exists is never switched.** An ignore rule does
  nothing to files git already tracks, and a teammate on 0.16.0 or older
  still gets those three paths from `chatlog_close`, which `git add` refuses
  once they are ignored. To switch deliberately, after everyone has updated:
  add the `.gitignore`, then `git rm --cached` the three files (README).
- **An ignored `index.html` is rebuilt at start.** With the streaming export
  on, agent-chat regenerates it in the background each time it starts, so
  chats a `git pull` brought in are listed without anyone exporting, and the
  chat does not wait for it. A tracked `index.html` is still only rewritten
  at commit moments.
- **`chatlog_close` returns only paths `git add` will take.** Ignored
  generated files are left out, and the archive's `.gitignore` is included.

## [0.16.0] — 2026-10-03

### Changes
- **A new chat follows the layout its archive already uses.** The chat-log
  layout defaults to `auto`: flat while the archive has no chat in a month
  directory, by month once it has one. One person running
  `agent-chat migrate-chatlogs -apply` (or exporting with the layout set to
  `month`) and committing is now enough — every other copy writing to that
  archive files its next chat by month, instead of dropping it loose in the
  root beside the month directories. `-chatlog-layout=flat|month` (or
  `AGENT_CHAT_CHATLOG_LAYOUT`) still pins it; pin `flat` while anyone runs a
  copy too old to see month directories.

### Fixes
- **A chat link to a folder opens the folder listing.** The trailing `/` was
  added only to the visible `@dir/` text, not to the link itself. swe-swe's
  Files pane lists a folder only for a path ending in `/`, so a link to a
  folder holding an `index.html` opened that page instead of the listing.

## [0.15.0] — 2026-10-01

### Changes
- **Chat-log exports no longer archive screenshots by default.** Full-size
  phone screenshots filled a repo's git-LFS quota in months. The new
  `AGENT_CHAT_EXPORT_ASSETS` setting decides what streaming exports and
  `export_chat_md` do with attachments: `none` (the new default) writes a
  numbered `[image.png #3]` placeholder instead of copying images or binary
  files, but still copies plain-text attachments such as pasted long text;
  `small` downscales PNG/JPEG to 1280px on the long edge (JPEG, or PNG when
  transparent; on this repo's own archive, 12.6 MB became 4.6 MB); `original`
  keeps the old byte-for-byte copy. **To keep images, set
  `AGENT_CHAT_EXPORT_ASSETS=small` or `original`.** `export_chat_md` takes an
  `assets` parameter to override the setting for one export. Existing
  archives are untouched.
- **One wake-up line for every nudge.** Send-as-interrupting, stop words and
  `/clear` each typed their own wording, so only the first-message nudge named
  the agent-chat server. All paths now type the same line, which also tells the
  agent that when the queue comes back empty, the last user message is still
  its instruction unless it is already on it.

### Fixes
- **Long pastes become an attachment on every paste path.** The 30-line rule
  judged each paste alone, skipped pastes that also carried an image snapshot
  (Excel, Word, Slack), counted only `\n` line endings, and ignored length. It
  now judges what the composer would hold after a multi-line paste, applies
  whenever text wins over files, normalises `\r` and `\r\n` first, and stages
  anything 8000 characters or longer. A one-line paste never tips the composer
  over.

## [0.14.0] — 2026-09-24

### Features
- **Editable reply rules via `AGENT_CHAT_PROMPTS_FILE`.** Every piece of text
  agent-chat wraps around a user message -- the message layout, the reply
  rules and their one-line short form, the execute-not-echo line and its short
  form, and the empty-queue reply -- now lives in `prompts/agent-reply.tmpl`,
  and a user file named by this variable overrides it. A missing or blank file
  is filled with the built-in rules plus a header explaining each block, so
  you only ever edit. The file is reread on every delivery, so edits need no
  restart. A block the file leaves out falls back to the built-in one. If the
  file fails to parse, the built-in rules are used, the file is left
  untouched, and a warning is logged and shown in the chat on connect. Files
  carry a rules-version fingerprint; when the built-in rules change, the chat
  says the copy's rules have changed and to empty the file to refresh.

## [0.13.1] — 2026-09-18

### Changes
- **Standing guidance is no longer repeated in every tool result.** Measured
  across 89 real sessions, two thirds of everything agent-chat handed back to
  the agent was the same instructions pasted in again. Three repeats are gone:
  the full reply guidance now rides on every 10th delivery of user messages,
  with a one-line reminder in between (it refreshes rather than firing once, so
  a compacted context still gets it back); `send_progress` answers `ok` instead
  of a nudge its sibling tool's description already carries; and when several
  queued messages share one style preamble, it is written once above the batch
  instead of in front of each message. A single message, or a batch with mixed
  or placeholder templates, is delivered exactly as before. Together: 82% less
  boilerplate, and 28% less text from agent-chat overall.

## [0.13.0] — 2026-09-14

### Features
- **Copy as markdown, from every bubble.** Every bubble now carries the `⋯`
  menu, and its first row copies the message's markdown SOURCE rather than the
  rendered text the page holds — so `**bold**` comes back as `**bold**`. The
  source is stashed on the bubble at render time, because the page itself keeps
  only the formatted result. The menu was previously conditional (agent bubbles
  had it only when forking was on, user bubbles only while unread) and the
  standalone play button stood in for it; the button is now unconditional and
  its rows are decided when it opens — Speak aloud on agent bubbles, Fork from
  here when forkable, Delete and Send as interrupting while a user message is
  still queued. All three surfaces got it: the live chat, the chat-log viewer
  the Files tab opens, and the self-contained HTML export.

### Fixes
- **Nested bullets render as nested lists.** A sub-item written under a list
  item (`1.` under `1.`, or `-` under `1.`) used to fall out of the list
  entirely and show up as plain indented text, because ordered and unordered
  lists were matched by two separate flat regexes that ignored indentation.
  One indentation-aware parser now handles both kinds and any depth, so
  sub-items nest, mixed kinds nest, and a list that switches kind at the same
  level closes and reopens instead of merging.
- **Quoted content is now rendered, not flattened.** A list, heading or rule
  written inside a `>` blockquote came out as plain text with `<br>`s: block
  rules ran before the quote rule and never looked past the `&gt;` prefix, and
  the quote rule only recursed into itself. The block rules now run again over
  the inside of every quote, so a nested list inside a quote nests.
- **A lone `>` no longer splits a blockquote in two.** The quote rule required
  text after the marker, so the empty line between two quoted paragraphs
  matched nothing and rendered as a literal `>` between two separate quotes.
  A bare `>` is now a blank line inside one quote, and `>text` with no space
  after the marker quotes as CommonMark specifies.
- **Indented blocks stay inside their list item.** A quote or sub-list written
  under a list item came out as literal `> ` lines, and every item after it
  began a fresh list — which is why a list numbered 1..7 in the source rendered
  1, 2, 3, then 1, 1, 1. Lines indented at least two columns past their item's
  marker are now collected as that item's continuation and run through the same
  block rules, so a quote is a quote and a nested list is a list, and the blank
  line between them ends nothing. Ordered lists also honour the number they
  were typed with: `6.` starts at 6, so an interrupted list resumes its
  numbering instead of restarting.

## [0.12.0] — 2026-09-05

### Breaking
- **The `draw` tool and its inline canvas are gone.** Its name collided with
  the whiteboard MCP's own `draw`, and the canvas bubbles it produced were no
  longer wanted. Removed end to end: the tool, the three `whiteboard://`
  resources, the canvas rendering and its bundle. Nine agent-facing tools
  remain. An agent prompt, skill or allowlist that still names agent-chat's
  `draw` gets "unknown tool" — point it at the whiteboard MCP instead.
- **`/clear <instruction>` is now spelled `/clear-and-then <instruction>`**, and
  `/compact <instruction>` is `/compact-and-then <instruction>`, so the name
  says the order. Bare `/clear` and `/compact` are unchanged: the reset alone.
  The old spelling with an instruction is no longer intercepted and reaches the
  agent as an ordinary message.

### Features
- **A reset stays on the record.** The command used to be stripped from the
  bubble and the chat log, so a log read later showed no sign the agent had
  been wiped or summarised there — and, with "conversation context only"
  ticked, no sign it happened before every message. The bubble now wears the
  command as a small badge above the words, and the chat log keeps the line
  verbatim (`> /clear-and-then now fix the logout bug`). A bare `/clear` or
  `/compact` gets its line too. Only the copy the agent collects from the queue
  is the bare instruction: an agent handed "/clear-and-then fix it" would
  wonder what to do with the first word.
- **A `/` at the start of the box offers the four reset commands.** They are
  agent-chat's own, so they are listed whether or not an embedder provides a
  `/` autocomplete — ahead of its results when it does, alone when it does not.
  A `/` anywhere else means whatever the provider says, or nothing. Matched on
  the command name only, so `/run` does not surface `clear-and-then` by way of
  the words in its hint.
- **The ding sounds for any finish while the page is hidden.** The 20-second
  rule exists because a short answer arrives in front of someone who is
  looking; with the tab in the background, the window minimised or the phone
  on another app, nobody is, so every finish sounds however short the run.
  On screen, the rule is unchanged. "Hidden" is the browser's own
  `visibilityState`, not window focus: inside swe-swe this page is an iframe,
  and focus resting in the terminal pane beside it would otherwise make every
  one-liner sound at someone looking straight at the chat. The Settings switch
  still silences all of it.
- **agent-chat owns the wake-up line.** The sentence typed into an agent's
  terminal to make it check the queue lived in two code bases that had to
  agree. It is now one constant on the server, inlined into the page for the
  browser's own nudges and returned by the `agent_waiting` orchestrator tool as
  `nudge`, so an embedder that has to type it headlessly types the same words
  and never needs telling when they change. Current wording:
  `agent-chat mcp: check_messages; report progress before you start processing`
  — it names the server because an agent handed several tool groups at once
  has more than one plausible `send_message` to pick from. An embedder that
  ignores the field keeps working with its own text.
- **The chat archive can be filed one directory per month —
  understood everywhere now, written only on request.** With
  `-chatlog-layout=month` (or `AGENT_CHAT_CHATLOG_LAYOUT=month`) a new export
  writes to `agent-chats/{YYYY-MM}/{DD}-{NN}-{title}.md` with its attachments
  in that month's `assets/`, so a year of daily chats is twelve directories
  instead of one flat pile of hundreds of files. The default stays flat and
  flips in a later release: reading ships first, writing follows once installed
  copies have caught up, because an older copy regenerating `index.html` drops
  every file it cannot see — and it cannot see month directories.
  `index.html` and `assets/viewer.{css,js}` stay at the archive root — the viewer's own files are rewritten on every
  export, and per-month copies would mean twelve churning duplicates a year.
  Attachment basenames keep their full `{YYYY-MM-DD}-{NN}-…` form even inside a
  month directory, so every `./assets/…` link in already-committed markdown
  keeps resolving and migrating an old chat is a pure `git mv` with no content
  rewritten.
- **`agent-chat migrate-chatlogs` moves an existing flat archive into the new
  layout.** It ships in the server binary — every machine that writes an
  archive can already migrate one — and by default only *prints* the `git mv`
  lines; `-apply` runs them (through git where the file is tracked, so history
  follows) and regenerates `index.html`. Attachments are routed by what the
  markdown actually links to, not just by filename, so a hand-added screenshot
  travels with the chat that shows it; one referenced from two different months
  is left at the root and reported rather than silently breaking one of them.
  `chatlog_close` names the migration once while any flat chat remains.
- Both layouts are read everywhere — index manifest, session resume, daily `NN`
  numbering — so an un-migrated archive keeps working and a session started
  mid-migration cannot mint a duplicate `NN`. `set_chat_title` renames a file in
  place and never relocates it; only the migration moves anything.

### Fixes
- **Paste works wherever you are on the page.** The paste listener sat on the
  composer, so Cmd/Ctrl+V after clicking a transcript bubble did nothing at
  all. It now listens on the document and steps aside only when the caret is
  in another text field. Dropping onto the page runs through the same path as
  pasting, so a dropped folder or link no longer uploads 0 bytes under a
  normal-looking chip: empty files stage a failed "(empty)" chip, and
  clipboard text that is only whitespace (a blank spreadsheet cell) raises the
  same "nothing arrived" chip as an empty clipboard. When there is no plain
  text, the text is recovered from HTML, a URL list or RTF, in that order.
- **The viewer resolves a chat's images against the chat, not against
  `index.html`.** Parsed markdown is injected into the landing page's document,
  so the browser was resolving `./assets/x.png` relative to `index.html` — the
  same directory as the chat under the flat layout, one level off under the
  month layout. Relative `src`/`href` are now rebased onto the `.md`'s own URL, which
  is also how GitHub renders the identical markdown.

## [0.11.0] — 2026-08-15

### Features
- **The browser tab reports the turn: whether the agent is working, and for how
  long.** The tab is the only part of a chat visible when the chat is not, and
  it read "Agent Chat" whether the agent had been running for four seconds or
  four minutes. The transitions that already know -- the ones driving the
  loader's clock and the ding -- now publish it too: an hourglass and a running
  clock while the agent works, a green dot when a run finished while you were
  looking elsewhere, and nothing when nothing is waiting on you. Applied to this
  page and posted to the surrounding page as `agent-chat-turn-state`, so
  swe-swe's session tab -- the one most people are actually looking at, and
  which cannot read this document any other way -- carries the same prefix from
  the same code. `titlePrefix()` is the single place the format is spelled out;
  swe-swe drops it in front of its session name instead of hand-copying the
  symbols. The green mark is set only when the run ended unfocused and dropped
  on the next focus, and history replay never raises it -- a freshly opened tab
  would otherwise light up for every finish the conversation ever had.

### Fixes
- **The ding survives a phone locking its screen.** A phone drops its connection
  every time the screen goes off, and the run's clock started when this browser
  saw the loader -- so a reconnect measured only the tail of the wait, and the
  ding stayed silent through exactly the long runs it exists for. A run is now
  dated from the message that started it (falling back to now when there is no
  prior bubble, or when the server's clock reads ahead of this one's), and
  reconnect no longer restarts it. Cost: a page opened mid-run dings once for a
  wait it did not sit through -- which is a reply landing in front of you.
  Verified on an iPhone: locked screen, 25s wait, ding on reply.
- **The finished-run mark clears when you return to the chat.** It was cleared
  on the surrounding page's focus event, which is the one arrival that never
  happens when the user comes back here: focus fires on the context that gains
  it, so clicking into this iframe delivers focus to us and blur to the parent.
  We cleared our own copy and told no one. Focus is now reported upward, and the
  title prefix rides every render rather than only the busy/idle edges, because
  the clock inside it advances once a second and the parent has no way to
  advance it alone.

## [0.10.1] — 2026-08-06

### Changes
- **The Send button shows when "conversation context only" is on.** The setting
  wipes the agent before every message, but nothing in the composer said so --
  the only way to tell was to open Settings and look. The Send button now wears
  a dark ring while it is on, in both of its colours (navy on the blue idle
  button, brown on the amber agent-busy one). Drawn inside the button rather
  than around it, so switching the setting on doesn't resize the button.

## [0.10.0] — 2026-08-06

### Features
- **`agent_waiting` tells a caller whether a pushed message will actually be
  read.** A message pushed while an agent is parked in a blocking
  `send_message` reaches it immediately; pushed while no agent is parked, it
  lands in the queue and nothing tells the agent to look, so it sits unread.
  The browser UI hides this by typing a `check_messages` nudge itself, which
  left headless callers (MCP, automation) with no wake-up at all. The new tool
  reports that state (`{"waiting": true|false}`) so an orchestrator can nudge
  only when the message would otherwise strand. It deliberately does not cancel
  the active wait the way agent-facing tools do -- asking the question must not
  consume the answer.
- **A ding when a long run finishes.** The Send button turning from amber back
  to blue was the only sign an answer had landed, and a run you walked away from
  finished silently. A short two-note tone now marks that transition for runs
  longer than 20 seconds — long enough that a one-line answer never sounds, so
  the tone keeps meaning "come back". Switchable in Settings (on by default,
  remembered per browser), and switching it on plays it once so you can hear
  what you chose. Generated in the page rather than loaded, so there is no asset
  to fetch. Runs replayed from history on connect stay silent.

### Changes
- **"Conversation context only" belongs to the chat, not the browser.** It lived
  in a cookie, and cookies ignore the port that tells one chat from another — so
  ticking it anywhere ticked it everywhere, including chats already running. The
  answer is now held by the chat's own server (`POST /api/ctx-only`, inlined
  back as `CTX_ONLY_SESSION`), so a reload and a second tab on the same chat
  agree while other chats are untouched. The cookie stays as the seed a chat
  that has never been answered opens with, so switching on still carries into
  the next chat you start. Unchanged fallback order: this chat's answer, then
  the browser's last choice, then `-conversation-context-only`.

## [0.9.1] — 2026-08-03

### Changes
- **A bubble goes read the moment `check_messages` drains it.** The receipt used
  to be deferred to the agent's *next* agent-chat call, so every message spent a
  beat looking unread after the agent already had it — most visibly after a
  `/clear`, where the fresh agent's first act is a `check_messages`. The
  deferral exists for one shape only: a wait parked inside a blocking
  `send_message`, which a terminal break-out turns into a zombie that still
  drains the queue. An inline drain cannot be in that state — the handler is
  executing, so the agent is alive at that instant — and the same now applies to
  a barge-in riding back on a returning `send_progress`. The parked-wait case
  keeps the two-step (handed over → proven read) unchanged. Residual risk is the
  response dying in transit, which limbo redelivery already recovers.
- **A reply to a `draw` is an ordinary user message.** `draw` used to park on a
  private acknowledgement channel, and the browser held that reply slip: the
  NEXT message of any kind — typed, spoken, or a tap on one of the drawing's
  quick replies — went down that branch instead of the queue. It therefore
  dropped attachments and the message-style template, could not be unsent, had
  no redelivery if the waiting call died, and was marked read the instant it was
  sent. `draw` now parks on the message queue exactly like `send_message`, via a
  single `waitForUserReply` shared by all three blocking tools, so a reply to a
  drawing gets the same unread-then-read treatment as any other message. The ack
  machinery (`CreateAck`/`ResolveAck`, `pendingAckId`, the `ack_id` event field
  and the `ack` websocket message) is removed.
- The "Conversation context only" checkbox in Settings now explains itself in one
  line: "Every message clears the agent context first and points it at this
  chat's log. The agent then knows only what this conversation says."

## [0.9.0] — 2026-08-02

### Features
- `/clear <instruction>` in the chat input resets the agent's context and hands
  it the rest of the message as its next instruction. The `/clear ` prefix is
  stripped; what remains is recorded in the chat and the streaming chat log, and
  the agent comes back pointed at that log file — so the conversation survives
  the reset even though the agent's own memory does not. A bare `/clear` resets
  with no follow-up.
  **The order is the design: wipe, then record, then resume.** Recording first
  lets a still-running agent consume the instruction and then be erased holding
  it. The wipe does not release agent-chat's blocking wait either (Claude Code
  sends no `notifications/cancelled` on a terminal break-out), so the parked
  waiter is cancelled before the instruction is queued — otherwise it swallows
  it into a dead request.
  **Exactly one carrier may be called the instruction.** It now exists both in
  the log and in the queue, and naming both got the same question answered
  twice: the agent answered from the file, `send_message` deliberately does not
  ack the spare copy of a delivered message, and the next `check_messages`
  redelivered it. The queue is the carrier — it brings the message-style
  template and the reply instructions that make the agent post the
  receipt-confirming `send_progress`. The log is context, named as a fallback
  only for a genuinely empty queue.
  The filename is read from the new `GET /api/chatlog-path` at clear time, not
  cached at connect, because `set_chat_title` renames the file mid-session. A
  reset writes no bubble and leaves no mark in the exported `.md`. Requires
  `AGENT_CHAT_EXPORT_DIR`; without it the reset still happens, says so in the
  chat, and starts blank. See
  `docs/adr/2026-08-02-clear-prefix-context-reset.md`.
- **Conversation context only (experimental)** — a checkbox in the message-style
  panel, off unless ticked, that puts every message through the `/clear …`
  sequence above without the prefix. The agent is reset before each message and
  comes back pointed at the chat log, so it knows only what the conversation
  actually says and nothing it worked out and never wrote down.
  Three messages keep their ordinary meaning even when it is on: an interrupt
  (`stop` and friends), because wiping an agent is not what asking it to stop
  means; `clear context` and the yes/no answering it, which are a reset of their
  own and would otherwise answer a question no longer on screen; and anything
  already starting with `/clear`, since prefixing twice buries the first one in
  the instruction.
  Typed, tapped and spoken messages are all covered, attachments included: a
  file is uploaded before the message is sent, so what travels is its path —
  the same thing an ordinary send carries and the same thing the server appends
  to the agent's copy — and the `clear` frame has carried a `files` field since
  the day it was written. It was the browser that never filled it in, which
  left a file-carrying message quietly keeping the context every other message
  had just dropped. A spoken one keeps its 🎤
  in the recorded instruction — with the context gone that marker is all the
  returning agent has to tell it is being spoken to.
  **Off by default, and once ticked, remembered for every chat in the browser** —
  the same reach as the message style, and for the same reason: it is how you
  want to be talked to, not a property of one conversation. Measured across ten
  turns of a real session it held the context flat at ~40k while the same work
  unbroken climbed past 335k — 56.6% fewer tokens read, ~45% less billed — but
  resetting the agent on every message is a large enough change to ask for
  rather than inherit. `-conversation-context-only` gives a session a different
  starting position; the box overrides it either way, because a default is a
  starting point and not a lock. The panel says how far each of its two settings
  reaches.
  **Nothing is routed without an embedder.** The reset is carried out by asking
  the surrounding page to type into the agent's terminal, so a chat opened on
  its own cannot perform one — routing there would have turned every message
  into "parent frame not connected" and broken the chat outright. A `/clear`
  typed by hand still explains itself: that is an answer to something the user
  deliberately did.
- Every user message now travels one pipeline — `markSource | detectInterrupt |
  routeClearPrefix | routeClearContext | freezeUi | transmit` — entered only
  through `submitUserMessage(text, source)`. The three ways of sending used to
  make these decisions in three separate blocks, and they had drifted: `stop`
  was matched exactly when typed, loosely when spoken, and not at all when
  tapped, which is how the reset checkbox above nearly shipped covering one of
  the three. **Sharing is now unavoidable rather than optional**: the code that
  puts a message on the wire is the pipeline's last stage, not a helper standing
  beside it, so there is nothing left to call around it. What genuinely differs
  between typed, tapped and spoken is four fields in one `SEND_SOURCES` table —
  the voice marker, whether an interrupt may run on into a sentence, whether it
  interrupts at all, and whether there is a text box to lock.

### Fixes
- A message sent with "conversation context only" on vanished for about two
  seconds. The reset does not reach the server until the terminal has been typed
  into and left to settle, and the bubble was drawn only when the server sent
  the message back — so in between, the message existed nowhere on screen and
  read as lost.
  **The bubble is now drawn on the way out**, unread, and the server's copy
  takes that same bubble over when it arrives rather than adding a second: it
  brings the id, which is what the "⋯" menu needs to offer an unsend. Matching
  is by text, oldest first, which is exact here because the box locks while a
  message is in flight — this browser only ever has one outstanding. A message
  the server flags as containing real workspace paths is redrawn instead of
  taken over, since those links are baked into the markup at render time and
  only the server can tell which paths exist.
  **A send known to have failed puts the bubble away and the words back in the
  box**, ahead of anything typed since. Both detectable failures are covered:
  the connection being down at send, and the connection dying inside the reset's
  settle window. What it cannot do is notice a send that fails silently — the
  same blind spot the chat had before.
  Tapping a chip with the tick on also froze the chip that was chosen along with
  the unchosen ones: the freeze matched against the routed `/clear …` text,
  which matches no chip. It matches the instruction now.
- A reset left the browser holding the reply slip (`pendingAckId`) of the agent
  it had just wiped. The server cancels that parked wait, so the next message
  went down the ack branch and was never queued for the agent that came back —
  it reached nobody. Cleared with the wipe.
- A message consisting of exactly a slash-triggered word (e.g. a bare `/clear`)
  could not be sent: the autocomplete trigger only dies at the first space, so
  the dropdown was still open and swallowed the Enter — with nothing selectable
  in a "No results" dropdown, the message simply never sent.
- Pasting into a live autocomplete trigger still killed the dropdown on iOS. The
  earlier fix trimmed a leading space off the clipboard text, but iOS "smart
  paste" does not put the space there — it inserts one itself at insertion time,
  so typing `@` and pasting a path still produced `@ tasks/foo.md` and closed
  the dropdown. With a trigger live the insertion is now taken over outright
  rather than only when the clipboard happened to carry a space, and a repair
  pass keyed on `insertFromPaste` deletes the whitespace run left at the
  recorded cursor — which covers the case where the paste event never reaches
  the page at all.

## [0.8.22] — 2026-08-01

### Features
- Bare workspace paths in chat text are now clickable. A bubble that merely
  mentions `client-dist/app.js` renders it as `@client-dist/app.js`, linked
  into the embedder's Files pane — the same link the explicit
  `[app.js](client-dist/app.js)` form already got, without anyone writing
  markdown. A directory shows its trailing slash (`@docs/adr/`), and a path
  already written with `@` is not double-prefixed.
  **Existence on disk is the whole filter.** Of 188 unique path-shaped tokens
  in this repo's own chat archive only 31 exist, and the rejects — `Ctrl/Cmd`,
  `origin/main`, `7/7`, `and/or`, `bump/publish`, `x64/arm64`,
  `@choonkeat/agent-chat` — are indistinguishable from real paths by shape
  alone. The server is the only side that can stat, so it attaches the
  confirmed paths to each bubble as `file_paths` and the browser links exactly
  those. A single-backtick span whose entire content is such a path links too;
  fenced ``` blocks stay literal and remain the way to show a path without
  linking it.
  Off unless the embedder passes `files_url` — with no Files pane a link would
  lead nowhere, so the extractor never runs. Annotation happens once as each
  bubble is written, never at read time, and is never stored in the JSONL
  archive. Consequences of that, stated plainly: a history restored after a
  restart shows as plain text until those bubbles are re-published, and a file
  deleted after its bubble was annotated keeps its link until restart. See
  `tasks/2026-08-01-autolink-workspace-paths.md`.
- Markdown links to workspace files now open in the embedder's Files pane. A
  bare workspace path — `[main.go](cmd/main.go)` — used to resolve against the
  parent app, which never served those paths and 404'd. When the embedder
  passes `files_url` (its per-session file-browser origin), such links get an
  absolute Files-pane href: cmd-click opens a real tab, a plain click posts
  `agent-chat-open-files` to the parent. Absolute links are covered too — the
  server inlines its symlink-resolved working directory as `WORKSPACE_ROOT`,
  and a `/`-prefixed link underneath it (what `@/` autocomplete produces) is
  rewritten the same way. Root-anchored links outside it (`/api/fork/…`,
  `/.swe-swe/uploads/…`) and images still resolve against the parent. No
  `files_url` means the feature stays off, so a new client inside an older
  embedder behaves exactly as before.
- Agents are now instructed to open every turn with a one-line `send_progress`
  call. A user's bubble stays dim until an agent-chat tool call reaches the
  server, so an agent that only replies at the end of a long turn left the
  bubble looking unread for minutes. The expected prompt text is pinned in
  `tools_test.go`.

### Fixes
- A user bubble no longer claims to be read when nothing received it. Breaking
  out of the agent's blocking `send_message` in the host terminal leaves a dead
  server-side waiter that still drains the queue, so the reply flipped straight
  to "read" — and lost its `⋯` menu, hiding **Send as interrupting** at the one
  moment it would have fixed things. A bubble now stays in the existing unread
  state (dim, tooltip, `⋯` menu, below the loader) until the agent *proves* it
  received the message: new `userMessagesRead` event, published by
  `bus.ProveDelivery()` at the top of every agent-chat tool handler. Draining
  the queue only sets `data-handed-over`, which hides **Delete** (an unsend can
  no longer pull the message back) and leaves the interrupt recovery in place.
  See `docs/adr/2026-08-01-unread-until-proven-read.md`.
- The on-screen keyboard no longer hides the newest messages. The sticky
  `#chat-footer` paints over flow content whenever the document is not
  scrolled to the very end, and opening the keyboard shortens the visible area
  without moving the scroll offset — parking the input bar on top of about 40%
  of an iPhone screen. The view now re-pins on both `window` resize (iframe
  embedding, where the host resizes the frame) and `visualViewport` resize
  (standalone iOS Safari, where the keyboard is an overlay and the layout
  viewport never changes). `isUserScrolledUp` is honoured, so a reader who
  scrolled back through history is not yanked forward.
- Chat text no longer grows on its own on iPhone. Mobile Safari re-runs text
  autosizing whenever the layout shifts — keyboard opening, iframe resize,
  rotation — and inflated the type until the next reload. `html`/`body` now
  set `text-size-adjust: 100%` (plus the `-webkit-` prefix); the sizes here
  are already chosen for phone widths.

### Tests
- All 53 E2E navigations go through `gotoRetry()`. Each spec spawns its own
  server on a random port, and the CDP browser reaches it through a forwarder
  that takes a few seconds to notice a freshly bound port — 29 of 93 specs
  failed at connect that way in a full run, with zero assertion failures among
  them. `gotoRetry()` retries connection-level failures (including the
  `chrome-error://` interrupted-navigation shape) for up to 20s and costs
  nothing on a warm port. Full suite now 94/94, twice in a row.

## [0.8.21] — 2026-07-31

### Features
- Pasting 30 or more lines of plain text into the composer now stages it as a
  `pasted-<n>-lines.txt` attachment instead of inserting it. A log dump or whole
  file is unreadable in the textarea and more useful to the agent as a file it
  can open. Shorter pastes are unaffected, and pastes that carry an actual
  file/image keep their existing upload behavior. The threshold is
  `PASTE_AS_FILE_MIN_LINES` in `client-dist/app.js`.
- A paste that carries nothing usable now stages a red "nothing arrived" chip.
  iOS **Share > Copy** of a PDF hands the page a file reference it cannot open,
  so the paste event carries no `File` and no text and the composer did nothing
  at all — the paste simply looked broken. The chip is born failed, reuses the
  failed-upload red, names itself from whatever the clipboard still advertises
  (file URL → real filename, bare MIME type → `clipboard-empty.pdf`, nothing →
  `clipboard-empty`), never blocks **Send**, and clears when the message goes.

## [0.8.20] — 2026-07-25

### Features
- New **message style** settings panel: the browser stores a template that
  wraps every outgoing user message, so the agent sees the wrapped text while
  the chat bubble always shows the raw text typed. The template rides on the
  queued `UserMessage` (never on the broadcast `userMessage` event), so
  browsers render the un-wrapped bubble before any consumption signal. The
  orchestrator send-message path passes an empty template.
- Styles combine, as checkboxes. Picking "Non-technical" used to throw away
  "ADHD"; each pill now adds or drops only its own words, and which pills are
  filled is read from the text alone (by containment, so a hand-edited template
  still lights up every style inside it). The `{{message}}` marker is gone —
  the message always lands at the bottom — though the server still honours it
  for templates saved by an older client. "Off" is gone too: unticking every
  pill empties the box. A browser that never opened the panel starts on
  **Non-technical + ADHD**; an emptied box is a real answer and outlasts that
  default.
- **ADHD** preset: lead with the next action, number multi-step work, restate
  progress, suppress tangents, cut preamble/recap/closers. **Non-technical**
  preset also now says "don't use analogies".
- **Save as…** names an edited template and gives it its own pill, stored in a
  cookie beside the active style so it survives the next session. It is
  enabled only for the dashed **Custom** pill, since naming Custom is its whole
  job. The naming row hides **Save as…**/**Done** so only **Save**/**Cancel**
  compete for the tap, the "Active: …" line is gone (the pills already say what
  is on, and it squeezed the buttons on a phone), and the settings icon is a
  speech bubble instead of a sun.

## [0.8.19] — 2026-07-23

### Fixes
- The chat-archive `index.html` no longer goes dirty on every reply. It was
  regenerated after each quiet turn, adding manifest entries for `.md` files
  that were still untracked and still renameable by `set_chat_title` — so
  every session left `M agent-chats/index.html` in the working tree, and
  committing it published links to files that did not exist. `index.html` is
  now rewritten only at commit moments (`chatlog_close`, `chatlog_optout`,
  `export_chat_md`, and a `set_chat_title` that renames an export already in
  the manifest), and still-`untitled` exports are never listed. See
  `docs/adr/2026-07-24-index-html-only-on-commit-moments.md`.

### Build
- `make build` now refreshes the swe-swe npx cache. swe-swe launches each
  session's binary from
  `$SWE_SWE_HOME/npx-cache/@choonkeat/agent-chat-<platform>@<version>/bin/agent-chat`
  — not from `npm-platforms/` and not through `bin/agent-chat.js` — and
  `npm link` does not touch that cache, so a rebuilt fix silently never
  reached a newly started session. `scripts/refresh-npx-cache.sh` copies the
  freshly built host-platform binary over the cached copies, renaming the old
  inode aside first (a live session is executing that exact file, so a plain
  `cp` fails with `ETXTBSY`). Never fatal: a machine without the cache skips.

## [0.8.18] — 2026-07-22

### Fixes
- `send_message` is now documented as **terminal** and `send_progress` as
  **non-terminal**, in the reply-instructions template and in the
  `send_message` / `send_verbal_reply` / `send_progress` /
  `send_verbal_progress` tool descriptions. Agents (notably codex) would call
  `send_message` mid-task and stall: the blocking reply ends the turn, there is
  no background worker, and any remaining work silently paused until the user
  spoke again. The existing confirm-first carve-out for risky steps is kept.
- Pasting into an autocomplete trigger no longer kills the dropdown. iOS smart
  paste prepends a space when pasting after existing text, so typing `@` then
  pasting `docs/adr` yielded `@ docs/adr`. When the dropdown is open and the
  cursor still sits inside the trigger token, leading spaces/tabs are stripped
  and the text inserted via `execCommand`, so native undo and the input event
  (which re-queries autocomplete) still work.

## [0.8.17] — 2026-07-22

### Features
- `chatlog_status` and `chatlog_optout` are exposed on the orchestrator
  server, so the swe-swe server can offer "discard or commit this chat log?"
  when a session ends instead of routing every chat-log action through the
  agent. Identifying the file from outside does not work — `set_chat_title`
  drops the `SESSION_UUID` from the filename, and the `session:` header is a
  sha256 of the event-log path — so only the stream knows where its file is.
  `chatLogStream.Status()` reports enabled, path, dir, slug, titled, stopped,
  optedOut and a stat-backed exists. Unlike the agent-facing copies, these do
  **not** call `CancelActiveWait` or `AckLimbo`: an orchestrator asking about
  the log must never cancel a `send_message` the agent is blocked on.
  `optout` is idempotent, so a double-click cannot error.

## [0.8.16] — 2026-07-19

### Features
- New `chatlog_close` — the finalize twin of `chatlog_optout`. Committing the
  streaming archive always went dirty one turn later, because the "committed"
  reply is itself a chat event that re-appends to the just-committed `.md`.
  `chatlog_close` freezes this session's `.md` (keeps it, unlike optout), stops
  the index debounce, regenerates `index.html` once, and returns the exact
  repo-relative paths to `git add`. Renames only ever fill a blank: a still-
  untitled export must be named in the close call, an already-titled one is
  never renamed here. Idempotent, and freezing loses nothing — the JSONL event
  log keeps recording, and `set_chat_title` re-opens the export with a
  full-history rewrite.

### Fixes
- The provisional export is now `{date}-{NN}-untitled-{SESSION_UUID}.md` when
  the `SESSION_UUID` env var is non-blank, so a dangling untitled file is
  attributable to the session that wrote it. The display title stays
  "Untitled" and `set_chat_title` drops the suffix.
- A failed retitle no longer goes dark. `SetTitle` used to close and remove the
  old file before building the new one, so a failed rewrite or reopen left
  `s.f == nil` and every subsequent event silently dropped. It now builds the
  new file and opens its append handle first, committing the swap only after
  both succeed — any failure leaves the stream appending to the old filename
  and a later retry works.

## [0.8.15] — 2026-07-19

### Fixes
- The chat never grabs focus from an unfocused document. 102b934 stopped the
  `connected` reconnect path from stealing focus, but reconnects replay missed
  events through the normal live handlers, and `agentMessage` with quick
  replies, `historyEnd` deferred replies, and `draw` all call `enableInput()`
  without the `focusInput` flag — so in the common case (user in the host's
  Terminal tab, iframe websocket drops, agent replies while disconnected) the
  replayed message yanked focus into the chat textarea. The focus call is now
  gated on `document.hasFocus()`.

## [0.8.14] — 2026-07-18

### Features
- Streaming chat-log auto-export: set `AGENT_CHAT_EXPORT_DIR` (relative to
  cwd; cannot escape it) and every chat bubble is appended to
  `{dir}/{date}-{NN}-untitled.md` the moment it happens — attachments are
  copied into `assets/` at that same moment, while the upload files still
  exist. New `set_chat_title` tool renames the file (full header rewrite;
  callable again to rename), and `chatlog_optout` stops the export for the
  session and deletes its `.md` (`set_chat_title` re-enables). The archive's
  `index.html` is now **regenerated from the `.md` files on disk** (after a
  quiet-turn debounce, and on exit) instead of being patched incrementally —
  idempotent, so a git merge conflict in `index.html` heals on the next
  export: accept either side. A `session:` header line lets a restarted
  process (same `AGENT_CHAT_EVENT_LOG`) resume appending to its own file.
  `export_chat_md` remains as the manual escape hatch. Nothing is ever
  auto-committed.
- "Send as interrupting" on a pending user bubble now aborts the agent's
  current tool and submits `check_messages`, so the agent reads ALL queued
  messages through the normal agent-chat channel (full redelivery / ordering /
  file-attachment semantics) instead of having the message text typed
  out-of-band. Bubbles stay pending until the server's real
  `userMessagesConsumed` broadcast flips them, and the interrupt row shows
  only on the bottom-most pending bubble (it drains the whole queue).

### Fixes
- Pending user messages survive a server restart. The event log survived but
  the in-memory queue did not, leaving "ghost" pending bubbles the agent could
  never drain and Delete could not remove. The queue is now rehydrated at
  startup from every `userMessage` with no matching consumed/deleted event.

## [0.8.13] — 2026-07-13

### Fixes
- Pending user-bubble (⋯) menu button unified with the agent bubble's
  menu-button style.

## [0.8.12] — 2026-07-13

### Features
- Pending user bubbles get a (⋯) overflow menu with "Delete" and "Send as
  interrupting".

### Fixes
- The pending-bubble (⋯) menu stays faintly visible at rest so it is
  discoverable on touch screens.

## [0.8.11] — 2026-07-13

### Features
- When embedded in a host that passes `parent_url` (e.g. swe-swe), clicking a
  link to a local address (`localhost`, `127.0.0.1`, or a `*.lvh.me` vhost)
  inside a chat bubble now loads it in the host's App Preview pane instead of a
  new browser tab. The click is posted to the parent window as
  `agent-chat-open-preview`; the host routes it into Preview. Modified clicks
  (cmd/ctrl/shift/alt or non-left button) and non-local links keep the default
  new-tab behaviour, and standalone agent-chat is unaffected.

### Fixes
- No longer steals focus on reconnect.
- The local-preview host check matches `*.lvh.me` subdomains.

## [0.8.10] — 2026-07-12

### Fixes
- The MCP `send_message` call now survives the harness's stdio idle abort
  (Claude Code's ~30-min `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`, which fires with
  no `cancelled` notification) without losing the user's reply. A 60-second
  progress keepalive resets the idle window so a blocked `send_message` can
  wait on a human indefinitely, a single-active-waiter guard prevents duplicate
  waits, and any reply whose delivery dies in transit is redelivered on the
  next `check_messages` behind a `---REDELIVERY---` sentinel.

## [0.8.9] — 2026-07-11

### Features
- Paste images or files directly into the message textarea to upload them.
  A pure file/image paste (no accompanying text) is intercepted and staged
  for upload; a rich-text paste that carries an image snapshot alongside real
  text is inserted as plain text instead, leaving the image out.

### Fixes
- Wide markdown tables now scroll horizontally within their chat bubble
  instead of widening the whole page.

## [0.8.8] — 2026-07-08

### Features
- WebSocket keepalive ping/pong to cut reconnect churn on idle connections.

### Fixes
- The chat no longer force-scrolls to the bottom on reconnect or when a new
  prompt arrives, so your scroll position is preserved.

## [0.8.7] — 2026-07-08

### Fixes
- The loading tick now anchors to the previous bubble's timestamp, keeping the
  elapsed-time counter accurate.
- Session export warns and skips missing attachments instead of failing the
  whole export.

## [0.8.6] — 2026-07-02

### Fixes
- "Fork from here" is hidden on non-forkable progress bubbles.

## [0.8.5] — 2026-06-28

### Features
- Ticking elapsed-time counter on the loading indicator.

## [0.8.4] — 2026-06-28

### Features
- Exported asset filenames are content-addressed with a sha12 suffix, so
  identical assets deduplicate and names are stable across exports.

## [0.8.3] — 2026-06-28

### Features
- Per-bubble "Fork from here" action on agent bubbles, consolidated (along with
  the other bubble actions) into a ⋯ overflow menu.
- Filepath autocomplete now does a BFS directory walk including dotfiles, and
  supports absolute `@/…` queries against a configurable roots allowlist via
  the new `--filepath-roots` flag.

### Fixes
- Wider gap between the fork and play buttons to guard against fat-finger taps.

## [0.8.2] — 2026-06-27

### Features
- Relative-path markdown links now render. The link rule previously matched
  only `http(s)://` URLs, so `[text](/relative/path)` fell through as plain
  text. It now accepts relative URLs too (still blocking `javascript:`),
  mirroring the image rule.
- Relative links and images resolve against the parent window URL when
  embedded. When agent-chat runs inside a host iframe (e.g. swe-swe), reading
  the parent's location is blocked cross-origin, so the embedder passes its
  top-level URL via a `parent_url` query-string parameter. That value is used
  as the base for resolving relative `[text](url)` link hrefs and
  `![alt](url)` image srcs via `new URL()`. Absolute and protocol-relative
  URLs pass through unchanged; with no `parent_url` present it is a no-op,
  preserving prior own-origin behaviour.

### Fixes
- Autocomplete now re-fetches from the provider when client-side cache
  filtering empties the result set, instead of short-circuiting to a bare
  "No results". The provider's informative status ("No emoji matching X" /
  "No files matching X in DIR") is shown consistently, and a race that made
  the no-match state nondeterministic is removed.

### Tests
- `e2e/markdown-images.spec.cjs`: relative links (leading-slash and no-slash),
  `javascript:` rejection, and `parent_url` resolution — origin/path
  resolution, image src, absolute pass-through, no-base fallback, and the
  actual `?parent_url=` load wiring.

## [0.8.1] — 2026-06-20

### Features
- Ctrl/Cmd+Enter always submits. The submit/newline keydown handler now
  treats Ctrl/Cmd+Enter as submit on every platform — including hardware
  keyboards on mobile, where the `isMobile` bail previously swallowed the
  keystroke before any modifier check. Desktop plain Enter still submits;
  Shift/Alt+Enter still insert a newline.
- Welcome quick replies on an empty chat. A genuinely empty chat (zero
  events) now seeds hardcoded "welcome" quick-reply chips so the opening
  state signals "your turn" instead of reading as frozen. They are
  suppressed the moment any history exists (including a `send_progress`-only
  opening), and the agent's first `send_message` replaces them with its own
  context-aware replies. Overridable via the new `-welcome-replies` flag
  (comma-separated; `''` disables).

### Fixes
- Dropped the window `focus` + `visibilitychange` auto-focus
  (`focusChatInput`) that grabbed the textarea on every tab/window
  refocus. The four intentional focus points remain.

### Tests
- `e2e/chat-submit.spec.cjs`: 6 specs over desktop + mobile-UA contexts
  covering Enter / Shift+Enter / Ctrl+Enter / Cmd+Enter, asserting submit
  via `#loading-bubble` with a fresh server per test.
- `eventbus_test.go` (`HasHistory`), `main_test.go` (`parseWelcomeReplies`),
  and `e2e/welcome-replies.spec.cjs` cover the welcome-reply seeding and
  history-suppression behavior.

## [0.8.0] — 2026-05-24

### Features
- Export viewer markdown styling. The chatlog viewer now styles every
  element `marked.parse` emits — blockquotes (including nested and inside
  user bubbles), GFM tables, horizontal rules, `h4`–`h6`, and list items —
  which previously fell back to unstyled browser defaults, so quoted text
  and tables rendered broken in exported archives.
- Viewer assets are agent-chat-owned. `ensureViewerAssets` now overwrites
  `viewer.css`/`viewer.js` on every export instead of skipping existing
  copies, so bundled fixes reach every archive without manual deletion.
  `index.html` keeps its create-if-missing behavior (it is mutated in
  place with manifest entries). See ADR
  `2026-06-11-viewer-assets-agent-owned.md`.
- Exported markdown embeds agent-attached images, not just user uploads.
  Images posted via `send_message`/`send_progress` `image_urls` are copied
  to `assets/` and rendered inline within the agent turn's blockquote,
  matching how user uploads are archived. See ADR
  `2026-05-30-export-embeds-agent-images.md`.
- Agent steered off the built-in AskUserQuestion tool. Its MCQ renders
  only in the chat-invisible TUI and, unlike permission prompts, exposes
  no channel to intercept, so the reply-instructions prompt now directs
  the agent to route choices through `send_message` quick replies instead.

### Fixes
- Restart-safe tool ordinals. The per-tool `agent_tool_seq` counter ticks
  on handler entry to stay aligned with the agent's `.jsonl`, but two
  routine early-returns published no event — `send_message` rejected in
  voice mode, and `check_messages` draining an empty queue. Because
  `SeedToolCounters` reseeds from the on-disk event log at startup, those
  ticks were invisible after a restart, so the next stamp could collide
  with an ordinal the agent's rollout had already used. Both branches now
  emit a hidden `toolMarker` event carrying only the stamp; the UI event
  switches and the markdown exporter ignore unknown event types, so it
  renders nothing, while `SeedToolCounters` recovers the true count. This
  makes the early-return alignment promised in 0.7.1 hold across restarts.

### Tests
- `stamp_test.go`: marker-stamp emission and seed recovery from a
  `toolMarker` phantom. `tools_test.go`: render-guard asserting a
  `toolMarker` produces no markdown and never perturbs elapsed-time deltas.
- `chatlogexport_assets_test.go`: viewer assets are written from the
  embedded source when missing and unconditionally overwritten when
  present (agent-owned). `tools_test.go`: pinned expected-text consts
  updated for the AskUserQuestion steering directive.

## [0.7.1] — 2026-05-23

### Features
- Chat events now carry an `agent_tool_name` + `agent_tool_seq` stamp
  identifying the per-tool ordinal of the MCP call that produced
  them (`send_message`, `send_progress`, `send_verbal_reply`,
  `send_verbal_progress`, `check_messages`). Downstream consumers
  (e.g. a fork resolver) can locate the matching `tool_use_id` /
  `call_id` in the agent's own `.jsonl` rollout without resorting to
  text correlation against bubble content. Counters tick on handler
  entry so even early-return calls (e.g. voice-mode rejection) stay
  aligned with the agent-side `.jsonl` count, and are seeded from the
  on-disk event log at startup so post-restart events keep counting
  from where they left off.

### Tests
- New `stamp_test.go` covering counter increment, restart seeding,
  and stamped vs. unstamped drain paths.

## [0.7.0] — 2026-05-21

### Features
- Pending-receipt state for user bubbles: messages render dim and
  below the typing loader with an "Agent hasn't seen this yet"
  tooltip until the agent actually drains them (via `check_messages`
  or `send_message`), then flip above the loader and revert to normal
  styling. The Send button takes yolo-orange whenever the loading
  indicator is visible, signalling that the next message will queue
  behind in-progress work. `eventbus.go` carries IDs on
  `UserMessage`/`Event`; new `ReceiveUserMessage` /
  `PublishConsumedUserMessage` helpers guarantee
  publish-before-queue ordering, and `DrainMessages` /
  `WaitForMessages` emit `userMessagesConsumed` with the drained IDs.
- Unsend × control on every pending user bubble. Click withdraws the
  message before the agent reads it: the server atomically
  drain-filter-requeues the queue and broadcasts
  `userMessageDeleted` so every tab removes the bubble; the agent's
  next `check_messages` never sees it. Consumed bubbles do not
  expose × — once the model has read the text, "unsend" would be
  misleading. History replay builds a deleted-IDs set and skips
  withdrawn user messages.

### Fixes
- `check_messages` empty-queue results now return the machine-readable
  `{"queue":"empty"}` prefix plus explicit guidance that agents must
  not send a user-visible reply merely to report an empty queue. The
  shared tool-result framing was refactored so barge-in messages are
  appended consistently, including on progress tools, reducing the
  need for defensive polling between steps.
- The iframe bootstrap nudge (`check_messages; reply me with a
  send_message`) is persisted in `sessionStorage`, so reloads do not
  re-type the nudge after a real user message has already been
  delivered. `/clear` resets the persisted flag for a fresh session.
- Frozen quick-reply chips now anchor immediately after the agent
  bubble that created them, even when pending user bubbles or the
  loading indicator are present. This keeps stale/unused reply chips
  visually associated with the correct agent turn.

### Tests
- New `e2e/markdown-images.spec.cjs` drives client-side
  `renderMarkdown()` via Playwright to cover `![alt](url)`, empty
  alt, relative paths, `javascript:` URL rejection, plain-link
  regression, and mixed image+link. Companion visual side-by-side
  bubble screenshot spec (`markdown-images-visual.spec.cjs`) is
  skipped from the default suite; run manually.
- Each Playwright test now runs in its own isolated
  `browser.newContext().newPage()` instead of reusing `pages[0]`,
  eliminating cross-test state bleed (stale autocomplete dropdowns,
  leftover navigations, `ERR_ABORTED` first-of-describe failures)
  that produced 0–4 intermittent failures per run. Trade-off: tests
  no longer ride in the pre-existing Agent View tab.
- `@xyz` autocomplete debounce race fixed by switching the
  no-result-response lookup from `.find()` to `.findLast()`, so the
  final query's response is asserted against even when an
  intermediate query (e.g. just `x`) slips through debounce
  coalescing under CPU pressure.

### Docs
- ADR documenting the pending-message lifecycle: queued, consumed,
  deleted, replayed, and how quick replies relate to pending user
  bubbles.
- Exported chat session capturing the TDD-driven implementation of
  the pending-receipt UX and the unsend × control.
- Exported chat session covering the empty-queue guidance and frozen
  quick-reply placement fixes.

## [0.6.0] — 2026-05-03

### Features
- New MCP tool `export_chat_md(title, target_dir?)` replaces
  `export_chat_html`: server writes a script-style markdown file
  (`**USER**` / `**AGENT**` markers with `> `-blockquoted bodies) to
  `./agent-chats/YYYY-MM-DD-NN-{title}.md`, copies user-attached
  images to `./agent-chats/assets/`, and upserts an `index.html`
  archive landing page that re-renders each chat as speech bubbles
  matching the `[download chat]` HTML look. NN is a per-day index.
- Each agent turn carries an elapsed-time prefix
  (`<small>took 26.5s</small><br>`) computed against the previous
  bubble's timestamp, plus a trailing `[Quick replies]` bullet block
  when the original `send_message` supplied one.
- User-attached image attachments live inside the user blockquote,
  wrapped in a flex `<div>` so md-serve / our viewer tile them
  three-up; each thumbnail is `<a href>`-wrapped for click-to-open
  and middle-click-to-new-tab. GitHub's HTML sanitiser strips the
  inline `style=...`, gracefully degrading to one-image-per-row.
- Bundled chat-archive viewer in `chatlog-viewer/` (embedded via
  `//go:embed`, written on first export). The viewer auto-detects
  legacy table-format exports and the new heading-marker format,
  and renders both as bubbles. Markdown fetches use
  `Accept: text/markdown, text/plain` so md-serve 0.4.0+ returns
  raw bytes via content negotiation.

### Fixes
- Parser hardened with `(?!>)` lookaheads on the turn-marker and
  elapsed-time regexes — turn detection is now blockquote-aware by
  construction, so literal `**USER**` / `<small>took …</small>`
  strings inside chat content can never false-trigger a split.
- Image flex layout now applies to the `<a>` link wrapping each
  thumbnail (the actual flex item) instead of the inner `<img>`,
  fixing the regression where attachments stacked one per row.

### Docs
- `agent-chats/index.html` is the live, browseable archive of every
  chat exported through `export_chat_md`, with a sidebar filter and
  a raw `.md ↗` link per chat.

## [0.5.0] — 2026-04-25

### Features
- New MCP tool `export_chat_html(title, target_path?, image_mode?)`:
  ask a connected browser to render the current chat as a
  self-contained HTML file (uploaded images inlined as base64 data
  URIs) and have the server write it to disk. Default location:
  `./agent-chats/YYYY-MM-DD-{title}.html`, auto-suffixed `-2`/`-3`
  on same-day collision.
- `image_mode` controls image fidelity: `fullsize` (default) keeps
  the original bytes and makes thumbnails clickable in the export
  to open in an in-page lightbox overlay (data: URIs can't be
  navigated to as a top-frame in modern browsers); `thumbnail`
  downsamples each image to a small JPEG via canvas for a compact
  archive.
- Non-image attachments render as plain filename text in exports
  (their `/uploads/*` href is dropped because it won't resolve
  outside the server).
- Top-right download button now also inlines `/uploads/*` images so
  the saved HTML is portable outside the agent-chat server.

### Docs
- ADR for the export feature, including the transient-broadcast bus
  channel that delivers exportRequest without polluting the event log.

## [0.1.15] — 2026-03-14

### Features
- Built-in emoji autocomplete via `:` trigger (1,560 emojis with multi-keyword fuzzy search)
- `replace_trigger` response field: providers can control whether the trigger character is kept or removed on selection
- Auto-detect Chrome CDP endpoint from `BROWSER_CDP_PORT` env var for E2E tests

### Fixes
- Handle object results `{v, h}` in E2E autocomplete response assertion

### Docs
- ADR for `replace_trigger` and built-in emoji autocomplete
- Document `replace_trigger` in autocomplete API reference

### Tests
- Unit tests for emoji handler (match, empty query, no match) and `replace_trigger` passthrough
- E2E tests for emoji selection (trigger removed) and filepath selection (trigger kept)

## [0.1.14] — 2026-03-13

### Features
- Show amber warning bubble when not in iframe, prompting user to type `check_messages`
- Update nudge text to "reply me with a send_message"

## [0.1.12] — 2026-03-11

### Fixes
- Merge default `@=filepath` trigger with custom `--autocomplete-triggers` instead of replacing it

## [0.1.11] — 2026-03-11

### Features
- Add agent-chat branding link to Connected system message

## [0.1.10] — 2026-03-11

### Features
- Pass through `has_more` from external autocomplete providers; update provider contract docs

## [0.1.9] — 2026-03-11

### Features
- Replace beep tones with spoken "Be right back" for voice progress updates
- Preview TTS voice on selection and persist choice in localStorage
- Distinct beep tones for active vs passive listening (superseded by spoken brb)
- Score and rank autocomplete results by match quality
- Add `has_more` flag to autocomplete API; skip client cache when results are truncated

### Fixes
- TTS cutoff on iOS: proportional safety timeout and numbered-list protection
- Prefer local build over npm-installed platform binary

### Docs
- Add 14+ ADRs documenting past architectural decisions
- Add ADR for spoken brb, supersede beep tone ADRs

### Refactor
- Split Makefile test targets into unit-test, e2e-test, e2e-report

### Tests
- Use @dom fuzzy query in E2E autocomplete happy path
- Add no-results scenario to E2E autocomplete suite

## [0.1.8] — 2026-03-01

### Features
- Add per-bubble TTS play button to agent messages
- Trigger-based autocomplete with external provider proxy
- Per-trigger URLs and built-in @filepath autocomplete
- Structured autocomplete response with debug info

### Fixes
- Remind agent to use chat tools after check_messages returns empty
- Include nudge text in interrupt postMessage and support standalone mode
- Nudge agent toward send_message when task is done
- Collapse repeated system messages into counter
- Eager file upload on selection to prevent silent attachment drops
- Show loading and no-results states in autocomplete dropdown
- Filepath autocomplete root-skip and empty-cache bugs

### Docs
- Add autocomplete API reference

### Tests
- Add Playwright E2E test for @filepath autocomplete

## [0.1.7] — 2026-03-01

### Fixes
- Handle loose markdown lists (blank lines between items)

### Tests
- Add loose list cases to markdown torture test

## [0.1.6] — 2026-02-27

### Features
- Show version stamp in chat on connect
- Show version mismatch between server and page
- Voice interrupt — stop/cancel phrases send Esc-Esc to parent PTY
- Add /mcp/orchestrator endpoint for external chat interaction
- Persist unchosen quick replies in chat log
- Extend interrupt detection to typed messages
- Rewrite reply-instructions template with confirmation checklist
- Ask one question at a time in voice mode
- Tell agent not to ask questions in the TUI

### Fixes
- Update test expectations to match current reply-instructions template
- Inline config.js to prevent dark-mode stuck when proxied
- Send historyEnd event after reconnect replay
- Strengthen one-question-per-message rule in voice mode

### Refactor
- Extract message formatting to embedded templates
- Rename voice-suffix template to reply-instructions
- Simplify reply instructions to express intent not steps
- Rename push_message to send_chat_message for consistency

## [0.1.5] — 2026-02-25

### Features
- Broadcast user messages to all browsers and add cursor-based event sync
- Improve markdown rendering and UX polish
- Add blockquote rendering with nested quote support
- Reload event log from disk on server restart
- Track quick_replies state for browser reconnect and strip stale replies
- Show WebSocket connect/disconnect as system messages in chat

### Fixes
- Remove optimistic display from quick reply handler to prevent duplicate bubbles
- Resolve three markdown rendering bugs
- Adjust code block font size and use CSS vars for code backgrounds
- Use readOnly instead of disabled to preserve focus while sending
- Align messages to bottom of chat when few are present
- Scroll to bottom on user message
- Move quick-replies into message flow for inline display

### Docs
- Add README and www/ landing page with screenshots

## [0.1.4] — 2026-02-23

### Features
- Add file upload with drag-drop, thumbnails, and agent file paths
- Add voice mode with STT/TTS and send_verbal_reply tool
- Add send_verbal_progress tool, quick_replies to verbal reply, and iOS TTS fix
- Add speech-detection blink indicator and harden voice mode
- Add image_urls to send tools, timestamps on events, and STT warning
- Elapsed time labels, TTS queue, voice styling, and export improvements
- Add check_messages reminder to all message responses
- Reject send_message when user is in voice mode

### Fixes
- Expand file drop zone to cover entire window
- Voice messages now trigger parent frame notification and show clear STT context
- Let Enter insert newline on mobile, send only via button
- Make speech confirmation prompt explicitly ask for yes/no
- Move voice dropdown to header row and loading indicator below messages
- Split TTS into sentence-sized chunks to avoid iOS truncation

### Refactor
- Simplify loading indicator and quick replies logic
- Simplify voice mode warmup to just "Ready"

## [0.1.3] — 2026-02-22

### Features
- Persist events to JSONL and add playback mode
- Add light/dark theme support, syntax highlighting, and table rendering
- Add -v flag with version and git commit SHA
- Add npm distribution via npx @choonkeat/agent-chat

### Fixes
- Fix link contrast and duplicate first message on reload
- Fix npx execute permission issue with postinstall chmod
- Fix make bump to update optionalDependencies versions

## [0.1.0] — 2026-02-09

### Features
- Initial release: MCP-based chat UI with WebSocket
- Send/receive messages with quick reply chips
- Non-blocking check_messages polling
- Inline canvas drawing with Rough.js hand-drawn rendering
- Lightweight markdown rendering
- Auto-growing textarea input
- Send_progress tool with animated thinking dots
