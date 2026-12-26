package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// chatLogStream appends each renderable chat event to a markdown export file
// the moment it is published — the curated twin of the JSONL event log. The
// file is created up front under a provisional `{date}-{NN}-untitled.md` name
// (`{date}-{NN}-untitled-{SESSION_UUID}.md` when that env var is set; NN
// claimed at creation) with the header already written; every
// userMessage/agentMessage/verbalReply event then appends one bubble, copying
// the event's attachments into assets/ at that same moment, while the upload
// files still exist. All other event types are ignored. Rendering goes through
// the same renderChatBubble fold as the batch exporter, so the on-disk file is
// always byte-identical to a batch render of the events so far.
// chatStream is the process-wide streaming exporter. It stays nil unless
// AGENT_CHAT_EXPORT_DIR enabled the feature at boot (main.go); tool handlers
// must treat nil as "feature off".
var chatStream *chatLogStream

type chatLogStream struct {
	mu       sync.Mutex
	dir      string // export dir (absolute)
	mdPath   string // current file (provisional until titled)
	meta     chatExportMeta
	st       renderState       // renderer carry-state
	assetN   int               // per-file asset counter (shared numbering with the .md's references)
	imageMap map[string]string // upload path -> ./assets/... relative URL, or a placeholder (see assetPlaceholder)
	assets   assetMode         // what to do with attachments; chatAssetMode at creation
	f        *os.File          // O_APPEND handle
	lastSeq  int64             // highest Seq a Rewrite already wrote; HandleEvent skips up to it
	stopped  bool              // chatlog_optout / chatlog_close
	optedOut bool              // chatlog_optout specifically: the .md was deleted

	// bootIndex is closed once the boot-time index.html regeneration (a
	// gitignored index only) has finished or been skipped.
	bootIndex <-chan struct{}
}

// chatLogSessionID derives the stable identity written to the `session:`
// header line. The JSONL event log path (AGENT_CHAT_EVENT_LOG) is per-session
// and survives restarts, so its hash identifies the session across restarts;
// without an event log there is no history to resume from anyway, so a random
// UUID suffices.
func chatLogSessionID(eventLogPath string) string {
	if eventLogPath == "" {
		return uuid.New().String()
	}
	abs, err := filepath.Abs(eventLogPath)
	if err != nil {
		abs = eventLogPath
	}
	sum := sha256.Sum256([]byte(abs))
	return hex.EncodeToString(sum[:])[:16]
}

// chatLogOffReason says why the export is off although AGENT_CHAT_EXPORT_DIR
// asks for it. Set once at boot; "" when it is on, or was never asked for.
var chatLogOffReason string

// chatLogOffError is what the chat-log tools answer while the export is off.
func chatLogOffError(unset string) string {
	if chatLogOffReason != "" {
		return "error: this chat is not being saved to a log file: " + chatLogOffReason
	}
	return unset
}

// initChatLogStream is the boot-time entry point for the streaming export:
// exportDir is AGENT_CHAT_EXPORT_DIR verbatim ("" = feature off). An error
// means feature off, never a crash: a bad env var must not take the chat down.
func initChatLogStream(exportDir, cwd, sessionID, sessionUUID, agent, version string, history []Event, now time.Time) (*chatLogStream, error) {
	if exportDir == "" {
		return nil, nil
	}
	dir, err := resolveExportDir(exportDir, cwd)
	if err != nil {
		return nil, err
	}
	return newChatLogStream(dir, sessionID, sessionUUID, agent, version, history, now)
}

// resolveExportDir decides where AGENT_CHAT_EXPORT_DIR may point: inside cwd,
// or, as an absolute path, inside the main checkout of cwd's git repo, so that
// a session in a worktree can share the main folder's archive. Nothing wider:
// swe-swe also reads this variable from the repo's own .swe-swe/env, and a
// cloned repo must not pick any folder on the machine.
func resolveExportDir(exportDir, cwd string) (string, error) {
	dir := exportDir
	if !filepath.IsAbs(dir) {
		dir = filepath.Join(cwd, dir)
	}
	dir = filepath.Clean(dir)
	if isInside(filepath.Clean(cwd), dir) {
		return dir, nil
	}
	if filepath.IsAbs(exportDir) {
		if root := mainCheckout(cwd); root != "" {
			real := resolveExisting(dir)
			if isInside(root, real) && !isInside(filepath.Join(root, ".git"), real) {
				return dir, nil
			}
		}
	}
	return "", fmt.Errorf("AGENT_CHAT_EXPORT_DIR is %s, which is outside both this chat's folder (%s) and the main folder of its git repo", exportDir, filepath.Clean(cwd))
}

// mainCheckout returns the main working folder of the git repo cwd is in, with
// symlinks resolved, or "" when there is none (no repo, bare repo, submodule).
func mainCheckout(cwd string) string {
	cmd := exec.Command("git", "rev-parse", "--git-common-dir")
	cmd.Dir = cwd
	// GIT_DIR and friends would name some other repo.
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "GIT_") {
			cmd.Env = append(cmd.Env, kv)
		}
	}
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	common := strings.TrimSpace(string(out))
	if !filepath.IsAbs(common) {
		common = filepath.Join(cwd, common)
	}
	common, err = filepath.EvalSymlinks(common)
	if err != nil || filepath.Base(common) != ".git" {
		return ""
	}
	return filepath.Dir(common)
}

// resolveExisting resolves the symlinks in the part of path that exists; the
// export folder itself may not have been created yet.
func resolveExisting(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	parent := filepath.Dir(path)
	if parent == path {
		return path
	}
	return filepath.Join(resolveExisting(parent), filepath.Base(path))
}

// isInside reports whether path is root or below it, by name alone.
func isInside(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// newChatLogStream claims the next daily NN in dir by creating the provisional
// .md file (O_EXCL, retrying on collision) and writes the export header,
// including a `session:` line so a restarted process can find this file again.
// If dir already contains an export whose `session:` header matches sessionID
// (this process was restarted or forked), that file is resumed instead of
// minting a new NN: the renderer fold state (lastTs, assetN, imageMap) is
// recovered by re-folding history — the same in-memory events the bus replays
// — never by parsing the markdown.
func newChatLogStream(dir, sessionID, sessionUUID, agent, version string, history []Event, now time.Time) (*chatLogStream, error) {
	if err := ensureArchiveDir(dir); err != nil {
		return nil, err
	}
	if err := ensureViewerAssets(viewerAssetsDir(dir)); err != nil {
		return nil, err
	}
	// A gitignored index.html is not in anyone's checkout, so nothing but this
	// process will ever list the chats a pull just brought in — and rewriting
	// it cannot dirty the working tree, which is the only reason a tracked
	// index.html waits for a committable moment (regenerateIndexHTML's
	// contract). Off the boot path: asking git and reading every export's
	// header must not hold up the chat, and a failure here costs a stale
	// landing page, never the export.
	bootIndex := make(chan struct{})
	go func() {
		defer close(bootIndex)
		if !gitIgnores(filepath.Join(dir, "index.html")) {
			return
		}
		if err := regenerateIndexHTML(dir); err != nil {
			log.Printf("Warning: chat-log index.html not regenerated at boot: %v", err)
		}
	}()

	if s, err := resumeChatLogStream(dir, sessionID, agent, version, history); s != nil || err != nil {
		if s != nil {
			s.bootIndex = bootIndex
		}
		return s, err
	}

	date := now.Format("2006-01-02")
	// Provisional slug: tag untitled exports with the host session UUID when
	// the environment provides one (swe-swe sets SESSION_UUID per session), so
	// a dangling untitled file is attributable to the session that wrote it.
	// The display title stays "Untitled"; set_chat_title drops the suffix.
	slug := "untitled"
	if suffix := slugifyTitle(sessionUUID); suffix != "" {
		slug = "untitled-" + suffix
	}
	idxNum := nextDailyIndex(dir, date)
	// The month directory only exists when filing by month; filing flat this is
	// the archive root, already created above.
	if exportDir := filepath.Dir(exportMDPath(dir, date, "01", "x")); exportDir != dir {
		if err := os.MkdirAll(exportDir, 0755); err != nil {
			return nil, fmt.Errorf("mkdir %s: %w", exportDir, err)
		}
	}
	var (
		f      *os.File
		idx    string
		mdPath string
	)
	for {
		idx = fmt.Sprintf("%02d", idxNum)
		mdPath = exportMDPath(dir, date, idx, slug)
		var err error
		f, err = os.OpenFile(mdPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY|os.O_APPEND, 0644)
		if err == nil {
			break
		}
		if !os.IsExist(err) {
			return nil, fmt.Errorf("create %s: %w", mdPath, err)
		}
		idxNum++ // another session claimed this NN between the scan and the create
	}

	meta := chatExportMeta{
		Title:   humanTitle("untitled"),
		Date:    date,
		Index:   idx,
		Slug:    slug,
		Session: sessionID,
		Agent:   agent,
		Version: version,
	}
	if _, err := f.WriteString(renderChatMarkdown(nil, meta, nil)); err != nil {
		f.Close()
		return nil, fmt.Errorf("write header %s: %w", mdPath, err)
	}
	f.Sync()

	s := &chatLogStream{
		dir:      dir,
		mdPath:   mdPath,
		meta:     meta,
		imageMap: map[string]string{},
		assets:   chatAssetMode,
		f:        f,
	}
	s.bootIndex = bootIndex
	// Feature enabled mid-session (event log restored history but no export
	// file existed yet): stream the backlog into the fresh file now.
	// Attachments are best-effort — some upload sources may already be gone.
	for _, e := range history {
		s.HandleEvent(e)
	}
	return s, nil
}

// resumeChatLogStream scans dir for an export whose header `session:` line
// matches sessionID and, if found, reopens it for appending with the fold
// state recovered from history. Returns (nil, nil) when no file matches.
//
// The scan covers every month directory plus any legacy flat exports, not just
// the current month: a session that started on the last day of a month and was
// restarted after midnight must still find its own file.
func resumeChatLogStream(dir, sessionID, agent, version string, history []Event) (*chatLogStream, error) {
	if sessionID == "" {
		return nil, nil
	}
	for _, ex := range scanChatExports(dir) {
		header := readChatHeader(ex.Path)
		if header["session"] != sessionID {
			continue
		}
		f, err := os.OpenFile(ex.Path, os.O_WRONLY|os.O_APPEND, 0644)
		if err != nil {
			return nil, fmt.Errorf("reopen %s: %w", ex.Path, err)
		}
		title := header["title"]
		if title == "" {
			title = humanTitle(ex.Slug)
		}
		s := &chatLogStream{
			dir:    dir,
			mdPath: ex.Path,
			meta: chatExportMeta{
				Title:   title,
				Date:    ex.Date,
				Index:   ex.Index,
				Slug:    ex.Slug,
				Session: sessionID,
				Agent:   agent,
				Version: version,
			},
			imageMap: map[string]string{},
			assets:   chatAssetMode,
			f:        f,
		}
		s.recoverFromHistory(history)
		return s, nil
	}
	return nil, nil
}

// recoverFromHistory re-folds the in-memory event history to rebuild the
// renderer carry-state after a resume: lastTs via renderChatBubble, and
// assetN/imageMap by re-walking each event's attachments in order. The asset
// files themselves were copied when their events first streamed (their upload
// sources may be long gone), so each ordinal is matched back to the existing
// `{date}-{NN}-{n}-{sha12}…` file in assets/ instead of being recopied.
func (s *chatLogStream) recoverFromHistory(history []Event) {
	assetsDir := exportAssetsDir(s.mdPath)
	for _, e := range history {
		switch e.Type {
		case "userMessage", "agentMessage", "verbalReply", "mcpApp", "mcpAppCall":
		default:
			continue
		}
		for _, fr := range e.Files {
			if fr.Path == "" {
				continue
			}
			if _, ok := s.imageMap[fr.Path]; ok {
				continue
			}
			s.assetN++
			prefix := fmt.Sprintf("%s%d-", chatAssetPrefix(s.meta.Date, s.meta.Index), s.assetN)
			if matches, _ := filepath.Glob(filepath.Join(assetsDir, prefix+"*")); len(matches) > 0 {
				s.imageMap[fr.Path] = "./assets/" + filepath.Base(matches[0])
			} else if !keepsAsset(s.assets, fr) {
				s.imageMap[fr.Path] = assetPlaceholder(fr, s.assetN)
			}
		}
		renderChatBubble(e, &s.st, s.imageMap)
	}
}

// SetTitle renames the export to `{date}-{NN}-{slug}.md` (slug derived like
// export_chat_md) and rewrites the whole file from the in-memory history —
// the title is baked into the header comment, the H1, and the byline, so a
// rename is always a full rewrite. Afterwards the stream returns to pure
// appending. history must be the bus's full event history.
func (s *chatLogStream) SetTitle(title string, history []Event) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.f == nil && !s.stopped {
		return fmt.Errorf("chat log stream is closed")
	}
	return s.setTitleLocked(title, history)
}

// setTitleLocked is SetTitle's body; the caller must hold s.mu.
func (s *chatLogStream) setTitleLocked(title string, history []Event) error {
	slug := slugifyTitle(title)
	if slug == "" {
		return fmt.Errorf("title %q slugifies to nothing — need at least one alphanumeric character", title)
	}

	meta := s.meta
	meta.Slug = slug
	meta.Title = humanTitle(slug)
	newPath := renamedMDPath(s.mdPath, s.dir, meta.Date, meta.Index, slug)

	// Full rewrite: fresh fold state, but the existing imageMap — assets were
	// copied when their events streamed and the upload sources may be gone.
	var st renderState
	var b strings.Builder
	b.WriteString(renderChatMarkdown(nil, meta, nil))
	for _, e := range history {
		b.WriteString(renderChatBubble(e, &st, s.imageMap))
	}

	// Build the new file and open its append handle BEFORE touching the old
	// one: if anything here fails, the stream keeps appending to the current
	// filename instead of going dark mid-rename.
	if err := os.WriteFile(newPath, []byte(b.String()), 0644); err != nil {
		if newPath != s.mdPath {
			os.Remove(newPath) // best-effort: no half-written twin
		}
		return fmt.Errorf("rewrite %s: %w", newPath, err)
	}
	f, err := os.OpenFile(newPath, os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		if newPath != s.mdPath {
			os.Remove(newPath)
		}
		return fmt.Errorf("reopen %s: %w", newPath, err)
	}

	// Commit the swap. Retiring the old name is best-effort: after
	// chatlog_optout it is already gone, and a failed remove only leaves a
	// stale twin behind — never abandon the live stream over it.
	if s.f != nil {
		s.f.Close()
	}
	if newPath != s.mdPath {
		if err := os.Remove(s.mdPath); err != nil && !os.IsNotExist(err) {
			log.Printf("agent-chat: chatlog stream: retire %s: %v", s.mdPath, err)
		}
	}
	s.mdPath = newPath
	s.meta = meta
	s.f = f
	s.st = st
	s.stopped = false // set_chat_title re-arms a stream stopped by chatlog_optout/chatlog_close
	s.optedOut = false
	return nil
}

// Optout implements chatlog_optout: stop appending, delete this session's .md
// (assets stay — their content-sha names may be shared with other sessions;
// orphans are harmless) and regenerate index.html so the archive no longer
// lists it. SetTitle re-arms.
// isProvisionalSlug reports whether slug is an auto-generated untitled name
// (plain, or tagged with the session UUID) rather than an agent-chosen title.
func isProvisionalSlug(slug string) bool {
	return slug == "untitled" || strings.HasPrefix(slug, "untitled-")
}

// CloseOut implements chatlog_close: freeze the .md export so a git commit of
// the archive stays clean — the file stops changing until set_chat_title
// re-opens it (which rewrites from full history, so messages arriving while
// frozen are backfilled, not lost; the JSONL event log keeps recording
// regardless). A still-untitled export must be named in this call; an
// already-titled export is never renamed here — a different title errors so
// filename churn on a committed file is always a deliberate set_chat_title,
// never a side effect of closing. Idempotent: closing a closed stream returns
// the same paths again. Returns the exact paths to git add: the .md, its
// assets, the archive's .gitignore when it has one, index.html, and the shared
// viewer assets — minus any of those last three the repo gitignores, since `git add` refuses a command that names an
// ignored path and would then stage nothing at all.
func (s *chatLogStream) CloseOut(title string, history []Event) ([]string, error) {
	s.mu.Lock()
	if s.optedOut {
		s.mu.Unlock()
		return nil, fmt.Errorf("chatlog_optout deleted this session's export — nothing to close (set_chat_title re-enables the export)")
	}
	if isProvisionalSlug(s.meta.Slug) {
		if strings.TrimSpace(title) == "" {
			s.mu.Unlock()
			return nil, fmt.Errorf("export is still untitled (%s) — pass title, or call set_chat_title first", filepath.Base(s.mdPath))
		}
		if err := s.setTitleLocked(title, history); err != nil {
			s.mu.Unlock()
			return nil, err
		}
	} else if slug := slugifyTitle(title); slug != "" && slug != s.meta.Slug {
		s.mu.Unlock()
		return nil, fmt.Errorf("export is already titled %q — refusing to rename to %q while closing (a rename would churn an already-committed file; retitle deliberately with set_chat_title, then chatlog_close again)", s.meta.Slug, slug)
	}
	if s.f != nil {
		s.f.Close()
		s.f = nil
	}
	s.stopped = true
	dir, mdPath := s.dir, s.mdPath
	assetPrefix := chatAssetPrefix(s.meta.Date, s.meta.Index)
	s.mu.Unlock()

	if err := regenerateIndexHTML(dir); err != nil {
		return nil, fmt.Errorf("regenerate index: %w", err)
	}
	paths := []string{mdPath}
	assets, _ := filepath.Glob(filepath.Join(exportAssetsDir(mdPath), assetPrefix+"*"))
	paths = append(paths, assets...)
	for _, shared := range []string{
		filepath.Join(dir, ".gitignore"),
		filepath.Join(dir, "index.html"),
		filepath.Join(viewerAssetsDir(dir), "viewer.css"),
		filepath.Join(viewerAssetsDir(dir), "viewer.js"),
	} {
		if _, err := os.Stat(shared); err == nil && !gitIgnores(shared) {
			paths = append(paths, shared)
		}
	}
	return paths, nil
}

// gitIgnores reports whether a .gitignore rule excludes path. A file git
// already tracks is never reported, whatever the rules say — `git add` takes
// it — and neither is anything outside a git repo, or when git is missing: all
// of those keep the tracked-file behaviour.
func gitIgnores(path string) bool {
	cmd := exec.Command("git", "check-ignore", "-q", "--", filepath.Base(path))
	cmd.Dir = filepath.Dir(path)
	return cmd.Run() == nil
}

// chatLogStatus is what an external orchestrator needs to decide whether to
// offer discarding or committing this session's chat log.
type chatLogStatus struct {
	// Enabled is false when AGENT_CHAT_EXPORT_DIR was unset at boot, i.e.
	// there is no export for this session at all.
	Enabled bool `json:"enabled"`
	// Path is the current .md, absolute. It MOVES: an untitled export is
	// renamed by set_chat_title, so this must be re-read, never cached.
	Path string `json:"path,omitempty"`
	Dir  string `json:"dir,omitempty"`
	Slug string `json:"slug,omitempty"`
	// Titled distinguishes a real title from the provisional
	// "untitled-{host session uuid}" name.
	Titled bool `json:"titled"`
	// Stopped: no further appends (chatlog_close or chatlog_optout).
	Stopped bool `json:"stopped"`
	// OptedOut: the .md was deleted. Stopped is always true too.
	OptedOut bool `json:"optedOut"`
	// Exists is a stat of Path -- the honest answer to "is there still a file
	// to commit or discard", which Stopped alone does not give (a closed
	// export is stopped but very much still on disk).
	Exists bool `json:"exists"`
}

// Status snapshots the export for an external orchestrator. Nil-safe: a nil
// stream is the feature-off case and reports a zero status rather than
// panicking, so callers need no separate enabled check.
func (s *chatLogStream) Status() chatLogStatus {
	if s == nil {
		return chatLogStatus{}
	}
	s.mu.Lock()
	st := chatLogStatus{
		Enabled:  true,
		Path:     s.mdPath,
		Dir:      s.dir,
		Slug:     s.meta.Slug,
		Titled:   !isProvisionalSlug(s.meta.Slug),
		Stopped:  s.stopped,
		OptedOut: s.optedOut,
	}
	s.mu.Unlock()
	// Stat outside the lock: it is filesystem I/O and nothing above depends
	// on it staying consistent with the fields under mu.
	if st.Path != "" {
		if _, err := os.Stat(st.Path); err == nil {
			st.Exists = true
		}
	}
	return st
}

func (s *chatLogStream) Optout() error {
	s.mu.Lock()
	s.stopped = true
	s.optedOut = true
	if s.f != nil {
		s.f.Close()
		s.f = nil
	}
	mdPath, dir := s.mdPath, s.dir
	s.mu.Unlock()

	if err := os.Remove(mdPath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove %s: %w", mdPath, err)
	}
	return regenerateIndexHTML(dir)
}

// Close flushes and closes the stream's file (the SIGTERM path — nothing else
// needs writing at session end; every bubble is already on disk). It
// deliberately does NOT regenerate index.html: index.html is a tracked file
// and must only change when the export set changes in a committable way (see
// regenerateIndexHTML's contract), which a session merely ending is not.
// Subsequent HandleEvent calls are no-ops.
func (s *chatLogStream) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.f != nil {
		s.f.Sync()
		s.f.Close()
		s.f = nil
	}
}

// MDPath returns the current path of the stream's markdown file.
func (s *chatLogStream) MDPath() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.mdPath
}

// Dir returns the export directory the stream writes into.
func (s *chatLogStream) Dir() string {
	return s.dir
}

// HandleEvent appends one bubble for a renderable event: attachments are
// copied into assets/ immediately, then the rendered markdown (possibly empty
// for blank turns) is appended to the file. Hidden bookkeeping events and
// anything after chatlog_optout write nothing.
func (s *chatLogStream) HandleEvent(e Event) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopped || s.f == nil {
		return
	}
	switch e.Type {
	case "userMessage", "agentMessage", "verbalReply", "mcpApp", "mcpAppCall", "profile", eventJoined, eventLeft:
	default:
		return
	}
	if e.Seq != 0 && e.Seq <= s.lastSeq {
		return // already in the file a Rewrite made (redact.go)
	}
	// Published before a secret was saved, and still on its way here.
	e, _ = secrets.redactEvent(e)
	if len(e.Files) > 0 {
		warnings, err := writeEventAttachments(e, exportAssetsDir(s.mdPath), s.meta.Date, s.meta.Index, s.assets, &s.assetN, s.imageMap)
		for _, w := range warnings {
			log.Printf("agent-chat: chatlog stream: %s", w)
		}
		if err != nil {
			log.Printf("agent-chat: chatlog stream: copy attachments: %v", err)
		}
	}
	md := renderChatBubble(e, &s.st, s.imageMap)
	if md == "" {
		return
	}
	if _, err := s.f.WriteString(md); err != nil {
		log.Printf("agent-chat: chatlog stream: append %s: %v", s.mdPath, err)
		return
	}
	s.f.Sync()
}
