package ui

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
)

// Strg+F in every document type: real documents (tests/fixtures/docs) and the bridge's own
// answers for them (tests/fixtures/docs/hits, kept up to date by pytest test_doc_search.py).

var fixDir = filepath.Join("..", "..", "..", "..", "tests", "fixtures", "docs")

type docFixture struct {
	Kind    string           `json:"kind"`
	Query   string           `json:"query"`
	Doc     map[string]any   `json:"doc"`
	Law     map[string]any   `json:"law"`
	Entries []map[string]any `json:"entries"`
	Docs    []struct {
		Index int            `json:"index"`
		Doc   map[string]any `json:"doc"`
	} `json:"docs"`
}

type recording struct {
	Query string           `json:"query"`
	Hits  []map[string]any `json:"hits"`
}

func readJSON(t *testing.T, path string, v any) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("fixture missing: %v", err)
	}
	if err := json.Unmarshal(b, v); err != nil {
		t.Fatal(err)
	}
}

// withDocFixture installs a fake bridge that opens the fixture and answers the recorded hits.
func withDocFixture(t *testing.T, f *fake, name string) (docFixture, recording) {
	var fx docFixture
	var rec recording
	readJSON(t, filepath.Join(fixDir, name+".json"), &fx)
	readJSON(t, filepath.Join(fixDir, "hits", name+".json"), &rec)
	emitHits := func(d map[string]any, emit func(any)) (any, error) {
		if d["text"] != rec.Query {
			return nil, fmt.Errorf("unexpected query %v", d["text"])
		}
		hits := make([]any, len(rec.Hits))
		for i, h := range rec.Hits {
			hits[i] = h
		}
		emit(hits)
		return map[string]any{"checked": len(fx.Entries), "total": len(fx.Entries), "matches": len(hits)}, nil
	}
	if fx.Kind == "doc" {
		hit := fx.Doc["hit"]
		f.handlers["search"] = func(map[string]any, func(any)) (any, error) {
			return map[string]any{"ok": true, "note": name, "query": map[string]any{"kind": "decision"}, "open_hit": hit}, nil
		}
		f.handlers["open_doc"] = func(map[string]any, func(any)) (any, error) {
			return map[string]any{"kind": "doc", "doc": fx.Doc}, nil
		}
		f.handlers["summary"] = func(map[string]any, func(any)) (any, error) { return map[string]any{"available": false}, nil }
		f.handlers["doc_search"] = emitHits
		return fx, rec
	}
	law := map[string]any{"gesetzesnummer": fx.Law["gesetzesnummer"], "abbr": fx.Law["abbr"], "title": fx.Law["title"],
		"label": fx.Law["abbr"], "source": strings.Split(fx.Law["gesetzesnummer"].(string), ":")[0]}
	var entries []any
	for _, e := range fx.Entries {
		lab := fmt.Sprint(e["section"])
		if h, ok := e["heading"].(string); ok && h != "" {
			lab += "  " + h
		}
		e2 := map[string]any{}
		for k, v := range e {
			e2[k] = v
		}
		e2["label"] = lab
		entries = append(entries, e2)
	}
	session := map[string]any{"key": fx.Law["gesetzesnummer"], "law": law, "complete": true, "info": map[string]any{}, "entries": entries}
	doc := func(i int) map[string]any { // like the pytest session: §§ outside the fixture = their heading
		for _, d := range fx.Docs {
			if d.Index == i {
				return d.Doc
			}
		}
		e := fx.Entries[i]
		return map[string]any{"doc_id": e["doc_id"], "kind": "norm", "title": e["section"],
			"blocks": []any{map[string]any{"style": "h2", "text": e["section"]}}}
	}
	docs := func(idxs []int) []any {
		var out []any
		for _, i := range idxs {
			if i >= 0 && i < len(fx.Entries) {
				out = append(out, map[string]any{"index": i, "doc": doc(i)})
			}
		}
		return out
	}
	start := fx.Docs[0].Index
	f.handlers["search"] = func(map[string]any, func(any)) (any, error) {
		return map[string]any{"ok": true, "note": name, "query": map[string]any{"kind": "law"}, "law": law}, nil
	}
	f.handlers["session_open"] = func(map[string]any, func(any)) (any, error) {
		var w []int
		for i := max(0, start-1); i < min(len(fx.Entries), start+batch); i++ {
			w = append(w, i)
		}
		return map[string]any{"session": session, "index": start, "docs": docs(w), "errors": []any{}}, nil
	}
	f.handlers["session_docs"] = func(d map[string]any, _ func(any)) (any, error) {
		var idxs []int
		for _, v := range d["indices"].([]any) {
			idxs = append(idxs, int(v.(float64)))
		}
		return map[string]any{"docs": docs(idxs), "errors": []any{}}, nil
	}
	f.handlers["session_search"] = emitHits
	return fx, rec
}

func hitPosOf(h map[string]any) hitPos {
	return hitPos{int(h["index"].(float64)), int(h["block"].(float64)), 1, int(h["start"].(float64))}
}

func TestFindInEveryDocumentType(t *testing.T) {
	names := []string{"ogh_text", "ogh_rs", "vfgh", "vwgh", "bvwg", "bfg", "eugh", "bgbl_auth", "bgbl_pdf",
		"findok_estr", "rv", "eu_dsgvo"}
	for _, name := range names {
		t.Run(name, func(t *testing.T) {
			f := newFake()
			fx, rec := withDocFixture(t, f, name)
			a := newTestApp(f, 120, 36)
			drive(t, a, key("/"))
			typeText(func(m tea.Msg) { drive(t, a, m) }, "x")
			drive(t, a, key("enter"))
			if a.reader.CursorPart() == nil {
				t.Fatalf("not opened:\n%s", screen(a))
			}
			from := a.cursorHitPos()
			sorted := append([]map[string]any(nil), rec.Hits...)
			sort.SliceStable(sorted, func(i, j int) bool { return hitPosOf(sorted[i]).less(hitPosOf(sorted[j])) })
			want := 0
			for i, h := range sorted {
				if from.less(hitPosOf(h)) {
					want = i
					break
				}
			}
			drive(t, a, key("ctrl+f"))
			if fb := a.find(); fb == nil || (fx.Kind == "doc") != (fb.docID != "") {
				t.Fatalf("find bar for a %s", fx.Kind)
			}
			typeText(func(m tea.Msg) { drive(t, a, m) }, rec.Query)
			drive(t, a, key("enter"))
			fb := a.find()
			check := func(i int) {
				t.Helper()
				h := sorted[i]
				if got := fb.Counter(); got != fmt.Sprintf("%d/%d", i+1, len(sorted)) {
					t.Fatalf("hit %d: counter %s", i, got)
				}
				p := hitPosOf(h)
				part, block, off := a.reader.CursorBlock()
				cp := a.reader.CursorPart()
				if p.index >= 0 {
					if cp.Index != p.index || a.TOCCurrent() != p.index || a.toc.Cursor != p.index {
						t.Fatalf("hit %d: cursor/TOC in %d/%d, want %d", i, cp.Index, a.TOCCurrent(), p.index)
					}
				}
				if p.block >= 0 && (block != p.block || off != p.off) {
					t.Fatalf("hit %d: cursor at block %d off %d (part %d), want %d/%d", i, block, off, part, p.block, p.off)
				}
				if p.block >= 0 && (cp.Temp == nil || cp.Temp.Block != p.block) {
					t.Fatalf("hit %d not marked", i)
				}
				if p.index < 0 { // single document: the outline follows the cursor
					if cur := a.outlineCurrent(); cur >= 0 && (a.TOCCurrent() != cur || a.toc.Cursor != cur) {
						t.Fatalf("outline TOC %d/%d, want %d", a.TOCCurrent(), a.toc.Cursor, cur)
					}
				}
				head := strings.Split(screen(a), "\n")[0]
				if !strings.Contains(head, "Treffer "+fb.Counter()) || !strings.Contains(head, truncate(cp.Doc.Title, 20)[:3]) {
					t.Fatalf("header: %q", head)
				}
			}
			check(want)
			if !strings.Contains(footer(a), "n/p Treffer") {
				t.Fatal("footer")
			}
			drive(t, a, key("n"))
			check((want + 1) % len(sorted))
			drive(t, a, key("p"))
			check(want)
			drive(t, a, key("p"))
			check((want - 1 + len(sorted)) % len(sorted))
			// the type column comes from the bridge (§, Art., Rz, Rn, Gliederung, Überschrift, Text)
			if kl := fb.matches[fb.order[fb.cur]].KindLabel; kl == "" || !strings.Contains(fb.View(a), kl) {
				t.Fatalf("kind label %q missing", kl)
			}
			before := a.reader.Cursor
			drive(t, a, key("esc"))
			if a.find() != nil || a.reader.Cursor != before || !strings.Contains(footer(a), "n/p §") {
				t.Fatal("Esc: bar closed, cursor kept, n/p back to §")
			}
			if fx.Kind == "session" {
				idx := a.reader.CursorPart().Index
				drive(t, a, key("n"))
				if a.reader.CursorPart().Index != idx+1 && idx+1 < len(fx.Entries) {
					t.Fatalf("n after Esc: %d → %d", idx, a.reader.CursorPart().Index)
				}
			}
		})
	}
}

// Single documents: the hint says "Dokument", the bar is titled "Im ganzen Dokument suchen".
func TestFindSingleDocumentWording(t *testing.T) {
	f := newFake()
	_, rec := withDocFixture(t, f, "bfg")
	a := newTestApp(f, 120, 36)
	drive(t, a, key("/"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, "x")
	drive(t, a, key("enter"))
	a.reader.Edge(1) // cursor at the end: next hit wraps
	drive(t, a, key("ctrl+f"))
	typeText(func(m tea.Msg) { drive(t, a, m) }, rec.Query)
	drive(t, a, key("enter"))
	if !strings.Contains(screen(a), "Im ganzen Dokument suchen") || !strings.Contains(a_toasts(a), "Ende des Dokuments erreicht – weiter am Anfang") {
		t.Fatalf("wording:\n%s\n%s", screen(a), a_toasts(a))
	}
	if a.find().Counter() != fmt.Sprintf("1/%d", len(rec.Hits)) {
		t.Fatal(a.find().Counter())
	}
}
