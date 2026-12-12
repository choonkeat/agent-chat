package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func chunkStart(t *testing.T, name string, size int64) (int, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"name": name, "size": size, "type": "text/plain"})
	rr := httptest.NewRecorder()
	handleUploadStart(rr, httptest.NewRequest(http.MethodPost, "/upload/start", bytes.NewReader(body)))
	var got struct{ ID string }
	json.Unmarshal(rr.Body.Bytes(), &got)
	return rr.Code, got.ID
}

func chunkPut(id string, offset int64, b []byte) (int, int64) {
	rr := httptest.NewRecorder()
	handleUploadChunk(rr, httptest.NewRequest(http.MethodPut, fmt.Sprintf("/upload/chunk?id=%s&offset=%d", id, offset), bytes.NewReader(b)))
	var got struct{ Offset int64 }
	json.Unmarshal(rr.Body.Bytes(), &got)
	return rr.Code, got.Offset
}

func chunkFinish(id, sum string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]any{"id": id, "sha256": sum})
	rr := httptest.NewRecorder()
	handleUploadFinish(rr, httptest.NewRequest(http.MethodPost, "/upload/finish", bytes.NewReader(body)))
	return rr
}

func sha(b []byte) string { s := sha256.Sum256(b); return hex.EncodeToString(s[:]) }

func TestChunkUploadRoundTrip(t *testing.T) {
	withUploadLimit(t, 0)
	data := bytes.Repeat([]byte("abcdefghij"), 1000) // 10,000 bytes
	code, id := chunkStart(t, "notes.txt", int64(len(data)))
	if code != http.StatusOK || id == "" {
		t.Fatalf("start: %d %q", code, id)
	}
	if c, off := chunkPut(id, 0, data[:4000]); c != 200 || off != 4000 {
		t.Fatalf("piece 1: %d %d", c, off)
	}
	// A resend of a piece already stored (its reply was lost): 409 with the
	// current offset, and nothing is written twice.
	if c, off := chunkPut(id, 0, data[:4000]); c != http.StatusConflict || off != 4000 {
		t.Fatalf("resend: %d %d", c, off)
	}
	// Not finished yet: finish refuses and says how far it got.
	if rr := chunkFinish(id, sha(data)); rr.Code != http.StatusConflict {
		t.Fatalf("early finish: %d", rr.Code)
	}
	if c, off := chunkPut(id, 4000, data[4000:]); c != 200 || off != 10000 {
		t.Fatalf("piece 2: %d %d", c, off)
	}
	rr := chunkFinish(id, strings.ToUpper(sha(data)))
	if rr.Code != http.StatusOK {
		t.Fatalf("finish: %d %s", rr.Code, rr.Body)
	}
	var ref FileRef
	json.Unmarshal(rr.Body.Bytes(), &ref)
	got, err := os.ReadFile(ref.Path)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatalf("saved file differs (err %v)", err)
	}
	if ref.Name != "notes.txt" || filepath.Dir(ref.Path) != uploadDir || !strings.HasSuffix(ref.URL, "-notes.txt") || ref.Size != 10000 {
		t.Fatalf("ref = %+v", ref)
	}
	// The upload is gone once finished.
	if c, _ := chunkPut(id, 10000, []byte("x")); c != http.StatusNotFound {
		t.Fatalf("after finish: %d", c)
	}
}

func TestChunkUploadDamagedFileIsRefusedAndDeleted(t *testing.T) {
	withUploadLimit(t, 0)
	data := []byte("hello world")
	_, id := chunkStart(t, "a.txt", int64(len(data)))
	chunkPut(id, 0, data)
	rr := chunkFinish(id, sha([]byte("hello worle")))
	if rr.Code != http.StatusUnprocessableEntity || !strings.Contains(rr.Body.String(), "damaged") {
		t.Fatalf("finish: %d %s", rr.Code, rr.Body)
	}
	left, _ := os.ReadDir(partialDir())
	all, _ := os.ReadDir(uploadDir)
	if len(left) != 0 || len(all) != 1 { // only .partial itself
		t.Fatalf("leftovers: partial=%d uploads=%d", len(left), len(all))
	}
}

func chunkCancel(body string) *httptest.ResponseRecorder {
	rr := httptest.NewRecorder()
	handleUploadCancel(rr, httptest.NewRequest(http.MethodPost, "/upload/cancel", strings.NewReader(body)))
	return rr
}

func TestChunkUploadCancelDeletesThePartial(t *testing.T) {
	withUploadLimit(t, 0)
	data := bytes.Repeat([]byte("x"), 100)
	_, id := chunkStart(t, "big.mov", int64(len(data)))
	chunkPut(id, 0, data[:40])
	if _, err := os.Stat(filepath.Join(partialDir(), id)); err != nil {
		t.Fatalf("partial should exist before cancel: %v", err)
	}
	if rr := chunkCancel(`{"id":"` + id + `"}`); rr.Code != http.StatusOK {
		t.Fatalf("cancel: %d %s", rr.Code, rr.Body)
	}
	if _, err := os.Stat(filepath.Join(partialDir(), id)); !os.IsNotExist(err) {
		t.Fatalf("partial still on disk after cancel: %v", err)
	}
	if lookupChunkUpload(id) != nil {
		t.Fatal("upload still known after cancel")
	}
	// Late pieces and a late finish find nothing; nothing is recreated.
	if c, _ := chunkPut(id, 40, data[40:]); c != http.StatusNotFound {
		t.Fatalf("piece after cancel: %d", c)
	}
	if rr := chunkFinish(id, sha(data)); rr.Code != http.StatusNotFound {
		t.Fatalf("finish after cancel: %d", rr.Code)
	}
	if left, _ := os.ReadDir(partialDir()); len(left) != 0 {
		t.Fatalf("partials left: %d", len(left))
	}
	// Cancelling again, or an id never seen, is harmless.
	if rr := chunkCancel(`{"id":"` + id + `"}`); rr.Code != http.StatusOK {
		t.Fatalf("second cancel: %d", rr.Code)
	}
	if rr := chunkCancel(`{"id":"no-such-upload"}`); rr.Code != http.StatusOK {
		t.Fatalf("unknown id: %d", rr.Code)
	}
	if rr := chunkCancel(`{}`); rr.Code != http.StatusBadRequest {
		t.Fatalf("no id: %d", rr.Code)
	}
}

// A piece already read and waiting for the upload's lock when the cancel
// lands must not write the file back.
func TestChunkUploadCancelBeatsAQueuedPiece(t *testing.T) {
	withUploadLimit(t, 0)
	data := bytes.Repeat([]byte("y"), 100)
	_, id := chunkStart(t, "big.mov", int64(len(data)))
	u := lookupChunkUpload(id)
	u.mu.Lock() // a piece being written
	done := make(chan int)
	go func() { c, _ := chunkPut(id, 0, data); done <- c }()
	time.Sleep(50 * time.Millisecond) // the piece is read and waits on the lock
	cancelled := make(chan int)
	go func() { cancelled <- chunkCancel(`{"id":"` + id + `"}`).Code }()
	time.Sleep(50 * time.Millisecond)
	u.mu.Unlock()
	if c := <-done; c != http.StatusNotFound && c != http.StatusOK {
		t.Fatalf("queued piece: %d", c)
	}
	if c := <-cancelled; c != http.StatusOK {
		t.Fatalf("cancel: %d", c)
	}
	if _, err := os.Stat(filepath.Join(partialDir(), id)); !os.IsNotExist(err) {
		t.Fatalf("partial came back: %v", err)
	}
}

func TestChunkUploadRefusals(t *testing.T) {
	withUploadLimit(t, 1000)
	if code, _ := chunkStart(t, "big.bin", 2000); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("over limit: %d", code)
	}
	_, id := chunkStart(t, "ok.bin", 10)
	if c, off := chunkPut(id, 5, []byte("x")); c != http.StatusConflict || off != 0 {
		t.Fatalf("gap: %d %d", c, off)
	}
	if c, _ := chunkPut(id, 0, make([]byte, 11)); c != http.StatusBadRequest {
		t.Fatalf("past end: %d", c)
	}
	if c, _ := chunkPut("nope", 0, []byte("x")); c != http.StatusNotFound {
		t.Fatalf("unknown id: %d", c)
	}
}

func TestChunkUploadEmptyFile(t *testing.T) {
	withUploadLimit(t, 0)
	_, id := chunkStart(t, "empty.txt", 0)
	if rr := chunkFinish(id, sha(nil)); rr.Code != http.StatusOK {
		t.Fatalf("finish: %d %s", rr.Code, rr.Body)
	}
}

func TestCleanUploadName(t *testing.T) {
	cases := map[string]string{
		"../../etc/passwd": "passwd",
		`C:\Users\me\a.png`: "a.png",
		"":                 "upload",
		"..":               "upload",
		"a\x00b\nc.txt":    "abc.txt",
		"héllo.txt":        "héllo.txt",
	}
	for in, want := range cases {
		if got := cleanUploadName(in); got != want {
			t.Errorf("cleanUploadName(%q) = %q, want %q", in, got, want)
		}
	}
	long := strings.Repeat("é", 300)
	if got := cleanUploadName(long); len(got) > chunkNameMaxLen || !strings.HasPrefix(long, got) {
		t.Errorf("long name not cut on a character boundary: %d bytes", len(got))
	}
}

func TestPartialsAreHiddenAndSwept(t *testing.T) {
	withUploadLimit(t, 0)
	_, id := chunkStart(t, "a.txt", 5)
	h := hidePartials(http.FileServer(http.Dir(uploadDir)))
	for _, p := range []string{"/.partial/" + id, "/.partial/", "/x/../.partial/" + id} {
		rr := httptest.NewRecorder()
		h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, p, nil))
		if rr.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", p, rr.Code)
		}
	}
	old := time.Now().Add(-25 * time.Hour)
	os.Chtimes(filepath.Join(partialDir(), id), old, old)
	lookupChunkUpload(id).touched = old
	sweepPartials(time.Now())
	if lookupChunkUpload(id) != nil {
		t.Error("idle upload still known")
	}
	if _, err := os.Stat(filepath.Join(partialDir(), id)); !os.IsNotExist(err) {
		t.Error("idle partial file still on disk")
	}
}
