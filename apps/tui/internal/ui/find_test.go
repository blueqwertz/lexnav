package ui

import (
	"fmt"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
	"github.com/charmbracelet/x/exp/teatest/v2"
)

// findFixture: hits before and after the cursor (cursor: § 238, block 2).
func findFixture(f *fake, secs []string, idx func(string) int) {
	mk := func(kind, sec string, block, start int) map[string]any {
		i := idx(sec)
		return map[string]any{"index": i, "doc_id": "NOR" + sec, "kind": kind, "block": block, "start": start, "end": start + 6,
			"excerpt": "… Absatz von § " + sec + " …", "excerpt_start": 2, "excerpt_end": 8, "label": "§ " + sec,
			"entry": map[string]any{"section": "§ " + sec}}
	}
	f.handlers["session_search"] = func(d map[string]any, emit func(any)) (any, error) {
		// TOC hits first (anywhere in the law), then text from the reading position on
		emit([]any{mk("section", "300", -1, 0), mk("heading", "10", -1, 0)})
		emit([]any{mk("text", "238", 1, 4), mk("text", "238", 3, 4)})
		emit(map[string]any{"progress": 8, "total": len(secs)})
		emit([]any{mk("text", "400", 2, 4)})
		emit(map[string]any{"progress": len(secs), "total": len(secs)})
		return map[string]any{"checked": len(secs), "total": len(secs), "matches": 5}, nil
	}
}

func indexer(secs []string) func(string) int {
	return func(s string) int {
		for i, x := range secs {
			if x == s {
				return i
			}
		}
		return -1
	}
}

func footer(a *App) string {
	lines := strings.Split(screen(a), "\n")
	return lines[len(lines)-1]
}

// Enter jumps to the first hit after the cursor; n/↓/Enter and p/↑/Shift+Enter walk through
// the hits (wrap-around with a hint); counter, cursor, TOC and header follow; typing edits the
// query; Esc ends the walk with the cursor on the hit, n/p are "§" again.
func TestFindBarNextAfterCursorAndNP(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	findFixture(f, secs, indexer(secs))
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("j"), key("j"), key("j"), key("j"), key("j")) // into block 2 of § 238
	if _, b, _ := a.reader.CursorBlock(); b != 2 {
		t.Fatalf("cursor block %d", b)
	}
	if !strings.Contains(footer(a), "n/p §") {
		t.Fatalf("footer: %q", footer(a))
	}
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "absatz")
	drive(t, a, key("enter"))
	fb := a.find()
	if fb == nil || fb.Counter() != "3/5" {
		t.Fatalf("counter %q", fb.Counter())
	}
	if _, b, off := a.reader.CursorBlock(); curSection(a) != "§ 238" || b != 3 || off != 4 {
		t.Fatalf("first jump not the next hit after the cursor: %s block %d", curSection(a), b)
	}
	assertSynced(t, a, "238")
	if !strings.Contains(screen(a), "Treffer 3/5") || !strings.Contains(footer(a), "n/p Treffer") {
		t.Fatalf("header/footer:\n%s", screen(a))
	}
	steps := []struct{ key, sec, cnt string }{
		{"n", "300", "4/5"}, {"down", "400", "5/5"}, {"enter", "10", "1/5"}, // wraps
		{"p", "400", "5/5"}, {"up", "300", "4/5"}, {"shift+enter", "238", "3/5"},
	}
	for _, st := range steps {
		k := key(st.key)
		if st.key == "shift+enter" {
			k = tea.KeyPressMsg{Code: tea.KeyEnter, Mod: tea.ModShift}
		}
		drive(t, a, k)
		if fb.Counter() != st.cnt {
			t.Fatalf("%s: counter %s want %s", st.key, fb.Counter(), st.cnt)
		}
		assertSynced(t, a, st.sec)
	}
	toasts := a_toasts(a)
	if !strings.Contains(toasts, "Ende des Gesetzes erreicht – weiter am Anfang") ||
		!strings.Contains(toasts, "Anfang des Gesetzes erreicht – weiter am Ende") {
		t.Fatalf("wrap hints: %s", toasts)
	}
	// typing edits the query: n is a letter then, not "next hit"
	drive(t, a, key("backspace"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "n")
	if fb.in.String() != "absatn" || fb.Counter() != "3/5" {
		t.Fatalf("typing: %q %s", fb.in.String(), fb.Counter())
	}
	drive(t, a, key("backspace"), key("z"), key("enter")) // same query again → next hit
	if f.count("session_search") != 1 || fb.Counter() != "4/5" {
		t.Fatalf("unchanged query re-searched or did not step: %d %s", f.count("session_search"), fb.Counter())
	}
	// Esc: walk ends, cursor stays on the hit, n/p are § again
	drive(t, a, key("esc"))
	if a.find() != nil || curSection(a) != "§ 300" || strings.Contains(screen(a), "Treffer 4/5") {
		t.Fatalf("Esc: %s", curSection(a))
	}
	if !strings.Contains(footer(a), "n/p §") {
		t.Fatalf("footer after Esc: %q", footer(a))
	}
	drive(t, a, key("n"))
	assertSynced(t, a, "301")
	drive(t, a, key("p"), key("p"))
	assertSynced(t, a, "299")
}

// The first jump waits until no closer hit can arrive: a TOC hit in § 300 is known first,
// the text hit in § 239 comes later – Enter must land in § 239.
func TestFindBarWaitsForCloserHit(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	idx := indexer(secs)
	f.handlers["session_search"] = func(d map[string]any, emit func(any)) (any, error) {
		hit := func(kind, sec string, block int) map[string]any {
			return map[string]any{"index": idx(sec), "doc_id": "NOR" + sec, "kind": kind, "block": block, "start": 0, "end": 3,
				"excerpt": "x", "entry": map[string]any{"section": "§ " + sec}}
		}
		emit([]any{hit("section", "300", -1)})
		emit(map[string]any{"progress": 1, "total": len(secs)}) // only § 238 searched yet
		emit([]any{hit("text", "239", 1)})
		emit(map[string]any{"progress": 8, "total": len(secs)})
		return map[string]any{"checked": len(secs), "total": len(secs), "matches": 2}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "x")
	drive(t, a, key("enter"))
	assertSynced(t, a, "239")
	if a.find().Counter() != "1/2" {
		t.Fatalf("counter %s", a.find().Counter())
	}
}

// No hit after the cursor: wrap to the first hit with a hint; no hits at all: message.
func TestFindBarWrapAndNoHits(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	idx := indexer(secs)
	f.handlers["session_search"] = func(d map[string]any, emit func(any)) (any, error) {
		if d["text"] == "nix" {
			return map[string]any{"checked": len(secs), "total": len(secs), "matches": 0}, nil
		}
		emit([]any{map[string]any{"index": idx("12"), "doc_id": "NOR12", "kind": "text", "block": 1, "start": 0, "end": 2,
			"excerpt": "x", "entry": map[string]any{"section": "§ 12"}}})
		return map[string]any{"checked": len(secs), "total": len(secs), "matches": 1}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "frist")
	drive(t, a, key("enter"))
	assertSynced(t, a, "12")
	if !strings.Contains(a_toasts(a), "Ende des Gesetzes erreicht – weiter am Anfang") {
		t.Fatal("no wrap hint")
	}
	for range "frist" {
		drive(t, a, key("backspace"))
	}
	typeText(func(m tea.Msg) { drive(t, a, m) }, "nix")
	drive(t, a, key("enter"))
	if !strings.Contains(screen(a), "Keine Treffer im Gesetz") || !strings.Contains(footer(a), "n/p §") {
		t.Fatalf("no-hit state:\n%s", screen(a))
	}
	drive(t, a, key("n")) // editing: n is typed, not a jump
	if a.find().in.String() != "nixn" {
		t.Fatalf("%q", a.find().in.String())
	}
}

// Real program loop (teatest): Strg+F, type, Enter → counter in the header; n → next;
// Esc → footer "n/p §" again; the docked bar keeps the reader visible.
func TestTeaFindBar(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	findFixture(f, secs, indexer(secs))
	a := New(Options{Backend: f, NoStartSearch: true, EnvTheme: "dark", OnRender: shots.set})
	tm := teatest.NewTestModel(t, a, teatest.WithInitialTermSize(120, 36))
	tm.Send(key("ctrl+k"))
	waitFor(t, tm, "Quick Search")
	sendText(tm, "238 stpo")
	tm.Send(key("enter"))
	waitFor(t, tm, "Überschrift zu § 238")
	tm.Send(key("ctrl+f"))
	waitFor(t, tm, "Im ganzen Gesetz suchen")
	sendText(tm, "absatz")
	tm.Send(key("enter"))
	waitFor(t, tm, "Treffer 2/5") // cursor at the start of § 238: next hit is § 238 block 1
	waitFor(t, tm, "n/p Treffer")
	tm.Send(key("n"))
	waitFor(t, tm, "Treffer 3/5")
	tm.Send(key("n"))
	waitFor(t, tm, "Treffer 4/5")
	waitFor(t, tm, "§ 300 StPO – Überschrift zu § 300")
	if !strings.Contains(shots.get(), "Absatz 1 von § 300") {
		t.Fatalf("reader hidden behind the bar:\n%s", shots.get())
	}
	tm.Send(key("esc"))
	waitFor(t, tm, "n/p §")
	tm.Send(key("n"))
	waitFor(t, tm, "§ 301 StPO – Überschrift zu § 301")
	tm.Send(key("q"))
	final := tm.FinalModel(t, teatest.WithFinalTimeout(5*time.Second)).(*App)
	if final.find() != nil {
		t.Fatal("bar still open")
	}
	_ = fmt.Sprint
}

// Every overlay: unbroken bottom border, hints as the last inner line, input fields edge to
// edge (all lines of a box have the same width), at 80×24 and 120×36.
func TestOverlayFramesClean(t *testing.T) {
	for _, sz := range [][2]int{{80, 24}, {120, 36}} {
		f := newFake()
		f.withStPO()
		a := newTestApp(f, sz[0], sz[1])
		openStPO(t, f, a, "238")
		for _, k := range []string{"/", "?", "f2", "ctrl+p", "ctrl+g", "ctrl+f", "m"} {
			drive(t, a, key(k))
			o := a.top()
			if o == nil {
				f.handlers["highlights_all"] = func(map[string]any, func(any)) (any, error) { return []any{}, nil }
				drive(t, a, key(k))
				o = a.top()
			}
			box := strings.Split(ansiStrip(o.View(a)), "\n")
			last := box[len(box)-1]
			if !strings.HasPrefix(last, "╰") || !strings.HasSuffix(last, "╯") || strings.Trim(last, "╰─╯") != "" {
				t.Fatalf("%v %s: bottom border %q", sz, k, last)
			}
			w := len([]rune(box[0]))
			for i, l := range box {
				if len([]rune(l)) != w {
					t.Fatalf("%v %s: line %d width %d != %d: %q", sz, k, i, len([]rune(l)), w, l)
				}
			}
			hint := box[len(box)-2]
			if !strings.Contains(hint, "Esc") {
				t.Fatalf("%v %s: hints not the last inner line: %q", sz, k, hint)
			}
			drive(t, a, key("esc"))
		}
		// input field background reaches the border
		drive(t, a, key("ctrl+g"))
		raw := strings.Split(a.top().View(a), "\n")[1]
		if !strings.Contains(raw, sgrColor(a.theme.Panel, false)+"m │") && !strings.Contains(raw, "48;2") {
			t.Fatalf("no field background")
		}
		in := NewInput("ph", "")
		fieldRow := a.frame("x", "h", 40, []Line{in.View(36, Attr{Bg: a.theme.Panel}, Attr{Bg: a.theme.Panel})})
		row := strings.Split(fieldRow, "\n")[1]
		if strings.Count(row, sgrColor(a.theme.Surface, false)) != 2 { // only the two border cells use the surface
			t.Fatalf("field padding not in field colour: %q", row)
		}
		drive(t, a, key("esc"))
	}
}

func ansiStrip(s string) string { return ansi.Strip(s) }
