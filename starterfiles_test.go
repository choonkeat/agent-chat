package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Files a host app passes to send_chat_message (swe-swe's homepage box) become
// real attachments, under the same upload-folder rule as Ask aside.
func TestAdoptPushedFilesAttachesUploads(t *testing.T) {
	other := asideFixture(t)
	img := writeFile(t, filepath.Join(other, "0123abcd-shot.png"), "png!")
	text, files := adoptPushedFiles("look at this", []PushedFile{{Path: img, Type: "image/png"}})
	if text != "look at this" {
		t.Errorf("text = %q", text)
	}
	if len(files) != 1 || files[0].Name != "shot.png" || files[0].Type != "image/png" || filepath.Dir(files[0].Path) != uploadDir {
		t.Fatalf("files = %+v", files)
	}
	os.RemoveAll(other)
	if b, _ := os.ReadFile(files[0].Path); string(b) != "png!" {
		t.Errorf("copy after the original is gone = %q", b)
	}
}

func TestAdoptPushedFilesNeverDropsOneSilently(t *testing.T) {
	asideFixture(t)
	secret := writeFile(t, filepath.Join(t.TempDir(), "0123abcd-secret.txt"), "secret")
	text, files := adoptPushedFiles("hi", []PushedFile{{Path: secret, Type: "text/plain"}})
	if len(files) != 0 {
		t.Fatalf("a file outside an upload folder was attached: %+v", files)
	}
	if !strings.HasPrefix(text, "hi\n\n") || !strings.Contains(text, secret) {
		t.Errorf("text = %q, want the refused path listed", text)
	}
}

func TestAdoptPushedFilesWithoutFilesIsUnchanged(t *testing.T) {
	asideFixture(t)
	if text, files := adoptPushedFiles("hi", nil); text != "hi" || files != nil {
		t.Errorf("= %q, %+v", text, files)
	}
}
