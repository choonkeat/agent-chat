package main

// chunkupload.go -- upload a file in pieces, each retried on its own.
//
// A single long POST of a big file is at the mercy of whatever sits between
// the browser and this server: the swe-swe tunnel was seen cutting one off
// partway, which lost the whole upload. Here the page sends the file in pieces
// of at most chunkMaxBytes, so every request is short and a failure costs one
// piece, not everything sent so far.
//
//	POST /upload/start  {name, size, type}  -> {id}
//	PUT  /upload/chunk?id=&offset=  <bytes> -> {offset}
//	POST /upload/finish {id, sha256}        -> FileRef
//	POST /upload/cancel {id}                -> {}  (the page's Delete)
//
// Pieces are written to uploadDir/.partial/<id>, which /uploads/ does not
// serve, and the file is moved next to the other uploads only once it is
// complete and its SHA-256 (worked out by the page as it sent the pieces)
// matches what is on disk. A piece must start exactly where the file ends
// now. A resent piece the server already has is answered 409 with the current
// offset, which tells the page its earlier reply was lost and it can go on.
// Delete on a half-sent file cancels it, which deletes its partial file at
// once; partial files untouched for a day (a closed tab, a lost cancel) are
// deleted by sweepPartials as the backstop.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	chunkMaxBytes   = 8 << 20 // the page sends 5 MB; this leaves room
	partialDirName  = ".partial"
	partialMaxIdle  = 24 * time.Hour
	chunkNameMaxLen = 200
)

type chunkUpload struct {
	mu      sync.Mutex
	name    string
	typ     string
	size    int64
	offset  int64
	path    string
	touched time.Time
	gone    bool // cancelled: a piece still waiting on mu must not write
}

var (
	chunkUploadsMu sync.Mutex
	chunkUploads   = map[string]*chunkUpload{}
)

func partialDir() string { return filepath.Join(uploadDir, partialDirName) }

// cleanUploadName keeps the last path element and drops control characters,
// so a name from the page can never point outside uploadDir.
func cleanUploadName(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	name = filepath.Base(name)
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || name == "/" {
		name = "upload"
	}
	for len(name) > chunkNameMaxLen {
		_, n := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-n]
	}
	return name
}

// sweepPartials forgets and deletes uploads nobody has touched for a day.
func sweepPartials(now time.Time) {
	chunkUploadsMu.Lock()
	for id, u := range chunkUploads {
		u.mu.Lock()
		idle := now.Sub(u.touched) > partialMaxIdle
		u.mu.Unlock()
		if idle {
			delete(chunkUploads, id)
		}
	}
	chunkUploadsMu.Unlock()
	entries, err := os.ReadDir(partialDir())
	if err != nil {
		return
	}
	for _, e := range entries {
		info, err := e.Info()
		if err == nil && now.Sub(info.ModTime()) > partialMaxIdle {
			os.Remove(filepath.Join(partialDir(), e.Name()))
		}
	}
}

func lookupChunkUpload(id string) *chunkUpload {
	chunkUploadsMu.Lock()
	defer chunkUploadsMu.Unlock()
	return chunkUploads[id]
}

func dropChunkUpload(id string) {
	chunkUploadsMu.Lock()
	delete(chunkUploads, id)
	chunkUploadsMu.Unlock()
}

func handleUploadStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var b struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
		Type string `json:"type"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&b) != nil || b.Size < 0 {
		http.Error(w, "bad upload request", http.StatusBadRequest)
		return
	}
	if uploadMaxBytes > 0 && b.Size > uploadMaxBytes {
		http.Error(w, uploadTooLargeText(b.Size, uploadMaxBytes), http.StatusRequestEntityTooLarge)
		return
	}
	sweepPartials(time.Now())
	if err := os.MkdirAll(partialDir(), 0755); err != nil {
		http.Error(w, "cannot store upload: "+err.Error(), http.StatusInternalServerError)
		return
	}
	id := uuid.New().String()
	path := filepath.Join(partialDir(), id)
	f, err := os.Create(path)
	if err != nil {
		http.Error(w, "cannot store upload: "+err.Error(), http.StatusInternalServerError)
		return
	}
	f.Close()
	typ := b.Type
	if len(typ) > 200 {
		typ = ""
	}
	u := &chunkUpload{name: cleanUploadName(b.Name), typ: typ, size: b.Size, path: path, touched: time.Now()}
	chunkUploadsMu.Lock()
	chunkUploads[id] = u
	chunkUploadsMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "chunkSize": 5 << 20})
}

func handleUploadChunk(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	u := lookupChunkUpload(r.URL.Query().Get("id"))
	if u == nil {
		http.Error(w, "upload not found", http.StatusNotFound)
		return
	}
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil || offset < 0 {
		http.Error(w, "bad offset", http.StatusBadRequest)
		return
	}
	// Read the whole piece before touching the file: a connection that drops
	// halfway leaves nothing behind, and the resend starts clean.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, chunkMaxBytes))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			http.Error(w, "piece too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "piece did not arrive whole", http.StatusBadRequest)
		return
	}

	u.mu.Lock()
	defer u.mu.Unlock()
	if u.gone {
		http.Error(w, "upload not found", http.StatusNotFound)
		return
	}
	u.touched = time.Now()
	if offset != u.offset {
		writeJSON(w, http.StatusConflict, map[string]any{"offset": u.offset})
		return
	}
	if offset+int64(len(body)) > u.size {
		http.Error(w, "piece runs past the end of the file", http.StatusBadRequest)
		return
	}
	f, err := os.OpenFile(u.path, os.O_WRONLY, 0)
	if err == nil {
		_, err = f.WriteAt(body, offset)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
	}
	if err != nil {
		os.Truncate(u.path, u.offset)
		http.Error(w, "cannot store piece: "+err.Error(), http.StatusInternalServerError)
		return
	}
	u.offset += int64(len(body))
	writeJSON(w, http.StatusOK, map[string]any{"offset": u.offset})
}

func handleUploadFinish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var b struct {
		ID     string `json:"id"`
		SHA256 string `json:"sha256"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&b) != nil {
		http.Error(w, "bad finish request", http.StatusBadRequest)
		return
	}
	u := lookupChunkUpload(b.ID)
	if u == nil {
		http.Error(w, "upload not found", http.StatusNotFound)
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.gone {
		http.Error(w, "upload not found", http.StatusNotFound)
		return
	}
	if u.offset != u.size {
		writeJSON(w, http.StatusConflict, map[string]any{"offset": u.offset})
		return
	}
	// The fingerprint is checked against the bytes on disk, not the bytes as
	// they came in, so a piece stored twice, skipped or written wrong shows up.
	if b.SHA256 != "" {
		got, err := fileSHA256(u.path)
		if err != nil {
			http.Error(w, "cannot check upload: "+err.Error(), http.StatusInternalServerError)
			return
		}
		if !strings.EqualFold(got, b.SHA256) {
			os.Remove(u.path)
			dropChunkUpload(b.ID)
			http.Error(w, "file arrived damaged, attach it again", http.StatusUnprocessableEntity)
			return
		}
	}
	savedName := uuid.New().String()[:8] + "-" + u.name
	destPath := filepath.Join(uploadDir, savedName)
	if err := os.Rename(u.path, destPath); err != nil {
		http.Error(w, "cannot store upload: "+err.Error(), http.StatusInternalServerError)
		return
	}
	dropChunkUpload(b.ID)
	typ := u.typ
	if typ == "" {
		typ = mime.TypeByExtension(filepath.Ext(u.name))
	}
	writeJSON(w, http.StatusOK, FileRef{
		Name: u.name,
		Path: destPath,
		URL:  "/uploads/" + savedName,
		Size: u.size,
		Type: typ,
	})
}

// handleUploadCancel forgets an upload and deletes its partial file. It holds
// the upload's lock, so it waits for a piece being written and any piece
// still queued behind it finds the upload gone. An unknown id is answered 200
// too: the page sends this and forgets it, and an upload already finished,
// swept or cancelled has nothing left to remove.
func handleUploadCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var b struct {
		ID string `json:"id"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&b) != nil || b.ID == "" {
		http.Error(w, "bad cancel request", http.StatusBadRequest)
		return
	}
	chunkUploadsMu.Lock()
	u := chunkUploads[b.ID]
	delete(chunkUploads, b.ID)
	chunkUploadsMu.Unlock()
	if u != nil {
		u.mu.Lock()
		u.gone = true
		os.Remove(u.path)
		u.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, map[string]any{})
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// hidePartials keeps half-uploaded files out of /uploads/.
func hidePartials(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(filepath.ToSlash(filepath.Clean("/"+r.URL.Path)), "/")
		if p == partialDirName || strings.HasPrefix(p, partialDirName+"/") {
			http.NotFound(w, r)
			return
		}
		h.ServeHTTP(w, r)
	})
}
