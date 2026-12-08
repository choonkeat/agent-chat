//go:build !linux && !darwin

package main

import (
	"errors"
	"net"
)

// No portable way to learn who connected: the socket file is the only check.
const peerPIDSupported = false

func peerPID(net.Conn) (int, error) { return 0, errPeerUnknown }

func processParent(int) (int, string, error) { return 0, "", errors.New("not supported") }

func sessionLeader() int { return 0 }
