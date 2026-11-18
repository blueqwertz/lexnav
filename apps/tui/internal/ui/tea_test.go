package ui

import (
	"flag"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
	"github.com/charmbracelet/x/exp/teatest/v2"
)

var update = flag.Bool("regen", false, "rewrite golden files (go test ./internal/ui -regen)")

// screens records the full frames the program renders (the renderer only writes diffs).
type screens struct {
	mu   sync.Mutex
	last string
}

func (s *screens) set(v string) {
	s.mu.Lock()
	s.last = ansi.Strip(v)
	s.mu.Unlock()
}

func (s *screens) get() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.last
}

var shots = &screens{}

func waitFor(t *testing.T, tm *teatest.TestModel, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if strings.Contains(shots.get(), what) {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("screen never showed %q; last frame:\n%s", what, shots.get())
}

func sendText(tm *teatest.TestModel, s string) {
	for _, r := range s {
		if r == ' ' {
			tm.Send(key("space"))
			continue
		}
		tm.Send(tea.KeyPressMsg{Code: r, Text: string(r)})
	}
}

// Real program loop (async commands, Init/hello, ticks): search → reader, TOC sync,
// overlay open/Esc, theme toggle, quit saves the view settings.
func TestTeaSearchReaderOverlayTheme(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := New(Options{Backend: f, NoStartSearch: true, EnvTheme: "", OnRender: shots.set})
	tm := teatest.NewTestModel(t, a, teatest.WithInitialTermSize(100, 30))

	tm.Send(key("ctrl+k"))
	waitFor(t, tm, "Quick Search")
	sendText(tm, "240 stpo")
	waitFor(t, tm, "§ 240 stpo")
	tm.Send(key("enter"))
	waitFor(t, tm, "Überschrift zu § 240")

	tm.Send(key("n"))
	waitFor(t, tm, "§ 241 StPO – Überschrift zu § 241")

	tm.Send(key("?"))
	waitFor(t, tm, "Hilfe")
	tm.Send(key("esc"))
	tm.Send(key("f2"))
	waitFor(t, tm, "Befehle")
	sendText(tm, "hell")
	tm.Send(key("enter"))
	waitFor(t, tm, "Darstellung: hell")
	// the theme is saved by its own command; quitting right away could drop it
	for deadline := time.Now().Add(2 * time.Second); f.last("set_setting") == nil && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
	}
	tm.Send(key("q"))

	final := tm.FinalModel(t, teatest.WithFinalTimeout(5*time.Second)).(*App)
	if len(final.overlays) != 0 {
		t.Fatalf("overlays left open: %d", len(final.overlays))
	}
	if final.theme.Dark {
		t.Fatal("theme not switched to light")
	}
	if got := final.TOCCurrent(); got != final.entryIndex("241") || final.toc.Cursor != got {
		t.Fatalf("TOC not on § 241: current %d cursor %d", got, final.toc.Cursor)
	}
	saved := map[string]bool{}
	f.mu.Lock()
	for _, d := range f.data["set_setting"] {
		saved[d["key"].(string)] = true
	}
	f.mu.Unlock()
	if !saved["theme"] {
		t.Fatalf("theme not saved (%v)", saved)
	}
	for _, k := range []string{"mode", "col_width", "split"} { // Kodex view gone; split never opened
		if saved[k] {
			t.Fatalf("%s saved although unused (%v)", k, saved)
		}
	}
}

// Esc closes every overlay; keys typed in an overlay never reach the reader.
func TestOverlaysEscAndNoKeyLeak(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 100, 30)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "238 stpo")
	drive(t, a, key("enter"))
	before := a.reader.Cursor
	for _, open := range []string{"/", "?", "f2", "ctrl+p", "ctrl+g", "ctrl+f"} {
		drive(t, a, key(open))
		if len(a.overlays) != 1 {
			t.Fatalf("%s: %d overlays", open, len(a.overlays))
		}
		drive(t, a, key("j"), key("n"), key("1"))
		drive(t, a, key("esc"))
		if len(a.overlays) != 0 {
			t.Fatalf("%s: Esc did not close", open)
		}
	}
	if a.reader.Cursor != before || f.count("marks_add") != 0 {
		t.Fatal("overlay keys leaked into the reader")
	}
}

// Golden screens (ANSI stripped) at 80×24 and 120×36: run `go test ./internal/ui -run Golden -regen` to rewrite.
func TestGoldenScreens(t *testing.T) {
	for _, sz := range [][2]int{{80, 24}, {120, 36}} {
		f := newFake()
		f.withStPO()
		a := newTestApp(f, sz[0], sz[1])
		shots := map[string]string{}
		drive(t, a, key("/"))
		typeText(func(m tea.Msg) { drive(t, a, m) }, "238 stpo")
		shots["search"] = a.Render()
		drive(t, a, key("enter"))
		a.toasts = nil
		shots["reader"] = a.Render()
		drive(t, a, key("?"))
		shots["help"] = a.Render()
		drive(t, a, key("esc"), key("t"))
		a.toasts = nil
		shots["split"] = a.Render()
		for name, s := range shots {
			golden(t, filepath.Join("testdata", name+"-"+itoa(sz[0])+"x"+itoa(sz[1])+".golden"), ansi.Strip(s))
		}
	}
}

func itoa(n int) string { return strings.TrimSpace(strings.Repeat(" ", 0) + fmtInt(n)) }

func fmtInt(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}

func golden(t *testing.T, path, got string) {
	t.Helper()
	if *update {
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s missing – run go test ./internal/ui -run Golden -regen (%v)", path, err)
	}
	if string(want) != got {
		t.Fatalf("%s differs:\n--- want\n%s\n--- got\n%s", path, want, got)
	}
}
