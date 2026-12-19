package main

// `agent-chat with-secret NAME [NAME...] -- <command>` runs one command with
// the named secrets (secret.go) in its environment, and replaces exact copies
// of them in what it prints with "[NAME hidden]". Nothing is written to disk.
// A copy the command changes first (encoded, split, reversed) is not caught.

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	withSecretFailed = 125 // with-secret itself failed, as `env` and `docker run` report it
	// maskMinLine: a multi-line secret's lines are also hidden one by one, but
	// not lines so short that they would match ordinary output.
	maskMinLine = 8
)

func runWithSecret(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("with-secret", flag.ContinueOnError)
	fs.SetOutput(stderr)
	port := fs.Int("port", 0, "agent-chat's port (default: $AGENT_CHAT_PORT)")
	fs.Usage = func() {
		fmt.Fprintln(stderr, "usage: agent-chat with-secret [--port N] NAME [NAME...] -- <command> [args...]")
		fs.PrintDefaults()
	}
	sep := -1
	for i, a := range args {
		if a == "--" {
			sep = i
			break
		}
	}
	if sep < 0 {
		fs.Usage()
		return withSecretFailed
	}
	if err := fs.Parse(args[:sep]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return withSecretFailed
	}
	names, command := fs.Args(), args[sep+1:]
	if len(names) == 0 || len(command) == 0 {
		fs.Usage()
		return withSecretFailed
	}
	if *port == 0 {
		*port, _ = strconv.Atoi(os.Getenv("AGENT_CHAT_PORT"))
	}
	if *port == 0 {
		fmt.Fprintln(stderr, "agent-chat with-secret: no --port and no AGENT_CHAT_PORT")
		return withSecretFailed
	}

	env := os.Environ()
	var pats []maskPattern
	for _, name := range names {
		if !validSecretName(name) {
			// The word is not echoed: it may be a value typed by mistake.
			fmt.Fprintln(stderr, "agent-chat with-secret: a name must be capital letters, digits and _")
			return withSecretFailed
		}
		v, err := takeSecret(*port, name)
		if err != nil {
			fmt.Fprintf(stderr, "agent-chat with-secret: %s: %v\n", name, err)
			return withSecretFailed
		}
		env = append(env, name+"="+v) // os/exec keeps the last of a duplicate
		pats = append(pats, maskPatterns(name, v)...)
	}

	cmd := exec.Command(command[0], command[1:]...)
	cmd.Env = env
	cmd.Stdin = stdin
	out, errOut := newMaskWriter(stdout, pats), newMaskWriter(stderr, pats)
	cmd.Stdout, cmd.Stderr = out, errOut
	// A background process the command left behind may hold the pipes open.
	cmd.WaitDelay = 2 * time.Second

	sig := make(chan os.Signal, 4)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(sig)
	if err := cmd.Start(); err != nil {
		fmt.Fprintf(stderr, "agent-chat with-secret: %v\n", err)
		return withSecretFailed
	}
	stop := make(chan struct{})
	go func() {
		for {
			select {
			case s := <-sig:
				cmd.Process.Signal(s)
			case <-stop:
				return
			}
		}
	}()
	err := cmd.Wait()
	close(stop)
	out.Flush()
	errOut.Flush()
	if err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		var ee *exec.ExitError
		if !errors.As(err, &ee) {
			fmt.Fprintf(stderr, "agent-chat with-secret: %v\n", err)
			return withSecretFailed
		}
		if ws, ok := ee.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			return 128 + int(ws.Signal())
		}
		return ee.ExitCode()
	}
	return 0
}

// takeSecret asks at each socket path until one gives the value. When none
// does, an answer from an agent-chat says more than a failed connection.
func takeSecret(port int, name string) (string, error) {
	paths, err := secretSocketPaths(port)
	if err != nil {
		return "", err
	}
	var refusal error
	var failures []error
	for _, path := range paths {
		if _, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
			continue
		}
		v, answered, err := takeSecretAt(path, name)
		if err == nil {
			return v, nil
		}
		if answered && refusal == nil {
			refusal = err
		}
		failures = append(failures, err)
	}
	if refusal != nil {
		return "", refusal
	}
	if len(failures) == 0 {
		return "", fmt.Errorf("no agent-chat is running on port %d", port)
	}
	return "", fmt.Errorf("cannot reach agent-chat on port %d (call request_secret again to repair the connection): %w", port, errors.Join(failures...))
}

// takeSecretAt asks at one socket path. answered: something replied, even if
// only to refuse.
func takeSecretAt(path, name string) (value string, answered bool, err error) {
	client, err := socketClient(path)
	if err != nil {
		return "", false, err
	}
	client.Timeout = 10 * time.Second
	body, _ := json.Marshal(map[string]string{"name": name})
	res, err := client.Post("http://agent-chat"+secretTakePath, "application/json", bytes.NewReader(body))
	if err != nil {
		return "", false, err
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		return "", true, errors.New("not saved (or agent-chat restarted) — ask the user with the request_secret tool")
	case http.StatusForbidden:
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 500))
		return "", true, errors.New(strings.TrimSpace(string(msg)))
	default:
		return "", true, fmt.Errorf("agent-chat answered %s", res.Status)
	}
	var b struct {
		Value string `json:"value"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 8*secretMaxBytes)).Decode(&b) != nil || b.Value == "" {
		return "", true, errors.New("unreadable answer from agent-chat")
	}
	return b.Value, true, nil
}

type maskPattern struct{ find, show []byte }

// maskPatterns is everything to hide for one secret: the value, the value
// without its trailing line ending, and each line of a multi-line value.
func maskPatterns(name, value string) []maskPattern {
	show := []byte("[" + name + " hidden]")
	seen := map[string]bool{"": true}
	var out []maskPattern
	add := func(s string) {
		if !seen[s] {
			seen[s] = true
			out = append(out, maskPattern{[]byte(s), show})
		}
	}
	add(value)
	trimmed := strings.TrimRight(value, "\n")
	add(trimmed)
	if lines := strings.Split(trimmed, "\n"); len(lines) > 1 {
		for _, l := range lines {
			if len(strings.TrimSpace(l)) >= maskMinLine {
				add(l)
			}
		}
	}
	return out
}

// maskWriter replaces patterns in a stream. It holds back only bytes that
// could still turn into a pattern, so prompts and progress show at once.
// Used by one goroutine at a time.
type maskWriter struct {
	w    io.Writer
	pats []maskPattern // longest first
	buf  []byte
}

func newMaskWriter(w io.Writer, pats []maskPattern) *maskWriter {
	p := append([]maskPattern(nil), pats...)
	sort.SliceStable(p, func(i, j int) bool { return len(p[i].find) > len(p[j].find) })
	return &maskWriter{w: w, pats: p}
}

func (m *maskWriter) Write(b []byte) (int, error) {
	m.buf = append(m.buf, b...)
	if err := m.drain(false); err != nil {
		return 0, err
	}
	return len(b), nil
}

// Flush writes what is held back. Call once, after the stream has ended.
func (m *maskWriter) Flush() error { return m.drain(true) }

func (m *maskWriter) drain(final bool) error {
	var out []byte
	i := 0
scan:
	for i < len(m.buf) {
		rest := m.buf[i:]
		for _, p := range m.pats {
			if bytes.HasPrefix(rest, p.find) {
				out = append(out, p.show...)
				i += len(p.find)
				continue scan
			}
			if !final && len(rest) < len(p.find) && bytes.HasPrefix(p.find, rest) {
				break scan // a longer pattern may still complete
			}
		}
		out = append(out, rest[0])
		i++
	}
	m.buf = append([]byte(nil), m.buf[i:]...)
	if len(out) == 0 {
		return nil
	}
	_, err := m.w.Write(out)
	return err
}

// withSecretLine is the command line the agent is told to use: the full path
// and port, because swe-swe runs agent-chat from a cache that is not on PATH.
func withSecretLine(name string) string {
	exe, err := os.Executable()
	if err != nil {
		exe = "agent-chat"
	}
	line := exe + " with-secret "
	if port := uiPort(); port != 0 {
		line += "--port " + strconv.Itoa(port) + " "
	}
	return line + name + ` -- sh -c 'your command using "$` + name + `"'`
}

// uiPort is the port the chat page is served on, 0 when unknown.
func uiPort() int {
	u, err := url.Parse(uiURL)
	if err != nil {
		return 0
	}
	port, _ := strconv.Atoi(u.Port())
	return port
}
