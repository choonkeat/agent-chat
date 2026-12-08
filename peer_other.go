//go:build !linux && !darwin

package main

import (
	"errors"
	"net"
	"os"
)

// No portable way to learn who connected: the socket file is the only check.
const peerPIDSupported = false

func peerPID(net.Conn) (int, error) { return 0, errPeerUnknown }

func processParent(int) (int, string, error) { return 0, "", errors.New("not supported") }

func sessionLeader() int { return 0 }

// No owner to compare here; the folder check still refuses links.
func ownedByMe(os.FileInfo) bool { return true }
