package ui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// findBar is Strg+F: a search bar docked above the footer (the reader stays visible and
// follows every jump), searching the whole law in the bridge.
//
//   - Enter with a new query: search, then jump to the first hit *after the cursor*
//     (wrap-around to the start of the law with a hint).
//   - While hits exist ("3/17"): n / ↓ / Enter = next hit, p / ↑ / Shift+Enter = previous;
//     cursor, TOC and header follow. Typing anything else edits the query again.
//   - Esc ends the search; the cursor stays on the hit and n/p are "next/previous §" again.
type findBar struct {
	in       Input
	matches  []rpc.SearchMatch // in arrival order
	order    []int             // indices into matches, sorted by position in the law
	cur      int               // position in order (-1: none yet)
	editing  bool              // typing goes to the field; false: n/p navigate
	searched string
	busy     bool
	status   string
	cancel   context.CancelFunc
	key      string
	label    string
	total    int // entries of the law
	first    int // TOC index the search started at
	progress int // entries searched (in search order)
	pending  bool
	from     hitPos // cursor position when the search started
	docID    string // single document (decision, BGBl, …); "" = law/session
}

// findKey: what Strg+F searches – the open session (law, Findok-Richtlinie, RV, EU act) or the
// single document in the reader.
func (a *App) findKey() (string, string) {
	if a.session != nil {
		return a.session.Key, a.session.Law.Label
	}
	if a.single != nil {
		return "doc:" + a.single.DocID, truncate(a.single.Title, 40)
	}
	return "", ""
}

func (a *App) singleID() string {
	if a.session == nil && a.single != nil {
		return a.single.DocID
	}
	return ""
}

// hitPos orders hits by position; side-by-side: in one row the old version (left, side 0)
// comes before the new one (side 1, where the cursor is).
type hitPos struct{ index, block, side, off int }

func (p hitPos) less(o hitPos) bool {
	if p.index != o.index {
		return p.index < o.index
	}
	if p.block != o.block {
		return p.block < o.block
	}
	if p.side != o.side {
		return p.side < o.side
	}
	return p.off < o.off
}

func posOf(m rpc.SearchMatch) hitPos {
	side := 1
	if m.Side == "old" {
		side = 0
	}
	return hitPos{m.Index, m.Block, side, m.Start}
}

func (f *findBar) Name() string { return "find" }
func (f *findBar) Busy() bool   { return f.busy }

// Dock: rows the bar takes above the footer (the main area shrinks by that much).
func (f *findBar) Dock(a *App) int {
	return 5 + f.listRows(a) // border 2 · field · status · rows · hints
}

func (f *findBar) listRows(a *App) int {
	if a.h >= 30 {
		return 4
	}
	return 2
}

// Active: hits exist and the counter is shown → n/p walk through hits.
func (f *findBar) Active() bool { return !f.editing && len(f.order) > 0 && f.cur >= 0 }

func (f *findBar) stop() {
	if f.cancel != nil {
		f.cancel()
		f.cancel = nil
	}
}

func (a *App) find() *findBar {
	if f, ok := a.top().(*findBar); ok {
		return f
	}
	return nil
}

func (a *App) openFind() tea.Cmd {
	key, label := a.findKey()
	if key == "" {
		return a.toastCmd("", "Zuerst ein Dokument öffnen", "warning")
	}
	if f := a.lastFind; f != nil && f.key == key {
		f.editing = true // reopen with the last query; Enter jumps on from the cursor
		a.push(f)
		return nil
	}
	what := "im ganzen Gesetz"
	if a.session == nil {
		what = "im ganzen Dokument"
	} else if a.session.Law.Source != "ris" {
		what = "im ganzen Dokument (alle Teile)"
	}
	f := &findBar{in: NewInput("Suchtext + Enter: Bezeichnung (§, Art., Rz, Rn), Überschrift oder Text "+what, ""),
		editing: true, cur: -1, key: key, label: label, docID: a.singleID()}
	a.lastFind = f
	a.push(f)
	return nil
}

func (a *App) cursorHitPos() hitPos {
	_, block, off := a.reader.CursorBlock()
	idx := -1
	if p := a.reader.CursorPart(); p != nil {
		idx = p.Index
	}
	return hitPos{idx, block, 1, off}
}

func (f *findBar) resort() {
	var curID *rpc.SearchMatch
	if f.cur >= 0 && f.cur < len(f.order) {
		curID = &f.matches[f.order[f.cur]]
	}
	f.order = f.order[:0]
	for i := range f.matches {
		f.order = append(f.order, i)
	}
	sort.SliceStable(f.order, func(i, j int) bool {
		return posOf(f.matches[f.order[i]]).less(posOf(f.matches[f.order[j]]))
	})
	if curID != nil {
		for i, k := range f.order {
			if &f.matches[k] == curID {
				f.cur = i
			}
		}
	}
}

// searched reports whether entry idx is covered by the search so far (order starts at first).
func (f *findBar) covered(idx int) bool {
	if !f.busy || f.total == 0 {
		return true
	}
	return ((idx-f.first)%f.total+f.total)%f.total < f.progress
}

// tryFirstJump: the first hit after the cursor, once no closer hit can still arrive.
func (f *findBar) tryFirstJump(a *App) tea.Cmd {
	if !f.pending {
		return nil
	}
	for i, k := range f.order {
		m := f.matches[k]
		if f.from.less(posOf(m)) {
			// a hit in a § between the cursor and m could still come in
			if !f.covered(m.Index) {
				return nil
			}
			f.pending = false
			return a.gotoFind(i, "")
		}
	}
	if f.busy {
		return nil
	}
	f.pending = false
	if len(f.order) == 0 {
		return nil
	}
	return a.gotoFind(0, a.endHint())
}

func (f *findBar) search(a *App) tea.Cmd {
	f.stop()
	text := strings.TrimSpace(f.in.String())
	if text == "" {
		return nil
	}
	f.searched, f.editing = f.in.String(), false
	f.matches, f.order, f.cur = nil, nil, -1
	f.busy, f.pending, f.progress, f.status = true, true, 0, "sucht …"
	f.from = a.cursorHitPos()
	f.first = max(0, f.from.index)
	if a.session != nil {
		f.total = len(a.session.Entries)
	}
	start := ""
	if p := a.reader.CursorPart(); p != nil {
		start = p.Doc.DocID
	}
	ctx, cancel := context.WithCancel(context.Background())
	f.cancel = cancel
	op, data := "session_search", map[string]any{"key": f.key, "start": start, "text": text}
	if f.docID != "" {
		f.total = 0 // the whole document is searched at once
		op, data = "doc_search", map[string]any{"doc_id": f.docID, "text": text}
	}
	return tea.Batch(a.startSpin(), a.stream(ctx, op, data,
		func(a *App, raw json.RawMessage) tea.Cmd {
			var ms []rpc.SearchMatch
			if json.Unmarshal(raw, &ms) == nil {
				f.matches = append(f.matches, ms...)
				f.resort()
				return f.tryFirstJump(a)
			}
			var pr struct{ Progress, Total int }
			if json.Unmarshal(raw, &pr) == nil && pr.Total > 0 {
				f.progress, f.total = pr.Progress, pr.Total
				f.status = fmt.Sprintf("durchsucht %d/%d Bestimmungen …", pr.Progress, pr.Total)
				return f.tryFirstJump(a)
			}
			return nil
		},
		typed(func(a *App, d rpc.SearchDone, err error) tea.Cmd {
			f.busy = false
			if err != nil {
				if !errors.Is(err, context.Canceled) {
					f.status = "Fehler: " + errText(err)
				}
				return nil
			}
			f.status = fmt.Sprintf("im ganzen Gesetz (%d Bestimmungen)", d.Checked)
			if f.docID != "" {
				f.status = "im ganzen Dokument"
			} else if a.session != nil && a.session.Law.Source != "ris" {
				f.status = fmt.Sprintf("im ganzen Dokument (%d Teile)", d.Checked)
			}
			if d.Limited {
				f.status += " · nur die ersten 250"
			}
			if d.Failures > 0 {
				f.status += fmt.Sprintf(" · %d nicht ladbar", d.Failures)
			}
			if len(f.matches) == 0 {
				f.status = "Keine Treffer im Gesetz"
				if a.wrapWord() != "des Gesetzes" {
					f.status = "Keine Treffer im Dokument"
				}
				f.editing = true
			}
			return f.tryFirstJump(a)
		})))
}

// gotoFind jumps to hit i (position in law order); cursor, TOC, header follow.
func (a *App) gotoFind(i int, hint string) tea.Cmd {
	f := a.lastFind
	if f == nil || len(f.order) == 0 {
		return nil
	}
	i = ((i % len(f.order)) + len(f.order)) % len(f.order)
	f.cur = i
	m := f.matches[f.order[i]]
	a.reader.ClearTemp()
	var cmd tea.Cmd
	if m.Index < 0 { // single document: part 0
		if len(a.reader.Parts) > 0 && m.Block >= 0 {
			if m.Side == "old" && a.reader.Side != nil {
				// side-by-side: a hit in the old version – highlighted left, cursor on its row
				a.reader.Side.Temp = &TempMark{m.Block, m.Start, m.End}
				a.reader.GotoBlock(0, m.Block, 0)
			} else {
				a.reader.Parts[0].Temp = &TempMark{m.Block, m.Start, m.End}
				a.reader.GotoBlock(0, m.Block, m.Start)
			}
		}
		a.focus = "reader"
		cmd = a.afterMove()
	} else if m.Block < 0 {
		cmd = a.jumpTo(m.Index, -1, 0, nil)
	} else {
		cmd = a.jumpTo(m.Index, m.Block, m.Start, &TempMark{m.Block, m.Start, m.End})
	}
	if hint != "" {
		return tea.Batch(cmd, a.toastCmd("", hint, "info"))
	}
	return cmd
}

func (a *App) stepFind(d int) tea.Cmd {
	f := a.lastFind
	if f == nil || len(f.order) == 0 {
		return nil
	}
	if f.cur < 0 {
		f.pending = false
		pos := a.cursorHitPos()
		for i, k := range f.order {
			if pos.less(posOf(f.matches[k])) {
				if d < 0 {
					return a.gotoFind(i-1, "")
				}
				return a.gotoFind(i, "")
			}
		}
		return a.gotoFind(0, a.endHint())
	}
	next := f.cur + d
	switch {
	case next >= len(f.order):
		return a.gotoFind(0, a.endHint())
	case next < 0:
		return a.gotoFind(len(f.order)-1, a.startHint())
	}
	return a.gotoFind(next, "")
}

// endFind: Esc – the hit walk ends, the cursor stays where it is.
func (a *App) endFind(f *findBar) {
	f.stop()
	f.busy, f.pending = false, false
	a.reader.ClearTemp()
	a.pop()
	a.focus = "reader"
}

func (f *findBar) Update(a *App, msg tea.Msg) tea.Cmd {
	if p, ok := msg.(tea.PasteMsg); ok {
		f.editing = true
		f.in.Insert(p.Content)
		return nil
	}
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	s := m.String()
	switch s {
	case "esc":
		a.endFind(f)
		return nil
	case "down", "ctrl+n":
		return a.stepFind(1)
	case "up", "ctrl+p":
		return a.stepFind(-1)
	case "shift+enter":
		return a.stepFind(-1)
	case "enter":
		if f.in.String() != f.searched || len(f.matches) == 0 && !f.busy {
			return f.search(a)
		}
		f.editing = false
		return a.stepFind(1)
	case "ctrl+f":
		f.editing = true
		return nil
	}
	if !f.editing && len(f.order) > 0 {
		switch s {
		case "n":
			return a.stepFind(1)
		case "p":
			return a.stepFind(-1)
		}
	}
	if changed, consumed := f.in.Key(s, m.Text); consumed {
		if changed {
			f.editing = true
		}
	}
	return nil
}

// Counter "3/17" ("3/17+" while the search still runs, "–/17" before the first jump).
func (f *findBar) Counter() string {
	if len(f.order) == 0 {
		return ""
	}
	more := ""
	if f.busy {
		more = "+"
	}
	if f.cur < 0 {
		return fmt.Sprintf("–/%d%s", len(f.order), more)
	}
	return fmt.Sprintf("%d/%d%s", f.cur+1, len(f.order), more)
}

func (f *findBar) View(a *App) string {
	t := a.theme
	w := a.w
	inner := w - 4
	field := f.in
	field.Focused = f.editing
	l := Text("Suche ", Attr{Fg: t.Muted, Bg: t.Surface, Bold: true})
	cnt := f.Counter()
	fw := inner - l.Width() - len([]rune(cnt)) - 2
	l.AddLine(field.View(max(10, fw), Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel}))
	if cnt != "" {
		l.Add("  "+cnt, Attr{Fg: t.HlFg, Bg: t.Accent, Bold: true})
	}
	body := []Line{l}
	st := f.status
	if f.busy {
		st = a.spinner() + " " + st
	}
	body = append(body, Text(st, a.muted()))
	rows := f.listRows(a)
	start := 0
	if f.cur >= 0 {
		start = max(0, min(f.cur-rows/2, len(f.order)-rows))
	}
	for i := start; i < len(f.order) && i < start+rows; i++ {
		body = append(body, a.selRow(a.matchLine(f.matches[f.order[i]], inner), i == f.cur))
	}
	for len(body) < 2+rows {
		body = append(body, Line{})
	}
	hints := "Enter suchen · Esc schließen"
	if f.Active() {
		hints = "n / ↓ / Enter nächster · p / ↑ / Shift+Enter voriger Treffer · tippen ändert die Suche · Esc beenden"
	}
	title := "Im ganzen Gesetz suchen · "
	if f.docID != "" || (a.session != nil && a.session.Law.Source != "ris") {
		title = "Im ganzen Dokument suchen · "
	}
	return a.frame(title+f.label, hints, w, body)
}

// FindActive: a search with hits is open (footer/help show "n/p Treffer").
func (a *App) FindActive() bool {
	f := a.find()
	return f != nil && len(f.order) > 0
}

func (a *App) wrapWord() string {
	if a.session != nil && a.session.Law.Source == "ris" {
		return "des Gesetzes"
	}
	return "des Dokuments"
}

func (a *App) endHint() string   { return "Ende " + a.wrapWord() + " erreicht – weiter am Anfang" }
func (a *App) startHint() string { return "Anfang " + a.wrapWord() + " erreicht – weiter am Ende" }
