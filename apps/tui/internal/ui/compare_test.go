package ui

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
	"github.com/charmbracelet/x/exp/teatest/v2"
)

// Fassungsvergleich (side-by-side ↔ markup) on real Fassungen: tests/fixtures/compare/rec holds
// the bridge's own answers (§ as opened, versions, version documents, comparison oldest ↔
// geltend), kept up to date by pytest tests/test_compare.py.

var cmpDir = filepath.Join("..", "..", "..", "..", "tests", "fixtures", "compare", "rec")

type cmpRecording struct {
	Law      map[string]any            `json:"law"`
	Versions []map[string]any          `json:"versions"`
	Docs     map[string]map[string]any `json:"docs"`
	Compare  map[string]any            `json:"compare"`
}

// withCompareFixture: search opens the § (single document), f / r list its versions, Enter
// opens one, norm_diff answers the recorded comparison (other pairs: the same rows with the
// requested ids – enough for < >), doc_search finds text on both sides.
func withCompareFixture(t *testing.T, f *fake, name string) cmpRecording {
	t.Helper()
	var rec cmpRecording
	readJSON(t, filepath.Join(cmpDir, name+".json"), &rec)
	f.handlers["search"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"ok": true, "note": name, "query": map[string]any{"kind": "norm"}, "open_hit": rec.Law["hit"]}, nil
	}
	f.handlers["open_doc"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"kind": "doc", "doc": rec.Law}, nil
	}
	f.handlers["norm_history"] = func(map[string]any, func(any)) (any, error) { return rec.Versions, nil }
	f.handlers["norm_version"] = func(d map[string]any, _ func(any)) (any, error) {
		id := d["hit"].(map[string]any)["doc_id"].(string)
		if doc, ok := rec.Docs[id]; ok {
			return doc, nil
		}
		doc := map[string]any{}
		for k, v := range rec.Law {
			doc[k] = v
		}
		doc["doc_id"] = id
		return doc, nil
	}
	f.handlers["norm_diff"] = func(d map[string]any, _ func(any)) (any, error) {
		if rec.Compare == nil {
			return nil, fmt.Errorf("no comparison recorded for %s", name)
		}
		out := map[string]any{}
		for k, v := range rec.Compare {
			out[k] = v
		}
		out["title"] = d["title"]
		if d["side"] != true {
			delete(out, "side")
		}
		return out, nil
	}
	f.handlers["doc_search"] = func(d map[string]any, emit func(any)) (any, error) {
		side := rec.Compare["side"].(map[string]any)
		q := strings.ToLower(d["text"].(string))
		var hits []any
		find := func(blocks []any, which string) {
			for bi, b := range blocks {
				text := []rune(b.(map[string]any)["text"].(string))
				if i := strings.Index(strings.ToLower(string(text)), q); i >= 0 {
					s := len([]rune(strings.ToLower(string(text))[:i]))
					hits = append(hits, map[string]any{"index": -1, "doc_id": d["doc_id"], "kind": "text", "kind_label": "Text",
						"label": "", "block": bi, "start": s, "end": s + len([]rune(q)), "excerpt": string(text),
						"excerpt_start": s, "excerpt_end": s + len([]rune(q)), "entry": map[string]any{"doc_id": d["doc_id"], "section": "Miete"},
						"side": which})
				}
			}
		}
		find(side["left"].([]any), "old")
		find(side["doc"].(map[string]any)["blocks"].([]any), "new")
		emit(hits)
		return map[string]any{"checked": 1, "total": 1, "matches": len(hits), "complete": true}, nil
	}
	return rec
}

func endKey() tea.KeyPressMsg { return tea.KeyPressMsg{Code: tea.KeyEnd} }

// openOldest: open the § and its oldest Fassung (f → End → Enter).
func openOldest(t *testing.T, a *App, q string) {
	t.Helper()
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, q)
	drive(t, a, key("enter"), key("f"), endKey(), key("enter"))
	if a.vview == nil || a.vview.idx != 0 || len(a.vview.versions) == 0 {
		t.Fatalf("oldest version not open: %+v\n%s", a.vview, screen(a))
	}
}

func headerLine(a *App) string { return strings.Split(screen(a), "\n")[0] }

func TestCompareSideBySideAndMarkup(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "mrg_1")
	a := newTestApp(f, 120, 36)
	openOldest(t, a, "1 mrg")
	if !strings.Contains(screen(a), "c Vergleich") {
		t.Fatalf("footer without c:\n%s", screen(a))
	}
	drive(t, a, key("c"))
	if d := f.last("norm_diff"); d["a"] != "NOR12032492" || d["b"] != "NOR40105099" || d["side"] != true {
		t.Fatalf("norm_diff %v", d)
	}
	r := a.reader
	if r.Side == nil {
		t.Fatalf("no side-by-side\n%s", screen(a))
	}
	h := headerLine(a)
	for _, want := range []string{"Fassung 01.03.1991 ↔ geltend", "+283 −23", "side-by-side"} {
		if !strings.Contains(h, want) {
			t.Fatalf("header %q lacks %q", h, want)
		}
	}
	s := screen(a)
	if !strings.Contains(s, "Fassung 01.03.1991 – 28.02.1994") || !strings.Contains(s, "geltende Fassung 01.04.2009 – heute") {
		t.Fatalf("column titles\n%s", s)
	}
	// rows are level: every laid-out line shows the same row (block) on both sides
	for i, ln := range r.lines {
		if ln.fb >= 0 && r.Side.left[i].blk >= 0 && r.flat[ln.fb].block != r.Side.left[i].blk {
			t.Fatalf("line %d: right block %d, left block %d", i, r.flat[ln.fb].block, r.Side.left[i].blk)
		}
	}
	// Z 1a is new: right only, the left cell is empty (gap)
	row := -1
	for bi, b := range r.Parts[0].Doc.Blocks {
		if strings.HasPrefix(b.Text, "1a.") {
			row = bi
		}
	}
	if row < 0 || r.Side.Left[row].Style != "gap" || r.LeftText(row) != "" {
		t.Fatalf("1a. row %d left %+v", row, r.Side.Left[max(0, row)])
	}
	// colours: something struck on the left, something underlined on the right
	var struck, under bool
	for i := range r.lines {
		for _, at := range r.leftLineText(a.theme, r.Side.left[i]).a {
			struck = struck || (at.Strike && at.Bg == a.theme.DelBg)
		}
		for _, at := range r.lineText(a.theme, r.lines[i], false, Pos{}, Pos{}, false).a {
			under = under || (at.Underline && at.Bg == a.theme.AddBg)
		}
	}
	if !struck || !under {
		t.Fatalf("styling: struck %v underlined %v", struck, under)
	}
	if a.geom().tocW != 0 {
		t.Fatal("TOC should give way to the two columns at 120")
	}
	a.toasts = nil
	golden(t, filepath.Join("testdata", "compare-side-120x36.golden"), screen(a))

	// cursor moves on the right; the header stays
	drive(t, a, key("j"), key("j"))
	if !strings.Contains(headerLine(a), "side-by-side") {
		t.Fatal("header lost")
	}

	// s → markup (remembered), s → side again
	drive(t, a, key("s"))
	if a.reader.Side != nil || !strings.Contains(headerLine(a), "· Markup") || a.single.Diff == nil {
		t.Fatalf("markup\n%s", screen(a))
	}
	if d := f.last("set_setting"); d["key"] != "compare_layout" || d["value"] != "markup" {
		t.Fatalf("layout not saved: %v", d)
	}
	a.toasts = nil
	golden(t, filepath.Join("testdata", "compare-markup-120x36.golden"), screen(a))
	drive(t, a, key("s"))
	if a.reader.Side == nil || f.last("set_setting")["value"] != "side" {
		t.Fatal("back to side-by-side")
	}
	// c again → the Fassung alone; Esc → the § in the law
	drive(t, a, key("c"))
	if a.vview == nil || a.vview.cmp != nil || a.reader.Side != nil || !strings.Contains(headerLine(a), "Fassung 01.03.1991 – 28.02.1994") {
		t.Fatalf("c did not return to the version\n%s", headerLine(a))
	}
	drive(t, a, key("c"), key("1"))
	if f.count("marks_add") != 0 || !strings.Contains(a_toasts(a), "nicht im Vergleich") {
		t.Fatal("marking in a comparison")
	}
}

func TestCompareRememberedLayoutAndStepping(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "mrg_1")
	f.handlers["hello"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"protocol": 1, "units": "codepoint", "ai": map[string]any{"available": false},
			"settings": map[string]any{"start_search": "0", "compare_layout": "markup"}}, nil
	}
	a := newTestApp(f, 120, 36)
	openOldest(t, a, "1 mrg")
	drive(t, a, key("c"))
	if a.reader.Side != nil || !strings.Contains(headerLine(a), "Markup") {
		t.Fatal("stored layout markup not used")
	}
	// > : next version, still a comparison with the geltende
	drive(t, a, key(">"))
	if !strings.Contains(headerLine(a), "Fassung 01.03.1994 ↔ geltend") || a.vview.cmp == nil || a.vview.idx != 1 {
		t.Fatalf("> in comparison: %q", headerLine(a))
	}
	drive(t, a, key(">"), key(">"))
	if !strings.Contains(headerLine(a), "Fassung 01.10.2006 ↔ geltend") {
		t.Fatalf("%q", headerLine(a))
	}
	// the next one is the geltende: shown alone, with the hint
	a.toasts = nil
	drive(t, a, key(">"))
	if a.vview.cmp != nil || !strings.Contains(headerLine(a), "(geltend)") || !strings.Contains(a_toasts(a), "Geltende Fassung – nichts zu vergleichen") {
		t.Fatalf("> to geltend: %q %v", headerLine(a), a.toasts)
	}
	// c on the geltende: no effect but the hint
	n := f.count("norm_diff")
	a.toasts = nil
	drive(t, a, key("c"))
	if f.count("norm_diff") != n || !strings.Contains(a_toasts(a), "Geltende Fassung – nichts zu vergleichen") {
		t.Fatal("c on the geltende Fassung")
	}
	drive(t, a, key("<"), key("c"))
	if !strings.Contains(headerLine(a), "Fassung 01.10.2006 ↔ geltend") {
		t.Fatalf("< then c: %q", headerLine(a))
	}
	// < in the comparison
	drive(t, a, key("<"))
	if !strings.Contains(headerLine(a), "Fassung 01.01.2002 ↔ geltend") {
		t.Fatalf("< in comparison: %q", headerLine(a))
	}
}

func TestCompareOnlyVersionNothingToCompare(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "abgb_879")
	a := newTestApp(f, 120, 36)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "879 abgb")
	drive(t, a, key("enter"), key("f"))
	drive(t, a, key("c")) // in the versions list
	if !strings.Contains(a_toasts(a), "Geltende Fassung – nichts zu vergleichen") || len(a.overlays) != 1 {
		t.Fatalf("c in list: %v", a.toasts)
	}
	a.toasts = nil
	drive(t, a, key("enter"), key("c")) // in the (geltende) version
	if f.count("norm_diff") != 0 || !strings.Contains(a_toasts(a), "Geltende Fassung – nichts zu vergleichen") || a.reader.Side != nil {
		t.Fatalf("c in version: %v", a.toasts)
	}
}

func TestCompareNarrowTerminalFallsBackToMarkup(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "stgb_107")
	a := newTestApp(f, 90, 30)
	openOldest(t, a, "107 stgb")
	drive(t, a, key("c"))
	if a.reader.Side != nil || !strings.Contains(headerLine(a), "Markup") ||
		!strings.Contains(a_toasts(a), "Zu schmal für side-by-side (< 100 Spalten) – Markup") {
		t.Fatalf("narrow: %q %v", headerLine(a), a.toasts)
	}
	a.toasts = nil
	golden(t, filepath.Join("testdata", "compare-narrow-90x30.golden"), screen(a))
	// wider → side-by-side, narrower again → markup
	drive(t, a, tea.WindowSizeMsg{Width: 130, Height: 34})
	if a.reader.Side == nil || !strings.Contains(headerLine(a), "side-by-side") {
		t.Fatalf("wide again: %q", headerLine(a))
	}
	a.toasts = nil
	golden(t, filepath.Join("testdata", "compare-side-130x34.golden"), screen(a))
	drive(t, a, tea.WindowSizeMsg{Width: 99, Height: 34})
	if a.reader.Side != nil {
		t.Fatal("99 columns should be markup")
	}
	// s at < 100: the choice is stored, markup stays until the terminal is wide enough
	drive(t, a, key("s"), key("s"))
	if a.cmpLayout != "side" || a.reader.Side != nil {
		t.Fatalf("s narrow: layout %s side %v", a.cmpLayout, a.reader.Side != nil)
	}
}

func TestCompareFindBothSides(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "mrg_1")
	a := newTestApp(f, 120, 36)
	openOldest(t, a, "1 mrg")
	drive(t, a, key("c"), key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "Wohnungen in einem Wohnhaus")
	drive(t, a, key("enter"))
	r := a.reader
	if r.Side.Temp == nil || r.Parts[0].Temp != nil {
		t.Fatalf("left hit not highlighted: side %+v right %+v", r.Side.Temp, r.Parts[0].Temp)
	}
	_, block, _ := r.CursorBlock()
	if block != r.Side.Temp.Block || !strings.Contains(r.LeftText(block), "Wohnungen in einem Wohnhaus") {
		t.Fatalf("cursor not on the row of the hit: %d vs %d", block, r.Side.Temp.Block)
	}
	if !strings.Contains(screen(a), "links ·") {
		t.Fatalf("hit list without side\n%s", screen(a))
	}
	drive(t, a, key("esc"))
	drive(t, a, key("ctrl+f"))
	for range 30 {
		drive(t, a, tea.KeyPressMsg{Code: tea.KeyBackspace})
	}
	typeText(func(m tea.Msg) { drive(t, a, m) }, "karitativ")
	drive(t, a, key("enter"))
	if r.Side.Temp != nil || r.Parts[0].Temp == nil {
		t.Fatal("right hit not highlighted")
	}
	drive(t, a, key("esc"))
	if r.Side.Temp != nil || r.Parts[0].Temp != nil {
		t.Fatal("Esc should clear both highlights")
	}
}

// d (diff to the previous version) against an older bridge without side-by-side rows:
// markup, and s says why.
func TestDiffWithoutSideRowsStaysMarkup(t *testing.T) {
	f := newFake()
	f.withStPO()
	withHistory(f)
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("d"))
	if a.reader.Side != nil || !strings.Contains(headerLine(a), "Diff +1 −1 · Markup") {
		t.Fatalf("diff: %q", headerLine(a))
	}
	drive(t, a, key("s"))
	if !strings.Contains(a_toasts(a), "neuere Bridge") {
		t.Fatalf("s: %v", a.toasts)
	}
}

// Real program loop: open the oldest Fassung, c, s, c.
func TestTeaCompareToggle(t *testing.T) {
	f := newFake()
	withCompareFixture(t, f, "mrg_1")
	sh := &screens{}
	a := New(Options{Backend: f, NoStartSearch: true, EnvTheme: "dark", OnRender: sh.set})
	tm := teatest.NewTestModel(t, a, teatest.WithInitialTermSize(120, 36))
	wait := func(what string) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			if strings.Contains(sh.get(), what) {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("screen never showed %q; last frame:\n%s", what, sh.get())
	}
	tm.Send(key("ctrl+k"))
	wait("Quick Search")
	sendText(tm, "1 mrg")
	tm.Send(key("enter"))
	wait("Geltungsbereich")
	tm.Send(key("f"))
	wait("Fassungen ·")
	tm.Send(endKey())
	tm.Send(key("enter"))
	wait("Fassung 01.03.1991 – 28.02.1994")
	tm.Send(key("c"))
	wait("↔ geltend · +283 −23 · side-by-side")
	wait("geltende Fassung 01.04.2009 – heute")
	tm.Send(key("s"))
	wait("↔ geltend · +283 −23 · Markup")
	tm.Send(key("c"))
	wait("c Vergleich  <> Fassung")
	tm.Send(key("q"))
	final := tm.FinalModel(t, teatest.WithFinalTimeout(5*time.Second)).(*App)
	if final.cmpLayout != "markup" {
		t.Fatalf("layout %s", final.cmpLayout)
	}
	_ = ansi.Strip
}
