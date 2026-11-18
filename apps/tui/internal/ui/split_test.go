package ui

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
	"github.com/charmbracelet/x/exp/teatest/v2"
)

// paneSection: the § under the cursor of side i.
func paneSection(a *App, i int) string {
	if p := a.panes[i].reader.CursorPart(); p != nil {
		return strings.TrimSuffix(p.Doc.Title, " StPO")
	}
	return ""
}

func assertFits(t *testing.T, a *App) {
	t.Helper()
	lines := strings.Split(a.Render(), "\n")
	if len(lines) != a.h {
		t.Fatalf("%dx%d: %d lines", a.w, a.h, len(lines))
	}
	for i, l := range lines {
		if w := ansi.StringWidth(l); w != a.w {
			t.Fatalf("%dx%d: line %d has width %d: %q", a.w, a.h, i, w, ansi.Strip(l))
		}
	}
}

// t opens two readers side by side on the same document and place – no TOC, no Griffband –,
// t again closes the split, the focused side stays and the TOC is back.
func TestSplitOpenCloseNoTOC(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("j"), key("j"), key("j"))
	before := a.reader.Cursor
	if !strings.Contains(screen(a), "StPO · 524") || !strings.Contains(footer(a), "t Split") {
		t.Fatalf("single view without TOC / footer:\n%s", screen(a))
	}

	drive(t, a, key("t"))
	if !a.split() || a.paneIdx(a.pane) != 1 {
		t.Fatalf("split not open / right side not focused: %d panes", len(a.panes))
	}
	for i := 0; i < 2; i++ {
		if paneSection(a, i) != "§ 238" || a.panes[i].reader.Cursor != before {
			t.Fatalf("side %d: %s %+v, want § 238 %+v", i, paneSection(a, i), a.panes[i].reader.Cursor, before)
		}
		if !strings.Contains(a.PaneTitleText(i), "§ 238 StPO – Überschrift zu § 238") {
			t.Fatalf("title row %d: %q", i, a.PaneTitleText(i))
		}
	}
	if a.panes[0].reader == a.panes[1].reader || a.panes[0].reader.Parts[0] == a.panes[1].reader.Parts[0] {
		t.Fatal("the sides share their reader")
	}
	s := screen(a)
	for _, gone := range []string{"StPO · 524", "Allgemein", "§ 228  Sehr lange"} {
		if strings.Contains(s, gone) {
			t.Fatalf("split shows %q (TOC/Griffband):\n%s", gone, s)
		}
	}
	if !strings.Contains(headerLine(a), "Split · rechts") || !strings.HasPrefix(a.PaneTitleText(1), "▶") ||
		strings.HasPrefix(a.PaneTitleText(0), "▶") {
		t.Fatalf("focus marks: %q | %q | %q", headerLine(a), a.PaneTitleText(0), a.PaneTitleText(1))
	}
	if !strings.Contains(footer(a), "Tab andere Seite") || !strings.Contains(footer(a), "t/Esc Split zu") {
		t.Fatalf("footer %q", footer(a))
	}
	if a.geom().tocW != 0 || a.geom().griffW != 0 {
		t.Fatal("TOC / Griffband in the split")
	}
	drive(t, a, key("ctrl+b"), key("ctrl+b")) // off, on again: too narrow at 120 → hint
	if a.tocHidden || !strings.Contains(a_toasts(a), "Inhaltsverzeichnis erst ab 175 Spalten") {
		t.Fatalf("Strg+B in the narrow split: %v %s", a.tocHidden, a_toasts(a))
	}
	assertFits(t, a)

	// the focused (right) side moves on; t closes, that side stays, the TOC comes back
	drive(t, a, key("n"), key("n"))
	right := a.pane
	drive(t, a, key("t"))
	if a.split() || a.pane != right || curSection(a) != "§ 240" {
		t.Fatalf("close: split %v section %s", a.split(), curSection(a))
	}
	if s := screen(a); !strings.Contains(s, "StPO · 524") || !strings.Contains(s, "Allgemein") {
		t.Fatalf("TOC / Griffband not back:\n%s", s)
	}
	assertSynced(t, a, "240")
	if d := f.last("set_setting"); d["key"] != "split" || d["value"] != "" {
		t.Fatalf("closed split not saved: %v", d)
	}
}

// Both sides are fully independent: document, cursor, n/p, Quick Search, Strg+F (hits and
// their walk), the find bar ends on Tab; a click focuses a side.
func TestSplitIndependentNavigationAndSearch(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	findFixture(f, secs, indexer(secs))
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"))
	left, right := a.panes[0], a.panes[1]

	drive(t, a, key("n"), key("n"))
	if paneSection(a, 1) != "§ 240" || paneSection(a, 0) != "§ 238" {
		t.Fatalf("n moved the wrong side: %s | %s", paneSection(a, 0), paneSection(a, 1))
	}
	drive(t, a, key("tab"))
	if a.pane != left || !strings.Contains(headerLine(a), "Split · links") || !strings.Contains(headerLine(a), "§ 238 StPO") {
		t.Fatalf("Tab: %q", headerLine(a))
	}
	// Quick Search opens in the focused side
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "115h stpo")
	drive(t, a, key("enter"))
	if paneSection(a, 0) != "§ 115h" || paneSection(a, 1) != "§ 240" || a.pane != left {
		t.Fatalf("search opened in the wrong side: %s | %s", paneSection(a, 0), paneSection(a, 1))
	}
	// Strg+F on the left: hits and counter belong to the left side only
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "absatz")
	drive(t, a, key("enter"))
	fb := a.find()
	if fb == nil || fb.Counter() == "" || left.lastFind != fb || right.lastFind != nil {
		t.Fatalf("find bar: %v left %v right %v", fb, left.lastFind, right.lastFind)
	}
	if paneSection(a, 0) != "§ 238" || paneSection(a, 1) != "§ 240" {
		t.Fatalf("find jumped the wrong side: %s | %s", paneSection(a, 0), paneSection(a, 1))
	}
	if !strings.Contains(a.PaneTitleText(0), "Treffer "+fb.Counter()) {
		t.Fatalf("left title without counter: %q", a.PaneTitleText(0))
	}
	drive(t, a, key("n"), key("n")) // § 238 block 3, then § 300
	if paneSection(a, 0) != "§ 300" || paneSection(a, 1) != "§ 240" {
		t.Fatalf("n in the find walk: %s | %s", paneSection(a, 0), paneSection(a, 1))
	}
	// Tab ends the find bar and switches; n on the right is "next §"
	drive(t, a, key("tab"))
	if a.find() != nil || a.pane != right {
		t.Fatal("Tab did not close the find bar / switch")
	}
	drive(t, a, key("n"))
	if paneSection(a, 1) != "§ 241" || paneSection(a, 0) != "§ 300" {
		t.Fatalf("right n: %s | %s", paneSection(a, 0), paneSection(a, 1))
	}
	// Strg+F on the right is a new search; on the left it reopens the last one
	drive(t, a, key("ctrl+f"))
	if a.find() == nil || a.find() == left.lastFind || a.find().in.String() != "" {
		t.Fatal("right Strg+F reused the left search")
	}
	drive(t, a, key("esc"))
	// a click into the left text focuses it and sets its cursor
	drive(t, a, tea.MouseClickMsg{Button: tea.MouseLeft, X: 10, Y: 6}, tea.MouseReleaseMsg{Button: tea.MouseLeft, X: 10, Y: 6})
	if a.pane != left || paneSection(a, 0) != "§ 300" {
		t.Fatalf("click: focus %d section %s", a.paneIdx(a.pane), paneSection(a, 0))
	}
	drive(t, a, key("ctrl+f"))
	if a.find() != left.lastFind || a.find().in.String() != "absatz" {
		t.Fatal("left Strg+F did not reopen its search")
	}
	drive(t, a, key("esc"))
	// the wheel scrolls the side under the pointer, the focus stays
	top := right.reader.Top
	drive(t, a, tea.MouseWheelMsg{Button: tea.MouseWheelDown, X: 90, Y: 10})
	if right.reader.Top == top || a.pane != left {
		t.Fatalf("wheel right: top %d→%d focus %d", top, right.reader.Top, a.paneIdx(a.pane))
	}
}

// A bridge answer is applied to the side that asked, even when the focus moved meanwhile.
func TestSplitAnswerGoesToAskingSide(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"))
	right := a.pane
	cmd := a.jumpTo(a.entryIndex("400"), -1, 0, nil) // not in the stream: loads asynchronously
	if right.loading != 1 {
		t.Fatal("no load in flight")
	}
	drive(t, a, key("tab"))
	execCmd(a, cmd, 0)
	if paneSection(a, 1) != "§ 400" || paneSection(a, 0) != "§ 238" || a.paneIdx(a.pane) != 0 {
		t.Fatalf("answer landed wrong: %s | %s focus %d", paneSection(a, 0), paneSection(a, 1), a.paneIdx(a.pane))
	}
	if right.loading != 0 || a.panes[0].loading != 0 {
		t.Fatal("loading counters")
	}
	// an answer for a side that was closed meanwhile does not touch the open one
	drive(t, a, key("tab"))
	cmd = a.jumpTo(a.entryIndex("10"), -1, 0, nil)
	drive(t, a, key("tab"), key("t")) // close with the left side focused
	execCmd(a, cmd, 0)
	if a.split() || curSection(a) != "§ 238" {
		t.Fatalf("closed side's answer changed the open side: %s", curSection(a))
	}
}

// In a split half a side-by-side comparison is too narrow → markup (per side); closing the
// split brings side-by-side back. A wide terminal keeps side-by-side in both halves.
func TestSplitCompareFallsBackToMarkup(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "mrg_1")
	a := newTestApp(f, 120, 36)
	openOldest(t, a, "1 mrg")
	drive(t, a, key("c"))
	if a.reader.Side == nil {
		t.Fatal("no side-by-side before the split")
	}
	drive(t, a, key("t"))
	for i, p := range a.panes {
		if p.reader.Side != nil || p.vview == nil || p.vview.cmp == nil {
			t.Fatalf("side %d still side-by-side or lost the comparison", i)
		}
	}
	if !strings.Contains(a_toasts(a), "Split-Ansicht: zu schmal für side-by-side – Markup") ||
		!strings.Contains(headerLine(a), "· Markup") {
		t.Fatalf("no markup hint: %s | %q", a_toasts(a), headerLine(a))
	}
	assertFits(t, a)
	// the left side goes back to the Fassung, the right stays in the comparison
	drive(t, a, key("tab"), key("c"))
	if a.panes[0].vview.cmp != nil || a.panes[1].vview.cmp == nil {
		t.Fatal("c changed both sides")
	}
	drive(t, a, key("tab"), key("t")) // close with the comparison focused
	if a.split() || a.reader.Side == nil {
		t.Fatal("side-by-side not back after closing the split")
	}
	// 220 columns: each half has ≥ 100 → side-by-side stays
	drive(t, a, tea.WindowSizeMsg{Width: 220, Height: 40}, key("t"))
	if a.panes[0].reader.Side == nil || a.panes[1].reader.Side == nil {
		t.Fatal("wide split lost side-by-side")
	}
	assertFits(t, a)
}

// Small terminals: the split fits at 80×24 and 60×20; below 60 columns it does not open.
func TestSplitNarrowTerminal(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 80, 24)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"))
	assertFits(t, a)
	drive(t, a, key("j"), key("j"), key("tab"), key("space"))
	assertFits(t, a)
	drive(t, a, key("ctrl+f"))
	assertFits(t, a)
	drive(t, a, key("esc"), key("?"))
	assertFits(t, a)
	drive(t, a, key("esc"), tea.WindowSizeMsg{Width: 60, Height: 20})
	assertFits(t, a)
	drive(t, a, tea.WindowSizeMsg{Width: 45, Height: 20})
	assertFits(t, a)
	drive(t, a, key("t")) // closes
	if a.split() {
		t.Fatal("t did not close")
	}
	drive(t, a, key("t"))
	if a.split() || !strings.Contains(a_toasts(a), "Zu schmal für die Split-Ansicht") {
		t.Fatal("split opened at 45 columns")
	}
}

// The split (documents of both sides, focus) is restored at the next start.
func TestSplitRestoredAfterRestart(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"), key("n"), key("tab"))
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "115h stpo")
	drive(t, a, key("enter"))
	execCmd(a, a.saveView(), 0) // what q saves before quitting (tea.Sequence is not run here)
	d := f.last("set_setting")
	if d["key"] != "split" {
		t.Fatalf("split not saved on quit: %v", d)
	}
	var st splitState
	if err := json.Unmarshal([]byte(d["value"].(string)), &st); err != nil || st.Focus != 0 || len(st.Panes) != 2 ||
		st.Panes[0].DocID != "NOR115h" || st.Panes[1].DocID != "NOR239" {
		t.Fatalf("saved %v (%v)", d["value"], err)
	}

	f2 := newFake()
	f2.withStPO()
	f2.handlers["hello"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"protocol": 1, "units": "codepoint", "ai": map[string]any{"available": true},
			"settings": map[string]any{"start_search": "1", "split": d["value"]}}, nil
	}
	b := New(Options{Backend: f2, EnvTheme: "dark"})
	b.tick = func(time.Duration, func(time.Time) tea.Msg) tea.Cmd { return nil }
	drive(nil, b, tea.WindowSizeMsg{Width: 120, Height: 36})
	execCmd(b, b.Init(), 0)
	if !b.split() || paneSection(b, 0) != "§ 115h" || paneSection(b, 1) != "§ 239" || b.paneIdx(b.pane) != 0 {
		t.Fatalf("restore: split %v %s | %s focus %d", b.split(), paneSection(b, 0), paneSection(b, 1), b.paneIdx(b.pane))
	}
	if len(b.overlays) != 0 {
		t.Fatal("start search opened over the restored split")
	}
	// an old Kodex setting is ignored silently
	f3 := newFake()
	f3.handlers["hello"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"protocol": 1, "units": "codepoint", "ai": map[string]any{"available": true},
			"settings": map[string]any{"start_search": "0", "mode": "kodex", "col_width": "46", "split": "kaputt"}}, nil
	}
	c := newTestApp(f3, 100, 30)
	if c.split() || len(c.toasts) != 0 {
		t.Fatal("old settings not ignored")
	}
}

// Real program loop: t opens the split, Tab switches, each side keeps its own §, t closes.
func TestTeaSplit(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := New(Options{Backend: f, NoStartSearch: true, EnvTheme: "dark", OnRender: shots.set})
	tm := teatest.NewTestModel(t, a, teatest.WithInitialTermSize(120, 34))
	tm.Send(key("ctrl+k"))
	waitFor(t, tm, "Quick Search")
	sendText(tm, "240 stpo")
	waitFor(t, tm, "§ 240 stpo")
	tm.Send(key("enter"))
	waitFor(t, tm, "Überschrift zu § 240")
	tm.Send(key("t"))
	waitFor(t, tm, "Split · rechts")
	tm.Send(key("n"))
	waitFor(t, tm, "▶ § 241 StPO")
	tm.Send(key("tab"))
	waitFor(t, tm, "Split · links  § 240 StPO")
	tm.Send(key("p"))
	waitFor(t, tm, "▶ § 239 StPO")
	if s := shots.get(); !strings.Contains(s, "§ 241 StPO – Überschrift zu § 241") || strings.Contains(s, "StPO · 524") {
		t.Fatalf("right side lost its § or TOC shown:\n%s", s)
	}
	tm.Send(key("t"))
	waitFor(t, tm, "StPO · 524")
	tm.Send(key("q"))
	final := tm.FinalModel(t, teatest.WithFinalTimeout(5*time.Second)).(*App)
	if final.split() || curSection(final) != "§ 239" {
		t.Fatalf("after close: split %v %s", final.split(), curSection(final))
	}
}

// Wide enough (text per side ≥ 60 columns beside a TOC): each side has its own TOC left of its
// text, following that side's cursor; narrower → hidden, wider again → back. Strg+B hides both.
func TestSplitTOCPerSide(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 180, 40)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"), key("n"), key("n")) // right: § 240, left stays at § 238
	for i := 0; i < 2; i++ {
		if a.splitTOCW(i) == 0 || a.panes[i].reader.W < splitTextMin {
			t.Fatalf("side %d: TOC %d text %d", i, a.splitTOCW(i), a.panes[i].reader.W)
		}
	}
	if a.panes[0].toc.Cursor != a.entryIndex("238") || a.panes[1].toc.Cursor != a.entryIndex("240") {
		t.Fatalf("TOCs do not follow their side: %d %d", a.panes[0].toc.Cursor, a.panes[1].toc.Cursor)
	}
	s := screen(a)
	if strings.Count(s, "StPO · 524") != 2 || strings.Contains(s, "Allgemein") {
		t.Fatalf("expected two TOCs, no Griffband:\n%s", s)
	}
	assertFits(t, a)
	a.toasts = nil
	golden(t, "testdata/split-toc-180x40.golden", s)

	// a click into the left TOC jumps there in the left side and focuses it
	row := a.panes[0].toc.Cursor - a.panes[0].toc.Offset + 1 + 2 + 2 // TOC title, header, side title; two rows down
	drive(t, a, tea.MouseClickMsg{Button: tea.MouseLeft, X: 3, Y: row})
	if a.paneIdx(a.pane) != 0 || paneSection(a, 0) != "§ 240" || paneSection(a, 1) != "§ 240" {
		t.Fatalf("TOC click: focus %d %s | %s", a.paneIdx(a.pane), paneSection(a, 0), paneSection(a, 1))
	}
	drive(t, a, key("n"))
	if paneSection(a, 0) != "§ 241" || a.panes[0].toc.Cursor != a.entryIndex("241") || a.panes[1].toc.Cursor != a.entryIndex("240") {
		t.Fatal("left TOC did not follow / right TOC moved")
	}

	// narrower: text would fall below 60 → TOCs hidden; wider again → back
	drive(t, a, tea.WindowSizeMsg{Width: 160, Height: 40})
	if a.splitTOCW(0) != 0 || a.splitTOCW(1) != 0 || strings.Contains(screen(a), "StPO · 524") {
		t.Fatal("TOC still shown at 160")
	}
	assertFits(t, a)
	a.toasts = nil
	golden(t, "testdata/split-notoc-160x40.golden", screen(a))
	drive(t, a, tea.WindowSizeMsg{Width: 180, Height: 40})
	if strings.Count(screen(a), "StPO · 524") != 2 {
		t.Fatal("TOC not back at 180")
	}
	drive(t, a, key("ctrl+b"))
	if strings.Contains(screen(a), "StPO · 524") || a.panes[0].reader.W <= 62 {
		t.Fatal("Strg+B did not hide the TOCs / text did not widen")
	}
	drive(t, a, key("ctrl+b"), key("t"))
	if a.split() || a.geom().tocW == 0 {
		t.Fatal("after closing: TOC not back in the single view")
	}
}

// Esc closes the split like t – but only when it has nothing else to do: an overlay, the
// Strg+F bar, a selection, search highlights or a Fassung each take the Esc first.
func TestSplitEscClosesOnlyWhenIdle(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	findFixture(f, secs, indexer(secs))
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"), key("n")) // right side (focused): § 239
	if !strings.Contains(footer(a), "t/Esc Split zu") {
		t.Fatalf("footer %q", footer(a))
	}
	stillSplit := func(what string) {
		t.Helper()
		if !a.split() || a.paneIdx(a.pane) != 1 {
			t.Fatalf("%s: Esc closed the split (or moved the focus)", what)
		}
	}
	for _, open := range []string{"?", "f2", "/", "ctrl+p", "ctrl+g", "ctrl+f"} {
		drive(t, a, key(open))
		if len(a.overlays) == 0 {
			t.Fatalf("%s opened no overlay", open)
		}
		drive(t, a, key("esc"))
		if len(a.overlays) != 0 {
			t.Fatalf("%s: Esc did not close the overlay", open)
		}
		stillSplit(open)
	}
	// Strg+F with hits: Esc ends the bar, the next Esc removes the hit highlights
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "absatz")
	drive(t, a, key("enter"))
	if !strings.Contains(a.PaneTitleText(1), "Treffer") {
		t.Fatalf("no hits: %q", a.PaneTitleText(1))
	}
	drive(t, a, key("esc"))
	stillSplit("find bar with hits")
	// selection: Esc drops it, split stays
	drive(t, a, key("v"), key("j"))
	if a.reader.Anchor == nil {
		t.Fatal("no selection")
	}
	drive(t, a, key("esc"))
	stillSplit("selection")
	if a.reader.Anchor != nil {
		t.Fatal("Esc kept the selection")
	}
	at := paneSection(a, 1)
	// now nothing else to do: Esc closes, the focused (right) side stays
	drive(t, a, key("esc"))
	if a.split() || curSection(a) != at {
		t.Fatalf("Esc did not close the split: split %v, § %s want %s", a.split(), curSection(a), at)
	}
	if !strings.Contains(screen(a), "StPO · 524") {
		t.Fatal("TOC not back after Esc")
	}
	// outside the split Esc does nothing to the view
	drive(t, a, key("esc"))
	if a.split() || curSection(a) != at {
		t.Fatal("Esc outside the split changed the view")
	}
}

// In a Fassung inside the split Esc goes back to the § first; only the next Esc closes.
func TestSplitEscInFassungGoesToLawFirst(t *testing.T) {
	f := newFake()
	f.withStPO()
	withHistory(f)
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("t"), key("f"), key("enter")) // right side: current Fassung of § 238
	if a.vview == nil || a.panes[0].vview != nil {
		t.Fatal("no Fassung on the right side")
	}
	drive(t, a, key("esc"))
	if !a.split() || a.vview != nil || paneSection(a, 1) != "§ 238" {
		t.Fatalf("Esc in the Fassung: split %v vview %v § %s", a.split(), a.vview != nil, paneSection(a, 1))
	}
	drive(t, a, key("esc"))
	if a.split() {
		t.Fatal("second Esc did not close the split")
	}
}

// Real program loop: Esc on overlays / Strg+F / selection keeps the split (n still moves the
// focused side, whose title row only exists in the split), then Esc closes it.
func TestTeaSplitEsc(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := New(Options{Backend: f, NoStartSearch: true, EnvTheme: "dark", OnRender: shots.set})
	a.tick = func(time.Duration, func(time.Time) tea.Msg) tea.Cmd { return nil } // toasts stay: stable goldens
	tm := teatest.NewTestModel(t, a, teatest.WithInitialTermSize(120, 34))
	tm.Send(key("ctrl+k"))
	waitFor(t, tm, "Quick Search")
	sendText(tm, "240 stpo")
	waitFor(t, tm, "§ 240 stpo")
	tm.Send(key("enter"))
	waitFor(t, tm, "Überschrift zu § 240")
	tm.Send(key("t"))
	waitFor(t, tm, "Split · rechts")
	tm.Send(key("?"))
	waitFor(t, tm, "Esc / q / ? schließen")
	tm.Send(key("esc"))
	tm.Send(key("ctrl+f"))
	waitFor(t, tm, "Im ganzen Gesetz suchen")
	tm.Send(key("esc"))
	tm.Send(key("v"))
	tm.Send(key("j"))
	tm.Send(key("esc"))
	tm.Send(key("n"))
	waitFor(t, tm, "▶ § 241 StPO")
	golden(t, "testdata/split-esc-kept-120x34.golden", shots.get())
	tm.Send(key("esc"))
	waitFor(t, tm, "StPO · 524")
	golden(t, "testdata/split-esc-closed-120x34.golden", shots.get())
	tm.Send(key("q"))
	final := tm.FinalModel(t, teatest.WithFinalTimeout(5*time.Second)).(*App)
	if final.split() || curSection(final) != "§ 241" {
		t.Fatalf("after Esc: split %v %s", final.split(), curSection(final))
	}
}
