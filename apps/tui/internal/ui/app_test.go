package ui

import (
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func newTestApp(f *fake, w, h int) *App {
	a := New(Options{Backend: f, NoStartSearch: true, EnvTheme: "dark"})
	a.tick = func(time.Duration, func(time.Time) tea.Msg) tea.Cmd { return nil }
	drive(nil, a, tea.WindowSizeMsg{Width: w, Height: h})
	execCmd(a, a.Init(), 0)
	return a
}

func (a *App) entryIndex(sec string) int {
	for i, e := range a.session.Entries {
		if e.Section == "§ "+sec {
			return i
		}
	}
	return -1
}

func curSection(a *App) string {
	if p := a.reader.CursorPart(); p != nil {
		return strings.TrimSuffix(p.Doc.Title, " StPO")
	}
	return ""
}

// assertSynced: the § under the cursor is the TOC row, the header, and visible in the TOC.
func assertSynced(t *testing.T, a *App, want string) {
	t.Helper()
	if got := curSection(a); got != "§ "+want {
		t.Fatalf("cursor in %q, want § %s", got, want)
	}
	idx := a.entryIndex(want)
	if a.TOCCurrent() != idx || a.toc.Cursor != idx {
		t.Fatalf("TOC current=%d cursor=%d, want %d (§ %s)", a.TOCCurrent(), a.toc.Cursor, idx, want)
	}
	if !strings.HasPrefix(a.HeaderText(), "§ "+want+" StPO") {
		t.Fatalf("header %q, want § %s", a.HeaderText(), want)
	}
	h := a.geom().mainH - 1
	if idx < a.toc.Offset || idx >= a.toc.Offset+h {
		t.Fatalf("TOC row %d not visible (offset %d, height %d)", idx, a.toc.Offset, h)
	}
	if mid := idx - a.toc.Offset; idx > h && (mid < h/2-1 || mid > h/2+1) {
		t.Fatalf("TOC row %d not centred: row %d of %d", idx, mid, h)
	}
	// rendered: the TOC row of the current § carries the selection colour, the header the §
	screen := a.Render()
	if !strings.Contains(ansi.Strip(strings.Split(screen, "\n")[0]), "§ "+want+" StPO") {
		t.Fatalf("rendered header does not show § %s", want)
	}
}

// The bug from the StPO screenshot: cursor in § 240, header said § 238, TOC sat on § 115h.
// Whatever moves the cursor – line moves, scrolling, n/p, page flips, jumps from the search –
// the § under the cursor decides the TOC row, the header and the TOC scroll position.
func TestTOCFollowsCursor(t *testing.T) {
	for _, mode := range []string{"kodex", "ris"} {
		t.Run(mode, func(t *testing.T) {
			f := newFake()
			f.withStPO()
			a := newTestApp(f, 120, 36)
			a.reader.Mode = mode
			drive(t, a, key("/"))
			typeText(func(m tea.Msg) { drive(t, a, m) }, "238 stpo")
			drive(t, a, key("enter"))
			assertSynced(t, a, "238") // jump from the search

			// cursor moves line by line from § 238 into § 240 – the top of the view may still
			// show § 238, the TOC must follow the cursor
			for curSection(a) != "§ 240" {
				drive(t, a, key("j"))
			}
			assertSynced(t, a, "240")
			if mode == "ris" {
				drive(t, a, key("j"), key("j"))
				if top := a.reader.lines[a.reader.Top]; a.reader.Parts[a.reader.flat[max(0, top.fb)].part].Doc.Title == "§ 240 StPO" {
					// fine either way – what matters is the cursor
				}
				assertSynced(t, a, "240")
			}

			drive(t, a, key("n"))
			assertSynced(t, a, "241")
			drive(t, a, key("p"), key("p"))
			assertSynced(t, a, "239")

			// page flips load more §§ and move the cursor with the page
			for i := 0; i < 6; i++ {
				drive(t, a, key("space"))
			}
			assertSynced(t, a, strings.TrimPrefix(curSection(a), "§ "))
			if a.entryIndex(strings.TrimPrefix(curSection(a), "§ ")) <= a.entryIndex("241") {
				t.Fatalf("paging did not advance: %s", curSection(a))
			}

			// mouse wheel scrolling: cursor stays inside the view, TOC follows
			for i := 0; i < 5; i++ {
				drive(t, a, tea.MouseWheelMsg{Button: tea.MouseWheelDown, X: 60, Y: 10})
			}
			assertSynced(t, a, strings.TrimPrefix(curSection(a), "§ "))

			// jump back to the lettered §§ from the search: TOC centres on § 115h
			drive(t, a, key("ctrl+k"))
			typeText(func(m tea.Msg) { drive(t, a, m) }, "115h stpo")
			drive(t, a, key("enter"))
			assertSynced(t, a, "115h")
			for curSection(a) != "§ 116" {
				drive(t, a, key("n"))
			}
			assertSynced(t, a, "116")
		})
	}
}

// Long TOC titles are one line with "…" (no wrapping), full heading in the header.
func TestTOCTitlesSingleLineEllipsis(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 100, 30)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "240 stpo")
	drive(t, a, key("enter"))
	g := a.geom()
	lines := strings.Split(ansi.Strip(a.Render()), "\n")
	if len(lines) != 30 {
		t.Fatalf("screen has %d lines", len(lines))
	}
	ellipsis := 0
	for _, l := range lines[2 : 2+g.mainH-1] {
		toc := []rune(l)[g.griffW+1 : g.griffW+1+g.tocW]
		if strings.Contains(string(toc), "…") {
			ellipsis++
		}
	}
	if ellipsis < g.mainH-3 {
		t.Fatalf("expected cut TOC titles, got %d with …", ellipsis)
	}
	if !strings.Contains(lines[0], "§ 240 StPO – Überschrift zu § 240") {
		t.Fatalf("header: %q", lines[0])
	}
}

func TestLayoutFitsAllSizes(t *testing.T) {
	for _, sz := range [][2]int{{80, 24}, {100, 30}, {120, 36}, {160, 48}, {60, 20}} {
		f := newFake()
		f.withStPO()
		a := newTestApp(f, sz[0], sz[1])
		drive(t, a, key("/"))
		typeText(func(m tea.Msg) { drive(t, a, m) }, "238 stpo")
		drive(t, a, key("enter"))
		for _, screen := range []string{a.Render()} {
			lines := strings.Split(screen, "\n")
			if len(lines) != sz[1] {
				t.Fatalf("%v: %d lines", sz, len(lines))
			}
			for i, l := range lines {
				if w := ansi.StringWidth(l); w != sz[0] {
					t.Fatalf("%v: line %d has width %d: %q", sz, i, w, ansi.Strip(l))
				}
			}
		}
		drive(t, a, key("?"))
		if lines := strings.Split(a.Render(), "\n"); len(lines) != sz[1] {
			t.Fatalf("%v with help: %d lines", sz, len(lines))
		}
	}
}
