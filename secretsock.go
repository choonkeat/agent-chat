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
	"slices"
	"strconv"
	"time"
)

const secretTakePath = "/api/secret/take"

// maxSocketPath is the longest socket file path every supported system
// takes: macOS allows 104 bytes including the ending zero, Linux 108.
const maxSocketPath = 103

// sharedTempDir is tried as well as $TMPDIR, which an agent may set
// differently for the commands it runs than agent-chat has it.
var sharedTempDir = "/tmp"

// secretSocketPaths is where the socket for port may live, in the order
// with-secret tries them. agent-chat listens on all of them, because any one
// can fail: the home folder may be a network disk that has no working sockets,
// or be shared with another container whose agent-chat uses the same port and
// replaces the file; the temp folder may be cleaned while agent-chat runs.
// Temp comes first, being the one least likely to be shared.
func secretSocketPaths(port int) ([]string, error) {
	name := strconv.Itoa(port) + ".sock"
	mine := "agent-chat-" + strconv.Itoa(os.Getuid())
	candidates := []string{filepath.Join(os.TempDir(), mine, name)}
	if runtime.GOOS != "windows" {
		candidates = append(candidates, filepath.Join(sharedTempDir, mine, name))
	}
	if base, err := mcpAppBaseDir(); err == nil {
		candidates = append(candidates, filepath.Join(base, "secret-sockets", name))
	}
	var paths []string
	for _, p := range candidates {
		if len(p) <= maxSocketPath && !slices.Contains(paths, p) {
			paths = append(paths, p)
		}
	}
	if len(paths) == 0 {
		return nil, errors.New("the cache and temp folder paths are too long for the secret socket; set TMPDIR to a short folder")
	}
	return paths, nil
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

// listenSecretSocket serves the take endpoint on every socket path for port
// that works. It fails only when none does.
func listenSecretSocket(port int) error {
	paths, err := secretSocketPaths(port)
	if err != nil {
		return err
	}
	var errs []error
	for _, path := range paths {
		if err := listenSecretSocketAt(path); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", path, err))
		} else if err := reachesMe(path); err != nil {
			errs = append(errs, err)
		}
	}
	if len(errs) == len(paths) {
		return errors.Join(errs...)
	}
	return nil
}

// reachesMe connects to path as with-secret would and checks that this
// process answers. A file that is there proves neither.
func reachesMe(path string) error {
	c, err := net.DialTimeout("unix", path, 2*time.Second)
	if err != nil {
		return err
	}
	defer c.Close()
	if !peerPIDSupported {
		return nil
	}
	if pid, err := peerPID(c); err != nil || pid != os.Getpid() {
		return fmt.Errorf("%s: another program answers there", path)
	}
	return nil
}

// ensureSecretSocket makes sure with-secret can reach this process, listening
// again if the files were removed or replaced since startup. Called before the
// user is asked for a secret, so nobody types one that cannot be used.
func ensureSecretSocket(port int) error {
	paths, err := secretSocketPaths(port)
	if err != nil {
		return err
	}
	for _, path := range paths {
		if reachesMe(path) == nil {
			return nil
		}
	}
	return listenSecretSocket(port)
}

// listenSecretSocketAt serves the take endpoint at path. A leftover socket
// file from an earlier agent-chat on the same port is replaced: the port is
// ours, so that one has stopped.
func listenSecretSocketAt(path string) error {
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

// socketClient talks HTTP over the secret socket at path.
func socketClient(path string) (*http.Client, error) {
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
