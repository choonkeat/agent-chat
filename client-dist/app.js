// Agent Chat — browser client
// Plain JS, no build step. Connects to the Go server via WebSocket.

'use strict';

// --- Theme detection ---

function getCookie(name) {
  var match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : null;
}

// The domain the settings cookies are kept on; '' means this exact host.
// Cookies ignore the port, so sessions told apart by port share them anyway.
// Behind the swe-swe tunnel (or a wildcard domain) a session is a hostname
// instead, "{port}.{publicHostname}", while the homepage's chat is on
// publicHostname itself. Dropping the port label gives all of them one domain.
// Four digits or more, so that the IP address in 127.0.0.1.sslip.io stays whole.
function settingsCookieDomain(host) {
  var base = host.replace(/^\d{4,5}\.(?=[^.]+\.)/, '');
  return /[a-z]/i.test(base) && /[^.]\.[^.]/.test(base) && base.indexOf(':') < 0 ? base : '';
}

/** Returns false when the browser did not keep it (too big, privacy mode). */
function writeSettingCookie(name, value) {
  var rest = '; path=/; max-age=' + 60 * 60 * 24 * 365 + '; SameSite=Lax';
  var pair = name + '=' + encodeURIComponent(value);
  var domain = settingsCookieDomain(location.hostname);
  try {
    if (domain) {
      // A cookie of this host alone would hide the shared one.
      document.cookie = name + '=; path=/; max-age=0';
      document.cookie = pair + '; domain=' + domain + rest;
      if (getCookie(name) === value) return true;
    }
    document.cookie = pair + rest;
    return getCookie(name) === value;
  } catch (e) { return false; }
}

// Up to 0.30.0 these cookies were always of one host. Share what this host has,
// unless a shared value exists already: then that one wins.
(function shareSettingCookies() {
  if (!settingsCookieDomain(location.hostname)) return;
  var themeName = (typeof THEME_COOKIE_NAME !== 'undefined') ? THEME_COOKIE_NAME : 'agent-chat-theme';
  var count = {};
  document.cookie.split('; ').forEach(function(c) {
    var name = c.split('=')[0];
    if (name.indexOf('agent-chat-') === 0 && name !== themeName) count[name] = (count[name] || 0) + 1;
  });
  Object.keys(count).forEach(function(name) {
    if (count[name] > 1) document.cookie = name + '=; path=/; max-age=0';
    else writeSettingCookie(name, getCookie(name));
  });
})();

function applyTheme() {
  var cookieName = (typeof THEME_COOKIE_NAME !== 'undefined') ? THEME_COOKIE_NAME : 'agent-chat-theme';
  var theme = getCookie(cookieName) || 'dark';
  document.documentElement.setAttribute('data-theme', theme);
}

applyTheme();
setInterval(applyTheme, 2000);

// --- Parent URL resolution (relative links when embedded in an iframe) ---
// When agent-chat runs inside a swe-swe iframe, a relative markdown link like
// `/foo/bar` or `docs/readme.md` should resolve against the PARENT window's
// URL, not our own iframe URL. A cross-origin parent blocks us from reading
// window.parent.location, so instead the embedder passes its own URL to us as
// the `parent_url` query string parameter on the iframe src. When absent
// (e.g. agent-chat opened standalone), resolution is a no-op and relative
// links keep their previous own-origin behaviour.
var parentBaseUrl = new URLSearchParams(window.location.search).get('parent_url') || '';

// Resolve a possibly-relative URL against the parent window URL. Absolute URLs
// (with a scheme) and protocol-relative (//host) URLs are returned unchanged.
function resolveAgainstParent(url) {
  if (!parentBaseUrl) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || /^\/\//.test(url)) return url;
  try { return new URL(url, parentBaseUrl).href; } catch (e) { return url; }
}

// --- Workspace-file links (the embedder's Files pane) ---
// The embedder passes the origin of its per-session file browser as `files_url`.
// Its presence is the feature flag. A markdown link written as a bare workspace
// path -- [main.go](cmd/swe-swe/main.go) -- points there instead of at the
// parent app, which never served those paths and 404'd. Root-anchored links
// (/api/..., /.swe-swe/uploads/...) and images keep resolving against the
// parent, because the parent is what serves them.
var filesBaseUrl = new URLSearchParams(window.location.search).get('files_url') || '';

// The absolute path of the directory this server runs in, inlined by the server
// as WORKSPACE_ROOT. The embedder roots its Files pane at that same directory,
// so an absolute path underneath it is showable there — which is what the `@/`
// autocomplete produces. Anything outside it (another checkout, a sibling
// worktree) is not servable by this session's pane and stays a parent link.
var workspaceRoot = (typeof WORKSPACE_ROOT === 'string' ? WORKSPACE_ROOT : '').replace(/\/+$/, '');

// Return the workspace-relative path a link should open in the Files pane, or
// '' when the link isn't one (no embedder, absolute URL, out-of-workspace or
// parent-owned root-anchored path, fragment, or query-only).
function workspaceFilePath(url) {
  if (!filesBaseUrl || !url) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || /^\/\//.test(url)) return '';
  if (url.charAt(0) === '/') {
    // The trailing slash makes the prefix stop at a path boundary: without it a
    // session in /worktrees/try123 would claim files in /worktrees/try123-old.
    // Everything else root-anchored (/api/fork/..., /.swe-swe/uploads/...) is
    // served by the parent app, so it keeps resolving there.
    if (workspaceRoot && url.indexOf(workspaceRoot + '/') === 0) {
      return url.slice(workspaceRoot.length + 1);
    }
    return '';
  }
  if (url.charAt(0) === '#' || url.charAt(0) === '?') return '';
  return url.replace(/^\.\//, '');
}

// --- Per-bubble fork ("fork from here") ---
// When embedded in a swe-swe iframe, the embedder appends `fork_session=<live
// session uuid>` to our src alongside `parent_url`. Its presence is the feature
// flag: when non-empty, each agent bubble shows a fork button that opens a new
// swe-swe session branched at that bubble. When absent (standalone agent-chat),
// no button renders and behaviour is unchanged.
var forkSession = new URLSearchParams(window.location.search).get('fork_session') || '';

// Build the absolute fork URL for a given bubble event seq. Resolved against
// parentBaseUrl (the same parent_url used for relative-link resolution) so the
// /api/fork path hits the swe-swe origin, not our iframe origin. mode=after is
// the only cut forkconvo implements today (see task notes), so it's hardcoded.
function forkUrl(seq) {
  return new URL('/api/fork/' + encodeURIComponent(forkSession)
                 + '?bubble=' + seq + '&mode=after', parentBaseUrl).href;
}

// --- "Agent stuck?" link ---
// The embedder appends `terminal_link=1` when it can bring the agent's terminal
// into view (it answers agent-chat-open-terminal). Absent, or standalone, there
// is nowhere to send the user, so no link is drawn.
var canOpenTerminal = window.parent !== window
  && new URLSearchParams(window.location.search).get('terminal_link') === '1';

// How long a message may sit unread before the link shows. Healthy agents were
// measured taking up to 16s.
var STUCK_AFTER_MS = 60000;

var messages = document.getElementById('messages');
var chatInput = document.getElementById('chat-input');
var sendBtn = document.getElementById('btn-send');
var chatEl = document.getElementById('chat');
var quickReplies = document.getElementById('quick-replies');
var btnAttach = document.getElementById('btn-attach');
var filePicker = document.getElementById('file-picker');
var inputContainer = document.getElementById('input-container');
var fileStaging = document.getElementById('file-staging');
var dropZone = document.body;

// A link's host counts as "local" (should load in the embedder's App Preview
// pane rather than a new browser tab) when it's localhost, the loopback IP, or
// a *.lvh.me vhost. Anything else is a real site the Preview iframe can't frame.
function isLocalPreviewHost(host) {
  if (!host) return false;
  host = host.toLowerCase();
  return host === 'localhost'
    || host === '127.0.0.1'
    || host === '[::1]'
    || host === 'lvh.me'
    || host.slice(-7) === '.lvh.me';
}

// The embedder appends `links=parent` when it opens its own session links in
// the page the user is on (swe-swe's homepage). Then a plain click on a link to
// one of its sessions, or to resume one, is handed to it as
// `agent-chat-open-link` instead of opening a tab.
var hostOpensLinks = new URLSearchParams(window.location.search).get('links') === 'parent';
function isHostPageLink(url) {
  if (!hostOpensLinks) return false;
  try { if (url.origin !== new URL(parentBaseUrl).origin) return false; } catch (_) { return false; }
  return /^\/(session|api\/fork)\//.test(url.pathname);
}

// Intercept clicks on local links inside chat bubbles: instead of opening a new
// browser tab, ask the embedder to load them in its App Preview pane. Posted to
// the parent window as `agent-chat-open-preview`; swe-swe listens for it and
// routes the URL into Preview. Only active when embedded with a parent URL (the
// same signal used for relative-link resolution) so standalone agent-chat is
// unaffected. Modified clicks and non-local links keep default new-tab behaviour.
if (messages) {
  messages.addEventListener('click', function (e) {
    if (window.parent === window || !parentBaseUrl) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    var a = e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    // Workspace-file links first: their href points at the Files origin, whose
    // hostname is localhost in the port-based layout and would otherwise be
    // misrouted into App Preview by the isLocalPreviewHost check below.
    var filesPath = a.getAttribute('data-files-path');
    if (filesPath) {
      e.preventDefault();
      window.parent.postMessage({ type: 'agent-chat-open-files', path: filesPath }, '*');
      return;
    }
    var url;
    try { url = new URL(a.href, window.location.href); } catch (_) { return; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
    if (isHostPageLink(url)) {
      e.preventDefault();
      window.parent.postMessage({ type: 'agent-chat-open-link', url: url.href }, new URL(parentBaseUrl).origin);
      return;
    }
    if (!isLocalPreviewHost(url.hostname)) return;
    e.preventDefault();
    window.parent.postMessage({ type: 'agent-chat-open-preview', url: a.href }, '*');
  });
}

var btnVoice = document.getElementById('btn-voice');
// Both live in the conversation icon's menu, which is built on each opening.
var voiceSelect = document.createElement('select');
voiceSelect.id = 'voice-select';
var rateSelect = document.createElement('select');
rateSelect.id = 'rate-select';

var activeWs = null;
var isUserScrolledUp = false;
var pendingNotifyParent = false;
var pendingInterrupt = false;
var pendingClear = false; // awaiting "yes" to confirm /clear context
// firstMessageSent gates the bootstrap nudge sent to the parent terminal on
// the very first user message of a chat. Persisted in sessionStorage so an
// iframe reload doesn't cause the nudge text (`check_messages; reply me with
// a send_message`) to be re-typed into the agent terminal — that re-type was
// observed making agents call check_messages after a real user message had
// already been delivered, producing a vacuous "Queue is empty." reply.
var FIRST_MESSAGE_SENT_KEY = 'agent-chat-first-message-sent';
function readFirstMessageSent() {
  try { return sessionStorage.getItem(FIRST_MESSAGE_SENT_KEY) === '1'; }
  catch (_) { return false; }
}
function writeFirstMessageSent(value) {
  try {
    if (value) sessionStorage.setItem(FIRST_MESSAGE_SENT_KEY, '1');
    else sessionStorage.removeItem(FIRST_MESSAGE_SENT_KEY);
  } catch (_) { /* sessionStorage unavailable — fall back to in-memory only */ }
}
var firstMessageSent = readFirstMessageSent();
var stagedFiles = []; // [{file: File, name: string, previewUrl: string|null, ref: FileRef|null, uploading: bool, uploadFailed: bool, abortController: AbortController|null}]
var lastSeq = 0; // highest event seq received — sent as cursor on reconnect
var interruptPhrases = ['stop', 'wait', 'cancel', 'hold on', 'abort', 'halt', 'pause'];
// Front of every spoken message, in the bubble and in what the agent reads —
// which is how the agent knows to answer aloud.
var VOICE_MARK = '🎤 ';
var clearContextPhrase = 'clear context';
var clearConfirmPhrase = 'yes';
var clearCancelPhrase = 'no';
var clearQuickReplies = ['Yes', 'No'];
// `/clear-and-then <instruction>` wipes the agent's memory and hands it the
// instruction afterwards, with the chat log as the only carrier between the two
// halves. The order matters and is the whole point (see maybeHandleClearPrefix).
// The name says the order: `/clear` alone is the wipe with nothing after it.
var clearPrefix = '/clear-and-then';
var clearBare = '/clear';
// `/compact-and-then <instruction>` is the same sequence with a summary instead
// of a wipe: the agent keeps a condensed memory of the conversation, so no
// resume line naming the chat log is needed — only the wake-up nudge.
var compactPrefix = '/compact-and-then';
var compactBare = '/compact';
// The line typed into the agent's terminal to wake it. The server owns the
// wording (chatNudgeText in tools.go, inlined as CHAT_NUDGE_TEXT) so that this
// page and a headless embedder reading agent_waiting type the same sentence.
// The fallback is only for a page served without its config script.
var chatNudgeText = (typeof CHAT_NUDGE_TEXT === 'string' && CHAT_NUDGE_TEXT) ? CHAT_NUDGE_TEXT : 'check_messages';
// How long to let the terminal settle after the wipe before posting the
// instruction. The parent frame types Esc, then `/clear`, then Enter on its own
// 300ms timers, so the wipe itself is not even keyed in until ~600ms; the rest
// is headroom for the agent CLI to finish resetting. Too short and the resume
// line lands in a screen that is still tearing down.
var clearWipeSettleMs = 2000;
var pendingClearResume = false; // awaiting messageQueued to type the resume line
var pendingCompactResume = false; // awaiting messageQueued to nudge after a /compact
// Summarising takes the agent CLI a while, and the nudge is typed through the
// same channel as an interrupt — one Esc first — so a nudge sent too early
// cancels the summary it was waiting for. This is the wait after the
// instruction is recorded, on top of clearWipeSettleMs.
var compactNudgeDelayMs = 20000;
var warningShown = false; // show "type check_messages" warning only once
var motdShown = false; // show MOTD tip only once per page load

// --- Voice mode state ---
var voiceMode = false;
var voiceStarting = false; // waiting for the mic permission
var voiceRecognition = null;
var selectedVoice = null;
var speechRate = 1;
var isSpeaking = false;
var speakingNow = null;  // the utterance being read: Safari may drop one that nothing refers to, and its end event with it
var stopSpeech = null;   // silences the running speakText for good and returns its onDone, uncalled; set while it runs
var aloudMode = false;   // "Speak messages aloud": messages are read out, mic off
var aloudAllowed = false; // this page was tapped, so the browser lets it speak
var aloudQueue = [];     // replies that arrived while another was being read
var aloudMissed = null;  // last reply seen while a reconnect streams history
var aloudUnread = null;  // newest message this page could not read: read when the user comes back
var aloudUnreadTimer = null;
var historyLoaded = false; // the first history is in: what streams after a reconnect was missed
var isListening = false;
var micRetryCount = 0;
var micRetryMax = 5;
var micRetryBaseDelay = 500; // ms, doubles each retry
var micRetryTimer = null; // guards against concurrent retry scheduling
var ttsUnlocked = false; // tracks whether the TTS warmup completed successfully
var ttsSafetyTimer = null; // safety timeout for stuck TTS
var ttsQueue = []; // queued verbal replies waiting to be spoken

// --- Scroll tracking ---

window.addEventListener('scroll', function () {
  var threshold = 40;
  var distFromBottom = document.documentElement.scrollHeight - window.scrollY - window.innerHeight;
  isUserScrolledUp = distFromBottom > threshold;
});

function scrollToBottom(force) {
  if (!force && isUserScrolledUp) return;
  window.scrollTo(0, document.documentElement.scrollHeight);
}

// --- Re-pin on viewport change ---
//
// #chat-footer is position: sticky, so it paints over flow content whenever the
// document is not scrolled to the very end. Opening the on-screen keyboard
// shortens the visible area without moving the scroll offset, which puts the
// last messages underneath the footer. Re-pin to the bottom, unless the reader
// deliberately scrolled up.
//
// Two listeners, not one: inside an iframe the host resizes the frame and the
// inner window fires `resize`; in a standalone iOS Safari tab the keyboard is an
// overlay, the layout viewport does not change, and only visualViewport reports
// it.
function repinOnViewportChange() {
  // Twice: once now, because requestAnimationFrame is throttled to a standstill
  // while the page is in a background tab, and once a frame later, because
  // Safari has not finished settling the viewport when the event fires — so the
  // scrollHeight read now can be stale. scrollToBottom is idempotent.
  scrollToBottom(false);
  requestAnimationFrame(function () { scrollToBottom(false); });
}

window.addEventListener('resize', repinOnViewportChange);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', repinOnViewportChange);
}

// --- Timestamp helper ---

function ts() {
  return new Date().toISOString().slice(11, 23);
}

// --- Message rendering ---

function clearMessages() {
  messages.innerHTML = '';
  messages.appendChild(quickReplies); // keep as last child for appendMessage
  lastBubbleTs = 0;
}

// --- Syntax highlighting ---

function highlightCode(code, lang) {
  var parts = [];
  var idx = 0;
  function save(cls, text) {
    var id = idx++;
    parts[id] = '<span class="hl-' + cls + '">' + text + '</span>';
    return '\x00P' + id + '\x01';
  }

  var useHash = /^(python|py|ruby|rb|bash|sh|shell|zsh|yaml|yml|toml|perl|r|makefile|dockerfile|coffee)$/i.test(lang);
  var useDash = /^(sql|lua|haskell|hs|elm|ada)$/i.test(lang);

  // 1. Protect strings
  code = code.replace(/"(?:[^"\\]|\\.)*"/g, function(m) { return save('s', m); });
  code = code.replace(/'(?:[^'\\]|\\.)*'/g, function(m) { return save('s', m); });

  // 2. Protect comments
  code = code.replace(/\/\/[^\n]*/g, function(m) { return save('c', m); });
  code = code.replace(/\/\*[\s\S]*?\*\//g, function(m) { return save('c', m); });
  if (useHash) {
    code = code.replace(/#[^\n]*/g, function(m) { return save('c', m); });
  }
  if (useDash) {
    code = code.replace(/--[^\n]*/g, function(m) { return save('c', m); });
  }

  // 3. Keywords
  var kw = 'abstract|async|await|bool|break|case|catch|chan|char|class|const|continue|debugger|def|default|defer|delete|do|double|elif|else|enum|export|extends|extern|false|final|finally|float|fn|for|from|func|function|go|if|impl|implements|import|in|instanceof|int|interface|is|lambda|let|long|match|mod|mut|new|nil|none|not|null|of|or|package|pass|private|protected|pub|public|raise|range|return|select|self|short|signed|static|string|struct|super|switch|this|throw|trait|true|try|type|typeof|undefined|unless|unsigned|until|use|var|void|where|while|with|yield';
  code = code.replace(new RegExp('\\b(' + kw + ')\\b', 'g'), function(m) { return save('k', m); });

  // 4. Numbers
  code = code.replace(/\b(\d+\.?\d*(?:e[+-]?\d+)?)\b/gi, function(m) { return save('n', m); });

  // Restore placeholders
  return code.replace(/\x00P(\d+)\x01/g, function(_, id) { return parts[parseInt(id)]; });
}

// --- Table helpers ---

function parseTableRow(row) {
  return row.replace(/^\||\|$/g, '').split('|');
}

function parseTableAlign(sep) {
  return sep.replace(/^\||\|$/g, '').split('|').map(function(c) {
    c = c.trim();
    if (c[0] === ':' && c[c.length - 1] === ':') return 'center';
    if (c[c.length - 1] === ':') return 'right';
    return '';
  });
}

// --- Markdown rendering ---

// --- Bare workspace-path autolinking ---
// The server attaches `file_paths` to a bubble: the paths its text names that
// really exist on disk (it is the only side that can stat). Each entry is
// {raw, path, dir} — `raw` is the exact substring to find, `path` is
// workspace-relative for the href, and the visible text is composed from
// path+dir so `./docs/adr`, `docs/adr/` and `@docs/adr` all read `@docs/adr/`.
//
// Without `files_url` there is no Files pane for a link to open, so the whole
// thing stays off and paths render as the plain text they always were.
function autolinkFilePaths(html, filePaths) {
  var found = filePathMatcher(filePaths);
  if (!found) return html;
  var matcher = found.matcher, byRaw = found.byRaw;

  // Split on tags so substitution only touches text, never an attribute value,
  // and track anchor depth so a path inside an existing link's text (a bare URL
  // that happens to contain one) is left alone rather than nested.
  var anchorDepth = 0;
  return html.split(/(<[^>]*>)/).map(function (part, i) {
    if (i % 2) {
      if (/^<a\b/i.test(part)) anchorDepth++;
      else if (/^<\/a\s*>/i.test(part) && anchorDepth > 0) anchorDepth--;
      return part;
    }
    if (anchorDepth > 0) return part;
    return part.replace(matcher, function (raw) {
      return filePathAnchor(byRaw[raw]) || raw;
    });
  }).join('');
}

// The regex that finds a bubble's file_paths raws in its text, plus the entry
// for each raw. Null when there is nothing to link (no Files pane, no paths).
function filePathMatcher(filePaths) {
  if (!filesBaseUrl || !filePaths || !filePaths.length) return null;

  // Longest raw first: regex alternation takes the first branch that matches at
  // a position, so `docs/adr/x.md` must be offered before `docs/adr`.
  var entries = filePaths.slice().sort(function (a, b) {
    return (b.raw || '').length - (a.raw || '').length;
  });
  var byRaw = {};
  var alternatives = [];
  entries.forEach(function (entry) {
    if (!entry || !entry.raw || byRaw[entry.raw]) return;
    byRaw[entry.raw] = entry;
    alternatives.push(entry.raw.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&'));
  });
  if (!alternatives.length) return null;

  // Path characters on either side veto a match, so `docs/adr` does not fire
  // inside `docs/adrenaline`. After the path, a run of `.`, `-`, `~` or `@`
  // vetoes only when a path character follows it: those are exactly what the
  // server trims off as sentence noise, so `docs/adr.` and `app.js...` link
  // while `docs/adr.md` and `app.js-old` still do not.
  var matcher = new RegExp(
    '(?<![A-Za-z0-9_.@~/-])(' + alternatives.join('|') + ')(?![.@~-]*[A-Za-z0-9_/])',
    'g'
  );
  return { matcher: matcher, byRaw: byRaw };
}

// The anchor a workspace path renders as — same shape the markdown-link rule
// emits (absolute href + data-files-path), so click routing and cmd-click work
// with no new handler. Returns '' when there is nothing to link, so callers can
// fall back to whatever they had.
function filePathAnchor(entry) {
  var filesPath = entry && filesBaseUrl && workspaceFilePath(entry.path);
  if (!filesPath) return '';
  // A directory keeps its trailing slash in the href and data-files-path too:
  // the Files pane shows a listing only for a path ending in '/', otherwise a
  // folder with an index.html opens as that page.
  if (entry.dir) filesPath += '/';
  var absolute = entry.path;
  try { absolute = new URL(filesPath, filesBaseUrl).href; } catch (e) { /* keep raw */ }
  return '<a href="' + absolute.replace(/"/g, '&quot;')
    + '" data-files-path="' + filesPath.replace(/"/g, '&quot;')
    + '" target="_blank" rel="noopener">@' + filesPath + '</a>';
}

// [[name]] -> a Files-pane link that md-serve resolves at click time: one file
// with that name opens it, none or several open its finder. Same anchor shape
// as filePathAnchor, so the click handler routes it unchanged. The name must
// start with a letter or digit, which keeps shell `[[:space:]]`, `[[...]]` and
// code like `[[880, 0]]` as plain text.
var WIKI_LINK_RE = /\[\[([A-Za-z0-9][A-Za-z0-9_.\-]*(?:\/[A-Za-z0-9_.\-]+)*)\]\]/g;

function wikiLinkAnchor(name) {
  if (!filesBaseUrl) return '';
  var filesPath = '_md-serve-resolve?name=' + encodeURIComponent(name);
  var absolute = filesPath;
  try { absolute = new URL(filesPath, filesBaseUrl).href; } catch (e) { /* keep raw */ }
  return '<a href="' + absolute.replace(/"/g, '&quot;')
    + '" data-files-path="' + filesPath.replace(/"/g, '&quot;')
    + '" title="Find ' + name.replace(/"/g, '&quot;') + ' in Files'
    + '" target="_blank" rel="noopener"><span class="wiki-bracket">[[</span>'
    + name + '<span class="wiki-bracket">]]</span></a>';
}

// Look up a code span's exact content in the bubble's file_paths. Whole-content
// match only: `see docs/adr` stays literal code, `docs/adr` becomes a link.
// Anything partial would re-open the hole the code-span stash exists to close.
function filePathEntryFor(content, filePaths) {
  if (!filePaths || !filePaths.length) return null;
  var wanted = (content || '').trim();
  if (!wanted) return null;
  for (var i = 0; i < filePaths.length; i++) {
    if (filePaths[i] && filePaths[i].raw === wanted) return filePaths[i];
  }
  return null;
}

// A list item line: optional indentation, a bullet (- or *) or a number followed
// by a dot, then at least one space. The indentation is what nesting is built
// from, so it is captured, not skipped.
var LIST_ITEM_RE = /^([ \t]*)(?:[-*]|\d+\.)[ \t]+(.*)$/;

// Width of a line's leading whitespace, tabs counted as 4 columns so a
// tab-indented sub-item nests under a space-indented parent.
function listIndentWidth(prefix) {
  var width = 0;
  for (var i = 0; i < prefix.length; i++) {
    width += prefix.charAt(i) === '\t' ? 4 : 1;
  }
  return width;
}

// Strip `width` columns of leading whitespace, tabs counted as 4 like above.
function dedentBy(line, width) {
  var i = 0;
  var used = 0;
  while (i < line.length && used < width) {
    var ch = line.charAt(i);
    if (ch === ' ') used += 1;
    else if (ch === '\t') used += 4;
    else break;
    i++;
  }
  return line.slice(i);
}

// A non-item line indented past its item's marker belongs to that item — it is
// a continuation block (a quote, a paragraph, a code block) rather than the end
// of the list. Two columns past the marker's own indentation is where content
// starts for "- " and "1. " alike.
function isItemContinuation(line, item) {
  if (!item || line.trim() === '') return false;
  return listIndentWidth(line.match(/^([ \t]*)/)[1]) >= item.indent + 2;
}

// The number an ordered item was typed with: "6." opens the list at 6. Without
// this every interrupted list restarts at 1, however the source was numbered.
function orderedStart(line) {
  var m = line.match(/^[ \t]*(\d+)\./);
  return m ? parseInt(m[1], 10) : 1;
}

// Render the block(s) indented under one item: drop the blank lines that only
// marked the gap, strip the common indentation, then run the same block rules
// over what is left — so a quote is a quote and a list is a list, not the
// literal "&gt;" lines this used to leave behind.
function renderItemContinuation(item) {
  var lines = item.cont.slice();
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  if (!lines.length) return '';
  var strip = Infinity;
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    strip = Math.min(strip, listIndentWidth(lines[i].match(/^([ \t]*)/)[1]));
  }
  var dedented = lines.map(function (line) {
    return line.trim() === '' ? '' : dedentBy(line, strip);
  });
  var out = parseBlocks(dedented.join('\n'));
  // A block of its own sits straight against the item's text; loose prose needs
  // the line break the blank line stood for.
  return /^\s*</.test(out) ? out : '<br>' + out;
}

// Turn every run of list lines into nested <ul>/<ol> markup, leaving all other
// lines untouched. A single blank line between items keeps the list going (the
// old flat rules allowed that too), and so does a block indented under the item
// we are inside; anything else ends the block.
function parseLists(text) {
  var lines = text.split('\n');
  var out = [];
  var i = 0;
  while (i < lines.length) {
    if (!LIST_ITEM_RE.test(lines[i])) {
      out.push(lines[i]);
      i++;
      continue;
    }
    var items = [];
    while (i < lines.length) {
      var m = lines[i].match(LIST_ITEM_RE);
      if (m) {
        items.push({
          indent: listIndentWidth(m[1]),
          ordered: /^[ \t]*\d/.test(lines[i]),
          start: orderedStart(lines[i]),
          text: m[2],
          cont: [],
        });
        i++;
        continue;
      }
      var last = items[items.length - 1];
      // An indented block under the last item is part of that item.
      if (isItemContinuation(lines[i], last)) {
        last.cont.push(lines[i]);
        i++;
        continue;
      }
      // A lone blank line only survives if the list goes on after it: another
      // item, or a block indented under the item we are inside.
      if (lines[i].trim() === '' && i + 1 < lines.length) {
        if (LIST_ITEM_RE.test(lines[i + 1])) {
          i++;
          continue;
        }
        if (isItemContinuation(lines[i + 1], last)) {
          last.cont.push('');
          i++;
          continue;
        }
      }
      break;
    }
    out.push(buildList(items, 0, items[0].indent).html);
  }
  return out.join('\n');
}

// Emit one list starting at items[start], consuming every following item that
// is indented at least as far. A deeper item becomes a nested list inside the
// item above it; a same-level item of the other kind closes this list and opens
// the other one. Returns the markup plus the index of the first item left over.
function buildList(items, start, indent) {
  var ordered = items[start].ordered;
  var tag = ordered ? 'ol' : 'ul';
  // "6." opens at 6; only 1 is left implicit, as CommonMark has it.
  var from = ordered && items[start].start !== 1 ? ' start="' + items[start].start + '"' : '';
  var html = '<' + tag + from + '>';
  var i = start;
  while (i < items.length && items[i].indent >= indent) {
    if (items[i].ordered !== ordered) break;
    var body = items[i].text;
    var next = i + 1;
    if (next < items.length && items[next].indent > items[i].indent) {
      var child = buildList(items, next, items[next].indent);
      body += child.html;
      next = child.next;
    }
    html += '<li>' + body + renderItemContinuation(items[i]) + '</li>';
    i = next;
  }
  html += '</' + tag + '>';
  // Same indentation, different kind: a sibling list rather than a nested one.
  if (i < items.length && items[i].indent >= indent) {
    var sibling = buildList(items, i, indent);
    return { html: html + sibling.html, next: sibling.next };
  }
  return { html: html, next: i };
}

// Block-level rules, run over the whole message and again over the inside of
// every blockquote. Quoted content used to get none of them: lists were parsed
// before quotes and never looked past the "&gt;" prefix, and the quote rule only
// recursed into itself — so a quoted list rendered as plain text with <br>s.
function parseBlocks(text) {
  // Headings (# through ######)
  text = text.replace(/^(#{1,6}) (.+)$/gm, function(_, hashes, body) {
    var level = hashes.length;
    return '<h' + level + '>' + body + '</h' + level + '>';
  });
  // Horizontal rules (---, ***, ___ on their own line)
  text = text.replace(/^(---|\*\*\*|___)$/gm, '<hr>');
  // Lists — ordered and unordered, nested by leading indentation. One parser for
  // both: two independent regex passes can only ever produce two flat lists,
  // which is why indented items used to fall through as plain text.
  text = parseLists(text);
  return parseBlockquotes(text);
}

// Blockquotes: every run of lines starting with ">" becomes one quote. The
// marker takes the rest of the line whatever it is, so a lone ">" is a blank
// line *inside* the quote rather than a literal ">" that splits it in two, and
// ">text" with no space quotes like CommonMark says it should. Nesting (">>")
// falls out of running the block rules over the stripped content.
function parseBlockquotes(text) {
  return text.replace(/(^&gt;.*(?:\n&gt;.*)*)/gm, function(block) {
    return '<blockquote>' + parseBlocks(block.replace(/^&gt; ?/gm, '')) + '</blockquote>';
  });
}

// Splits a bare URL match into [url, trailing prose]. The sentence around a URL
// supplies its final "." or ",", and a closing bracket belongs to the URL only
// when the URL also opened it (wiki/Foo_(bar) keeps its ")", "(see x.com)" does
// not). Runs on escaped text, so a trailing entity is one unit, not a ";".
function splitUrlTrailingPunctuation(url) {
  var openers = { ')': '(', ']': '[', '}': '{' };
  var end = url.length, prev;
  do {
    prev = end;
    var head = url.slice(0, end);
    var entity = head.match(/&(?:amp|lt|gt);$/);
    var last = head.charAt(end - 1);
    if (entity) {
      end -= entity[0].length;
    } else if (/[.,:;!?'"*_~]/.test(last)) {
      end--;
    } else if (openers[last] && head.split(last).length > head.split(openers[last]).length) {
      end--;
    }
  } while (end < prev);
  // Nothing but a scheme left ("https://..."): not a link, leave it whole.
  if (/^https?:\/*$/.test(url.slice(0, end))) return [url, ''];
  return [url.slice(0, end), url.slice(end)];
}

// renderMarkdown's first pass escapes & < > but not ", because the code
// highlighter needs real quotes. So every value placed in a double-quoted
// attribute must go through this, or a " in it opens new attributes. Unlike
// escapeAttr, it leaves & alone: this text is already entity-escaped.
function quoteEscaped(value) {
  return value.replace(/"/g, '&quot;');
}

// Links bare URLs in text only. Skipping tags keeps a URL inside an existing
// href, src or alt from being rewritten into markup there, and skipping anchor
// text keeps [https://a.com](https://b.com) from nesting one link in another.
function linkBareUrls(html) {
  var anchorDepth = 0;
  return html.split(/(<[^>]*>)/).map(function(part, i) {
    if (i % 2) {
      if (/^<a\b/i.test(part)) anchorDepth++;
      else if (/^<\/a\s*>/i.test(part) && anchorDepth > 0) anchorDepth--;
      return part;
    }
    if (anchorDepth > 0) return part;
    return part.replace(/(?<!["=])(https?:\/\/[^\s<]+)/g, function(match) {
      var parts = splitUrlTrailingPunctuation(match);
      return '<a href="' + quoteEscaped(parts[0]) + '" target="_blank" rel="noopener">' + parts[0] + '</a>' + parts[1];
    });
  }).join('');
}

function renderMarkdown(text, filePaths) {
  // Escape HTML
  var html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Code blocks with syntax highlighting; use &#10; for newlines to prevent table regex matching inside.
  // Stashed behind a placeholder like the inline spans below, so no later rule
  // can reach inside rendered code — the workspace-path autolink in particular
  // would happily rewrite a path shown as an example. Restored before the
  // block-level newline cleanup, which still needs to see the real <pre>.
  var codeBlocks = [];
  // A fence inside a quote has "> " on every line, the code lines included.
  // Those marks belong to the quote, not the code: strip them from the code and
  // keep them in front of the placeholder, so the quote rule still wraps it.
  html = html.replace(/(^(?:&gt; ?)+)?```(\w*)\n?([\s\S]*?)```/gm, function(_, prefix, lang, code) {
    prefix = prefix || '';
    var depth = (prefix.match(/&gt;/g) || []).length;
    if (depth) code = code.replace(new RegExp('^(?:&gt; ?){0,' + depth + '}', 'gm'), '');
    var highlighted = lang ? highlightCode(code, lang) : code;
    highlighted = highlighted.replace(/\n/g, '&#10;');
    var cls = lang ? ' class="language-' + lang + '"' : '';
    var idx = codeBlocks.push('<pre><code' + cls + '>' + highlighted + '</code></pre>') - 1;
    return prefix + '\u0000PRE' + idx + '\u0000';
  });
  // Inline code (same line only to prevent dangling backtick eating content).
  // Stash code spans behind placeholders so later inline rules (bold/italic/links)
  // don't mangle their contents — per CommonMark, code span text is literal.
  //
  // One exception: a span whose ENTIRE content is a path the server confirmed
  // exists becomes a link instead of <code>. Backticks are the most natural way
  // to write a path in chat, and leaving those unlinked while a bare one linked
  // was the first thing to bite after the feature shipped. Fenced blocks stay
  // literal, so they remain the way to show a path without linking it. The
  // anchor lands in the stash, which is restored after autolinkFilePaths, so it
  // can never be double-wrapped.
  var codeSpans = [];
  html = html.replace(/`([^`\n]+)`/g, function(_, content) {
    var linked = filePathAnchor(filePathEntryFor(content, filePaths));
    var idx = codeSpans.push(linked || '<code>' + content + '</code>') - 1;
    return '\u0000CODE' + idx + '\u0000';
  });
  // [[name]] links. Stashed after code (so `[[x]]` in code stays literal) and
  // before emphasis (so project_mca_hub keeps its underscores). Restored after
  // autolinkFilePaths, so the anchor is never wrapped twice.
  var wikiLinks = [];
  if (filesBaseUrl) {
    html = html.replace(WIKI_LINK_RE, function(raw, name) {
      var anchor = wikiLinkAnchor(name);
      if (!anchor) return raw;
      return '\u0000WIKI' + (wikiLinks.push(anchor) - 1) + '\u0000';
    });
  }
  // Tables
  html = html.replace(/(\|[^\n]+\|\n\|[-:| ]+\|\n(?:\|[^\n]+\|\n?)+)/g, function(block) {
    var lines = block.trim().split('\n');
    if (lines.length < 3) return block;
    if (!/^\|[-:| ]+\|$/.test(lines[1])) return block;
    var headers = parseTableRow(lines[0]);
    var aligns = parseTableAlign(lines[1]);
    var out = '<table><thead><tr>';
    headers.forEach(function(h, i) {
      var a = aligns[i] ? ' style="text-align:' + aligns[i] + '"' : '';
      out += '<th' + a + '>' + h.trim() + '</th>';
    });
    out += '</tr></thead><tbody>';
    for (var r = 2; r < lines.length; r++) {
      if (!lines[r].trim()) continue;
      var cells = parseTableRow(lines[r]);
      out += '<tr>';
      cells.forEach(function(c, i) {
        var a = aligns[i] ? ' style="text-align:' + aligns[i] + '"' : '';
        out += '<td' + a + '>' + c.trim() + '</td>';
      });
      out += '</tr>';
    }
    out += '</tbody></table>';
    return out;
  });
  // Headings, rules, lists and blockquotes — see parseBlocks.
  html = parseBlocks(html);
  // A confirmed path holding `_` or `*` (pkg/__init__.py) would be cut up by
  // the emphasis rules below into `pkg/<strong>init</strong>.py`, leaving no
  // raw for autolinkFilePaths to find. Hide those paths from emphasis only;
  // they are back in the text before the link rules run.
  var emphasisSafe = [];
  var pathsFound = filePathMatcher(filePaths);
  if (pathsFound) {
    html = html.replace(pathsFound.matcher, function (raw) {
      if (!/[_*]/.test(raw)) return raw;
      return '\u0000PATH' + (emphasisSafe.push(raw) - 1) + '\u0000';
    });
  }
  // Bold (**text** or __text__)
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__(.+?)__/g, '<strong>$1</strong>');
  // Italic (*text* or _text_)
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/(?<!\w)_(.+?)_(?!\w)/g, '<em>$1</em>');
  html = html.replace(/\u0000PATH(\d+)\u0000/g, function(_, idx) {
    return emphasisSafe[parseInt(idx, 10)];
  });
  // Images ![alt](url) — accept absolute (http/https) AND relative URLs since
  // chat content often embeds images by path. Block `javascript:` for safety.
  // Must run before the link rule so the leading "!" is consumed.
  html = html.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function(_, alt, url) {
    if (/^\s*javascript:/i.test(url)) return alt;
    return '<img src="' + quoteEscaped(resolveAgainstParent(url)) + '" alt="' + quoteEscaped(alt) + '">';
  });
  // Links [text](url) — accept absolute (http/https) AND relative URLs since
  // chat content often links by path. Block `javascript:` for safety.
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function(_, text, url) {
    if (/^\s*javascript:/i.test(url)) return text;
    // Workspace paths get an absolute Files-pane href (so cmd-click opens a
    // real browser tab) plus data-files-path, which the click handler below
    // uses to route a plain click into the embedder's Files pane instead.
    var filesPath = workspaceFilePath(url);
    if (filesPath) {
      var absolute = url;
      try { absolute = new URL(filesPath, filesBaseUrl).href; } catch (e) { /* keep raw */ }
      return '<a href="' + absolute.replace(/"/g, '&quot;')
        + '" data-files-path="' + filesPath.replace(/"/g, '&quot;')
        + '" target="_blank" rel="noopener">' + text + '</a>';
    }
    return '<a href="' + quoteEscaped(resolveAgainstParent(url)) + '" target="_blank" rel="noopener">' + text + '</a>';
  });
  // Bare URLs
  html = linkBareUrls(html);
  // Bare workspace paths the server confirmed exist. Runs here, after the two
  // link rules, so an already-linked path is never re-wrapped and the anchors
  // above are skipped as tags.
  html = autolinkFilePaths(html, filePaths);
  html = html.replace(/\u0000WIKI(\d+)\u0000/g, function(_, idx) {
    return wikiLinks[parseInt(idx, 10)];
  });
  // Restore fenced code blocks: after every rule that could have reached into
  // them, before the block-level cleanup below that expects a real <pre>.
  html = html.replace(/\u0000PRE(\d+)\u0000/g, function(_, idx) {
    return codeBlocks[parseInt(idx, 10)];
  });
  // Clean up newlines adjacent to block-level elements to avoid double spacing
  html = html.replace(/\n*(<\/?(h[1-6]|hr|ul|ol|li|pre|table|thead|tbody|tr|th|td|blockquote)[\s>])/g, '$1');
  html = html.replace(/(<\/(h[1-6]|hr|ul|ol|li|pre|table|thead|tbody|tr|th|td|blockquote)>)\n*/g, '$1');
  // Newlines
  html = html.replace(/\n/g, '<br>');
  // Restore stashed inline code spans
  html = html.replace(/\u0000CODE(\d+)\u0000/g, function(_, idx) {
    return codeSpans[parseInt(idx, 10)];
  });
  return html;
}

// A video shows its first frame with a play button over it. The type is
// checked first; the extension covers a file whose type the browser left empty.
var VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'webm', 'ogv'];

function isVideoFile(type, name) {
  if (type && type.indexOf('video/') === 0) return true;
  var dot = (name || '').lastIndexOf('.');
  return dot >= 0 && VIDEO_EXTENSIONS.indexOf(name.slice(dot + 1).toLowerCase()) >= 0;
}

// A muted, paused <video> that only fetches enough to draw a frame. "#t=0.1"
// asks for a frame just past the start: iPhone Safari otherwise draws nothing
// until the video is played. A browser that cannot decode the video (Chrome
// and some iPhone .mov files) gets the "no-frame" class, which shows the name
// on a plain box behind the same play button.
function makeVideoThumb(src, name, className) {
  var box = document.createElement('div');
  box.className = className + ' video-thumb';
  box.title = name;
  var video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.preload = 'metadata';
  video.src = src + '#t=0.1';
  video.addEventListener('error', function() { box.classList.add('no-frame'); });
  box.appendChild(video);
  var label = document.createElement('span');
  label.className = 'video-thumb-name';
  label.textContent = name;
  box.appendChild(label);
  var play = document.createElement('span');
  play.className = 'video-play';
  play.setAttribute('aria-hidden', 'true');
  box.appendChild(play);
  return box;
}

function renderFileAttachments(files) {
  if (!files || files.length === 0) return null;
  var container = document.createElement('div');
  container.className = 'file-attachments';
  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    var isImage = f.type && f.type.indexOf('image/') === 0;
    if (isImage) {
      var img = document.createElement('img');
      img.className = 'file-thumb';
      img.src = f.url;
      img.alt = f.name;
      img.title = f.name;
      img.addEventListener('click', (function(url) {
        return function() { window.open(url, '_blank'); };
      })(f.url));
      container.appendChild(img);
    } else if (isVideoFile(f.type, f.name)) {
      var vt = makeVideoThumb(f.url, f.name, 'file-thumb');
      vt.setAttribute('role', 'link');
      vt.setAttribute('tabindex', '0');
      vt.setAttribute('aria-label', 'Play ' + f.name);
      vt.addEventListener('click', (function(url) {
        return function() { window.open(url, '_blank'); };
      })(f.url));
      container.appendChild(vt);
    } else {
      var link = document.createElement('a');
      link.className = 'file-attachment-link';
      link.href = f.url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = f.name;
      container.appendChild(link);
    }
  }
  return container;
}

// --- Per-bubble overflow ("⋯") menu ---
// Every bubble's actions live behind a single "⋯" button instead of stacked
// round buttons. This keeps short (1–2 line) bubbles tidy (a stacked button
// would float above them) and turns the actions into large, clearly-labeled tap
// targets — the menu selection itself is the deliberate gate, so fork needs no
// extra confirm. Copy as markdown is the item every bubble has; Speak aloud is
// agent-only, Fork from here needs a forkable seq, and the queue actions
// (Delete, Send as interrupting) are user-side and pending-only.

var ICON_SPEAK = '<svg viewBox="0 0 24 24"><polygon points="6,4 20,12 6,20"/></svg>';
var ICON_FORK = '<svg viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><path d="M6 8.4v3.6a3 3 0 0 0 3 3h6M18 8.4v3.6" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
var ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 6h16M9 6V4h6v2M7 6l1 13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1l1-13M10 10v6M14 10v6"/></svg>';
var ICON_INTERRUPT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="13,3 4,14 11,14 10,21 20,9 13,9 13,3"/></svg>';
var ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M6 15H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v1"/></svg>';
var ICON_DOTS = '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';

var openBubbleMenu = null; // the currently-open menu element (carries .ownerBtn)

function closeBubbleMenu() {
  if (openBubbleMenu) {
    openBubbleMenu.remove();
    openBubbleMenu = null;
  }
}

function makeMenuItem(action, label, icon) {
  var b = document.createElement('button');
  b.type = 'button';
  b.dataset.action = action;
  b.innerHTML = '<span class="bubble-menu-ic">' + icon + '</span><span>' + label + '</span>';
  return b;
}

// --- Clipboard ---
// Two routes, because neither covers every place this UI runs:
//
//   1. navigator.clipboard.writeText — only exists in a secure context (https
//      or localhost), and inside a cross-origin iframe it additionally needs
//      the host page to grant `clipboard-write` via Permissions Policy. The
//      swe-swe chat iframe does NOT grant it today, so writeText() rejects
//      there with NotAllowedError.
//   2. document.execCommand('copy') on an off-screen textarea — deprecated but
//      universally implemented, works on plain http, and is NOT gated by
//      Permissions Policy. It only needs the call to sit inside a user gesture,
//      which a menu click is.
//
// We cannot usefully feature-detect (1): its *presence* says nothing about
// whether the embedding page permits it, and only Chrome answers a
// permissions query for it. So we always offer the action and let the attempt
// decide — (1) first for correctness, (2) on any rejection.
function copyTextToClipboard(text, onResult) {
  function fallback() {
    var ok = false;
    var ta = document.createElement('textarea');
    ta.value = text;
    // Off-screen but focusable — display:none or visibility:hidden would make
    // the selection (and therefore the copy) a no-op.
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    try {
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    }
    ta.remove();
    if (onResult) onResult(ok);
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      if (onResult) onResult(true);
    }, fallback);
    return;
  }
  fallback();
}

function showCopyToast(ok) {
  showToast(ok ? 'Copied as markdown' : 'Copy failed', !ok);
}

// Brief centred confirmation — the menu closes on click, so the item itself
// cannot report back.
function showToast(text, failed) {
  var t = document.getElementById('copy-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'copy-toast';
    document.body.appendChild(t);
  }
  t.textContent = text;
  t.classList.toggle('failed', !!failed);
  t.classList.add('show');
  clearTimeout(t.hideTimer);
  t.hideTimer = setTimeout(function () { t.classList.remove('show'); }, failed ? 4000 : 1600);
}

// The raw markdown a bubble was built from, stashed on the element at render
// time (the DOM only keeps the rendered HTML). Falls back to the visible text
// for bubbles with no source — e.g. locally-generated notices.
function bubbleMarkdown(bubble) {
  return (bubble && bubble.dataset.md) || (bubble ? bubble.innerText : '');
}

// The rows a bubble offers, built fresh each time the menu opens: what is on
// offer changes as the bubble does (a pending message loses Delete once the
// agent has it). Rows are markup only — the single delegated listener below
// dispatches on data-action, so a transcript of a thousand bubbles still costs
// exactly one click listener rather than one per row.
function bubbleMenuItems(bubble) {
  var items = [];
  items.push(makeMenuItem('copy', 'Copy as markdown', ICON_COPY));

  if (bubble.classList.contains('agent')) {
    items.push(makeMenuItem('speak', 'Speak aloud', ICON_SPEAK));
    // data-seq is set only on bubbles that are actually forkable — forking is
    // enabled, the bubble came from a reply tool, and it has a server seq.
    if (bubble.dataset.seq) items.push(makeMenuItem('fork', 'Fork from here', ICON_FORK));
  }

  if (bubble.classList.contains('pending-agent')) {
    // Delete is an unsend against the agent's queue. Once handed over the
    // message has already left that queue, so the server would reject it (see
    // the unsendFailed branch) — don't offer an action that cannot work.
    if (!bubble.dataset.handedOver) items.push(makeMenuItem('delete', 'Delete', ICON_TRASH));
    // Interrupting drains the entire queue, so only offer it on the bottom-most
    // pending bubble. It carries no per-message text (file-only messages
    // included), so there's no text-presence guard.
    if (isLastPendingBubble(bubble)) {
      items.push(makeMenuItem('interrupt', 'Send as interrupting', ICON_INTERRUPT));
    }
  }
  return items;
}

function openBubbleMenuFor(btn) {
  var bubble = btn.closest('.bubble');
  if (!bubble) return;

  var menu = document.createElement('div');
  menu.className = 'bubble-menu';
  menu.ownerBtn = btn;

  var items = bubbleMenuItems(bubble);
  for (var i = 0; i < items.length; i++) menu.appendChild(items[i]);

  document.body.appendChild(menu);
  positionMenuBelow(menu, btn);
  openBubbleMenu = menu;
}

// Carry out a chosen row against the bubble its menu belongs to. Everything a
// row needs is read off the bubble, so no state has to be captured per row.
function runBubbleAction(action, bubble) {
  if (action === 'copy') {
    copyTextToClipboard(bubbleMarkdown(bubble), showCopyToast);
  } else if (action === 'speak') {
    // This click is a user gesture — it unlocks iOS TTS.
    ttsUnlocked = true;
    stopListening(); // or the mic hears it
    restartQuiet();
    speakText(bubble.innerText, function() {
      readNextAloud();
      if (voiceMode) setTimeout(startListening, 200);
    });
  } else if (action === 'fork') {
    // New tab keeps the live session alive; any server-side fork error lands in
    // a throwaway tab (see task notes).
    window.open(forkUrl(bubble.dataset.seq), '_blank');
  } else if (action === 'delete') {
    sendUnsend(bubble.dataset.msgId);
  } else if (action === 'interrupt') {
    interruptWithPendingMessage();
  }
}

// Position a floating menu fixed, just below its owner button, clamped to the
// viewport. If it would run off the bottom, flip it above the button instead.
function positionMenuBelow(menu, btn) {
  var r = btn.getBoundingClientRect();
  var mr = menu.getBoundingClientRect();
  var top = r.bottom + 6;
  var left = r.left;
  if (left + mr.width > window.innerWidth - 8) left = window.innerWidth - 8 - mr.width;
  if (left < 8) left = 8;
  if (top + mr.height > window.innerHeight - 8) top = r.top - 6 - mr.height;
  if (top < 8) top = 8;
  menu.style.top = top + 'px';
  menu.style.left = left + 'px';
}

// --- Pending user-bubble "⋯" menu (Delete + Send as interrupting) ---
// Unread user bubbles carry a small "⋯" button. "Unread" is one state, not two:
// a message stays .pending-agent until the agent PROVES it received it
// (userMessagesRead). A hand-over off the queue (userMessagesConsumed) proves
// nothing — a terminal break-out leaves a dead request that drains the queue and
// reads nothing — so it changes only one thing: data-handed-over, which hides
// Delete. Everything else about the bubble (dim, tooltip, "⋯", position below
// the loader) is the unread treatment that already existed.
//
// Delete pulls this one message back out of the queue (unsend), which is
// impossible once it has been handed over — nothing is left in the queue to
// pull. Send as interrupting aborts the agent's current tool and makes it drain
// its whole queue now (see interruptWithPendingMessage); because that is a
// queue-level action it is only offered on the bottom-most pending bubble. It
// stays available after a hand-over precisely because that is the
// terminal-breakout case: the one-click recovery.

// True when `bubble` is the last pending (unread) user bubble in the
// transcript — the anchor for the queue-level "Send as interrupting" row.
function isLastPendingBubble(bubble) {
  var pending = messages.querySelectorAll('.bubble.user.pending-agent');
  return pending.length > 0 && pending[pending.length - 1] === bubble;
}

// The "⋯" overflow button. Markup only — no listener of its own; the
// delegated handler below picks it up by class. Agent bubbles carry
// .bubble-menu-btn in the right-hand gutter; user bubbles carry
// .bubble-pending-menu, mirrored to the left where the old × unsend control
// sat. Every bubble has one, because Copy as markdown is always on offer; what
// the menu contains is decided at open time by bubbleMenuItems.
function makeOverflowButton(className) {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.title = 'More actions';
  btn.setAttribute('aria-haspopup', 'true');
  btn.innerHTML = ICON_DOTS;
  return btn;
}

// Remove a user bubble's "⋯" button, closing its menu first if open.
function removePendingMenuBtn(bubble) {
  var b = bubble.querySelector('.bubble-pending-menu');
  if (!b) return;
  if (openBubbleMenu && openBubbleMenu.ownerBtn === b) closeBubbleMenu();
  b.remove();
}

// Interrupt the agent to make it drain its queue NOW. We abort its current tool
// (Esc) and submit the wake-up line into the host terminal, so the agent
// reads ALL queued messages through the normal agent-chat channel — with full
// redelivery/ordering/file-attachment semantics. We deliberately do NOT unsend
// and do NOT promote any bubble: each pending bubble stays "pending" until the
// server's real userMessagesRead broadcast flips it (markMessagesRead), exactly
// like a message drained without an interrupt. Because check_messages drains
// the whole queue, this is only offered on the bottom-most pending bubble.
//
// Both "Send as interrupting" and Nudge come here, so they share one guard:
// two Esc close together open Claude's "jump to a previous message" picker,
// which swallows the wake-up line.
var NUDGE_GUARD_MS = 10000;
var nudgedUntil = 0;

function interruptWithPendingMessage() {
  if (window.parent === window) {
    addAgentMessage('Cannot interrupt: host terminal not connected.', null, 'warning', Date.now());
    return;
  }
  showToast('Nudged');
  if (Date.now() < nudgedUntil) return;
  nudgedUntil = Date.now() + NUDGE_GUARD_MS;
  renderNudgeButton();
  // report_failure: we understand agent-chat-interrupt-failed. An embedder that
  // does not know the field types the line as it always did.
  window.parent.postMessage({ type: 'agent-chat-interrupt', text: chatNudgeText, report_failure: true }, '*');
}

// The embedder could not type into the terminal: say so, and allow a retry now.
window.addEventListener('message', function (e) {
  if (window.parent === window || e.source !== window.parent || !e.data || e.data.type !== 'agent-chat-interrupt-failed') return;
  try { if (e.origin !== new URL(parentBaseUrl).origin) return; } catch (_) { return; }
  nudgedUntil = 0;
  renderNudgeButton();
  showToast('Not connected, try again', true);
});

// ONE click listener for every bubble menu in the transcript. It handles all
// three cases in priority order: a chosen row, a "⋯" button (toggle), or a
// click anywhere else (dismiss). Nothing here scales with the number of
// bubbles.
document.addEventListener('click', function (e) {
  var t = e.target;
  if (!t || !t.closest) { closeBubbleMenu(); return; }

  var row = t.closest('.bubble-menu button[data-action]');
  if (row) {
    var owner = openBubbleMenu && openBubbleMenu.ownerBtn;
    var bubble = owner && owner.closest('.bubble');
    closeBubbleMenu();
    if (bubble) runBubbleAction(row.dataset.action, bubble);
    return;
  }
  // A click on the menu's own chrome (padding, a gap between rows) should
  // neither act nor dismiss.
  if (t.closest('.bubble-menu')) return;

  var btn = t.closest('.bubble-menu-btn, .bubble-pending-menu');
  if (btn) {
    var wasOpenForThis = openBubbleMenu && openBubbleMenu.ownerBtn === btn;
    closeBubbleMenu();
    if (!wasOpenForThis) openBubbleMenuFor(btn);
    return;
  }

  closeBubbleMenu();
});

document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeBubbleMenu();
});

var lastBubbleTs = 0;

function formatElapsed(ms) {
  if (ms < 1000) return ms + 'ms';
  var secs = ms / 1000;
  if (secs < 60) return secs.toFixed(1) + 's';
  var mins = Math.floor(secs / 60);
  var remSecs = Math.round(secs % 60);
  return mins + 'm ' + remSecs + 's';
}

// Only replies (send_message / send_verbal_reply) are true turn boundaries and
// thus forkable. Progress tools (send_progress / send_verbal_progress) publish
// the same event Type but must NOT be offered as fork anchors — a fork there
// cuts the conversation mid-turn. Whitelist (not blacklist) so anything missing
// an agent_tool_name — e.g. old pre-stamping history — fails closed to
// non-forkable rather than offering a doomed anchor.
function isForkableTool(toolName) {
  return toolName === 'send_message' || toolName === 'send_verbal_reply';
}

function addBubble(text, role, files, extraClass, timestamp, messageId, seq, forkable, filePaths) {
  // Show elapsed time before agent messages (how long the agent took to reply)
  if (role !== 'user' && timestamp && lastBubbleTs) {
    var delta = timestamp - lastBubbleTs;
    if (delta > 0) {
      var elapsed = document.createElement('div');
      elapsed.className = 'elapsed-time';
      elapsed.textContent = formatElapsed(delta);
      appendMessage(elapsed);
    }
  }
  if (timestamp) lastBubbleTs = timestamp;

  // If a loader is on screen (e.g. a progress bubble arrived mid-turn, or the
  // user's just-broadcast message), re-anchor its tick to this new bubble so it
  // counts forward from the latest timestamp rather than double-counting time
  // already shown in the elapsed-time separator above.
  if (timestamp) {
    var activeLoader = document.getElementById('loading-bubble');
    if (activeLoader) {
      activeLoader.dataset.loaderStart = String(timestamp);
      renderLoaderElapsed(activeLoader);
    }
  }

  var div = document.createElement('div');
  div.className = 'bubble ' + role + (extraClass ? ' ' + extraClass : '');
  // Keep the markdown source beside the rendered HTML — "Copy as markdown"
  // hands back what was actually sent, not a reconstruction of the styling.
  if (text) div.dataset.md = text;
  if (text) {
    // A reset command at the front of a user message is shown as a badge, not
    // as prose: it is what happened to the agent, not what was said to it.
    var resetCmd = role === 'user' ? resetCommandOf(text) : '';
    if (resetCmd) {
      var restText = clearInstruction(text);
      div.innerHTML = '<span class="reset-cmd">' + escapeHTML(resetCmd) + '</span>' +
        (restText ? renderMarkdown(restText, filePaths) : '');
    } else {
      div.innerHTML = renderMarkdown(text, filePaths);
    }
  }
  var attachments = renderFileAttachments(files);
  if (attachments) {
    div.appendChild(attachments);
  }
  // Every bubble carries a "⋯" menu, because Copy as markdown is always on
  // offer. Agent bubbles put it on the right (Copy, Speak aloud, and Fork from
  // here when forking is on and the bubble has a forkable server seq); user
  // bubbles put it on the left, where the old × unsend control sat. The
  // standalone play button is gone from the live UI — Speak aloud lives in the
  // menu now — but the HTML export still renders one per agent bubble.
  if (role === 'agent') {
    if (forkSession && forkable && seq) div.dataset.seq = seq;
    div.appendChild(makeOverflowButton('bubble-menu-btn'));
  }
  // User bubbles arriving with a server-assigned ID start "pending" — dimmed
  // and rendered after the loader so they're visually disconnected from the
  // conversation until the agent has actually read them. Cleared by the
  // userMessagesRead event, i.e. only once the agent has PROVEN receipt;
  // userMessagesConsumed (the hand-over) merely drops the Delete action.
  if (role === 'user' && messageId) {
    div.dataset.msgId = messageId;
    div.dataset.sentAt = String(timestamp || Date.now());
    div.classList.add('pending-agent');
    div.title = "Agent hasn't seen this yet";
    div.appendChild(makeOverflowButton('bubble-pending-menu'));
    appendAfterLoader(div);
  } else {
    if (role === 'user') div.appendChild(makeOverflowButton('bubble-pending-menu'));
    appendMessage(div);
  }
  scrollToBottom(false);
  return div;
}

// Tell the server to drop a pending message from the agent's queue.
// Optimistically remove the bubble locally so the click feels responsive;
// the server's userMessageDeleted broadcast will reconcile other tabs.
function sendUnsend(messageId) {
  if (!messageId) return;
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify({ type: 'unsend', id: messageId }));
  }
  var bubble = messages.querySelector('.bubble.user[data-msg-id="' + messageId + '"]');
  if (bubble) bubble.remove();
}

function addAgentMessage(text, files, extraClass, timestamp, seq, forkable, filePaths) {
  if (text || (files && files.length > 0)) {
    addBubble(text, 'agent', files, extraClass, timestamp, undefined, seq, forkable, filePaths);
  }
}

function addUserMessage(text, files, extraClass, timestamp) {
  if (text || (files && files.length > 0)) {
    addBubble(text, 'user', files, extraClass, timestamp);
  }
}

// --- Input enable/disable ---

function setQuickReplies(replies) {
  quickReplies.innerHTML = '';
  if (!replies || replies.length === 0) return;
  for (var i = 0; i < replies.length; i++) {
    var btn = document.createElement('button');
    btn.className = 'chip';
    btn.dataset.message = replies[i];
    btn.textContent = replies[i];
    btn.title = 'Shift-click (or long-press) to add to your message without sending';
    quickReplies.appendChild(btn);
  }
  scrollToBottom(false);
}

// Freeze active quick-reply chips into the message log as inert elements.
// chosenText is excluded (it becomes the user bubble). Idempotent — no-op if
// there are no active chips.
function freezeCurrentReplies(chosenText) {
  var chips = quickReplies.querySelectorAll('.chip');
  if (chips.length === 0) return;

  var remaining = [];
  for (var i = 0; i < chips.length; i++) {
    var text = chips[i].dataset.message || chips[i].textContent;
    if (text !== chosenText) {
      remaining.push(text);
    }
  }
  // Clear active quick replies so they won't be frozen again
  quickReplies.innerHTML = '';

  if (remaining.length === 0) return;
  appendFrozenReplies(remaining);
}

// Render an array of reply texts as inert chip elements in the message flow.
// The frozen chips belong visually to the agent bubble that produced them, so
// they're inserted immediately after the most recent non-loading agent bubble.
// Falls back to generic appendMessage when no agent bubble is present (e.g. on
// a fresh chat). Without this anchoring the chips end up wherever the loader
// happens to be — which under permission flows can park them below an
// unrelated pending user bubble, breaking the
// [agent message → unused chips → chosen reply] cluster.
function appendFrozenReplies(replies) {
  var div = document.createElement('div');
  div.className = 'frozen-replies';
  for (var i = 0; i < replies.length; i++) {
    var span = document.createElement('span');
    span.className = 'chip frozen';
    span.textContent = replies[i];
    div.appendChild(span);
  }
  var agentBubbles = messages.querySelectorAll('.bubble.agent:not(.loading)');
  var lastAgent = agentBubbles[agentBubbles.length - 1];
  if (lastAgent && lastAgent.parentNode === messages) {
    messages.insertBefore(div, lastAgent.nextSibling);
  } else {
    appendMessage(div);
  }
}

// --- File staging ---

function addStagedFiles(fileList) {
  for (var i = 0; i < fileList.length; i++) {
    var file = fileList[i];
    // A 0-byte file is never what was meant: a dropped folder, an iOS
    // share-sheet handoff and Windows Explorer all hand one over. The upload
    // succeeds and the agent receives nothing, so the paste looks like it
    // worked and silently carried no content. Show it as failed instead.
    if (file.size === 0) {
      addFailedPasteChip((file.name || 'clipboard-empty') + ' (empty)');
      continue;
    }
    var maxBytes = typeof UPLOAD_MAX_BYTES === 'number' ? UPLOAD_MAX_BYTES : 0;
    if (maxBytes > 0 && file.size > maxBytes) {
      // Refuse before sending a byte (AGENT_CHAT_UPLOAD_MAX_MB).
      stagedFiles.push({
        file: file, name: file.name, previewUrl: null, ref: null,
        uploading: false, uploadFailed: true, cannotRetry: true, abortController: null,
        failReason: 'too large (' + formatUploadSize(file.size) + '); limit is ' + formatUploadSize(maxBytes)
      });
      continue;
    }
    var isImage = file.type && file.type.indexOf('image/') === 0;
    var isVideo = !isImage && isVideoFile(file.type, file.name);
    var entry = {
      file: file,
      name: file.name,
      previewUrl: isImage || isVideo ? URL.createObjectURL(file) : null,
      previewVideo: isVideo,
      ref: null,
      uploading: true,
      uploadFailed: false,
      abortController: null
    };
    stagedFiles.push(entry);
    startUpload(entry);
  }
  renderStaging();
  updateSendButton();
}

// Stage a chip that is born failed: the paste carried nothing we could read
// (iOS "Share > Copy" of a PDF hands the page a reference it cannot open), so
// there is no File to upload. Shown in the failed style so a silent paste has a
// visible outcome. It never blocks Send and is dropped when the message goes.
function addFailedPasteChip(name) {
  stagedFiles.push({
    file: null,
    name: name,
    previewUrl: null,
    ref: null,
    uploading: false,
    uploadFailed: false,
    pasteFailed: true,
    abortController: null
  });
  renderStaging();
  updateSendButton();
}

// Best-effort filename for a paste that arrived empty. The clipboard usually
// still advertises what it *meant* to carry: a file URL (real filename) or a
// bare MIME type (kind only). Falls back to a name with no extension.
function pasteFailureName(cd) {
  var types = cd.types ? Array.prototype.slice.call(cd.types) : [];
  var urlish = ['text/uri-list', 'text/x-moz-url', 'URL', 'public.file-url'];
  for (var i = 0; i < urlish.length; i++) {
    var raw = '';
    try { raw = cd.getData(urlish[i]) || ''; } catch (e) { raw = ''; }
    var first = raw.split('\n')[0].trim();
    if (!first) continue;
    var base = decodeURIComponent(first.split('?')[0].split('#')[0]).split('/').pop();
    if (base && base.indexOf('.') > 0) return base;
  }
  for (var j = 0; j < types.length; j++) {
    var slash = types[j].indexOf('/');
    if (slash < 0 || types[j].indexOf('text/') === 0) continue;
    var ext = types[j].slice(slash + 1).replace(/^x-/, '').split('+')[0];
    if (ext && ext.length <= 4) return 'clipboard-empty.' + ext;
  }
  return 'clipboard-empty';
}

// Matches the server's formatUploadSize so both refusals read the same.
function formatUploadSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

// --- SHA-256, built up piece by piece ---
// The upload's fingerprint. Written here rather than using crypto.subtle: that
// only exists on https:// and localhost pages, and cannot take a file in
// pieces, so it would mean holding the whole file in memory.
var SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function Sha256() {
  this.h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  this.w = new Int32Array(64);
  this.buf = new Uint8Array(64);
  this.bufLen = 0;
  this.bytes = 0;
}

Sha256.prototype.block = function(d, p) {
  var w = this.w, h = this.h, K = SHA256_K, i;
  for (i = 0; i < 16; i++, p += 4) w[i] = (d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3];
  for (i = 16; i < 64; i++) {
    var x = w[i - 15], y = w[i - 2];
    var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }
  var a = h[0], b = h[1], c = h[2], e = h[4], f = h[5], g = h[6], dd = h[3], hh = h[7];
  for (i = 0; i < 64; i++) {
    var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    var t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
    var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    var t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    hh = g; g = f; f = e; e = (dd + t1) | 0; dd = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  h[0] += a; h[1] += b; h[2] += c; h[3] += dd; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
};

Sha256.prototype.update = function(data) {
  var p = 0, n = data.length;
  this.bytes += n;
  if (this.bufLen) {
    var take = Math.min(64 - this.bufLen, n);
    this.buf.set(data.subarray(0, take), this.bufLen);
    this.bufLen += take;
    p = take;
    if (this.bufLen < 64) return;
    this.block(this.buf, 0);
    this.bufLen = 0;
  }
  for (; p + 64 <= n; p += 64) this.block(data, p);
  if (p < n) { this.buf.set(data.subarray(p), 0); this.bufLen = n - p; }
};

// The fingerprint as hex. Works on a copy, so more can still be added after.
Sha256.prototype.hex = function() {
  var saved = { h: new Int32Array(this.h), buf: new Uint8Array(this.buf), bufLen: this.bufLen, bytes: this.bytes };
  var tail = new Uint8Array(this.bufLen < 56 ? 64 : 128);
  tail.set(this.buf.subarray(0, this.bufLen));
  tail[this.bufLen] = 0x80;
  var hi = Math.floor(this.bytes / 0x20000000), lo = (this.bytes % 0x20000000) * 8;
  var L = tail.length;
  tail[L - 8] = hi >>> 24; tail[L - 7] = hi >>> 16; tail[L - 6] = hi >>> 8; tail[L - 5] = hi;
  tail[L - 4] = lo >>> 24; tail[L - 3] = lo >>> 16; tail[L - 2] = lo >>> 8; tail[L - 1] = lo;
  for (var p = 0; p < L; p += 64) this.block(tail, p);
  var out = '';
  for (var i = 0; i < 8; i++) out += ('0000000' + (this.h[i] >>> 0).toString(16)).slice(-8);
  this.h = saved.h; this.buf = saved.buf; this.bufLen = saved.bufLen; this.bytes = saved.bytes;
  return out;
};

// --- Uploads, in pieces ---
// A file goes up as a series of pieces of UPLOAD_PIECE_BYTES (see
// chunkupload.go). A failed piece is sent again on its own, with longer waits
// between tries, so a dropped connection or a tunnel that cuts long requests
// off costs one piece, not the upload. As the pieces go, the page builds the
// file's SHA-256; the server checks it against what it saved before the file
// becomes visible. Retry on a failed chip carries on from the last piece the
// server confirmed.

var UPLOAD_PIECE_BYTES = 5 * 1024 * 1024;
var UPLOAD_PIECE_TRIES = 8;
var UPLOAD_RETRY_WAITS_MS = [1000, 2000, 4000, 8000, 16000, 30000, 30000];

function uploadFailure(text, final) {
  var err = new Error(text);
  err.final = !!final;
  return err;
}

function abortError() {
  var err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

// The reason a response gives, kept short: a proxy's HTML error page (the
// swe-swe tunnel sends one) becomes "server returned 502".
function responseReason(resp) {
  return resp.text().then(function(text) {
    text = (text || '').trim();
    if (!text || text.charAt(0) === '<' || text.length > 200) return 'server returned ' + resp.status;
    return text;
  }, function() { return 'server returned ' + resp.status; });
}

function readBlob(blob) {
  if (blob.arrayBuffer) return blob.arrayBuffer();
  return new Promise(function(resolve, reject) {
    var reader = new FileReader();
    reader.onload = function() { resolve(reader.result); };
    reader.onerror = function() { reject(reader.error); };
    reader.readAsArrayBuffer(blob);
  });
}

function waitFor(ms, signal) {
  return new Promise(function(resolve, reject) {
    if (signal && signal.aborted) { reject(abortError()); return; }
    var timer = setTimeout(function() {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() { clearTimeout(timer); reject(abortError()); }
    if (signal) signal.addEventListener('abort', onAbort);
  });
}

// A request is stuck when nothing has moved for UPLOAD_STALL_MS: no bytes
// leaving and no answer coming back. A browser cannot tell a slow connection
// from a dead one; what it can see is whether bytes are still going, so that
// is the rule. It also covers a phone that paused the page while another app
// was open: the request it was in the middle of usually hangs, and the check
// compares clock times, so it notices within a second of the page coming back.
var UPLOAD_STALL_MS = 15000;

// One request, sent with XMLHttpRequest because it reports bytes as they
// leave (fetch does not). onProgress(bytesSent) is called as the body goes.
// Resolves to a small stand-in for a fetch Response: ok, status, json(), text().
function fetchOnce(url, opts, signal, onProgress) {
  return new Promise(function(resolve, reject) {
    if (signal && signal.aborted) { reject(abortError()); return; }
    var xhr = new XMLHttpRequest();
    var lastMove = Date.now();
    var stalled = false;
    var check = setInterval(function() {
      if (Date.now() - lastMove >= UPLOAD_STALL_MS) { stalled = true; xhr.abort(); }
    }, 1000);
    function moved() { lastMove = Date.now(); }
    function onAbort() { xhr.abort(); }
    function done() {
      clearInterval(check);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    xhr.open(opts.method || 'GET', url);
    var headers = opts.headers || {};
    for (var k in headers) xhr.setRequestHeader(k, headers[k]);
    xhr.upload.onprogress = function(e) {
      moved();
      if (onProgress) onProgress(e.loaded);
    };
    xhr.onprogress = moved;
    xhr.onload = function() {
      done();
      var body = xhr.responseText;
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        text: function() { return Promise.resolve(body); },
        json: function() { return Promise.resolve().then(function() { return JSON.parse(body); }); }
      });
    };
    xhr.onerror = function() { done(); reject(new Error('connection lost')); };
    xhr.onabort = function() {
      done();
      reject(stalled ? new Error('no answer from the server') : abortError());
    };
    if (signal) signal.addEventListener('abort', onAbort);
    xhr.send(opts.body == null ? null : opts.body);
  });
}

// Send a request until it gets an answer worth acting on. 2xx, 404 and 409 go
// back to the caller; 400, 413 and 422 are final (sending again cannot help);
// anything else (a dropped connection, a 502 from the tunnel) is retried.
// `beforeWait` runs once per send, after the request is on its way.
async function sendWithRetries(entry, signal, makeRequest, beforeWait) {
  var reason = '';
  for (var attempt = 1; attempt <= UPLOAD_PIECE_TRIES; attempt++) {
    if (attempt > 1) {
      setUploadStuck(entry, attempt, reason);
      await waitFor(UPLOAD_RETRY_WAITS_MS[attempt - 2], signal);
    }
    var resp;
    try {
      var sending = makeRequest();
      if (beforeWait) beforeWait();
      resp = await sending;
    } catch (err) {
      if (err.name === 'AbortError' && signal && signal.aborted) throw err;
      reason = err.message || 'connection lost';
      continue;
    }
    if (resp.ok || resp.status === 404 || resp.status === 409) return resp;
    reason = await responseReason(resp);
    if (resp.status === 400 || resp.status === 413 || resp.status === 422) {
      throw uploadFailure(reason, true);
    }
  }
  throw uploadFailure(reason || 'upload failed');
}

// How far along a file is and whether it is stuck, written straight into its
// chip, not through renderStaging: that would close an open chip menu several
// times a second. The chip's look for each state is in style.css
// (.file-chip.uploading / .stuck / .just-done / .upload-failed).
function setUploadFill(entry, sentBytes) {
  var size = entry.file.size;
  entry.uploadFill = size > 0 ? Math.min(1, sentBytes / size) : 1;
  paintChip(entry);
}

// Bytes are moving again: not stuck any more.
function setUploadMoving(entry, sentBytes) {
  entry.retryTry = 0;
  entry.lastError = '';
  setUploadFill(entry, sentBytes);
}

function setUploadStuck(entry, attempt, reason) {
  entry.retryTry = attempt;
  entry.lastError = reason;
  paintChip(entry);
}

// The right-hand end of a chip: how far along, which retry, a tick once
// done, a cross once failed. Never cut off, unlike the name.
function chipEndText(entry) {
  if (entry.uploading) {
    if (entry.retryTry) return 'retry ' + entry.retryTry + '/' + UPLOAD_PIECE_TRIES;
    return Math.floor(100 * (entry.uploadFill || 0)) + '%';
  }
  if (entry.uploadFailed || entry.pasteFailed) return '✗ ▾';
  if (entry.justDone) return '✓';
  return '▾';
}

function paintChip(entry) {
  var chip = entry.chip;
  if (!chip) return;
  chip.classList.toggle('stuck', !!(entry.uploading && entry.retryTry));
  chip.classList.toggle('just-done', !!entry.justDone);
  chip.style.setProperty('--upload-fill', entry.uploading
    ? (100 * (entry.uploadFill || 0)).toFixed(1) + '%' : '0%');
  var end = chip.querySelector('.file-end');
  if (end) end.textContent = chipEndText(entry);
}

// Why a chip is stuck or failed, in full: the first line of its menu.
function chipWhy(entry) {
  if (entry.pasteFailed) return 'Nothing came through on paste. Use the paperclip button to attach the file.';
  if (entry.uploadFailed) return entry.failReason || 'upload failed';
  if (entry.uploading && entry.retryTry) {
    return (entry.lastError || 'no answer') + ', try ' + entry.retryTry + ' of ' + UPLOAD_PIECE_TRIES;
  }
  return '';
}

async function runChunkedUpload(entry, signal) {
  var file = entry.file;
  var restarts = 0;
  for (;;) {
    var up = entry.pieces;
    if (!up) {
      var resp = await sendWithRetries(entry, signal, function() {
        return fetchOnce('upload/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: entry.name, size: file.size, type: file.type || '' })
        }, signal);
      });
      if (!resp.ok) throw uploadFailure(await responseReason(resp));
      var started = await resp.json();
      up = entry.pieces = { id: started.id, offset: 0, hashedTo: 0, hash: new Sha256() };
    }
    setUploadFill(entry, up.offset);

    var lost = false;
    while (up.offset < file.size) {
      var start = up.offset;
      var end = Math.min(start + UPLOAD_PIECE_BYTES, file.size);
      var bytes = new Uint8Array(await readBlob(file.slice(start, end)));
      if (bytes.length !== end - start) throw uploadFailure('could not read the file', true);
      var pieceResp = await sendWithRetries(entry, signal, function() {
        return fetchOnce('upload/chunk?id=' + encodeURIComponent(up.id) + '&offset=' + start, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: bytes
        }, signal, function(sent) { setUploadMoving(entry, start + Math.min(sent, end - start)); });
      }, function() {
        // Fingerprint the piece while it uploads; a resend of the same
        // piece is not added twice.
        if (up.hashedTo === start) { up.hash.update(bytes); up.hashedTo = end; }
      });
      if (pieceResp.status === 404) { lost = true; break; } // the server forgot it (restarted)
      var at = (await pieceResp.json()).offset;
      // 409 with offset === end: this piece had arrived, its answer was lost.
      if (at !== end) {
        entry.pieces = null;
        throw uploadFailure('upload went out of step, try again');
      }
      up.offset = end;
      setUploadMoving(entry, end);
    }

    if (!lost) {
      var finishResp = await sendWithRetries(entry, signal, function() {
        return fetchOnce('upload/finish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: up.id, sha256: up.hash.hex() })
        }, signal);
      });
      if (finishResp.ok) {
        entry.pieces = null;
        return await finishResp.json();
      }
      if (finishResp.status !== 404) {
        entry.pieces = null;
        throw uploadFailure(await responseReason(finishResp));
      }
    }
    // The server no longer knows this upload: start it again, at most twice.
    entry.pieces = null;
    if (++restarts > 2) throw uploadFailure('the server kept losing the upload');
  }
}

// How long a finished chip shows its tick before going back to the menu mark.
var UPLOAD_DONE_TICK_MS = 2000;

function startUpload(entry) {
  var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  entry.abortController = controller;
  entry.uploading = true;
  entry.uploadFailed = false;
  entry.failReason = '';
  entry.uploadFill = 0;
  entry.retryTry = 0;
  entry.lastError = '';
  renderStaging();
  updateSendButton();

  runChunkedUpload(entry, controller ? controller.signal : null)
    .then(function(ref) {
      entry.ref = ref;
      entry.uploading = false;
      entry.abortController = null;
      entry.justDone = true;
      renderStaging();
      updateSendButton();
      setTimeout(function() { entry.justDone = false; paintChip(entry); }, UPLOAD_DONE_TICK_MS);
    })
    .catch(function(err) {
      entry.abortController = null;
      if (err.name === 'AbortError') return; // user removed chip
      entry.uploading = false;
      entry.uploadFailed = true;
      entry.retryTry = 0;
      entry.failReason = err.message || 'upload failed';
      // A refusal (too large, damaged) starts over if retried.
      if (err.final) { entry.pieces = null; entry.cannotRetry = /too large/.test(entry.failReason); }
      console.error('Upload failed:', err);
      renderStaging();
      updateSendButton();
    });
}

function hasUploadsPending() {
  for (var i = 0; i < stagedFiles.length; i++) {
    if (stagedFiles[i].uploading || stagedFiles[i].uploadFailed || stagedFiles[i].renaming) return true;
  }
  return false;
}

function updateSendButton() {
  // Only act within the "enabled" branch — don't override existing disable reasons.
  // If input is in sending state (waiting for server), leave button as-is.
  if (chatInput.readOnly && chatInput.classList.contains('sending')) return;
  if (hasUploadsPending()) {
    sendBtn.disabled = true;
    if (stagedFiles.some(function(sf) { return sf.uploading || sf.renaming; })) {
      sendBtn.classList.add('loading');
    } else {
      sendBtn.classList.remove('loading');
    }
  } else {
    sendBtn.disabled = false;
    sendBtn.classList.remove('loading');
  }
}

function renderStaging() {
  closeChipMenu();
  fileStaging.innerHTML = '';
  var pending = pastePillPending();
  var pill = pending && pastePill.attach ? makePastePill() : null;
  var quote = pending && pastePill.unquote != null ? makeUnquotePill()
    : pending && pastePill.quote ? makeQuotePill() : null;
  if (stagedFiles.length === 0 && !pill && !quote) {
    fileStaging.classList.remove('visible');
    return;
  }
  fileStaging.classList.add('visible');
  if (pill) fileStaging.appendChild(pill);
  if (quote) fileStaging.appendChild(quote);
  for (var i = 0; i < stagedFiles.length; i++) {
    var sf = stagedFiles[i];
    var chip = document.createElement('div');
    chip.className = 'file-chip';
    if (sf.uploading) chip.classList.add('uploading');
    if (sf.renaming) chip.classList.add('renaming');
    if (sf.uploadFailed || sf.pasteFailed) chip.classList.add('upload-failed');
    if (sf.pasteFailed) chip.classList.add('paste-failed');

    if (sf.previewUrl && sf.previewVideo) {
      chip.appendChild(makeVideoThumb(sf.previewUrl, sf.name, 'chip-video'));
    } else if (sf.previewUrl) {
      var img = document.createElement('img');
      img.src = sf.previewUrl;
      img.alt = sf.name;
      chip.appendChild(img);
    } else {
      var icon = document.createElement('div');
      icon.className = 'file-icon';
      var ext = sf.name.split('.').pop().toUpperCase();
      icon.textContent = ext.length <= 4 ? ext : 'FILE';
      chip.appendChild(icon);
    }

    var nameSpan = document.createElement('span');
    nameSpan.className = 'file-name';
    nameSpan.textContent = sf.name;
    nameSpan.title = chipWhy(sf) || sf.name;
    chip.appendChild(nameSpan);

    // The whole chip is the control: tapping it opens [Move into chat | View |
    // Rename | Delete]. There is no separate x — next to a tappable chip it hid that
    // the chip did anything, and a slip onto it deleted the file outright.
    var end = document.createElement('span');
    end.className = 'file-end';
    end.setAttribute('aria-hidden', 'true');
    chip.appendChild(end);
    chip.setAttribute('role', 'button');
    chip.setAttribute('tabindex', '0');
    chip.setAttribute('aria-haspopup', 'menu');
    chip.setAttribute('aria-label', sf.name + ' \u2014 options');
    chip.addEventListener('click', (function(entry) {
      return function(e) { toggleChipMenu(e.currentTarget, entry); };
    })(sf));
    chip.addEventListener('keydown', (function(entry) {
      return function(e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        toggleChipMenu(e.currentTarget, entry, true);
      };
    })(sf));

    fileStaging.appendChild(chip);
    sf.chip = chip;
    paintChip(sf);
  }
  placeRenameDialog();
}

// --- Chip menu ---
// One menu open at a time, positioned above the chip it belongs to (the
// composer sits at the bottom of the screen, so below would be off it).

var chipMenu = null;      // the open menu element, or null
var chipMenuEntry = null; // the stagedFiles entry it acts on
var chipMenuChip = null;  // the chip it is placed above

// Text files can go back into the message box; anything bigger than this is
// not offered at all (a megabyte of text in a textarea locks the page up).
var MOVE_INTO_CHAT_MAX_BYTES = 1024 * 1024;
var TEXT_FILE_EXTENSIONS = ['txt', 'md', 'markdown', 'log', 'json', 'jsonl', 'csv', 'tsv',
  'yaml', 'yml', 'toml', 'ini', 'env', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs',
  'ts', 'tsx', 'jsx', 'go', 'py', 'rb', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cc',
  'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'sql', 'diff', 'patch', 'elm', 'svg'];

function isTextEntry(entry) {
  if (!entry || !entry.file) return false;
  var type = entry.file.type || '';
  if (type.indexOf('text/') === 0) return true;
  if (/^application\/(json|xml|javascript|x-sh|x-yaml|yaml|toml|sql)\b/.test(type)) return true;
  var dot = entry.name.lastIndexOf('.');
  if (dot < 0) return false;
  return TEXT_FILE_EXTENSIONS.indexOf(entry.name.slice(dot + 1).toLowerCase()) >= 0;
}

function closeChipMenu() {
  if (!chipMenu) return;
  if (chipMenu.parentNode) chipMenu.parentNode.removeChild(chipMenu);
  chipMenu = null;
  chipMenuEntry = null;
  chipMenuChip = null;
}

function placeChipMenu() {
  if (!chipMenu || !chipMenuChip) return;
  var r = chipMenuChip.getBoundingClientRect();
  var left = Math.max(4, Math.min(r.left, window.innerWidth - chipMenu.offsetWidth - 4));
  chipMenu.style.left = left + 'px';
  chipMenu.style.bottom = (window.innerHeight - r.top + 4) + 'px';
}

function toggleChipMenu(chip, entry, byKeyboard) {
  if (chipMenu && chipMenuEntry === entry) { closeChipMenu(); return; }
  closeChipMenu();
  var items = [];
  if (entry.uploadFailed && entry.file && !entry.cannotRetry) items.push(['retry', 'Retry']);
  if (isTextEntry(entry) && entry.file.size <= MOVE_INTO_CHAT_MAX_BYTES) {
    items.push(['move', 'Move into chat']);
  }
  if (entry.file) items.push(['view', 'View']);
  // Only once it is saved: until then there is nothing on the server to rename.
  if (entry.ref && !entry.renaming) items.push(['rename', 'Rename']);
  items.push(['delete', 'Delete']);

  var menu = document.createElement('div');
  menu.id = 'chip-menu';
  menu.setAttribute('role', 'menu');
  // Why it is stuck or failed, in full, above the actions: the name is too
  // narrow to hold it, and a phone cannot hover for a tooltip.
  var why = chipWhy(entry);
  if (why) {
    var whyLine = document.createElement('div');
    whyLine.className = 'chip-menu-why';
    whyLine.setAttribute('role', 'presentation');
    whyLine.textContent = why;
    menu.appendChild(whyLine);
  }
  for (var i = 0; i < items.length; i++) {
    if (items[i][0] === 'delete' && i > 0) {
      var sep = document.createElement('div');
      sep.className = 'chip-menu-separator';
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.className = 'chip-menu-item chip-menu-' + items[i][0];
    btn.dataset.action = items[i][0];
    btn.textContent = items[i][1];
    // Keep the composer's caret where it was: Move into chat inserts there.
    btn.addEventListener('mousedown', function(e) { e.preventDefault(); });
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      var action = e.currentTarget.dataset.action;
      var target = chipMenuEntry;
      // A big file asks once, in the menu itself: the first tap turns the
      // item into the question, the second does it. (A native confirm() is
      // unreliable inside a cross-origin iframe, which is where this runs.)
      if (action === 'move' && target.file.size >= PASTE_AS_FILE_MIN_CHARS &&
          !e.currentTarget.classList.contains('armed')) {
        e.currentTarget.classList.add('armed');
        e.currentTarget.textContent = 'Tap again: all ' +
          formatUploadSize(target.file.size) + ' into the message box';
        return;
      }
      // Delete always asks: it is the item nearest the finger, with no undo.
      // A double-tap lands twice in one spot, so its second half (detail > 1)
      // does not count as the answer.
      if (action === 'delete') {
        if (!e.currentTarget.classList.contains('armed')) {
          e.currentTarget.classList.add('armed');
          e.currentTarget.textContent = 'Tap again to delete';
          placeChipMenu();
          return;
        }
        if (e.detail > 1) return;
      }
      closeChipMenu();
      runChipAction(action, target);
    });
    menu.appendChild(btn);
  }
  document.body.appendChild(menu);
  chipMenu = menu;
  chipMenuEntry = entry;
  chipMenuChip = chip;
  placeChipMenu();
  if (byKeyboard) menu.querySelector('.chip-menu-item').focus();
}

document.addEventListener('mousedown', function(e) {
  if (!chipMenu) return;
  if (chipMenu.contains(e.target)) return;
  if (e.target.closest && e.target.closest('.file-chip')) return; // the chip toggles itself
  closeChipMenu();
}, true);
document.addEventListener('keydown', function(e) {
  if (chipMenu && e.key === 'Escape') { closeChipMenu(); chatInput.focus(); }
});
window.addEventListener('resize', closeChipMenu);

// --- Rename ---
// A native modal <dialog>: the page behind it is inert, so nothing there (Send,
// the chip, Tab) can be reached by accident. Escape, Cancel and a tap outside
// discard. The server moves the saved file, because its path is what the agent
// gets to see.

var RENAME_MAX_CHARS = 100; // same as the server's renameMaxChars
var RENAME_TIMEOUT_MS = 10000;
var RENAME_RECHECK_MS = 2000;
var renameDialog = null; // the open dialog, or null
var renameEntry = null;  // the stagedFiles entry it acts on

// What is wrong with the name, or ''. The server has the final say.
function renameProblem(name) {
  if (!name || name === '.' || name === '..') return 'Enter a name';
  if (/[\/\\]/.test(name)) return 'A name cannot contain / or \\';
  if (Array.from(name).length > RENAME_MAX_CHARS) return 'That name is too long';
  return '';
}

// Above its chip, and above the on-screen keyboard, which on iOS covers the
// page without resizing it.
function placeRenameDialog() {
  if (!renameDialog || !renameEntry.chip) return;
  var r = renameEntry.chip.getBoundingClientRect();
  var vv = window.visualViewport;
  var seen = vv ? vv.offsetTop + vv.height : window.innerHeight;
  var h = renameDialog.offsetHeight;
  var left = Math.max(4, Math.min(r.left, window.innerWidth - renameDialog.offsetWidth - 4));
  renameDialog.style.left = left + 'px';
  renameDialog.style.top = Math.max(4, Math.min(r.top - h - 4, seen - h - 4)) + 'px';
}
window.addEventListener('resize', placeRenameDialog);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', placeRenameDialog);
  window.visualViewport.addEventListener('scroll', placeRenameDialog);
}

// POST with a time limit that also covers reading the answer. A 4xx rejects
// with .refused: the server decided, and nothing was renamed. Any other
// rejection means the outcome is unknown.
function postRename(body) {
  var controller = new AbortController();
  var timer = setTimeout(function() { controller.abort(); }, RENAME_TIMEOUT_MS);
  return fetch('api/upload-rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal
  }).then(function(resp) {
    if (resp.ok) return resp.json();
    return resp.text().then(function(text) {
      var err = new Error(text.trim() || 'Could not rename the file');
      err.refused = resp.status >= 400 && resp.status < 500;
      throw err;
    });
  }).then(function(got) { clearTimeout(timer); return got; },
          function(err) { clearTimeout(timer); throw err; });
}

// Rename the saved file. onEnd('') on success, onEnd(reason) on failure. When
// the answer is lost, the server is asked which name the file has — and told
// to ignore the rename should it still arrive — until it says; onUnsure is
// called when that takes more than one try. Send waits for all of it
// (entry.renaming): a message must not carry a path that is gone.
function renameStagedEntry(entry, name, onEnd, onUnsure) {
  var op = Date.now().toString(36) + Math.random().toString(36).slice(2);
  var body = { op: op, path: entry.ref.path, name: name };
  function settle(got, reason) {
    entry.renaming = false;
    if (got) {
      entry.name = got.name;
      entry.ref = Object.assign({}, entry.ref, { name: got.name, path: got.path, url: got.url });
    }
    renderStaging();
    updateSendButton();
    onEnd(reason);
  }
  function check() {
    if (stagedFiles.indexOf(entry) < 0) return; // deleted meanwhile
    postRename(Object.assign({ check: true }, body)).then(function(got) {
      if (got.renamed) settle(got, '');
      else settle(null, 'Could not rename the file. Try again');
    }, function(err) {
      if (err.refused) { settle(null, err.message); return; }
      onUnsure();
      setTimeout(check, RENAME_RECHECK_MS);
    });
  }
  entry.renaming = true;
  renderStaging();
  updateSendButton();
  postRename(body).then(function(got) { settle(got, ''); }, function(err) {
    if (err.refused) settle(null, err.message);
    else check();
  });
}

function showRenameDialog(entry) {
  var dialog = document.createElement('dialog');
  dialog.id = 'rename-dialog';
  dialog.setAttribute('aria-label', 'Rename file');
  dialog.innerHTML = '<div class="rename-body">' +
    '<input type="text" class="rename-input" aria-label="New file name" autocomplete="off" autocapitalize="off" spellcheck="false">' +
    '<div class="rename-error" role="alert"></div>' +
    '<div class="rename-buttons">' +
    '<button type="button" class="rename-cancel">Cancel</button>' +
    '<button type="button" class="rename-submit">Rename</button>' +
    '</div></div>';
  var input = dialog.querySelector('.rename-input');
  var problem = dialog.querySelector('.rename-error');
  var cancel = dialog.querySelector('.rename-cancel');
  var submitBtn = dialog.querySelector('.rename-submit');
  var busy = false;
  var unsure = false;
  input.value = entry.name;

  function show(text) { problem.textContent = text; placeRenameDialog(); }
  function setBusy(on) {
    busy = on;
    input.readOnly = on;
    cancel.disabled = on;
    submitBtn.disabled = on;
    submitBtn.textContent = on ? 'Renaming…' : 'Rename';
  }
  function discard() { if (!busy) dialog.close(); }
  function submit() {
    if (busy || unsure) return;
    var name = input.value.trim();
    if (name === entry.name) { dialog.close(); return; }
    show(renameProblem(name));
    if (problem.textContent) { input.focus(); return; }
    setBusy(true);
    renameStagedEntry(entry, name, function(reason) {
      unsure = false;
      setBusy(false);
      if (!reason) { dialog.close(); return; }
      show(reason);
      if (dialog.open) input.focus();
    }, function() {
      // No answer yet: let the person leave. Send stays locked until it is known.
      unsure = true;
      setBusy(false);
      submitBtn.disabled = true;
      show('No answer from the server. Still checking…');
    });
  }

  cancel.addEventListener('click', discard);
  submitBtn.addEventListener('click', submit);
  input.addEventListener('input', function() { if (!unsure) show(''); });
  dialog.addEventListener('keydown', function(e) {
    // keyCode 229: Safari ends a composition before its keydown.
    var composing = e.isComposing || e.keyCode === 229;
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (busy || composing) e.preventDefault();
    } else if (e.key === 'Enter' && e.target === input && !composing) {
      e.preventDefault();
      submit();
    }
  });
  dialog.addEventListener('cancel', function(e) { if (busy) e.preventDefault(); });
  // The backdrop's events arrive with the dialog itself as target. The press
  // must start there too: dragging a selection out of the box is not a tap. It
  // closes on click, not on press, so no second half is left to land on the
  // page behind. A listener on the element itself is what makes iOS send it.
  var pressedOutside = false;
  dialog.addEventListener('pointerdown', function(e) { pressedOutside = e.target === dialog; });
  dialog.addEventListener('click', function(e) {
    if (e.target === dialog && pressedOutside) discard();
    pressedOutside = false;
  });
  dialog.addEventListener('close', function() {
    dialog.remove();
    if (renameDialog === dialog) { renameDialog = null; renameEntry = null; }
    chatInput.focus();
  });

  document.body.appendChild(dialog);
  renameDialog = dialog;
  renameEntry = entry;
  dialog.showModal();
  placeRenameDialog();
  input.focus();
  // Everything before the ending, so typing replaces the name and keeps ".png".
  var dot = entry.name.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
}

function removeStagedEntry(entry) {
  var idx = stagedFiles.indexOf(entry);
  if (idx < 0) return;
  if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
  if (entry.abortController) entry.abortController.abort();
  // A half-sent file: ask the server to delete what it has now rather than
  // leave it for the day-old sweep. Also for a failed one kept for Retry.
  // Nothing waits on the answer; the sweep is still there if this is lost.
  if (entry.pieces && entry.pieces.id) {
    fetch('upload/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: entry.pieces.id })
    }).catch(function() {});
    entry.pieces = null;
  }
  stagedFiles.splice(idx, 1);
  renderStaging();
  updateSendButton();
}

function runChipAction(action, entry) {
  if (!entry || stagedFiles.indexOf(entry) < 0) return;
  if (action === 'delete') { removeStagedEntry(entry); return; }
  if (action === 'retry') { startUpload(entry); return; }
  if (action === 'view') { viewStagedEntry(entry); return; }
  if (action === 'rename') { showRenameDialog(entry); return; }
  if (action === 'move') moveEntryIntoChat(entry);
}

// Open the local copy in a new tab. Text goes as text/plain so a .md or .json
// shows in the tab instead of downloading.
function viewStagedEntry(entry) {
  var blob = isTextEntry(entry)
    ? new Blob([entry.file], { type: 'text/plain;charset=utf-8' })
    : entry.file;
  var url = URL.createObjectURL(blob);
  window.open(url, '_blank');
  setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
}

function moveEntryIntoChat(entry) {
  entry.file.text().then(function(text) {
    if (stagedFiles.indexOf(entry) < 0) return; // deleted meanwhile
    text = normalizeNewlines(text).replace(/\n+$/, '');
    removeStagedEntry(entry);
    insertBlockAtCursor(text, entry.name);
  });
}

// Insert a block of text at the composer's caret on lines of its own, then
// offer to turn it back into a file (the pill) in case that was a slip.
function insertBlockAtCursor(text, name) {
  if (chatInput.disabled || chatInput.readOnly) return;
  chatInput.focus();
  var v = chatInput.value;
  var start = chatInput.selectionStart;
  var end = chatInput.selectionEnd;
  var lead = start > 0 && v.charAt(start - 1) !== '\n' ? '\n' : '';
  var trail = end < v.length && v.charAt(end) !== '\n' ? '\n' : '';
  insertAtCursor(lead + text + trail);
  pastePill = { text: text, start: start + lead.length, name: name, attach: true, quote: true };
  renderStaging();
}

// --- "Paste as attachment instead" / "Quote it" pills ---
// Offers for text that stayed inline. "Paste as attachment instead" is the way
// out of chat for a multi-line paste under the attachment threshold, or a file
// just moved into chat. "Quote it" is offered for any paste that starts on a
// line of its own (not one that carries on a line already typed). Shown until
// the next keystroke: typing anything, Esc, sending, or the next paste retires
// them.

var PASTE_PILL_MIN_LINES = 5;
// unquote: set once "Quote it" was tapped -- the text as pasted, so
// "Unquote" can put it back and the attachment gets the plain text.
var pastePill = null; // { text, start, name|undefined, attach, quote, unquote|undefined }

// Where the pill's text sits in the composer now, or -1.
function pastePillIndex() {
  if (!pastePill) return -1;
  var v = chatInput.value;
  if (v.substr(pastePill.start, pastePill.text.length) === pastePill.text) return pastePill.start;
  return v.indexOf(pastePill.text);
}

function pastePillPending() {
  if (pastePill && pastePillIndex() < 0) pastePill = null;
  return !!pastePill;
}

function makePastePill() {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'paste-pill';
  btn.className = 'paste-offer';
  btn.title = 'Take this text out of the message box and attach it as a file instead';
  btn.textContent = '📎 Paste as attachment instead (' + countLines(pastePill.text) + ' lines)';
  btn.addEventListener('mousedown', function(e) { e.preventDefault(); });
  btn.addEventListener('click', pastePillToFile);
  return btn;
}

function pastePillToFile() {
  var at = pastePillIndex();
  var pill = pastePill;
  pastePill = null;
  if (at < 0 || chatInput.disabled || chatInput.readOnly) { renderStaging(); return; }
  var v = chatInput.value;
  var end = at + pill.text.length;
  // Take one line break with it, so no blank line is left where it was.
  if (v.charAt(end) === '\n') end++;
  else if (at > 0 && v.charAt(at - 1) === '\n') at--;
  chatInput.focus();
  chatInput.setSelectionRange(at, end);
  if (!(document.execCommand && document.execCommand('delete'))) {
    chatInput.value = v.slice(0, at) + v.slice(end);
    chatInput.setSelectionRange(at, at);
    chatInput.dispatchEvent(new Event('input', { bubbles: true }));
  }
  stageTextAsFile(pill.unquote != null ? pill.unquote : pill.text, pill.name);
}

// The pill's sibling: keep the text inline but mark it as quoted, "> " at the
// start of every line (a bare ">" on an empty one, so the quote stays one
// block). Inserted as an edit the browser can undo with Ctrl+Z.
function makeQuotePill() {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'quote-pill';
  btn.className = 'paste-offer';
  btn.title = 'Mark the pasted text as a quote';
  btn.textContent = '❝ Quote it';
  btn.addEventListener('mousedown', function(e) { e.preventDefault(); });
  btn.addEventListener('click', pastePillToQuote);
  return btn;
}

function quoteLines(text) {
  return text.split('\n').map(function(l) { return l === '' ? '>' : '> ' + l; }).join('\n');
}

// Swap the pill's text for `text` in place (an undoable edit), then offer the
// pills again for the new text: the swap's own input event must not retire them.
function replacePastePillText(text, next) {
  var at = pastePillIndex();
  var pill = pastePill;
  pastePill = null;
  if (at < 0 || chatInput.disabled || chatInput.readOnly) { renderStaging(); return; }
  chatInput.focus();
  chatInput.setSelectionRange(at, at + pill.text.length);
  insertAtCursor(text);
  pastePill = next(pill, at);
  renderStaging();
}

// After quoting, "Unquote" takes its place, so the choice can be taken back
// with a tap (phones have no Ctrl+Z). "Paste as attachment instead" stays.
function pastePillToQuote() {
  replacePastePillText(quoteLines(pastePill.text), function(pill, at) {
    return { text: quoteLines(pill.text), start: at, name: pill.name, attach: pill.attach, quote: false, unquote: pill.text };
  });
}

function pastePillToUnquote() {
  replacePastePillText(pastePill.unquote, function(pill, at) {
    return { text: pill.unquote, start: at, name: pill.name, attach: pill.attach, quote: true };
  });
}

function makeUnquotePill() {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'unquote-pill';
  btn.className = 'paste-offer';
  btn.title = 'Take the quote marks off the pasted text';
  btn.textContent = '\u21A9 Unquote';
  btn.addEventListener('mousedown', function(e) { e.preventDefault(); });
  btn.addEventListener('click', pastePillToUnquote);
  return btn;
}

// Called on every paste that lands as text: remember where it went, then look
// once the browser has inserted it (its default action runs after our handler).
function notePastedText(text) {
  text = normalizeNewlines(text);
  var start = chatInput.selectionStart;
  var attach = countLines(text) >= PASTE_PILL_MIN_LINES;
  var quote = text.trim() !== '' && (start === 0 || chatInput.value.charAt(start - 1) === '\n');
  if (!attach && !quote) {
    if (pastePill) { pastePill = null; renderStaging(); }
    return;
  }
  setTimeout(function() {
    pastePill = { text: text, start: start, attach: attach, quote: quote };
    renderStaging();
  }, 0);
}

// Any other typing after the offers appear means they were passed over, so
// they go. The paste's own input event fires before notePastedText's timeout
// sets the pill, so it never retires its own offer. Esc dismisses them too.
function dismissPastePill() {
  if (!pastePill) return false;
  pastePill = null;
  renderStaging();
  return true;
}

chatInput.addEventListener('input', function() {
  dismissPastePill();
});

chatInput.addEventListener('keydown', function(e) {
  if (e.key === 'Escape' && !chipMenu && !acVisible && dismissPastePill()) e.preventDefault();
});

// Paperclip button
btnAttach.addEventListener('click', function() {
  filePicker.click();
});

filePicker.addEventListener('change', function() {
  if (filePicker.files.length > 0) {
    addStagedFiles(filePicker.files);
  }
  filePicker.value = '';
});

// Drag and drop on entire window
dropZone.addEventListener('dragover', function(e) {
  e.preventDefault();
  chatEl.classList.add('drag-over');
});

dropZone.addEventListener('dragenter', function(e) {
  e.preventDefault();
  chatEl.classList.add('drag-over');
});

dropZone.addEventListener('dragleave', function(e) {
  // Only remove if we've left the drop zone entirely
  if (!dropZone.contains(e.relatedTarget)) {
    chatEl.classList.remove('drag-over');
  }
});

dropZone.addEventListener('drop', function(e) {
  e.preventDefault();
  chatEl.classList.remove('drag-over');
  if (chatInput.disabled) return; // composer locked while the agent works
  // Same handler as paste: a drop gets the zero-byte guard, the failed chip
  // when nothing readable came over, and dropped text lands in the composer.
  // The browser never inserts dropped text for us here (the default is already
  // prevented above), so this path always inserts by hand.
  handleTransfer(e.dataTransfer, !chatInput.readOnly, false);
});

// Paste to upload — reuses the drag-drop path. The clipboard often carries
// multiple representations at once (rich text puts text/plain + text/html, and
// apps like Excel add an image/png snapshot). We only treat a paste as a file
// upload when there's a file/image AND no meaningful text — that separates a
// real screenshot/copied file (no text) from a rich-text paste (has text),
// which should paste as plain text and ignore the image snapshot.
// Pasted text that would leave the composer this many lines or longer is
// staged as a .txt attachment instead of being inserted — a dump that long is
// unreadable in the composer and more useful to the agent as a file it can
// open. The character limit catches what the line count cannot see: one long
// paragraph, a minified JSON blob.
var PASTE_AS_FILE_MIN_LINES = 30;
var PASTE_AS_FILE_MIN_CHARS = 8000;

// Old Mac apps, some Java and terminal output end lines in a bare \r; Windows
// in \r\n. Counted as-is, a bare-\r paste of 5000 rows is "one line".
function normalizeNewlines(text) {
  return text.replace(/\r\n?/g, '\n');
}

// Line count, ignoring one trailing newline so a copied 3-line block that ends
// in \n counts as 3, not 4.
function countLines(text) {
  return normalizeNewlines(text).replace(/\n$/, '').split('\n').length;
}

// Whether `text` belongs in an attachment rather than the composer. Judged on
// what the composer would hold afterwards, not on this paste alone: two
// 20-line pastes in a row used to leave 40 lines inline because neither one
// crossed the line on its own. A single-line paste never tips it over, so a
// word pasted into a long message you typed stays a word. While the composer
// is readOnly (mid-send) its contents are on their way out, so only the paste
// itself counts.
function belongsInAttachment(text) {
  var result = text;
  if (!chatInput.readOnly && countLines(text) > 1) {
    var v = chatInput.value;
    result = v.slice(0, chatInput.selectionStart) + text + v.slice(chatInput.selectionEnd);
  }
  return countLines(result) >= PASTE_AS_FILE_MIN_LINES ||
    result.length >= PASTE_AS_FILE_MIN_CHARS;
}

// Stage text as a .txt attachment, named with its own line count so the chip
// says what it swallowed.
function stageTextAsFile(text, name) {
  text = normalizeNewlines(text);
  addStagedFiles([new File([text], name || ('pasted-' + countLines(text) + '-lines.txt'), { type: 'text/plain' })]);
}

// Insert text at the cursor, replacing any selection. Prefers execCommand so
// the browser keeps native undo history and fires `input` itself.
function insertAtCursor(text) {
  if (document.execCommand && document.execCommand('insertText', false, text)) return;
  var start = chatInput.selectionStart;
  var end = chatInput.selectionEnd;
  chatInput.value = chatInput.value.slice(0, start) + text + chatInput.value.slice(end);
  chatInput.selectionStart = chatInput.selectionEnd = start + text.length;
  chatInput.dispatchEvent(new Event('input', { bubbles: true }));
}

// Paste is bound to the document, not to chatInput: bound to the textarea it
// only fires while the composer has focus, so a Cmd/Ctrl+V after clicking a
// transcript bubble (or anywhere else on the page) did nothing at all — no
// text, no chip, no error. Step aside only when the caret is genuinely inside
// another text field, so that field's own paste keeps working.
function pasteBelongsElsewhere() {
  if (renameDialog) return true;
  var el = document.activeElement;
  if (!el || el === chatInput) return false;
  if (el.isContentEditable) return true;
  var tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

// Text pasted while the composer is unfocused has nowhere to land on its own —
// the browser only auto-inserts into the focused field. Focus the composer and
// insert it ourselves.
function insertPastedText(text) {
  chatInput.focus();
  insertAtCursor(text);
}

// Files out of a clipboard or a drop. `.files` is the normal route; `.items`
// is the fallback some sources take, handing over a file only via getAsFile().
function transferFiles(dt) {
  var files = [];
  if (dt.files && dt.files.length > 0) {
    for (var i = 0; i < dt.files.length; i++) files.push(dt.files[i]);
  } else if (dt.items) {
    for (var j = 0; j < dt.items.length; j++) {
      if (dt.items[j].kind === 'file') {
        var f = dt.items[j].getAsFile();
        if (f) files.push(f);
      }
    }
  }
  return files;
}

// A clipboard or drop advertises the same content in several flavours, and
// some sources skip the plain one entirely: a URL dragged out of the address
// bar can be text/uri-list only, and a few editors and webviews offer only
// text/html or text/rtf. Reading text/plain alone made all of those look like
// an empty clipboard. Fall back through the other flavours, most faithful
// first, and treat whitespace-only as nothing so blank Excel cells ("\t\t\r\n")
// don't count as recovered text.
function readTransferData(dt, type) {
  try { return dt.getData(type) || ''; } catch (e) { return ''; }
}

// text/uri-list is one URL per line; lines starting with '#' are comments.
// A file: URL is skipped on purpose: it means the source handed over a local
// file the page could not read (iOS "Share > Copy"), and the failed chip named
// after that file says far more than its path typed into the composer.
function firstUri(list) {
  var lines = list.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.charAt(0) === '#') continue;
    if (/^file:/i.test(line)) continue;
    return line;
  }
  return '';
}

// Visible text out of an HTML flavour. DOMParser builds an inert document —
// no scripts run and no resources load — so this is safe on clipboard HTML.
// Block boundaries become newlines; cell structure is deliberately not
// preserved (that is its own, much bigger job).
function htmlToText(html) {
  if (!html) return '';
  var doc;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) { return ''; }
  if (!doc || !doc.body) return '';
  var drop = doc.body.querySelectorAll('script,style');
  for (var i = 0; i < drop.length; i++) {
    if (drop[i].parentNode) drop[i].parentNode.removeChild(drop[i]);
  }
  var breaks = doc.body.querySelectorAll('br');
  for (var j = 0; j < breaks.length; j++) {
    if (breaks[j].parentNode) breaks[j].parentNode.replaceChild(doc.createTextNode('\n'), breaks[j]);
  }
  var blocks = doc.body.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote,pre');
  for (var k = 0; k < blocks.length; k++) blocks[k].appendChild(doc.createTextNode('\n'));
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n');
}

// Last resort: some older Mac apps put only text/rtf on the clipboard. This is
// not an RTF parser — it drops the header tables and the other definition
// groups, turns the paragraph and tab control words into their characters, and
// unescapes what is left. Enough to recover the words that were copied.
function rtfToText(rtf) {
  if (!rtf || rtf.indexOf('\\rtf') < 0) return '';
  var junk = /\{\\(?:\*|fonttbl|colortbl|stylesheet|listtable|info|pict|generator)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g;
  for (var i = 0; i < 4; i++) {
    var next = rtf.replace(junk, '');
    if (next === rtf) break;
    rtf = next;
  }
  return rtf
    .replace(/\\'([0-9a-fA-F]{2})/g, function(_, hex) { return String.fromCharCode(parseInt(hex, 16)); })
    .replace(/\\u(-?\d+)\s?\??/g, function(_, num) {
      var code = parseInt(num, 10);
      return String.fromCharCode(code < 0 ? code + 65536 : code);
    })
    .replace(/\\(?:par|line)\b ?/g, '\n')
    .replace(/\\tab\b ?/g, '\t')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/\\([\\{}])/g, '$1')
    .replace(/[{}]/g, '');
}

// The text a transfer carries, whatever flavour it arrived in. Returns the
// plain-text reading when nothing else has content, so the caller's
// empty-clipboard guard still sees what the source actually offered.
function transferText(dt) {
  var plain = readTransferData(dt, 'text/plain');
  if (plain.trim().length > 0) return plain;
  var fallbacks = [
    firstUri(readTransferData(dt, 'text/uri-list')),
    htmlToText(readTransferData(dt, 'text/html')),
    rtfToText(readTransferData(dt, 'text/rtf'))
  ];
  for (var i = 0; i < fallbacks.length; i++) {
    if (fallbacks[i].trim().length > 0) return fallbacks[i];
  }
  return plain;
}

// The whole of paste and drop: pull out the files, see what text came with
// them, and choose between staging an attachment, inserting the text, and
// showing a failed chip. Shared so a drop cannot quietly miss a protection the
// paste path has.
//
//   insertByHand — this code has to put the text in the composer itself. A
//                  drop always does; a paste only when the composer is not the
//                  focused field (otherwise the browser inserts it for us).
//   isPaste      — clipboard, not drop. Two rules only make sense for one of
//                  them; both are marked below.
//
// Returns true when the caller should preventDefault().
function handleTransfer(dt, insertByHand, isPaste) {
  var files = transferFiles(dt);
  var text = transferText(dt);
  // Text recovered from another flavour is ours to insert: left to the browser,
  // a textarea gets the text/plain reading — the empty one that made this look
  // like an empty clipboard — and the words we found are lost. Not while the
  // composer is readOnly (mid-send), where nothing may be typed into it.
  if (text !== readTransferData(dt, 'text/plain') && !chatInput.readOnly) insertByHand = true;
  var hasText = text.trim().length > 0;
  // Long text becomes an attachment wherever text is what gets used: always
  // when there are no files, and on a paste even when there are — rich text
  // from Excel, Word or Slack carries an image snapshot alongside, and letting
  // that skip this check put a 5000-row sheet straight into the composer. A
  // drop is left alone: there the files win (see below).
  if (hasText && (files.length === 0 || isPaste) && belongsInAttachment(text)) {
    pastePill = null;
    stageTextAsFile(text);
    return true;
  }
  if (files.length === 0) {
    // Nothing readable at all. Usually iOS handing over a file the page can't
    // open — surface it as a failed chip instead of doing nothing at all.
    // Whitespace-only counts as nothing: copying blank Excel cells gives
    // "\t\t\r\n", which used to insert something invisible instead of
    // saying the clipboard had nothing in it.
    if (!hasText) {
      addFailedPasteChip(pasteFailureName(dt));
      return true;
    }
    // Paste only. iOS "smart paste" puts a space in front of a word it thinks
    // is landing after other text — that space breaks an active autocomplete
    // token ("@ docs/adr" instead of "@docs/adr"). When the dropdown is open
    // and the cursor still sits inside the trigger token, take over the
    // insertion entirely: strip any leading spaces/tabs that came along in the
    // clipboard, and insert it ourselves so the editor never gets the chance
    // to add one of its own.
    if (isPaste && (acVisible || acTriggerPos >= 0)) {
      var trimmed = text.replace(/^[ \t]+/, '');
      if (trimmed.length > 0 &&
          findTrigger(chatInput.value, chatInput.selectionStart)) {
        insertAtCursor(trimmed);
        return true;
      }
    }
    notePastedText(text);
    if (insertByHand) {
      insertPastedText(text);
      return true;
    }
    return false; // otherwise let the browser insert it
  }
  // Paste only: rich text carries text/plain alongside an image/png snapshot
  // (Excel, Word, Slack), and the text is what the user meant — so the
  // snapshot is ignored. A drop is the opposite: the OS attaches the file's
  // own path as text, and the file is what the user meant, so text never wins
  // there.
  if (isPaste && hasText) {
    notePastedText(text);
    if (insertByHand) insertPastedText(text);
    return insertByHand;
  }
  addStagedFiles(files);
  return true;
}

document.addEventListener('paste', function(e) {
  var cd = e.clipboardData;
  if (!cd) return;
  if (chatInput.disabled) return;      // composer locked while the agent works
  if (pasteBelongsElsewhere()) return; // another text field owns this paste
  // Text only needs inserting by hand when the composer is not the focused
  // field. While it is readOnly (mid-send, focus deliberately kept) nothing
  // may be typed into it, so leave the text alone and let the file paths run.
  var insertByHand = document.activeElement !== chatInput && !chatInput.readOnly;
  if (handleTransfer(cd, insertByHand, true)) e.preventDefault();
});

function enableInput(replies, focusInput) {
  setQuickReplies(replies);
  chatInput.disabled = false;
  chatInput.readOnly = false;
  chatInput.classList.remove('sending');
  sendBtn.disabled = false;
  sendBtn.classList.remove('sending');
  btnAttach.disabled = false;
  if (replies && replies.length > 0) {
    removeLoading(); // loading and quick replies are mutually exclusive
    quickReplies.classList.add('visible');
  } else {
    quickReplies.classList.remove('visible');
  }
  updateSendButton(); // re-disable if uploads still pending
  // Focus by default, but let callers opt out: the (re)connect path passes
  // false so a background reconnect doesn't yank focus into the textarea.
  // Additionally require document.hasFocus(): network-driven callers (replayed
  // agentMessage/draw after a reconnect, live replies) must never grab focus
  // while the user is elsewhere — in an iframe that steals focus from the host
  // page (e.g. its Terminal tab). When the user is already in this document,
  // focusing the textarea is a no-steal convenience; when they're not, skip.
  if (focusInput !== false && document.hasFocus()) chatInput.focus();
  // Respect the scroll-position guard: only follow to the bottom if the user
  // is already there. Forcing it here yanked people down on every reconnect
  // (the 'connected' handler calls enableInput) and whenever the agent posted
  // a new prompt while they were scrolled up reading history. The user-sent
  // path resets isUserScrolledUp and force-scrolls on its own, so this stays
  // non-forced without breaking "jump to my own message".
  setTimeout(function () { scrollToBottom(false); }, 100);
}

// Insert element into messages, always before the loading bubble so it stays last.
function appendMessage(el) {
  var loader = document.getElementById('loading-bubble');
  if (loader) {
    messages.insertBefore(el, loader);
  } else {
    // quick-replies is always the last child of #messages; insert before it
    messages.insertBefore(el, quickReplies);
  }
}

// Insert element AFTER the loading bubble (i.e. just before #quick-replies,
// which is the last child). Used for pending user bubbles so they sit visually
// "below" the agent typing indicator until consumed. With no loader present
// this degenerates to the same position as appendMessage.
function appendAfterLoader(el) {
  messages.insertBefore(el, quickReplies);
}

var loaderTimer = null;

// --- Done-ding ---
// A long run ends silently: the Send button turns from amber back to blue and
// nothing else happens, so an answer can sit unread for as long as it takes to
// glance back at the tab. A short tone at that moment is the whole feature.
//
// Three things keep it from becoming noise:
//   1. Only long runs — while the page is on screen. Under DING_MIN_MS the
//      answer arrived while you were still looking at the screen, and a ding
//      for every one-liner would be trained away within a day. When the page
//      is hidden (tab in the background, window minimised, phone on another
//      app) nobody is looking, so every finish sounds, however short the run.
//      Hidden is document.visibilityState, not document.hasFocus(): inside an
//      embedder this page is an iframe, and focus resting in the terminal
//      pane beside it would make every one-liner sound at someone looking
//      straight at the chat.
//   2. Only live runs. History streams through the same showLoading /
//      removeLoading path on connect, so a reconnect would replay every finish
//      the chat ever had.
//   3. Switchable, and remembered per browser — unlike the tick above, a
//      preference about sound is about you, not about one conversation.
//
// The run is timed from the bubble that started it, not from the moment this
// browser happened to see the loader appear. A phone drops its connection every
// time the screen goes off and reconnects with a fresh clock, so the
// browser-lifetime version measured the tail of a long wait and stayed quiet
// through exactly the runs the ding exists for. The cost is a page opened
// mid-run dinging once for a wait it did not sit through, which is a reply
// landing in front of you and worth the sound.

var DING_COOKIE = 'agent-chat-ding';
var DING_MIN_MS = 20000;
var busySince = 0;          // when the current run started, 0 when idle
var historyStreaming = false; // between 'connected' and 'historyEnd'

function getDing() {
  return getCookie(DING_COOKIE) !== '0'; // on unless switched off
}

function setDing(on) {
  writeSettingCookie(DING_COOKIE, on ? '1' : '0');
}

function dingIfLongRun(elapsedMs) {
  if (historyStreaming) return;
  var hidden = document.visibilityState === 'hidden';
  if (elapsedMs < DING_MIN_MS && !hidden) return;
  if (!getDing()) return;
  // Logged because "I heard nothing" has two very different causes — the
  // decision never happened, or it happened and the audio was refused — and
  // only the console can tell them apart after the fact.
  console.log('[' + ts() + '] Ding: run took ' + elapsedMs + 'ms' + (hidden ? ', page hidden' : '') + ', audio ' + (dingCtx ? dingCtx.state : 'not yet opened'));
  playDing();
}

// --- The audio context ---
//
// One context for the life of the page, opened on the first interaction and
// never closed. Building a fresh one at ding time looks tidier and does not
// work: a context created without a user gesture, or in a hidden tab, can come
// up 'suspended' and stay silent — and "hidden tab, nobody typing" is exactly
// the situation the ding exists for. The symptom is precise: toggling the
// setting sounds (a click is a gesture), a finished run does not.
//
// Opening it while the user is demonstrably present makes the later playback a
// scheduling call on an already-running context, with no policy question left
// to answer. resume() is still attempted on every gesture and again before
// playing, because a context can be suspended out from under us.
var dingCtx = null;

function ensureDingCtx() {
  try {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!dingCtx) dingCtx = new Ctx();
    if (dingCtx.state === 'suspended') dingCtx.resume().catch(function () { /* still blocked */ });
    return dingCtx;
  } catch (e) {
    return null; // audio unavailable — the rest of the chat does not care
  }
}

// Capture-phase and passive so nothing in the app can swallow the unlock, and
// on every gesture rather than once: the first attempt can be refused.
['pointerdown', 'keydown', 'touchstart'].forEach(function (evt) {
  window.addEventListener(evt, function () { ensureDingCtx(); }, { capture: true, passive: true });
});

// Two rising notes, generated here rather than loaded — no asset to embed, no
// request to make, and nothing to fail behind a strict page policy. Wrapped
// throughout: a blocked context must not take the finished-run handling down
// with it.
function playDing() {
  playNotes([[880, 0], [1320, 0.13]], 0.2);
}

/** `notes` are [frequency, seconds from now]. */
function playNotes(notes, volume) {
  var ctx = ensureDingCtx();
  if (!ctx) return;
  var schedule = function () {
    try {
      var start = ctx.currentTime;
      notes.forEach(function (note) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.value = note[0];
        // Ramped, not switched: a square-edged start and stop clicks.
        var at = start + note[1];
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(volume, at + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
        osc.start(at);
        osc.stop(at + 0.24);
      });
    } catch (e) { /* audio unavailable — the run still finished */ }
  };
  // Scheduling into a suspended context queues notes against a clock that is
  // not moving: they are consumed, silently, and never heard.
  if (ctx.state === 'running') {
    schedule();
  } else {
    ctx.resume().then(schedule).catch(function () { /* blocked — stay silent */ });
  }
}

// Render the elapsed time from the bubble's stored start timestamp. Always
// derives the value from (now - start) rather than incrementing a counter, so
// a late/throttled interval tick self-corrects instead of accumulating drift.
function renderLoaderElapsed(div) {
  var span = div.querySelector('.elapsed');
  if (!span) return;
  var s = Math.floor((Date.now() - Number(div.dataset.loaderStart)) / 1000);
  span.textContent = s < 60
    ? s + 's'
    : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
  renderStuckLink(div);
}

// True when the oldest message the agent has not proven it read has waited too
// long. Unread, not merely queued: a hand-over to a dead waiter still counts.
function hasStaleUnread() {
  var pending = messages.querySelectorAll('.bubble.user.pending-agent[data-msg-id]');
  for (var i = 0; i < pending.length; i++) {
    if (Date.now() - Number(pending[i].dataset.sentAt) >= STUCK_AFTER_MS) return true;
  }
  return false;
}

// Add or remove "Agent stuck? Look Nudge" on the loader. A question, not a
// verdict: an agent inside one long command also leaves messages unread. So
// Look, which types nothing, comes first; Nudge stops the current work.
function renderStuckLink(div) {
  if (!canOpenTerminal) return;
  var link = div.querySelector('.stuck-link');
  if (!hasStaleUnread()) {
    if (link) link.remove();
    return;
  }
  if (!link) {
    link = document.createElement('span');
    link.className = 'stuck-link';
    link.append('Agent stuck?');
    link.appendChild(makeStuckButton('stuck-look', 'Look', 'Open Agent Terminal', function () {
      window.parent.postMessage({ type: 'agent-chat-open-terminal' }, '*');
    }));
    link.appendChild(makeStuckButton('stuck-nudge', 'Nudge',
      'Stop what the agent is doing and have it read your messages', interruptWithPendingMessage));
    div.appendChild(link);
  }
  renderNudgeButton();
}

function makeStuckButton(className, text, title, onClick) {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = text;
  btn.title = title;
  btn.addEventListener('click', onClick);
  return btn;
}

function renderNudgeButton() {
  var btn = messages.querySelector('.stuck-nudge');
  if (!btn) return;
  var nudged = Date.now() < nudgedUntil;
  btn.disabled = nudged;
  btn.textContent = nudged ? 'Nudged' : 'Nudge';
}

function showLoading() {
  dropLoading();
  quickReplies.classList.remove('visible'); // loading and quick replies are mutually exclusive
  var div = document.createElement('div');
  div.className = 'bubble agent loading';
  div.id = 'loading-bubble';
  div.innerHTML = '<span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="elapsed"></span>';
  // Anchor the tick to the previous speech bubble's timestamp, not Date.now().
  // That keeps the counter continuous with the elapsed-time separators and, on
  // reconnect/replay, correctly shows how long the agent has really been busy
  // instead of restarting at 0s. Falls back to now when there's no prior bubble.
  div.dataset.loaderStart = String(lastBubbleTs || Date.now());
  renderLoaderElapsed(div);
  loaderTimer = setInterval(function () { renderLoaderElapsed(div); }, 1000);
  // Insert the loader BEFORE any trailing pending user bubbles so the
  // "agent is busy" indicator stays anchored at the consumed/pending boundary.
  var firstPending = messages.querySelector('.bubble.user.pending-agent');
  if (firstPending) {
    messages.insertBefore(div, firstPending);
  } else {
    messages.insertBefore(div, quickReplies);
  }
  sendBtn.classList.add('agent-busy');
  // Only the first showLoading of a run starts the clock. Progress updates
  // redraw the loader mid-run, and restarting here would reset a two-minute
  // wait to zero and swallow the ding at the end of it.
  //
  // From the timestamp of the bubble the run started after, so a replayed
  // history hands back the true start rather than the instant of the replay --
  // a run this browser reconnected into is still the run it has been waiting
  // on. Now when there is no prior bubble to date it from, and when the
  // server's clock reads later than this one's.
  if (!busySince) {
    busySince = lastBubbleTs && lastBubbleTs <= Date.now() ? lastBubbleTs : Date.now();
  }
  reportTurnState(false);
  scrollToBottom(false);
}

// Take the loader down without judging whether a run just ended — showLoading
// redraws through here, and a redraw is not a finish.
function dropLoading() {
  if (loaderTimer) { clearInterval(loaderTimer); loaderTimer = null; }
  var el = document.getElementById('loading-bubble');
  if (el) el.remove();
  sendBtn.classList.remove('agent-busy');
}

// The agent is done: amber Send goes back to blue. This is the one transition
// worth a sound, so it is also where the ding is decided.
function removeLoading() {
  var startedAt = busySince;
  busySince = 0;
  dropLoading();
  if (startedAt) dingIfLongRun(Date.now() - startedAt);
  reportTurnState(!!startedAt);
}

// --- Tab title ---
// The browser tab is the only part of a chat that is visible when the chat is
// not. It carries the same three facts the loader carries, in the same clock:
//
//   hourglass 5m32s - {title}   the agent is working, and for how long
//   green circle {title}        it finished while you were looking elsewhere
//   {title}                     nothing waiting on you
//
// The green circle is deliberately not a permanent "you have a reply" badge:
// it is cleared the moment this window takes focus, because at that point the
// reply is on screen and the mark has done its job.
//
// Reported to the surrounding page as well as applied here. Inside swe-swe
// this document is an iframe, so its own title is never rendered anywhere and
// the parent owns the tab -- but agent-chat is also opened as a page of its
// own, where the local title is all there is.
var TITLE_BUSY = '⏳';       // hourglass
var TITLE_DONE = '●';       // small filled dot -- the unread mark, deliberately quiet
var titleBase = '';
var titleTimer = null;
var titleDone = false;
var turnState = { busy: false, since: 0 };

// Everything the title format amounts to, in one place. What goes in front of
// whatever name the tab already carries -- and the empty string when nothing
// is waiting. This is the ONLY place either project spells the format out:
// swe-swe drops this verbatim in front of its session name rather than keeping
// a second copy of the symbols and the clock that would have to be kept in
// step with this one by hand.
function titlePrefix() {
  if (turnState.busy && turnState.since) {
    return TITLE_BUSY + formatTitleElapsed(turnState.since) + ' - ';
  }
  if (titleDone) return TITLE_DONE + ' ';
  return '';
}

function formatTitleElapsed(startedAt) {
  var secs = Math.floor((Date.now() - startedAt) / 1000);
  if (secs < 0) secs = 0;
  if (secs < 60) return secs + 's';
  var mins = Math.floor(secs / 60);
  if (mins < 60) return mins + 'm' + String(secs % 60).padStart(2, '0') + 's';
  return Math.floor(mins / 60) + 'h' + String(mins % 60).padStart(2, '0') + 'm';
}

// The prefix goes out with every render, not only on the busy/idle edges: the
// clock inside it changes once a second and the parent no longer has the means
// to advance it on its own.
function postTurnPrefix(extra) {
  if (window.parent === window) return;
  var msg = {
    type: 'agent-chat-turn-state',
    busy: turnState.busy,
    since: turnState.since,
    finished: false,
    titlePrefix: titlePrefix(),
  };
  for (var k in extra) msg[k] = extra[k];
  window.parent.postMessage(msg, '*');
}

function renderTitle() {
  document.title = titlePrefix() + titleBase;
  postTurnPrefix();
}

// finished is the busy -> idle edge, not merely "not busy": every redraw of the
// loader passes through here and only one of them ends a run.
function reportTurnState(finished) {
  var div = document.getElementById('loading-bubble');
  // A reconnect replays the whole conversation through showLoading /
  // removeLoading, so history finishing is not this browser watching a run end
  // -- same reasoning that keeps the ding quiet on replay.
  var justFinished = !!finished && !historyStreaming;

  if (!titleBase) titleBase = document.title;
  turnState = {
    busy: !!div,
    since: div ? Number(div.dataset.loaderStart) || Date.now() : 0,
  };
  if (turnState.busy) {
    titleDone = false;
  } else if (justFinished && !document.hasFocus()) {
    titleDone = true;
  }
  if (titleTimer) { clearInterval(titleTimer); titleTimer = null; }
  if (turnState.busy) {
    titleTimer = setInterval(renderTitle, 1000);
  }
  document.title = titlePrefix() + titleBase;
  // `finished` rides only this edge, so it cannot go through renderTitle.
  postTurnPrefix({ finished: justFinished });
}

// Focus landing in THIS window has to be reported upwards, not just acted on
// locally. The surrounding page paints the mark on the tab you are actually
// looking at, and when we are an iframe the focus that clears ours is focus
// the parent window never sees: the focus event fires on the browsing context
// that gained focus, so clicking into this iframe -- or returning to a tab
// whose focus already rested here -- delivers it to us and blur to the parent.
// Left to itself the parent's mark would survive exactly the act of reading
// the reply it is pointing at.
window.addEventListener('focus', function () {
  titleDone = false;
  document.title = titlePrefix() + titleBase;
  postTurnPrefix({ focused: true });
});

// The queue handed these IDs to a waiting request. That is NOT proof they
// arrived — if the user broke out of the tool call in the host terminal, the
// waiter is dead and nothing read them — so the bubble stays exactly as unread
// as it was: dim, tooltipped, below the loader, "⋯" menu intact. The only
// change is that Delete no longer applies, because the message has left the
// queue an unsend would have pulled it from.
function markMessagesHandedOver(ids) {
  if (!ids || ids.length === 0) return;
  for (var i = 0; i < ids.length; i++) {
    var bubble = messages.querySelector('.bubble.user[data-msg-id="' + ids[i] + '"]');
    if (!bubble) continue;
    bubble.dataset.handedOver = '1';
  }
}

// Clear the "pending" state on user bubbles the agent has PROVEN it received
// (userMessagesRead — it made another chat-tool call after the hand-over).
// Re-parents them above the loader so the conversation reads chronologically
// again, and strips the "⋯" control (neither unsend nor interrupt applies once
// the agent has the message).
function markMessagesRead(ids) {
  if (!ids || ids.length === 0) return;
  var loader = document.getElementById('loading-bubble');
  for (var i = 0; i < ids.length; i++) {
    var bubble = messages.querySelector('.bubble.user[data-msg-id="' + ids[i] + '"]');
    if (!bubble) continue;
    bubble.classList.remove('pending-agent');
    delete bubble.dataset.handedOver;
    bubble.removeAttribute('title');
    // The "⋯" button stays — Copy as markdown outlives the pending state. Only
    // close a menu currently open on it, so it rebuilds without Delete/Send as
    // interrupting next time it opens.
    if (openBubbleMenu && bubble.contains(openBubbleMenu.ownerBtn)) closeBubbleMenu();
    if (loader && bubble.compareDocumentPosition(loader) & Node.DOCUMENT_POSITION_PRECEDING) {
      // bubble currently sits after the loader; move it above, with the
      // name change that follows it.
      var after = bubble.nextElementSibling;
      messages.insertBefore(bubble, loader);
      while (after && after.classList.contains('renamed')) {
        var line = after;
        after = after.nextElementSibling;
        messages.insertBefore(line, loader);
      }
    }
  }
}

// --- Send ---
//
// Every user message — typed, tapped or spoken — is one value travelling one
// pipeline:
//
//   message |> markSource |> detectInterrupt |> routeClearPrefix
//           |> routeClearContext |> freezeUi |> transmit
//
// Each stage takes the message and returns it. A stage that has dealt with the
// message itself sets `handled`, and the stages after it do not run.
//
// This exists because the three ways of sending used to make these decisions in
// three separate blocks, which drifted: "stop" was matched one way when typed,
// another when spoken, and not at all when tapped. Sharing was optional, so it
// stopped happening. Here it is unavoidable — `transmit` is the only thing that
// puts a message on the wire, and the pipeline is the only thing that calls it,
// so a fourth way of sending cannot skip a stage without deleting one.
//
// What genuinely differs between the three lives in SEND_SOURCES below, where
// the differences can be read side by side instead of hunted for.

var SEND_SOURCES = {
  // Marker prepended to what the agent reads. Voice keeps its mic so the agent
  // knows it is being spoken to and answers aloud.
  //
  // runOn: whether an interrupt may be followed by the rest of a sentence. A
  // typed "stop the retry loop" is work; a spoken "stop, wrong file" is a stop,
  // because talking does not pause at the word.
  //
  // interrupts: whether the word actually interrupts the agent. A chip is a
  // button the agent offered while waiting for an answer, so there is nothing
  // running to break into — tapping one labelled "Stop" answers the question.
  //
  // locksInput: whether the text box goes read-only while the message is in
  // flight. Only the box that was typed into has one to lock.
  typed: { mark: '', runOn: false, interrupts: true, locksInput: true },
  chip: { mark: '', runOn: false, interrupts: false, locksInput: false },
  voice: { mark: VOICE_MARK, runOn: true, interrupts: true, locksInput: false }
};

/** What the agent will read, and what the bubble shows. Only voice differs
    between them: the mic marker is for the agent, not for the reader. */
function markSource(m) {
  m.text = SEND_SOURCES[m.source].mark + m.rawText;
  m.displayText = m.rawText;
  return m;
}

/** The mic marker off the front of a spoken message, if it is there. */
function stripVoiceMark(text) {
  return text.indexOf(VOICE_MARK) === 0 ? text.slice(VOICE_MARK.length) : text;
}

/** Is this asking the agent to stop? Two stages downstream care: the clear
    routes must not wipe an agent the user was trying to reach, and the parent
    frame needs telling so it can break into the running tool. */
function detectInterrupt(m) {
  var cfg = SEND_SOURCES[m.source];
  m.isInterrupt = isInterruptPhrase(m.rawText, cfg.runOn);
  m.notifyInterrupt = m.isInterrupt && cfg.interrupts;
  return m;
}

/** `/clear …` or `/compact …`, the first also implied by "conversation context
    only". Claims the message: that route resets, records and resumes on its
    own.

    Attachments come along. An attachment is already uploaded by the time a
    message is sent, so what travels is its path — the same thing that rides an
    ordinary send, and the same thing the server appends to the agent's copy of
    the message. There is nothing about it the reset cannot carry. */
function routeClearPrefix(m) {
  var routed = clearRouteText(m.text, m.isInterrupt);
  if (!maybeHandleClearPrefix(routed, m.files)) return m;
  m.handled = true;
  // This route does not reach the server for a couple of seconds — the terminal
  // has to be typed into and left to settle first — and the bubble is only
  // drawn when the server sends the message back. So the words stay in the box,
  // locked, until that happens: emptying the box now would leave the message
  // nowhere at all for two seconds, which reads as having lost it. The
  // userMessage broadcast empties and unlocks the box, exactly as it does for
  // an ordinary send.
  // Files with no words count: an attachment sent on its own is still a message
  // the server will echo, so it needs its bubble drawn now like any other.
  if (window.parent !== window) {
    // The server echoes the command and the instruction together (a bare
    // command on its own), so the bubble drawn now must read the same way for
    // the echo to take it over.
    m.displayText = userMessageView(routed).display;
    lockInput(m);
    drawUnsentBubble(m);
  }
  return m;
}

/** The "clear context" question and the yes/no answering it — a conversation
    with the page, never sent anywhere. Reads what the user actually said, so a
    spoken one is echoed without its mic marker. */
function routeClearContext(m) {
  if (m.files.length === 0 && maybeHandleClearContext(m.rawText, true)) m.handled = true;
  return m;
}

/** The box holds nothing and takes nothing while a message is in flight. Only
    the path that was typed into has a box to lock. */
function lockInput(m) {
  stopTyping();
  if (!SEND_SOURCES[m.source].locksInput) return;
  // readOnly, not disabled: keeps focus and the mobile keyboard up.
  chatInput.focus();
  chatInput.readOnly = true;
  chatInput.classList.add('sending');
  sendBtn.disabled = true;
  sendBtn.classList.add('sending');
  sendBtn.classList.remove('loading');
}

// --- Messages drawn before the server has them ---
//
// A message can take seconds to reach the server — the reset route types into
// the terminal and waits for it to settle first — and the bubble used to appear
// only when the server sent the message back. So the words were drawn straight
// away instead, as an unread bubble, and the server's copy takes that bubble
// over when it arrives rather than drawing a second one.
//
// Matched in order and by text: this browser sends one message at a time (the
// box locks until the echo), so the oldest undrawn one is always the one coming
// back. A coincidence — another tab sending the same words first — swaps two
// identical bubbles, which shows nothing to anyone.
//
// Nothing is guessed about delivery. The bubble is drawn on the way out and the
// text is put back in the box if the send is known to have failed, so a message
// is never quietly lost; what it cannot do is detect a send that fails silently,
// which is the same blind spot the chat had before.

var awaitingEcho = [];

// The server's copy is the drawn words with any saved secret swapped for
// "[NAME hidden]" (redact.go), so a message that contains one no longer
// matches letter for letter. Each "[NAME hidden]" in the server's copy
// therefore stands for any run of text here.
var HIDDEN_SECRET_RE = /\[[A-Z0-9_]+ hidden\]/g;
function echoMatches(drawn, echoed) {
  if (drawn === echoed) return true;
  if (typeof drawn !== 'string' || typeof echoed !== 'string') return false;
  var parts = echoed.split(HIDDEN_SECRET_RE);
  if (parts.length < 2) return false;
  var esc = parts.map(function (p) { return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); });
  return new RegExp('^' + esc.join('[\\s\\S]+?') + '$').test(drawn);
}

/** Draw the message now, unread, before the server has it. */
function drawUnsentBubble(m) {
  if (!m.displayText && m.files.length === 0) return;
  var voice = m.source === 'voice' ? 'voice' : null;
  var div = addBubble(m.displayText, 'user', m.files, voice, Date.now());
  if (!div) return;
  // Unread, and without the "⋯" menu: unsending needs the server's id for the
  // message, and there is no id until the server has it.
  div.classList.add('pending-agent');
  div.title = "Agent hasn't seen this yet";
  appendAfterLoader(div);
  m.bubble = div;
  awaitingEcho.push(m);
}

/** The server's copy of a message this browser already drew. Returns true when
    an existing bubble was taken over, so the caller draws nothing. */
function adoptUnsentBubble(displayText, data) {
  if (data.sender === 'session') return false;
  var m = awaitingEcho[0];
  if (!m || !m.bubble || !m.bubble.isConnected) {
    awaitingEcho.shift();
    return false;
  }
  if (!echoMatches(m.displayText, displayText)) return false;
  awaitingEcho.shift();
  // Only the server can tell which bare paths in the text are real files, so a
  // message that turned out to contain some is redrawn rather than taken over —
  // the links are baked into the markup at render time. Same for a message
  // with a secret hidden in it: the drawn bubble still shows the secret.
  if ((data.file_paths && data.file_paths.length > 0) || m.displayText !== displayText) {
    m.bubble.remove();
    return false;
  }
  var div = m.bubble;
  // Now it has an id, so it can be unsent, and it re-anchors below the loader
  // the same way a server-drawn bubble does.
  div.dataset.msgId = data.id;
  div.dataset.sentAt = String(data.ts || Date.now());
  signBubble(div, data);
  // The optimistic bubble already drew one when it was added.
  if (!div.querySelector('.bubble-pending-menu')) {
    div.appendChild(makeOverflowButton('bubble-pending-menu'));
  }
  appendAfterLoader(div);
  scrollToBottom(false);
  return true;
}

/** Undo the most recent undrawn-yet-unsent message. The box locks while one is
    in flight, so there is only ever the one to undo. */
function restoreLastUnsent() {
  if (awaitingEcho.length) restoreUnsentBubble(awaitingEcho[awaitingEcho.length - 1]);
}

/** The send is known to have failed: take the bubble back down and return the
    words to the box, ahead of anything typed since, so nothing is lost. */
function restoreUnsentBubble(m) {
  var at = awaitingEcho.indexOf(m);
  if (at >= 0) awaitingEcho.splice(at, 1);
  if (m.bubble) m.bubble.remove();
  if (!SEND_SOURCES[m.source].locksInput) return;
  var typedSince = chatInput.value;
  chatInput.value = m.rawText + (typedSince ? '\n' + typedSince : '');
  chatInput.readOnly = false;
  chatInput.classList.remove('sending');
  sendBtn.disabled = false;
  sendBtn.classList.remove('sending');
  autoGrow();
  updateSendButton();
  chatInput.focus();
}

/** The chat now shows a message on its way: chips that were not chosen are
    frozen into the transcript, the loader appears, and the text box locks. */
function freezeUi(m) {
  lockInput(m);
  freezeCurrentReplies(m.rawText);
  showLoading(); // hides quick replies via mutual exclusivity
  drawUnsentBubble(m);
  pendingNotifyParent = true;
  if (m.notifyInterrupt) pendingInterrupt = true;
  return m;
}

/** Onto the wire, and the last stage there is. The bubble is not drawn here —
    the server broadcasts the message back and every tab draws it then, so they
    all agree. Written out in full rather than kept as a helper anyone could
    call: a shortcut past the pipeline is how the three paths drifted apart. */
function transmit(m) {
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) {
    restoreUnsentBubble(m);
    return m;
  }
  var msg = { type: 'message', text: m.text };
  if (m.files.length > 0) msg.files = m.files;
  // Attach the message-style template (cookie). The server wraps the
  // agent-facing text with it; the displayed bubble stays as the raw text.
  var tpl = getMsgStyle();
  if (tpl) msg.template = tpl;
  activeWs.send(JSON.stringify(msg));
  return m;
}

var SEND_PIPELINE = [markSource, detectInterrupt, routeClearPrefix, routeClearContext, freezeUi, transmit];

/** The one way to send a user message. `source` names which of SEND_SOURCES
    applies; `files` is for the typed path, which is the only one that can
    attach anything. */
function submitUserMessage(rawText, source, files) {
  var m = {
    rawText: rawText,
    text: rawText,
    source: source,
    files: files || [],
    isInterrupt: false,
    notifyInterrupt: false,
    handled: false
  };
  for (var i = 0; i < SEND_PIPELINE.length && !m.handled; i++) m = SEND_PIPELINE[i](m);
  return m;
}

function normalizePhrase(text) {
  return text.toLowerCase().replace(/[^a-z ]/g, '').trim();
}

/** Whether the message is asking a running agent to stop.
    A typed one must be the word on its own — "stop the retry loop" is work, not
    an interrupt. A spoken one runs on ("stop, wrong file"), so `allowTrailing`
    also matches the word followed by the rest of the sentence. */
function isInterruptPhrase(text, allowTrailing) {
  var norm = normalizePhrase(text);
  return interruptPhrases.some(function (phrase) {
    return norm === phrase || (allowTrailing && norm.indexOf(phrase + ' ') === 0);
  });
}

// Render the initial "Clear agent context?" prompt as an agent message so it
// inherits all chat features (TTS in voice mode, quick-reply chips, scroll).
function showClearContextPrompt() {
  var prompt = 'Clear agent context? This cannot be undone.';
  if (voiceMode) {
    addAgentMessage(prompt, null, 'voice lmk', Date.now());
    speakVerbalReply(prompt, clearQuickReplies);
  } else {
    addAgentMessage(prompt, null, null, Date.now());
    enableInput(clearQuickReplies);
  }
}

// Handles the "clear context" confirmation flow. Returns true if the message
// was intercepted (caller must not forward it to the agent).
function maybeHandleClearContext(rawText, echoUserBubble) {
  var norm = normalizePhrase(rawText);
  var voiceClass = voiceMode ? 'voice' : null;
  if (!pendingClear) {
    if (norm !== clearContextPhrase) return false;
    pendingClear = true;
    if (echoUserBubble) addBubble(rawText, 'user', null, voiceClass);
    showClearContextPrompt();
    return true;
  }
  // Awaiting confirmation — accept case-insensitive "Yes" or "No" only.
  var isConfirm = norm === clearConfirmPhrase;
  var isCancel = norm === clearCancelPhrase;
  if (isConfirm) {
    pendingClear = false;
    freezeCurrentReplies(rawText);
    if (echoUserBubble) addBubble(rawText, 'user', null, voiceClass);
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'agent-chat-interrupt', text: '/clear' }, '*');
      firstMessageSent = false;
      writeFirstMessageSent(false);
      addAgentMessage('Clearing agent context...', null, null, Date.now());
    } else {
      addAgentMessage('Cannot clear context: parent frame not connected.', null, null, Date.now());
    }
    return true;
  }
  if (isCancel) {
    pendingClear = false;
    freezeCurrentReplies(rawText);
    if (echoUserBubble) addBubble(rawText, 'user', null, voiceClass);
    addAgentMessage('Clear context cancelled.', null, null, Date.now());
    return true;
  }
  // Anything else cancels pending confirm and falls through as a normal message.
  pendingClear = false;
  freezeCurrentReplies('');
  addAgentMessage('Clear context cancelled.', null, null, Date.now());
  return false;
}

function isClearCommand(text) {
  return text === clearBare || text === clearPrefix || text.indexOf(clearPrefix + ' ') === 0;
}

function isCompactCommand(text) {
  return text === compactBare || text === compactPrefix || text.indexOf(compactPrefix + ' ') === 0;
}

/** Either reset command. Both are claimed by the same route, and neither may be
    re-prefixed by the "conversation context only" tick. */
function isResetCommand(text) {
  return isClearCommand(text) || isCompactCommand(text);
}

/** The reset command a message starts with, as typed (`/clear`,
    `/clear-and-then`, `/compact`, `/compact-and-then`), or '' for an ordinary
    message. */
function resetCommandOf(text) {
  if (text === clearBare) return clearBare;
  if (text === compactBare) return compactBare;
  if (isClearCommand(text)) return clearPrefix;
  if (isCompactCommand(text)) return compactPrefix;
  return '';
}

/** What a reset message looks like on screen and in the log: the command as
    typed, then the words without their mic marker. The command stays — a log
    read months later should show that the agent was reset here, and with which
    of the two. Also the shape every user message is taken apart into for
    display, so a message with no command is just `rest`. */
function userMessageView(text) {
  text = text || '';
  var cmd = resetCommandOf(text);
  var rest = cmd ? clearInstruction(text) : text;
  var voice = rest.indexOf(VOICE_MARK) === 0;
  if (voice) rest = rest.slice(VOICE_MARK.length);
  var display = cmd ? (rest ? cmd + ' ' + rest : cmd) : rest;
  return { cmd: cmd, rest: rest, voice: voice, display: display };
}

/** What a `/clear …` or `/compact …` hands the agent afterwards — '' for a bare
    command, which records nothing and so produces no bubble to wait for. */
function clearInstruction(text) {
  var cmd = resetCommandOf(text);
  if (!cmd) return '';
  return text === cmd ? '' : text.slice(cmd.length + 1).trim();
}

// The text maybeHandleClearPrefix acts on. Normally that is what the user sent.
// With "conversation context only" ticked, an ordinary message is turned into
// `/clear <message>`, so every message wipes the agent and hands it the chat log
// to read back — no prefix to remember. Typed, spoken and tapped messages all
// come through here, so the tick means the same thing on all three.
//
// Three messages keep their ordinary meaning even then. An interrupt asks the
// agent to stop, and wiping it is not what that means — the caller decides,
// because a spoken interrupt may run on where a typed one may not. "clear
// context" and the yes/no answering it are a clear of their own, so re-routing
// them would answer a question that is no longer on screen. And a message
// already starting with `/clear` is passed through untouched, since prefixing
// it twice would leave the first `/clear` inside the instruction.
//
// And nothing is routed at all without an embedder. The reset is carried out by
// asking the surrounding page to type into the agent's terminal, so a chat
// opened on its own has no way to perform one — with the tick on by default,
// routing there would turn every message into an error and the chat would not
// work at all. A `/clear` typed by hand still says why it cannot: that is an
// answer to something the user deliberately did.
function clearRouteText(text, isInterrupt) {
  if (!getCtxOnly() || isResetCommand(text) || pendingClear || isInterrupt) return text;
  if (window.parent === window) return text;
  if (normalizePhrase(text) === clearContextPhrase) return text;
  return clearPrefix + ' ' + text;
}

// Handles a typed `/clear [instruction]`. Returns true if the message was
// intercepted (caller must not forward it as an ordinary chat message).
//
// The order below is load-bearing:
//
//   1. wipe the agent, 2. record the instruction, 3. point the agent at the file
//
// Wiping first stops an agent that is still running from consuming the
// instruction and then being erased mid-thought. Recording second puts the
// instruction in the chat log — history the resumed agent can read back — and
// on the queue for it to collect. Resuming third names the file for context and
// sends the agent to `check_messages` for the instruction itself; see
// typeClearResumeLine for why exactly one of the two carriers may be the
// instruction.
function maybeHandleClearPrefix(rawText, files) {
  var cmd = resetCommandOf(rawText);
  if (!cmd) return false;
  stopTyping();
  var isCompact = isCompactCommand(rawText);
  var instruction = clearInstruction(rawText);
  files = files || [];
  if (window.parent === window) {
    addBubble(rawText, 'user', null, voiceMode ? 'voice' : null);
    addAgentMessage('Cannot ' + (isCompact ? 'compact' : 'clear') + ' context: parent frame not connected.', null, null, Date.now());
    return true;
  }
  // The instruction, not the routed text: what the user chose is the chip whose
  // words these are, and a `/clear-and-then ` in front of them would match no
  // chip and freeze the chosen one along with the rest.
  freezeCurrentReplies(instruction || rawText);
  // What the terminal gets is the agent CLI's own command; the `-and-then`
  // half is ours.
  window.parent.postMessage({ type: 'agent-chat-interrupt', text: isCompact ? compactBare : clearBare }, '*');
  // A wipe leaves a fresh agent that has to be bootstrapped again; a summary
  // leaves the same one, so its bootstrap state stands.
  if (!isCompact) {
    firstMessageSent = false;
    writeFirstMessageSent(false);
  }
  if (isCompact) pendingCompactResume = true;
  else pendingClearResume = true;
  showLoading();
  setTimeout(function () {
    if (!activeWs || activeWs.readyState !== WebSocket.OPEN) {
      pendingClearResume = false;
      pendingCompactResume = false;
      // The instruction never left the browser, so its bubble comes back down
      // and the words go back in the box for the user to send again.
      restoreLastUnsent();
      addAgentMessage('Context ' + (isCompact ? 'compacted' : 'cleared') + ', but the chat connection dropped before the instruction was recorded — your message is back in the box. Type `check_messages` in the agent terminal to reconnect.', null, null, Date.now());
      enableInput();
      return;
    }
    // The command rides along so the server can put it on the record — the
    // bubble and the chat log show what was typed — while the agent is handed
    // the instruction alone.
    var msg = { type: 'clear', text: instruction, command: cmd };
    if (files.length > 0) msg.files = files;
    var tpl = getMsgStyle();
    if (tpl) msg.template = tpl;
    activeWs.send(JSON.stringify(msg));
  }, clearWipeSettleMs);
  return true;
}

// Types the line that brings the wiped agent back.
//
// The instruction is taken from `check_messages`, not from the file, even
// though the file also contains it. Two carriers means two answers: the queued
// copy carries the user's message-style template and the standard reply
// instructions (which is what makes the agent post the receipt-confirming
// send_progress), while the file copy is raw display text. An agent that
// answered from the file never confirmed receipt, so the un-acked spare copy
// came back on its next `check_messages` and it answered a second time — in a
// different style, which is how this was spotted. The file is context; the
// queue is the instruction. It is named as a fallback only for the case where
// the queue really is empty, which cannot double-answer.
//
// The filename is fetched now rather than cached at connect because
// set_chat_title renames the file mid-session. No `@` in the text: typing one
// into the agent CLI opens its file picker and the trailing Enter would pick an
// entry instead of submitting.
function typeClearResumeLine() {
  fetch('api/chatlog-path')
    .then(function (r) { return r.json(); })
    .catch(function () { return null; })
    .then(function (d) {
      var path = d && d.path ? d.path : '';
      if (!path) {
        addAgentMessage('Context cleared, but no chat log is being written — the agent resumes without the earlier conversation.', null, null, Date.now());
      }
      // `elided` is a shortened copy, absent on a server (or for a log) that
      // has none.
      var elided = path && d.elided ? d.elided : '';
      var text = elided
        ? 'resume ' + elided + ' - read the whole file for context; the full log is at ' + path + '. ' + chatNudgeText
        : path
        ? 'resume ' + path + ' - read the whole file for context. ' + chatNudgeText
        : chatNudgeText;
      window.parent.postMessage({ type: 'agent-chat-interrupt', text: text }, '*');
    });
}

// Brings the agent back after a `/compact`. Unlike a wipe there is nothing to
// re-read: the summary the agent kept is its context, and the instruction is
// waiting on the queue, so the ordinary wake-up line is the whole of it.
function typeCompactResumeLine() {
  window.parent.postMessage({ type: 'agent-chat-interrupt', text: chatNudgeText }, '*');
}

function handleSend() {
  // Mid-rename the file is about to move: the message would carry a dead path.
  if (stagedFiles.some(function(sf) { return sf.renaming; })) return;
  var text = chatInput.value.trim();
  var fileRefs = [];
  for (var i = 0; i < stagedFiles.length; i++) {
    if (stagedFiles[i].ref) fileRefs.push(stagedFiles[i].ref);
  }
  if (!text && fileRefs.length === 0) return;
  if (asideMode) {
    sendAside(text, fileRefs);
    return;
  }
  if (starterMode) {
    sendStarter(text, fileRefs);
    return;
  }
  acHide(); // a list left open would sit over the empty box after the send

  // Emptied before the message is submitted, not after: the pipeline draws the
  // words as a bubble immediately, so the box has nothing left to hold — and a
  // send that fails on the spot puts them back, which a later clear would wipe.
  // The box stays locked until the server confirms.
  chatInput.value = '';
  autoGrow();
  updateSendButton();

  submitUserMessage(text, 'typed', fileRefs);

  // The attachments went with the message, so their previews can go. Cleared
  // whichever route took the message: the reset route carries attachments too,
  // and leaving them staged would send them a second time with the next one.
  for (var j = 0; j < stagedFiles.length; j++) {
    if (stagedFiles[j].previewUrl) URL.revokeObjectURL(stagedFiles[j].previewUrl);
  }
  stagedFiles = [];
  renderStaging();
}

// Auto-grow textarea
function autoGrow() {
  fitInputHeight();
  scheduleDraftSave();
}

/** Size the box to its text, or to its placeholder when empty. Unlike
    autoGrow this never touches the saved draft, so it is safe to call before
    the draft is restored. */
function fitInputHeight() {
  chatInput.style.height = 'auto';
  var needed = chatInput.value ? chatInput.scrollHeight : Math.max(chatInput.scrollHeight, placeholderHeight());
  chatInput.style.height = Math.min(needed, 150) + 'px';
  chatInput.style.overflowY = needed > 150 ? 'auto' : 'hidden';
}

/** Height the placeholder needs once wrapped. Measured as real text in a
    hidden copy, because browsers need not count a placeholder in scrollHeight. */
function placeholderHeight() {
  var copy = chatInput.cloneNode(false);
  copy.removeAttribute('id');
  copy.removeAttribute('autofocus');
  copy.setAttribute('aria-hidden', 'true');
  copy.tabIndex = -1;
  var cs = getComputedStyle(chatInput);
  ['padding', 'border', 'fontFamily', 'fontSize', 'fontWeight', 'letterSpacing', 'lineHeight', 'boxSizing'].forEach(function (k) {
    copy.style[k] = cs[k];
  });
  copy.style.position = 'absolute';
  copy.style.visibility = 'hidden';
  copy.style.width = chatInput.offsetWidth + 'px';
  copy.style.height = '0';
  copy.style.minHeight = '0';
  copy.style.overflow = 'hidden';
  copy.value = chatInput.placeholder;
  chatInput.parentNode.appendChild(copy);
  var h = copy.scrollHeight;
  copy.remove();
  return h;
}

// A new width (first layout, screen rotation, a frame being shown) wraps the
// text differently. Height changes are our own, so they are ignored.
var fittedWidth = 0;
new ResizeObserver(function () {
  var w = chatInput.offsetWidth;
  if (!w || w === fittedWidth) return;
  fittedWidth = w;
  fitInputHeight();
}).observe(chatInput);

chatInput.addEventListener('input', autoGrow);

// --- Unsent draft, kept across reloads ---
//
// What is typed into the box is copied to localStorage, one copy per session,
// and put back when the page opens with an empty box: a reload, a crash or a
// reopened tab no longer loses an intricate prompt. Emptying the box (a send)
// deletes the copy at once, so sent words never come back. The copies of
// sessions abandoned mid-draft are pruned by age and count whenever a page
// opens. Every storage call is guarded: a private window may refuse them, and
// the chat must work the same without.

var DRAFT_PREFIX = 'agent-chat-draft:';
var DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
var DRAFT_MAX_COUNT = 20;
var DRAFT_SAVE_DELAY_MS = 300;
// swe-swe names each session; without it, the address tells sessions apart
// (each runs on its own port).
var draftKey = DRAFT_PREFIX + ((typeof SESSION_UUID === 'string' && SESSION_UUID) ? SESSION_UUID : location.host + location.pathname);
var draftSaveTimer = null;

/** Saving waits for typing to pause, and for the input listeners after this one
    (the paste repair) to finish; deleting happens at once, so a page closed
    right after a send cannot bring the sent words back. */
function scheduleDraftSave() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  if (!chatInput.value) {
    saveDraftNow();
    return;
  }
  draftSaveTimer = setTimeout(saveDraftNow, DRAFT_SAVE_DELAY_MS);
}

function saveDraftNow() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = null;
  if (asideMode) return; // the box holds a side question; the saved draft is this chat's
  try {
    if (chatInput.value) {
      localStorage.setItem(draftKey, JSON.stringify({ text: chatInput.value, t: Date.now() }));
    } else {
      localStorage.removeItem(draftKey);
    }
  } catch (e) { /* storage unavailable or full: the draft is simply not kept */ }
}

/** Drop copies older than DRAFT_MAX_AGE_MS, then all but the newest
    DRAFT_MAX_COUNT. Unreadable entries go too. */
function pruneDrafts() {
  try {
    var now = Date.now();
    var kept = [];
    for (var i = localStorage.length - 1; i >= 0; i--) {
      var key = localStorage.key(i);
      if (!key || key.indexOf(DRAFT_PREFIX) !== 0) continue;
      var d = null;
      try { d = JSON.parse(localStorage.getItem(key)); } catch (e) { /* removed below */ }
      if (!d || typeof d.text !== 'string' || typeof d.t !== 'number' || now - d.t > DRAFT_MAX_AGE_MS) {
        localStorage.removeItem(key);
      } else {
        kept.push({ key: key, t: d.t });
      }
    }
    kept.sort(function (a, b) { return b.t - a.t; });
    for (var j = DRAFT_MAX_COUNT; j < kept.length; j++) localStorage.removeItem(kept[j].key);
  } catch (e) { /* storage unavailable */ }
}

function restoreDraft() {
  pruneDrafts();
  if (chatInput.value) return; // never overwrite what is already there
  try {
    var d = JSON.parse(localStorage.getItem(draftKey));
    if (d && typeof d.text === 'string' && d.text) {
      chatInput.value = d.text;
      autoGrow();
      updateSendButton();
    }
  } catch (e) { /* nothing to restore */ }
}

// A pending save is written before the page goes away.
window.addEventListener('pagehide', function () {
  if (draftSaveTimer) saveDraftNow();
});

// --- Autocomplete ---

var acDropdown = document.getElementById('autocomplete-dropdown');
// AUTOCOMPLETE_TRIGGERS is an array of trigger characters (e.g. ["@", "/"]).
var acTriggersArr = (typeof AUTOCOMPLETE_TRIGGERS !== 'undefined') ? AUTOCOMPLETE_TRIGGERS : [];
// Build a Set for O(1) lookup.
var acTriggers = {};
for (var _i = 0; _i < acTriggersArr.length; _i++) { acTriggers[acTriggersArr[_i]] = true; }
// The reset commands are agent-chat's own, so a `/` at the very start of the
// box always offers them — ahead of the embedder's slash commands when it
// provides some, alone when it does not. A `/` anywhere else means whatever
// the embedder says it means, or nothing.
var acServerSlash = acTriggers['/'] === true;
acTriggers['/'] = true;
var acBuiltinSlash = [
  { v: 'clear-and-then', h: 'wipe the agent context, then hand it the rest as its instruction' },
  { v: 'compact-and-then', h: 'summarise the agent context, then hand it the rest as its instruction' },
  { v: 'clear', h: 'wipe the agent context' },
  { v: 'compact', h: 'summarise the agent context' }
];
function acBuiltinsFor(trigger, query) {
  if (trigger !== '/' || acTriggerPos !== 0) return [];
  // Matched on the name only: a command is picked by what it is called, and
  // the hints are sentences that would fuzzy-match almost anything and then
  // sit above the provider's ranked results.
  var q = (query || '').toLowerCase();
  return acBuiltinSlash.filter(function (o) { return acIsSubsequence(o.v, q); });
}
// Does the cache answer this query? The cached set was built for one trigger
// position class — start of box (built-ins included) or not — and a `/` typed
// elsewhere must not inherit the built-ins.
function acCacheCovers(trigger, query) {
  return acCache && acCache.query !== '' && acCache.trigger === trigger &&
    acCache.atStart === (acTriggerPos === 0) &&
    acCache.results.length > 0 && !acCache.hasMore && query.indexOf(acCache.query) === 0;
}
var acDebounceTimer = null;
var acActiveIndex = -1;   // currently highlighted option in dropdown
var acTriggerPos = -1;    // position of the trigger character in the textarea
var acTriggerChar = '';    // the trigger character that activated autocomplete
var acVisible = false;
// Cache: { type, query, results } — if new query starts with cached query,
// filter client-side instead of re-fetching.
var acCache = null;

// Find the nearest trigger character before the cursor, only if it's at position 0
// or preceded by whitespace.
function findTrigger(text, cursorPos) {
  for (var i = cursorPos - 1; i >= 0; i--) {
    var ch = text[i];
    if (ch === ' ' || ch === '\n' || ch === '\t') {
      return null; // hit whitespace before finding trigger
    }
    if (acTriggers[ch] !== undefined) {
      // Valid only at start of input or after whitespace
      if (i === 0 || /\s/.test(text[i - 1])) {
        return { char: ch, pos: i, query: text.substring(i + 1, cursorPos) };
      }
      continue;
    }
  }
  return null;
}

// Cursor position captured just before a paste lands, but only when an
// autocomplete trigger token was live there. -1 when the last input was not a
// paste into a trigger token.
var acPasteAnchor = -1;

chatInput.addEventListener('beforeinput', function (e) {
  if (!e || e.inputType !== 'insertFromPaste') { acPasteAnchor = -1; return; }
  acPasteAnchor = (chatInput.selectionStart === chatInput.selectionEnd &&
                   findTrigger(chatInput.value, chatInput.selectionStart) !== null)
    ? chatInput.selectionStart
    : -1;
});

// Second line of defence against iOS "smart paste". The paste handler takes
// over insertion when it can, but when the OS pastes without giving us a
// usable paste event it adds the separating space itself, at insertion time —
// it is never in the clipboard payload, so it can only be removed afterwards.
// Delete the whitespace run sitting at the pre-paste cursor, which is exactly
// where such a space lands.
function acRepairPastedSpace(e) {
  var anchor = acPasteAnchor;
  acPasteAnchor = -1;
  if (anchor < 0 || !e || e.inputType !== 'insertFromPaste') return;
  var value = chatInput.value;
  var i = anchor;
  while (i < value.length && (value[i] === ' ' || value[i] === '\t')) i++;
  if (i === anchor) return;      // no space was added — nothing to repair
  if (i >= value.length) return; // whitespace only; leave the user's text alone
  var cursor = chatInput.selectionStart;
  chatInput.value = value.slice(0, anchor) + value.slice(i);
  chatInput.selectionStart = chatInput.selectionEnd = Math.max(anchor, cursor - (i - anchor));
}

function acShowStatus(text) {
  acDropdown.innerHTML = '';
  var div = document.createElement('div');
  div.className = 'ac-status';
  div.textContent = text;
  acDropdown.appendChild(div);
  acActiveIndex = -1;
  acDropdown.classList.add('visible');
  acVisible = true;
}

function acShow(options, query) {
  acDropdown.innerHTML = '';
  if (options.length === 0) {
    acShowStatus('No results');
    return;
  }
  for (var i = 0; i < options.length; i++) {
    var opt = typeof options[i] === 'string' ? { v: options[i], h: '' } : options[i];
    var div = document.createElement('div');
    div.className = 'ac-option';
    div.dataset.index = i;
    div.dataset.value = opt.v;
    var hl = acHighlightCombined(opt.v, opt.h, query);
    div.innerHTML = hl.valueHtml;
    if (opt.h) {
      var hint = document.createElement('span');
      hint.className = 'ac-hint';
      hint.innerHTML = hl.hintHtml;
      div.appendChild(hint);
    }
    acDropdown.appendChild(div);
  }
  acActiveIndex = 0;
  acUpdateActive();
  acDropdown.classList.add('visible');
  acVisible = true;
}

function acHide() {
  acDropdown.classList.remove('visible');
  acDropdown.innerHTML = '';
  acVisible = false;
  acActiveIndex = -1;
  acTriggerPos = -1;
  acTriggerChar = '';
  acCache = null;
  acHistory = false;
  acDropdown.classList.remove('ac-history');
}

// --- Past messages in the same dropdown ---
//
// Ctrl+R anywhere in the box, Up with the cursor at the very start, or
// Backspace in an empty box lists what the user already sent in this chat,
// newest first. It is the `/` and `@` dropdown with an invisible trigger: the
// anchor is where the cursor was when it opened, whatever is typed from there
// filters the list, and picking one puts the message in place of that typed
// filter.
var acHistory = false;

// The user's own messages on the page, newest first, each listed once (at its
// most recent use). Read from the bubbles, which hold the text as it was sent.
function acHistoryItems() {
  var bubbles = document.querySelectorAll('.bubble.user[data-md]:not(.mate)');
  var seen = {};
  var out = [];
  for (var i = bubbles.length - 1; i >= 0; i--) {
    var text = bubbles[i].dataset.md;
    if (!text || !text.trim() || seen[text]) continue;
    seen[text] = true;
    out.push({ v: text, h: '' });
  }
  return out;
}

function acHistoryOpen() {
  acHide();
  acHistory = true;
  acTriggerPos = chatInput.selectionStart;
  acTriggerChar = '';
  acDropdown.classList.add('ac-history');
  acHistoryRender('');
}
// Known quirk, left alone: on iOS the caret of an empty box is drawn over the
// list when it opens, and not drawn after Backspace closes it, until the next
// keystroke. Not cured by re-placing the selection, by letting the Backspace
// through uncancelled, or by blur+focus (all tried on a real iPhone).

// Backspace with nothing typed since the list opened closes it again — the
// same key that opens it on a phone, which has no Escape.
function acHistoryAtAnchor() {
  return acHistory && acVisible && chatInput.selectionStart === acTriggerPos &&
    chatInput.selectionEnd === acTriggerPos;
}

// A tap anywhere outside the box and the list closes it too.
document.addEventListener('pointerdown', function (e) {
  if (!acHistory || !acVisible) return;
  if (e.target === chatInput || acDropdown.contains(e.target)) return;
  acHide();
});

// Filtered with the same matching as the other dropdowns, but ranked for
// recall: messages containing the typed text as-is come first, loose
// (letters-in-order) matches after, and recency decides within each group —
// the dropdown's usual shortest-first tiebreak would bury the long messages
// that are most worth recalling.
function acHistoryRender(query) {
  var all = acHistoryItems();
  if (all.length === 0) { acShowStatus('No messages sent yet'); return; }
  var q = query.toLowerCase();
  var exact = [], loose = [];
  for (var i = 0; i < all.length; i++) {
    if (!q || all[i].v.toLowerCase().indexOf(q) >= 0) exact.push(all[i]);
    else if (acFuzzyMatch(all[i], query)) loose.push(all[i]);
  }
  var list = exact.concat(loose);
  if (list.length === 0) { acShowStatus('No sent message matches'); return; }
  acShow(list, query);
}

function acUpdateActive() {
  var items = acDropdown.querySelectorAll('.ac-option');
  for (var i = 0; i < items.length; i++) {
    items[i].classList.toggle('active', i === acActiveIndex);
  }
  // Scroll active item into view
  if (items[acActiveIndex]) {
    items[acActiveIndex].scrollIntoView({ block: 'nearest' });
  }
}

function acSelect(value) {
  // Replace from trigger position through current cursor with chosen value.
  // When replace_trigger is set by the provider, omit the trigger character
  // (e.g. emoji shortcodes: `:heart:` → `❤️` instead of `:❤️`).
  var before = chatInput.value.substring(0, acTriggerPos);
  var after = chatInput.value.substring(chatInput.selectionStart);
  var prefix = (acCache && acCache.replaceTrigger) ? '' : acTriggerChar;
  chatInput.value = before + prefix + value + after;
  var newPos = before.length + prefix.length + value.length;
  chatInput.setSelectionRange(newPos, newPos);
  acHide();
  autoGrow();
  chatInput.focus();
}

// Fuzzy highlight: highlight characters from query that appear in option, preferring
// closest-together matches. Simple greedy left-to-right match.
function acHighlight(option, query) {
  if (!query) return escapeHTML(option);
  var result = '';
  var qi = 0;
  var lowerOption = option.toLowerCase();
  var lowerQuery = query.toLowerCase();
  for (var i = 0; i < option.length; i++) {
    if (qi < lowerQuery.length && lowerOption[i] === lowerQuery[qi]) {
      result += '<span class="ac-highlight">' + escapeHTML(option[i]) + '</span>';
      qi++;
    } else {
      result += escapeHTML(option[i]);
    }
  }
  return result;
}

// Highlight matched chars in EITHER the value or the hint, never split.
// Mirrors acFuzzyMatch's strict in-value-OR-in-hint match rule. Prefer the
// value side when value alone satisfies the query so the user's eye lands
// on a strong match first; otherwise highlight in the hint. Both halves
// are HTML-escaped per character (XSS-safe).
function acHighlightCombined(value, hint, query) {
  if (!query) {
    return { valueHtml: escapeHTML(value), hintHtml: escapeHTML(hint || '') };
  }
  var lq = query.toLowerCase();
  if (acIsSubsequence(value.toLowerCase(), lq)) {
    return { valueHtml: acHighlight(value, query), hintHtml: escapeHTML(hint || '') };
  }
  if (hint && acIsSubsequence(hint.toLowerCase(), lq)) {
    return { valueHtml: escapeHTML(value), hintHtml: acHighlight(hint, query) };
  }
  // Defensive: filter step should have removed non-matching items already.
  return { valueHtml: escapeHTML(value), hintHtml: escapeHTML(hint || '') };
}

function escapeHTML(s) {
  var div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

// escapeHTML is enough for text nodes; an attribute value also has to survive
// the quotes that delimit it.
function escapeAttr(s) {
  return escapeHTML(s).replace(/"/g, '&quot;');
}

// Normalize an autocomplete result to {v, h} format.
// Accepts either a plain string or an object with v and optional h.
function acNormalize(item) {
  if (typeof item === 'string') return { v: item, h: '' };
  return { v: item.v || '', h: item.h || '' };
}

// Normalize an array of results.
function acNormalizeAll(items) {
  return items.map(acNormalize);
}

// Check if option fuzzy-matches query (all query chars appear in order).
// Strict: the query must be a subsequence of the value, OR a subsequence of
// the hint — never split across both. Splitting causes confusing matches
// where you can't tell why a row was returned.
function acFuzzyMatch(option, query) {
  if (!query) return true;
  var v = typeof option === 'string' ? option : option.v;
  var h = (typeof option === 'string' ? '' : option.h) || '';
  var lq = query.toLowerCase();
  return acIsSubsequence(v.toLowerCase(), lq) ||
    (h !== '' && acIsSubsequence(h.toLowerCase(), lq));
}

// Returns true if every character of `query` appears in `text` in order,
// greedy left-to-right. Both inputs must already be lowercased.
function acIsSubsequence(text, query) {
  var qi = 0;
  for (var i = 0; i < text.length && qi < query.length; i++) {
    if (text[i] === query[qi]) qi++;
  }
  return qi === query.length;
}

// Mirrors server-side fuzzyMetrics in autocomplete.go. Returns
// {ok, longestRun, span} for a greedy left-to-right subsequence match
// of `query` in `s`. Both inputs assumed already lowercased.
function acFuzzyMetrics(s, query) {
  var qi = 0, first = -1, prevPos = -2, curRun = 0, longestRun = 0;
  for (var i = 0; i < s.length && qi < query.length; i++) {
    if (s.charCodeAt(i) === query.charCodeAt(qi)) {
      if (first < 0) first = i;
      curRun = (i === prevPos + 1) ? curRun + 1 : 1;
      if (curRun > longestRun) longestRun = curRun;
      prevPos = i;
      qi++;
    }
  }
  if (qi === query.length) {
    return { ok: true, longestRun: longestRun, span: prevPos - first + 1 };
  }
  return { ok: false, longestRun: 0, span: 0 };
}

// Mirrors server-side sortAutocomplete in autocomplete.go. Stable
// in-place sort by (tier desc, longestRun desc, span asc, length asc).
// Tiers:
//   5  value equals query
//   4  value has query as a prefix
//   3  value contains query as a contiguous substring
//   2  value fuzzy-matches (non-contiguous)
//   1  hint contains query as a contiguous substring
//   0  hint fuzzy-matches only
function acSortByQuery(items, query) {
  if (items.length < 2 || !query) return;
  var q = query.toLowerCase();
  var qLen = q.length;
  function score(it) {
    var v = (typeof it === 'string') ? it : (it.v || '');
    var h = (typeof it === 'string') ? '' : (it.h || '');
    var lv = v.toLowerCase();
    var length = v.length;
    if (lv === q)              return [5, qLen, qLen, length];
    if (lv.indexOf(q) === 0)   return [4, qLen, qLen, length];
    if (lv.indexOf(q) >= 0)    return [3, qLen, qLen, length];
    var mv = acFuzzyMetrics(lv, q);
    if (mv.ok)                 return [2, mv.longestRun, mv.span, length];
    if (h === '')              return [0, 0, 0, length];
    var lh = h.toLowerCase();
    if (lh.indexOf(q) >= 0)    return [1, qLen, qLen, length];
    var mh = acFuzzyMetrics(lh, q);
    if (mh.ok)                 return [0, mh.longestRun, mh.span, length];
    return [0, 0, 0, length];
  }
  // Decorate-sort-undecorate so score() runs O(n) not O(n log n).
  var decorated = items.map(function(it, i) { return { it: it, s: score(it), i: i }; });
  decorated.sort(function(a, b) {
    if (a.s[0] !== b.s[0]) return b.s[0] - a.s[0]; // tier desc
    if (a.s[1] !== b.s[1]) return b.s[1] - a.s[1]; // longestRun desc
    if (a.s[2] !== b.s[2]) return a.s[2] - b.s[2]; // span asc
    if (a.s[3] !== b.s[3]) return a.s[3] - b.s[3]; // length asc
    return a.i - b.i;                              // stable
  });
  for (var i = 0; i < decorated.length; i++) items[i] = decorated[i].it;
}

function acFetch(trigger, query) {
  // Check cache: if query extends the cached query, filter client-side.
  // Skip cache if the cached results were empty, if the server indicated
  // there are more results beyond the returned set (has_more), or if the
  // cached query is empty. An empty-query cache is returned in
  // provider/discovery order (server-side sortAutocomplete only runs for
  // non-empty queries), so filtering it client-side would preserve that
  // unranked order. Forcing a real fetch on the first keystroke after the
  // trigger seeds the cache with a properly-ranked result set.
  if (acCacheCovers(trigger, query)) {
    var filtered = acCache.results.filter(function(opt) {
      return acFuzzyMatch(opt, query);
    });
    // Re-rank for the extended query. Even though the cache was seeded
    // in ranked order for acCache.query, that order was computed against
    // a shorter query — extending it can change tier and tiebreakers.
    acSortByQuery(filtered, query);
    // Only short-circuit when the cache actually yields matches. If filtering
    // empties the set, fall through to the server fetch so the provider's
    // informative status (e.g. "No emoji matching X") is shown instead of a
    // bare "No results" — the cache path otherwise never echoes the query.
    if (filtered.length > 0) {
      if (acTriggerPos >= 0) {
        acShow(filtered, query);
      }
      return;
    }
  }

  if (starterMode && STARTER_HOST_TRIGGERS.indexOf(trigger) >= 0) {
    starterComplete(trigger, query);
    return;
  }

  var builtins = acBuiltinsFor(trigger, query);
  if (trigger === '/' && !acServerSlash) {
    // Nobody to ask: the built-ins are the whole list.
    acCache = { trigger: trigger, query: query, results: builtins, hasMore: false, replaceTrigger: false, atStart: acTriggerPos === 0 };
    if (acVisible || acTriggerPos >= 0) acShow(builtins, query);
    return;
  }

  acShowStatus('Loading\u2026');

  fetch('autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trigger: trigger, query: query })
  }).then(function(r) {
      if (!r.ok) return r.text().then(function(t) { throw new Error(t || ('HTTP ' + r.status)); });
      return r.json();
    })
    .then(function(data) {
      // Support structured {results, info} or plain array.
      var raw = Array.isArray(data) ? data : (data.results || []);
      var options = builtins.concat(acNormalizeAll(raw));
      var info = (!Array.isArray(data) && data.info) ? data.info : '';
      var hasMore = (!Array.isArray(data) && data.has_more) ? true : false;
      var replaceTrigger = (!Array.isArray(data) && data.replace_trigger) ? true : false;
      // Cache the full result set for client-side filtering.
      acCache = { trigger: trigger, query: query, results: options, hasMore: hasMore, replaceTrigger: replaceTrigger, atStart: acTriggerPos === 0 };
      // Only show if we're still in the same trigger context
      if (acVisible || acTriggerPos >= 0) {
        if (options.length === 0 && info) {
          acShowStatus(info);
        } else {
          acShow(options, query);
        }
      }
    })
    .catch(function(err) {
      if (acVisible || acTriggerPos >= 0) {
        // The built-ins need no provider, so a failing one still leaves them.
        if (builtins.length > 0) acShow(builtins, query);
        else acShowStatus('Error: ' + (err.message || 'failed to load'));
      }
    });
}

// Some phone keyboards report Backspace only as the edit it asks for, with no
// usable key name on keydown. The keydown route above cancels the edit, so
// this only runs for those.
chatInput.addEventListener('beforeinput', function (e) {
  if (!e || e.inputType !== 'deleteContentBackward') return;
  if (acHistoryAtAnchor()) { e.preventDefault(); acHide(); return; }
  if (!acVisible && chatInput.value === '') acHistoryOpen();
});

chatInput.addEventListener('input', function (e) {
  if (acHistory) {
    var hc = chatInput.selectionStart;
    if (hc < acTriggerPos) { acHide(); return; } // deleted back past the anchor
    acHistoryRender(chatInput.value.substring(acTriggerPos, hc));
    return;
  }
  if (Object.keys(acTriggers).length === 0) return;
  acRepairPastedSpace(e);

  var cursorPos = chatInput.selectionStart;
  var text = chatInput.value;
  var trigger = findTrigger(text, cursorPos);

  if (!trigger || (trigger.char === '/' && !acServerSlash && trigger.pos !== 0)) {
    acHide();
    return;
  }

  acTriggerPos = trigger.pos;
  acTriggerChar = trigger.char;

  // No debounce needed for cache hits (client-side filtering is instant), nor
  // for the built-ins when there is no provider to wait on.
  var triggerCh = trigger.char;
  if (acCacheCovers(triggerCh, trigger.query) || (triggerCh === '/' && !acServerSlash)) {
    acFetch(triggerCh, trigger.query);
    return;
  }

  acShowStatus('Loading\u2026');
  clearTimeout(acDebounceTimer);
  acDebounceTimer = setTimeout(function () {
    acFetch(triggerCh, trigger.query);
  }, 200);
});

// Click on dropdown option
acDropdown.addEventListener('mousedown', function (e) {
  e.preventDefault(); // prevent blur
  var option = e.target.closest('.ac-option');
  if (option) {
    acSelect(option.dataset.value);
  }
});

// Ctrl/Cmd+Enter always sends, on every platform (incl. hardware keyboards on mobile)
// Desktop: plain Enter sends too; Shift+Enter / Alt+Enter insert a newline
// Mobile/touch: plain Enter inserts a newline (send button only)
var isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || ('ontouchstart' in window && window.innerWidth < 768);

chatInput.addEventListener('keydown', function (e) {
  if (!e.isComposing) {
    if (e.key === 'Backspace' && acHistoryAtAnchor()) {
      e.preventDefault();
      acHide();
      return;
    }
    // Ctrl+R: open the past-messages list; again, step to the next (older) one.
    // Only Ctrl — Cmd+R on a Mac stays the browser's reload.
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      var opts = acDropdown.querySelectorAll('.ac-option');
      if (acHistory && acVisible && opts.length > 0) {
        acActiveIndex = (acActiveIndex + 1) % opts.length;
        acUpdateActive();
      } else {
        acHistoryOpen();
      }
      return;
    }
    // Up with the cursor at the very start of the box (nothing selected).
    if (!acVisible && e.key === 'ArrowUp' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
        chatInput.selectionStart === 0 && chatInput.selectionEnd === 0) {
      e.preventDefault();
      acHistoryOpen();
      return;
    }
    // Backspace in an empty box — the phone route, where there is no Ctrl or
    // Up. Empty only: a phone tap often leaves the cursor at the start of a
    // draft, and a stray Backspace there must not cover it. A held key's
    // repeats are ignored so clearing a draft does not run on into the list.
    if (!acVisible && e.key === 'Backspace' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey &&
        chatInput.value === '') {
      e.preventDefault();
      acHistoryOpen();
      return;
    }
  }
  // Autocomplete keyboard navigation
  if (acVisible) {
    var items = acDropdown.querySelectorAll('.ac-option');
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      acActiveIndex = (acActiveIndex + 1) % items.length;
      acUpdateActive();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      acActiveIndex = (acActiveIndex - 1 + items.length) % items.length;
      acUpdateActive();
      return;
    }
    // A past-messages filter that matched nothing is just text: Enter sends it.
    if (e.key === 'Enter' && acHistory && !items[acActiveIndex]) {
      acHide();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      // A bare `/clear` still has the `/` trigger live (it dies on the first
      // space), so the dropdown would otherwise eat the Enter that submits it —
      // silently, since a status-only dropdown has nothing to select either.
      if (e.key === 'Enter' && isResetCommand(chatInput.value.trim())) {
        acHide();
        handleSend();
        return;
      }
      if (items[acActiveIndex]) {
        acSelect(items[acActiveIndex].dataset.value);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      acHide();
      return;
    }
  }

  if (e.key !== 'Enter') return;
  if (e.metaKey || e.ctrlKey) { e.preventDefault(); handleSend(); return; } // Ctrl/Cmd+Enter always sends
  if (isMobile) return; // on mobile, plain Enter inserts a newline (default behavior)
  if (e.shiftKey || e.altKey) return; // Shift/Alt+Enter inserts a newline on desktop
  e.preventDefault();
  handleSend();
});

sendBtn.addEventListener('click', handleSend);

// Quick-reply chips
quickReplies.addEventListener('click', function (e) {
  var chip = e.target.closest('.chip');
  if (!chip || chip.disabled) return;
  if (chipLongPressFired) { chipLongPressFired = false; return; } // long-press already appended

  var message = chip.dataset.message || '';
  if (!message) return;
  if (e.shiftKey || e.metaKey || e.ctrlKey) {
    appendChipToInput(message);
    return;
  }
  submitUserMessage(message, 'chip');
});

// Shift/Cmd/Ctrl-click on a chip adds its text to the box instead of sending,
// so it can be edited or combined first. The chips stay up.
// Inserted as an edit (insertAtCursor), so Ctrl/Cmd+Z takes it back out.
function appendChipToInput(text) {
  var cur = chatInput.value;
  var sep = (cur && !/\s$/.test(cur)) ? ' ' : '';
  chatInput.focus();
  chatInput.setSelectionRange(cur.length, cur.length);
  insertAtCursor(sep + text);
  autoGrow();
}

// While a modifier is held, chips end in "…" (the old menu convention for
// "asks for more before acting"): a click will not send.
function setChipAppendMode(on) {
  document.body.classList.toggle('chip-append', on);
}
function isChipModifier(e) { return e.shiftKey || e.metaKey || e.ctrlKey; }
document.addEventListener('keydown', function (e) { setChipAppendMode(isChipModifier(e)); });
document.addEventListener('keyup', function (e) { setChipAppendMode(isChipModifier(e)); });
window.addEventListener('blur', function () { setChipAppendMode(false); });
quickReplies.addEventListener('mousemove', function (e) { setChipAppendMode(isChipModifier(e)); });

// Touch has no modifier keys: a long-press on a chip appends it instead. The
// chip shows the same "…" while held, so the user sees it is about to append.
var CHIP_LONG_PRESS_MS = 500;
var chipLongPressTimer = null;
var chipLongPressFired = false;
var chipPressStart = null;
function cancelChipLongPress() {
  if (chipLongPressTimer) clearTimeout(chipLongPressTimer);
  chipLongPressTimer = null;
  var held = quickReplies.querySelector('.chip.chip-holding');
  if (held) held.classList.remove('chip-holding');
}
quickReplies.addEventListener('pointerdown', function (e) {
  if (e.pointerType === 'mouse') return;
  var chip = e.target.closest('.chip');
  if (!chip || chip.disabled) return;
  cancelChipLongPress();
  chipLongPressFired = false;
  chipPressStart = { x: e.clientX, y: e.clientY };
  chip.classList.add('chip-holding');
  chipLongPressTimer = setTimeout(function () {
    chipLongPressTimer = null;
    chip.classList.remove('chip-holding');
    chipLongPressFired = true;
    appendChipToInput(chip.dataset.message || chip.textContent);
    if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
  }, CHIP_LONG_PRESS_MS);
});
quickReplies.addEventListener('pointermove', function (e) {
  if (!chipLongPressTimer || !chipPressStart) return;
  if (Math.abs(e.clientX - chipPressStart.x) > 10 || Math.abs(e.clientY - chipPressStart.y) > 10) {
    cancelChipLongPress(); // a scroll, not a press
  }
});
quickReplies.addEventListener('pointerup', cancelChipLongPress);
quickReplies.addEventListener('pointercancel', function () {
  cancelChipLongPress();
  chipLongPressFired = false;
});
// Stop the long-press menu (Android) from opening over the chip.
quickReplies.addEventListener('contextmenu', function (e) {
  if (e.target.closest('.chip')) e.preventDefault();
});

// --- Voice mode ---

function playBeep(freq, duration, onDone) {
  var ctx = new (window.AudioContext || window.webkitAudioContext)();
  var osc = ctx.createOscillator();
  var gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.frequency.value = freq;
  gain.gain.value = 0.15;
  osc.onended = onDone;
  osc.start();
  osc.stop(ctx.currentTime + duration);
}

// Cookies, not localStorage: each session has its own port, so only a cookie
// follows the user to the next one (see "Message style settings").
var VOICE_COOKIE = 'agent-chat-voice';
var RATE_COOKIE = 'agent-chat-speech-rate';

function populateVoices() {
  var voices = speechSynthesis.getVoices();
  voiceSelect.innerHTML = '';
  // localStorage is where the voice was kept up to 0.30.0.
  var savedName = getCookie(VOICE_COOKIE) || localStorage.getItem('tts-voice');
  var savedIndex = -1;
  for (var i = 0; i < voices.length; i++) {
    var opt = document.createElement('option');
    opt.value = i;
    opt.textContent = voices[i].name + ' (' + voices[i].lang + ')';
    voiceSelect.appendChild(opt);
    if (savedName && voices[i].name === savedName) {
      savedIndex = i;
    }
  }
  if (savedIndex >= 0) {
    voiceSelect.value = savedIndex;
    selectedVoice = voices[savedIndex];
  } else if (voices.length > 0 && !selectedVoice) {
    selectedVoice = voices[0];
  }
}

if (typeof speechSynthesis !== 'undefined') {
  speechSynthesis.onvoiceschanged = populateVoices;
  populateVoices();
}

voiceSelect.addEventListener('change', function() {
  var voices = speechSynthesis.getVoices();
  var idx = parseInt(voiceSelect.value);
  if (voices[idx]) {
    selectedVoice = voices[idx];
    writeSettingCookie(VOICE_COOKIE, selectedVoice.name);
    previewSpeech(selectedVoice.name + ', OK');
  }
});

var SPEECH_RATES = [0.75, 1, 1.12, 1.25, 1.5, 2];
SPEECH_RATES.forEach(function(rate) {
  var opt = document.createElement('option');
  opt.value = String(rate);
  opt.textContent = rate + 'x';
  rateSelect.appendChild(opt);
});
function loadSpeechRate() {
  var saved = parseFloat(getCookie(RATE_COOKIE));
  if (SPEECH_RATES.indexOf(saved) >= 0) speechRate = saved;
  rateSelect.value = String(speechRate);
}
loadSpeechRate();
rateSelect.addEventListener('change', function() {
  speechRate = parseFloat(rateSelect.value);
  writeSettingCookie(RATE_COOKIE, String(speechRate));
  previewSpeech('This is the new speed');
});

/** Let the user hear a new voice or speed. A message being read is its own
    preview: the change applies from its next sentence. */
function previewSpeech(words) {
  if (isSpeaking || typeof speechSynthesis === 'undefined') return;
  speechSynthesis.cancel();
  var preview = new SpeechSynthesisUtterance(words);
  if (selectedVoice) preview.voice = selectedVoice;
  preview.rate = speechRate;
  speechSynthesis.speak(preview);
}

// --- Message style settings ---
// A per-browser template that wraps every message before the agent sees it.
// Sent as `template` on each message. The server applies it (FormatMessages)
// so the displayed chat bubble stays as raw text.
//
// Stored in a cookie, not localStorage: every session gets its own port, and
// localStorage is scoped per origin (scheme + host + PORT), so a localStorage
// value would silently reset on the next session. Cookies ignore the port, so
// one setting follows the user across sessions on the same host — the same
// reason the theme toggle uses a cookie. An empty cookie means "explicitly
// off"; the textarea's maxlength keeps any template well inside the ~4KB
// cookie limit.
//
// The message always lands at the bottom, below the template, so a style is
// just a list of instructions — which is what lets several of them combine.

var MSG_STYLE_COOKIE = 'agent-chat-msg-style';
var msgStylePresets = {
  concise: 'Reply as concisely as possible: short sentences, no preamble, no recap. Get straight to the point.',
  nontechnical: 'Explain in plain, non-technical language a non-engineer can follow. Avoid jargon; if a technical term is unavoidable, define it in one short phrase. Don\'t use analogies.',
  direct: 'Be direct. Lead with the answer or recommendation, then the reason. Skip hedging and filler.',
  adhd: 'Reply for a reader with ADHD: lead with the next action, number multi-step work, restate progress ("step 3 of 5 done"), suppress tangents (finish one thing, then offer the next as a separate question), and cut all preamble, recap, and closers.'
};

// What a browser that has never touched the panel starts with. Tapping "Off"
// writes an empty cookie, which is a real answer — no cookie at all is not.
var MSG_STYLE_DEFAULTS = ['nontechnical', 'adhd'];

function defaultMsgStyle() {
  return MSG_STYLE_DEFAULTS.map(function (k) { return msgStylePresets[k]; }).join('\n\n');
}

function getMsgStyle() {
  var raw = getCookie(MSG_STYLE_COOKIE);
  if (raw === null) return defaultMsgStyle();
  return raw.trim();
}

function setMsgStyle(v) {
  writeSettingCookie(MSG_STYLE_COOKIE, (v || '').trim());
}

// --- Conversation context only ---
// Ticked, every message takes the `/clear …` route: the agent is wiped, the
// message is recorded, and the resumed agent reads the chat log back.
//
// Off until switched on. Measured over ten turns of one session it held the
// context flat at ~40k while the same work unbroken climbed past 335k, but
// wiping the agent on every message is a big enough change to ask for rather
// than inherit.
//
// The answer belongs to the chat, not to the browser: unlike the message style,
// this is not how you want to be talked to, it is how this one conversation is
// run — a long investigation wants its context kept, the next chat may not. The
// server holds it (inlined as CTX_ONLY_SESSION), so a reload and a second tab
// on the same chat agree, and a different chat is untouched.
//
// The cookie stays, demoted: it is the seed a chat that has never been answered
// opens with, so switching on in one chat still carries into the next one you
// start. Three answers, first one that exists wins:
//
//   1. this chat's own answer     CTX_ONLY_SESSION ('1' | '0' | '')
//   2. the browser's last choice  cookie ('1' | '0' | absent)
//   3. the session's flag         CTX_ONLY_DEFAULT (-conversation-context-only)
//
// Which is why both stores are tri-state: "off" and "never answered" pick
// different fallbacks, so neither may be stored as an empty string.

var CTX_ONLY_COOKIE = 'agent-chat-ctx-only';

// This chat's answer, '1' | '0' | '' for unanswered. Seeded from the page and
// updated locally on every tick, so the box is right even if the POST that
// records it server-side never lands.
var ctxOnlySession = typeof CTX_ONLY_SESSION === 'string' ? CTX_ONLY_SESSION : '';

/** No inlined answer means an older server, which predates the setting; the
    current default is the right guess for it. */
function ctxOnlyDefault() {
  return typeof CTX_ONLY_DEFAULT !== 'undefined' && CTX_ONLY_DEFAULT === true;
}

function getCtxOnly() {
  if (ctxOnlySession === '1' || ctxOnlySession === '0') return ctxOnlySession === '1';
  var raw = getCookie(CTX_ONLY_COOKIE);
  if (raw !== '1' && raw !== '0') return ctxOnlyDefault();
  return raw === '1';
}

function setCtxOnly(on) {
  ctxOnlySession = on ? '1' : '0';
  // Also the seed for the next chat started in this browser — the setting still
  // travels forward, it just stops reaching back into chats already running.
  writeSettingCookie(CTX_ONLY_COOKIE, on ? '1' : '0');
  // Best effort: an older server has no such route, and the cookie alone then
  // behaves exactly as it did before this became per-chat.
  try {
    fetch('api/ctx-only', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ on: on })
    }).catch(function () { /* offline or old server — cookie carries it */ });
  } catch (e) { /* no fetch — same fallback */ }
}

// --- Saved custom styles ---
// Edited text is lost the moment another preset pill is tapped, so a style
// worth keeping gets a name and its own pill. Saved as one JSON cookie
// ([{n: name, t: template}]) so it travels between sessions like the active
// style does. Bounded by MSG_STYLES_MAX so the cookie stays under ~4KB.

var MSG_STYLES_COOKIE = 'agent-chat-msg-styles';
var MSG_STYLES_MAX = 3500;

function getSavedStyles() {
  var raw = getCookie(MSG_STYLES_COOKIE);
  if (!raw) return [];
  try {
    var list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter(function (s) { return s && s.n && s.t; });
  } catch (e) { return []; }
}

/** Returns false when the styles don't fit in a cookie; nothing is saved then. */
function putSavedStyles(list) {
  var json = JSON.stringify(list);
  if (encodeURIComponent(json).length > MSG_STYLES_MAX) return false;
  return writeSettingCookie(MSG_STYLES_COOKIE, json);
}

/** Save under `name`, replacing any style already using that name. */
function saveStyle(name, text) {
  var kept = getSavedStyles().filter(function (s) { return s.n !== name; });
  kept.push({ n: name, t: text });
  return putSavedStyles(kept);
}

function deleteStyle(name) {
  putSavedStyles(getSavedStyles().filter(function (s) { return s.n !== name; }));
}

var btnSettings = document.getElementById('btn-settings');
var settingsPanel = document.getElementById('settings-panel');
var settingsPresets = document.getElementById('settings-presets');
var msgStyleInput = document.getElementById('msg-style-input');
var settingsStatus = document.getElementById('settings-status');
var btnSettingsDone = document.getElementById('btn-settings-done');
var btnStyleSave = document.getElementById('btn-style-save');
var styleSaveRow = document.getElementById('style-save-row');
var styleSaveName = document.getElementById('style-save-name');
var btnStyleSaveConfirm = document.getElementById('btn-style-save-confirm');
var btnStyleSaveCancel = document.getElementById('btn-style-save-cancel');
var settingsActions = document.querySelector('.settings-actions');
var pillUnsaved = document.getElementById('preset-unsaved');
var ctxOnlyInput = document.getElementById('ctx-only-input');
var dingInput = document.getElementById('ding-input');

if (dingInput) {
  dingInput.addEventListener('change', function () {
    setDing(dingInput.checked);
    dingInput.checked = getDing();
    // Switching it on plays the tone once: a sound setting you cannot hear
    // while choosing it is a setting you have to test by waiting for a run.
    if (dingInput.checked) playDing();
  });
}

if (ctxOnlyInput) {
  ctxOnlyInput.addEventListener('change', function () {
    setCtxOnly(ctxOnlyInput.checked);
    // The box follows what was actually stored. Now that the answer is held in
    // memory for this chat, a cookie the browser refused (privacy mode) no
    // longer costs the tick — it only costs the seed for the next chat.
    ctxOnlyInput.checked = getCtxOnly();
    syncCtxOnlySendBtn();
  });
}

/** Ringed Send button while "conversation context only" is on. The setting
    wipes the agent on every message, which is invisible from the composer
    unless the button that does it says so — and it has to survive both button
    colours (blue idle, amber agent-busy), so it rides as its own class. */
function syncCtxOnlySendBtn() {
  if (!sendBtn) return;
  sendBtn.classList.toggle('ctx-only', getCtxOnly());
}

syncCtxOnlySendBtn();

/** Rebuild the saved-style pills, keeping them ahead of the "Custom" pill. */
function renderSavedStyles() {
  if (!settingsPresets) return;
  var existing = settingsPresets.querySelectorAll('.preset-btn.custom');
  for (var i = 0; i < existing.length; i++) existing[i].remove();
  var last = pillUnsaved; // saved styles sit after the built-ins, before "Custom"
  getSavedStyles().forEach(function (s) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-btn custom';
    btn.setAttribute('aria-pressed', 'false');
    btn.dataset.custom = s.n;
    btn.appendChild(document.createTextNode(s.n));
    var del = document.createElement('span');
    del.className = 'preset-del';
    del.dataset.del = s.n;
    del.title = 'Delete "' + s.n + '"';
    del.textContent = '×';
    btn.appendChild(del);
    settingsPresets.insertBefore(btn, last);
  });
}

/** The template a pill stands for, so a pill can be matched to the live text.
    The "Custom" pill stands for no template, which is how it is told apart from
    the checkable pills. */
function pillTemplate(btn) {
  if (btn.dataset.custom) {
    var saved = getSavedStyles().filter(function (s) { return s.n === btn.dataset.custom; })[0];
    return saved ? saved.t.trim() : null;
  }
  var key = btn.dataset.preset;
  return key ? ((msgStylePresets[key] || '').trim() || null) : null;
}

/** The pills that can be checked, in the order they are shown — built-ins,
    then saved styles. Display order is also the order they appear in the text. */
function checkablePills() {
  if (!settingsPresets) return [];
  var out = [];
  var pills = settingsPresets.querySelectorAll('.preset-btn');
  for (var i = 0; i < pills.length; i++) {
    var tmpl = pillTemplate(pills[i]);
    if (tmpl) out.push({ btn: pills[i], tmpl: tmpl });
  }
  return out;
}

// Templates written before the message moved to the bottom carry a {{message}}
// marker; drop it rather than leave it loose in the user's own words.
var MSG_STYLE_LEGACY_MARK = /\{\{message\}\}/g;

/** Which pills the text is built from, plus whatever text belongs to none.
    A pill is checked when its words appear verbatim in the box, so hand-edited
    text still lights up the pills it contains. Longest template first, so a
    saved style that spans a preset's words claims them once, not twice. */
function parseStyle(text) {
  var rest = String(text || '').replace(MSG_STYLE_LEGACY_MARK, '');
  var hit = [];
  checkablePills().slice().sort(function (a, b) { return b.tmpl.length - a.tmpl.length; })
    .forEach(function (p) {
      var at = rest.indexOf(p.tmpl);
      if (at < 0) return;
      hit.push(p.btn);
      rest = rest.slice(0, at) + rest.slice(at + p.tmpl.length);
    });
  var ordered = checkablePills().filter(function (p) { return hit.indexOf(p.btn) >= 0; });
  return {
    checked: ordered.map(function (p) { return p.btn; }),
    rest: rest.replace(/\n{3,}/g, '\n\n').trim()
  };
}

/** Rebuild the template: checked pills in pill order, then the words matching
    no pill, collated at the bottom. The message itself follows below. */
function composeStyle(checked, rest) {
  var parts = [];
  checkablePills().forEach(function (p) {
    if (checked.indexOf(p.btn) >= 0) parts.push(p.tmpl);
  });
  if (rest) parts.push(rest);
  return parts.join('\n\n');
}

function applyStyleText(text) {
  msgStyleInput.value = text;
  setMsgStyle(text);
  updateSettingsStatus();
}

// What the Custom pill last took out of the box, so tapping it again puts the
// same words back. Unticking any other pill is undone the same way — by tapping
// it again — and the Custom pill has no saved copy to fall back on.
var stashedRest = '';

/** Fill every pill the text contains. Words belonging to no pill are the
    "Custom" pill, which appears only then; "Save as…" gives them a name. */
function refreshPills() {
  if (!settingsPresets) return { checked: [], rest: '' };
  var text = getMsgStyle();
  var sel = parseStyle(text);
  var pills = settingsPresets.querySelectorAll('.preset-btn');
  for (var i = 0; i < pills.length; i++) {
    var pill = pills[i];
    var on = pill === pillUnsaved ? !!sel.rest : sel.checked.indexOf(pill) >= 0;
    pill.classList.toggle('selected', on);
    if (pill.hasAttribute('aria-pressed')) {
      pill.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  // The pill stays put while its words are stashed — it is what puts them back.
  if (pillUnsaved) pillUnsaved.hidden = !sel.rest && !stashedRest;
  return sel;
}

function updateSettingsStatus(note) {
  if (!settingsStatus) return;
  var active = getMsgStyle();
  var naming = styleSaveRow && !styleSaveRow.hidden;
  var sel = refreshPills();
  // The pills already show what is on; a second line of status text only
  // squeezed the buttons next to it. Speak up for naming and for errors only.
  settingsStatus.textContent = note || (naming ? 'Name it, then tap Save' : '');
  if (btnSettings) btnSettings.classList.toggle('active', !!active);
  // "Save as…" only ever names the Custom pill: anything else already has a
  // pill to tap, so there is nothing to keep.
  if (btnStyleSave) {
    btnStyleSave.disabled = !sel.rest;
    btnStyleSave.classList.toggle('attention', !!sel.rest);
  }
  // While naming, "Save as…"/"Done" would compete with "Save"/"Cancel".
  if (settingsActions) settingsActions.hidden = !!naming;
}

function openSettings() {
  if (!settingsPanel) return;
  msgStyleInput.value = getMsgStyle();
  if (ctxOnlyInput) ctxOnlyInput.checked = getCtxOnly();
  if (dingInput) dingInput.checked = getDing();
  renderSavedStyles();
  hideSaveRow();
  settingsPanel.hidden = false;
  updateSettingsStatus();
  msgStyleInput.focus();
}

function closeSettings() {
  hideSaveRow();
  if (settingsPanel) settingsPanel.hidden = true;
}

function hideSaveRow() {
  if (!styleSaveRow || styleSaveRow.hidden) return;
  styleSaveRow.hidden = true;
  updateSettingsStatus();
}

if (btnSettings) {
  btnSettings.addEventListener('click', function () {
    if (settingsPanel.hidden) openSettings(); else closeSettings();
  });
}

// --- What's new ---
// The newest release in the CHANGELOG built into this binary (WHATS_NEW_LATEST,
// inlined by the server) against the release this browser last opened the
// panel on. Kept in a cookie for the same reason as the message style: each
// session has its own port and localStorage is per port, so it would forget
// on every new session; a cookie follows the user across them, iframe or not.
//
// A browser with no cookie yet is told nothing: the cookie is set quietly to
// the current release, so only releases that land after it light the dot.
var WHATS_NEW_COOKIE = 'agent-chat-seen-version';
var btnWhatsNew = document.getElementById('btn-whats-new');
var whatsNewDot = document.getElementById('whats-new-dot');
var whatsNewPanel = document.getElementById('whats-new-panel');
var whatsNewBody = document.getElementById('whats-new-body');
var whatsNewVersion = document.getElementById('whats-new-version');
var btnWhatsNewDone = document.getElementById('btn-whats-new-done');
var whatsNewLatest = typeof WHATS_NEW_LATEST !== 'undefined' ? WHATS_NEW_LATEST : '';
var whatsNewLoaded = false;

/** Compare dotted versions numerically: >0 when a is newer than b. A
    pre-release suffix ("1.2.0-rc1") is compared by its numeric parts only. */
function compareVersions(a, b) {
  var pa = String(a).split(/[.-]/), pb = String(b).split(/[.-]/);
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    var x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function syncWhatsNewDot() {
  if (!whatsNewDot) return;
  var seen = getCookie(WHATS_NEW_COOKIE);
  var unread = !!whatsNewLatest && !!seen && compareVersions(whatsNewLatest, seen) > 0;
  whatsNewDot.hidden = !unread;
  if (btnWhatsNew) btnWhatsNew.title = unread ? "What's new in agent-chat (unread)" : "What's new in agent-chat";
}

function markWhatsNewSeen() {
  if (whatsNewLatest) writeSettingCookie(WHATS_NEW_COOKIE, whatsNewLatest);
  syncWhatsNewDot();
}

function openWhatsNew() {
  if (!whatsNewPanel) return;
  if (settingsPanel && !settingsPanel.hidden) closeSettings();
  whatsNewPanel.hidden = false;
  btnWhatsNew.classList.add('active');
  if (whatsNewVersion) whatsNewVersion.textContent = whatsNewLatest ? 'v' + whatsNewLatest : '';
  markWhatsNewSeen();
  if (whatsNewLoaded) return;
  fetch('api/changelog').then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function (data) {
    whatsNewLoaded = true;
    whatsNewBody.innerHTML = data.markdown ? renderMarkdown(data.markdown) : 'No release notes in this build.';
  }).catch(function () {
    // An older server has no such route; the link below still works.
    whatsNewBody.textContent = 'Release notes are not available from this server.';
  });
}

function closeWhatsNew() {
  if (!whatsNewPanel) return;
  whatsNewPanel.hidden = true;
  if (btnWhatsNew) btnWhatsNew.classList.remove('active');
}

if (btnWhatsNew) {
  if (whatsNewLatest && !getCookie(WHATS_NEW_COOKIE)) writeSettingCookie(WHATS_NEW_COOKIE, whatsNewLatest);
  syncWhatsNewDot();
  btnWhatsNew.addEventListener('click', function () {
    if (whatsNewPanel.hidden) openWhatsNew(); else closeWhatsNew();
  });
  // Opening Settings puts the other panel away, so only one sits above the chat.
  if (btnSettings) btnSettings.addEventListener('click', closeWhatsNew);
}
if (btnWhatsNewDone) btnWhatsNewDone.addEventListener('click', closeWhatsNew);
if (msgStyleInput) {
  msgStyleInput.addEventListener('input', function () {
    setMsgStyle(msgStyleInput.value);
    updateSettingsStatus();
  });
}
if (settingsPanel) {
  settingsPanel.addEventListener('click', function (e) {
    var del = e.target.closest('.preset-del');
    if (del) {
      deleteStyle(del.dataset.del);
      renderSavedStyles();
      updateSettingsStatus();
      return;
    }
    var btn = e.target.closest('.preset-btn');
    if (!btn) return;
    var sel = parseStyle(getMsgStyle());
    if (btn === pillUnsaved) {
      // Ticks off the words no pill owns, and ticking it again brings them back.
      if (sel.rest) stashedRest = sel.rest;
      applyStyleText(composeStyle(sel.checked, sel.rest ? '' : stashedRest));
      hideSaveRow();
      msgStyleInput.focus();
      return;
    }
    var tmpl = pillTemplate(btn);
    if (!tmpl) return; // a saved style deleted mid-tap has nothing to add
    // Pills are checkboxes: tapping one adds or drops its words, leaving the
    // rest of the template — and the other pills — as they were. Untick them
    // all and the box is empty, which is how the styles are switched off.
    var checked = sel.checked.slice();
    var at = checked.indexOf(btn);
    if (at >= 0) checked.splice(at, 1); else checked.push(btn);
    applyStyleText(composeStyle(checked, sel.rest));
    hideSaveRow();
    msgStyleInput.focus();
  });
}

function openSaveRow() {
  if (!styleSaveRow || !parseStyle(getMsgStyle()).rest) return;
  // Typing a name already in use replaces that style, which is how an edited
  // style is updated — so start blank rather than guessing.
  styleSaveName.value = '';
  styleSaveRow.hidden = false;
  updateSettingsStatus();
  styleSaveName.focus();
  styleSaveName.select();
}

/** Name the words matching no pill — only those, so the new pill combines with
    the presets instead of swallowing a copy of them. */
function confirmSaveStyle() {
  var name = (styleSaveName.value || '').trim();
  var rest = parseStyle(getMsgStyle()).rest;
  if (!name || !rest) return;
  if (!saveStyle(name, rest)) {
    updateSettingsStatus('Too many saved styles to fit — delete one first');
    return;
  }
  stashedRest = ''; // the words have a pill of their own now
  styleSaveRow.hidden = true;
  renderSavedStyles();
  updateSettingsStatus();
}

if (btnStyleSave) btnStyleSave.addEventListener('click', openSaveRow);
if (btnStyleSaveConfirm) btnStyleSaveConfirm.addEventListener('click', confirmSaveStyle);
if (btnStyleSaveCancel) btnStyleSaveCancel.addEventListener('click', hideSaveRow);
if (styleSaveName) {
  styleSaveName.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); confirmSaveStyle(); }
    else if (e.key === 'Escape') { e.preventDefault(); hideSaveRow(); }
  });
}
if (btnSettingsDone) btnSettingsDone.addEventListener('click', closeSettings);
renderSavedStyles();
updateSettingsStatus();

// Split text into sentence-sized chunks for TTS.
// Keeps each chunk short enough to avoid the iOS/WebKit ~15-second truncation bug.
function splitIntoChunks(text) {
  // Split on sentence boundaries: period, exclamation, question mark followed by space or end.
  // Also split on semicolons. Periods after digits (e.g. "1.") are not sentence boundaries.
  // First, protect numbered-list periods by replacing "N." with a placeholder.
  var safeText = text.replace(/(\d)\./g, '$1\u2024');
  var sentences = safeText.match(/[^.!?;]+[.!?;]+[\s]?|[^.!?;]+$/g);
  if (sentences) {
    for (var k = 0; k < sentences.length; k++) {
      sentences[k] = sentences[k].replace(/\u2024/g, '.');
    }
  }
  if (!sentences) return [text];

  // Merge very short sentences together; split very long ones.
  var chunks = [];
  var current = '';
  var MAX_CHARS = 200; // ~10-12 seconds of speech at normal rate

  for (var i = 0; i < sentences.length; i++) {
    var s = sentences[i].trim();
    if (!s) continue;

    if (current.length + s.length + 1 <= MAX_CHARS) {
      current = current ? current + ' ' + s : s;
    } else {
      if (current) chunks.push(current);
      // If a single sentence exceeds MAX_CHARS, split on commas
      if (s.length > MAX_CHARS) {
        var parts = s.match(/[^,]+,?\s?/g) || [s];
        var sub = '';
        for (var j = 0; j < parts.length; j++) {
          var p = parts[j].trim();
          if (sub.length + p.length + 1 <= MAX_CHARS) {
            sub = sub ? sub + ' ' + p : p;
          } else {
            if (sub) chunks.push(sub);
            sub = p;
          }
        }
        if (sub) chunks.push(sub);
        current = '';
      } else {
        current = s;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [text];
}

function speakText(text, onDone) {
  if (typeof speechSynthesis === 'undefined') {
    addSystemBubble('TTS not supported in this browser');
    if (onDone) onDone();
    return;
  }
  var voices = speechSynthesis.getVoices();
  if (voices.length === 0) {
    addSystemBubble('TTS: no voices available — speech output disabled');
    if (onDone) onDone();
    return;
  }
  // A text cut short by this one must not count as failed and be retried. In
  // Conversation mode, what was to follow it (mic, quick replies) still does.
  var owed = stopSpeech && stopSpeech();
  if (owed && voiceMode) {
    var own = onDone;
    onDone = function() { if (own) own(); owed(); };
  }
  // Cancel any stuck/pending utterances before speaking new one.
  // Safari/WebKit bug: cancel() immediately followed by speak() causes the
  // new utterance to be silently dropped (no onend/onerror fires). We must
  // delay speak() to let the synthesis engine settle after cancel().
  speechSynthesis.cancel();
  if (ttsSafetyTimer) { clearTimeout(ttsSafetyTimer); ttsSafetyTimer = null; }
  isSpeaking = true;
  btnVoice.classList.add('speaking');
  if (!aloudMode) addSystemBubble('Speaking...');
  var ttsStart = Date.now();
  var done = false;
  var keepAlive = null; // (B) periodic resume() to defeat Chrome's ~15s silent-stop bug
  function finish(reason) {
    if (done) return;
    done = true;
    isSpeaking = false;
    stopSpeech = null;
    btnVoice.classList.remove('speaking');
    if (ttsSafetyTimer) { clearTimeout(ttsSafetyTimer); ttsSafetyTimer = null; }
    if (keepAlive) { clearInterval(keepAlive); keepAlive = null; }
    console.log('[' + ts() + '] TTS finished (' + reason + ') after ' + (Date.now() - ttsStart) + 'ms');
    if (onDone) onDone();
  }

  // cancel() alone is not enough: Safari then fires onend, which would start
  // the next chunk. Finish first, so the late events are ignored.
  stopSpeech = function() {
    var owed = onDone;
    onDone = null;
    finish('stopped');
    speechSynthesis.cancel();
    return owed;
  };

  var chunks = splitIntoChunks(text);
  console.log('[' + ts() + '] TTS splitting into ' + chunks.length + ' chunks');

  // (A) Idle watchdog: only fails speech that makes NO progress for the budget.
  // It is re-armed on every word boundary, so slow-but-progressing speech is never
  // cut off midway. Voices that don't emit boundary events fall back to the same
  // generous length-based budget the old fixed watchdog used.
  function armWatchdog(chunk, onStall) {
    if (ttsSafetyTimer) clearTimeout(ttsSafetyTimer);
    ttsSafetyTimer = setTimeout(onStall, Math.max(15000, chunk.length * 150 / speechRate));
  }

  function speakChunk(index, isRetry, from) {
    if (done) return;
    if (index >= chunks.length) {
      finish('all-chunks-done');
      return;
    }
    var chunk = chunks[index].slice(from || 0);
    var settled = false; // this attempt ended or failed: ignore its late events
    var started = false;
    var reached = 0; // the last word begun, where the browser reports words
    var utterance = speakingNow = new SpeechSynthesisUtterance(chunk);
    if (selectedVoice) utterance.voice = selectedVoice;
    utterance.rate = speechRate;

    // One more try, from the word it reached, or else from this chunk. A second
    // failure gives up on this text, so that the next message is still read.
    function fail(reason, stalled) {
      if (done || settled) return;
      settled = true;
      if (ttsSafetyTimer) { clearTimeout(ttsSafetyTimer); ttsSafetyTimer = null; }
      console.warn('[' + ts() + '] TTS failed on chunk ' + index + (isRetry ? ' (retry)' : '') + ': ' + reason);
      speechSynthesis.cancel();
      if (!isRetry) {
        // The pause is for Safari, as below.
        setTimeout(function() { speakChunk(index, true, (from || 0) + reached); }, 300);
        return;
      }
      var note = 'Could not finish reading this message aloud.';
      if (stalled && voiceMode) {
        ttsUnlocked = false;
        note += ' Later replies will have a play button.';
      }
      addSystemBubble(note);
      finish(reason);
    }
    function onStall() {
      // Silent and nothing waiting: it was read, only the end event got lost.
      // Trying again would read it twice.
      if (started && !speechSynthesis.speaking && !speechSynthesis.pending) utterance.onend();
      else fail('no progress', true);
    }

    // (A) Each word boundary proves progress — re-arm the idle watchdog.
    utterance.onstart = function() { started = true; };
    utterance.onboundary = function(e) {
      if (done || settled) return;
      started = true;
      if (e && e.charIndex > reached) reached = e.charIndex;
      armWatchdog(chunk, onStall);
    };
    utterance.onend = function() {
      if (done || settled) return;
      settled = true;
      if (index === 0) {
        var elapsed = Date.now() - ttsStart;
        if (elapsed < 500 && text.length > 20 && /iP(hone|ad|od)/.test(navigator.userAgent)) {
          addSystemBubble('TTS may be muted — check your device silent/mute switch');
        }
      }
      if (ttsSafetyTimer) { clearTimeout(ttsSafetyTimer); ttsSafetyTimer = null; }
      speakChunk(index + 1);
    };
    utterance.onerror = function(e) { fail('onerror: ' + (e.error || 'unknown'), false); };
    speechSynthesis.speak(utterance);
    console.log('[' + ts() + '] TTS speak() chunk ' + (index + 1) + '/' + chunks.length + ', length=' + chunk.length + ', voice=' + (utterance.voice ? utterance.voice.name : 'default'));
    armWatchdog(chunk, onStall);
  }

  // Delay speak() after cancel() to work around Safari WebKit bug
  setTimeout(function() {
    // (B) Chrome silently stops speechSynthesis after ~15s of continuous queued
    // playback. A periodic resume() keeps the queue alive (no-op when not paused).
    keepAlive = setInterval(function() {
      if (done) { clearInterval(keepAlive); keepAlive = null; return; }
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.resume();
    }, 10000);
    speakChunk(0);
  }, 100);
}

function addSystemBubble(text) {
  // Starter mode hides the bubbles; a dead mic must still say why.
  if (starterMode && /^(Voice error|Mic |SpeechRecognition|Failed to start mic)/.test(text)) showStarterNote(text);
  var MAX_VISIBLE = 2;

  // Add the new bubble first
  addBubble('[system] ' + text, 'system');

  // Walk backwards to find the trailing run of system bubbles + counter
  var children = messages.children;
  var runBubbles = [];
  var counterEl = null;
  for (var i = children.length - 1; i >= 0; i--) {
    var ch = children[i];
    if (ch.id === 'loading-bubble' || ch === quickReplies) continue;
    if (ch.classList.contains('system-collapse-counter')) {
      counterEl = ch;
      continue;
    }
    if (ch.classList.contains('bubble') && ch.classList.contains('system')) {
      runBubbles.unshift(ch);
    } else {
      break;
    }
  }

  if (runBubbles.length <= MAX_VISIBLE) return;

  // Remove all but the last MAX_VISIBLE
  var toRemove = runBubbles.length - MAX_VISIBLE;
  for (var k = 0; k < toRemove; k++) {
    runBubbles[k].parentNode.removeChild(runBubbles[k]);
  }

  // Create or update counter
  var prevCount = counterEl ? parseInt(counterEl.dataset.count, 10) || 0 : 0;
  var totalHidden = prevCount + toRemove;
  if (!counterEl) {
    counterEl = document.createElement('div');
    counterEl.className = 'system-collapse-counter';
  }
  counterEl.dataset.count = totalHidden;
  counterEl.textContent = '\u00b7\u00b7\u00b7 ' + totalHidden + ' more \u00b7\u00b7\u00b7';
  // Ensure counter is placed right before the first visible system bubble
  var firstVisible = runBubbles[toRemove];
  if (counterEl.nextSibling !== firstVisible) {
    messages.insertBefore(counterEl, firstVisible);
  }
}

function pulseLastTtsButton(onDone) {
  // Find the last agent bubble's TTS button and pulse it to attract attention
  var bubbles = messages.querySelectorAll('.bubble.agent');
  if (bubbles.length === 0) { if (onDone) onDone(); return; }
  var last = bubbles[bubbles.length - 1];
  // The play action lives in the "⋯" menu, so pulse that button to draw the
  // user's tap (which unlocks iOS TTS).
  var btn = last.querySelector('.bubble-menu-btn');
  if (!btn) { if (onDone) onDone(); return; }
  // Temporarily boost opacity to draw attention
  btn.style.opacity = '1';
  btn.style.color = '#7c3aed';
  setTimeout(function() {
    btn.style.opacity = '';
    btn.style.color = '';
  }, 2000);
  // Attach one-time done callback when user taps it
  if (onDone) {
    var wrapper = function() {
      if (onDone) { onDone(); onDone = null; }
      btn.removeEventListener('click', wrapper);
    };
    btn.addEventListener('click', wrapper);
  }
}

function setupSpeechRecognition() {
  // Use webkitSpeechRecognition directly — matches working reference implementation
  if (!('webkitSpeechRecognition' in window)) {
    addSystemBubble('SpeechRecognition not supported in this browser');
    return;
  }
  var rec = voiceRecognition = new webkitSpeechRecognition();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = 'en-US';

  // A replaced instance still reports late events. Its words are already kept
  // (settleSpoken), and its end must not stop the instance that followed it.
  function stale() { return rec !== voiceRecognition; }

  rec.onstart = function() {
    if (stale()) return;
    isListening = true;
    micLive = true;
    micRetryCount = 0; // reset backoff on successful start
    btnVoice.classList.add('active');
    // A restart in the middle of a message is not news.
    if (!spokenWaiting()) addSystemBubble('Listening...');
  };

  rec.onaudiostart = function() {
    console.log('[' + ts() + '] Voice: audio capture started');
  };

  rec.onspeechstart = function() {
    if (stale()) return;
    console.log('[' + ts() + '] Voice: speech detected');
    btnVoice.classList.add('hearing');
    // An "um" may never become a word. Our own sounds are not speech.
    if (Date.now() > spokenDeafUntil) restartQuiet();
  };

  rec.onspeechend = function() {
    console.log('[' + ts() + '] Voice: speech ended');
    btnVoice.classList.remove('hearing');
  };

  rec.onresult = function(e) {
    if (stale()) return;
    // Aside and starter mode: the words go in the text box, where only a tap on
    // the button sends them.
    if (asideMode || starterMode) {
      var finals = '';
      for (var i = 0; i < e.results.length; i++) {
        if (e.results[i].isFinal) finals += e.results[i][0].transcript;
      }
      finals = finals.trim();
      if (!finals) return;
      stopListening();
      if (plain(toWords(finals)) === 'stop stop stop') {
        disableVoiceMode();
        return;
      }
      addSpokenToAside(finals);
      setTimeout(startListening, 300);
      return;
    }
    hearSpoken(e.results);
  };

  rec.onerror = function(e) {
    if (stale()) return;
    console.error('[' + ts() + '] Voice recognition error:', e.error);
    stopListening();

    // Non-retryable errors — give up and disable voice mode
    var fatal = ['not-allowed', 'service-not-allowed', 'language-not-supported'];
    if (fatal.indexOf(e.error) !== -1) {
      addSystemBubble('Voice error: ' + e.error + ' (cannot retry)');
      disableVoiceMode();
      return;
    }

    // Silence is allowed in the middle of a message, so it is not an error there.
    if (!spokenWaiting() || e.error !== 'no-speech') addSystemBubble('Voice error: ' + e.error);
    retryMic();
  };

  rec.onend = function() {
    if (stale()) return;
    var ran = micLive;
    settleSpoken();
    // Auto-restart if still in voice mode
    if (voiceMode && !isSpeaking) {
      retryMic(ran);
    }
  };
}

// --- A spoken message waits before it is sent ---
//
// Talking is not typing: a pause is often a thought, not the end. So the words
// collect in a strip above the text box, and go only after SEND_AFTER_QUIET
// without speech. Any speech in that time, an "um" too, starts it over. A soft
// sound comes SEND_WARNING before the end, with time to go on talking.
//
//   "hold on"   or "wait": nothing is sent, however long the silence, until
//   "send it"   sends at once. Without a hold too, if words are waiting.
//
// The browser may stop recognition at any time, and on iOS does so in silence.
// So the words are kept here rather than in the recognition instance, and only
// time in which the mic is really on counts as quiet: a restart, our own speech
// or a suspended page cannot send a message early.
var SEND_AFTER_QUIET = 10000;
var SEND_WARNING = 7000; // long: recognition reports words a second or more after they are said
var COMMAND_PAUSE = 1200; // quiet that sets a command apart from a sentence
var FILLER_RE = /^(u+m+|u+h+m*|e+r+m*|h+m+)$/i;
var HOLD_RE = /^(?:(?:ok|okay|please) )*(?:(?:wait )*hold on|wait(?: wait)*)(?: (?:a|one))?(?: (?:sec|second|minute|moment))?$/;
var SEND_IT_RE = /^(?:(?:ok|okay|please|now|yes) )*send it(?: (?:now|please))?$/;
// "Fix the login page, hold on" is a hold; "tell them to hold on" is not.
// "Wait" ends too many sentences for this, so it needs a pause before it.
var TRAILING_HOLD_RE = /(\S+) hold on( (?:a|one) (?:sec|second|minute|moment))?$/;
var HOLD_IN_SENTENCE = { to: 1, and: 1, can: 1, could: 1, should: 1, will: 1, would: 1, must: 1, i: 1, we: 1, you: 1, they: 1 };

var micLive = false;      // the browser said that it is listening
var spokenKept = [];      // words of this message from earlier recognition instances
var spokenHeard = [];     // words of it from the current instance, which may still revise them
var spokenSkip = 0;       // words of the current instance that are dealt with
var spokenHold = false;
var utteranceAt = 0;      // index of the first word since the last pause
var commandChecked = true; // a pause followed the last words, and they were looked at
var quietFor = 0;         // ms without speech while the mic was on
var warned = false;       // the sound before sending was played
var spokenDeafUntil = 0;  // our own sound is playing
var spokenTimer = null;
var spokenTickAt = 0;
var spokenStrip = null;

function toWords(text) { return text.split(/\s+/).filter(Boolean); }
function plain(words) { return words.join(' ').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/ +/g, ' ').trim(); }
function spokenWords() { return spokenKept.concat(spokenHeard); }
function spokenWaiting() { return spokenHold || spokenKept.length + spokenHeard.length > 0; }
function endsInStop(text) { return /(^| )stop stop stop$/.test(plain(toWords(text))); }

/** Pure fillers out. "ER" in capitals is a word. */
function withoutFillers(words) {
  return words.filter(function(w) {
    var bare = w.replace(/[^a-z]/gi, '');
    return !FILLER_RE.test(bare) || /^[A-Z]{2,}$/.test(bare) || /\d/.test(w);
  });
}

/** Everything one instance has heard. Some phones repeat what they already
    reported at the start of the next result; those words are taken once.
    Outside Android only a repeat of 3 words or more is taken for that. */
function joinResults(results) {
  var parts = [];
  var least = /Android/.test(navigator.userAgent) ? 1 : 3;
  function repeats(part, words) {
    return part.length >= least && (plain(words) + ' ').indexOf(plain(part) + ' ') === 0;
  }
  for (var i = 0; i < results.length; i++) {
    var words = toWords(results[i][0].transcript);
    if (!words.length) continue;
    if (repeats([].concat.apply([], parts), words)) parts = [words];
    else if (parts.length && repeats(parts[parts.length - 1], words)) parts[parts.length - 1] = words;
    else parts.push(words);
  }
  return [].concat.apply([], parts);
}

function restartQuiet() {
  quietFor = 0;
  warned = false;
}

function hearSpoken(results) {
  var before = spokenWords();
  spokenHeard = joinResults(results).slice(spokenSkip);
  micLive = true;
  var now = spokenWords();
  // The final result often only adds capitals and commas: that is not speech.
  if (plain(now) !== plain(before)) {
    if (commandChecked && now.length > before.length) utteranceAt = before.length;
    restartQuiet();
    commandChecked = false;
    screenUsedAt = Date.now();
  }
  if (endsInStop(now.join(' '))) {
    takeSpoken(now.slice(0, -3));
    disableVoiceMode();
    return;
  }
  drawSpoken();
}

/** The current instance is over: keep its words, and ignore its late events. */
function settleSpoken() {
  spokenKept = spokenWords();
  spokenHeard = [];
  spokenSkip = 0;
  voiceRecognition = null;
  isListening = false;
  micLive = false;
  btnVoice.classList.remove('hearing');
}

/** Go on with only these words; the instance will still report the others. */
function takeSpoken(words) {
  spokenSkip += spokenHeard.length;
  spokenKept = words;
  spokenHeard = [];
  utteranceAt = words.length;
  commandChecked = true;
}

/** After a short pause: were the last words meant for this page? Returns true
    if the message was sent. */
function obeySpoken() {
  commandChecked = true;
  var words = spokenWords();
  var last = plain(withoutFillers(words.slice(utteranceAt)));
  var earlier = withoutFillers(words.slice(0, utteranceAt));
  if (SEND_IT_RE.test(last) && (spokenHold || earlier.length)) {
    // With no words before it, "send it" is an answer to the agent.
    takeSpoken(earlier);
    sendSpoken();
    return true;
  }
  var trailing = TRAILING_HOLD_RE.exec(plain(words));
  if (HOLD_RE.test(last)) takeSpoken(earlier);
  else if (trailing && !HOLD_IN_SENTENCE[trailing[1]]) takeSpoken(words.slice(0, trailing[2] ? -4 : -2));
  else {
    // "Stop" on its own is for a running agent, and does not wait.
    if (spokenHold || !isInterruptPhrase(withoutFillers(words).join(' '), false)) return false;
    sendSpoken();
    return true;
  }
  spokenHold = true;
  playSpokenCue([[660, 0], [440, 0.13]]);
  return false;
}

function playSpokenCue(notes) {
  spokenDeafUntil = Date.now() + 1000;
  playNotes(notes, 0.08);
}

function tickSpoken() {
  // At most a second at a time: a suspended page was not listening.
  var passed = Math.min(Date.now() - spokenTickAt, 1000);
  spokenTickAt = Date.now();
  var connected = activeWs && activeWs.readyState === WebSocket.OPEN;
  if (micLive && !isSpeaking && !asideMode && connected) {
    quietFor += passed;
    if (!commandChecked && quietFor >= COMMAND_PAUSE && obeySpoken()) return;
    if (!spokenHold) {
      if (quietFor >= SEND_AFTER_QUIET) { sendSpoken(); return; }
      if (!warned && quietFor >= SEND_AFTER_QUIET - SEND_WARNING && withoutFillers(spokenWords()).length) {
        warned = true;
        playSpokenCue([[587, 0], [784, 0.13]]);
      }
    }
  }
  drawSpoken();
}

function forgetSpoken() {
  spokenKept = [];
  spokenHeard = [];
  spokenHold = false;
  utteranceAt = 0;
  commandChecked = true;
  restartQuiet();
  drawSpoken();
}

function sendSpoken() {
  var text = withoutFillers(spokenWords()).join(' ');
  stopListening(); // a new instance for the next message
  forgetSpoken();
  if (text) submitUserMessage(text, 'voice');
  if (ttsQueue.length > 0 && !isSpeaking) speakNextQueued();
  else setTimeout(startListening, 300);
}

/** Voice mode ends with words still waiting: they go in the text box. */
function keepSpokenInBox() {
  var text = withoutFillers(spokenWords()).join(' ');
  forgetSpoken();
  if (!text) return;
  if (asideMode) {
    asideMode.text += (asideMode.text && !/\s$/.test(asideMode.text) ? ' ' : '') + text;
    return;
  }
  addSpokenToAside(text);
  saveDraftNow();
}
window.addEventListener('pagehide', keepSpokenInBox);

function spokenStatus() {
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return 'Waiting for the connection';
  if (spokenHold) return 'On hold. Say \u201csend it\u201d when you are done';
  if (!micLive) return 'Mic is restarting';
  if (warned) return 'Sending in ' + Math.max(1, Math.ceil((SEND_AFTER_QUIET - quietFor) / 1000)) + '\u2026 keep talking to add more';
  return 'Listening. Say \u201cwait\u201d for more time';
}

function drawSpoken() {
  if (!spokenWaiting()) {
    clearInterval(spokenTimer);
    spokenTimer = null;
    if (spokenStrip) spokenStrip.remove();
    spokenStrip = null;
    return;
  }
  if (!spokenTimer) {
    spokenTickAt = Date.now();
    spokenTimer = setInterval(tickSpoken, 200);
  }
  if (!spokenStrip) {
    spokenStrip = document.createElement('div');
    spokenStrip.id = 'spoken-strip';
    spokenStrip.innerHTML = '<div class="spoken-status"></div><div class="spoken-text"></div>';
    var bar = document.getElementById('input-bar');
    bar.parentNode.insertBefore(spokenStrip, bar);
  }
  spokenStrip.classList.toggle('held', spokenHold);
  spokenStrip.classList.toggle('sending', warned && !spokenHold);
  setText(spokenStrip.firstChild, spokenStatus());
  // The newest words stay in view.
  if (setText(spokenStrip.lastChild, withoutFillers(spokenWords()).join(' '))) {
    spokenStrip.lastChild.scrollTop = spokenStrip.lastChild.scrollHeight;
    scrollToBottom(false);
  }
}

function setText(el, text) {
  if (el.textContent === text) return false;
  el.textContent = text;
  return true;
}

/** `ran`: it was listening and just ended, so be quick: words said now are missed. */
function retryMic(ran) {
  if (!voiceMode) return;
  if (isSpeaking) return; // don't restart mic during TTS playback
  if (micRetryTimer) return; // a retry is already scheduled
  if (micRetryCount >= micRetryMax) {
    addSystemBubble('Mic failed after ' + micRetryMax + ' retries — disabling voice mode');
    disableVoiceMode();
    return;
  }
  var delay = ran ? 250 : micRetryBaseDelay * Math.pow(2, micRetryCount);
  micRetryCount++;
  console.log('[' + ts() + '] Mic retry ' + micRetryCount + '/' + micRetryMax + ' in ' + delay + 'ms');
  // Recreate recognition instance to clear any bad state
  stopListening();
  micRetryTimer = setTimeout(function() {
    micRetryTimer = null;
    if (!voiceMode || isSpeaking) return;
    startListening();
  }, delay);
}

function startListening() {
  if (!voiceMode) return; // turned off while a delayed start was waiting
  if (isListening) return; // already listening, avoid "already started" error
  if (isSpeaking) return; // don't start mic during TTS
  // Always recreate recognition instance — reusing a stopped instance can
  // silently fail on mobile browsers (especially iOS Safari/Chrome).
  stopListening();
  setupSpeechRecognition();
  if (!voiceRecognition) return;
  try {
    isListening = true;
    voiceRecognition.start();
  } catch(e) {
    console.error('[' + ts() + '] Failed to start recognition:', e);
    addSystemBubble('Failed to start mic: ' + e.message);
    isListening = false;
    retryMic();
  }
}

function stopListening() {
  if (micRetryTimer) { clearTimeout(micRetryTimer); micRetryTimer = null; }
  var rec = voiceRecognition;
  settleSpoken(); // first: abort() may report its end at once
  if (!rec) return;
  // Use abort() + destroy instead of stop() to immediately release the audio
  // session. On iOS, stop() keeps the input session alive until onend fires,
  // which blocks SpeechSynthesis from outputting audio.
  try { rec.abort(); } catch(e) {}
}

function enableVoiceMode() {
  voiceStarting = true;
  // Warm up speechSynthesis SYNCHRONOUSLY in the click handler, BEFORE the
  // async getUserMedia call. Some browsers lose user activation after the mic
  // permission dialog, causing speak() inside .then() to be silently blocked.
  // Doing it here guarantees we're in the direct user-gesture chain.
  if (typeof speechSynthesis !== 'undefined') {
    speechSynthesis.cancel(); // clear any stuck queue
    var warmup = new SpeechSynthesisUtterance('Ready');
    warmup.volume = 1.0;
    if (selectedVoice) warmup.voice = selectedVoice;
    warmup.rate = speechRate;
    warmup.onend = function() {
      console.log('[' + ts() + '] TTS warmup completed');
      ttsUnlocked = true;
    };
    warmup.onerror = function(e) {
      console.error('[' + ts() + '] TTS warmup error:', e.error);
    };
    speechSynthesis.speak(warmup);
    console.log('[' + ts() + '] TTS warmup speak() called (pre-getUserMedia)');
    // If warmup doesn't complete within 3s, TTS is likely blocked (iframe/iOS restriction)
    setTimeout(function() {
      if (!ttsUnlocked) {
        console.warn('[' + ts() + '] TTS warmup did not complete — TTS may be blocked');
        addSystemBubble('TTS may not work — replies will have a play button');
      }
    }, 3000);
  }

  // Request mic permission explicitly (getUserMedia triggers browser prompt).
  // This is required — without it, SpeechRecognition silently fails.
  navigator.mediaDevices.getUserMedia({ audio: true }).then(function(stream) {
    // Stop the stream — we just needed the permission grant.
    // SpeechRecognition manages its own audio capture.
    stream.getTracks().forEach(function(t) { t.stop(); });
    voiceMode = true;
    voiceStarting = false;
    showVoiceMode('conversation');
    micRetryCount = 0;
    btnVoice.classList.add('active');
    // If TTS warmup already succeeded (from the synchronous call above), skip.
    // Otherwise try again inside .then() as a fallback (works when Promise.then
    // preserves user activation, e.g. iOS Safari).
    if (typeof speechSynthesis !== 'undefined' && !ttsUnlocked) {
      speechSynthesis.cancel();
      var fallbackWarmup = new SpeechSynthesisUtterance('Ready');
      fallbackWarmup.volume = 1.0;
      if (selectedVoice) fallbackWarmup.voice = selectedVoice;
      fallbackWarmup.rate = speechRate;
      fallbackWarmup.onend = function() {
        console.log('[' + ts() + '] TTS fallback warmup completed');
        ttsUnlocked = true;
      };
      fallbackWarmup.onerror = function(e) {
        console.error('[' + ts() + '] TTS fallback warmup error:', e.error);
        addSystemBubble('TTS warmup failed: ' + (e.error || 'unknown'));
      };
      speechSynthesis.speak(fallbackWarmup);
      console.log('[' + ts() + '] TTS fallback warmup speak() called (post-getUserMedia)');
    }
    // Warn if TTS voices are unavailable
    if (typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices().length === 0) {
      addSystemBubble('Warning: no TTS voices found — agent replies will not be spoken aloud');
    }
    // Not while "Ready" is spoken, or the mic hears it. Not forever either:
    // Safari can say it is speaking when it is not.
    var waited = 0;
    setTimeout(function listenAfterReady() {
      waited += 300;
      if (waited < 2000 && typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) setTimeout(listenAfterReady, 300);
      else startListening();
    }, 300);
  }).catch(function(err) {
    console.error('Microphone permission denied:', err);
    voiceStarting = false;
    syncAloud();
    addSystemBubble('Mic permission denied: ' + err.message);
  });
}

function disableVoiceMode() {
  voiceMode = false;
  showVoiceMode('off');
  btnVoice.classList.remove('active', 'speaking');
  if (micRetryTimer) { clearTimeout(micRetryTimer); micRetryTimer = null; }
  if (ttsSafetyTimer) { clearTimeout(ttsSafetyTimer); ttsSafetyTimer = null; }
  stopListening();
  keepSpokenInBox();
  ttsUnlocked = false;
  ttsQueue = [];
  var owed = stopSpeech && stopSpeech();
  if (owed) owed(); // the quick replies; the mic stays off, as voiceMode is false
  else speechSynthesis.cancel();
}

// --- Voice button: the 2-choice menu, and which mode is on ---

function showVoiceMode(mode) {
  btnVoice.dataset.mode = mode;
  var needsTap = mode === 'aloud' && !aloudAllowed;
  btnVoice.classList.toggle('needs-tap', needsTap);
  var label = needsTap ? 'Tap anywhere in this chat to hear its messages' : mode === 'conversation' ? 'Conversation mode is on'
    : mode === 'aloud' ? 'Speaking messages aloud' : 'Voice';
  btnVoice.title = label;
  btnVoice.setAttribute('aria-label', label);
}

var ICON_CONVERSATION = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="6" y="1" width="4" height="8" rx="2"/><path d="M3.5 7a4.5 4.5 0 0 0 9 0M8 12v3"/></svg>';
var ICON_ALOUD = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6v4h2.6L8 13V3L4.6 6z"/><path d="M10.5 5.8a3.2 3.2 0 0 1 0 4.4M12.5 3.8a6 6 0 0 1 0 8.4"/></svg>';
var voiceMenu = null;

function closeVoiceMenu() {
  if (!voiceMenu) return;
  voiceMenu.remove();
  voiceMenu = null;
  btnVoice.setAttribute('aria-expanded', 'false');
}

function voiceSetting(name, select) {
  var row = document.createElement('label');
  row.className = 'voice-setting';
  row.innerHTML = '<span>' + name + '</span>';
  row.appendChild(select);
  return row;
}

function openVoiceMenu() {
  // Another session's page may have changed these since this one loaded.
  if (typeof speechSynthesis !== 'undefined') populateVoices();
  loadSpeechRate();
  voiceMenu = document.createElement('div');
  voiceMenu.id = 'voice-menu';
  voiceMenu.className = 'bubble-menu';
  // While a mode is on, its row turns it off.
  var talk = makeMenuItem('conversation', voiceMode ? 'Stop conversation mode' : 'Conversation mode', ICON_CONVERSATION);
  var aloud = makeMenuItem('aloud', aloudMode ? 'Stop speaking messages' : 'Speak messages aloud', ICON_ALOUD);
  // Both start speech or the mic, which a browser only allows inside a tap:
  // call them straight from the click, never from a timer.
  talk.addEventListener('click', function() {
    closeVoiceMenu();
    if (voiceMode) { disableVoiceMode(); syncAloud(); return; }
    // Conversation mode is of this session alone: the others keep speaking.
    if (aloudMode) { hushAloud(); leaveAloudMode(); }
    enableVoiceMode();
  });
  aloud.addEventListener('click', function() {
    closeVoiceMenu();
    if (aloudMode) { disableAloudMode(); return; }
    if (voiceMode) disableVoiceMode();
    enableAloudMode();
  });
  voiceMenu.appendChild(talk);
  voiceMenu.appendChild(aloud);
  voiceMenu.appendChild(voiceSetting('Voice', voiceSelect));
  voiceMenu.appendChild(voiceSetting('Speed', rateSelect));
  document.body.appendChild(voiceMenu);
  positionMenuBelow(voiceMenu, btnVoice); // flips above: the button is at the bottom
  btnVoice.setAttribute('aria-expanded', 'true');
}

// pointerdown, not click: iOS sends no click for a tap on plain text.
document.addEventListener('pointerdown', function(e) {
  if (voiceMenu && !voiceMenu.contains(e.target) && !btnVoice.contains(e.target)) closeVoiceMenu();
});
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape') closeVoiceMenu();
});
// Follow the button: the iPad keyboard closing on this very tap is a resize.
window.addEventListener('resize', function() {
  if (voiceMenu) positionMenuBelow(voiceMenu, btnVoice);
});

btnVoice.addEventListener('click', function() {
  if (voiceMenu) { closeVoiceMenu(); return; }
  if (aloudMode) { openVoiceMenu(); return; }
  if (isSpeaking && !voiceMode) {
    // One message's own "Speak aloud": just quiet, and the mic stays off.
    if (stopSpeech) stopSpeech();
    return;
  }
  if (isSpeaking) {
    // Interrupt TTS — cancel speech, clear queue, go back to listening
    ttsQueue = [];
    var owed = stopSpeech && stopSpeech();
    if (owed) owed();
    micRetryCount = 0;
    setTimeout(startListening, 200);
    return;
  }
  if (starterMode || asideMode) {
    if (voiceMode) disableVoiceMode();
    else enableVoiceMode(); // no replies to read out here, so only the mic applies
  } else {
    openVoiceMenu();
  }
});

// --- Speak messages aloud ---
// The user types; messages from the agent and from others are read out. Stopping the speech is
// local to this page: nothing is sent, so the agent's work goes on.
//
// On or off is one setting for every session, kept in a cookie. Sessions are
// different origins, so no event tells one page what another did: each looks at
// the cookies every second and before it reads. Of the pages open, only the one
// the user looked at last speaks, also while it is in the background. The others
// remember their newest message, and read it when the user comes back to them.
var ALOUD_COOKIE = 'agent-chat-aloud';
var ALOUD_PAGE_COOKIE = 'agent-chat-aloud-page';
var ALOUD_HEARD_KEY = 'agent-chat-aloud-heard'; // when the newest message read was sent
var aloudPageId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** Follow the shared setting. No cookie (privacy mode) leaves this page as it is. */
function syncAloud() {
  if (starterMode || voiceMode || voiceStarting || typeof speechSynthesis === 'undefined') return;
  var want = getCookie(ALOUD_COOKIE);
  if (want === '1' && !aloudMode) {
    // Without a touch screen any earlier click or key will do. iOS wants
    // speech started inside a tap, see allowAloud.
    if (navigator.maxTouchPoints === 0 && navigator.userActivation && navigator.userActivation.hasBeenActive) aloudAllowed = true;
    aloudMode = true;
    aloudQueue = [];
    aloudMissed = null;
    aloudUnread = null;
    showVoiceMode('aloud');
  } else if (want === '0' && aloudMode) {
    leaveAloudMode();
  }
}

function isAloudPage() {
  var page = getCookie(ALOUD_PAGE_COOKIE);
  return !page || page === aloudPageId;
}

/** The user is looking at this page: it is the one to speak from now on. */
function lookedAt() {
  if (starterMode) return;
  if (getCookie(ALOUD_PAGE_COOKIE) !== aloudPageId) writeSettingCookie(ALOUD_PAGE_COOKIE, aloudPageId);
  syncAloud();
  readUnreadSoon();
}

/** The user came back: read the newest message missed here. The wait gives the
    page that was speaking its second to go quiet, and lets the tap that brought
    the user here pass, as a tap stops the speech. Gone again by then: it stays. */
function readUnreadSoon() {
  if (!aloudUnread || aloudUnreadTimer) return;
  aloudUnreadTimer = setTimeout(function() {
    aloudUnreadTimer = null;
    if (!aloudUnread || !mayReadAloud()) return;
    var reply = aloudUnread;
    aloudUnread = null;
    if (!wasHeard(reply)) hear(reply);
  }, 1100);
}

/** Leaving with messages still waiting to be read: the newest is unread. */
function keepUnread() {
  if (aloudQueue.length > 0 && !aloudUnread) aloudUnread = aloudQueue[aloudQueue.length - 1];
  aloudQueue = [];
}

// The same chat may be open in two tabs, and a restarted server sends its
// history again. localStorage is shared by the tabs of one session only.
function markHeard(reply) {
  try {
    if (reply.ts && !wasHeard(reply)) localStorage.setItem(ALOUD_HEARD_KEY, String(reply.ts));
  } catch (e) {}
}

function wasHeard(reply) {
  try { return !!reply.ts && reply.ts <= Number(localStorage.getItem(ALOUD_HEARD_KEY)); } catch (e) { return false; }
}

function mayReadAloud() {
  syncAloud();
  return aloudMode && aloudAllowed && isAloudPage();
}

/** Speak nothing, inside a tap: lets a page that found the mode on speak later. */
function allowAloud() {
  if (!aloudMode || aloudAllowed) return;
  aloudAllowed = true;
  showVoiceMode('aloud');
  if (isSpeaking || speechSynthesis.speaking || speechSynthesis.pending) return;
  var silence = new SpeechSynthesisUtterance(' ');
  silence.volume = 0;
  speechSynthesis.speak(silence);
  readUnreadSoon();
}

function enableAloudMode() {
  if (typeof speechSynthesis === 'undefined') {
    addSystemBubble('This browser cannot speak messages aloud');
    return;
  }
  if (stopSpeech) stopSpeech();
  writeSettingCookie(ALOUD_COOKIE, '1');
  lookedAt();
  aloudMode = true;
  aloudAllowed = true;
  aloudQueue = [];
  aloudMissed = null;
  aloudUnread = null;
  showVoiceMode('aloud');
  // Speaking inside the tap is what lets iOS speak later replies without one.
  // It also tells the user that sound works.
  var started = false;
  var hello = new SpeechSynthesisUtterance('Speaking messages aloud');
  if (selectedVoice) hello.voice = selectedVoice;
  hello.rate = speechRate;
  hello.onstart = hello.onend = function() { started = true; ttsUnlocked = true; };
  if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
  speechSynthesis.speak(hello);
  setTimeout(function() {
    if (aloudMode && !started) {
      addSystemBubble('This browser is not speaking. Tap the speaker icon, stop it, then try again.');
    }
  }, 3000);
}

function disableAloudMode() {
  writeSettingCookie(ALOUD_COOKIE, '0');
  hushAloud();
  leaveAloudMode();
}

// No cancel() here: another session's page may be the one speaking.
function leaveAloudMode() {
  aloudMode = false;
  aloudQueue = [];
  if (stopSpeech) stopSpeech();
  aloudMissed = null;
  aloudUnread = null;
  ttsUnlocked = false;
  showVoiceMode('off');
}

// Quiet now. The mode stays on, so the next reply is read.
function hushAloud() {
  aloudQueue.forEach(markHeard);
  aloudQueue = [];
  if (stopSpeech) stopSpeech();
  else if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
}

// Typing or tapping stops the speech. "click" and not "pointerdown", so that
// scrolling along while listening does not. On #chat and not document: iOS
// sends no click for plain text when only document or body listens.
function hushOnUse(e) {
  if (aloudMode && isSpeaking && !btnVoice.contains(e.target)) hushAloud();
  // Typing before the missed message has begun: do not start it.
  if (e.type === 'input' && aloudUnreadTimer) aloudUnread = null;
}
chatEl.addEventListener('click', hushOnUse, true);
chatInput.addEventListener('input', hushOnUse);
chatInput.addEventListener('keydown', hushOnUse);
chatEl.addEventListener('click', allowAloud, true);
chatInput.addEventListener('keydown', allowAloud);

window.addEventListener('focus', lookedAt);
document.addEventListener('pointerdown', lookedAt, true);
document.addEventListener('keydown', lookedAt, true);
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState === 'visible') lookedAt();
});
setInterval(function() {
  syncAloud();
  if (aloudMode && isSpeaking && !isAloudPage()) {
    keepUnread();
    if (stopSpeech) stopSpeech();
  }
  if (isSpeaking) screenUsedAt = Date.now();
  syncScreenLock();
}, 1000);

// --- Keep the screen on ---
// A phone that turns its screen off suspends the page, and the speech with it.
// So while a voice mode is on, ask it not to. Phones and tablets only: a
// desktop goes on speaking, and its display may sleep as always. Inside swe-swe
// the iframe needs allow="screen-wake-lock"; without it the request is refused
// and all is as before.
var SCREEN_ON_FOR = 30 * 60 * 1000; // since the last message, tap or speech, for the battery
var screenUsedAt = Date.now();
var screenLock = null;
var screenLockAsked = false; // waiting for the answer, or refused: not asked again until a tap

function syncScreenLock() {
  var want = !!navigator.wakeLock && matchMedia('(pointer: coarse)').matches
    && (voiceMode || (aloudMode && aloudAllowed))
    && document.visibilityState === 'visible' && Date.now() - screenUsedAt < SCREEN_ON_FOR;
  if (!want) {
    if (screenLock) screenLock.release();
    screenLock = null;
    return;
  }
  if (screenLock || screenLockAsked) return;
  screenLockAsked = true;
  navigator.wakeLock.request('screen').then(function(lock) {
    screenLockAsked = false;
    screenLock = lock;
    // The browser takes it back by itself, e.g. when the page is hidden.
    lock.addEventListener('release', function() { if (screenLock === lock) screenLock = null; });
    syncScreenLock(); // the mode may be off by now
  }).catch(function(e) { console.log('[' + ts() + '] Screen stays on: refused, ' + e.message); });
}

function screenUsed() {
  screenUsedAt = Date.now();
  if (!screenLock) screenLockAsked = false;
}
chatEl.addEventListener('click', screenUsed, true);
document.addEventListener('keydown', screenUsed, true);
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState === 'visible') screenUsed();
  syncScreenLock();
});

// Everything the agent says is read, replies and progress updates alike, in
// order. Notices from the server itself carry no tool name and stay silent.
var SPOKEN_TOOLS = { send_message: 1, send_verbal_reply: 1, send_progress: 1, send_verbal_progress: 1 };
function hearReply(data) {
  screenUsedAt = Date.now();
  if (!(data.quick_replies && data.quick_replies.length > 0) && !SPOKEN_TOOLS[data.agent_tool_name]) return;
  hear({ text: data.text || '', filePaths: data.file_paths, ts: data.ts });
}

/** Somebody else's message in this chat, read with their name first. */
function hearOthers(bubble, text, filePaths, sentAt) {
  screenUsedAt = Date.now();
  if (!bubble) return;
  var who = speakerOf(bubble);
  if (who.side === 'mate') hear({ text: text, filePaths: filePaths, from: who.name || 'Someone', ts: sentAt });
}

function hear(reply) {
  // A reconnect streams what was missed (a locked iPad): read only the last.
  if (historyStreaming) {
    if (historyLoaded) aloudMissed = reply;
    return;
  }
  var may = mayReadAloud();
  if (!aloudMode) return;
  // Only the newest is kept, and one read right away leaves nothing older to read.
  aloudUnread = may ? null : reply;
  if (!may) return;
  if (isSpeaking) aloudQueue.push(reply);
  else speakReply(reply);
}

function speakReply(reply) {
  markHeard(reply);
  var words = spokenText(reply.text, reply.filePaths);
  if (reply.text && !words) words = 'The message has only code, tables or links.';
  if (words && reply.from) words = reply.from + ' says: ' + words;
  if (words) speakText(words, readNextAloud);
  else readNextAloud();
}

function readNextAloud() {
  if (aloudQueue.length === 0) return;
  if (mayReadAloud()) speakReply(aloudQueue.shift());
  else keepUnread();
}

var UNSPOKEN_TAGS = { PRE: 1, TABLE: 1, SVG: 1, IMG: 1, VIDEO: 1, AUDIO: 1, BUTTON: 1, STYLE: 1, SCRIPT: 1 };
var BLOCK_TAGS = { P: 1, DIV: 1, LI: 1, UL: 1, OL: 1, BLOCKQUOTE: 1, BR: 1, HR: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1 };

/** The words of a reply worth hearing: its main text without code blocks,
    tables and web addresses. A link is heard by its words, a file path by its
    file name, and a uuid by its first four characters. */
function spokenText(markdown, filePaths) {
  // An inert document: a detached element would fetch the images again.
  var doc = new DOMParser().parseFromString(renderMarkdown(markdown, filePaths), 'text/html');
  var out = '';
  // End a block as a sentence, or a heading runs into the text below it.
  function endBlock() {
    out = out.replace(/\s+$/, '');
    if (out && !/[.!?;:,]$/.test(out)) out += '.';
    if (out) out += ' ';
  }
  function walk(node) {
    for (var c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        c.nodeValue.split('\n').forEach(function(line, i) {
          if (i > 0) endBlock();
          out += line;
        });
        continue;
      }
      if (c.nodeType !== 1) continue;
      if (UNSPOKEN_TAGS[c.tagName.toUpperCase()]) {
        if (c.tagName === 'PRE' || c.tagName === 'TABLE') endBlock();
        continue;
      }
      var block = BLOCK_TAGS[c.tagName];
      if (block) endBlock();
      if (c.tagName === 'LI' && node.tagName === 'OL') {
        out += (c.value || node.start + Array.prototype.indexOf.call(node.children, c)) + '. ';
      }
      walk(c);
      if (block) endBlock();
    }
  }
  walk(doc.body);
  endBlock();
  out = out
    .replace(/(?:https?:\/\/|www\.)[^\s]+/gi, ' ')
    .replace(/(^|[\s("'])(?:~|\.{1,2})?\/(?:[\w.@+-]+\/)*([\w.@+-]+)/g, '$1$2')
    .replace(/(^|[\s("'])(?:[\w.@+-]+\/)+([\w@+-][\w.@+-]*\.[a-z]\w*)/gi, '$1$2')
    .replace(/(?:\buuid:?\s+)?\b([0-9a-f]{4})[0-9a-f]{4}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, function(_, head) {
      return 'uuid ' + head.split('').join(' ');
    })
    .replace(/\s+/g, ' ').trim();
  return /[^\s\d.,:;!?()'"-]/.test(out) ? out : '';
}

// --- TTS queue: speak verbal replies sequentially without interrupting ---

function speakNextQueued() {
  var next = ttsQueue.shift();
  console.log('[' + ts() + '] TTS queue: playing next (' + ttsQueue.length + ' remaining)');
  speakVerbalReply(next.text, next.quickReplies, next.shown);
}

/** `shown`: the quick replies are on screen already, or were answered since. */
function speakVerbalReply(text, quickReplies, shown) {
  // Stop mic before TTS to prevent conflict and runaway restart loop
  stopListening();
  var hasQuickReplies = quickReplies && quickReplies.length > 0;
  var onDone = function() {
    // Drain queue: if more replies arrived while speaking, play the next one
    if (ttsQueue.length > 0) {
      speakNextQueued();
      return;
    }
    if (hasQuickReplies && !shown) enableInput(quickReplies);
    // Resume listening if voice mode is on
    if (voiceMode) {
      micRetryCount = 0;
      setTimeout(startListening, 200);
    }
  };
  // For progress messages (no quick replies), append "Be right back" so the
  // user knows the agent is still working. For replies, append "Let me know."
  var spokenText = (!hasQuickReplies && text) ? text + ' Be right back.' : (hasQuickReplies && text) ? text + ' Let me know.' : text;
  if (ttsUnlocked) {
    // TTS warmup succeeded — auto-play
    speakText(spokenText, onDone);
  } else {
    // TTS warmup did not succeed (likely iframe restriction on iOS).
    // Pulse the bubble's play button so user gesture unlocks TTS.
    pulseLastTtsButton(onDone);
    setTimeout(startListening, 300); // there may be no tap
  }
}

// --- Connection status (no-op, status conveyed via input disabled state) ---

function setStatus(state) {}

// --- WebSocket connection with exponential backoff ---

// A restart (crash, /mcp reconnect) brings the server back in about a second,
// so the first FAST_RETRY_WINDOW of an outage retries every FAST_RETRY_DELAY:
// the chat is back within a quarter second of the server instead of waiting
// out a doubling timer. Past the window the server is really down, and the
// delay doubles from BACKOFF_INITIAL to BACKOFF_MAX.
var FAST_RETRY_DELAY = 250;
var FAST_RETRY_WINDOW = 15000;
var BACKOFF_INITIAL = 1000;
var BACKOFF_MAX = 30000;
var backoffDelay = BACKOFF_INITIAL;
var outageStart = null; // Date.now() of the first failed/closed socket in this outage
var reconnectTimer = null;
var hasConnectedBefore = false;
var connectQuickReplies = null; // deferred until historyEnd

// --- History replay for browser reconnect ---

function replayHistory(history) {
  console.log('[' + ts() + '] Replaying ' + history.length + ' history events');
  clearMessages();

  // First pass: classify every user-message ID by what the log records, so a
  // reconnecting tab rebuilds what a live tab is showing:
  //   deleted  — withdrawn before the agent saw it; skipped entirely
  //   read     — userMessagesRead: proven received; normal bubble
  //   consumed — handed over but never proven; still a pending bubble, minus
  //              Delete (data-handed-over)
  //   neither  — still queued; plain pending bubble
  var deletedIds = {};
  var consumedIds = {};
  var readIds = {};
  for (var k = 0; k < history.length; k++) {
    var hev = history[k];
    if (hev.type === 'userMessageDeleted' && hev.id) {
      deletedIds[hev.id] = true;
    } else if (hev.type === 'userMessagesConsumed' && hev.ids) {
      for (var ki = 0; ki < hev.ids.length; ki++) {
        consumedIds[hev.ids[ki]] = true;
      }
    } else if (hev.type === 'userMessagesRead' && hev.ids) {
      for (var kr = 0; kr < hev.ids.length; kr++) {
        readIds[hev.ids[kr]] = true;
      }
    }
  }

  var pendingReplies = null; // quick_replies from the most recent agent/verbal/draw event

  for (var i = 0; i < history.length; i++) {
    var event = history[i];
    switch (event.type) {
      case 'profile':
        rememberPerson(event.profile, event.was);
        break;
      case 'joined':
      case 'left':
        addPersonLine(event.profile.name + ' ' + event.type);
        break;
      case 'agentMessage':
        if (event.text || (event.files && event.files.length > 0)) {
          addBubble(event.text, 'agent', event.files, null, event.ts, undefined, event.seq, isForkableTool(event.agent_tool_name), event.file_paths);
        }
        pendingReplies = (event.quick_replies && event.quick_replies.length > 0) ? event.quick_replies : null;
        break;
      case 'userMessage':
        if (event.id && deletedIds[event.id]) {
          // Message was unsent before the agent ever saw it \u2014 skip the bubble
          // entirely so reconnecting tabs match live state.
          break;
        }
        // Freeze unchosen quick replies from the preceding agent message
        if (pendingReplies) {
          var chosenText = event.text || '';
          var remaining = [];
          for (var j = 0; j < pendingReplies.length; j++) {
            if (pendingReplies[j] !== chosenText) {
              remaining.push(pendingReplies[j]);
            }
          }
          if (remaining.length > 0) {
            appendFrozenReplies(remaining);
          }
          pendingReplies = null;
        }
        if (event.text || (event.files && event.files.length > 0)) {
          var view = userMessageView(event.text);
          var isVoiceMsg = view.voice;
          var displayText = view.display;
          // Only pass the ID while the message is still unread \u2014 that's what
          // gives the bubble its pending styling and its "\u22ef" menu. A
          // proven-read message renders as a plain bubble, matching what every
          // other tab is showing.
          var stillPending = event.id && !readIds[event.id];
          signBubble(addBubble(displayText, 'user', event.files, isVoiceMsg ? 'voice' : null, event.ts, stillPending ? event.id : undefined, undefined, undefined, event.file_paths), event);
          // Handed over but never proven: same pending bubble, no Delete.
          if (stillPending && consumedIds[event.id]) {
            markMessagesHandedOver([event.id]);
          }
        }
        break;
      case 'verbalReply':
        if (event.text || (event.files && event.files.length > 0)) {
          var hasReplies = event.quick_replies && event.quick_replies.length > 0;
          addBubble(event.text, 'agent', event.files, hasReplies ? 'voice lmk' : 'voice brb', event.ts, undefined, event.seq, isForkableTool(event.agent_tool_name), event.file_paths);
        }
        pendingReplies = (event.quick_replies && event.quick_replies.length > 0) ? event.quick_replies : null;
        break;
      case 'mcpApp':
        // A tool's page (mcp-app.js). Leaves pendingReplies alone: the page
        // is not the agent's turn, so the agent's chips stay as they were.
        if (typeof renderMcpApp === 'function') renderMcpApp(event);
        break;
      case 'mcpAppCall':
        // A page ran one of its tools (step 2): a small line, user's side.
        if (typeof renderMcpAppCall === 'function') renderMcpAppCall(event);
        break;
    }
  }
}

// --- WebSocket connection ---

function teardown() {
  if (activeWs) {
    activeWs.onopen = null;
    activeWs.onmessage = null;
    activeWs.onclose = null;
    activeWs.onerror = null;
    activeWs.close();
    activeWs = null;
  }
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (reconnectTimer !== null) return;
  if (outageStart === null) outageStart = Date.now();
  var delay;
  if (Date.now() - outageStart < FAST_RETRY_WINDOW) {
    delay = FAST_RETRY_DELAY;
  } else {
    delay = backoffDelay;
    backoffDelay = Math.min(backoffDelay * 2, BACKOFF_MAX);
  }
  reconnectTimer = setTimeout(function () {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect() {
  teardown();
  setStatus('connecting');

  var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  var basePath = location.pathname.replace(/\/+$/, '');
  var wsUrl = proto + '//' + location.host + basePath + '/ws?cursor=' + lastSeq;
  var ws = new WebSocket(wsUrl);
  activeWs = ws;

  ws.onopen = function () {
    console.log('[' + ts() + '] WebSocket onopen');
    setStatus('connected');
    ws._opened = true;
    sendMe();
    typingSaidAt = 0;
    forgetTypists();
    backoffDelay = BACKOFF_INITIAL;
    outageStart = null;
    if (!motdShown && window.parent !== window) {
      motdShown = true;
      addBubble('Tip: say **stop** to interrupt, or start a message with **`/clear-and-then `** (wipe) or **`/compact-and-then `** (summarise) to reset the agent context and hand it the rest as its next instruction.', 'system');
    }
  };

  ws.onmessage = function (event) {
    if (ws !== activeWs) return;
    var data = JSON.parse(event.data);

    // Track cursor for reconnect — events carry a seq number.
    if (data.seq) {
      lastSeq = data.seq;
    }

    switch (data.type) {
      case 'shared':
        setSharedChat();
        break;

      case 'profile':
        rememberPerson(data.profile, data.was);
        break;

      case 'joined':
      case 'left':
        addPersonLine(data.profile.name + ' ' + data.type);
        arrangePeople();
        break;

      case 'typing':
        handleTyping(data);
        break;

      case 'connected':
        amTeammate = !!data.teammate;
        if (data.shared) setSharedChat();
        console.log('[' + ts() + '] Connected event received');
        setStatus('connected');
        var isReconnect = hasConnectedBefore;
        var label = hasConnectedBefore ? 'Reconnected' : 'Connected';
        if (!hasConnectedBefore) {
          label += ' \u00b7 [agent-chat](https://github.com/choonkeat/agent-chat)';
        }
        if (data.version) {
          var pageVersion = typeof SERVER_VERSION !== 'undefined' ? SERVER_VERSION : '';
          if (pageVersion && pageVersion !== data.version) {
            label += ' \u00b7 server v' + data.version + ' \u00b7 page v' + pageVersion;
          } else {
            label += ' \u00b7 v' + data.version;
          }
        }
        addSystemBubble(label);
        // The server's AGENT_CHAT_PROMPTS_FILE is broken or older than the
        // built-in rules. Once per page load, like the MOTD tip beside it.
        if (data.rulesNotice && !isReconnect) {
          addBubble(data.rulesNotice, 'system');
        }
        // A log was asked for and cannot be written.
        if (data.chatlogNotice && !isReconnect) {
          addBubble(data.chatlogNotice, 'system');
        }
        hasConnectedBefore = true;
        // History is now streamed as individual events after connect — no replay needed.
        // Defer quick replies until historyEnd — showing them now would
        // cause freezeCurrentReplies to freeze the wrong replies when
        // history events stream in.
        connectQuickReplies = data.quickReplies || null;
        // History streams in as ordinary events from here until historyEnd,
        // finished runs and all. Keep the ding quiet until it's live.
        historyStreaming = true;
        // Don't steal focus on a background reconnect; do focus on first connect.
        // Starter mode never does: it is a box on someone else's page.
        enableInput(undefined, !isReconnect && !starterMode);
        if (starterMode) starterConnected();
        break;

      case 'historyEnd':
        historyStreaming = false;
        historyLoaded = true;
        // busySince is deliberately left alone. A run already in flight when
        // this browser connected began at the timestamp showLoading read out of
        // the replayed history, and that is the wait the user is sitting
        // through -- restarting the clock here is what kept a phone, which
        // reconnects every time its screen comes back on, silent through every
        // long run it ever waited for.
        // History replay complete — show deferred quick replies if the
        // event stream didn't already set them (e.g. reconnect with no
        // missed events, or last event was an agentMessage with replies).
        if (connectQuickReplies && connectQuickReplies.length > 0) {
          var existing = quickReplies.querySelectorAll('.chip');
          if (existing.length === 0) {
            enableInput(connectQuickReplies);
          }
        }
        connectQuickReplies = null;
        if (aloudMissed && !wasHeard(aloudMissed)) hear(aloudMissed);
        aloudMissed = null;
        break;

      case 'agentMessage':
        console.log('[' + ts() + '] Agent message received: "' + data.text + '"');
        addAgentMessage(data.text || '', data.files, null, data.ts, data.seq, isForkableTool(data.agent_tool_name), data.file_paths);
        // With quick_replies: agent is waiting for input — show replies, hide loading
        // Without quick_replies: progress update — loading stays visible
        if (data.quick_replies && data.quick_replies.length > 0) {
          enableInput(data.quick_replies);
        }
        hearReply(data);
        break;

      case 'verbalReply':
        console.log('[' + ts() + '] Verbal reply received: "' + data.text + '", ttsUnlocked=' + ttsUnlocked + ', isSpeaking=' + isSpeaking);
        var isProgress = !(data.quick_replies && data.quick_replies.length > 0);
        addAgentMessage(data.text || '', data.files, isProgress ? 'voice brb' : 'voice lmk', data.ts, data.seq, isForkableTool(data.agent_tool_name), data.file_paths);
        if (aloudMode) {
          if (!isProgress) enableInput(data.quick_replies);
          hearReply(data);
        } else if (isSpeaking) {
          console.log('[' + ts() + '] TTS busy — queuing reply');
          ttsQueue.push({ text: data.text || '', quickReplies: data.quick_replies });
        } else if (voiceMode && spokenWaiting()) {
          // The user is in the middle of a message: do not talk over them.
          if (!isProgress) enableInput(data.quick_replies);
          ttsQueue.push({ text: data.text || '', quickReplies: data.quick_replies, shown: true });
        } else {
          speakVerbalReply(data.text || '', data.quick_replies);
        }
        break;

      case 'mcpApp':
        // A tool's page, sent by `agent-chat wrap` (mcp-app.js).
        if (typeof renderMcpApp === 'function') renderMcpApp(data);
        break;

      case 'mcpAppCall':
        if (typeof renderMcpAppCall === 'function') renderMcpAppCall(data);
        break;

      case 'userMessage':
        // Server broadcast of a user message — display the bubble now.
        forgetTypist(typistKey(data.from_id, data.from));
        // Freeze any active quick replies (unchosen ones stay in log).
        // The chip's words are the instruction; a reset command in front of
        // them is not part of what was chosen.
        var liveView = userMessageView(data.text);
        // Whether this is the message this browser is waiting on, decided
        // before adoptUnsentBubble takes it off the list. Anything else — a
        // message pushed in by another agent, another tab's, a reconnect's
        // replay — must leave the box alone: it may hold an unsent draft.
        var waitingForOwn = awaitingEcho.length > 0 && data.sender !== 'session';
        var ownEcho = waitingForOwn && echoMatches(awaitingEcho[0].displayText, liveView.display);
        freezeCurrentReplies(liveView.cmd ? clearInstruction(data.text) : data.text);
        // Reset scroll flag before addBubble so scrollToBottom succeeds.
        isUserScrolledUp = false;
        if (data.text || (data.files && data.files.length > 0)) {
          var isVoiceMsg = liveView.voice;
          var displayText = liveView.display;
          // This browser may have drawn the message already, on its way out \u2014
          // then the server's copy only brings the id, and there is nothing to
          // draw. Pass the id otherwise, so addBubble marks the bubble pending
          // until userMessagesConsumed clears it.
          if (!adoptUnsentBubble(displayText, data)) {
            var drawn = addBubble(displayText, 'user', data.files, isVoiceMsg ? 'voice' : null, data.ts, data.id, undefined, undefined, data.file_paths);
            signBubble(drawn, data);
            hearOthers(drawn, displayText, data.file_paths, data.ts);
          }
        }
        // Unlock the box now that our message is confirmed. Never empty it:
        // handleSend already did, and whatever is there now was typed since
        // (a chip's send does not lock the box) or is a draft.
        if (chatInput.readOnly && (ownEcho || !awaitingEcho.length)) {
          chatInput.readOnly = false;
          chatInput.classList.remove('sending');
          sendBtn.disabled = false;
          sendBtn.classList.remove('sending');
        }
        updateSendButton(); // re-disable if uploads still pending
        // Show loading — agent is now processing the user's message.
        // Also ensures correct state after replay for new/reconnecting browsers.
        showLoading();
        scrollToBottom(true);
        break;

      case 'userMessagesConsumed':
        // The queue handed these off to a waiting request. No proof anything
        // received them, so the bubble stays unread — only Delete drops off.
        markMessagesHandedOver(data.ids || []);
        break;

      case 'userMessagesRead':
        // The agent made another chat-tool call after the hand-over, which
        // proves it arrived. NOW the bubble stops being pending.
        markMessagesRead(data.ids || []);
        break;

      case 'userMessageDeleted':
        // Some tab (or this one) unsent a pending message before the agent
        // saw it — drop the bubble everywhere.
        if (data.id) {
          var deleted = messages.querySelector('.bubble.user[data-msg-id="' + data.id + '"]');
          if (deleted) { removePendingMenuBtn(deleted); deleted.remove(); }
        }
        break;

      case 'unsendFailed':
        // The agent had already drained the message before our unsend
        // request reached the server. The matching bubble has either
        // already flipped to consumed or is about to — log and leave it.
        console.log('[' + ts() + '] unsend failed for id=' + data.id + ' (agent already read it)');
        break;

      case 'secretPending':
        if (window.handleSecretPending) window.handleSecretPending(data.requests);
        break;

      case 'historyRedacted':
        // A secret just saved was already in earlier messages; the server
        // has hidden it there (redact.go). Reload to show the cleaned history.
        location.reload();
        break;

      case 'exportRequest':
        // Server is requesting a self-contained HTML export. Build it and
        // POST back; the server writes it to the agent's target path.
        handleExportRequest(data.token, data.image_mode);
        break;

      case 'messageQueued':
        // A `/clear …` is mid-flight: the marker and instruction are recorded,
        // so the file is now complete and the resume line can name it.
        if (pendingClearResume) {
          pendingClearResume = false;
          typeClearResumeLine();
          break;
        }
        // A `/compact …` is mid-flight. The agent keeps its (summarised)
        // memory, so there is no file to name — only the wake-up nudge, held
        // back until the summary has had time to finish.
        if (pendingCompactResume) {
          pendingCompactResume = false;
          setTimeout(typeCompactResumeLine, compactNudgeDelayMs);
          break;
        }
        // Server confirmed the message is in the queue — now safe to
        // tell the parent frame so it can trigger check_messages.
        if (pendingNotifyParent) {
          // One wake-up line for every path: the stop word itself is the
          // queued message, so the agent reads "stop" and asks from there.
          var nudgeText = chatNudgeText;
          if (window.parent !== window) {
            if (pendingInterrupt) {
              // Voice interrupt: send Esc-Esc to abort current tool, then
              // nudge agent to check_messages so it sees the stop request.
              window.parent.postMessage({ type: 'agent-chat-interrupt', text: nudgeText }, '*');
            } else {
              var msg = { type: 'agent-chat-first-user-message' };
              // First message includes hint text for the parent to type into the terminal.
              if (!firstMessageSent) {
                msg.text = nudgeText;
                firstMessageSent = true;
                writeFirstMessageSent(true);
              }
              window.parent.postMessage(msg, '*');
            }
          } else if (!warningShown) {
            // Parent not connected — show warning bubble with instructions (once).
            warningShown = true;
            addBubble('Type `check_messages` in your agent terminal to connect this chat. You only need to do this once.', 'agent', null, 'warning');
          }
          pendingInterrupt = false;
          pendingNotifyParent = false;
        }
        break;
    }
  };

  ws.onclose = function () {
    if (ws !== activeWs) return;
    console.log('[' + ts() + '] WebSocket closed, reconnecting...');
    // Only a socket that was open counts as a disconnect. A retry that never
    // connected adds nothing, or fast retries would flood the chat.
    if (ws._opened) addSystemBubble('Disconnected');
    teardown();
    setStatus('connecting');
    scheduleReconnect();
  };

  ws.onerror = function () {
    if (ws !== activeWs) return;
    console.log('[' + ts() + '] WebSocket error');
  };
}

// --- Export / Download ---

// Convert a Blob to a base64 data URI.
function blobToDataURL(blob) {
  return new Promise(function (resolve, reject) {
    var fr = new FileReader();
    fr.onload = function () { resolve(fr.result); };
    fr.onerror = function () { reject(fr.error); };
    fr.readAsDataURL(blob);
  });
}

// Render `blob` (an image) into a JPEG thumbnail capped at maxW x maxH and
// return a data URI. Used by image_mode="thumbnail" to keep exports compact.
async function blobToThumbnailDataURL(blob, maxW, maxH) {
  var bitmap = typeof createImageBitmap === 'function'
    ? await createImageBitmap(blob)
    : await new Promise(function (resolve, reject) {
        var img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = reject;
        img.src = URL.createObjectURL(blob);
      });
  var ratio = Math.min(maxW / bitmap.width, maxH / bitmap.height, 1);
  var w = Math.max(1, Math.round(bitmap.width * ratio));
  var h = Math.max(1, Math.round(bitmap.height * ratio));
  var canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Fetch every <img> inside `root` whose src is not already a data: URI and
// rewrite the src in-place. mode="fullsize" inlines the original bytes;
// mode="thumbnail" downsamples to a small JPEG via canvas.
async function inlineImagesIn(root, mode) {
  var imgs = root.querySelectorAll('img');
  await Promise.all(Array.from(imgs).map(async function (img) {
    var src = img.getAttribute('src');
    if (!src || src.indexOf('data:') === 0) return;
    try {
      var resp = await fetch(src);
      if (!resp.ok) return;
      var blob = await resp.blob();
      var dataUrl;
      if (mode === 'thumbnail') {
        dataUrl = await blobToThumbnailDataURL(blob, 300, 200);
      } else {
        dataUrl = await blobToDataURL(blob);
      }
      img.setAttribute('src', dataUrl);
    } catch (e) {
      console.warn('inlineImagesIn: failed for', src, e);
    }
  }));
}

// Replace .file-attachment-link <a> elements (non-image attachments) with a
// plain <span> carrying the same filename text. The original href points to
// /uploads/... which won't resolve outside the agent-chat server, so leaving
// the link in place would render as a broken click target.
function dehrefFileLinks(root) {
  var links = root.querySelectorAll('a.file-attachment-link');
  for (var i = 0; i < links.length; i++) {
    var a = links[i];
    var span = document.createElement('span');
    span.className = 'file-attachment-link';
    span.textContent = a.textContent;
    a.parentNode.replaceChild(span, a);
  }
}

// Strip the interactive controls a static export can't drive.
// The look of a shared chat (style.css, "People in a shared chat") for the
// export's fixed dark colours.
var SHARED_EXPORT_CSS = '.chat.shared{padding:0 36px;}'
  + '.renamed{align-self:center;color:#999;font-size:0.72rem;padding:0.5rem;text-align:center;overflow-wrap:anywhere;}'
  + '.bubble.named{margin-top:1.6rem;}'
  + '.shared .bubble.run-first:not(.named){margin-top:0.7rem;}'
  + '.bubble.user.mate{align-self:flex-start;background:#1e3a5f;color:#e0edff;border-bottom-right-radius:12px;border-bottom-left-radius:3px;}'
  + '.bubble.user.mate .bubble-menu-btn{left:auto;right:-32px;}'
  + '.from-name{position:absolute;left:12px;bottom:100%;max-width:min(60vw,640px);padding-bottom:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#999;font-size:0.72rem;line-height:1.4;}'
  + '.from-name.session{display:flex;white-space:pre;}.from-name.session>:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;}.from-name.session>:last-child{flex:none;}'
  + '.avatar{position:absolute;bottom:0;left:-36px;width:28px;height:28px;border-radius:50%;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:600;color:#fff;}'
  + '.bubble.user:not(.mate)>.avatar{left:auto;right:-36px;}'
  + '.avatar img{width:100%;height:100%;object-fit:cover;}.avatar.logo{background:#fff;}.avatar.logo img{width:17px;height:17px;object-fit:contain;}'
  + '.avatar.emoji{background:#374151;font-size:16px;}';

function stripLiveControls(root) {
  var btns = root.querySelectorAll('.bubble-menu-btn, .bubble-pending-menu');
  for (var i = 0; i < btns.length; i++) btns[i].remove();
}

// Walk the live messages DOM and produce a self-contained HTML export. All
// non-data: <img> srcs are fetched and inlined as base64. Returns the full
// HTML string. opts.imageMode = "fullsize" (default) | "thumbnail".
async function buildExportHtml(opts) {
  var imageMode = (opts && opts.imageMode) || 'fullsize';
  var children = messages.children;
  var items = [];

  for (var i = 0; i < children.length; i++) {
    var b = children[i];
    if (b.id === 'loading-bubble') {
      // Its icon belongs to the run of agent messages it ends.
      var icon = b.querySelector('.avatar');
      var prior = b.previousElementSibling;
      if (icon && prior && prior.classList.contains('agent')) {
        items.push(items.pop().replace(/<\/div>$/, icon.outerHTML + '</div>'));
      }
      continue;
    }

    // Elapsed time labels
    if (b.classList.contains('elapsed-time')) {
      items.push('<div class="elapsed-time">' + b.textContent + '</div>');
      continue;
    }

    if (b.classList.contains('renamed')) {
      var renamed = document.createElement('div');
      renamed.className = 'renamed';
      renamed.textContent = b.textContent;
      items.push(renamed.outerHTML);
      continue;
    }

    // Frozen quick-reply chips
    if (b.classList.contains('frozen-replies')) {
      items.push('<div class="frozen-replies">' + b.innerHTML + '</div>');
      continue;
    }

    if (!b.classList.contains('bubble')) continue;

    var role = b.classList.contains('user') ? 'user' : b.classList.contains('system') ? 'system' : 'agent';
    var voice = b.classList.contains('voice') ? ' voice' : '';
    // Clone before inlining so we don't bloat the live DOM with multi-MB
    // data URIs.
    var bubbleClone = b.cloneNode(true);
    // The live "⋯" is bound to handlers that don't exist in a static export —
    // drop it and emit a fresh one the export's own inline script drives
    // (Copy as markdown everywhere, plus Speak aloud on agent bubbles).
    stripLiveControls(bubbleClone);
    bubbleClone.insertAdjacentHTML('beforeend',
      '<button class="bubble-menu-btn" title="More actions">' + ICON_DOTS + '</button>');
    dehrefFileLinks(bubbleClone);
    await inlineImagesIn(bubbleClone, imageMode);
    // The markdown source travels with the bubble so Copy hands back what was
    // sent rather than the rendered text. innerHTML alone would drop the
    // clone's dataset, so it is re-emitted as an attribute here.
    var md = b.dataset.md || '';
    items.push('<div class="bubble ' + role + voice + ['mate', 'named', 'run-first', 'run-last'].filter(function (c) { return b.classList.contains(c); }).map(function (c) { return ' ' + c; }).join('') + '"'
      + (md ? ' data-md="' + escapeAttr(md) + '"' : '') + '>'
      + bubbleClone.innerHTML + '</div>');
  }

  var html = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat Export</title><style>'
    + 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#1a1a2e;color:#e0e0e0;margin:0;padding:2rem;display:flex;justify-content:center;}'
    + '.chat{max-width:800px;width:100%;display:flex;flex-direction:column;gap:0.4rem;}'
    + '.bubble{max-width:80%;padding:0.5rem 0.75rem;border-radius:12px;font-size:0.9rem;line-height:1.45;word-wrap:break-word;}'
    + '.bubble.agent{align-self:flex-start;background:#16213e;color:#e0e0e0;border-bottom-left-radius:3px;position:relative;}'
    + '.bubble.user{align-self:flex-end;background:#2563eb;color:#fff;border-bottom-right-radius:3px;position:relative;}'
    + '.bubble.user.voice{background:#7c3aed;}'
    + (sharedChat || hasSessionMessage ? SHARED_EXPORT_CSS : '')
    + '.bubble.agent.voice{background:#1e293b;border-left:3px solid #7c3aed;}'
    + '.bubble.system{align-self:center;color:#666;font-size:0.75rem;position:relative;}'
    + '.system-collapse-counter{align-self:center;color:#666;font-size:0.65rem;padding:0.15rem 0.5rem;opacity:0.5;}'
    + '.bubble code{background:rgba(255,255,255,0.1);padding:0.1rem 0.3rem;border-radius:3px;font-size:0.85em;}'
    + '.bubble pre{background:rgba(0,0,0,0.3);padding:0.5rem;border-radius:6px;overflow-x:auto;margin:0.3rem 0;}'
    + '.bubble pre code{background:none;padding:0;font-size:inherit;}'
    + '.bubble h1,.bubble h2,.bubble h3,.bubble h4,.bubble h5,.bubble h6{margin:0.4rem 0 0.2rem;line-height:1.3;}'
    + '.bubble h1{font-size:1.3em;}.bubble h2{font-size:1.15em;}.bubble h3{font-size:1.05em;}.bubble h4,.bubble h5,.bubble h6{font-size:0.95em;}'
    + '.bubble hr{border:none;border-top:1px solid rgba(255,255,255,0.15);margin:0.4rem 0;}'
    + '.bubble ul,.bubble ol{margin:0.2rem 0;padding-left:1.2em;}.bubble li{margin:0.1rem 0;}'
    + '.bubble a{color:#93c5fd;text-decoration:underline;}'
    + '.bubble.user a{color:#fff;}'
    + '.bubble table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse;margin:0.3rem 0;font-size:0.85em;}'
    + '.bubble th,.bubble td{border:1px solid rgba(255,255,255,0.15);padding:0.25rem 0.5rem;}'
    + '.bubble th{background:rgba(255,255,255,0.08);font-weight:600;}'
    + '.elapsed-time{align-self:center;color:#666;font-size:0.65rem;padding:0.15rem 0.5rem;opacity:0.6;}'
    + '.file-thumb{max-width:300px;max-height:200px;border-radius:6px;cursor:pointer;margin-top:0.3rem;}'
    + '.file-attachment-link{color:#93c5fd;text-decoration:underline;display:inline-block;margin-top:0.3rem;}'
    + '.hl-k{color:#c792ea;}.hl-s{color:#c3e88d;}.hl-c{color:#6a737d;font-style:italic;}.hl-n{color:#f78c6c;}'
    + '.frozen-replies{display:flex;flex-direction:row;justify-content:flex-end;gap:0.5rem;padding:0.2rem 0;flex-wrap:wrap;}'
    + '.frozen-replies .chip{padding:0.35rem 0.9rem;font-size:0.8rem;font-weight:500;border:1px solid rgba(255,255,255,0.15);border-radius:16px;background:transparent;color:#999;cursor:default;}'
    + '.bubble-menu-btn{position:absolute;right:-32px;bottom:4px;width:24px;height:24px;border:1.5px solid #666;border-radius:50%;background:transparent;color:#666;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;opacity:0.4;transition:opacity 0.15s,color 0.15s,border-color 0.15s;}'
    + '.bubble.user .bubble-menu-btn{right:auto;left:-32px;}'
    + '.bubble-menu-btn:hover{opacity:1;color:#999;border-color:#999;}'
    + '.bubble-menu-btn.playing{opacity:1;color:#7c3aed;border-color:#7c3aed;animation:ttsPulse 1s ease-in-out infinite;}'
    + '@keyframes ttsPulse{0%,100%{opacity:0.7;}50%{opacity:1;}}'
    + '.bubble-menu-btn svg{width:14px;height:14px;fill:currentColor;}'
    + '.bubble-menu{position:fixed;min-width:190px;background:#16213e;border:1px solid rgba(255,255,255,0.12);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,0.5);overflow:hidden;z-index:1000;}'
    + '.bubble-menu button{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:0 16px;background:transparent;border:none;color:#e0e0e0;font-size:0.9rem;cursor:pointer;text-align:left;}'
    + '.bubble-menu button:hover{background:rgba(255,255,255,0.08);}'
    + '.bubble-menu-ic{display:inline-flex;width:18px;justify-content:center;opacity:0.85;}'
    + '.bubble-menu-ic svg{width:15px;height:15px;}'
    + '#copy-toast{position:fixed;left:50%;bottom:32px;transform:translate(-50%,8px);padding:0.45rem 0.9rem;border-radius:16px;background:#16213e;border:1px solid rgba(255,255,255,0.12);color:#e0e0e0;font-size:0.8rem;box-shadow:0 8px 24px rgba(0,0,0,0.5);opacity:0;pointer-events:none;transition:opacity 0.15s,transform 0.15s;z-index:1100;}'
    + '#copy-toast.show{opacity:1;transform:translate(-50%,0);}'
    + '#copy-toast.failed{color:#fca5a5;border-color:#fca5a5;}'
    + '</style></head><body><div class="chat' + (sharedChat || hasSessionMessage ? ' shared' : '') + '">'
    + items.join('\n')
    + '</div><script>'
    + '(function(){'
    + 'function splitChunks(t){var c=[],s="",ss=t.split(/(?<=[.!?])\\s+/);for(var i=0;i<ss.length;i++){if((s+ss[i]).length>800&&s){c.push(s);s="";}s+=(s?" ":"")+ss[i];}if(s)c.push(s);return c.length?c:[t];}'
    + 'function speak(text,done){'
    + 'if(typeof speechSynthesis==="undefined"){done();return;}'
    + 'speechSynthesis.cancel();'
    + 'var chunks=splitChunks(text),d=false;'
    + 'function fin(){if(d)return;d=true;done();}'
    + 'function next(i){if(d||i>=chunks.length){fin();return;}var u=new SpeechSynthesisUtterance(chunks[i]);u.rate=1;u.onend=function(){next(i+1);};u.onerror=function(){fin();};speechSynthesis.speak(u);}'
    + 'setTimeout(function(){next(0);},100);'
    + '}'
    // Every bubble's "⋯" menu, driven by ONE delegated listener rather than a
    // handler per bubble. Copy as markdown hands back the source stashed in
    // data-md; Speak aloud (agent bubbles only) keeps the pulsing "playing"
    // state the standalone play button used to carry.
    + 'var ICON_COPY=' + JSON.stringify(ICON_COPY) + ',ICON_SPEAK=' + JSON.stringify(ICON_SPEAK) + ';'
    + 'var openMenu=null;'
    + 'function closeMenu(){if(openMenu){openMenu.remove();openMenu=null;}}'
    + 'function mkRow(a,l,ic){var b=document.createElement("button");b.type="button";b.setAttribute("data-action",a);'
    + "b.innerHTML='<span class=\"bubble-menu-ic\">'+ic+'</span><span>'+l+'</span>';return b;}"
    + 'function openMenuFor(btn){var bubble=btn.closest(".bubble");if(!bubble)return;'
    + 'var m=document.createElement("div");m.className="bubble-menu";m.ownerBtn=btn;'
    + 'm.appendChild(mkRow("copy","Copy as markdown",ICON_COPY));'
    + 'if(bubble.classList.contains("agent"))m.appendChild(mkRow("speak","Speak aloud",ICON_SPEAK));'
    + 'document.body.appendChild(m);'
    + 'var r=btn.getBoundingClientRect(),mr=m.getBoundingClientRect(),top=r.bottom+6,left=r.left;'
    + 'if(left+mr.width>window.innerWidth-8)left=window.innerWidth-8-mr.width;if(left<8)left=8;'
    + 'if(top+mr.height>window.innerHeight-8)top=r.top-6-mr.height;if(top<8)top=8;'
    + 'm.style.top=top+"px";m.style.left=left+"px";openMenu=m;}'
    // Same two clipboard routes as the live UI: the modern API first, an
    // off-screen textarea + execCommand when a host page's Permissions Policy
    // or a plain-http origin rules it out.
    + 'function copyText(t,cb){function fb(){var ok=false;var ta=document.createElement("textarea");ta.value=t;'
    + 'ta.setAttribute("readonly","");ta.style.position="fixed";ta.style.top="-1000px";ta.style.opacity="0";'
    + 'document.body.appendChild(ta);try{ta.select();ta.setSelectionRange(0,ta.value.length);ok=document.execCommand("copy");}'
    + 'catch(e){ok=false;}ta.remove();cb(ok);}'
    + 'if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){cb(true);},fb);return;}fb();}'
    + 'function toast(ok){var t=document.getElementById("copy-toast");'
    + 'if(!t){t=document.createElement("div");t.id="copy-toast";document.body.appendChild(t);}'
    + 't.textContent=ok?"Copied as markdown":"Copy failed";t.classList.toggle("failed",!ok);t.classList.add("show");'
    + 'clearTimeout(t.hideTimer);t.hideTimer=setTimeout(function(){t.classList.remove("show");},1600);}'
    + 'document.addEventListener("click",function(e){var t=e.target;if(!t||!t.closest){closeMenu();return;}'
    + 'var row=t.closest(".bubble-menu button[data-action]");'
    + 'if(row){var owner=openMenu&&openMenu.ownerBtn,bubble=owner&&owner.closest(".bubble");closeMenu();if(!bubble)return;'
    + 'var a=row.getAttribute("data-action");'
    + 'if(a==="copy"){copyText(bubble.dataset.md||bubble.innerText,toast);}'
    + 'else if(a==="speak"){if(owner.classList.contains("playing"))return;owner.classList.add("playing");'
    + 'speak(bubble.innerText,function(){owner.classList.remove("playing");});}'
    + 'return;}'
    + 'if(t.closest(".bubble-menu"))return;'
    + 'var btn=t.closest(".bubble-menu-btn");'
    + 'if(btn){var was=openMenu&&openMenu.ownerBtn===btn;closeMenu();if(!was)openMenuFor(btn);return;}'
    + 'closeMenu();});'
    + 'document.addEventListener("keydown",function(e){if(e.key==="Escape")closeMenu();});'
    // Click any image thumbnail to view it full-size in an in-page lightbox
    // overlay. We can't use `window.open(dataURI)` here: modern browsers block
    // top-frame navigation to data: URLs as an XSS/origin-spoof mitigation, so
    // a "new tab" approach silently fails for the inlined images in this export.
    + 'document.addEventListener("click",function(e){'
    + 'var t=e.target;'
    + 'if(!(t&&t.tagName==="IMG"&&t.classList.contains("file-thumb")))return;'
    + 'var lb=document.getElementById("lb-overlay");'
    + 'if(!lb){'
    + 'lb=document.createElement("div");lb.id="lb-overlay";'
    + 'lb.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,0.88);display:none;align-items:center;justify-content:center;z-index:9999;cursor:zoom-out;";'
    + 'var lbImg=document.createElement("img");lbImg.id="lb-img";'
    + 'lbImg.style.cssText="max-width:95vw;max-height:95vh;box-shadow:0 4px 32px rgba(0,0,0,0.5);";'
    + 'lb.appendChild(lbImg);document.body.appendChild(lb);'
    + 'lb.addEventListener("click",function(){lb.style.display="none";});'
    + 'document.addEventListener("keydown",function(ev){if(ev.key==="Escape"){lb.style.display="none";}});'
    + '}'
    + 'document.getElementById("lb-img").src=t.src;'
    + 'lb.style.display="flex";'
    + '});'
    + '})();'
    // IMPORTANT: keep the closing script tag literal SPLIT (see line below).
    // When this app.js is inlined into an outer script block by a host page
    // (e.g. swe-swe playback), the HTML parser scans for the literal byte
    // sequence "<" + "/" + "script" regardless of JS string or comment
    // context, and would prematurely terminate the outer script tag. The
    // split survives both external-script loading and inline embedding.
    // NOTE: this comment must NOT contain the literal closing-tag bytes
    // either, otherwise it self-defeats when inlined.
    + '</' + 'script></body></html>';

  return html;
}

document.getElementById('btn-download').addEventListener('click', async function () {
  var btn = this;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    var html = await buildExportHtml();
    var blob = new Blob([html], { type: 'text/html' });
    var url = URL.createObjectURL(blob);
    var filename = 'chat-export-' + new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-') + '.html';
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  } catch (e) {
    console.error('export failed', e);
  } finally {
    btn.disabled = false;
  }
});

// Handle a server-driven export request: build the HTML and POST it back to
// /api/export so the agent-chat server can write it to the agent's target path.
async function handleExportRequest(token, imageMode) {
  if (!token) return;
  try {
    var html = await buildExportHtml({ imageMode: imageMode });
    await fetch('/api/export?token=' + encodeURIComponent(token), {
      method: 'POST',
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: html,
    });
  } catch (e) {
    console.error('exportRequest failed', e);
    try {
      await fetch('/api/export?token=' + encodeURIComponent(token) + '&error=1', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: String((e && e.message) || e || 'unknown error'),
      });
    } catch (e2) {
      // best effort; the server-side request will time out if we can't report.
    }
  }
}

// --- Playback mode ---

function startPlaybackMode(url) {
  // Hide interactive elements (but keep btn-download visible — recordings are
  // exportable too, and the export logic walks the same DOM that playback
  // populates).
  document.getElementById('input-bar').style.display = 'none';
  document.getElementById('quick-replies').style.display = 'none';
  setStatus('connected');

  fetch(url)
    .then(function (resp) {
      if (!resp.ok) throw new Error('Failed to load events: ' + resp.status);
      return resp.text();
    })
    .then(function (text) {
      var events = text.trim().split('\n').filter(Boolean).map(function (line) {
        return JSON.parse(line);
      });
      if (events.length === 0) {
        addBubble('Chat history is empty.', 'system');
        return;
      }
      replayHistory(events);
    })
    .catch(function (err) {
      addBubble('Playback error: ' + err.message, 'agent');
    });
}

// --- Draft reply from a selection ---
// Select text inside one bubble and a "Draft reply" button appears under the
// end of the selection. It adds the selection to the end of the text box as a
// markdown quote ("> " on every line), then a blank line, with the cursor on
// that blank line. The blank line matters: a line typed directly under a quote
// is pulled into it, and two quotes added back to back would merge into one.
//
// Whole bubble selected → the bubble's own markdown source (data-md), exactly.
// Part of a bubble → the selected piece of the page, turned back into markdown
// (lists, bold, code, links, code blocks, tables, nested quotes). A numbered
// item keeps the number it has on the page.

var draftReplyBtn = null;
var draftReplyRange = null; // the selection the button was shown for

function draftReplyBubbleOf(node) {
  var el = node && (node.nodeType === 1 ? node : node.parentNode);
  var bubble = el && el.closest ? el.closest('.bubble') : null;
  if (!bubble || !bubble.dataset.md) return null;
  if (!bubble.classList.contains('agent') && !bubble.classList.contains('user')) return null;
  return bubble;
}

// The bubble's readable text, without its ⋯ button or attachment chips.
function draftReplyVisibleText(root) {
  var clone = root.cloneNode(true);
  var junk = clone.querySelectorAll('button, .file-attachments');
  for (var i = 0; i < junk.length; i++) junk[i].remove();
  return clone.textContent;
}

function draftReplySqueeze(s) {
  return String(s || '').replace(/\s+/g, '');
}

// Markdown for a DOM node's children. `ctx` carries list depth for indents.
function domToMarkdown(node, ctx) {
  ctx = ctx || { indent: '' };
  var out = '';
  for (var c = node.firstChild; c; c = c.nextSibling) out += domNodeToMarkdown(c, ctx);
  return out;
}

function domNodeToMarkdown(n, ctx) {
  if (n.nodeType === 3) return n.nodeValue;
  if (n.nodeType !== 1) return '';
  var tag = n.tagName.toLowerCase();
  if (tag === 'button' || n.classList.contains('file-attachments')) return '';
  var inner = function () { return domToMarkdown(n, ctx); };
  switch (tag) {
    case 'br': return '\n';
    case 'strong': case 'b': return wrapInline('**', inner());
    case 'em': case 'i': return wrapInline('*', inner());
    case 'code': return '`' + n.textContent + '`';
    case 'pre': {
      var code = n.querySelector('code');
      var m = code && /(?:^|\s)language-(\w+)/.exec(code.className || '');
      var body = n.textContent.replace(/\n$/, '');
      return '\n```' + (m ? m[1] : '') + '\n' + body + '\n```\n';
    }
    case 'a': {
      var text = n.textContent;
      // An autolinked workspace path shows as "@path" — that is how the
      // composer refers to files, so keep it as typed.
      if (n.dataset.filesPath && text.charAt(0) === '@') return text;
      // A [[name]] link shows its brackets, so it quotes back as typed too.
      if (n.dataset.filesPath && /^\[\[.*\]\]$/.test(text)) return text;
      var href = n.dataset.filesPath || n.getAttribute('href') || '';
      if (!href || href === text) return text;
      return '[' + text + '](' + href + ')';
    }
    case 'img': return '![' + (n.getAttribute('alt') || '') + '](' + (n.getAttribute('src') || '') + ')';
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      return '\n' + '######'.slice(0, +tag.charAt(1)) + ' ' + inner().trim() + '\n';
    case 'hr': return '\n---\n';
    case 'blockquote': {
      var q = domToMarkdown(n, { indent: '' }).replace(/^\n+|\n+$/g, '');
      return '\n' + q.split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n') + '\n';
    }
    case 'ul': case 'ol': {
      var items = '';
      // data-quote-start: where a partly selected list begins (selectionToMarkdown).
      var num = tag === 'ol' ? (+n.getAttribute('data-quote-start') || n.start) - 1 : 0;
      for (var li = n.firstChild; li; li = li.nextSibling) {
        if (li.nodeType !== 1 || li.tagName.toLowerCase() !== 'li') continue;
        num++;
        var marker = tag === 'ol' ? num + '. ' : '- ';
        var pad = ctx.indent + '          '.slice(0, marker.length);
        var body2 = domToMarkdown(li, { indent: pad }).replace(/^\n+|\n+$/g, '');
        // Continuation lines (a nested list, a <br>) sit under the item text.
        body2 = body2.split('\n').map(function (l, i) {
          if (i === 0) return l;
          return l && l.indexOf(pad) !== 0 ? pad + l : l;
        }).join('\n');
        items += ctx.indent + marker + body2 + '\n';
      }
      return '\n' + items;
    }
    case 'table': {
      var rows = n.querySelectorAll('tr');
      var lines = [];
      for (var r = 0; r < rows.length; r++) {
        var cells = rows[r].querySelectorAll('th,td');
        var vals = [];
        for (var k = 0; k < cells.length; k++) vals.push(domToMarkdown(cells[k], ctx).replace(/\n/g, ' ').trim());
        lines.push('| ' + vals.join(' | ') + ' |');
        if (r === 0 && cells.length && cells[0].tagName.toLowerCase() === 'th') {
          lines.push('|' + vals.map(function () { return ' --- '; }).join('|') + '|');
        }
      }
      return '\n' + lines.join('\n') + '\n';
    }
    default: return inner();
  }
}

// "**  word **" is not bold in markdown; keep the spaces outside the marks.
function wrapInline(mark, s) {
  var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  return m[2] ? m[1] + mark + m[2] + mark + m[3] : s;
}

// The selected piece of a bubble as markdown. cloneContents keeps the partly
// selected elements *inside* the range's common ancestor, but not the ones
// around it — select within one list item and you get bare text. So rebuild
// that outer chain (list, item, bold, code block…) up to the bubble.
function selectionToMarkdown(range, bubble) {
  var visible = draftReplySqueeze(draftReplyVisibleText(bubble));
  if (visible && draftReplySqueeze(range.toString()) === visible) return bubble.dataset.md;
  // A numbered list the selection starts inside loses its earlier items in the
  // clone, so note the number of the first one kept. The clone copies the note.
  var noted = [];
  for (var at = range.startContainer, kid = at.childNodes[range.startOffset] || null; at && at !== bubble; kid = at, at = at.parentNode) {
    if (at.nodeName !== 'OL') continue;
    var number = at.start;
    for (var c = at.firstChild; c && c !== kid; c = c.nextSibling) if (c.nodeName === 'LI') number++;
    at.setAttribute('data-quote-start', number);
    noted.push(at);
  }
  var frag = range.cloneContents();
  var anc = range.commonAncestorContainer;
  if (anc.nodeType !== 1) anc = anc.parentNode;
  var wrapper = document.createElement('div');
  wrapper.appendChild(frag);
  for (var el = anc; el && el !== bubble; el = el.parentNode) {
    var shell = el.cloneNode(false);
    while (wrapper.firstChild) shell.appendChild(wrapper.firstChild);
    wrapper.appendChild(shell);
  }
  noted.forEach(function (ol) { ol.removeAttribute('data-quote-start'); });
  return domToMarkdown(wrapper);
}

// "> " in front of every line; empty lines get ">" alone so the quote holds.
function quoteMarkdown(md) {
  md = normalizeNewlines(md).replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n');
  return md.split('\n').map(function (l) { return l ? '> ' + l : '>'; }).join('\n');
}

// Add the quote at the end of the draft — never in the middle of what was
// typed — with a blank line before it (if the box has text) and after it.
function appendQuoteToDraft(md) {
  var quote = quoteMarkdown(md);
  if (!quote) return;
  var v = chatInput.value;
  var lead = '';
  if (v && !/\n\n$/.test(v)) lead = /\n$/.test(v) ? '\n' : '\n\n';
  chatInput.focus();
  chatInput.setSelectionRange(v.length, v.length);
  insertAtCursor(lead + quote + '\n\n');
  chatInput.setSelectionRange(chatInput.value.length, chatInput.value.length);
}

function hideDraftReplyBtn() {
  if (draftReplyBtn) draftReplyBtn.hidden = true;
  if (askAsideBtn) askAsideBtn.hidden = true;
  draftReplyRange = null;
}

function ensureDraftReplyBtn() {
  if (draftReplyBtn) return draftReplyBtn;
  draftReplyBtn = document.createElement('button');
  draftReplyBtn.type = 'button';
  draftReplyBtn.id = 'draft-reply-btn';
  draftReplyBtn.hidden = true;
  draftReplyBtn.innerHTML = '<span aria-hidden="true">&#x275D;</span> Draft reply';
  // Pressing the button must not clear the selection it is about.
  draftReplyBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
  draftReplyBtn.addEventListener('click', function () {
    var range = draftReplyRange;
    var bubble = range && draftReplyBubbleOf(range.startContainer);
    hideDraftReplyBtn();
    if (!bubble) return;
    var md = selectionToMarkdown(range, bubble);
    // Clear the page selection first: clearing it after the text box has focus
    // would also throw away the cursor placed there.
    var sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    appendQuoteToDraft(md);
  });
  document.body.appendChild(draftReplyBtn);
  return draftReplyBtn;
}

// Phones show their own Copy menu next to a selection: above it, or below when
// there is no room above. A page can neither see that menu nor move it, so its
// side is guessed from the room above the selection. Measured on an iPhone
// (Safari, inside swe-swe, 2026-12-19): still below with 217px of room, above
// with 226px. Far more than the menu's own 44px; why is not known.
var NATIVE_MENU_ROOM = 222;

function hasNativeSelectionMenu() {
  return isMobile || !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
}

// Show the button under where the selection ends, kept inside the screen. On a
// phone it goes on the opposite side of the selection from the native menu, and
// keeps its place beside the text even when that is partly off the screen: moved
// onto the selected text it would get in the way of adjusting the selection. The
// part still showing tells the user to scroll it into view.
function updateDraftReplyBtn() {
  var sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !chatInput || chatInput.disabled) {
    hideDraftReplyBtn();
    return;
  }
  var range = sel.getRangeAt(0);
  var bubble = draftReplyBubbleOf(range.startContainer);
  if (!bubble || draftReplyBubbleOf(range.endContainer) !== bubble || !range.toString().trim()) {
    hideDraftReplyBtn();
    return;
  }
  var rects = range.getClientRects();
  var first = null;
  var last = null;
  for (var i = 0; i < rects.length; i++) {
    if (rects[i].width > 0 || rects[i].height > 0) {
      if (!first) first = rects[i];
      last = rects[i];
    }
  }
  if (!last) { hideDraftReplyBtn(); return; }
  var btn = ensureDraftReplyBtn();
  draftReplyRange = range.cloneRange();
  btn.hidden = false;
  // Ask aside, when offered, sits to the right of Draft reply on the same row;
  // the pair is placed (and kept on screen) as one.
  // Not while a message is on its way: the text box is locked until it lands.
  var aside = askAsideEnabled && !chatInput.readOnly ? ensureAskAsideBtn() : null;
  if (aside) aside.hidden = false;
  else if (askAsideBtn) askAsideBtn.hidden = true;
  var gap = 8;
  var w = btn.offsetWidth;
  var total = aside ? w + gap + aside.offsetWidth : w;
  var h = btn.offsetHeight;
  var margin = 8;
  var lowest = window.innerHeight - h - margin;
  var top = last.bottom + 8;
  var anchor = last;
  if (hasNativeSelectionMenu()) {
    if (first.top < NATIVE_MENU_ROOM) {
      top = first.top - h - 8;
      anchor = first;
    }
  } else if (top > lowest) {
    top = Math.max(margin, last.top - h - 8);
  }
  var left = Math.min(Math.max(margin, anchor.right - total / 2), window.innerWidth - total - margin);
  btn.style.left = left + 'px';
  btn.style.top = top + 'px';
  if (aside) {
    aside.style.left = (left + w + gap) + 'px';
    aside.style.top = top + 'px';
  }
}

var draftReplyFrame = 0;
function scheduleDraftReplyUpdate() {
  if (draftReplyFrame) return;
  draftReplyFrame = requestAnimationFrame(function () {
    draftReplyFrame = 0;
    updateDraftReplyBtn();
  });
}
document.addEventListener('selectionchange', scheduleDraftReplyUpdate);
window.addEventListener('resize', scheduleDraftReplyUpdate);
// Bubbles scroll inside their own container; capture catches that scroll.
document.addEventListener('scroll', scheduleDraftReplyUpdate, true);

// --- Ask aside from a selection ---
// Inside swe-swe (fork_session + parent_url + features=aside on our src), a second button sits
// next to "Draft reply". It asks a side question about the selection in a NEW
// session, without derailing this one. The main text box goes into aside mode:
// a strip above it shows the quote, and files, paste and mic work as always.
// What was half typed for this chat is put away, and comes back on send or X.
// Send then opens swe-swe's launch page in a new tab:
// /api/session/<fork_session>/aside#text=<first message>. The launch page
// (same origin as swe-swe, so no CORS) starts the session with that message
// already sent. Opening it straight from the tap keeps it from being
// popup-blocked, and the #fragment keeps the question out of server logs.
//
// Only a swe-swe that lists "aside" in features= has that launch page. Every
// swe-swe since 2026-07 passes fork_session + parent_url, so those alone
// would offer a link to a page an older swe-swe does not have.

var sweSweFeatures = (new URLSearchParams(window.location.search).get('features') || '')
  .split(',').map(function (f) { return f.trim(); }).filter(Boolean);
var askAsideEnabled = !!(forkSession && parentBaseUrl && sweSweFeatures.indexOf('aside') !== -1);
var askAsideBtn = null;
// While the text box is in aside mode: { quote, strip, text, files, placeholder }
// where text and files are this chat's put-away draft. Otherwise null.
var asideMode = null;
var askAsideLogPath = ''; // this chat's log file, relative to the workspace

// The side session's first message. The log path lets the side agent read the
// original conversation if the quote is not enough. Files are already on the
// server's disk, so their paths are enough, listed the way the agent sees them
// on any other message.
function buildAsideMessage(quote, question, logPath, files) {
  var chat = logPath ? '[another chat](' + logPath + ')' : 'another chat';
  var parts = ['Side question about ' + chat + ':', quote];
  question = String(question || '').trim();
  if (question) parts.push(question);
  if (files && files.length > 0) {
    parts.push('Attached files:\n' + files.map(function (f) {
      return '  ' + f.path + ' (' + (f.type || 'application/octet-stream') + ', ' + formatUploadSize(f.size) + ')';
    }).join('\n'));
  }
  return parts.join('\n\n');
}

function asideLaunchUrl(text) {
  return new URL('/api/session/' + encodeURIComponent(forkSession) + '/aside', parentBaseUrl).href
    + '#text=' + encodeURIComponent(text);
}

function ensureAskAsideBtn() {
  if (askAsideBtn) return askAsideBtn;
  askAsideBtn = document.createElement('button');
  askAsideBtn.type = 'button';
  askAsideBtn.id = 'ask-aside-btn';
  askAsideBtn.hidden = true;
  askAsideBtn.innerHTML = '<span aria-hidden="true">&#x2197;</span> Ask aside';
  askAsideBtn.title = 'Ask about this in a new side session';
  askAsideBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
  askAsideBtn.addEventListener('click', function () {
    var range = draftReplyRange;
    var bubble = range && draftReplyBubbleOf(range.startContainer);
    hideDraftReplyBtn();
    if (!bubble) return;
    var quote = quoteMarkdown(selectionToMarkdown(range, bubble));
    var sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    if (quote) enterAsideMode(quote);
  });
  document.body.appendChild(askAsideBtn);
  return askAsideBtn;
}

function enterAsideMode(quote) {
  if (asideMode) {
    // Already asking aside: only the quote changes.
    asideMode.quote = quote;
    asideMode.strip.querySelector('.aside-quote').textContent = quote;
    chatInput.focus();
    return;
  }
  if (chatInput.readOnly) return;
  saveDraftNow(); // while the box still holds this chat's draft
  acHide();
  pastePill = null;

  var strip = document.createElement('div');
  strip.id = 'aside-strip';
  strip.innerHTML =
    '<div class="aside-head"><span><b>Asking aside</b> <span class="aside-hint">opens a new chat</span></span>' +
    '<button type="button" aria-label="Cancel asking aside" title="Cancel">&#x2715;</button></div>' +
    '<pre class="aside-quote"></pre>';
  strip.querySelector('.aside-quote').textContent = quote;
  strip.querySelector('button').addEventListener('click', cancelAside);
  var bar = document.getElementById('input-bar');
  bar.parentNode.insertBefore(strip, bar);

  asideMode = { quote: quote, strip: strip, text: chatInput.value, files: stagedFiles, placeholder: chatInput.placeholder };
  chatEl.classList.add('aside-mode');
  if (voiceMode && spokenWaiting()) {
    // Words for this chat wait until the side question is done. A new instance,
    // as this one would report them again.
    stopListening();
    restartQuiet();
    setTimeout(startListening, 300);
  }
  stagedFiles = [];
  chatInput.value = '';
  chatInput.placeholder = 'Your side question';
  sendBtn.textContent = 'Ask aside';
  autoGrow();
  renderStaging();
  updateSendButton();
  chatInput.focus();

  // Fetched now, not at Send: opening the tab must not wait for anything.
  askAsideLogPath = '';
  fetch('api/chatlog-path')
    .then(function (r) { return r.json(); })
    .catch(function () { return null; })
    .then(function (d) { askAsideLogPath = d && d.path ? d.path : ''; });
}

// Back to this chat: its put-away draft and files return to the box. The side
// question's own files must be dealt with by the caller first.
function leaveAsideMode() {
  var was = asideMode;
  if (!was) return;
  asideMode = null;
  was.strip.remove();
  chatEl.classList.remove('aside-mode');
  acHide();
  pastePill = null;
  stagedFiles = was.files;
  chatInput.value = was.text;
  chatInput.placeholder = was.placeholder;
  sendBtn.textContent = 'Send';
  autoGrow();
  renderStaging();
  updateSendButton();
}

function cancelAside() {
  stagedFiles.slice().forEach(removeStagedEntry); // also stops running uploads
  leaveAsideMode();
  chatInput.focus();
}

// Must run straight from the tap or key press, with nothing async before the
// click on the link: that is what keeps the new tab from being blocked.
function sendAside(text, files) {
  if (hasUploadsPending()) return; // its path is not known yet
  var a = document.createElement('a');
  a.href = asideLaunchUrl(buildAsideMessage(asideMode.quote, text, askAsideLogPath, files));
  a.target = '_blank';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  stagedFiles.forEach(function (sf) {
    if (sf.previewUrl) URL.revokeObjectURL(sf.previewUrl);
  });
  leaveAsideMode();
}

function addSpokenToAside(text) {
  var v = chatInput.value;
  chatInput.value = v + (v && !/\s$/.test(v) ? ' ' : '') + text;
  autoGrow();
  updateSendButton();
}

// Escape leaves aside mode, unless something smaller took the key first
// (a chip menu, the suggestions, a paste offer, the rename box).
chatInput.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape' || e.defaultPrevented || !asideMode || chipMenu) return;
  e.preventDefault();
  cancelAside();
});

// --- Starter mode ---
// `?starter=1` in a frame: a host page (swe-swe's homepage) shows only the text
// box, before any agent exists. Files, paste and mic work as always, but Send
// hands the message to the host, which starts a session with it, and nothing
// ever enters this server's queue. Files are already on the server's disk, so
// their paths are enough.
//
// To the host:   agent-chat-starter-ready, -height {height}, -send {text, files}
// From the host: agent-chat-starter-sent (forget the draft),
//                agent-chat-starter-failed {error} (unlock; text and files stay)
// With `complete=1` the host also answers '/' and '@', which depend on what is
// picked on its page (':' is the same everywhere, so this server answers it):
// To the host:   agent-chat-starter-complete {id, trigger, query}, and -height
//                carries {list}: the room the open list needs above the box
// From the host: agent-chat-starter-completions {id, results | error},
//                agent-chat-starter-completions-changed (ask again if open)
var starterMode = window.parent !== window && !!parentBaseUrl
  && new URLSearchParams(window.location.search).get('starter') === '1';
var starterCompletes = starterMode
  && new URLSearchParams(window.location.search).get('complete') === '1';
var STARTER_HOST_TRIGGERS = ['/', '@'];
var starterCompleteId = 0;
var starterSending = false;
var starterNote = null;

// A new page: follow the shared Speak messages aloud. Here, as it needs starterMode.
if (document.visibilityState === 'visible') lookedAt(); else syncAloud();

function postStarter(msg) {
  window.parent.postMessage(msg, new URL(parentBaseUrl).origin);
}

function showStarterNote(text) {
  starterNote.textContent = text;
  starterNote.hidden = !text;
}

function lockStarter(on) {
  starterSending = on;
  chatEl.classList.toggle('starter-sending', on);
  chatInput.readOnly = on;
  chatInput.classList.toggle('sending', on);
  sendBtn.classList.toggle('sending', on);
  btnAttach.disabled = on;
  if (on) sendBtn.disabled = true;
  else updateSendButton();
}

function starterConnected() {
  if (starterSending) lockStarter(true); // a reconnect unlocked the box
  postStarter({ type: 'agent-chat-starter-ready' });
}

// Never cached: the answer depends on what is picked on the host page. The
// built-in reset commands are left out, as there is no context to reset yet.
function starterComplete(trigger, query) {
  acShowStatus('Loading\u2026');
  postStarter({ type: 'agent-chat-starter-complete', id: ++starterCompleteId, trigger: trigger, query: query });
}

function starterCompletions(msg) {
  if (msg.id !== starterCompleteId || STARTER_HOST_TRIGGERS.indexOf(acTriggerChar) < 0) return; // out of date, or closed
  acCache = null; // an emoji list's, which drops the trigger character
  if (msg.error) { acShowStatus('Error: ' + msg.error); return; }
  var typed = chatInput.value.substring(acTriggerPos + 1, chatInput.selectionStart);
  acShow(acNormalizeAll(msg.results || []), typed);
}

function postStarterHeight() {
  var footer = document.getElementById('chat-footer').getBoundingClientRect();
  var msg = { type: 'agent-chat-starter-height', height: Math.ceil(footer.height) };
  if (starterCompletes) {
    msg.list = acVisible ? Math.max(0, Math.ceil(footer.top - acDropdown.getBoundingClientRect().top)) : 0;
  }
  postStarter(msg);
}

function sendStarter(text, files) {
  if (starterSending || hasUploadsPending()) return;
  if (voiceMode) disableVoiceMode();
  acHide();
  showStarterNote('');
  lockStarter(true);
  postStarter({
    type: 'agent-chat-starter-send',
    text: text,
    files: files.map(function (f) { return { path: f.path, type: f.type || '', name: f.name, size: f.size }; })
  });
}

if (starterMode) {
  document.documentElement.classList.add('starter-mode');
  chatInput.placeholder = 'What do you want to work on?';
  fitInputHeight();
  // No agent to complete commands for, and no room for the list, unless the
  // host offers both.
  acTriggers = {};
  if (starterCompletes) {
    [':'].concat(STARTER_HOST_TRIGGERS).forEach(function (t) { acTriggers[t] = true; });
    acServerSlash = true; // the host answers a '/' anywhere in the text
    document.documentElement.classList.add('starter-completes');
  }
  starterNote = document.createElement('div');
  starterNote.id = 'starter-note';
  starterNote.setAttribute('role', 'status');
  starterNote.hidden = true;
  var starterFooter = document.getElementById('chat-footer');
  starterFooter.insertBefore(starterNote, starterFooter.firstChild);
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || e.origin !== new URL(parentBaseUrl).origin || !e.data) return;
    if (e.data.type === 'agent-chat-starter-failed') {
      lockStarter(false);
      showStarterNote(e.data.error || 'Could not start. Try again.');
    } else if (e.data.type === 'agent-chat-starter-sent') {
      chatInput.value = '';
      saveDraftNow();
    } else if (e.data.type === 'agent-chat-starter-completions') {
      starterCompletions(e.data);
    } else if (e.data.type === 'agent-chat-starter-completions-changed') {
      if (starterCompletes && STARTER_HOST_TRIGGERS.indexOf(acTriggerChar) >= 0) {
        starterComplete(acTriggerChar, chatInput.value.substring(acTriggerPos + 1, chatInput.selectionStart));
      }
    }
  });
  var starterSizes = new ResizeObserver(postStarterHeight);
  starterSizes.observe(starterFooter);
  if (starterCompletes) starterSizes.observe(acDropdown);
}

// --- People in a shared chat ---
//
// Once a teammate's machine has joined (profile.go), or another agent session
// has written a message, the chat shows who is who:
// your messages on the right, everyone else's and the agent's on the left, the
// name above the first of a run of messages and a round icon by the last. A
// chat nobody else is in looks as it always did. "Ann is typing" needs a
// teammate: with only another session there is nobody to type.
//
// Name, icon and side are put on the plain bubbles afterwards by
// arrangePeople(), which runs after every change to the message list.

var sharedChat = false;
var hasSessionMessage = false;
var amTeammate = false; // this page is on another machine than the session
var people = {};        // profile id -> {id, name, icon, machine}, from the server
var ME_KEY = 'agent-chat-profile';
var me = readMe();      // {id, name, icon} as the page around us says

function readMe() {
  try {
    var p = JSON.parse(localStorage.getItem(ME_KEY));
    return p && p.id && p.name ? p : null;
  } catch (e) { return null; }
}

function sendMe() {
  if (!me || !activeWs || activeWs.readyState !== WebSocket.OPEN) return;
  activeWs.send(JSON.stringify({ type: 'profile', id: me.id, name: me.name, icon: me.icon || '' }));
}

// The embedding page owns the profile: we ask once, it answers, and answers
// again whenever the person edits it. Kept, for the chat opened in a tab of its
// own, where there is nobody to ask.
window.addEventListener('message', function (e) {
  if (window.parent === window || e.source !== window.parent || !e.data || e.data.type !== 'agent-chat-profile') return;
  try { if (e.origin !== new URL(parentBaseUrl).origin) return; } catch (_) { return; }
  var p = e.data.profile;
  if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || !p.id || !p.name) return;
  me = { id: p.id, name: p.name, icon: typeof p.icon === 'string' ? p.icon : '' };
  try { localStorage.setItem(ME_KEY, JSON.stringify(me)); } catch (_) { /* private mode */ }
  sendMe();
  arrangePeople();
});

function tellParent(type) {
  if (window.parent === window || !parentBaseUrl) return;
  try { window.parent.postMessage({ type: type }, new URL(parentBaseUrl).origin); } catch (_) { /* no parent_url */ }
}

function setSharedChat() {
  if (sharedChat) return;
  sharedChat = true;
  messages.classList.add('shared');
  typingLine.hidden = false;
  tellParent('agent-chat-shared');
  arrangePeople();
}

function rememberPerson(p, was) {
  if (!p || !p.id) return;
  people[p.id] = p;
  if (was) addPersonLine(was + ' is now ' + p.name);
  arrangePeople();
}

/** A thin line of its own: a new name, "Ann joined", "Ann left". */
function addPersonLine(text) {
  var line = document.createElement('div');
  line.className = 'renamed';
  line.textContent = text;
  // After the messages it came after, also when those still wait to be read.
  if (messages.querySelector('.bubble.user.pending-agent')) appendAfterLoader(line);
  else appendMessage(line);
}

/** Is this somebody this browser speaks for? The same id, or the same username
    on the same machine: one person's laptop and phone. */
function isMe(id, name, machine) {
  if (!me) return !amTeammate && !machine;
  if (id && id === me.id) return true;
  var mine = amTeammate ? (people[me.id] || {}).machine : '';
  return !!id && name === me.name && mine !== undefined && (machine || '') === mine;
}

/** Note on a user bubble who wrote it. */
function signBubble(bubble, event) {
  if (!bubble) return;
  bubble.dataset.from = event.from || '';
  bubble.dataset.fromId = event.from_id || '';
  if (event.sender === 'session') {
    bubble.dataset.session = event.session_name || event.from_session || 'Another session';
    bubble.dataset.fromSession = event.from_session || '';
    hasSessionMessage = true;
    messages.classList.add('shared');
    arrangePeople();
  }
  if (event.from) setSharedChat();
}

/** Who a bubble is from: {key, side, name, icon, agent}. */
function speakerOf(bubble) {
  if (!bubble.classList.contains('user')) {
    var known = agentIdentity();
    return { key: 'agent', side: 'agent', name: known.name, logo: known.logo, agent: true };
  }
  var session = bubble.dataset.session;
  if (session) {
    var address = bubble.dataset.fromSession;
    return { key: JSON.stringify(['session', address, session]), side: 'mate', name: session, icon: '', id: address || session, session: true };
  }
  var id = bubble.dataset.fromId;
  var from = bubble.dataset.from;
  var p = people[id] || {};
  // Not back from the server yet, so typed right here.
  if (id === undefined) { id = me ? me.id : ''; p = me || {}; }
  var name = from || p.name || '';
  var mine;
  if (!me && amTeammate) mine = true; // an older swe-swe: we cannot tell, so as before
  else if (id) mine = bubble.dataset.fromId === undefined || isMe(id, p.name, p.machine);
  else mine = !from && !amTeammate;
  if (mine && me) p = me;
  return {
    // A new name starts a new run, or it would hide under the old one.
    key: mine ? 'me' : JSON.stringify([id, name]),
    side: mine ? 'mine' : 'mate',
    name: mine && (me || !from) ? '' : name,
    initial: name || (mine && me ? me.name : ''),
    icon: p.icon || '',
    id: id || from,
  };
}

function agentIdentity() {
  var bin = typeof CHAT_AGENT === 'string' ? CHAT_AGENT.toLowerCase() : '';
  var known = typeof AGENT_LOGOS !== 'undefined' && AGENT_LOGOS[bin];
  if (known) return known;
  return { name: bin ? bin.charAt(0).toUpperCase() + bin.slice(1) : 'Agent', logo: '' };
}

var LETTER_COLORS = ['#0f766e', '#2f6f3e', '#b45309', '#be185d', '#7c3aed', '#475569'];
function letterColor(id) {
  var h = 0;
  for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return LETTER_COLORS[h % LETTER_COLORS.length];
}

function drawAvatar(who) {
  var el = document.createElement('div');
  el.className = 'avatar';
  el.setAttribute('aria-hidden', 'true'); // the name says it
  var picture = who.agent ? who.logo : (/^data:image\//.test(who.icon) ? who.icon : '');
  if (picture) {
    var img = document.createElement('img');
    img.alt = '';
    img.src = picture;
    el.appendChild(img);
    // Aider's logo fills its square; the others are drawn on white.
    if (who.agent) el.classList.add(/^data:image\/svg/.test(picture) ? 'logo' : 'photo');
  } else if (who.agent || who.session) {
    el.classList.add('emoji');
    el.textContent = '\ud83e\udd16';
  } else if (who.icon && who.icon.charAt(0) !== '#') {
    el.classList.add('emoji');
    el.textContent = who.icon;
  } else {
    el.style.background = who.icon || letterColor(who.id || '');
    el.textContent = (Array.from(who.initial || '')[0] || '?').toUpperCase();
  }
  return el;
}

/** "Fix login" -> "Fix login (session)". The mark is a box of its own, so a long
    name is cut short before it and never hides it. */
function markSessionName(el) {
  var name = document.createElement('span');
  name.textContent = el.textContent;
  var mark = document.createElement('span');
  mark.textContent = ' (session)';
  el.replaceChildren(name, mark);
  el.title += ' (session)';
  el.classList.add('session');
}

/** Put names, icons and sides on the bubbles. Cheap to repeat: a bubble whose
    place in its run and whose writer are unchanged is left alone. */
function arrangePeople() {
  if (!sharedChat && !hasSessionMessage) return;
  var bubbles = [];
  for (var el = messages.firstElementChild; el; el = el.nextElementSibling) {
    if (el.classList.contains('renamed')) bubbles.push(null);
    if (!el.classList.contains('bubble')) continue;
    // A line between two messages ends the run.
    bubbles.push(el.classList.contains('system') ? null : { el: el, who: speakerOf(el) });
  }
  var changed = false;
  bubbles.forEach(function (b, i) {
    if (!b) return;
    var prev = bubbles[i - 1], next = bubbles[i + 1];
    var first = !prev || prev.who.key !== b.who.key;
    var last = !next || next.who.key !== b.who.key;
    var look = JSON.stringify([b.who, first, last]);
    if (b.el._look === look) return;
    b.el._look = look;
    changed = true;
    ['from-name', 'avatar'].forEach(function (c) {
      var old = b.el.querySelector(':scope > .' + c);
      if (old) old.remove();
    });
    b.el.classList.toggle('mate', b.who.side === 'mate');
    b.el.classList.toggle('run-first', first);
    b.el.classList.toggle('run-last', last);
    if (first && b.who.name) {
      var name = document.createElement('div');
      name.className = 'from-name';
      name.textContent = name.title = b.who.name;
      if (b.who.session) markSessionName(name);
      b.el.insertBefore(name, b.el.firstChild);
    }
    b.el.classList.toggle('named', first && !!b.who.name);
    // Alone and without a profile, there is nothing to draw for you but a "?".
    var blank = !sharedChat && b.who.side === 'mine' && !b.who.icon && !b.who.initial;
    if (last && !blank) b.el.appendChild(drawAvatar(b.who));
  });
  if (changed) scrollToBottom(false);
}
new MutationObserver(arrangePeople).observe(messages, { childList: true });

// --- "Ann is typing" ---
//
// Only the fact is sent, never the words. We say so every few seconds while
// keys are being pressed, and take it back when the box is emptied or sent, or
// after a pause.

var TYPING_REPEAT_MS = 3000;
var TYPING_PAUSE_MS = 6000;
var TYPING_FORGET_MS = 10000; // in case the "stopped" never arrives

var typingLine = document.createElement('div');
typingLine.id = 'typing-line';
typingLine.setAttribute('aria-live', 'polite');
typingLine.hidden = true;
(function () {
  var footer = document.getElementById('chat-footer');
  if (footer) footer.insertBefore(typingLine, footer.firstChild);
})();

var typingSaidAt = 0;
var typingPause = null;
var typists = {}; // key -> {name, timer}

function sayTyping(on) {
  if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
  activeWs.send(JSON.stringify({ type: 'typing', on: on }));
}

function noteTyping() {
  if (!sharedChat || asideMode || starterMode) return;
  if (!chatInput.value.trim()) { stopTyping(); return; }
  if (Date.now() - typingSaidAt >= TYPING_REPEAT_MS) {
    typingSaidAt = Date.now();
    sayTyping(true);
  }
  clearTimeout(typingPause);
  typingPause = setTimeout(stopTyping, TYPING_PAUSE_MS);
}

function stopTyping() {
  clearTimeout(typingPause);
  if (!typingSaidAt) return;
  typingSaidAt = 0;
  sayTyping(false);
}
chatInput.addEventListener('input', noteTyping);

function typistKey(id, name) { return id ? 'id:' + id : 'name:' + name; }

function handleTyping(data) {
  var who = data.who || {};
  if (isMe(who.id, who.name, who.machine)) return;
  var key = typistKey(who.id, who.name);
  forgetTypist(key);
  if (data.on) {
    typists[key] = { name: who.name, timer: setTimeout(function () { forgetTypist(key); }, TYPING_FORGET_MS) };
  }
  drawTyping();
}

function forgetTypist(key) {
  if (!typists[key]) return;
  clearTimeout(typists[key].timer);
  delete typists[key];
  drawTyping();
}

function forgetTypists() { Object.keys(typists).forEach(forgetTypist); }

function drawTyping() {
  var names = Object.keys(typists).map(function (k) { return typists[k].name; });
  var text = '';
  if (names.length > 2) text = 'Several people are typing';
  else if (names.length === 2) text = names[0] + ' and ' + names[1] + ' are typing';
  else if (names.length === 1) text = names[0] + ' is typing';
  if (typingLine.textContent !== text) typingLine.textContent = text;
}

tellParent('agent-chat-profile-wanted');

// --- Startup ---
// If AGENT_CHAT_DEFER_STARTUP is set, skip automatic connect/playback
// (allows embedding pages to call startPlaybackMode() manually).

if (typeof AGENT_CHAT_DEFER_STARTUP === 'undefined' || !AGENT_CHAT_DEFER_STARTUP) {
  var params = new URLSearchParams(window.location.search);
  var playbackUrl = params.get('playback');
  if (playbackUrl) {
    startPlaybackMode(playbackUrl);
  } else {
    restoreDraft();
    connect();
  }
}
