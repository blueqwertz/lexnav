// Package ui is the Bubble Tea front end of ris-navigator.
//
// One root model (*App) owns the layout (header · Griffband · TOC · Reader · Zusammenfassung
// · footer), a stack of overlays (quick search, results, projects, …) and the toasts. Every
// bridge call is a tea.Cmd; results come back as resultMsg and are applied in Update.
package ui

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

const batch = 4 // §§ per extension of the reading stream

type toast struct {
	id       int
	text     string
	title    string
	severity string // info | warning | error
}

// Overlay is a modal on top of the main view. Esc always closes (handled by each overlay).
type Overlay interface {
	Update(a *App, msg tea.Msg) tea.Cmd
	View(a *App) string // full box, positioned by the app
	Name() string
}

// Options configure a new App (tests pass a fake backend and fixed settings).
type Options struct {
	Backend       rpc.Backend
	Detected      string // terminal background found at start: dark | light | ""
	ColorFGBG     string
	EnvTheme      string
	NoStartSearch bool
	OnRender      func(screen string) // tests: every full frame
}

type App struct {
	backend rpc.Backend
	hello   *rpc.Hello
	w, h    int

	theme       Theme
	themeSource string
	storedTheme string
	detected    string
	colorfgbg   string
	envTheme    string

	*pane             // the focused reader (split view: one of panes)
	panes     []*pane // 1, or 2 in the split view (left, right)
	focus     string  // reader | toc | griff
	tocHidden bool

	lib   rpc.Library
	griff List

	overlays []Overlay
	toasts   []toast
	toastID  int

	spin       int
	spinning   bool
	errorsSeen map[string]bool

	watchChanged int
	watches      []rpc.Watch
	cmpLayout    string // Fassungsvergleich: "side" (side-by-side) | "markup" (setting compare_layout)
	mouseDown    bool
	splitUsed    bool // split opened in this run (its setting is written on close/quit)
	startSearch  bool
	quitting     bool
	tick         func(time.Duration, func(time.Time) tea.Msg) tea.Cmd
	onRender     func(string)
}

type tocItem struct {
	label       string
	part, block int
}

// New builds the app; Init sends hello and loads the library.
func New(o Options) *App {
	a := &App{backend: o.Backend, pane: newPane(), focus: "reader", detected: o.Detected,
		colorfgbg: o.ColorFGBG, envTheme: o.EnvTheme, errorsSeen: map[string]bool{},
		startSearch: !o.NoStartSearch, w: 80, h: 24, tick: tea.Tick, onRender: o.OnRender}
	a.panes = []*pane{a.pane}
	a.griff.Cursor = -1
	a.applyTheme("", false)
	a.layout()
	return a
}

// Model returns the tea.Model (the app itself).
func (a *App) Init() tea.Cmd {
	return tea.Batch(a.call("hello", map[string]any{"units": "codepoint", "client": "ris-tui-go",
		"protocol": rpc.Protocol}, typed(func(a *App, h rpc.Hello, err error) tea.Cmd {
		if err != nil {
			a.status = "Bridge-Fehler: " + errText(err)
			return a.toastCmd("Bridge nicht erreichbar", errText(err)+" – läuft `uv sync` im Repo?", "error")
		}
		return a.onHello(h)
	})), tea.RequestBackgroundColor)
}

func (a *App) setting(k string) string {
	if a.hello == nil {
		return ""
	}
	if v := a.hello.Settings[k]; v != nil {
		return *v
	}
	return ""
}

func (a *App) onHello(h rpc.Hello) tea.Cmd {
	a.hello = &h
	a.cmpLayout = "side"
	if a.setting("compare_layout") == "markup" {
		a.cmpLayout = "markup"
	}
	// the multi-column Kodex view is gone: an old setting mode=kodex is ignored
	if n, err := strconv.Atoi(a.setting("ris_width")); err == nil && n >= 40 {
		a.reader.RisWidth = n
	}
	a.applyTheme(a.setting("theme"), true)
	if !h.AI.Available {
		a.status = fmt.Sprintf("KI-Fallback aus (%s) – Regeln + Volltext aktiv", rpc.S(h.AI.Error))
	}
	cmds := []tea.Cmd{a.loadLibrary(""), a.watchCheck(false)}
	if restore := a.restoreSplit(a.setting("split")); restore != nil {
		cmds = append(cmds, restore)
	} else if a.startSearch && a.setting("start_search") != "0" && len(a.overlays) == 0 {
		cmds = append(cmds, a.openQuickSearch(""))
	}
	a.layout()
	return tea.Batch(cmds...)
}

// ---------------------------------------------------------------------- theme

func (a *App) applyTheme(stored string, remember bool) {
	if remember {
		a.storedTheme = stored
	}
	mode, src := ResolveMode(a.envTheme, stored, a.colorfgbg, a.detected)
	a.themeSource = src
	if mode == "light" {
		a.theme = LightTheme
	} else {
		a.theme = DarkTheme
	}
}

// SetMode: dark | light | auto (remembered).
func (a *App) SetMode(mode string) tea.Cmd {
	a.applyTheme(mode, true)
	name := "dunkel"
	if !a.theme.Dark {
		name = "hell"
	}
	return tea.Batch(a.call("set_setting", map[string]any{"key": "theme", "value": mode}, nil),
		a.toastCmd("", "Darstellung: "+name, "info"))
}

// ---------------------------------------------------------------------- layout

type geometry struct {
	griffW, tocW, sumW, readerW, mainH int
}

func (a *App) geom() geometry {
	g := geometry{griffW: 12, tocW: 34, sumW: 56, mainH: max(1, a.h-2)}
	if f := a.find(); f != nil {
		g.mainH = max(3, g.mainH-f.Dock(a))
	}
	if a.w < 70 {
		g.griffW = 6
	}
	if a.w < 110 {
		g.tocW = 24
	}
	if a.w < 88 {
		g.tocW = 20
	}
	if a.w < 134 {
		g.sumW = 40
	}
	if a.tocHidden {
		g.tocW = 0
	}
	if !a.summaryVisible {
		g.sumW = 0
	}
	if a.split() { // split view: two readers, no Griffband / TOC / summary
		i := a.paneIdx(a.pane)
		g.griffW, g.tocW, g.sumW = 0, a.splitTOCW(i), 0 // per-side TOC only when there is room
		g.readerW = a.paneWidth(i) - a.textX(i)
		return g
	}
	if a.reader.Side != nil { // side-by-side: both columns need the room
		g.sumW = 0
		if a.w < 160 {
			g.tocW = 0
		}
		if a.w < 140 {
			g.griffW = 6
		}
	}
	width := func() int {
		used := g.griffW + 1
		if g.tocW > 0 {
			used += g.tocW + 1
		}
		if g.sumW > 0 {
			used += g.sumW + 1
		}
		return a.w - used
	}
	// a visible summary squeezes the TOC first, then hides it, and only then itself
	if g.sumW > 0 && width() < 44 && g.tocW > 20 {
		g.tocW = 20
	}
	if g.sumW > 0 && width() < 40 {
		g.tocW = 0
	}
	if g.sumW > 0 && width() < 30 {
		g.sumW = max(0, min(g.sumW, a.w-g.griffW-1-1-30))
		if g.sumW < 24 {
			g.sumW = 0
		}
	}
	g.readerW = width()
	return g
}

func (a *App) layout() {
	g := a.geom()
	if a.split() {
		a.layoutSplit(g)
		return
	}
	a.reader.SetSize(max(1, g.readerW-2), g.mainH)
	a.reader.Focused = a.focus == "reader" && (len(a.overlays) == 0 || a.find() != nil)
	a.toc.Clamp(g.mainH - 1)
	a.griff.Clamp(g.mainH - 1)
}

// ---------------------------------------------------------------------- update

func (a *App) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	cmd := a.update(msg)
	a.layout()
	return a, cmd
}

func (a *App) update(msg tea.Msg) tea.Cmd {
	switch m := msg.(type) {
	case tea.WindowSizeMsg:
		a.w, a.h = m.Width, m.Height
		a.layout()
		cmd := a.relayoutAll()
		a.layout()
		a.syncTOC(true)
		return cmd
	case tea.BackgroundColorMsg:
		if m.IsDark() {
			a.detected = "dark"
		} else {
			a.detected = "light"
		}
		a.applyTheme(a.storedTheme, false)
		return nil
	case resultMsg:
		if m.handle == nil {
			return nil
		}
		// the answer belongs to the side that asked (split view), not to the focused one
		return a.inPane(m.pane, func() tea.Cmd { return m.handle(a, m.raw, m.err) })
	case streamMsg:
		var cmd tea.Cmd
		switch in := m.inner.(type) {
		case streamEvent:
			if in.handle != nil {
				cmd = a.inPane(m.pane, func() tea.Cmd { return in.handle(a, in.raw) })
			}
			return tea.Batch(cmd, waitStream(m.ch, m.pane))
		case resultMsg:
			if in.handle != nil {
				return a.inPane(m.pane, func() tea.Cmd { return in.handle(a, in.raw, in.err) })
			}
		}
		return nil
	case toastExpired:
		for i, t := range a.toasts {
			if t.id == m.id {
				a.toasts = append(a.toasts[:i], a.toasts[i+1:]...)
				break
			}
		}
		return nil
	case spinTick:
		if !a.anyLoading() && !a.overlayBusy() {
			a.spinning = false
			return nil
		}
		a.spin++
		return a.spinCmd()
	case tea.PasteMsg:
		if o := a.top(); o != nil {
			return o.Update(a, m)
		}
		return nil
	case tea.KeyPressMsg:
		return a.key(m)
	case tea.MouseMsg:
		return a.mouse(m)
	}
	if o := a.top(); o != nil {
		return o.Update(a, msg)
	}
	return nil
}

func (a *App) overlayBusy() bool {
	for _, o := range a.overlays {
		if b, ok := o.(interface{ Busy() bool }); ok && b.Busy() {
			return true
		}
	}
	return false
}

func (a *App) startSpin() tea.Cmd {
	if a.spinning {
		return nil
	}
	a.spinning = true
	return a.spinCmd()
}

func (a *App) spinner() string { return spinFrames[a.spin%len(spinFrames)] }

func (a *App) top() Overlay {
	if len(a.overlays) == 0 {
		return nil
	}
	return a.overlays[len(a.overlays)-1]
}

func (a *App) push(o Overlay) {
	a.overlays = append(a.overlays, o)
	a.layout()
}

func (a *App) pop() {
	if len(a.overlays) > 0 {
		a.overlays = a.overlays[:len(a.overlays)-1]
	}
	a.layout()
}

// toastCmd shows a toast; it disappears after a few seconds.
func (a *App) toastCmd(title, text, severity string) tea.Cmd {
	a.toastID++
	id := a.toastID
	a.toasts = append(a.toasts, toast{id, text, title, severity})
	if len(a.toasts) > 4 {
		a.toasts = a.toasts[len(a.toasts)-4:]
	}
	d := 3 * time.Second
	if severity == "error" {
		d = 8 * time.Second
	} else if severity == "warning" {
		d = 5 * time.Second
	}
	return a.tick(d, func(time.Time) tea.Msg { return toastExpired{id} })
}

// ---------------------------------------------------------------------- keys

func (a *App) key(k tea.KeyPressMsg) tea.Cmd {
	s := k.String()
	if s == "ctrl+c" {
		return a.quit()
	}
	if f := a.find(); f != nil && a.split() && len(a.overlays) == 1 && (s == "tab" || s == "shift+tab") {
		a.endFind(f) // the search belongs to this side; Strg+F there reopens it
		a.otherPane()
		return nil
	}
	if o := a.top(); o != nil {
		return o.Update(a, k)
	}
	switch s {
	case "/", "ctrl+k":
		return a.openQuickSearch("")
	case "ctrl+p":
		return a.openProjects()
	case "f2":
		return a.openPalette()
	case "?", "f1":
		a.push(newHelp())
		return nil
	case "q", "ctrl+q":
		return a.quit()
	case "ctrl+t":
		if a.theme.Dark {
			return a.SetMode("light")
		}
		return a.SetMode("dark")
	case "ctrl+b":
		a.tocHidden = !a.tocHidden
		if a.split() && !a.tocHidden && a.splitTOCW(a.paneIdx(a.pane)) == 0 {
			return a.toastCmd("", fmt.Sprintf("Split-Ansicht: Inhaltsverzeichnis erst ab %d Spalten (Text je Seite ≥ %d)",
				2*(splitTOCMin+1+2+splitTextMin)+1, splitTextMin), "info")
		}
		if a.tocHidden && a.focus == "toc" {
			a.focus = "reader"
		}
		return nil
	case "+":
		return a.addToProject()
	case "m":
		return a.openHighlights()
	case "r":
		return a.references()
	case "o":
		return a.openBrowser()
	case "s":
		if a.vview != nil {
			return a.toggleCompareLayout()
		}
		if a.single != nil || a.summary != nil {
			a.summaryVisible = !a.summaryVisible
		}
		return nil
	case "ctrl+g":
		return a.openLawNav(true)
	case "ctrl+f":
		return a.openFind()
	case "tab", "shift+tab":
		if a.split() { // split view: Tab switches between the two sides
			a.otherPane()
			return nil
		}
		if s == "tab" {
			a.cycleFocus(1)
		} else {
			a.cycleFocus(-1)
		}
		return nil
	case "t":
		return a.toggleSplit()
	case "W":
		return a.watchToggle()
	case "ctrl+w":
		return a.openWatchlist()
	case "y":
		return a.copyCitation()
	case "f":
		return a.openFassungen()
	case "J":
		return a.openJudikatur()
	case "D":
		return a.openLawAt()
	}
	if strings.HasPrefix(s, "alt+") && len(s) == 5 && s[4] >= '1' && s[4] <= '9' {
		return a.openGriff(int(s[4] - '1'))
	}
	switch a.focus {
	case "toc":
		return a.tocKey(s)
	case "griff":
		return a.griffKey(s)
	}
	return a.readerKey(s)
}

func (a *App) cycleFocus(d int) {
	order := []string{"griff", "toc", "reader"}
	if a.geom().tocW == 0 {
		order = []string{"griff", "reader"}
	}
	i := 0
	for n, f := range order {
		if f == a.focus {
			i = n
		}
	}
	a.focus = order[(i+d+len(order))%len(order)]
	if a.focus == "toc" {
		a.syncTOC(false)
	}
	if a.focus == "griff" && a.griff.Cursor < 0 && len(a.lib.Items) > 0 {
		a.griff.Cursor = 0
	}
}

func (a *App) readerKey(s string) tea.Cmd {
	r := a.reader
	before := r.Cursor
	var cmd tea.Cmd
	switch s {
	case "j", "down":
		r.Move(1)
	case "k", "up":
		r.Move(-1)
	case "l", "right":
		r.Char(1)
	case "h", "left":
		r.Char(-1)
	case "w":
		r.Word(1)
	case "b":
		r.Word(-1)
	case "space", "pgdown":
		if !r.Page(1) {
			a.pendingPage = 1
			cmd = a.extend(1)
		}
	case "shift+space", "pgup":
		if !r.Page(-1) {
			a.pendingPage = -1
			cmd = a.extend(-1)
		}
	case "n":
		if !r.PartStep(1) {
			a.pendingStep = 1
			cmd = a.extend(1)
		}
	case "p":
		if !r.PartStep(-1) {
			a.pendingStep = -1
			cmd = a.extend(-1)
		}
	case "g", "home":
		r.Edge(-1)
	case "G", "end":
		r.Edge(1)
	case "v":
		r.ToggleSelect()
	case "esc":
		hadTemp := r.Anchor != nil
		r.Anchor = nil
		if r.ClearTemp() {
			hadTemp = true
		}
		if !hadTemp && a.vview != nil {
			return a.backToLaw()
		}
		if !hadTemp && a.split() { // nothing else to undo: Esc closes the split like t
			return a.toggleSplit()
		}
	case "d":
		return a.diffPrevious()
	case "<":
		return a.stepVersion(-1)
	case ">":
		return a.stepVersion(1)
	case "1", "2", "3", "4", "x":
		if a.vview != nil && a.vview.cmp != nil {
			return a.toastCmd("", "Markieren geht in einer Fassung, nicht im Vergleich (c: zurück zur Fassung)", "info")
		}
		if s == "x" {
			return a.unmark()
		}
		return a.mark(int(s[0] - '0'))
	case "c":
		if a.vview != nil && r.Anchor == nil { // in a Fassung / Vergleich: c = Vergleich mit geltender
			return a.compareCurrent()
		}
		if txt := r.SelectedText(); txt != "" {
			return tea.Batch(tea.SetClipboard(txt), a.toastCmd("", "In Zwischenablage kopiert", "info"))
		}
	default:
		return nil
	}
	if r.Cursor != before {
		r.wantColKeep(s)
	}
	return tea.Batch(cmd, a.afterMove())
}

// afterMove: the cursor may be in another § now → TOC, header, position; maybe extend.
func (a *App) afterMove() tea.Cmd {
	a.syncTOC(false)
	var cmds []tea.Cmd
	if a.session != nil {
		fwd, back := a.reader.Needs()
		if fwd {
			cmds = append(cmds, a.extend(1))
		} else if back {
			cmds = append(cmds, a.extend(-1))
		}
		if p := a.reader.CursorPart(); p != nil && p.Index >= 0 && p.Doc.DocID != a.partChanged {
			a.partChanged = p.Doc.DocID
			if a.fassung == "" {
				cmds = append(cmds, a.call("record_position", map[string]any{
					"law": a.session.Law.Gesetzesnummer, "doc_id": p.Doc.DocID}, nil))
			}
		}
	}
	return tea.Batch(cmds...)
}

// syncTOC: the § under the *cursor* is the current TOC row; the TOC scrolls so that it
// stays visible (centred). With force the TOC cursor is reset even when the TOC has focus.
func (a *App) syncTOC(force bool) {
	g := a.geom()
	h := max(1, g.mainH-1)
	if a.split() {
		h = max(1, g.mainH-2) // below the side's title row
	}
	if a.session != nil {
		a.toc.N = len(a.session.Entries)
		p := a.reader.CursorPart()
		if p == nil || p.Index < 0 {
			a.toc.Clamp(h)
			return
		}
		if a.focus != "toc" || force || a.toc.Cursor < 0 {
			a.toc.Cursor = p.Index
		}
		a.toc.Center(h)
		return
	}
	a.toc.N = len(a.tocOutline)
	if cur := a.outlineCurrent(); cur >= 0 && (a.focus != "toc" || force || a.toc.Cursor < 0) {
		a.toc.Cursor = cur
		a.toc.Center(h)
		return
	}
	a.toc.Clamp(h)
}

// TOCCurrent is the TOC index of the § under the cursor (-1 if none).
func (a *App) TOCCurrent() int {
	if a.session == nil {
		return a.outlineCurrent()
	}
	if p := a.reader.CursorPart(); p != nil {
		return p.Index
	}
	return -1
}

// outlineCurrent: single document – the outline heading (h1/h2) the cursor is under.
func (a *App) outlineCurrent() int {
	_, block, _ := a.reader.CursorBlock()
	cur := -1
	for i, it := range a.tocOutline {
		if it.block <= block {
			cur = i
		}
	}
	return cur
}

// saveView remembers the split view (open/closed, documents of both sides) for the next start.
func (a *App) saveView() tea.Cmd { return a.saveSplit() }

func (a *App) quit() tea.Cmd {
	a.quitting = true
	return tea.Sequence(a.saveView(), tea.Quit)
}

func (a *App) tocKey(s string) tea.Cmd {
	g := a.geom()
	if a.toc.Move(s, g.mainH-1) {
		return nil
	}
	if s == "enter" && a.toc.Cursor >= 0 {
		a.focus = "reader"
		return a.tocJump(a.toc.Cursor)
	}
	if s == "esc" {
		a.focus = "reader"
		a.syncTOC(true)
	}
	return nil
}

func (a *App) griffKey(s string) tea.Cmd {
	g := a.geom()
	if a.griff.Move(s, g.mainH-1) {
		return nil
	}
	switch s {
	case "enter":
		if a.griff.Cursor >= 0 {
			return a.openGriff(a.griff.Cursor)
		}
	case "delete", "backspace":
		if c := a.griff.Cursor; c >= 0 && c < len(a.lib.Items) {
			return a.call("projects", map[string]any{"op": "remove_item", "id": a.lib.Items[c].ID},
				typed(func(a *App, l rpc.Library, err error) tea.Cmd { return a.setLibrary(l, err) }))
		}
	case "esc":
		a.focus = "reader"
	}
	return nil
}

// ---------------------------------------------------------------------- mouse

func (a *App) mouse(m tea.MouseMsg) tea.Cmd {
	if len(a.overlays) > 0 {
		if o, ok := a.top().(interface {
			Mouse(a *App, m tea.MouseMsg) tea.Cmd
		}); ok {
			return o.Mouse(a, m)
		}
		return nil
	}
	if a.split() {
		return a.mouseSplit(m)
	}
	ms := m.Mouse()
	g := a.geom()
	x, y := ms.X, ms.Y-1
	readerX := g.griffW + 1
	if g.tocW > 0 {
		readerX += g.tocW + 1
	}
	inReader := x >= readerX && x < readerX+g.readerW && y >= 0 && y < g.mainH
	switch ev := m.(type) {
	case tea.MouseWheelMsg:
		if !inReader {
			if g.tocW > 0 && x > g.griffW && x < g.griffW+1+g.tocW {
				d := 3
				if ev.Button == tea.MouseWheelUp {
					d = -3
				}
				a.toc.Offset = max(0, min(a.toc.Offset+d, max(0, a.toc.N-(g.mainH-1))))
			} else if g.sumW > 0 && x >= a.w-g.sumW {
				if ev.Button == tea.MouseWheelUp {
					a.summaryScroll = max(0, a.summaryScroll-3)
				} else {
					a.summaryScroll += 3
				}
			}
			return nil
		}
		if ev.Button == tea.MouseWheelUp {
			a.reader.ScrollLines(-3)
		} else {
			a.reader.ScrollLines(3)
		}
		return a.afterMove()
	case tea.MouseClickMsg:
		if ms.Y == 0 && x < 12 {
			return a.openQuickSearch("")
		}
		if inReader && ev.Button == tea.MouseLeft {
			a.focus = "reader"
			if p, ok := a.reader.PosAt(x-readerX-1, y); ok {
				a.reader.SetCursorAt(p)
				pp := p
				a.reader.Anchor = &pp
				a.mouseDown = true
			}
			return a.afterMove()
		}
		if y >= 1 && x < g.griffW {
			i := a.griff.Offset + y - 1
			if i < len(a.lib.Items) {
				a.griff.Cursor = i
				return a.openGriff(i)
			}
		}
		if g.tocW > 0 && y >= 1 && x > g.griffW && x <= g.griffW+g.tocW {
			i := a.toc.Offset + y - 1
			if i < a.toc.N {
				a.toc.Cursor = i
				return a.tocJump(i)
			}
		}
	case tea.MouseMotionMsg:
		if a.mouseDown && inReader {
			if p, ok := a.reader.PosAt(x-readerX-1, y); ok {
				a.reader.SetCursorAt(p)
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

// ---------------------------------------------------------------------- view

func (a *App) View() tea.View {
	var v tea.View
	v.AltScreen = true
	v.MouseMode = tea.MouseModeCellMotion
	v.KeyboardEnhancements.ReportEventTypes = false
	v.WindowTitle = "ris-navigator"
	if a.quitting {
		v.SetContent("")
		return v
	}
	screen := a.Render()
	if a.onRender != nil {
		a.onRender(screen)
	}
	v.SetContent(screen)
	return v
}

// Render draws the whole screen as a string (also used by tests).
func (a *App) Render() string {
	t := a.theme
	g := a.geom()
	header := a.renderHeader(g)
	var main string
	if a.split() {
		main = a.renderSplit(g)
	} else {
		panels := []string{a.renderGriff(g), a.sep(a.focus == "griff", g.mainH)}
		if g.tocW > 0 {
			panels = append(panels, a.renderTOC(g), a.sep(a.focus == "toc", g.mainH))
		}
		panels = append(panels, padLeft(a.reader.View(t, a.loadingText()), 1, Attr{Bg: t.Bg}, g.readerW))
		if g.sumW > 0 {
			panels = append(panels, a.sep(true, g.mainH), a.renderSummary(g))
		}
		main = lipgloss.JoinHorizontal(lipgloss.Top, panels...)
	}
	dock := 0
	if f := a.find(); f != nil {
		dock = f.Dock(a)
	}
	screen := header + "\n" + main + "\n" + strings.Repeat(Text("", Attr{}).Fit(a.w, Attr{Bg: t.Bg}).Render(Attr{})+"\n", dock) + a.renderFooter()
	if len(a.overlays) == 0 && len(a.toasts) == 0 {
		return screen
	}
	layers := []*lipgloss.Layer{lipgloss.NewLayer(screen)}
	for i, o := range a.overlays {
		box := o.View(a)
		bw, bh := lipgloss.Width(box), lipgloss.Height(box)
		if _, ok := o.(interface{ Dock(*App) int }); ok && i == len(a.overlays)-1 {
			layers = append(layers, lipgloss.NewLayer(box).X(0).Y(max(1, a.h-1-dock)).Z(10+i))
			continue
		}
		x := max(0, (a.w-bw)/2)
		y := 2
		if a.h < 30 {
			y = 0
		}
		if y+bh > a.h {
			y = max(0, a.h-bh)
		}
		layers = append(layers, lipgloss.NewLayer(box).X(x).Y(y).Z(10+i))
	}
	ty := a.h - 2 - dock
	for i := len(a.toasts) - 1; i >= 0; i-- {
		box := a.renderToast(a.toasts[i])
		bh := lipgloss.Height(box)
		ty -= bh
		if ty < 1 {
			break
		}
		layers = append(layers, lipgloss.NewLayer(box).X(max(0, a.w-lipgloss.Width(box)-1)).Y(ty).Z(100))
	}
	c := lipgloss.NewCanvas(a.w, a.h)
	c.Compose(lipgloss.NewCompositor(layers...))
	return c.Render()
}

func padLeft(block string, n int, a Attr, width int) string {
	pad := Text(strings.Repeat(" ", n), a).Render(Attr{})
	lines := strings.Split(block, "\n")
	for i, l := range lines {
		lines[i] = pad + l + Text(strings.Repeat(" ", max(0, width-n-lipgloss.Width(l))), a).Render(Attr{})
	}
	return strings.Join(lines, "\n")
}

func (a *App) sep(active bool, h int) string {
	c := a.theme.Panel
	if active {
		c = a.theme.Accent
	}
	if a.theme.Dark && !active {
		c = "#3a3f48"
	}
	line := Text("│", Attr{Fg: c, Bg: a.theme.Bg}).Render(Attr{})
	return strings.TrimSuffix(strings.Repeat(line+"\n", h), "\n")
}

// HeaderText is the plain header (tests read it): title of the § under the cursor.
func (a *App) HeaderText() string {
	var parts []string
	if p := a.reader.CursorPart(); p != nil {
		d := p.Doc
		where := d.Title
		if d.Heading != nil && *d.Heading != "" {
			where += " – " + *d.Heading
		}
		parts = append(parts, where)
		if st := a.reader.Status(); st != "" {
			parts = append(parts, st)
		}
	} else if a.status != "" {
		parts = append(parts, a.status)
	}
	return strings.Join(parts, " · ")
}

func (a *App) renderHeader(g geometry) string {
	t := a.theme
	base := Attr{Fg: t.Fg, Bg: t.Panel}
	l := Line{}
	l.Add(" ⌕ Suche ", Attr{Fg: t.Muted, Bg: t.Panel})
	l.Add("/", Attr{Fg: t.Muted, Bg: t.Panel, Bold: true})
	l.Add("  ", base)
	if a.split() {
		side := "links"
		if a.paneIdx(a.pane) == 1 {
			side = "rechts"
		}
		l.Add(" Split · "+side+" ", Attr{Fg: t.HlFg, Bg: t.Accent, Bold: true})
		l.Add(" ", base)
	}
	if a.fassung != "" {
		l.Add(" Fassung vom "+germanDate(a.fassung)+" ", Attr{Fg: t.BadgeFg, Bg: t.Badges["badge-bgbl"], Bold: true})
		l.Add(" ", base)
	}
	if a.viewBadge != "" {
		l.Add(" "+a.viewBadge+" ", Attr{Fg: t.BadgeFg, Bg: t.Badges["badge-text"], Bold: true})
		l.Add(" ", base)
	}
	if a.watchChanged > 0 {
		l.Add(fmt.Sprintf(" ● %d geändert ", a.watchChanged), Attr{Fg: t.BadgeFg, Bg: t.Badges["badge-watch"], Bold: true})
		l.Add(" ", base)
	}
	if f := a.find(); f != nil && f.Counter() != "" {
		// before the title: long titles (EuGH) would cut it off
		l.Add(" Treffer "+f.Counter()+" · n/p ", Attr{Fg: t.HlFg, Bg: t.Accent, Bold: true})
		l.Add(" ", base)
	}
	if p := a.reader.CursorPart(); p != nil {
		d := p.Doc
		l.Add(d.Title, Attr{Fg: t.Fg, Bg: t.Panel, Bold: true})
		if d.Heading != nil && *d.Heading != "" {
			l.Add(" – "+*d.Heading, base)
		}
		if st := a.reader.Status(); st != "" {
			l.Add(" · "+st, Attr{Fg: t.Muted, Bg: t.Panel})
		}
	} else if a.status != "" {
		l.Add(a.status, Attr{Fg: t.Muted, Bg: t.Panel})
	}
	return l.Fit(a.w, base).Render(base)
}

func (a *App) renderFooter() string {
	t := a.theme
	base := Attr{Fg: t.Muted, Bg: t.Panel}
	npLabel := "§"
	if a.FindActive() {
		npLabel = "Treffer"
	}
	keys := [][2]string{{"/", "Suche"}, {"^P", "Projekte"}, {"+", "Griffband"}, {"m", "Markierungen"},
		{"r", "Verweise"}, {"n/p", npLabel}, {"v", "Auswahl"}, {"1-4", "Marker"}, {"t", "Split"},
		{"F2", "Befehle"}, {"?", "Hilfe"}, {"q", "Ende"}}
	if a.split() {
		keys = [][2]string{{"Tab", "andere Seite"}, {"t/Esc", "Split zu"}, {"/", "Suche"}, {"n/p", npLabel},
			{"^F", "Suche"}, {"r", "Verweise"}, {"v", "Auswahl"}, {"1-4", "Marker"}, {"F2", "Befehle"},
			{"?", "Hilfe"}, {"q", "Ende"}}
	}
	if v := a.vview; v != nil && a.focus == "reader" {
		keys = [][2]string{{"c", "Vergleich"}, {"<>", "Fassung"}, {"d", "Diff"}}
		if v.cmp != nil {
			keys = [][2]string{{"s", "side/Markup"}, {"c", "Vergleich aus"}, {"<>", "Fassung"}, {"d", "Diff"}}
			if v.cmp.kind != "current" {
				keys = [][2]string{{"s", "side/Markup"}, {"<>", "Fassung"}, {"c", "mit geltender"}}
			}
			if v.cmp.kind == "watch" {
				keys = [][2]string{{"s", "side/Markup"}}
			}
		}
		if a.split() {
			keys = append([][2]string{{"Tab", "andere Seite"}}, keys...)
		}
		keys = append(keys, [][2]string{{"Esc", "zum §"}, {"n/p", npLabel}, {"^F", "Suche"}, {"/", "Suche"},
			{"F2", "Befehle"}, {"?", "Hilfe"}, {"q", "Ende"}}...)
	}
	switch a.focus {
	case "toc":
		keys = [][2]string{{"↑↓", "wählen"}, {"Enter", "öffnen"}, {"Tab", "Fokus"}, {"Esc", "zurück"}, {"?", "Hilfe"}}
	case "griff":
		keys = [][2]string{{"↑↓", "wählen"}, {"Enter", "öffnen"}, {"Entf", "entfernen"}, {"Tab", "Fokus"}, {"?", "Hilfe"}}
	}
	l := Line{}
	for _, k := range keys {
		l.Add(" "+k[0], Attr{Fg: t.AccentText, Bg: t.Panel, Bold: true})
		l.Add(" "+k[1]+" ", base)
	}
	return l.Fit(a.w, base).Render(base)
}

func (a *App) renderToast(tt toast) string {
	t := a.theme
	w := min(56, max(20, a.w/2))
	c := t.Primary
	switch tt.severity {
	case "error":
		c = t.Error
	case "warning":
		c = t.Warning
	}
	base := Attr{Fg: t.Fg, Bg: t.Surface}
	var rows []Line
	if tt.title != "" {
		rows = append(rows, Text(tt.title, Attr{Fg: c, Bg: t.Surface, Bold: true}))
	}
	for _, s := range wrapPlain(tt.text, w-4) {
		rows = append(rows, Text(s, base))
	}
	var out []string
	edge := Attr{Fg: c, Bg: t.Surface}
	for _, r := range rows {
		l := Text("▌ ", edge)
		l.AddLine(r.Fit(w-3, base))
		l.Add(" ", base)
		out = append(out, l.Render(base))
	}
	return strings.Join(out, "\n")
}

// wrapPlain wraps text at spaces into lines of at most width runes.
func wrapPlain(s string, width int) []string {
	var out []string
	for _, para := range strings.Split(s, "\n") {
		for _, w := range wrapOffsets([]rune(para), max(8, width), 0, 0) {
			out = append(out, string([]rune(para)[w[0]:w[1]]))
		}
	}
	return out
}

func germanDate(iso string) string {
	if t, err := time.Parse("2006-01-02", iso); err == nil {
		return t.Format("02.01.2006")
	}
	return iso
}

func (r *Reader) wantColKeep(key string) {
	if key != "j" && key != "k" && key != "up" && key != "down" {
		r.wantCol = -1
	}
}

// openBrowser opens the document of the § under the cursor (or copies the link over SSH).
func (a *App) openBrowser() tea.Cmd {
	p := a.reader.CursorPart()
	if p == nil {
		return nil
	}
	url := p.Doc.Source
	if url == "" {
		return nil
	}
	if os.Getenv("SSH_CONNECTION") != "" {
		return tea.Batch(tea.SetClipboard(url), a.toastCmd("", "Link kopiert (SSH): "+url, "info"))
	}
	return func() tea.Msg {
		if err := openURL(url); err != nil {
			return resultMsg{handle: func(a *App, _ json.RawMessage, _ error) tea.Cmd {
				return tea.Batch(tea.SetClipboard(url), a.toastCmd("", "Browser nicht startbar – Link kopiert", "warning"))
			}}
		}
		return nil
	}
}
