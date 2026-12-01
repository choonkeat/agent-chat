package main

// uploadrename.go -- rename an uploaded file before its message is sent.
//
// The agent is given the saved path, not the display name, so a rename has to
// move the file on disk. The random "xxxxxxxx-" prefix saveUploadedFile put on
// it is kept: two uploads may share a name without colliding.

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

const (
	renameMaxChars = 100
	// Filesystems cap a name at 255 bytes; the prefix takes 9 of them.
	renameMaxBytes = 255 - 9
)

// renameMu orders renames against checks. cancelledRenames holds the ops a check
// has settled: a rename delayed on the way must not move the file after the
// browser was told it had not.
var (
	renameMu         sync.Mutex
	cancelledRenames = map[string]bool{}
)

var uploadPrefixRE = regexp.MustCompile(`^[0-9a-f]{8}-`)

// cleanRenameName trims the name and refuses one that cannot be a filename.
// The messages are shown to the user as they are.
func cleanRenameName(name string) (string, error) {
	name = strings.TrimSpace(name)
	switch {
	case name == "" || name == "." || name == "..":
		return "", errors.New("Enter a name")
	case !utf8.ValidString(name):
		return "", errors.New("That name cannot be used")
	case strings.ContainsAny(name, `/\`):
		return "", errors.New(`A name cannot contain / or \`)
	case strings.IndexFunc(name, unicode.IsControl) >= 0:
		return "", errors.New("That name cannot be used")
	case utf8.RuneCountInString(name) > renameMaxChars || len(name) > renameMaxBytes:
		return "", errors.New("That name is too long")
	}
	return name, nil
}

func isRegularFile(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular()
}

// handleUploadRename takes {op, path, name} and answers {name, path, url,
// renamed}. Only a file directly inside uploadDir, with an upload's prefix, can
// be renamed. With check, nothing is moved: the answer says whether the rename
// happened, and from then on op can no longer happen.
func handleUploadRename(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var body struct {
		Op    string `json:"op"`
		Path  string `json:"path"`
		Name  string `json:"name"`
		Check bool   `json:"check"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	name, err := cleanRenameName(body.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	base := filepath.Base(body.Path)
	prefix := uploadPrefixRE.FindString(base)
	oldPath := filepath.Join(uploadDir, base)
	if prefix == "" || filepath.Clean(body.Path) != oldPath {
		http.Error(w, "not an uploaded file", http.StatusForbidden)
		return
	}
	savedName := prefix + name
	newPath := filepath.Join(uploadDir, savedName)

	renameMu.Lock()
	defer renameMu.Unlock()
	if body.Check && body.Op != "" {
		cancelledRenames[body.Op] = true
	}
	oldThere := isRegularFile(oldPath)
	// Already moved by an earlier try whose answer was lost.
	renamed := isRegularFile(newPath) && (newPath == oldPath || !oldThere)
	if !renamed && !oldThere {
		http.Error(w, "The file is no longer there", http.StatusNotFound)
		return
	}
	if !renamed && !body.Check {
		if cancelledRenames[body.Op] {
			http.Error(w, "That rename was given up on", http.StatusConflict)
			return
		}
		if err := os.Rename(oldPath, newPath); err != nil {
			http.Error(w, "Could not rename the file", http.StatusInternalServerError)
			return
		}
		renamed = true
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"name":    name,
		"path":    newPath,
		"url":     "/uploads/" + url.PathEscape(savedName),
		"renamed": renamed,
	})
}
