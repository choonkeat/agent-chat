package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

//go:embed client-dist
var staticFS embed.FS

var bus *EventBus

// version and commit are set at build time via -ldflags.
var version = "dev"
var commit = "unknown"

// themeCookieName is the cookie the browser reads for light/dark theme.
var themeCookieName string

// uploadDir is the directory for uploaded files.
var uploadDir string

// autocompleteURL is a legacy flag: external HTTP endpoint used as fallback URL
// for trigger entries that don't specify their own URL.
var autocompleteURL string

// autocompleteHeaders are sent on every external autocomplete request. Set
// from --autocomplete-header-env so a secret (e.g. a session key) comes from
// the environment instead of sitting in a URL on the command line, which
// every process on the machine can read.
var autocompleteHeaders http.Header

// autocompleteTriggers is the raw flag value (e.g. "/=http://host/api,@=filepath").
var autocompleteTriggers string

// welcomeReplies are the hardcoded quick-reply chips shown on a genuinely empty
// chat (zero events) so the opening state signals "your turn" instead of looking
// frozen. They vanish the moment the agent sends its first message (with its own
// context-aware replies) or any other history exists. Overridable via the
// -welcome-replies flag; set to "" to disable.
var welcomeReplies []string

// conversationContextOnly is the last-resort opening position for "conversation
// context only": every message resets the agent and points it at the chat log.
// Off by default — resetting the agent on every message is a large change to
// how a session behaves, so it is something you switch on, not something that
// happens to you. Outranked by this chat's own answer and, failing that, by the
// browser's last choice (see ctxOnlySession below).
var conversationContextOnly bool

// The tick belongs to the chat, not to the browser. It used to live only in a
// cookie, and cookies ignore the port that tells one chat apart from another —
// so answering in one chat silently answered for every chat on the host, which
// is wrong for a switch that changes how THIS conversation is run. This process
// is one conversation, so it holds this conversation's answer.
//
// nil until the box is touched here: "never answered" has to outrank nothing,
// so it can fall through to the browser's last choice (the cookie, now demoted
// to the seed a brand-new chat opens with) and then to the session flag.
//
// In memory only. A restart loses the answer and the chat re-seeds from the
// cookie, which is the same place it would have come from anyway.
var (
	ctxOnlyMu      sync.Mutex
	ctxOnlySession *bool
)

// ctxOnlyInlined renders this chat's answer for the page: "1", "0", or "" for
// never answered. A tri-state, because "off" and "unanswered" pick different
// fallbacks.
func ctxOnlyInlined() string {
	ctxOnlyMu.Lock()
	defer ctxOnlyMu.Unlock()
	if ctxOnlySession == nil {
		return ""
	}
	if *ctxOnlySession {
		return "1"
	}
	return "0"
}

func setCtxOnlySession(on bool) {
	ctxOnlyMu.Lock()
	defer ctxOnlyMu.Unlock()
	ctxOnlySession = &on
}

// triggerMap is the resolved flat map of trigger character → URL.
// A URL of "builtin:filepath" signals the built-in filepath handler.
// Populated by parseTriggerConfig at startup.
var triggerMap map[string]string

// filepathRoot is the directory used by the built-in filepath autocompleter
// for relative queries.
var filepathRoot = "."

// filepathRoots is the allowlist of roots that absolute (@/…) queries are
// confined to. Populated by parseFilepathRoots at startup.
var filepathRoots []string

// workspaceRootPath is the absolute, symlink-resolved directory this server
// runs in — inlined into the page as WORKSPACE_ROOT. The embedder roots its
// Files pane at the same directory (swe-swe starts both from the session's
// workDir, so a worktree session gets the worktree), which lets the client turn
// an absolute link underneath it — what `@/` autocomplete produces — into a
// Files-pane path. Symlinks are resolved so the prefix comparison sees the same
// spelling the OS does. Empty on error: the client then leaves absolute links
// alone, which is the pre-existing behaviour.
func workspaceRootPath() string {
	abs, err := filepath.Abs(filepathRoot)
	if err != nil {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		return resolved
	}
	return abs
}

// parseFilepathRoots resolves the --filepath-roots flag value into an allowlist
// of absolute roots. When the flag is empty, the default is the fixed swe-swe
// roots (/repos, /workspace, /worktrees) plus the current working directory —
// the latter only if it is not already covered by a fixed root (de-dupe). A
// non-empty flag is taken verbatim (cleaned, comma-split) with no defaults
// injected.
func parseFilepathRoots(flagVal, cwd string) []string {
	if strings.TrimSpace(flagVal) != "" {
		var roots []string
		for _, p := range strings.Split(flagVal, ",") {
			p = strings.TrimSpace(p)
			if p != "" {
				roots = append(roots, filepath.Clean(p))
			}
		}
		return roots
	}
	roots := []string{"/repos", "/workspace", "/worktrees"}
	if cwd != "" {
		cwd = filepath.Clean(cwd)
		if !isPathUnderAny(cwd, roots) {
			roots = append([]string{cwd}, roots...)
		}
	}
	return roots
}

// isPathUnder reports whether p is root itself or nested under root.
func isPathUnder(p, root string) bool {
	return p == root || strings.HasPrefix(p, root+"/")
}

// isPathUnderAny reports whether p is under (or equal to) any of roots.
func isPathUnderAny(p string, roots []string) bool {
	for _, r := range roots {
		if isPathUnder(p, r) {
			return true
		}
	}
	return false
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

// WebSocket keepalive tuning. The server pings the client on pingPeriod; the
// browser auto-replies with a pong (pongs aren't exposed to JS), which resets
// the read deadline. Periodic pings also keep idle-timeout proxies/load
// balancers from silently dropping a quiet socket — the churn that made the
// chat keep reconnecting. pingPeriod must be < pongWait.
const (
	wsWriteWait  = 10 * time.Second
	wsPongWait   = 60 * time.Second
	wsPingPeriod = 25 * time.Second
)

// uiURL is set once the HTTP server starts, used in tool results.
var uiURL string

// browserOpened tracks whether we've already opened a browser this session.
var browserOpened bool

// httpMu guards httpRunning and httpListener for crash-recovery restarts.
var httpMu sync.Mutex
var httpRunning bool
var httpListener net.Listener

// mcpServerRef holds a reference to the MCP server for lazy HTTP startup.
var mcpServerRef *mcp.Server

// channelInterceptorRef holds the channel interceptor for permission handling.
var channelInterceptorRef *channelInterceptor

// mainUsage is the top-level -h text. It names the subcommands: swe-swe looks
// for "agent-chat wrap" here before ever running `agent-chat wrap --version`,
// because an older agent-chat ignores the bare word "wrap" and starts a whole
// chat server instead (see tasks/2026-11-17-mcp-apps-step1.md, "Wrap safety").
func mainUsage(w io.Writer) {
	fmt.Fprintln(w, "usage: agent-chat [flags]                      run the chat server (MCP over stdio + web UI)")
	fmt.Fprintln(w, "       agent-chat wrap [flags] -- <command>    relay a stdio MCP server, showing its MCP Apps pages in the chat")
	fmt.Fprintln(w, "       agent-chat with-secret NAME -- <command> run a command with a secret the user typed in the chat")
	fmt.Fprintln(w, "       agent-chat migrate-chatlogs [flags]     move a flat chat archive into month folders")
	fmt.Fprintln(w, "\nflags:")
	orig := flag.CommandLine.Output()
	flag.CommandLine.SetOutput(w)
	flag.PrintDefaults()
	flag.CommandLine.SetOutput(orig)
}

// nopWriteCloser wraps an io.Writer with a no-op Close method.
type nopWriteCloser struct{ io.Writer }

func (nopWriteCloser) Close() error { return nil }

// ensureHTTPServer lazily starts the HTTP server and opens the browser.
// If the server has crashed since the last call, it restarts automatically.
func ensureHTTPServer() error {
	httpMu.Lock()
	defer httpMu.Unlock()
	if httpRunning {
		return nil
	}
	url, ln, err := startHTTPServer(mcpServerRef)
	if err != nil {
		return err
	}
	uiURL = url
	httpListener = ln
	httpRunning = true
	fmt.Fprintf(os.Stderr, "Agent Chat UI: %s\n", uiURL)
	fmt.Fprintf(os.Stderr, "MCP endpoint: POST %s/mcp\n", uiURL)
	openBrowser(uiURL)
	browserOpened = true
	return nil
}

// parseWelcomeReplies splits the -welcome-replies flag into trimmed, non-empty
// chips. An empty/whitespace-only flag disables welcome replies entirely.
func parseWelcomeReplies(raw string) []string {
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if s := strings.TrimSpace(part); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func main() {
	// One-off maintenance subcommands, dispatched before flag parsing: the
	// server is normally launched with flags only, never a bare first
	// argument, so a leading verb is unambiguous. Shipping them in this binary
	// means every machine that writes a chat archive can also migrate one.
	if len(os.Args) > 1 && os.Args[1] == "migrate-chatlogs" {
		os.Exit(runMigrateChatLogs(os.Args[2:]))
	}
	// `wrap` relays a stdio MCP server's traffic (see wrap.go). It must not
	// touch the chat server's state, so it exits before any of it is set up.
	if len(os.Args) > 1 && os.Args[1] == "wrap" {
		os.Exit(runWrap(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}

	if len(os.Args) > 1 && os.Args[1] == "with-secret" {
		os.Exit(runWithSecret(os.Args[2:], os.Stdin, os.Stdout, os.Stderr))
	}

	flag.Usage = func() { mainUsage(flag.CommandLine.Output()) }
	showVersion := flag.Bool("v", false, "print version and exit")
	noStdio := flag.Bool("no-stdio-mcp", false, "disable stdio MCP transport (HTTP MCP is always available)")
	flag.StringVar(&themeCookieName, "theme-cookie", "agent-chat-theme", "cookie name for light/dark theme toggle")
	flag.StringVar(&uploadDir, "upload-dir", "", "directory for uploaded files (default: temp dir)")
	flag.StringVar(&autocompleteURL, "autocomplete-url", "", "legacy: fallback URL for triggers without an explicit URL")
	var autocompleteHeaderEnvs stringListFlag
	flag.Var(&autocompleteHeaderEnvs, "autocomplete-header-env", "send header 'Name: ENV_VAR' with the value of ENV_VAR on external autocomplete requests (repeatable); keeps secrets out of the command line")
	flag.StringVar(&autocompleteTriggers, "autocomplete-triggers", "", "trigger characters mapped to URLs (e.g. '/=http://host/api')")
	defaultWelcome := "What can you help me with?,Give me an overview of this project,What's changed recently?"
	welcomeRepliesFlag := flag.String("welcome-replies", defaultWelcome, "comma-separated quick replies shown on an empty chat ('' to disable)")
	filepathRootsFlag := flag.String("filepath-roots", "", "comma-separated allowlist of roots for absolute (@/…) filepath autocomplete (default: cwd + /repos,/workspace,/worktrees)")
	chatlogLayoutFlag := flag.String("chatlog-layout", "", "where new chat-log exports are filed: \"auto\" (the default: by month once the archive already has a month-filed chat, flat until then), \"flat\" (agent-chats/YYYY-MM-DD-NN-title.md) or \"month\" (agent-chats/YYYY-MM/DD-NN-title.md). Both are always readable; this only picks where new files go. Falls back to AGENT_CHAT_CHATLOG_LAYOUT")
	chatlogGitignoreFlag := flag.String("chatlog-gitignore", "", "\"on\" (the default) or \"off\": when agent-chat creates the chat-log archive directory inside a git repo, also write a .gitignore there for the three files it regenerates itself (index.html, assets/viewer.css, assets/viewer.js). An archive that already exists is never touched. Falls back to AGENT_CHAT_CHATLOG_GITIGNORE")
	ctxOnlyFlag := flag.Bool("conversation-context-only", false, "\"conversation context only\": every message resets the agent and points it at the chat log. Off unless set; the opening position for this chat only, outranked by the box in Settings and by the browser's last choice")
	flag.Parse()
	if h, err := headersFromEnv(autocompleteHeaderEnvs); err != nil {
		log.Fatalf("--autocomplete-header-env: %v", err)
	} else {
		autocompleteHeaders = h
	}

	conversationContextOnly = *ctxOnlyFlag

	layout, err := parseChatLogLayout(*chatlogLayoutFlag, os.Getenv("AGENT_CHAT_CHATLOG_LAYOUT"))
	if err != nil {
		log.Fatalf("agent-chat: %v", err)
	}
	chatLogLayoutSetting = layout
	archiveGitignoreOn, err := parseChatLogGitignore(*chatlogGitignoreFlag, os.Getenv("AGENT_CHAT_CHATLOG_GITIGNORE"))
	if err != nil {
		log.Fatalf("agent-chat: %v", err)
	}
	chatLogGitignoreSetting = archiveGitignoreOn

	welcomeReplies = parseWelcomeReplies(*welcomeRepliesFlag)
	cwd, _ := os.Getwd()
	filepathRoots = parseFilepathRoots(*filepathRootsFlag, cwd)
	// Resolved once: every published bubble resolves its bare paths against it,
	// and the two syscalls behind it must not run per message.
	workspacePathRoot = workspaceRootPath()

	if *showVersion {
		fmt.Printf("agent-chat %s (%s)\n", version, commit)
		os.Exit(0)
	}

	// Set up upload directory
	if uploadDir == "" {
		dir, err := os.MkdirTemp("", "agent-chat-uploads-*")
		if err != nil {
			log.Fatalf("failed to create temp upload dir: %v", err)
		}
		uploadDir = dir
	} else {
		if !filepath.IsAbs(uploadDir) {
			wd, _ := os.Getwd()
			uploadDir = filepath.Join(wd, uploadDir)
		}
		if err := os.MkdirAll(uploadDir, 0755); err != nil {
			log.Fatalf("failed to create upload dir %s: %v", uploadDir, err)
		}
	}

	// Editable reply rules (AGENT_CHAT_PROMPTS_FILE). Checked once here so a
	// missing file is created before the user goes looking for it; after that
	// it is reread on every delivery, so edits need no restart.
	promptsFilePath = os.Getenv("AGENT_CHAT_PROMPTS_FILE")
	if s := promptsStatus(); s != "" {
		log.Printf("Warning: %s", s)
	}

	// Initialize event bus, optionally with JSONL file logging.
	if logPath := os.Getenv("AGENT_CHAT_EVENT_LOG"); logPath != "" {
		var err error
		bus, err = NewEventBusWithLog(logPath)
		if err != nil {
			log.Printf("Warning: failed to open event log %s: %v (falling back to in-memory only)", logPath, err)
			bus = NewEventBus()
		}
	} else {
		bus = NewEventBus()
	}
	defer bus.Close()

	// Streaming chat-log export (append-as-it-goes .md twin of the JSONL log),
	// enabled by AGENT_CHAT_EXPORT_DIR; AGENT_CHAT_EXPORT_ASSETS (none|small|
	// original, default none) decides what attachments it and export_chat_md
	// archive. A misconfigured dir disables the
	// feature with a warning; it never takes the chat down.
	{
		chatAssetMode = assetModeFromEnv(os.Getenv("AGENT_CHAT_EXPORT_ASSETS"))
		history := bus.History()
		stream, err := initChatLogStream(
			os.Getenv("AGENT_CHAT_EXPORT_DIR"), cwd,
			chatLogSessionID(os.Getenv("AGENT_CHAT_EVENT_LOG")),
			os.Getenv("SESSION_UUID"),
			chatAgent(), version+" ("+commit+")", history, time.Now())
		if err != nil {
			log.Printf("Warning: streaming chat-log export disabled: %v", err)
			chatLogOffReason = err.Error()
		} else if stream != nil {
			chatStream = stream
			defer chatStream.Close() // SIGTERM/exit: flush + final index regeneration
			ch := bus.Subscribe()
			go func() {
				for e := range ch {
					chatStream.HandleEvent(e)
				}
			}()
		}
	}

	// Top-level context cancelled on shutdown — all goroutines should use this.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Handle SIGHUP (and INT/TERM) so we exit gracefully in all modes.
	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
		<-sig
		cancel()
	}()

	disabled := os.Getenv("AGENT_CHAT_DISABLE") != ""

	if n, err := parseUploadMaxBytes(os.Getenv(uploadMaxEnvKey)); err != nil {
		log.Printf("%v; uploads are not limited", err)
	} else {
		uploadMaxBytes = n
	}

	server := mcp.NewServer(&mcp.Implementation{
		Name:    "agent-chat",
		Version: version,
	}, &mcp.ServerOptions{
		Capabilities: &mcp.ServerCapabilities{
			Experimental: map[string]any{
				"claude/channel":            map[string]any{},
				"claude/channel/permission": map[string]any{},
			},
		},
	})
	mcpServerRef = server
	if !disabled {
		registerTools(server, bus)

		if err := ensureHTTPServer(); err != nil {
			log.Fatalf("failed to start HTTP server: %v", err)
		}
	}

	// Channel interceptor sits between real stdin and the MCP SDK,
	// handling Claude Code channel notifications (e.g. permission prompts).
	channelInterceptorRef = newChannelInterceptor(bus)

	if !*noStdio {
		// Run MCP over intercepted stdio (blocks until client disconnects)
		transport := &mcp.IOTransport{
			Reader: channelInterceptorRef.pipeReader,
			Writer: nopWriteCloser{os.Stdout},
		}
		if err := server.Run(ctx, transport); err != nil {
			log.Fatalf("mcp server error: %v", err)
		}
	} else {
		// No stdio — block until signal cancels context
		fmt.Fprintf(os.Stderr, "Running in HTTP-only mode (no stdio MCP). Press Ctrl+C to stop.\n")
		<-ctx.Done()
	}
}

// startHTTPServer starts the HTTP server with the browser UI, WebSocket endpoint,
// and StreamableHTTP MCP endpoint. Returns the base URL and the listener.
func startHTTPServer(mcpServer *mcp.Server) (string, net.Listener, error) {
	staticSub, err := fs.Sub(staticFS, "client-dist")
	if err != nil {
		return "", nil, fmt.Errorf("failed to create sub filesystem: %w", err)
	}
	fileServer := http.FileServer(http.FS(staticSub))

	// StreamableHTTP MCP handler
	mcpHandler := mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		return mcpServer
	}, &mcp.StreamableHTTPOptions{
		Stateless: true,
	})

	// Orchestrator MCP server — separate from the agent-facing MCP server.
	// Exposes tools for external callers (e.g. swe-swe server) to push messages
	// and read chat history without interfering with the agent's message queue.
	orchServer := mcp.NewServer(&mcp.Implementation{
		Name:    "agent-chat-orchestrator",
		Version: version,
	}, nil)
	registerOrchestratorTools(orchServer, bus)
	orchHandler := mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		return orchServer
	}, &mcp.StreamableHTTPOptions{
		Stateless: true,
	})

	mux := http.NewServeMux()
	mux.Handle("/mcp", mcpHandler)
	mux.Handle("/mcp/orchestrator", orchHandler)
	mux.HandleFunc("/ws", handleWebSocket)
	mux.HandleFunc("/upload", handleUpload)
	mux.HandleFunc("/upload/start", handleUploadStart)
	mux.HandleFunc("/upload/chunk", handleUploadChunk)
	mux.HandleFunc("/upload/finish", handleUploadFinish)
	mux.HandleFunc("/upload/cancel", handleUploadCancel)
	mux.HandleFunc("/api/upload-rename", handleUploadRename)
	mux.HandleFunc("/api/export", handleExport)
	mux.HandleFunc("/api/chatlog-path", handleChatlogPath)
	mux.HandleFunc("/autocomplete", handleAutocomplete)
	mux.HandleFunc("/api/ctx-only", handleCtxOnly)
	mux.HandleFunc("/api/changelog", handleChangelog)
	mux.HandleFunc("/api/mcp-app", handleMcpApp)
	mux.HandleFunc(mcpAppPagePrefix, handleMcpAppPage)
	mux.HandleFunc(mcpAppCallsPath, handleMcpAppCalls)
	mux.HandleFunc(mcpAppCallsPath+"/", handleMcpAppCallResult)
	mux.HandleFunc(mcpAppCallPath, handleMcpAppCall)
	mux.HandleFunc("/api/mcp-app/allow", handleMcpAppAllow)
	mux.HandleFunc(secretPath, handleSecret)
	mux.Handle("/uploads/", http.StripPrefix("/uploads/", hidePartials(http.FileServer(http.Dir(uploadDir)))))
	// Serve index.html with inlined config (replaces the old /config.js endpoint).
	// This avoids relative-path resolution failures when the page is served
	// behind a reverse proxy at a non-root path (e.g. /session/UUID).
	indexHTML, _ := fs.ReadFile(staticSub, "index.html")
	triggerMap = buildTriggerMap(autocompleteTriggers, autocompleteURL)
	triggerCharsJSON, _ := json.Marshal(triggerChars(triggerMap))
	// Rendered per request, not once at startup: CTX_ONLY_SESSION changes
	// whenever the box is touched, and a reloaded page has to see the answer
	// this chat is actually running with.
	indexBefore, indexAfter, _ := strings.Cut(string(indexHTML), "<!--CONFIG-->")
	renderIndex := func() string {
		configScript := fmt.Sprintf("<script>var THEME_COOKIE_NAME=%q,SERVER_VERSION=%q,AUTOCOMPLETE_TRIGGERS=%s,WORKSPACE_ROOT=%q,CTX_ONLY_DEFAULT=%t,CTX_ONLY_SESSION=%q,CHAT_NUDGE_TEXT=%q,SESSION_UUID=%q,UPLOAD_MAX_BYTES=%d,WHATS_NEW_LATEST=%q,CHAT_AGENT=%q;</script>",
			themeCookieName, version+" ("+commit+")", string(triggerCharsJSON), workspaceRootPath(), conversationContextOnly, ctxOnlyInlined(), chatNudgeText, os.Getenv("SESSION_UUID"), uploadMaxBytes, latestChangelogVersion(), os.Getenv(agentEnvKey))
		return indexBefore + configScript + indexAfter
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, renderIndex())
			return
		}
		fileServer.ServeHTTP(w, r)
	})

	port := 0
	if s := os.Getenv("AGENT_CHAT_PORT"); s != "" {
		port, _ = strconv.Atoi(s)
	} else if s := os.Getenv("PORT"); s != "" {
		port, _ = strconv.Atoi(s)
	}
	addr := "0.0.0.0:0"
	if port > 0 {
		addr = fmt.Sprintf("0.0.0.0:%d", port)
	}

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return "", nil, fmt.Errorf("listen error: %w", err)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port
	// Where `agent-chat wrap` finds the password for posting tool pages here.
	if err := writeMcpAppToken(actualPort); err != nil {
		log.Printf("agent-chat: mcp-app token not written (tool pages will be refused): %v", err)
	}
	// Where `agent-chat with-secret` fetches secrets (secretsock.go).
	if err := listenSecretSocket(actualPort); err != nil {
		log.Printf("agent-chat: secret socket not started (with-secret will fail): %v", err)
	}
	go func() {
		http.Serve(ln, mux)
		// Server stopped — mark as not running so next call restarts it
		httpMu.Lock()
		httpRunning = false
		httpMu.Unlock()
	}()

	return fmt.Sprintf("http://localhost:%d", actualPort), ln, nil
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", url)
	case "linux":
		cmd = exec.Command("xdg-open", url)
	default:
		cmd = exec.Command("cmd", "/c", "start", url)
	}
	cmd.Start() // fire and forget
}

func handleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	// With a limit, cap the body (plus room for multipart headers). Without
	// one, any size is accepted: ParseMultipartForm keeps at most 32 MB in
	// memory and spills the rest to temp files on disk.
	if uploadMaxBytes > 0 {
		r.Body = http.MaxBytesReader(w, r.Body, uploadMaxBytes+1<<20)
	}
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			http.Error(w, uploadTooLargeText(r.ContentLength, uploadMaxBytes), http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "invalid multipart form", http.StatusBadRequest)
		return
	}
	defer r.MultipartForm.RemoveAll()

	files := r.MultipartForm.File["files"]
	if len(files) == 0 {
		http.Error(w, "no files provided", http.StatusBadRequest)
		return
	}
	for _, fh := range files {
		if uploadMaxBytes > 0 && fh.Size > uploadMaxBytes {
			http.Error(w, uploadTooLargeText(fh.Size, uploadMaxBytes), http.StatusRequestEntityTooLarge)
			return
		}
	}

	var refs []FileRef
	for _, fh := range files {
		ref, err := saveUploadedFile(fh)
		if err != nil {
			http.Error(w, "failed to save file: "+err.Error(), http.StatusInternalServerError)
			return
		}
		refs = append(refs, ref)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(refs)
}

// maxExportBytes caps the size of a posted export to prevent abuse.
const maxExportBytes = 200 << 20 // 200MB

// handleExport receives a rendered HTML export from a connected browser and
// resolves the matching pending export. The browser sends the bytes as the
// raw request body, with the token in the query string. If the browser
// reports a render error instead, it sets ?error=1 and the body is the error
// message.
func handleExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	token := r.URL.Query().Get("token")
	if token == "" {
		http.Error(w, "missing token", http.StatusBadRequest)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxExportBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "read body: "+err.Error(), http.StatusBadRequest)
		return
	}
	result := ExportResult{}
	if r.URL.Query().Get("error") == "1" {
		result.Error = string(body)
	} else {
		result.HTML = body
	}
	if !bus.ResolveExport(token, result) {
		http.Error(w, "unknown or already-resolved token", http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleChatlogPath reports the streaming chat log's current filename, relative
// to the working directory (absolute when outside it) so the agent can open it
// verbatim. The browser reads
// this at /clear time rather than caching it at connect: set_chat_title renames
// the file mid-session, and a stale name would send the resumed agent to a file
// that no longer exists. `path` is "" when AGENT_CHAT_EXPORT_DIR is unset —
// there is no file to resume from, and the caller must say so rather than
// inventing a name. `elided` is the absolute path of a shortened copy written for
// this call, or "" when the full log is the one to read.
func handleChatlogPath(w http.ResponseWriter, r *http.Request) {
	path, elided := "", ""
	if chatStream != nil {
		path = chatStream.MDPath()
		elided = chatStream.WriteElided()
		if cwd, err := os.Getwd(); err == nil {
			if rel, relErr := filepath.Rel(cwd, path); relErr == nil && isInside(cwd, path) {
				path = rel
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"path": path, "elided": elided})
}

// handleCtxOnly records this chat's answer to "conversation context only". The
// browser posts on every tick and untick, so a reload — or a second tab on the
// same chat — reads back what this conversation is running with rather than
// what the browser last chose somewhere else. An older server has no route
// here; the browser treats the failure as "cookie only", which is exactly how
// it behaved before.
func handleCtxOnly(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		On bool `json:"on"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	setCtxOnlySession(body.On)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]bool{"on": body.On})
}

func saveUploadedFile(fh *multipart.FileHeader) (FileRef, error) {
	src, err := fh.Open()
	if err != nil {
		return FileRef{}, err
	}
	defer src.Close()

	prefix := uuid.New().String()[:8]
	savedName := prefix + "-" + fh.Filename
	destPath := filepath.Join(uploadDir, savedName)

	dst, err := os.Create(destPath)
	if err != nil {
		return FileRef{}, err
	}
	defer dst.Close()

	if _, err := io.Copy(dst, src); err != nil {
		return FileRef{}, err
	}

	return FileRef{
		Name: fh.Filename,
		Path: destPath,
		URL:  "/uploads/" + savedName,
		Size: fh.Size,
		Type: fh.Header.Get("Content-Type"),
	}, nil
}

func handleWebSocket(w http.ResponseWriter, r *http.Request) {
	sender := newWSSender(r)
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("websocket upgrade error: %v", err)
		return
	}
	defer conn.Close()

	// Read cursor from query param — client sends last seen seq number.
	cursor := int64(0)
	if s := r.URL.Query().Get("cursor"); s != "" {
		if v, err := strconv.ParseInt(s, 10, 64); err == nil {
			cursor = v
		}
	}

	// Send connected handshake (no history array — we stream events after).
	if sender.key != "" {
		bus.SetShared()
	}
	connectMsg := map[string]any{"type": "connected", "version": version + " (" + commit + ")",
		"shared": bus.Shared(), "teammate": sender.key != ""}
	if qr := bus.LastQuickReplies(); len(qr) > 0 {
		connectMsg["quickReplies"] = qr
	} else if len(welcomeReplies) > 0 && !bus.HasHistory() {
		// Genuinely empty chat: seed welcome replies so the opening state
		// signals "your turn" instead of looking frozen. Suppressed once any
		// history exists (including a send_progress-only opening).
		connectMsg["quickReplies"] = welcomeReplies
	}
	if s := promptsStatus(); s != "" {
		connectMsg["rulesNotice"] = s
	}
	if chatLogOffReason != "" {
		connectMsg["chatlogNotice"] = "This chat is not being saved to a log file: " + chatLogOffReason + "."
	}
	conn.WriteJSON(connectMsg)

	// Subscribe to event bus BEFORE streaming history to avoid gaps.
	sub := bus.Subscribe()
	defer bus.Unsubscribe(sub)

	// Stream missed events (seq > cursor) to the client individually.
	missed := bus.EventsSince(cursor)
	for _, event := range missed {
		data, err := json.Marshal(event)
		if err != nil {
			continue
		}
		if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
			return
		}
	}
	// Signal end of history replay so the client can finalize UI state.
	conn.WriteJSON(map[string]any{"type": "historyEnd"})

	// Track the highest seq we've sent so the subscriber loop can skip duplicates.
	highSeq := cursor
	if len(missed) > 0 {
		highSeq = missed[len(missed)-1].Seq
	}

	// writeCh allows the read loop to send messages back to the client.
	// Only the writer goroutine writes to the WebSocket connection.
	writeCh := make(chan any, 16)

	// Register writeCh as a transient broadcast sink so non-logged messages
	// (e.g. exportRequest) reach this connection.
	bus.SubscribeTransient(writeCh)
	defer bus.UnsubscribeTransient(writeCh)
	if bus.Shared() { // it may have become so since the handshake
		writeCh <- map[string]any{"type": "shared"}
	}
	// A page opened or reconnected while the agent waits for a secret.
	writeCh <- secrets.pendingMessage()

	// Forward events to WebSocket client. This goroutine is the SOLE writer to
	// conn once it starts (gorilla/websocket forbids concurrent writes), so the
	// keepalive ping is emitted from here too.
	done := make(chan struct{})
	go func() {
		defer close(done)
		ping := time.NewTicker(wsPingPeriod)
		defer ping.Stop()
		writeMsg := func(data []byte) bool {
			conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			return conn.WriteMessage(websocket.TextMessage, data) == nil
		}
		for {
			select {
			case event, ok := <-sub:
				if !ok {
					return
				}
				// Skip events already sent via the history stream.
				if event.Seq <= highSeq {
					continue
				}
				data, err := json.Marshal(event)
				if err != nil {
					continue
				}
				if !writeMsg(data) {
					return
				}
			case msg, ok := <-writeCh:
				if !ok {
					return
				}
				data, err := json.Marshal(msg)
				if err != nil {
					continue
				}
				if !writeMsg(data) {
					return
				}
			case <-ping.C:
				conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
				if err := conn.WriteMessage(websocket.PingMessage, nil); err != nil {
					return
				}
			}
		}
	}()

	// Read incoming messages. The pong handler (browsers auto-reply to our
	// pings) pushes the read deadline forward; if a client goes silent past
	// wsPongWait, ReadMessage errors and we tear down so it can reconnect.
	// signed introduces the writer to every page, ahead of the message.
	signed := func() by {
		bus.PublishProfile(sender.current())
		return sender.author()
	}
	defer sender.depart()
	defer sender.typing(false)
	conn.SetReadDeadline(time.Now().Add(wsPongWait))
	conn.SetPongHandler(func(string) error {
		conn.SetReadDeadline(time.Now().Add(wsPongWait))
		return nil
	})
	for {
		_, msg, err := conn.ReadMessage()
		if err != nil {
			break
		}
		var m struct {
			Type     string    `json:"type"`
			Text     string    `json:"text"`
			Files    []FileRef `json:"files"`
			ID       string    `json:"id"`
			Template string    `json:"template"`
			Command  string    `json:"command"` // clear: the reset command as typed
			Key      string    `json:"key"`     // sender: proves it is from swe-swe
			Name     string    `json:"name"`    // sender: the machine's name; profile: the person's
			Icon     string    `json:"icon"`    // profile
			On       bool      `json:"on"`      // typing
		}
		if json.Unmarshal(msg, &m) != nil {
			continue
		}
		switch m.Type {
		case "sender":
			sender.set(m.Key, m.Name)
		case "profile":
			if p, ok := cleanProfile(m.ID, m.Name, m.Icon); ok {
				sender.profile = p
				bus.UpdateProfile(sender.current())
				sender.arrive()
			}
		case "typing":
			sender.arrive()
			sender.typing(m.On)
		case "message":
			if m.Text != "" || len(m.Files) > 0 {
				sender.arrive()
				// Check if this is a response to a pending permission prompt.
				consumed := false
				if channelInterceptorRef != nil && len(m.Files) == 0 {
					consumed = channelInterceptorRef.HandleUserResponse(m.Text)
				}
				if consumed {
					// Permission response handled — broadcast as userMessage for
					// display, then immediately mark consumed (the message never
					// hits the agent's queue).
					bus.PublishConsumedUserMessage(signed(), m.Text, nil)
				} else {
					// ReceiveUserCommand publishes the userMessage event BEFORE
					// queuing so browsers always see the bubble before any
					// consumption signal that the agent may race-fire.
					bus.ReceiveUserCommand(signed(), "", m.Text, m.Files, m.Template)
					// Notify browser that message is queued — it waits for this
					// before telling the parent frame to call check_messages.
					select {
					case writeCh <- map[string]string{"type": "messageQueued"}:
					default:
					}
				}
			}
		case "clear":
			// Typed `/clear …` in the browser. The terminal wipe has already
			// been sent, so the agent that was blocking on send_message is gone
			// — but its wait is still parked on the queue and would swallow the
			// instruction into a dead request. Cancel it first, so the agent
			// that comes back drains the instruction as a fresh message rather
			// than as a limbo redelivery wrapped in "you may have seen this".
			bus.CancelActiveWait()
			switch {
			case m.Text != "" || len(m.Files) > 0:
				// The command stays on the record — bubble and chat log show
				// what was typed — while the agent is handed only the words.
				bus.ReceiveUserCommand(signed(), m.Command, m.Text, m.Files, m.Template)
			case m.Command != "":
				// A bare reset: nothing for the agent to collect, but the reset
				// itself is worth its line in the log.
				bus.PublishConsumedUserMessage(signed(), m.Command, nil)
			}
			// messageQueued is sent either way: the browser waits for it before
			// typing the resume line, and a bare `/clear` with no instruction
			// must not leave it waiting forever.
			select {
			case writeCh <- map[string]string{"type": "messageQueued"}:
			default:
			}
		case "unsend":
			// User clicked × on a pending bubble — withdraw it from the queue
			// before the agent sees it. Broadcast deletion so every tab drops
			// the bubble; if the message was already drained, tell the sender.
			if m.ID == "" {
				break
			}
			if bus.RemoveFromQueue(m.ID) {
				bus.Publish(Event{Type: "userMessageDeleted", ID: m.ID})
			} else {
				select {
				case writeCh <- map[string]any{"type": "unsendFailed", "id": m.ID}:
				default:
				}
			}
		}
	}
}

// buildTriggerMap builds the flat trigger-char → URL map from command-line flags.
// Default: "@" → "builtin:filepath". The triggers flag adds/overrides entries.
//
// New format: CHAR=URL (e.g. "/=http://host/api").
// Legacy format: CHAR=TYPE=URL or CHAR=TYPE (type is ignored; if no URL,
// the fallbackURL is used).
func buildTriggerMap(triggers, fallbackURL string) map[string]string {
	m := map[string]string{"@": "builtin:filepath", ":": "builtin:emoji"}
	if triggers == "" {
		return m
	}
	for _, part := range strings.Split(triggers, ",") {
		parts := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(parts) < 2 {
			continue
		}
		char := strings.TrimSpace(parts[0])
		rest := strings.TrimSpace(parts[1])
		if strings.HasPrefix(rest, "http://") || strings.HasPrefix(rest, "https://") || strings.HasPrefix(rest, "builtin:") {
			// New format: CHAR=URL
			m[char] = rest
		} else {
			// Legacy format: CHAR=TYPE or CHAR=TYPE=URL
			legacy := strings.SplitN(rest, "=", 2)
			if len(legacy) == 2 {
				m[char] = strings.TrimSpace(legacy[1])
			} else if fallbackURL != "" {
				m[char] = fallbackURL
			}
			// else: no URL available, skip (char won't be registered)
		}
	}
	return m
}

// triggerChars returns the list of trigger characters from a trigger map.
func triggerChars(m map[string]string) []string {
	chars := make([]string, 0, len(m))
	for ch := range m {
		chars = append(chars, ch)
	}
	sort.Strings(chars)
	return chars
}

// autocompleteItem is a single autocomplete result with a value and optional hint.
type autocompleteItem struct {
	V string `json:"v"`
	H string `json:"h,omitempty"`
}

// autocompleteResponse is the structured response from /autocomplete.
type autocompleteResponse struct {
	Results        []autocompleteItem `json:"results"`
	Info           string             `json:"info,omitempty"`
	HasMore        bool               `json:"has_more,omitempty"`
	ReplaceTrigger bool               `json:"replace_trigger,omitempty"`
}

// handleAutocomplete looks up the trigger character in the flat map and either
// delegates to a built-in handler or proxies to the configured URL.
func handleAutocomplete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, 4096))
	if err != nil {
		http.Error(w, "failed to read request body", http.StatusBadRequest)
		return
	}

	var req struct {
		Trigger string `json:"trigger"`
		Query   string `json:"query"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	providerURL := triggerMap[req.Trigger]

	// Built-in emoji handler.
	if providerURL == "builtin:emoji" {
		results, hasMore := builtinEmojiComplete(req.Query)
		info := ""
		if len(results) == 0 {
			info = fmt.Sprintf("No emoji matching %q", req.Query)
		}
		writeAutocompleteResponse(w, results, info, hasMore, true)
		return
	}

	// Built-in filepath handler.
	if providerURL == "builtin:filepath" {
		var results []string
		var hasMore bool
		var scope string
		if strings.HasPrefix(req.Query, "/") {
			// Absolute query: confined to the roots allowlist.
			results, hasMore = builtinFilepathCompleteAbs(req.Query, filepathRoots)
			scope = "allowed roots " + strings.Join(filepathRoots, ", ")
		} else {
			results, hasMore = builtinFilepathComplete(filepathRoot, req.Query)
			scope, _ = filepath.Abs(filepathRoot)
		}
		info := ""
		if len(results) == 0 {
			info = fmt.Sprintf("No files matching %q in %s", req.Query, scope)
		}
		writeAutocompleteResponse(w, stringsToItems(results), info, hasMore, false)
		return
	}

	// External URL proxy.
	if providerURL != "" {
		proxyBody, _ := json.Marshal(map[string]string{"query": req.Query})
		upReq, err := http.NewRequest(http.MethodPost, providerURL, bytes.NewReader(proxyBody))
		if err != nil {
			http.Error(w, "autocomplete upstream error: "+err.Error(), http.StatusBadGateway)
			return
		}
		upReq.Header.Set("Content-Type", "application/json")
		for k, vs := range autocompleteHeaders {
			for _, v := range vs {
				upReq.Header.Add(k, v)
			}
		}
		resp, err := http.DefaultClient.Do(upReq)
		if err != nil {
			http.Error(w, "autocomplete upstream error: "+err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		upstreamBody, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		var items []autocompleteItem
		hasMore := false
		replaceTrigger := false
		var structured struct {
			Results        json.RawMessage `json:"results"`
			HasMore        bool            `json:"has_more"`
			ReplaceTrigger bool            `json:"replace_trigger"`
		}
		if json.Unmarshal(upstreamBody, &structured) == nil && len(structured.Results) > 0 {
			hasMore = structured.HasMore
			replaceTrigger = structured.ReplaceTrigger
			if json.Unmarshal(structured.Results, &items) != nil {
				var strings []string
				if json.Unmarshal(structured.Results, &strings) == nil {
					items = stringsToItems(strings)
				}
			}
		} else if json.Unmarshal(upstreamBody, &items) != nil {
			var strings []string
			if json.Unmarshal(upstreamBody, &strings) == nil {
				items = stringsToItems(strings)
			}
		}
		writeAutocompleteResponse(w, items, "", hasMore, replaceTrigger)
		return
	}

	writeAutocompleteResponse(w, []autocompleteItem{}, "", false, false)
}

func writeAutocompleteResponse(w http.ResponseWriter, results []autocompleteItem, info string, hasMore bool, replaceTrigger bool) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(autocompleteResponse{Results: results, Info: info, HasMore: hasMore, ReplaceTrigger: replaceTrigger})
}

// stringsToItems converts plain string results to autocompleteItems.
func stringsToItems(ss []string) []autocompleteItem {
	items := make([]autocompleteItem, len(ss))
	for i, s := range ss {
		items[i] = autocompleteItem{V: s}
	}
	return items
}

// Tunables for the built-in filepath completer. Vars (not consts) so tests can
// lower the cap to force BFS ordering without building a huge tree.
var (
	// filepathCandidateCap bounds how many fuzzy matches we collect before
	// stopping the walk (trips has_more).
	filepathCandidateCap = 500
	// filepathResultLimit is how many top-ranked matches we return.
	filepathResultLimit = 50
	// filepathVisitCap is a safety backstop on os.ReadDir entries inspected so
	// a pathological tree can't hang a request (trips has_more).
	filepathVisitCap = 20000
)

// builtinFilepathComplete returns file paths under root that fuzzy-match the
// query, walked breadth-first and ranked by fuzzyScorePath (lower = better).
// Hidden files/dirs are NOT special-cased — they complete like anything else.
func builtinFilepathComplete(root, query string) ([]string, bool) {
	return bfsFilepathCollect([]string{root}, nil, query)
}

// builtinFilepathCompleteAbs handles absolute (@/…) queries, confining the walk
// to the roots allowlist. See absoluteFilepathFrontier for the seeding rules.
func builtinFilepathCompleteAbs(query string, roots []string) ([]string, bool) {
	frontier, seeds := absoluteFilepathFrontier(query, roots)
	if len(frontier) == 0 && len(seeds) == 0 {
		return []string{}, false
	}
	return bfsFilepathCollect(frontier, seeds, query)
}

// absoluteFilepathFrontier resolves an absolute query into the BFS seed dirs
// (frontier) and any pre-seeded candidates, honoring the roots allowlist:
//
//   - query reaches into a root (== root or under root/) → anchor the BFS at the
//     deepest existing directory prefix within that root (performance: siblings
//     are not read; a mid-segment typo just yields a shallower anchor);
//   - query is a prefix of one or more roots (incl. bare "/") → those roots are
//     both seeded as candidates (so @/ lists the roots) and used as the frontier
//     (so deeper matches surface when cap slots remain);
//   - query is under no root → empty (no results).
func absoluteFilepathFrontier(query string, roots []string) (frontier, seeds []string) {
	for _, root := range roots {
		if query == root || strings.HasPrefix(query, root+"/") {
			return []string{deepestExistingDir(query, root)}, nil
		}
	}
	var matched []string
	for _, root := range roots {
		if strings.HasPrefix(root, query) {
			matched = append(matched, root)
		}
	}
	if len(matched) > 0 {
		return matched, matched
	}
	return nil, nil
}

// deepestExistingDir returns the deepest existing directory that is a prefix of
// query, never ascending above root. A query whose tail segment(s) don't exist
// yet (the partial the user is typing) degrades to its nearest existing parent.
func deepestExistingDir(query, root string) string {
	p := filepath.Clean(query)
	for {
		if fi, err := os.Stat(p); err == nil && fi.IsDir() {
			return p
		}
		if p == root {
			return root
		}
		parent := filepath.Dir(p)
		if parent == p || len(parent) < len(root) {
			return root
		}
		p = parent
	}
}

// bfsFilepathCollect walks breadth-first from each directory in frontier,
// collecting entries that fuzzy-match query. seedCandidates are evaluated as
// candidates up front (used by absolute @/ queries to surface the roots
// themselves, which are never emitted by the walk of their own contents).
// BFS governs which candidates survive the candidate cap (shallowest first);
// final display order is still by fuzzyScorePath. Returns the top results and
// whether more matches exist (capped, backstopped, or trimmed past the limit).
func bfsFilepathCollect(frontier, seedCandidates []string, query string) ([]string, bool) {
	type scored struct {
		path  string
		score int
	}
	var candidates []scored
	capped := false
	add := func(p string) bool {
		if s, ok := fuzzyScorePath(p, query); ok {
			candidates = append(candidates, scored{p, s})
			if len(candidates) >= filepathCandidateCap {
				capped = true
				return false
			}
		}
		return true
	}

	for _, sc := range seedCandidates {
		if !add(sc) {
			break
		}
	}

	queue := append([]string{}, frontier...)
	visited := 0
	for len(queue) > 0 && !capped {
		dir := queue[0]
		queue = queue[1:]
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			visited++
			if visited >= filepathVisitCap {
				capped = true
				break
			}
			p := filepath.Join(dir, e.Name())
			if !add(p) {
				break
			}
			if e.IsDir() {
				queue = append(queue, p)
			}
		}
	}

	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score < candidates[j].score
		}
		return candidates[i].path < candidates[j].path
	})
	limit := filepathResultLimit
	if len(candidates) < limit {
		limit = len(candidates)
	}
	hasMore := capped || len(candidates) > limit
	results := make([]string, limit)
	for i := 0; i < limit; i++ {
		results[i] = candidates[i].path
	}
	return results, hasMore
}

// fuzzyScorePath checks if all query characters appear in s in order
// (case-insensitive) and returns a composite score indicating match quality.
// Lower scores are better matches.
//
// Tiers (lower = better) are encoded into the high bits of the score so a
// single int comparison ranks by tier first, then within-tier by
// (longestRun desc, span asc, length asc):
//
//	tier 0 = path contains query as a contiguous substring
//	tier 1 = path fuzzy-matches (subsequence) only
//
// Within a tier, longestRun (longest block of query chars landing on
// consecutive positions in the path) wins, then a tighter span, then a
// shorter overall path. This is the conventional fzf-style heuristic.
func fuzzyScorePath(s, query string) (int, bool) {
	if query == "" {
		return 0, true
	}
	ls := strings.ToLower(s)
	lq := strings.ToLower(query)
	qLen := len(lq)
	sLen := len(ls)
	qi := 0
	first := -1
	last := -1
	longest := 0
	current := 0
	lastMatch := -2
	for i := 0; i < sLen && qi < qLen; i++ {
		if ls[i] == lq[qi] {
			if first < 0 {
				first = i
			}
			last = i
			if i == lastMatch+1 {
				current++
			} else {
				current = 1
			}
			if current > longest {
				longest = current
			}
			lastMatch = i
			qi++
		}
	}
	if qi < qLen {
		return 0, false
	}
	span := last - first
	tier := 1
	if strings.Contains(ls, lq) {
		tier = 0
		// Contiguous match: longestRun and span are determined by qLen.
		longest = qLen
		span = qLen - 1
	}
	// Encode (tier, -longestRun, span, sLen) into a single comparable int.
	// Caps below are loose upper bounds; sLen is bounded by walkCapped paths.
	const (
		spanRange = 1 << 16
		runRange  = 1 << 12
		lenRange  = 1 << 16
	)
	score := tier*runRange*spanRange*lenRange +
		(runRange-1-min(longest, runRange-1))*spanRange*lenRange +
		min(span, spanRange-1)*lenRange +
		min(sLen, lenRange-1)
	return score, true
}

// fuzzyMatchPath checks if all query characters appear in s in order (case-insensitive).
func fuzzyMatchPath(s, query string) bool {
	_, ok := fuzzyScorePath(s, query)
	return ok
}

// stringListFlag collects a repeatable string flag.
type stringListFlag []string

func (f *stringListFlag) String() string     { return strings.Join(*f, ", ") }
func (f *stringListFlag) Set(v string) error { *f = append(*f, v); return nil }

// headersFromEnv turns "Name: ENV_VAR" specs into headers whose values come
// from the environment. An unset or empty variable produces no header.
func headersFromEnv(specs []string) (http.Header, error) {
	h := http.Header{}
	for _, spec := range specs {
		parts := strings.SplitN(spec, ": ", 2)
		if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
			return nil, fmt.Errorf("header spec wants 'Name: ENV_VAR', got %q", spec)
		}
		if v := os.Getenv(parts[1]); v != "" {
			h.Set(parts[0], v)
		}
	}
	return h, nil
}
