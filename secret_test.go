package main

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// fakeSecret is what the leak checks search for.
const fakeSecret = "fake-Secret/4f9&x\"y"

// withFreshSecrets gives a test its own store, bus (with an on-disk event
// log), password directory and captured server log.
func withFreshSecrets(t *testing.T) (eventLog string, logged *bytes.Buffer) {
	t.Helper()
	oldSecrets, oldBus, oldDir := secrets, bus, mcpAppBaseDir
	dir := t.TempDir()
	eventLog = filepath.Join(dir, "events.jsonl")
	b, err := NewEventBusWithLog(eventLog)
	if err != nil {
		t.Fatal(err)
	}
	secrets, bus = newSecretStore(), b
	mcpAppBaseDir = func() (string, error) { return dir, nil }
	logged = &bytes.Buffer{}
	log.SetOutput(logged)
	useTempDirs(t)
	t.Cleanup(func() {
		b.Close()
		secrets, bus, mcpAppBaseDir = oldSecrets, oldBus, oldDir
		log.SetOutput(os.Stderr)
	})
	return eventLog, logged
}

func postSecret(body string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", secretPath, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	handleSecret(w, r)
	return w
}

func secretBody(id, value string) string {
	b, _ := json.Marshal(map[string]string{"id": id, "value": value})
	return string(b)
}

func TestSecretSavedWithoutLeaking(t *testing.T) {
	eventLog, logged := withFreshSecrets(t)
	sub := make(chan any, 16)
	bus.SubscribeTransient(sub)
	r := secrets.request("STRIPE_KEY", "run the payment tests")
	got := make(chan bool, 1)
	go func() { saved, _ := secrets.wait(context.Background(), r); got <- saved }()

	w := postSecret(secretBody(r.ID, fakeSecret+"\n"), nil)
	if w.Code != 200 {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	if !<-got {
		t.Fatal("wait reported cancelled")
	}
	if v, _ := secrets.get("STRIPE_KEY"); v != fakeSecret {
		t.Fatalf("stored %q", v)
	}

	disk, _ := os.ReadFile(eventLog)
	hist, _ := json.Marshal(bus.History())
	md := ""
	for _, e := range bus.History() {
		md += e.Text
	}
	bus.UnsubscribeTransient(sub)
	close(sub)
	live := ""
	for m := range sub {
		j, _ := json.Marshal(m)
		live += string(j)
	}
	if !strings.Contains(md, "STRIPE_KEY provided") {
		t.Errorf("chat does not say it was provided: %q", md)
	}
	for where, s := range map[string]string{"event log": string(disk), "history": string(hist), "chat text": md, "live messages": live, "response": w.Body.String(), "server log": logged.String()} {
		if strings.Contains(s, "fake-Secret") {
			t.Errorf("secret leaked into %s: %s", where, s)
		}
	}
}

func TestSecretCancel(t *testing.T) {
	withFreshSecrets(t)
	r := secrets.request("K", "x")
	if w := postSecret(`{"id":"`+r.ID+`","cancel":true}`, nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if saved, err := secrets.wait(context.Background(), r); saved || err != nil {
		t.Fatalf("saved=%v err=%v", saved, err)
	}
	if _, ok := secrets.get("K"); ok {
		t.Fatal("cancel stored something")
	}
	if w := postSecret(secretBody(r.ID, "late"), nil); w.Code != 404 {
		t.Fatalf("second answer: %d", w.Code)
	}
}

func TestSecretRefusals(t *testing.T) {
	withFreshSecrets(t)
	r := secrets.request("K", "x")
	for name, w := range map[string]*httptest.ResponseRecorder{
		"other site":   postSecret(secretBody(r.ID, fakeSecret), map[string]string{"Sec-Fetch-Site": "cross-site"}),
		"same-site":    postSecret(secretBody(r.ID, fakeSecret), map[string]string{"Sec-Fetch-Site": "same-site"}),
		"form content": postSecret(secretBody(r.ID, fakeSecret), map[string]string{"Content-Type": "text/plain"}),
		"empty":        postSecret(secretBody(r.ID, "\n\n"), nil),
		"zero byte":    postSecret(secretBody(r.ID, "a\x00b"), nil),
		"too large":    postSecret(secretBody(r.ID, strings.Repeat("a", secretMaxBytes+1)), nil),
		"not json":     postSecret(fakeSecret, nil),
		"unknown id":   postSecret(secretBody("nope", fakeSecret), nil),
	} {
		if w.Code < 400 {
			t.Errorf("%s: accepted with %d", name, w.Code)
		}
		if strings.Contains(w.Body.String(), "fake-Secret") {
			t.Errorf("%s: error echoes the secret", name)
		}
	}
	if len(secrets.names()) != 0 {
		t.Errorf("stored: %v", secrets.names())
	}
}

// A dropped tool call must not throw away what the user is typing.
func TestSecretSurvivesDroppedCall(t *testing.T) {
	withFreshSecrets(t)
	r := secrets.request("K", "x")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := secrets.wait(ctx, r); err == nil {
		t.Fatal("want the cancellation error")
	}
	if again := secrets.request("K", "new reason"); again != r || again.Reason != "new reason" {
		t.Fatal("asking again should reuse the pop-up already shown")
	} else {
		ctx2, c2 := context.WithCancel(context.Background())
		c2()
		secrets.wait(ctx2, again)
	}
	if w := postSecret(secretBody(r.ID, fakeSecret), nil); w.Code != 200 {
		t.Fatal(w.Code)
	}
	msgs := []UserMessage{{Text: "hi"}}
	bus.attachNotes(msgs)
	if len(msgs[0].Notes) != 1 || !strings.Contains(msgs[0].Notes[0], "K provided") {
		t.Fatalf("agent not told: %v", msgs[0].Notes)
	}
}

func TestSecretPendingMessageHasNoValues(t *testing.T) {
	s := newSecretStore()
	r := s.request("K", "x")
	v := fakeSecret
	s.answer(r.ID, &v)
	s.request("K", "replace it")
	j, _ := json.Marshal(s.pendingMessage())
	if strings.Contains(string(j), "fake-Secret") {
		t.Fatal(string(j))
	}
}

func TestCleanSecret(t *testing.T) {
	for in, want := range map[string]string{
		"abc\n": "abc", "abc\r\n": "abc", "a\nb\n": "a\nb\n", "a\r\nb": "a\nb", " a ": " a ",
	} {
		if got := cleanSecret(in); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}

var testSocketPort = 40000

// startTakeServer serves the take endpoint on a socket file, as agent-chat
// does, with the test's parent standing in for the agent.
func startTakeServer(t *testing.T) (port string) {
	t.Helper()
	testSocketPort++
	if err := listenSecretSocket(testSocketPort); err != nil {
		t.Fatal(err)
	}
	old := secretAgent
	secretAgent = os.Getppid() // this test process descends from it
	t.Cleanup(func() { secretAgent = old })
	return strconv.Itoa(testSocketPort)
}

func saveForTest(name, value string) {
	r := secrets.request(name, "x")
	secrets.answer(r.ID, &value)
}

func TestWithSecretRunsAndHides(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	var out, errOut bytes.Buffer
	code := runWithSecret([]string{"--port", port, "K", "--", "sh", "-c",
		`printf 'got %s.' "$K"; printf 'err %s' "$K" >&2; printf ' len %s' "${#K}"; cat; exit 7`}, strings.NewReader(" in"), &out, &errOut)
	if code != 7 {
		t.Errorf("exit code %d", code)
	}
	if got := out.String(); got != "got [K hidden]. len 19 in" {
		t.Errorf("stdout %q", got)
	}
	if got := errOut.String(); got != "err [K hidden]" {
		t.Errorf("stderr %q", got)
	}
}

func TestWithSecretFailures(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	for name, args := range map[string][]string{
		"not saved":  {"--port", port, "MISSING", "--", "true"},
		"no command": {"--port", port, "K", "--"},
		"no dashes":  {"--port", port, "K", "true"},
		"bad name":   {"--port", port, fakeSecret, "--", "true"},
	} {
		var out, errOut bytes.Buffer
		if code := runWithSecret(args, nil, &out, &errOut); code != withSecretFailed {
			t.Errorf("%s: code %d", name, code)
		}
		if strings.Contains(errOut.String(), "fake-Secret") {
			t.Errorf("%s: echoed: %s", name, errOut.String())
		}
	}
}

// A process the agent did not start (another session's agent) is refused.
func TestSecretTakeRefusesOtherSessions(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	other := exec.Command("sleep", "30")
	if err := other.Start(); err != nil {
		t.Fatal(err)
	}
	defer other.Process.Kill()
	secretAgent = other.Process.Pid // this test process is not its descendant
	var out, errOut bytes.Buffer
	if code := runWithSecret([]string{"--port", port, "K", "--", "echo", "ran"}, nil, &out, &errOut); code != withSecretFailed {
		t.Fatalf("code %d, out %q", code, out.String())
	}
	if !strings.Contains(errOut.String(), "only programs started by this chat's own agent") || out.Len() > 0 {
		t.Fatalf("stderr %q", errOut.String())
	}
	secretAgent = 0 // unknown: no one
	errOut.Reset()
	if code := runWithSecret([]string{"--port", port, "K", "--", "echo", "ran"}, nil, &out, &errOut); code != withSecretFailed || !strings.Contains(errOut.String(), "gives secrets to no one") {
		t.Fatalf("unknown agent: code %d %q", code, errOut.String())
	}
}

func TestProcessParent(t *testing.T) {
	ppid, _, err := processParent(os.Getpid())
	if err != nil || ppid != os.Getppid() {
		t.Fatalf("processParent: %d %v, want %d", ppid, err, os.Getppid())
	}
}

// An agent-chat started with setsid leads its own session: it has no agent,
// so it refuses everyone, even its own children.
func TestSecretTakeRefusesWhenLeadingOwnSession(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	secretAgent = os.Getpid()
	var out, errOut bytes.Buffer
	if code := runWithSecret([]string{"--port", port, "K", "--", "echo", "ran"}, nil, &out, &errOut); code != withSecretFailed || !strings.Contains(errOut.String(), "gives secrets to no one") {
		t.Fatalf("code %d %q", code, errOut.String())
	}
}

// Every way of splitting the stream must give the same, secret-free output.
func TestMaskWriterAnySplit(t *testing.T) {
	multi := "-----BEGIN KEY-----\nabcdefghijkl\nshort\n-----END KEY-----\n"
	pats := append(maskPatterns("K", fakeSecret), maskPatterns("PEM", multi)...)
	in := "a " + fakeSecret + fakeSecret + " b\n" + multi + "line: abcdefghijkl; fake-Secret/ short"
	want := "a [K hidden][K hidden] b\n[PEM hidden]line: [PEM hidden]; fake-Secret/ short"
	for size := 1; size <= len(in); size++ {
		var out bytes.Buffer
		m := newMaskWriter(&out, pats)
		for i := 0; i < len(in); i += size {
			m.Write([]byte(in[i:min(i+size, len(in))]))
		}
		m.Flush()
		if out.String() != want {
			t.Fatalf("size %d: %q", size, out.String())
		}
	}
}

func TestMaskWriterDoesNotDelayPrompts(t *testing.T) {
	var out bytes.Buffer
	m := newMaskWriter(&out, maskPatterns("K", fakeSecret))
	m.Write([]byte("Continue? "))
	if out.String() != "Continue? " {
		t.Fatalf("held back: %q", out.String())
	}
}

func TestWithSecretDoesNotHangOnBackgroundProcess(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	var out, errOut bytes.Buffer
	start := time.Now()
	code := runWithSecret([]string{"--port", port, "K", "--", "sh", "-c", `sleep 20 & echo ok`}, nil, &out, &errOut)
	if code != 0 || time.Since(start) > 10*time.Second || out.String() != "ok\n" {
		t.Fatalf("code %d after %v: %q %q", code, time.Since(start), out.String(), errOut.String())
	}
}

// useLongCacheDir points the cache at a folder so deep that a socket file
// under it is past the system's limit (about 104 bytes), and the temp folder
// at a short fresh one.
func useLongCacheDir(t *testing.T) (tmp string) {
	t.Helper()
	long := filepath.Join(t.TempDir(), strings.Repeat("a-very-long-home-folder-name", 5))
	orig := mcpAppBaseDir
	mcpAppBaseDir = func() (string, error) { return long, nil }
	t.Cleanup(func() { mcpAppBaseDir = orig })
	return useTempDirs(t)
}

// useTempDirs points both temp folders at a short fresh one.
func useTempDirs(t *testing.T) (tmp string) {
	t.Helper()
	tmp, err := os.MkdirTemp("/tmp", "ac")
	if err != nil {
		t.Fatal(err)
	}
	old := sharedTempDir
	sharedTempDir = tmp
	t.Cleanup(func() { sharedTempDir = old; os.RemoveAll(tmp) })
	t.Setenv("TMPDIR", tmp)
	return tmp
}

// takeLen runs with-secret for K and fails unless the command got fakeSecret.
func takeLen(t *testing.T, port string) {
	t.Helper()
	var out, errOut bytes.Buffer
	if code := runWithSecret([]string{"--port", port, "K", "--", "sh", "-c", `printf %s "${#K}"`}, nil, &out, &errOut); code != 0 || out.String() != "19" {
		t.Fatalf("code %d, stdout %q: %s", code, out.String(), errOut.String())
	}
}

// deadSocket leaves a socket file at path that nothing listens on, as a
// network disk or another container sharing the home folder does.
func deadSocket(t *testing.T, path string) {
	t.Helper()
	os.Remove(path)
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ln.SetUnlinkOnClose(false)
	ln.Close()
}

// Any one socket file may be dead or gone; the other must do.
func TestWithSecretSurvivesOneDeadSocket(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	paths, err := secretSocketPaths(testSocketPort)
	if err != nil || len(paths) != 2 {
		t.Fatalf("%v %v", paths, err)
	}
	for _, p := range paths {
		deadSocket(t, p)
		takeLen(t, port)
		os.Remove(p)
		takeLen(t, port)
		if err := listenSecretSocket(testSocketPort); err != nil {
			t.Fatal(err)
		}
	}
}

// With every file dead, with-secret says how to repair it, and asking for a
// secret again does.
func TestEnsureSecretSocketRepairs(t *testing.T) {
	withFreshSecrets(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	paths, _ := secretSocketPaths(testSocketPort)
	for _, p := range paths {
		deadSocket(t, p)
	}
	var out, errOut bytes.Buffer
	if code := runWithSecret([]string{"--port", port, "K", "--", "true"}, nil, &out, &errOut); code != withSecretFailed || !strings.Contains(errOut.String(), "call request_secret again") {
		t.Fatalf("code %d %q", code, errOut.String())
	}
	if err := ensureSecretSocket(testSocketPort); err != nil {
		t.Fatal(err)
	}
	takeLen(t, port)
}

// When no socket can work, the check that runs before the pop-up says so.
func TestEnsureSecretSocketFailsWhenNoneWorks(t *testing.T) {
	withFreshSecrets(t)
	tmp := useLongCacheDir(t)
	if err := os.WriteFile(filepath.Join(tmp, "agent-chat-"+strconv.Itoa(os.Getuid())), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	testSocketPort++
	if err := ensureSecretSocket(testSocketPort); err == nil {
		t.Fatal("no error")
	}
}

// A long home or cache path must not break with-secret: the socket moves to a
// private folder in the temp folder.
func TestWithSecretLongCachePath(t *testing.T) {
	withFreshSecrets(t)
	tmp := useLongCacheDir(t)
	port := startTakeServer(t)
	saveForTest("K", fakeSecret)
	var out, errOut bytes.Buffer
	if code := runWithSecret([]string{"--port", port, "K", "--", "sh", "-c", `printf %s "${#K}"`}, nil, &out, &errOut); code != 0 {
		t.Fatalf("code %d: %s", code, errOut.String())
	}
	if out.String() != "19" {
		t.Errorf("stdout %q", out.String())
	}
	paths, err := secretSocketPaths(testSocketPort)
	if err != nil || len(paths) != 1 {
		t.Fatalf("%v %v", paths, err)
	}
	p := paths[0]
	if !strings.HasPrefix(p, tmp) {
		t.Errorf("socket at %s, want under %s", p, tmp)
	}
	fi, err := os.Lstat(filepath.Dir(p))
	if err != nil || fi.Mode()&os.ModeType != os.ModeDir || fi.Mode().Perm() != 0o700 {
		t.Errorf("socket folder %v %v", fi, err)
	}
}

// The temp folder is shared: a folder someone else put at the fallback path
// (here a link to elsewhere) is refused, never used.
func TestSecretSocketRefusesPlantedFolder(t *testing.T) {
	tmp := useLongCacheDir(t)
	elsewhere := t.TempDir()
	if err := os.Symlink(elsewhere, filepath.Join(tmp, "agent-chat-"+strconv.Itoa(os.Getuid()))); err != nil {
		t.Fatal(err)
	}
	testSocketPort++
	if err := listenSecretSocket(testSocketPort); err == nil {
		t.Fatal("listened in a planted folder")
	}
	paths, _ := secretSocketPaths(testSocketPort)
	if _, err := socketClient(paths[0]); err == nil {
		t.Fatal("client trusted a planted folder")
	}
	if entries, _ := os.ReadDir(elsewhere); len(entries) != 0 {
		t.Errorf("wrote into the planted folder: %v", entries)
	}
}
