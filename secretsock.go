package main

// `agent-chat with-secret` fetches a saved secret over a socket file, not the
// chat port: only this account can open it, and a program that took over the
// port cannot answer in agent-chat's place.
//
// On Linux and macOS the socket also reports which process connected, and a
// secret goes only to a process started (directly or not) by the agent that
// started this agent-chat (secretAgent). Agents in other sessions run as the
// same account and could open the socket, but they did not start the asker,
// so they are refused. Elsewhere the socket file is the only check.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
)

const secretTakePath = "/api/secret/take"

// maxSocketPath is the longest socket file path every supported system
// takes: macOS allows 104 bytes including the ending zero, Linux 108.
const maxSocketPath = 103

// secretSocketPath is where the socket for port lives: in agent-chat's cache
// folder, or, when that path is too long for a socket, in a folder of this
// account's own inside the temp folder.
func secretSocketPath(port int) (string, error) {
	base, err := mcpAppBaseDir()
	if err != nil {
		return "", err
	}
	name := strconv.Itoa(port) + ".sock"
	if p := filepath.Join(base, "secret-sockets", name); len(p) <= maxSocketPath {
		return p, nil
	}
	p := filepath.Join(os.TempDir(), "agent-chat-"+strconv.Itoa(os.Getuid()), name)
	if len(p) > maxSocketPath {
		return "", errors.New("the cache and temp folder paths are too long for the secret socket; set TMPDIR to a short folder")
	}
	return p, nil
}

// checkSocketDir makes sure dir is a real folder (not a link), owned by this
// account and open to no one else. The temp folder is shared, so a folder
// someone else put there first must never be used.
func checkSocketDir(dir string) error {
	fi, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !fi.IsDir() || !ownedByMe(fi) || (runtime.GOOS != "windows" && fi.Mode().Perm()&0o077 != 0) {
		return fmt.Errorf("%s is not a private folder of this account; remove it and restart agent-chat", dir)
	}
	return nil
}

// secretAgent is the process whose descendants may take a secret: the leader
// of the session agent-chat runs in, found once at startup. An agent starts
// agent-chat as a direct child (or through npx and sh, which keep the
// session), so that is the agent, or the terminal shell it runs in. An
// agent-chat that leads its own session (started with setsid) gives secrets
// to no one. 0 when unknown.
var secretAgent = sessionLeader()

// errPeerUnknown: this system cannot say who connected.
var errPeerUnknown = errors.New("unknown peer")

// startedByAgent reports whether pid is the agent or a descendant of it.
func startedByAgent(pid int) error {
	if secretAgent <= 1 || secretAgent == os.Getpid() {
		return errors.New("agent-chat could not tell which program started it, so it gives secrets to no one")
	}
	for i := 0; i < 64 && pid > 1; i++ {
		if pid == secretAgent {
			return nil
		}
		ppid, _, err := processParent(pid)
		if err != nil {
			break
		}
		pid = ppid
	}
	return errors.New("only programs started by this chat's own agent may take its secrets")
}

type peerPIDKey struct{}

// listenSecretSocket serves the take endpoint on the socket for port. A
// leftover socket file from an earlier agent-chat on the same port is
// replaced: the port is ours, so that one has stopped.
func listenSecretSocket(port int) error {
	path, err := secretSocketPath(port)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if fi, err := os.Lstat(dir); err == nil && fi.IsDir() && ownedByMe(fi) {
		os.Chmod(dir, 0o700) // an older agent-chat may have made it 0755
	}
	if err := checkSocketDir(dir); err != nil {
		return err
	}
	os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	os.Chmod(path, 0o600)
	mux := http.NewServeMux()
	mux.HandleFunc(secretTakePath, handleSecretTake)
	srv := &http.Server{
		Handler: mux,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			pid, err := peerPID(c)
			if err != nil {
				pid = -1
			}
			return context.WithValue(ctx, peerPIDKey{}, pid)
		},
	}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("agent-chat: secret socket: %v", err)
		}
	}()
	return nil
}

// handleSecretTake gives a value to `agent-chat with-secret`.
func handleSecretTake(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	switch pid, _ := r.Context().Value(peerPIDKey{}).(int); {
	case pid == -1 && !peerPIDSupported:
		// No way to ask on this system: the socket file is the check.
	case pid <= 0:
		http.Error(w, "could not tell which program is asking", http.StatusForbidden)
		return
	default:
		if err := startedByAgent(pid); err != nil {
			http.Error(w, err.Error(), http.StatusForbidden)
			return
		}
	}
	var b struct {
		Name string `json:"name"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&b) != nil || !validSecretName(b.Name) {
		http.Error(w, "bad secret name", http.StatusBadRequest)
		return
	}
	v, ok := secrets.get(b.Name)
	if !ok {
		http.Error(w, "not saved", http.StatusNotFound)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"value": v})
}

// socketClient talks HTTP over the secret socket for port.
func socketClient(port int) (*http.Client, error) {
	path, err := secretSocketPath(port)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(path); err != nil {
		return nil, fmt.Errorf("no agent-chat is running on port %d", port)
	}
	if err := checkSocketDir(filepath.Dir(path)); err != nil {
		return nil, err
	}
	return &http.Client{Transport: &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", path)
		},
	}}, nil
}
