package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const asideHead = "Side question about [another chat](agent-chats/x.md):\n\n> quote\n\nWhat is this?"

// asideFixture points this server at its own upload folder and makes another
// chat's default one, with TMPDIR standing in for /tmp.
func asideFixture(t *testing.T) (other string) {
	t.Helper()
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	orig := uploadDir
	uploadDir = t.TempDir()
	t.Cleanup(func() { uploadDir = orig })
	other = filepath.Join(tmp, "agent-chat-uploads-42")
	if err := os.Mkdir(other, 0755); err != nil {
		t.Fatal(err)
	}
	return other
}

func writeFile(t *testing.T, path, body string) string {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestAdoptAsideFilesTurnsTheListIntoAttachments(t *testing.T) {
	other := asideFixture(t)
	img := writeFile(t, filepath.Join(other, "0123abcd-my photo (1) #2.png"), "png!")
	doc := writeFile(t, filepath.Join(other, "0123abce-notes.txt"), "hello")
	text, files := adoptAsideFiles(asideHead + "\n\nAttached files:\n  " + img + " (image/png, 4 B)\n  " +
		doc + " (text/plain; charset=utf-8, 5 B)")
	if text != asideHead {
		t.Errorf("text = %q", text)
	}
	if len(files) != 2 {
		t.Fatalf("files = %+v", files)
	}
	f := files[0]
	if f.Name != "my photo (1) #2.png" || f.Type != "image/png" || f.Size != 4 || filepath.Dir(f.Path) != uploadDir {
		t.Errorf("image = %+v", f)
	}
	if !strings.HasSuffix(f.URL, "-my%20photo%20%281%29%20%232.png") && !strings.HasSuffix(f.URL, "-my%20photo%20(1)%20%232.png") {
		t.Errorf("url = %q", f.URL)
	}
	if b, err := os.ReadFile(files[1].Path); err != nil || string(b) != "hello" {
		t.Errorf("copy = %q, %v", b, err)
	}
	// The copy outlives the other chat's folder.
	os.RemoveAll(other)
	if b, _ := os.ReadFile(f.Path); string(b) != "png!" {
		t.Errorf("copy after the original is gone = %q", b)
	}
}

func TestAdoptAsideFilesRefusesWhatIsNotAnUpload(t *testing.T) {
	other := asideFixture(t)
	elsewhere := t.TempDir()
	secret := writeFile(t, filepath.Join(elsewhere, "0123abcd-secret.txt"), "secret")
	link := filepath.Join(other, "0123abcd-link.txt")
	if err := os.Symlink(secret, link); err != nil {
		t.Fatal(err)
	}
	linkDir := filepath.Join(os.TempDir(), "agent-chat-uploads-link")
	if err := os.Symlink(elsewhere, linkDir); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(other, ".partial")
	os.Mkdir(nested, 0755)
	for name, path := range map[string]string{
		"outside":       secret,
		"symlink":       link,
		"linked folder": filepath.Join(linkDir, "0123abcd-secret.txt"),
		"dot dot":       other + "/../../" + filepath.Base(elsewhere) + "/0123abcd-secret.txt",
		"no prefix":     writeFile(t, filepath.Join(other, "plain.txt"), "x"),
		"nested":        writeFile(t, filepath.Join(nested, "0123abcd-half.txt"), "x"),
		"missing":       filepath.Join(other, "0123abcd-gone.txt"),
		"folder itself": other,
	} {
		msg := asideHead + "\n\nAttached files:\n  " + path + " (text/plain, 6 B)"
		if text, files := adoptAsideFiles(msg); text != msg || files != nil {
			t.Errorf("%s: text = %q, files = %+v", name, text, files)
		}
	}
	if left, _ := os.ReadDir(uploadDir); len(left) != 0 {
		t.Errorf("upload folder not empty: %v", left)
	}
}

func TestAdoptAsideFilesKeepsTheLineOfAMissingFile(t *testing.T) {
	other := asideFixture(t)
	good := writeFile(t, filepath.Join(other, "0123abcd-a.txt"), "a")
	gone := "  " + filepath.Join(other, "0123abcd-gone.txt") + " (text/plain, 1 B)"
	text, files := adoptAsideFiles(asideHead + "\n\nAttached files:\n" + gone + "\n  " + good + " (text/plain, 1 B)")
	if len(files) != 1 || files[0].Name != "a.txt" {
		t.Errorf("files = %+v", files)
	}
	if text != asideHead+"\n\nAttached files:\n"+gone {
		t.Errorf("text = %q", text)
	}
}

func TestAdoptAsideFilesLeavesOtherMessagesAlone(t *testing.T) {
	other := asideFixture(t)
	list := "\n\nAttached files:\n  " + writeFile(t, filepath.Join(other, "0123abcd-a.txt"), "a") + " (text/plain, 1 B)"
	for _, msg := range []string{
		"hello",
		"an ordinary message" + list,
		asideHead,
		asideHead + list + "\nand then more words",
	} {
		if text, files := adoptAsideFiles(msg); text != msg || files != nil {
			t.Errorf("%q: text = %q, files = %+v", msg, text, files)
		}
	}
}
