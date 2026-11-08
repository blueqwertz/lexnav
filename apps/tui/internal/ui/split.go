package ui

import (
	"encoding/json"
	"strings"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// Split view (`t`): two readers side by side, each with its own document, cursor, scroll,
// Strg+F search, version view and history. All per-document state lives in a pane; the App
// embeds the focused pane, so every feature works on "the" reader without knowing about the
// split. Bridge answers carry the pane that asked (resultMsg.pane) and are applied with that
// pane in front (inPane) – an answer never lands on the other side.
//
// In the split there is no Griffband or summary (both columns need the room). Each side gets
// its own TOC/outline left of its text when there is room for it (text ≥ splitTextMin columns),
// otherwise it is hidden and comes back when the window gets wider. Closing the split keeps
// the focused side and brings everything back.

// pane is the state of one reader: document, TOC/outline, version view, search, loading.
type pane struct {
	reader     *Reader
	session    *rpc.Session
	single     *rpc.Doc
	toc        List
	tocOutline []tocItem // single document outline (h1/h2)
	activeRef  string

	summaryVisible bool
	summary        *rpc.Summary
	summaryLoading bool
	summaryScroll  int

	status      string
	loading     int
	extending   int // direction in flight (0 none)
	pendingStep int
	pendingPage int
	partChanged string

	vview     *versionView
	viewBadge string
	lastFind  *findBar // Strg+F: last query + hits
	fassung   string
}

func newPane() *pane {
	p := &pane{reader: NewReader()}
	p.toc.Cursor = -1
	return p
}

// splitMinWidth: narrower terminals cannot show two readers.
const splitMinWidth = 60

// Per-side TOC in the split: shown only if the text beside it keeps splitTextMin columns.
const (
	splitTextMin = 60
	splitTOCMin  = 24
	splitTOCMax  = 30
)

// splitTOCW: width of side i's TOC (0: hidden – Strg+B, or too narrow).
func (a *App) splitTOCW(i int) int {
	if a.tocHidden || !a.split() {
		return 0
	}
	w := a.paneWidth(i)
	for _, tw := range []int{splitTOCMax, splitTOCMin} {
		if w-tw-1-2 >= splitTextMin { // TOC · separator · text with 1 column padding each side
			return tw
		}
	}
	return 0
}

// textX: offset of side i's text area (after its TOC + separator) inside the side.
func (a *App) textX(i int) int {
	if tw := a.splitTOCW(i); tw > 0 {
		return tw + 1
	}
	return 0
}

// clone: the new side shows the same document at the same place; from then on it is
// independent (own parts, cursor, search; no selection, no search state).
func (p *pane) clone() *pane {
	n := *p
	n.reader = p.reader.Clone()
	n.lastFind = nil
	n.loading, n.extending, n.pendingStep, n.pendingPage = 0, 0, 0, 0
	if p.vview != nil {
		v := *p.vview
		n.vview = &v
	}
	return &n
}

// Clone copies the reader (parts are new, documents shared – highlights stay in sync).
func (r *Reader) Clone() *Reader {
	c := *r
	c.Parts = make([]*Part, len(r.Parts))
	for i, p := range r.Parts {
		q := *p
		q.Temp = nil
		c.Parts[i] = &q
	}
	c.flat = append([]flatBlock(nil), r.flat...)
	c.lines = append([]rline(nil), r.lines...)
	c.Anchor = nil
	if r.Side != nil {
		sv := *r.Side
		sv.Temp = nil
		sv.left = append([]lline(nil), r.Side.left...)
		c.Side = &sv
	}
	return &c
}

func (a *App) split() bool { return len(a.panes) > 1 }

func (a *App) paneIdx(p *pane) int {
	for i, q := range a.panes {
		if q == p {
			return i
		}
	}
	return -1
}

// paneWidth: outer width of side i (left gets the smaller half, 1 column separator).
func (a *App) paneWidth(i int) int {
	if !a.split() {
		return a.w
	}
	l := (a.w - 1) / 2
	if i == 0 {
		return l
	}
	return a.w - 1 - l
}

// cmpWidth: the width a side-by-side comparison has (whole terminal, or one side of the split).
func (a *App) cmpWidth() int { return a.paneWidth(max(0, a.paneIdx(a.pane))) }

func (a *App) anyLoading() bool {
	for _, p := range a.panes {
		if p.loading > 0 {
			return true
		}
	}
	return a.loading > 0
}

func (a *App) loadingText() string {
	if a.loading > 0 {
		return a.spinner() + " lädt …"
	}
	return ""
}

// inPane runs f with p as the focused pane (a bridge answer for that side) and restores the
// focus afterwards. A pane that is gone (split closed) still gets its answer, invisibly. If
// the answer opened an overlay (results list, Verweise …), that side keeps the focus – the
// overlay belongs to it.
func (a *App) inPane(p *pane, f func() tea.Cmd) tea.Cmd {
	if p == nil || p == a.pane {
		return f()
	}
	prev, n := a.pane, len(a.overlays)
	a.pane = p
	cmd := f()
	if !(a.paneIdx(p) >= 0 && len(a.overlays) > n) {
		a.pane = prev
	}
	a.layout()
	return cmd
}

func (a *App) layoutSplit(g geometry) {
	for i, p := range a.panes {
		p.reader.SetSize(max(1, a.paneWidth(i)-a.textX(i)-2), max(1, g.mainH-1)) // row 1: the side's title
		p.toc.Clamp(max(1, g.mainH-2))
		p.reader.Focused = p == a.pane && (len(a.overlays) == 0 || a.find() != nil)
	}
	a.griff.Clamp(g.mainH - 1)
}

// focusPane makes side i the focused one.
func (a *App) focusPane(i int) {
	if i < 0 || i >= len(a.panes) || a.panes[i] == a.pane {
		return
	}
	a.pane = a.panes[i]
	a.focus = "reader"
	a.mouseDown = false
	a.layout()
}

func (a *App) otherPane() {
	if a.split() {
		a.focusPane(1 - a.paneIdx(a.pane))
	}
}

// toggleSplit is `t`: open the split (both sides show the current document, the new right
// side gets the focus) or close it (the focused side stays).
func (a *App) toggleSplit() tea.Cmd {
	if a.split() {
		for _, p := range a.panes {
			if p != a.pane && p.lastFind != nil {
				p.lastFind.stop()
			}
		}
		a.panes = []*pane{a.pane}
		a.focus = "reader"
		a.layout()
		cmd := a.relayoutAll()
		a.layout()
		a.syncTOC(true)
		return tea.Batch(cmd, a.afterMove(), a.saveSplit())
	}
	if a.w < splitMinWidth {
		return a.toastCmd("", "Zu schmal für die Split-Ansicht (< 60 Spalten)", "warning")
	}
	n := a.pane.clone()
	a.panes = []*pane{a.pane, n}
	a.pane = n
	a.focus = "reader"
	a.layout()
	cmd := a.relayoutAll()
	a.layout()
	return tea.Batch(cmd, a.afterMove(), a.saveSplit(),
		a.toastCmd("Split-Ansicht", "Tab wechselt die Seite · / öffnet in der aktiven Seite · t/Esc schließt", "info"))
}

// relayoutAll: after a size change every side may have to switch side-by-side ↔ markup.
func (a *App) relayoutAll() tea.Cmd {
	var cmds []tea.Cmd
	for _, p := range append([]*pane{}, a.panes...) {
		cmds = append(cmds, a.inPane(p, a.relayoutCompare))
	}
	return tea.Batch(cmds...)
}

// ---------------------------------------------------------------------- view

func (a *App) renderSplit(g geometry) string {
	t := a.theme
	cols := make([]string, 0, 3)
	prev := a.pane
	for i, p := range a.panes {
		if i > 0 {
			cols = append(cols, a.sep(false, g.mainH))
		}
		w := a.paneWidth(i)
		a.pane = p
		title := a.paneTitle(w, p == prev)
		tx := a.textX(i)
		body := padLeft(a.reader.View(t, a.loadingText()), 1, Attr{Bg: t.Bg}, w-tx)
		if tw := a.splitTOCW(i); tw > 0 {
			body = lipgloss.JoinHorizontal(lipgloss.Top,
				a.renderTOC(geometry{tocW: tw, mainH: g.mainH - 1}), a.sep(false, g.mainH-1), body)
		}
		a.pane = prev
		cols = append(cols, title+"\n"+body)
	}
	return lipgloss.JoinHorizontal(lipgloss.Top, cols...)
}

// paneTitle: the side's own title row – document + heading, page; highlighted when focused.
func (a *App) paneTitle(w int, focused bool) string {
	t := a.theme
	at := Attr{Fg: t.Muted, Bg: t.Panel}
	mark := "  "
	if focused {
		at = Attr{Fg: t.HlFg, Bg: t.Accent, Bold: true}
		mark = "▶ "
	}
	l := Text(" "+mark, at)
	title, right := "leer – / sucht hier", ""
	if p := a.reader.CursorPart(); p != nil {
		title = p.Doc.Title
		if p.Doc.Heading != nil && *p.Doc.Heading != "" {
			title += " – " + *p.Doc.Heading
		}
		right = a.reader.Status()
	} else if a.status != "" {
		title = a.status
	}
	if a.viewBadge != "" {
		title = a.viewBadge + " · " + title
	} else if a.fassung != "" {
		title = "Fassung vom " + germanDate(a.fassung) + " · " + title
	}
	if f := a.lastFind; f != nil && focused && a.find() != nil && f.Counter() != "" {
		right = "Treffer " + f.Counter() + " · " + right
	}
	if right != "" {
		right = " " + right + " "
	}
	room := w - l.Width() - len([]rune(right))
	if room < 8 {
		right, room = "", w-l.Width()
	}
	l.AddLine(Text(truncate(title, max(1, room)), at).Fit(max(1, room), at))
	l.Add(right, at)
	return l.Fit(w, at).Render(at)
}

// PaneTitleText is the plain title row of side i (tests).
func (a *App) PaneTitleText(i int) string {
	if i < 0 || i >= len(a.panes) {
		return ""
	}
	prev := a.pane
	a.pane = a.panes[i]
	s := strings.TrimSpace(ansi.Strip(a.paneTitle(a.paneWidth(i), a.pane == prev)))
	a.pane = prev
	return s
}

// ---------------------------------------------------------------------- mouse

// mouseSplit: a click (text or title row) focuses that side; the wheel scrolls the side under
// the pointer without moving the focus.
func (a *App) mouseSplit(m tea.MouseMsg) tea.Cmd {
	ms := m.Mouse()
	g := a.geom()
	l := a.paneWidth(0)
	idx, px := 0, 0
	if ms.X == l {
		return nil // separator
	}
	if ms.X > l {
		idx, px = 1, l+1
	}
	p := a.panes[idx]
	tw := a.splitTOCW(idx)
	x, y := ms.X-px-a.textX(idx)-1, ms.Y-2 // header row + the side's title row
	inBody := y >= 0 && y < g.mainH-1
	inTOC := tw > 0 && inBody && ms.X-px < tw
	inReader := inBody && !inTOC && x >= -1
	switch ev := m.(type) {
	case tea.MouseWheelMsg:
		if inTOC {
			d := 3
			if ev.Button == tea.MouseWheelUp {
				d = -3
			}
			p.toc.Offset = max(0, min(p.toc.Offset+d, max(0, p.toc.N-(g.mainH-2))))
			return nil
		}
		if !inReader {
			return nil
		}
		return a.inPane(p, func() tea.Cmd {
			if ev.Button == tea.MouseWheelUp {
				a.reader.ScrollLines(-3)
			} else {
				a.reader.ScrollLines(3)
			}
			return a.afterMove()
		})
	case tea.MouseClickMsg:
		if ms.Y == 0 && ms.X < 12 {
			return a.openQuickSearch("")
		}
		if ms.Y == 1 || inBody {
			a.focusPane(idx)
		}
		if inTOC && ev.Button == tea.MouseLeft && y >= 1 { // row 0: the TOC title
			if i := a.toc.Offset + y - 1; i < a.toc.N {
				a.toc.Cursor = i
				return a.tocJump(i)
			}
			return nil
		}
		if inReader && ev.Button == tea.MouseLeft {
			if pos, ok := a.reader.PosAt(x, y); ok {
				a.reader.SetCursorAt(pos)
				pp := pos
				a.reader.Anchor = &pp
				a.mouseDown = true
			}
			return a.afterMove()
		}
	case tea.MouseMotionMsg:
		if a.mouseDown && p == a.pane && inReader {
			if pos, ok := a.reader.PosAt(x, y); ok {
				a.reader.SetCursorAt(pos)
			}
		}
	case tea.MouseReleaseMsg:
		if a.mouseDown {
			a.mouseDown = false
			if a.reader.Anchor != nil && *a.reader.Anchor == a.reader.Cursor {
				a.reader.Anchor = nil
			}
			return a.afterMove()
		}
	}
	return nil
}

// ---------------------------------------------------------------------- restart

// paneRef is what reopens a side after a restart: a law at a § or a single document.
type paneRef struct {
	Law   *rpc.Law `json:"law,omitempty"`
	DocID string   `json:"doc_id,omitempty"`
	Hit   *rpc.Hit `json:"hit,omitempty"`
}

type splitState struct {
	Focus int       `json:"focus"`
	Panes []paneRef `json:"panes"`
}

// ref: a version / comparison is reopened as the § in the law; other sessions (Findok, RV,
// EU) through the document under the cursor.
func (p *pane) ref() paneRef {
	if v := p.vview; v != nil && v.law != nil {
		law := v.law.Law
		return paneRef{Law: &law, DocID: v.lawDoc}
	}
	cur := p.reader.CursorPart()
	if s := p.session; s != nil {
		if s.Law.Source == "ris" || s.Law.Source == "" {
			law := s.Law
			r := paneRef{Law: &law}
			if cur != nil {
				r.DocID = cur.Doc.DocID
			}
			return r
		}
		if cur != nil && cur.Doc.Hit != nil {
			return paneRef{Hit: cur.Doc.Hit}
		}
		return paneRef{}
	}
	if p.single != nil && p.single.Hit != nil {
		return paneRef{Hit: p.single.Hit}
	}
	return paneRef{}
}

// saveSplit stores the split (setting "split": JSON, "" when closed).
func (a *App) saveSplit() tea.Cmd {
	val := ""
	if a.split() {
		st := splitState{Focus: max(0, a.paneIdx(a.pane))}
		for _, p := range a.panes {
			st.Panes = append(st.Panes, p.ref())
		}
		b, _ := json.Marshal(st)
		val = string(b)
	}
	if val == "" && a.setting("split") == "" && !a.splitUsed {
		return nil // split never used: nothing to write
	}
	a.splitUsed = true
	return a.call("set_setting", map[string]any{"key": "split", "value": val}, nil)
}

// restoreSplit reopens a split from the last run (both sides load their documents).
func (a *App) restoreSplit(raw string) tea.Cmd {
	var st splitState
	if raw == "" || json.Unmarshal([]byte(raw), &st) != nil || len(st.Panes) != 2 || a.split() {
		return nil
	}
	right := newPane()
	right.reader.RisWidth = a.reader.RisWidth
	right.status = a.status
	a.panes = []*pane{a.pane, right}
	var cmds []tea.Cmd
	for i, p := range a.panes {
		a.pane = p
		cmds = append(cmds, a.openRef(st.Panes[i]))
	}
	a.pane = a.panes[max(0, min(1, st.Focus))]
	a.focus = "reader"
	a.layout()
	return tea.Batch(cmds...)
}

func (a *App) openRef(r paneRef) tea.Cmd {
	switch {
	case r.Law != nil:
		return a.openLaw(*r.Law, nil, r.DocID, r.DocID == "", openCtx{})
	case r.Hit != nil:
		return a.openDoc(*r.Hit, openCtx{})
	}
	return nil
}
