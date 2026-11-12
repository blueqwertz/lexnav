package ui

import (
	"os"
	"strings"
	"testing"
)

// TestMain pins SGR strikethrough so output does not depend on the terminal running go test.
func TestMain(m *testing.M) {
	strikeOverlay = false
	os.Exit(m.Run())
}

func TestStrikeOverlay(t *testing.T) {
	l := Text("ab", Attr{Strike: true})
	l.Add("c", Attr{})
	old := strikeOverlay
	defer func() { strikeOverlay = old }()

	strikeOverlay = false
	if s := l.Render(Attr{}); strings.ContainsRune(s, '̶') || !strings.Contains(s, "\x1b[9m") {
		t.Fatalf("sgr mode: %q", s)
	}
	strikeOverlay = true
	s := l.Render(Attr{})
	if !strings.Contains(s, "a̶b̶") || strings.Contains(s, "c̶") {
		t.Fatalf("overlay mode: %q", s)
	}
}
