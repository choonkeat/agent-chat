package main

import (
	"errors"
	"io"
	"log"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// Files on an Ask aside message.
//
// Ask aside (client-dist/app.js, buildAsideMessage) reaches the new chat as one
// piece of text: the host app passes on nothing else. Files attached to the
// question are therefore listed at its end, the way FormatMessages shows them
// to an agent:
//
//	Attached files:
//	  /tmp/agent-chat-uploads-123/0123abcd-photo.png (image/png, 1.4 MB)
//
// Here that list is turned back into real attachments, so the first bubble
// shows a thumbnail, a video preview or a link, as in any other chat. The files
// sit in the other chat's upload folder, which this server does not serve, so
// each gets its own copy here.

const (
	asideMessagePrefix = "Side question about "
	asideFilesHeading  = "\n\nAttached files:\n"
)

var asideFileLineRE = regexp.MustCompile(`^  (/.+) \(([^(),]*(?:;[^(),]*)?), [^(),]*\)$`)

// adoptAsideFiles splits an Ask aside message into its text and its files. Any
// other message comes back unchanged. A file that cannot be taken over keeps its
// line in the text, so nothing is lost silently.
func adoptAsideFiles(text string) (string, []FileRef) {
	if !strings.HasPrefix(text, asideMessagePrefix) {
		return text, nil
	}
	at := strings.LastIndex(text, asideFilesHeading)
	if at < 0 {
		return text, nil
	}
	lines := strings.Split(strings.TrimRight(text[at+len(asideFilesHeading):], "\n"), "\n")
	matches := make([][]string, len(lines))
	for i, line := range lines {
		// Anything else down there means this is not our list: leave it all.
		if matches[i] = asideFileLineRE.FindStringSubmatch(line); matches[i] == nil {
			return text, nil
		}
	}
	var files []FileRef
	var kept []string
	for i, m := range matches {
		ref, err := adoptUpload(m[1], m[2])
		if err != nil {
			log.Printf("ask aside: %s not attached: %v", m[1], err)
			kept = append(kept, lines[i])
			continue
		}
		files = append(files, ref)
	}
	if len(files) == 0 {
		return text, nil
	}
	text = text[:at]
	if len(kept) > 0 {
		text += asideFilesHeading + strings.Join(kept, "\n")
	}
	return text, files
}

// PushedFile is a file a host app attaches to send_chat_message. It names an
// upload already on this machine's disk, e.g. one made in starter mode.
type PushedFile struct {
	Path string `json:"path" jsonschema:"Absolute path of a file uploaded to an agent-chat on this machine"`
	Type string `json:"type,omitempty" jsonschema:"MIME type"`
}

// adoptPushedFiles turns pushed files into real attachments. One that cannot be
// taken over is listed in the text instead, so nothing is lost silently.
func adoptPushedFiles(text string, pushed []PushedFile) (string, []FileRef) {
	var files []FileRef
	var kept []string
	for _, p := range pushed {
		ref, err := adoptUpload(p.Path, p.Type)
		if err != nil {
			log.Printf("send_chat_message: %s not attached: %v", p.Path, err)
			kept = append(kept, "  "+p.Path)
			continue
		}
		files = append(files, ref)
	}
	if len(kept) > 0 {
		text += asideFilesHeading + strings.Join(kept, "\n")
	}
	return text, files
}

// adoptUpload gives this server its own copy of a file uploaded to another chat
// on this machine. The path came in a message, so only an upload is accepted: a
// regular file (not a link) with an upload's name, directly inside an upload
// folder.
func adoptUpload(path, typ string) (FileRef, error) {
	base := filepath.Base(path)
	prefix := uploadPrefixRE.FindString(base)
	if prefix == "" || filepath.Clean(path) != path {
		return FileRef{}, errors.New("not an uploaded file")
	}
	if !isRegularFile(path) {
		return FileRef{}, errors.New("missing, or not a regular file")
	}
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return FileRef{}, err
	}
	if !isUploadFolder(dir) {
		return FileRef{}, errors.New("not in an upload folder")
	}

	name := strings.TrimPrefix(base, prefix)
	savedName := uuid.New().String()[:8] + "-" + name
	dest := filepath.Join(uploadDir, savedName)
	if err := linkOrCopy(filepath.Join(dir, base), dest); err != nil {
		return FileRef{}, err
	}
	info, err := os.Stat(dest)
	if err != nil {
		return FileRef{}, err
	}
	if typ == "" || typ == "application/octet-stream" {
		if t := mime.TypeByExtension(filepath.Ext(name)); t != "" {
			typ = t
		}
	}
	return FileRef{
		Name: name,
		Path: dest,
		URL:  "/uploads/" + url.PathEscape(savedName),
		Size: info.Size(),
		Type: typ,
	}, nil
}

// isUploadFolder says whether dir (links already resolved) is where an
// agent-chat keeps uploads: this server's own folder, or the default one of
// another (see main.go). A custom --upload-dir of another server is unknown
// here, so its files stay listed as text unless both use the same folder.
func isUploadFolder(dir string) bool {
	if own, err := filepath.EvalSymlinks(uploadDir); err == nil && dir == own {
		return true
	}
	tmp, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil || filepath.Dir(dir) != tmp {
		return false
	}
	ok, _ := filepath.Match("agent-chat-uploads-*", filepath.Base(dir))
	return ok
}

// linkOrCopy makes dest a second name for src, which is instant for a large
// video and safe because an upload is never written to again. Across
// filesystems it copies.
func linkOrCopy(src, dest string) error {
	if os.Link(src, dest) == nil {
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(dest)
	}
	return err
}
