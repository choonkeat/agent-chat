package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func postRename(t *testing.T, path, name string) *httptest.ResponseRecorder {
	t.Helper()
	b, _ := json.Marshal(map[string]string{"path": path, "name": name})
	rr := httptest.NewRecorder()
	handleUploadRename(rr, httptest.NewRequest(http.MethodPost, "/api/upload-rename", bytes.NewReader(b)))
	return rr
}

func renameFixture(t *testing.T) (dir, path string) {
	t.Helper()
	dir = t.TempDir()
	orig := uploadDir
	uploadDir = dir
	t.Cleanup(func() { uploadDir = orig })
	path = filepath.Join(dir, "0123abcd-old.png")
	if err := os.WriteFile(path, []byte("x"), 0644); err != nil {
		t.Fatal(err)
	}
	return dir, path
}

func TestUploadRenameMovesTheFile(t *testing.T) {
	dir, path := renameFixture(t)
	rr := postRename(t, path, "  login page #2.png ")
	if rr.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rr.Code, rr.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(dir, "0123abcd-login page #2.png")
	if got["name"] != "login page #2.png" || got["path"] != want ||
		got["url"] != "/uploads/0123abcd-login%20page%20%232.png" {
		t.Fatalf("got %v", got)
	}
	if b, err := os.ReadFile(want); err != nil || string(b) != "x" {
		t.Fatalf("renamed file: %q, %v", b, err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("old file still there: %v", err)
	}
}

func TestUploadRenameRefusesBadNames(t *testing.T) {
	_, path := renameFixture(t)
	for _, name := range []string{"", "  ", ".", "..", "a/b", `a\b`, "a\nb", "a\x00b",
		strings.Repeat("a", 101), strings.Repeat("\U0001F600", 80)} {
		if rr := postRename(t, path, name); rr.Code != http.StatusBadRequest {
			t.Errorf("%q: status %d, want 400", name, rr.Code)
		}
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
}

func TestUploadRenameOnlyTouchesUploads(t *testing.T) {
	dir, path := renameFixture(t)
	outside := filepath.Join(t.TempDir(), "0123abcd-old.png")
	noPrefix := filepath.Join(dir, "notes.txt")
	link := filepath.Join(dir, "89abcdef-link")
	for _, p := range []string{outside, noPrefix} {
		if err := os.WriteFile(p, []byte("y"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{outside, noPrefix, link, "", dir, filepath.Join(dir, "0123abcd-gone")} {
		if rr := postRename(t, p, "new.png"); rr.Code == http.StatusOK {
			t.Errorf("%q was renamed", p)
		}
	}
	for _, p := range []string{path, outside, noPrefix, link} {
		if _, err := os.Lstat(p); err != nil {
			t.Error(err)
		}
	}
}

func TestUploadRenameLostAnswer(t *testing.T) {
	dir, path := renameFixture(t)
	post := func(op, name string, check bool) (int, bool) {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"op": op, "path": path, "name": name, "check": check})
		rr := httptest.NewRecorder()
		handleUploadRename(rr, httptest.NewRequest(http.MethodPost, "/api/upload-rename", bytes.NewReader(b)))
		var got struct{ Renamed bool }
		json.Unmarshal(rr.Body.Bytes(), &got)
		return rr.Code, got.Renamed
	}
	// A check before the rename arrives says no, and stops it arriving later.
	if code, renamed := post("op1", "new.png", true); code != 200 || renamed {
		t.Fatalf("early check: %d %v", code, renamed)
	}
	if code, _ := post("op1", "new.png", false); code != http.StatusConflict {
		t.Fatalf("late rename: %d, want 409", code)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	// A rename whose answer was lost: check and repeat both say it happened.
	for _, check := range []bool{false, true, false} {
		if code, renamed := post("op2", "new.png", check); code != 200 || !renamed {
			t.Fatalf("check=%v: %d %v", check, code, renamed)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "0123abcd-new.png")); err != nil {
		t.Fatal(err)
	}
}
