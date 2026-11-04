package ui

import (
	"fmt"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
)

func versions238() []any {
	mk := func(id, from string, to any, by string, cur bool) map[string]any {
		return map[string]any{"doc_id": id, "section": "§ 238", "valid_from": from, "valid_to": to,
			"kundmachung": "BGBl. Nr. 631/1975 zuletzt geändert durch " + by, "change": map[string]any{"label": by},
			"current": cur, "label": from + " " + by,
			"hit": map[string]any{"doc_id": id, "kind": "norm", "title": "StPO", "section": "§ 238", "abbr": "StPO", "date": from, "meta": map[string]any{}}}
	}
	return []any{mk("V1", "2008-01-01", "2014-12-31", "BGBl. I Nr. 19/2004", false),
		mk("V2", "2015-01-01", "2020-12-31", "BGBl. I Nr. 71/2014", false),
		mk("V3", "2021-01-01", nil, "BGBl. I Nr. 20/2020", true)}
}

func withHistory(f *fake) {
	f.handlers["references"] = func(map[string]any, func(any)) (any, error) {
		return []any{
			map[string]any{"doc_id": "q:bgbl", "kind": "bgbl", "title": "geändert durch BGBl. I Nr. 20/2020", "subtitle": "in Kraft 01.01.2021",
				"meta": map[string]any{"query": "bgbl i 20/2020"}, "badge_label": "BGBl"},
			map[string]any{"doc_id": "hist:NOR238", "kind": "norm", "title": "Fassungen dieses §", "subtitle": "aufklappen",
				"meta": map[string]any{"history": "NOR238"}, "badge_label": "Fassung"},
		}, nil
	}
	f.handlers["norm_history"] = func(map[string]any, func(any)) (any, error) { return versions238(), nil }
	f.handlers["norm_version"] = func(d map[string]any, _ func(any)) (any, error) {
		h := d["hit"].(map[string]any)
		doc := stpoDoc("238")
		doc["doc_id"] = h["doc_id"]
		doc["title"] = "§ 238 StPO · Fassung " + fmt.Sprint(h["date"])
		return doc, nil
	}
	f.handlers["norm_diff"] = func(d map[string]any, _ func(any)) (any, error) {
		return map[string]any{"doc_id": "diff", "kind": "norm", "title": d["title"],
			"blocks": []any{map[string]any{"style": "abs", "text": "Die Frist beträgt zwei vier Wochen."}},
			"diff": map[string]any{"added": 1, "removed": 1, "a": d["a"], "b": d["b"],
				"marks": []any{map[string]any{"block": 0, "start": 17, "end": 21, "op": "-"}, map[string]any{"block": 0, "start": 22, "end": 26, "op": "+"}}}}, nil
	}
}

func TestReferencesShowChangeAndExpandHistory(t *testing.T) {
	f := newFake()
	f.withStPO()
	withHistory(f)
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("r"))
	s := screen(a)
	if !strings.Contains(s, "geändert durch BGBl. I Nr. 20/2020") || !strings.Contains(s, "Fassungen dieses §") {
		t.Fatalf("refs:\n%s", s)
	}
	drive(t, a, key("down"), key("enter")) // expand
	r := a.top().(*resultsOverlay)
	if len(r.items) != 5 || !strings.Contains(screen(a), "↳ 2021-01-01 BGBl. I Nr. 20/2020") {
		t.Fatalf("not expanded: %d\n%s", len(r.items), screen(a))
	}
	if r.list.Cursor != 2 {
		t.Fatalf("cursor after expand %d", r.list.Cursor)
	}
	drive(t, a, key("down"), key("enter")) // V2
	if !strings.Contains(a.HeaderText(), "Fassung 2015-01-01") || !strings.Contains(screen(a), "Fassung 01.01.2015 – 31.12.2020 ") ||
		strings.Contains(strings.Split(screen(a), "\n")[0], "(geltend)") {
		t.Fatalf("version header: %q", strings.Split(screen(a), "\n")[0])
	}
	drive(t, a, key("esc"))
	if a.session == nil || curSection(a) != "§ 238" {
		t.Fatal("Esc did not return to the law")
	}
	// BGBl entry → quick search for the BGBl
	drive(t, a, key("r"), key("enter"))
	if f.last("search")["text"] != "bgbl i 20/2020" {
		t.Fatalf("BGBl jump: %v", f.last("search"))
	}
}

func TestFassungenBrowseAndDiff(t *testing.T) {
	f := newFake()
	f.withStPO()
	withHistory(f)
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("f"))
	r := a.top().(*resultsOverlay)
	if r.purpose != "versions" || r.list.Cursor != 0 || !strings.Contains(screen(a), "Fassungen · § 238 StPO · 3") {
		t.Fatalf("versions overlay\n%s", screen(a))
	}
	drive(t, a, key("enter")) // current V3
	if !strings.Contains(screen(a), "(geltend)") {
		t.Fatal("current not marked")
	}
	drive(t, a, key("<"))
	if !strings.Contains(a.HeaderText(), "2015-01-01") {
		t.Fatalf("< older: %q", a.HeaderText())
	}
	drive(t, a, key("<"), key("<"))
	if !strings.Contains(a.HeaderText(), "2008-01-01") {
		t.Fatal("oldest")
	}
	drive(t, a, key("f"), key("down"), key("d")) // diff V1 → V2
	if f.last("norm_diff")["a"] != "V1" || f.last("norm_diff")["b"] != "V2" {
		t.Fatalf("diff ids %v", f.last("norm_diff"))
	}
	if !strings.Contains(screen(a), "Diff +1 −1") {
		t.Fatal("diff badge")
	}
	// colours: deleted struck through, added underlined
	p := a.reader.Parts[0]
	ln := a.reader.lineText(a.theme, a.reader.lines[0], false, Pos{}, Pos{}, false)
	if !ln.a[17].Strike || ln.a[17].Bg != a.theme.DelBg || !ln.a[22].Underline || ln.a[22].Bg != a.theme.AddBg || p.Doc.Diff == nil {
		t.Fatalf("diff styling %+v %+v", ln.a[17], ln.a[22])
	}
	drive(t, a, key(">")) // next diff V2 → V3
	if f.last("norm_diff")["a"] != "V2" || f.last("norm_diff")["b"] != "V3" {
		t.Fatalf("> diff ids %v", f.last("norm_diff"))
	}
	drive(t, a, key("f"), key("down"), key("down"), key("c")) // V1 vs current
	if f.last("norm_diff")["a"] != "V1" || f.last("norm_diff")["b"] != "V3" {
		t.Fatalf("c diff ids %v", f.last("norm_diff"))
	}
}

func TestLawAtDate(t *testing.T) {
	f := newFake()
	f.withStPO()
	f.handlers["law_at"] = func(d map[string]any, e func(any)) (any, error) {
		if d["date"] != "2015-01-01" || d["section"] != "§ 238" {
			return nil, fmt.Errorf("bad %v", d)
		}
		r, _ := f.handlers["session_open"](map[string]any{"focus": map[string]any{"section": "§ 238"}}, e)
		m := r.(map[string]any)
		sess := map[string]any{}
		for k, v := range m["session"].(map[string]any) {
			sess[k] = v
		}
		sess["key"] = "10002326@2015-01-01"
		sess["info"] = map[string]any{"fassung": "2015-01-01"}
		m["session"] = sess
		return m, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("D"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "1.1.2015")
	drive(t, a, key("enter"))
	if a.fassung != "2015-01-01" || !strings.Contains(strings.Split(screen(a), "\n")[0], "Fassung vom 01.01.2015") {
		t.Fatalf("header: %q", strings.Split(screen(a), "\n")[0])
	}
	n := f.count("record_position")
	drive(t, a, key("n"))
	if f.count("record_position") != n {
		t.Fatal("historic reading must not overwrite the reading position")
	}
	if iso, ok := ParseDate("31.12.2024"); !ok || iso != "2024-12-31" {
		t.Fatal(iso)
	}
	if _, ok := ParseDate("31.13.2024"); ok {
		t.Fatal("invalid date accepted")
	}
}

func TestJudikaturPanelStreams(t *testing.T) {
	f := newFake()
	f.withStPO()
	dec := func(id, date, gz string) map[string]any {
		return map[string]any{"doc_id": id, "kind": "decision", "title": "OGH " + gz, "gz": gz, "date": date, "badge_label": "Entsch.", "meta": map[string]any{}}
	}
	f.handlers["judikatur"] = func(d map[string]any, emit func(any)) (any, error) {
		emit(map[string]any{"app": "Justiz", "hits": []any{dec("J1", "2020-01-01", "1 Ob 1/20a"), dec("J2", "2024-05-05", "2 Ob 2/24b")}})
		emit(map[string]any{"app": "Vfgh", "hits": []any{dec("F1", "2023-03-03", "G 1/23")}})
		return map[string]any{"norm": "StPO §238", "hits": []any{}}, nil
	}
	f.handlers["open_doc"] = func(d map[string]any, _ func(any)) (any, error) {
		return map[string]any{"kind": "doc", "doc": map[string]any{"doc_id": "J2", "kind": "decision", "title": "OGH 2 Ob 2/24b",
			"blocks": []any{map[string]any{"style": "abs", "text": "Text"}}}}, nil
	}
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	drive(t, a, key("J"))
	r := a.top().(*resultsOverlay)
	if len(r.items) != 3 || rpcDate(r, 0) != "2024-05-05" || rpcDate(r, 2) != "2020-01-01" {
		t.Fatalf("not sorted newest first: %v %v", rpcDate(r, 0), rpcDate(r, 2))
	}
	if !strings.Contains(screen(a), "Judikatur zu § 238 StPO · 3") {
		t.Fatal(screen(a))
	}
	drive(t, a, key("enter"))
	if a.single == nil || a.single.DocID != "J2" {
		t.Fatal("decision not opened")
	}
}

func rpcDate(r *resultsOverlay, i int) string {
	if d := r.items[r.shown[i]].hit.Date; d != nil {
		return *d
	}
	return ""
}

func TestWatchlistToggleStartCheckAndDiff(t *testing.T) {
	f := newFake()
	f.withStPO()
	withHistory(f)
	old, nw := "NOR238", "NOR238NEU"
	watch := map[string]any{"id": 1, "kind": "norm", "gesetzesnummer": "10002326", "section": "§ 238", "label": "§ 238 StPO",
		"changed": true, "old_doc_id": old, "new_doc_id": nw, "detail": "geändert durch BGBl. I Nr. 5/2027 (in Kraft 01.01.2027)"}
	f.handlers["watch_check"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"list": []any{watch}, "changed": 1}, nil
	}
	f.handlers["watch_list"] = func(map[string]any, func(any)) (any, error) { return []any{watch}, nil }
	f.handlers["watch_seen"] = func(map[string]any, func(any)) (any, error) {
		w := map[string]any{}
		for k, v := range watch {
			w[k] = v
		}
		w["changed"] = false
		return []any{w}, nil
	}
	toggled := false
	f.handlers["watch_toggle"] = func(d map[string]any, _ func(any)) (any, error) {
		toggled = !toggled
		return map[string]any{"watching": toggled, "label": "§ 240 StPO", "list": []any{watch}}, nil
	}
	a := newTestApp(f, 120, 36) // Init → hello → watch_check
	if a.watchChanged != 1 || !strings.Contains(strings.Split(screen(a), "\n")[0], "● 1 geändert") {
		t.Fatalf("start check badge missing: %q", strings.Split(screen(a), "\n")[0])
	}
	if !strings.Contains(screen(a), "1 beobachtete Bestimmung(en) geändert") {
		t.Fatal("start toast")
	}
	openStPO(t, f, a, "240")
	drive(t, a, key("W"))
	if f.last("watch_toggle")["doc_id"] != "NOR240" || !strings.Contains(screen(a), "§ 240 StPO wird beobachtet") {
		t.Fatal("W")
	}
	drive(t, a, key("ctrl+w"))
	if !strings.Contains(screen(a), "Watchlist · 1 geändert seit letztem Besuch") || !strings.Contains(screen(a), "BGBl. I Nr. 5/2027") {
		t.Fatalf("overview\n%s", screen(a))
	}
	drive(t, a, key("enter"))
	if f.last("norm_diff")["a"] != old || f.last("norm_diff")["b"] != nw || f.count("watch_seen") != 1 {
		t.Fatalf("enter → diff old→new + seen: %v", f.last("norm_diff"))
	}
	if a.watchChanged != 0 {
		t.Fatal("badge not cleared after seen")
	}
}

func TestCitationToClipboard(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	a.reader.CursorPart().Doc.Citation = "§ 238 StPO idF BGBl I 2020/20"
	_, cmd := a.Update(key("y"))
	found := false
	for _, m := range flatten(cmd) {
		if fmt.Sprintf("%T", m) == "tea.setClipboardMsg" && fmt.Sprint(m) == "§ 238 StPO idF BGBl I 2020/20" {
			found = true
		}
	}
	if !found || !strings.Contains(screen(a), "Zitat kopiert: § 238 StPO idF BGBl I 2020/20") {
		t.Fatal("citation not copied")
	}
}

func flatten(cmd tea.Cmd) []tea.Msg {
	if cmd == nil {
		return nil
	}
	m := cmd()
	if b, ok := m.(tea.BatchMsg); ok {
		var out []tea.Msg
		for _, c := range b {
			out = append(out, flatten(c)...)
		}
		return out
	}
	return []tea.Msg{m}
}

func TestVersionSpanRule(t *testing.T) {
	to := "2026-12-31"
	cases := []struct {
		v    rpcVersion
		want string
	}{
		{rpcVersion{ValidFrom: "2026-07-30", ValidTo: &to, Current: true}, "30.07.2026 – 31.12.2026"},
		{rpcVersion{ValidFrom: "2027-01-01", Future: true}, "ab 01.01.2027"},
		{rpcVersion{ValidFrom: "1992-07-01", Current: true}, "01.07.1992 – heute"},
		{rpcVersion{ValidFrom: "2027-01-01", Future: true, Span: "ab 01.01.2027"}, "ab 01.01.2027"},
	}
	for _, c := range cases {
		if got := versionSpan(c.v); got != c.want {
			t.Errorf("%+v: %q want %q", c.v, got, c.want)
		}
	}
}

type rpcVersion = rpc.Version

// § 879 ABGB has a single version in the RIS: d must say so (no silent nothing) –
// in the text, in the f overlay and on the "Fassungen dieses §" reference.
func TestDiffWithoutEarlierVersionShowsHint(t *testing.T) {
	f := newFake()
	f.withStPO()
	withHistory(f)
	f.handlers["norm_history"] = func(map[string]any, func(any)) (any, error) {
		return []any{map[string]any{"doc_id": "NOR238", "section": "§ 238", "valid_from": "1992-07-01", "valid_to": nil,
			"current": true, "label": "01.07.1992 – heute  geändert durch BGBl. Nr. 275/1992  (geltend)",
			"span": "01.07.1992 – heute", "hit": map[string]any{"doc_id": "NOR238", "kind": "norm", "section": "§ 238", "meta": map[string]any{}}}}, nil
	}
	want := "Keine frühere Fassung im RIS – § 238 gilt in dieser Fassung seit 01.07.1992"
	check := func(where string) {
		t.Helper()
		if !strings.Contains(a_toasts(lastApp), want) || f.count("norm_diff") != 0 {
			t.Fatalf("%s: no hint (toasts %v)", where, lastApp.toasts)
		}
		lastApp.toasts = nil
	}
	a := newTestApp(f, 120, 36)
	lastApp = a
	openStPO(t, f, a, "238")
	a.toasts = nil
	drive(t, a, key("d"))
	check("text")
	drive(t, a, key("f"), key("d"))
	check("f overlay")
	drive(t, a, key("esc"), key("r"), key("down"), key("d"))
	check("reference")
	drive(t, a, key("r"), key("down"), key("enter"), key("down"), key("d"))
	check("expanded version")

	// with an earlier version d in the text diffs the § against it
	withHistory(f)
	drive(t, a, key("esc"))
	openStPO(t, f, a, "238")
	f.handlers["norm_history"] = func(map[string]any, func(any)) (any, error) {
		vs := versions238()
		vs[2].(map[string]any)["doc_id"] = "NOR238"
		return vs, nil
	}
	drive(t, a, key("d"))
	if f.last("norm_diff")["a"] != "V2" || f.last("norm_diff")["b"] != "NOR238" {
		t.Fatalf("d in text: %v", f.last("norm_diff"))
	}
}

var lastApp *App

func a_toasts(a *App) string { // toast texts joined
	var out []string
	for _, t := range a.toasts {
		out = append(out, t.text)
	}
	return strings.Join(out, " | ")
}

func TestWatchRefusedInHistoricView(t *testing.T) {
	f := newFake()
	f.withStPO()
	a := newTestApp(f, 120, 36)
	openStPO(t, f, a, "238")
	a.fassung = "2015-01-01"
	drive(t, a, key("W"))
	if f.count("watch_toggle") != 0 || !strings.Contains(a_toasts(a), "nur in der geltenden Fassung") {
		t.Fatal("W in a historic view must not watch the old version")
	}
}
