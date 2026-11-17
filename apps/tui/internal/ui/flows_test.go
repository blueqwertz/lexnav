package ui

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

func openStPO(t *testing.T, f *fake, a *App, sec string) {
	t.Helper()
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, sec+" stpo")
	drive(t, a, key("enter"))
	if curSection(a) != "§ "+sec {
		t.Fatalf("open %s: cursor in %q", sec, curSection(a))
	}
}

func screen(a *App) string { return ansi.Strip(a.Render()) }

// Ambiguous law → list; the pick runs the norm in that law and is remembered only after the
// law really opened; an empty (repealed) law brings the list back without it.
func TestResultsChooseLawRememberAndEmptyRetry(t *testing.T) {
	f := newFake()
	f.withStPO()
	law := func(gnr, abbr string) map[string]any {
		return map[string]any{"gesetzesnummer": gnr, "abbr": abbr, "title": abbr + " Titel", "label": abbr, "source": "ris"}
	}
	f.handlers["search"] = func(d map[string]any, _ func(any)) (any, error) {
		return map[string]any{"ok": true, "note": "§ 27 estg", "label": "§ 27 estg", "message": "Mehrere Gesetze – bitte wählen",
			"query": map[string]any{"kind": "norm", "law": "estg", "section": "27", "label": "§ 27 estg", "section_type": "Paragraph"},
			"laws":  []any{law("10004570", "EStG 1988"), law("10004110", "EStG 1972")}}, nil
	}
	f.handlers["choose_law"] = func(d map[string]any, _ func(any)) (any, error) {
		l := d["law"].(map[string]any)
		if l["abbr"] == "EStG 1972" {
			return map[string]any{"ok": true, "note": "§ 27 EStG 1972", "query": d["query"], "law": l}, nil
		}
		return map[string]any{"ok": true, "note": "§ 27 EStG 1988", "query": d["query"], "law": l,
			"open_hit": stpoDoc("27")["hit"]}, nil
	}
	open := f.handlers["session_open"]
	f.handlers["session_open"] = func(d map[string]any, e func(any)) (any, error) {
		if d["law"].(map[string]any)["abbr"] == "EStG 1972" {
			return map[string]any{"empty": true, "message": "EStG 1972: keine geltenden Bestimmungen (aufgehoben?) – bitte anderes Gesetz wählen"}, nil
		}
		return open(d, e)
	}
	a := newTestApp(f, 120, 36)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "27 estg")
	drive(t, a, key("enter"))
	r, ok := a.top().(*resultsOverlay)
	if !ok || len(r.items) != 2 || !strings.Contains(screen(a), "Mehrere Gesetze") {
		t.Fatalf("no law list: %T", a.top())
	}
	drive(t, a, key("down"), key("enter")) // EStG 1972 → empty
	r, ok = a.top().(*resultsOverlay)
	if !ok || len(r.items) != 1 || rpc.S(r.items[0].law.Abbr) != "EStG 1988" {
		t.Fatalf("list not shown again without the empty law: %#v", a.top())
	}
	if f.count("remember_law") != 0 {
		t.Fatal("empty law remembered")
	}
	if !strings.Contains(a.toasts[len(a.toasts)-1].text, "aufgehoben") {
		t.Fatalf("toast: %+v", a.toasts)
	}
	drive(t, a, key("enter"))
	if len(a.overlays) != 0 || curSection(a) != "§ 27" {
		t.Fatalf("EStG 1988 § 27 not opened: %q", curSection(a))
	}
	if f.count("remember_law") != 1 {
		t.Fatal("successful pick not remembered")
	}
}

// Errors/no results keep the overlay open with the message; Esc cancels a running search.
func TestQuickSearchErrorsAndCancel(t *testing.T) {
	f := newFake()
	f.handlers["search"] = func(d map[string]any, _ func(any)) (any, error) {
		if d["text"] == "nix" {
			return map[string]any{"ok": false, "message": "Keine Treffer.", "query": map[string]any{"kind": "search"}}, nil
		}
		return nil, &rpc.Error{Message: "RIS nicht erreichbar: timeout", Type: "RisError"}
	}
	a := newTestApp(f, 100, 30)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "nix")
	drive(t, a, key("enter"))
	if a.top() == nil || !strings.Contains(screen(a), "Keine Treffer.") {
		t.Fatal("no-result message not shown in overlay")
	}
	drive(t, a, key("backspace"), key("backspace"), key("backspace"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "kaputt")
	if strings.Contains(screen(a), "Keine Treffer.") {
		t.Fatal("message not cleared on typing")
	}
	drive(t, a, key("enter"))
	if a.top() == nil || !strings.Contains(screen(a), "RisError: RIS nicht erreichbar") {
		t.Fatalf("error not shown: %s", screen(a))
	}

	// Esc while busy: the call's context is cancelled, the overlay closes
	block := make(chan struct{})
	var cancelled bool
	f.handlers["search"] = func(d map[string]any, _ func(any)) (any, error) {
		<-block
		return map[string]any{"ok": true}, nil
	}
	q := a.top().(*quickSearch)
	cmd := q.start(a, "langsam")
	if !q.Busy() || !strings.Contains(screen(a), "sucht") {
		t.Fatal("no spinner while busy")
	}
	ctx := q.cancel
	drive(t, a, key("esc"))
	if a.top() != nil {
		t.Fatal("Esc did not close")
	}
	close(block)
	_ = ctx
	execCmd(a, cmd, 0) // late result is ignored
	cancelled = a.top() == nil && a.session == nil
	if !cancelled {
		t.Fatal("late search result was applied")
	}
}

// Markers: v + moves + 1 stores one multi-block call per §; x removes under the cursor.
func TestMarkMultiBlockAndUnmark(t *testing.T) {
	f := newFake()
	f.withStPO()
	var stored []map[string]any
	f.handlers["marks_add"] = func(d map[string]any, _ func(any)) (any, error) {
		stored = append(stored, d)
		var hl []any
		for i, sp := range d["spans"].([]any) {
			s := sp.(map[string]any)
			hl = append(hl, map[string]any{"id": i + 1, "block": s["block"], "start": s["start"], "end": s["end"], "color": d["color"], "text": "x"})
		}
		return map[string]any{"highlights": hl}, nil
	}
	f.handlers["marks_remove"] = func(d map[string]any, _ func(any)) (any, error) {
		return map[string]any{"highlights": []any{}}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("j"), key("v"))
	for i := 0; i < 6; i++ {
		drive(t, a, key("j"))
	}
	if !strings.Contains(a.HeaderText(), "Auswahl aktiv") {
		t.Fatal("selection not shown in status")
	}
	drive(t, a, key("2"))
	if len(stored) != 1 || len(stored[0]["spans"].([]any)) < 2 || stored[0]["doc_id"] != "NOR238" {
		t.Fatalf("multi-span mark not stored in one call: %v", stored)
	}
	p := a.reader.CursorPart()
	if len(p.Doc.Highlights) < 2 || a.reader.Anchor != nil {
		t.Fatal("highlights not applied / selection not cleared")
	}
	drive(t, a, key("x"))
	if f.count("marks_remove") != 1 || len(p.Doc.Highlights) != 0 {
		t.Fatal("x did not remove")
	}
	// without selection: the whole paragraph
	drive(t, a, key("1"))
	sp := stored[1]["spans"].([]any)[0].(map[string]any)
	if sp["start"].(float64) != 0 || sp["end"].(float64) < 50 {
		t.Fatalf("paragraph mark: %v", sp)
	}
}

func TestHighlightsOverviewDeleteAndOpen(t *testing.T) {
	f := newFake()
	f.withStPO()
	f.handlers["highlights_all"] = func(map[string]any, func(any)) (any, error) {
		var rows []any
		for i := 1; i <= 8; i++ {
			rows = append(rows, map[string]any{"id": i, "doc_id": fmt.Sprintf("NOR%d", 230+i), "gesetzesnummer": "10002326",
				"section": fmt.Sprintf("§ %d", 230+i), "color": i%4 + 1, "text": fmt.Sprintf("Markierter Text %d", i), "where": fmt.Sprintf("§ %d StPO", 230+i)})
		}
		return rows, nil
	}
	f.handlers["marks_remove"] = func(map[string]any, func(any)) (any, error) { return map[string]any{"highlights": []any{}}, nil }
	f.handlers["highlight_open"] = func(d map[string]any, e func(any)) (any, error) {
		r, _ := f.handlers["session_open"](map[string]any{"focus": map[string]any{"section": "§ 233"}}, e)
		r.(map[string]any)["kind"] = "law"
		return r, nil
	}
	a := newTestApp(f, 120, 36)
	drive(t, a, key("m"))
	o := a.top().(*highlightsOverlay)
	if !strings.Contains(screen(a), "Markierungen (8)") || !o.showFilter {
		t.Fatal("overview")
	}
	typeText(func(m tea.Msg) { drive(t, a, m) }, "231")
	if len(o.shown) != 1 {
		t.Fatalf("filter: %d", len(o.shown))
	}
	drive(t, a, key("delete"))
	if len(o.rows) != 7 || f.count("marks_remove") != 1 {
		t.Fatal("delete")
	}
	for range "231" {
		drive(t, a, key("backspace"))
	}
	drive(t, a, key("enter"))
	if a.top() != nil || curSection(a) != "§ 233" {
		t.Fatalf("open from overview: %q", curSection(a))
	}
}

func TestProjectsAndGriffband(t *testing.T) {
	f := newFake()
	f.withStPO()
	lib := map[string]any{"projects": []any{map[string]any{"id": 1, "name": "Allgemein", "count": 0}, map[string]any{"id": 2, "name": "Strafrecht", "count": 1}},
		"active": 1, "items": []any{}}
	f.handlers["library"] = func(map[string]any, func(any)) (any, error) { return lib, nil }
	var ops []string
	f.handlers["projects"] = func(d map[string]any, _ func(any)) (any, error) {
		ops = append(ops, fmt.Sprint(d["op"]))
		return lib, nil
	}
	f.handlers["project_add_current"] = func(d map[string]any, _ func(any)) (any, error) {
		lib["items"] = []any{map[string]any{"id": 7, "kind": "law", "ref": "10002326", "label": "StPO", "position": 0}}
		return map[string]any{"projects": lib["projects"], "active": 1, "items": lib["items"], "added": "StPO", "ref": "10002326"}, nil
	}
	f.handlers["item_open"] = func(d map[string]any, e func(any)) (any, error) {
		r, _ := f.handlers["session_open"](map[string]any{"focus": map[string]any{"section": "§ 100"}}, e)
		r.(map[string]any)["kind"] = "law"
		return r, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("+"))
	if !strings.Contains(screen(a), "StPO → Griffband") || len(a.lib.Items) != 1 || a.activeRef != "10002326" {
		t.Fatal("+ did not add to Griffband")
	}
	drive(t, a, tea.KeyPressMsg{Code: '1', Mod: tea.ModAlt})
	if curSection(a) != "§ 100" || f.last("item_open")["id"].(float64) != 7 {
		t.Fatalf("Alt+1: %q", curSection(a))
	}
	drive(t, a, key("ctrl+p"))
	if !strings.Contains(screen(a), "● Allgemein") || !strings.Contains(screen(a), "1 Register") {
		t.Fatal("projects overlay")
	}
	drive(t, a, key("down"), key("delete"))
	if !strings.Contains(screen(a), "„Strafrecht“ löschen? Nochmal Entf drücken.") {
		t.Fatal("no delete confirmation")
	}
	drive(t, a, key("delete"))
	drive(t, a, key("ctrl+p"), key("tab"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "Neu")
	drive(t, a, key("enter"))
	if strings.Join(ops, ",") != "delete,new" || f.last("projects")["name"] != "Neu" {
		t.Fatalf("ops %v", ops)
	}
	// Griffband focus: Entf removes the register
	drive(t, a, key("tab"))
	if a.focus != "griff" {
		t.Fatalf("focus %s", a.focus)
	}
	drive(t, a, key("delete"))
	if ops[len(ops)-1] != "remove_item" {
		t.Fatalf("ops %v", ops)
	}
}

func TestLawJumpAndLawSearch(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	f.handlers["session_find"] = func(d map[string]any, _ func(any)) (any, error) {
		want := strings.ReplaceAll(strings.TrimPrefix(fmt.Sprint(d["text"]), "§"), " ", "")
		var out []any
		for i, s := range secs {
			if s == want {
				out = append(out, map[string]any{"index": i, "doc_id": "NOR" + s, "label": "§ " + s})
			}
		}
		return out, nil
	}
	f.handlers["session_search"] = func(d map[string]any, emit func(any)) (any, error) {
		emit([]any{map[string]any{"index": 120, "doc_id": "NOR" + secs[120], "block": 2, "start": 3, "end": 9,
			"excerpt": "… Absatz 2 …", "entry": map[string]any{"section": "§ " + secs[120]}}})
		emit(map[string]any{"progress": 8, "total": 524})
		return map[string]any{"checked": 524, "total": 524}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("ctrl+g"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "§ 115 h")
	drive(t, a, key("enter"))
	assertSynced(t, a, "115h")

	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "absatz")
	drive(t, a, key("enter"))
	n := a.top().(*lawNav)
	if len(n.matches) != 1 || !strings.Contains(screen(a), "1 Treffer im ganzen Gesetz (524 Bestimmungen durchsucht)") {
		t.Fatalf("search: %v %q", n.matches, n.status)
	}
	drive(t, a, key("enter"))
	assertSynced(t, a, secs[120])
	p := a.reader.CursorPart()
	if p.Temp == nil || p.Temp.Block != 2 || a.reader.Cursor.Off != 3 {
		t.Fatalf("hit not marked / cursor: %+v %+v", p.Temp, a.reader.Cursor)
	}
	drive(t, a, key("esc"))
	if p.Temp != nil {
		t.Fatal("Esc did not clear the hit")
	}
}

// A failing § is a placeholder in the stream; the toast comes once (bridge reports once).
func TestErrorPlaceholderToastOnce(t *testing.T) {
	f := newFake()
	f.withStPO()
	inner := f.handlers["session_docs"]
	f.handlers["session_docs"] = func(d map[string]any, e func(any)) (any, error) {
		r, _ := inner(d, e)
		m := r.(map[string]any)
		if f.count("session_docs") == 1 {
			m["errors"] = []any{"§ 244: RisError: kaputt", "§ 245: RisError: kaputt"}
		}
		return m, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	n := 0
	for _, tt := range a.toasts {
		if tt.title == "Bestimmung nicht ladbar" {
			n++
			if tt.text != "§ 244: RisError: kaputt (+1 weitere)" {
				t.Fatalf("toast %q", tt.text)
			}
		}
	}
	if n != 1 {
		t.Fatalf("%d error toasts", n)
	}
}

func TestThemeToggleAndContrast(t *testing.T) {
	f := newFake()
	a := newTestApp(f, 100, 30)
	if !a.theme.Dark {
		t.Fatal("env dark")
	}
	a.envTheme = ""
	drive(t, a, key("ctrl+t"))
	if a.theme.Dark || f.last("set_setting")["value"] != "light" {
		t.Fatal("ctrl+t → light, remembered")
	}
	drive(t, a, tea.BackgroundColorMsg{})
	if a.theme.Dark {
		t.Fatal("stored choice must beat detection") // hello settings carry no theme; stored = last set
	}
	for _, th := range []Theme{DarkTheme, LightTheme} {
		for k, c := range th.Badges {
			if Contrast(th.BadgeFg, c) < 4.5 {
				t.Errorf("%s %s contrast %.2f", th.Name, k, Contrast(th.BadgeFg, c))
			}
		}
		for i := 1; i <= 4; i++ {
			if Contrast(th.HlFg, th.Hl[i]) < 7 {
				t.Errorf("%s hl-%d", th.Name, i)
			}
		}
		for name, pair := range map[string][2]string{"fg": {th.Fg, th.Bg}, "muted": {th.Muted, th.Bg},
			"muted/surface": {th.Muted, th.Surface}, "rz": {th.Rz, th.Bg}, "note": {th.Note, th.Bg},
			"accent-text": {th.AccentText, th.Surface}, "del": {th.DelFg, th.DelBg}, "add": {th.AddFg, th.AddBg},
			"error": {th.Error, th.Surface}, "select": {th.Fg, th.Select}} {
			if c := Contrast(pair[0], pair[1]); c < 4.5 {
				t.Errorf("%s %s contrast %.2f", th.Name, name, c)
			}
		}
	}
	if m, src := ResolveMode("", "", "0;15", "dark"); m != "light" || src != "COLORFGBG" {
		t.Fatal("COLORFGBG")
	}
	if m, _ := ResolveMode("light", "dark", "", ""); m != "light" {
		t.Fatal("env wins")
	}
	if m, src := ResolveMode("", "auto", "", "light"); m != "light" || src != "Terminal" {
		t.Fatal("detected")
	}
}

func TestSummaryPanelAndToggle(t *testing.T) {
	f := newFake()
	f.handlers["search"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"ok": true, "note": "4Ob144/24s", "query": map[string]any{"kind": "decision"},
			"open_hit": map[string]any{"doc_id": "JJT_1", "kind": "decision", "title": "OGH 4Ob144/24s", "court_app": "Justiz", "meta": map[string]any{}}}, nil
	}
	f.handlers["open_doc"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"kind": "doc", "summary": true, "doc": map[string]any{"doc_id": "JJT_1", "kind": "decision", "title": "OGH 4Ob144/24s",
			"blocks": []any{map[string]any{"style": "h2", "text": "Kopf"}, map[string]any{"style": "abs", "text": "Der Oberste Gerichtshof …"},
				map[string]any{"style": "h2", "text": "Spruch"}, map[string]any{"style": "abs", "text": "Zurückgewiesen."}},
			"hit": map[string]any{"doc_id": "JJT_1", "kind": "decision", "title": "OGH 4Ob144/24s", "court_app": "Justiz", "meta": map[string]any{}}}}, nil
	}
	f.handlers["summary"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"available": true, "sections": []any{map[string]any{"title": "Kurz", "text": "Prozessfinanzierer."},
			map[string]any{"title": "Normen", "items": []any{"§ 879 ABGB"}}}}, nil
	}
	for _, w := range []int{100, 110, 160} {
		a := newTestApp(f, w, 30)
		drive(t, a, key("/"))
		typeText(func(m tea.Msg) { drive(t, a, m) }, "4 Ob 144/24s")
		drive(t, a, key("enter"))
		s := screen(a)
		if !strings.Contains(s, "shrinkwrap.legal") || !strings.Contains(s, "• § 879 ABGB") || !strings.Contains(s, "Prozessfinanzierer.") {
			t.Fatalf("%d: summary missing\n%s", w, s)
		}
		if a.toc.N != 2 || (a.geom().tocW > 0 && !strings.Contains(s, "Gliederung")) {
			t.Fatalf("outline TOC: %d", a.toc.N)
		}
		drive(t, a, key("s"))
		if strings.Contains(screen(a), "shrinkwrap.legal") {
			t.Fatal("s did not hide")
		}
	}
}

func TestReferencesFollowQuery(t *testing.T) {
	f := newFake()
	f.withStPO()
	f.handlers["references"] = func(map[string]any, func(any)) (any, error) {
		return []any{map[string]any{"doc_id": "q:jud", "kind": "decision", "title": "Judikatur zu § 238 StPO",
			"subtitle": "Rechtssätze + Entscheidungen", "meta": map[string]any{"query": "jud zu 238 stpo"}, "badge_label": "Entsch."}}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("r"))
	if !strings.Contains(screen(a), "Verweise · § 238 StPO") {
		t.Fatal("refs overlay")
	}
	drive(t, a, key("enter"))
	if f.last("search")["text"] != "jud zu 238 stpo" {
		t.Fatalf("reference not searched: %v", f.last("search"))
	}
}

func TestBridgeDownMessage(t *testing.T) {
	f := newFake()
	f.handlers["hello"] = func(map[string]any, func(any)) (any, error) {
		return nil, fmt.Errorf("%w: ModuleNotFoundError: No module named 'ris_core'", rpc.ErrBridgeDown)
	}
	a := New(Options{Backend: f, NoStartSearch: true})
	a.tick = func(time.Duration, func(time.Time) tea.Msg) tea.Cmd { return nil }
	drive(t, a, tea.WindowSizeMsg{Width: 100, Height: 30})
	execCmd(a, a.Init(), 0)
	if !strings.Contains(screen(a), "Bridge nicht erreichbar") || !strings.Contains(a.status, "ris_core") {
		t.Fatalf("%s", screen(a))
	}
	_ = context.Background
}

// Strg+F over the whole law: hit types, context with the hit, Enter jumps, n/N walk through
// all hits (also unloaded §§), Esc ends the walk so n is "next §" again, Strg+F reopens.
func TestLawSearchWholeLawTypesAndNN(t *testing.T) {
	f := newFake()
	secs := f.withStPO()
	f.handlers["session_search"] = func(d map[string]any, emit func(any)) (any, error) {
		mk := func(kind string, i, block, s, e int, ex string, es, ee int) map[string]any {
			return map[string]any{"index": i, "doc_id": "NOR" + secs[i], "kind": kind, "block": block, "start": s, "end": e,
				"excerpt": ex, "excerpt_start": es, "excerpt_end": ee, "label": "§ " + secs[i],
				"entry": map[string]any{"section": "§ " + secs[i]}}
		}
		emit([]any{mk("section", 300, -1, 0, 0, "§ "+secs[300]+"  Hauptverhandlung", 0, 6),
			mk("heading", 10, -1, 0, 0, "§ "+secs[10]+"  Die Hauptverhandlung", 10, 26)})
		emit([]any{mk("text", 400, 2, 4, 10, "… Absatz 2 von der Hauptverhandlung …", 22, 38)})
		return map[string]any{"checked": 524, "total": 524, "matches": 3}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "hauptverhandlung")
	drive(t, a, key("enter"))
	s := screen(a)
	for _, want := range []string{"Im ganzen Gesetz suchen", " §  ", " Überschrift ", " Text ", "Die Hauptverhandlung", "3 Treffer im ganzen Gesetz"} {
		if !strings.Contains(s, want) {
			t.Fatalf("missing %q\n%s", want, s)
		}
	}
	if f.last("session_search")["start"] != "NOR238" {
		t.Fatal("search does not start at the reading position")
	}
	// the hit is highlighted inside the context
	ln := a.matchLine(a.top().(*lawNav).matches[2], 110)
	if !ln.a[strings.Index(string(ln.r), "Hauptverhandlung …")-0].Bold {
		t.Fatal("hit not highlighted in the context")
	}
	drive(t, a, key("enter")) // § hit (block -1) → start of the §
	assertSynced(t, a, secs[300])
	if !strings.Contains(screen(a), "Treffer 1/3") {
		t.Fatal("hit status missing")
	}
	drive(t, a, key("n"))
	assertSynced(t, a, secs[10])
	drive(t, a, key("n"))
	assertSynced(t, a, secs[400])
	if p := a.reader.CursorPart(); p.Temp == nil || p.Temp.Block != 2 {
		t.Fatal("text hit not marked")
	}
	drive(t, a, key("n")) // wraps
	assertSynced(t, a, secs[300])
	drive(t, a, key("N"))
	assertSynced(t, a, secs[400])
	drive(t, a, key("esc"))
	if a.hitsOn || strings.Contains(screen(a), "Treffer 3/3") {
		t.Fatal("Esc did not end the hit walk")
	}
	drive(t, a, key("n"))
	assertSynced(t, a, secs[401]) // n = next § again
	drive(t, a, key("ctrl+f"))
	if n := a.top().(*lawNav); len(n.matches) != 3 || n.in.String() != "hauptverhandlung" {
		t.Fatal("Strg+F does not reopen the last search")
	}
	if f.count("session_search") != 1 {
		t.Fatal("reopening searched again")
	}
}
