package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// repoRoot finds the uv workspace (…/apps/tui/internal/rpc → repo).
func repoRoot(t *testing.T) string {
	dir, _ := os.Getwd()
	for i := 0; i < 6; i++ {
		if _, err := os.Stat(filepath.Join(dir, "packages", "ris_core")); err == nil {
			return dir
		}
		dir = filepath.Dir(dir)
	}
	t.Skip("repo root not found")
	return ""
}

// The real bridge, offline: hello, parse, error, cancel, events. Skipped without uv.
func TestRealBridgeProtocol(t *testing.T) {
	if _, err := exec.LookPath("uv"); err != nil && os.Getenv("RIS_BRIDGE") == "" {
		t.Skip("uv not installed")
	}
	cmd := Command(repoRoot(t))
	cmd.Env = append(os.Environ(), "RIS_NAVIGATOR_DB="+filepath.Join(t.TempDir(), "t.db"),
		"RIS_NAVIGATOR_AI=off")
	c, err := Start(cmd)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	h, err := Decode[Hello](ctx, c, "hello", map[string]any{"units": "codepoint", "client": "go-test"}, nil)
	if err != nil {
		t.Fatalf("hello: %v (stderr: %s)", err, c.Stderr())
	}
	if h.Protocol != Protocol || h.Units != "codepoint" {
		t.Fatalf("hello = %+v", h)
	}

	p, err := Decode[struct {
		Queries []Query `json:"queries"`
	}](ctx, c, "parse", map[string]any{"text": "§ 879 ABGB"}, nil)
	if err != nil || len(p.Queries) == 0 || p.Queries[0].Kind != "norm" || p.Queries[0].BadgeLabel != "Gesetz" {
		t.Fatalf("parse = %+v, %v", p, err)
	}
	// Query keeps all fields for the round trip (run_query/choose_law)
	var raw map[string]any
	b, _ := json.Marshal(p.Queries[0])
	_ = json.Unmarshal(b, &raw)
	if raw["section_type"] != "Paragraph" {
		t.Fatalf("query lost fields: %s", b)
	}

	_, err = c.Call(ctx, "does_not_exist", nil, nil)
	var e *Error
	if !errors.As(err, &e) || e.Type != "ValueError" {
		t.Fatalf("want bridge error, got %v", err)
	}

	short, stop := context.WithCancel(ctx)
	stop()
	if _, err := c.Call(short, "ping", nil, nil); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled call: %v", err)
	}
	if _, err := c.Call(ctx, "ping", nil, nil); err != nil {
		t.Fatalf("bridge unusable after cancel: %v", err)
	}
}

func TestDeadBridgeFailsCalls(t *testing.T) {
	c, err := Start(exec.Command("sh", "-c", "echo boom >&2; exit 3"))
	if err != nil {
		t.Fatal(err)
	}
	<-c.done
	_, err = c.Call(context.Background(), "ping", nil, nil)
	if !errors.Is(err, ErrBridgeDown) || err.Error() != "Bridge nicht erreichbar: boom" {
		t.Fatalf("got %v", err)
	}
}

func TestSplitArgs(t *testing.T) {
	got := splitArgs(`/x/python -m "ris_core.bridge"  'a b'`)
	want := []string{"/x/python", "-m", "ris_core.bridge", "a b"}
	if len(got) != len(want) {
		t.Fatalf("%q", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("%q", got)
		}
	}
}
