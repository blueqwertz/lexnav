package ui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

const searchTimeout = 60 * time.Second

// frame draws the common overlay box: title in the top border, hints in the bottom border.
func (a *App) frame(title, hints string, width int, body []Line) string {
	t := a.theme
	width = max(20, min(width, a.w))
	inner := width - 4
	maxBody := max(3, a.h*92/100-2)
	if len(body) > maxBody {
		body = body[:maxBody]
	}
	bc := Attr{Fg: t.Accent, Bg: t.Surface}
	base := Attr{Fg: t.Fg, Bg: t.Surface}
	topL := Text("╭─", bc)
	if title != "" {
		topL.Add(" "+truncate(title, inner-4)+" ", Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
	}
	topL.Add(strings.Repeat("─", max(0, width-1-topL.Width())), bc)
	topL.Add("╮", bc)
	out := []string{topL.Render(base)}
	for _, b := range body {
		l := Text("│ ", bc)
		l.AddLine(b.Fit(inner, base))
		l.Add(" │", bc)
		out = append(out, l.Render(base))
	}
	bot := Text("╰─", bc)
	if hints != "" {
		bot.Add(" "+truncate(hints, inner-4)+" ", Attr{Fg: t.Muted, Bg: t.Surface})
	}
	bot.Add(strings.Repeat("─", max(0, width-1-bot.Width())), bc)
	bot.Add("╯", bc)
	out = append(out, bot.Render(base))
	return strings.Join(out, "\n")
}

func (a *App) overlayWidth(wide bool) int {
	if wide && a.w >= 110 {
		return min(140, a.w*96/100)
	}
	return max(min(50, a.w), min(100, a.w*96/100))
}

func (a *App) listHeight(reserved int) int {
	return max(3, min(a.h*60/100, a.h*92/100-2-reserved))
}

func (a *App) badge(label string) Line {
	t := a.theme
	l := label
	if r := []rune(l); len(r) > 7 {
		l = string(r[:7])
	}
	return Text(fmt.Sprintf(" %-7s ", l), Attr{Fg: t.BadgeFg, Bg: t.Badge(label), Bold: true})
}

func (a *App) muted() Attr   { return Attr{Fg: a.theme.Muted, Bg: a.theme.Surface} }
func (a *App) surface() Attr { return Attr{Fg: a.theme.Fg, Bg: a.theme.Surface} }

func (a *App) selRow(l Line, selected bool) Line {
	if !selected {
		return l
	}
	l.Style(0, len(l.r), func(at *Attr) { at.Bg = a.theme.Select })
	return l
}

// ====================================================================== quick search

type quickSearch struct {
	in         Input
	understood []rpc.Query
	history    []rpc.HistoryRow
	shown      []rpc.HistoryRow
	list       List
	busy       bool
	err        string
	cancel     context.CancelFunc
	seq        int
}

func (q *quickSearch) Name() string { return "search" }
func (q *quickSearch) Busy() bool   { return q.busy }

func (a *App) openQuickSearch(initial string) tea.Cmd {
	if o := a.top(); o != nil && o.Name() == "search" {
		return nil
	}
	q := &quickSearch{in: NewInput("533 abgb · 4 Ob 8/25t · rv 951 xxvii · estr rz 102 · art 6 dsgvo · C-311/18", initial)}
	q.list.Cursor = -1
	a.push(q)
	return tea.Batch(a.call("history", map[string]any{"limit": 30}, typed(func(a *App, h []rpc.HistoryRow, err error) tea.Cmd {
		q.history = h
		q.filter()
		return nil
	})), q.parse(a))
}

func (q *quickSearch) filter() {
	low := strings.ToLower(strings.TrimSpace(q.in.String()))
	q.shown = q.shown[:0]
	for _, h := range q.history {
		if low == "" || strings.Contains(strings.ToLower(h.Query), low) || strings.Contains(strings.ToLower(h.Label), low) {
			q.shown = append(q.shown, h)
		}
		if len(q.shown) == 12 {
			break
		}
	}
	q.list = List{N: len(q.shown), Cursor: -1}
}

func (q *quickSearch) parse(a *App) tea.Cmd {
	q.seq++
	seq := q.seq
	text := q.in.String()
	if strings.TrimSpace(text) == "" {
		q.understood = nil
		return nil
	}
	return a.call("parse", map[string]any{"text": text}, typed(func(a *App, r struct {
		Queries []rpc.Query `json:"queries"`
	}, err error) tea.Cmd {
		if seq == q.seq && err == nil {
			q.understood = r.Queries
		}
		return nil
	}))
}

func (q *quickSearch) Update(a *App, msg tea.Msg) tea.Cmd {
	switch m := msg.(type) {
	case tea.PasteMsg:
		q.in.Insert(m.Content)
		q.err = ""
		q.filter()
		return q.parse(a)
	case tea.KeyPressMsg:
		s := m.String()
		switch s {
		case "esc":
			if q.cancel != nil {
				q.cancel()
			}
			a.pop()
			return nil
		case "enter":
			text := strings.TrimSpace(q.in.String())
			if q.list.Cursor >= 0 && q.list.Cursor < len(q.shown) {
				text = q.shown[q.list.Cursor].Query
				q.in.Set(text)
			}
			if text == "" || q.busy {
				return nil
			}
			return q.start(a, text)
		case "up", "down", "pgup", "pgdown":
			q.list.Move(s, 12)
			return nil
		case "tab":
			if q.list.N > 0 {
				q.list.Move("down", 12)
			}
			return nil
		}
		changed, _ := q.in.Key(s, m.Text)
		if changed {
			q.err = ""
			q.filter()
			return q.parse(a)
		}
	}
	return nil
}

func (q *quickSearch) start(a *App, text string) tea.Cmd {
	q.busy, q.err = true, ""
	ctx, cancel := context.WithTimeout(context.Background(), searchTimeout)
	q.cancel = cancel
	return tea.Batch(a.startSpin(), a.callCtx(ctx, "search", map[string]any{"text": text, "context": a.searchContext()},
		typed(func(a *App, out rpc.Outcome, err error) tea.Cmd {
			cancel()
			q.busy, q.cancel = false, nil
			if a.top() != q { // closed (Esc) meanwhile
				return nil
			}
			switch {
			case errors.Is(err, context.Canceled):
				return nil
			case errors.Is(err, context.DeadlineExceeded):
				q.err = fmt.Sprintf("Zeitüberschreitung nach %d s – Server antwortet nicht.", int(searchTimeout.Seconds()))
				return nil
			case err != nil:
				q.err = "Fehler: " + errText(err)
				return nil
			case !out.OK:
				q.err = out.Message
				if q.err == "" {
					q.err = "Keine Treffer."
				}
				return nil
			}
			a.pop()
			return a.handleOutcome(out, openCtx{})
		})))
}

func (q *quickSearch) View(a *App) string {
	t := a.theme
	w := a.overlayWidth(false)
	inner := w - 4
	body := []Line{q.in.View(inner, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel})}
	und := Line{}
	if len(q.understood) > 0 {
		u := q.understood[0]
		und.Add("→ ", a.muted())
		und.AddLine(a.badge(u.BadgeLabel))
		und.Add(" "+u.Label, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		if u.Note != "" {
			und.Add("  · "+u.Note, a.muted())
		}
		if len(q.understood) > 1 {
			und.Add("  (sonst: "+q.understood[1].BadgeLabel+")", a.muted())
		}
		last := q.understood[len(q.understood)-1]
		if last.Kind == "search" && a.hello != nil && a.hello.AI.Available {
			und.Add("  · "+rpc.S(a.hello.AI.Name)+" versucht es genauer", a.muted())
		}
	} else {
		und.Add("Tippe ein Zitat, eine Geschäftszahl oder Stichworte.", a.muted())
	}
	body = append(body, und)
	if q.busy {
		body = append(body, Text(a.spinner()+" sucht …", Attr{Fg: t.AccentText, Bg: t.Surface}))
	}
	if q.err != "" {
		for _, s := range wrapPlain(q.err, inner) {
			body = append(body, Text(s, Attr{Fg: t.Error, Bg: t.Surface, Bold: true}))
		}
	}
	if len(q.shown) > 0 {
		body = append(body, Line{}, Text("Zuletzt gesucht", Attr{Fg: t.Muted, Bg: t.Surface, Bold: true}))
		for i, h := range q.shown {
			l := Line{}
			l.Add(h.Query, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
			if h.Label != "" && !strings.EqualFold(h.Label, h.Query) {
				l.Add("  "+h.Label, a.muted())
			}
			body = append(body, a.selRow(l.Fit(inner, a.surface()), i == q.list.Cursor))
		}
	}
	hints := "Enter suchen · ↑↓ Verlauf · Esc schließen"
	if q.busy {
		hints = "sucht … · Esc abbrechen"
	}
	return a.frame("Quick Search", hints, w, body)
}

// ====================================================================== results

type resultItem struct {
	law *rpc.Law
	hit *rpc.Hit
}

type resultsOverlay struct {
	title      string
	purpose    string // outcome | refs | jud | versions
	out        rpc.Outcome
	items      []resultItem
	shown      []int
	list       List
	filter     Input
	showFilter bool
	onPick     func(a *App, it resultItem) tea.Cmd
	extra      func(a *App, it resultItem, key string) (tea.Cmd, bool)
	hints      string
	loading    bool
}

func (r *resultsOverlay) Name() string { return "results" }
func (r *resultsOverlay) Busy() bool   { return r.loading }

func newOutcomeResults(out rpc.Outcome) *resultsOverlay {
	r := &resultsOverlay{purpose: "outcome", out: out}
	for i := range out.Laws {
		r.items = append(r.items, resultItem{law: &out.Laws[i]})
	}
	for i := range out.Hits {
		r.items = append(r.items, resultItem{hit: &out.Hits[i]})
	}
	r.title = fmt.Sprintf("%s – %d Treffer", out.Note, len(r.items))
	if out.Message != "" {
		r.title += " · " + out.Message
	}
	r.init()
	return r
}

func newRefsResults(title string, hits []rpc.Hit) *resultsOverlay {
	r := &resultsOverlay{purpose: "refs", title: title}
	for i := range hits {
		r.items = append(r.items, resultItem{hit: &hits[i]})
	}
	r.init()
	r.extra = func(a *App, it resultItem, k string) (tea.Cmd, bool) {
		if it.hit == nil {
			return nil, false
		}
		if it.hit.MetaString("history") != "" && (k == "enter" || k == "right" || k == "space") {
			return a.expandHistory(r, it), true
		}
		if it.hit.MetaString("history") != "" && k == "d" {
			a.pop()
			return a.diffPrevious(), true
		}
		if _, ok := hitVersion(*it.hit); ok && k == "d" {
			// versions are listed newest first: the next version entry is the older one
			pos := -1
			for i, x := range r.items {
				if x.hit == it.hit {
					pos = i
				}
			}
			var list []rpc.Version
			for _, x := range r.items {
				if v, ok := hitVersion(*x.hit); ok {
					list = append([]rpc.Version{v}, list...)
				}
			}
			cur, _ := hitVersion(*it.hit)
			for i := pos + 1; i < len(r.items); i++ {
				if old, ok := hitVersion(*r.items[i].hit); ok {
					idx := 0
					for n := range list {
						if list[n].DocID == cur.DocID {
							idx = n
						}
					}
					a.pop()
					return a.openDiff(old, cur, list, idx), true
				}
			}
			return a.noEarlier(cur), true
		}
		return nil, false
	}
	r.hints = "Enter öffnen/aufklappen · d Diff zur vorigen Fassung · Esc schließen"
	return r
}

func (r *resultsOverlay) init() {
	r.filter = NewInput("filtern …", "")
	r.showFilter = len(r.items) > 6
	r.refilter()
}

func haystack(it resultItem) string {
	if it.law != nil {
		return strings.ToLower(rpc.S(it.law.Abbr) + " " + rpc.S(it.law.Title) + " " + rpc.S(it.law.Typ))
	}
	h := it.hit
	return strings.ToLower(strings.Join([]string{rpc.S(h.Section), rpc.S(h.Abbr), rpc.S(h.GZ), h.Title,
		h.Subtitle, rpc.S(h.Date)}, " "))
}

func (r *resultsOverlay) refilter() {
	words := strings.Fields(strings.ToLower(r.filter.String()))
	r.shown = r.shown[:0]
	for i, it := range r.items {
		hay := haystack(it)
		ok := true
		for _, w := range words {
			if !strings.Contains(hay, w) {
				ok = false
				break
			}
		}
		if ok {
			r.shown = append(r.shown, i)
		}
	}
	r.list = List{N: len(r.shown), Cursor: 0}
	if len(r.shown) == 0 {
		r.list.Cursor = -1
	}
}

func (r *resultsOverlay) current() (resultItem, bool) {
	if r.list.Cursor < 0 || r.list.Cursor >= len(r.shown) {
		return resultItem{}, false
	}
	return r.items[r.shown[r.list.Cursor]], true
}

func (r *resultsOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		if p, ok := msg.(tea.PasteMsg); ok {
			r.showFilter = true
			r.filter.Insert(p.Content)
			r.refilter()
		}
		return nil
	}
	s := m.String()
	h := a.listHeight(10)
	if it, ok := r.current(); ok && r.extra != nil {
		if cmd, handled := r.extra(a, it, s); handled {
			return cmd
		}
	}
	switch s {
	case "esc":
		a.pop()
		return nil
	case "enter":
		if it, ok := r.current(); ok {
			a.pop()
			if r.onPick != nil {
				return r.onPick(a, it)
			}
			return a.pickResult(r, it)
		}
		return nil
	case "up", "down", "pgup", "pgdown", "home", "end":
		r.list.Move(s, h)
		return nil
	}
	if changed, consumed := r.filter.Key(s, m.Text); consumed {
		if s == "space" && !r.showFilter {
			return nil
		}
		r.showFilter = true
		if changed {
			r.refilter()
		}
	}
	return nil
}

func (a *App) hitLine(it resultItem, width int) Line {
	t := a.theme
	l := Line{}
	if it.law != nil {
		l.AddLine(a.badge("Gesetz"))
		l.Add(fmt.Sprintf(" %-10s ", rpc.S(it.law.Abbr)), Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		l.Add(rpc.S(it.law.Title), a.surface())
		if ty := rpc.S(it.law.Typ); ty != "" {
			l.Add("  ["+ty+"]", a.muted())
		}
		return l.Fit(width, a.surface())
	}
	h := it.hit
	l.AddLine(a.badge(h.BadgeLabel))
	l.Add(" ", a.surface())
	if sec := rpc.S(h.Section); sec != "" {
		l.Add(sec+" "+rpc.S(h.Abbr)+"  ", Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
	} else if gz := rpc.S(h.GZ); gz != "" {
		l.Add(gz+"  ", Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
	}
	l.Add(truncate(h.Title, 160), a.surface())
	if d := rpc.S(h.Date); d != "" && rpc.S(h.Section) == "" {
		l.Add("  "+d, a.muted())
	}
	if h.Subtitle != "" && (h.Kind == "law" || h.Kind == "bgbl" || h.Meta["version"] != nil) {
		l.Add("  "+h.Subtitle, a.muted())
	}
	return l.Fit(width, a.surface())
}

func (a *App) hitPreview(it resultItem, width int) []Line {
	t := a.theme
	var out []Line
	add := func(s string, at Attr) {
		for _, ln := range wrapPlain(s, width) {
			out = append(out, Text(ln, at))
		}
	}
	if it.law != nil {
		l := a.badge("Gesetz")
		l.Add(" "+rpc.S(it.law.Abbr), Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		out = append(out, l)
		add(rpc.S(it.law.Title), a.surface())
		if ty := rpc.S(it.law.Typ); ty != "" {
			add(ty, a.muted())
		}
		add("Gesetzesnummer "+it.law.Gesetzesnummer, a.muted())
		return out
	}
	h := it.hit
	l := a.badge(h.BadgeLabel)
	head := strings.TrimSpace(rpc.S(h.Section) + " " + rpc.S(h.Abbr))
	if head == "" {
		head = rpc.S(h.GZ)
	}
	if head != "" {
		l.Add(" "+head, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
	}
	out = append(out, l)
	add(h.Title, a.surface())
	for _, kv := range [][2]string{{"", h.Subtitle}, {"GZ ", rpc.S(h.GZ)}, {"Datum ", rpc.S(h.Date)}, {"", h.MetaString("snippet")}} {
		if kv[1] != "" && !(kv[0] == "GZ " && kv[1] == head) {
			add(kv[0]+kv[1], a.muted())
		}
	}
	if u := rpc.S(h.WebURL); u != "" {
		add(u, Attr{Fg: t.Muted, Bg: t.Surface, Underline: true})
	}
	return out
}

func (r *resultsOverlay) View(a *App) string {
	t := a.theme
	wide := a.w >= 110
	w := a.overlayWidth(true)
	inner := w - 4
	var body []Line
	if r.showFilter {
		body = append(body, r.filter.View(inner, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel}))
	}
	h := a.listHeight(len(body) + 9)
	r.list.Clamp(h)
	listW := inner
	if wide {
		listW = inner * 3 / 5
	}
	var rows []Line
	if len(r.shown) == 0 {
		msg := "Keine Treffer"
		if r.filter.String() != "" {
			msg += " für den Filter"
		}
		rows = append(rows, Text(msg, Attr{Fg: t.Muted, Bg: t.Surface, Italic: true}))
	}
	for i := r.list.Offset; i < len(r.shown) && i < r.list.Offset+h; i++ {
		rows = append(rows, a.selRow(a.hitLine(r.items[r.shown[i]], listW), i == r.list.Cursor))
	}
	var prev []Line
	if it, ok := r.current(); ok {
		pw := inner
		if wide {
			pw = inner - listW - 3
		}
		prev = a.hitPreview(it, pw)
	}
	if wide {
		n := max(len(rows), min(len(prev), h))
		for i := 0; i < n; i++ {
			l := Line{}
			if i < len(rows) {
				l.AddLine(rows[i].Fit(listW, a.surface()))
			} else {
				l.AddLine(Line{}.Fit(listW, a.surface()))
			}
			l.Add(" │ ", Attr{Fg: t.Panel, Bg: t.Surface})
			if i < len(prev) {
				l.AddLine(prev[i])
			}
			body = append(body, l)
		}
	} else {
		body = append(body, rows...)
		if len(prev) > 0 {
			body = append(body, Text(strings.Repeat("─", inner), Attr{Fg: t.Panel, Bg: t.Surface}))
			if len(prev) > 8 {
				prev = prev[:8]
			}
			body = append(body, prev...)
		}
	}
	hints := r.hints
	if hints == "" {
		hints = "Enter öffnen · ↑↓ wählen · tippen filtert · Esc schließen"
	}
	if r.loading {
		hints = a.spinner() + " lädt … · " + hints
	}
	return a.frame(r.title, hints, w, body)
}

// ====================================================================== projects

type projectsOverlay struct {
	list    List
	in      Input
	inFocus bool
	confirm int64
	msg     string
}

func (p *projectsOverlay) Name() string { return "projects" }

func (a *App) openProjects() tea.Cmd {
	o := &projectsOverlay{in: NewInput("Neues Projekt: Name eingeben + Enter", "")}
	o.in.Focused = false
	o.list = List{N: len(a.lib.Projects)}
	for i, p := range a.lib.Projects {
		if p.ID == a.lib.Active {
			o.list.Cursor = i
		}
	}
	a.push(o)
	return a.loadLibrary("")
}

func (p *projectsOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	s := m.String()
	p.list.N = len(a.lib.Projects)
	done := func(op string, data map[string]any) tea.Cmd {
		a.pop()
		data["op"] = op
		return a.call("projects", data, typed(func(a *App, l rpc.Library, err error) tea.Cmd {
			return a.setLibrary(l, err)
		}))
	}
	switch s {
	case "esc":
		a.pop()
		return nil
	case "tab", "shift+tab":
		p.inFocus = !p.inFocus
		p.in.Focused = p.inFocus
		return nil
	}
	if p.inFocus {
		if s == "enter" {
			if name := strings.TrimSpace(p.in.String()); name != "" {
				return done("new", map[string]any{"name": name})
			}
			return nil
		}
		p.in.Key(s, m.Text)
		return nil
	}
	if p.list.Move(s, a.listHeight(6)) {
		p.confirm, p.msg = 0, ""
		return nil
	}
	c := p.list.Cursor
	if c < 0 || c >= len(a.lib.Projects) {
		return nil
	}
	pr := a.lib.Projects[c]
	switch s {
	case "enter":
		return done("open", map[string]any{"id": pr.ID})
	case "delete", "ctrl+d", "backspace":
		if p.confirm == pr.ID {
			return done("delete", map[string]any{"id": pr.ID})
		}
		p.confirm = pr.ID
		p.msg = "„" + pr.Name + "“ löschen? Nochmal Entf drücken."
	default:
		if m.Text != "" && s != "space" { // typing starts a new project name
			p.inFocus, p.in.Focused = true, true
			p.in.Key(s, m.Text)
		}
	}
	return nil
}

func (p *projectsOverlay) View(a *App) string {
	t := a.theme
	w := a.overlayWidth(false)
	inner := w - 4
	var body []Line
	h := a.listHeight(6)
	p.list.N = len(a.lib.Projects)
	p.list.Clamp(h)
	for i := p.list.Offset; i < len(a.lib.Projects) && i < p.list.Offset+h; i++ {
		pr := a.lib.Projects[i]
		cur := pr.ID == a.lib.Active
		l := Line{}
		if cur {
			l.Add("● ", Attr{Fg: t.AccentText, Bg: t.Surface, Bold: true})
			l.Add(pr.Name, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		} else {
			l.Add("  "+pr.Name, a.surface())
		}
		l.Add(fmt.Sprintf("  %d Register", pr.Count), a.muted())
		body = append(body, a.selRow(l.Fit(inner, a.surface()), i == p.list.Cursor && !p.inFocus))
	}
	if p.msg != "" {
		body = append(body, Text(p.msg, Attr{Fg: t.Rz, Bg: t.Surface, Bold: true}))
	}
	body = append(body, Line{}, p.in.View(inner, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel}))
	return a.frame("Projekte", "Enter öffnen · Entf löschen · Tab → neues Projekt · Esc schließen", w, body)
}

// ====================================================================== highlights overview

type highlightsOverlay struct {
	rows       []rpc.HighlightRow
	shown      []int
	list       List
	filter     Input
	showFilter bool
}

func (o *highlightsOverlay) Name() string { return "highlights" }

func (a *App) openHighlights() tea.Cmd {
	return a.call("highlights_all", nil, typed(func(a *App, rows []rpc.HighlightRow, err error) tea.Cmd {
		if err != nil {
			return a.toastCmd("", errText(err), "error")
		}
		o := &highlightsOverlay{rows: rows, filter: NewInput("filtern …", ""), showFilter: len(rows) > 6}
		o.refilter()
		a.push(o)
		return nil
	}))
}

func (o *highlightsOverlay) refilter() {
	words := strings.Fields(strings.ToLower(o.filter.String()))
	o.shown = o.shown[:0]
	for i, r := range o.rows {
		hay := strings.ToLower(r.Where + " " + r.Text)
		ok := true
		for _, w := range words {
			if !strings.Contains(hay, w) {
				ok = false
			}
		}
		if ok {
			o.shown = append(o.shown, i)
		}
	}
	keep := o.list.Cursor
	o.list = List{N: len(o.shown), Cursor: max(0, min(keep, len(o.shown)-1))}
	if len(o.shown) == 0 {
		o.list.Cursor = -1
	}
}

func (o *highlightsOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	s := m.String()
	switch s {
	case "esc":
		a.pop()
		return nil
	case "up", "down", "pgup", "pgdown", "home", "end":
		o.list.Move(s, a.listHeight(10))
		return nil
	case "delete":
		if o.list.Cursor >= 0 {
			i := o.shown[o.list.Cursor]
			id := o.rows[i].ID
			o.rows = append(o.rows[:i], o.rows[i+1:]...)
			o.refilter()
			a.dropMark(id)
			return a.call("marks_remove", map[string]any{"ids": []int64{id}}, nil)
		}
		return nil
	case "enter":
		if o.list.Cursor >= 0 {
			r := o.rows[o.shown[o.list.Cursor]]
			a.pop()
			a.loading++
			return tea.Batch(a.startSpin(), a.call("highlight_open", map[string]any{"id": r.ID},
				typed(func(a *App, op rpc.Opened, err error) tea.Cmd {
					a.loading--
					if err != nil {
						return a.toastCmd("Fehler beim Laden", errText(err), "error")
					}
					return a.applyOpened(op, openCtx{})
				})))
		}
		return nil
	}
	if changed, consumed := o.filter.Key(s, m.Text); consumed && s != "space" {
		o.showFilter = true
		if changed {
			o.refilter()
		}
	}
	return nil
}

func (o *highlightsOverlay) View(a *App) string {
	t := a.theme
	w := a.overlayWidth(true)
	inner := w - 4
	var body []Line
	if o.showFilter {
		body = append(body, o.filter.View(inner, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel}))
	}
	h := a.listHeight(len(body) + 9)
	o.list.Clamp(h)
	if len(o.shown) == 0 {
		msg := "Noch keine Markierungen. Im Text: v (Auswahl) → 1-4"
		if len(o.rows) > 0 {
			msg = "Kein Treffer für den Filter"
		}
		body = append(body, Text(msg, Attr{Fg: t.Muted, Bg: t.Surface, Italic: true}))
	}
	for i := o.list.Offset; i < len(o.shown) && i < o.list.Offset+h; i++ {
		r := o.rows[o.shown[i]]
		l := Text("  ", Attr{Bg: t.HL(r.Color)})
		l.Add(fmt.Sprintf(" %-18s ", truncate(r.Where, 18)), Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		l.Add(strings.ReplaceAll(r.Text, "\n", " "), a.surface())
		body = append(body, a.selRow(l.Fit(inner, a.surface()), i == o.list.Cursor))
	}
	if o.list.Cursor >= 0 {
		r := o.rows[o.shown[o.list.Cursor]]
		body = append(body, Text(strings.Repeat("─", inner), Attr{Fg: t.Panel, Bg: t.Surface}))
		l := Text(" "+HlNames[max(1, min(4, r.Color))]+" ", Attr{Fg: t.HlFg, Bg: t.HL(r.Color)})
		l.Add("  "+r.Where, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		body = append(body, l)
		for i, s := range wrapPlain(r.Text, inner) {
			if i >= 5 {
				break
			}
			body = append(body, Text(s, a.surface()))
		}
		if r.Note != nil && *r.Note != "" {
			body = append(body, Text(*r.Note, Attr{Fg: t.Fg, Bg: t.Surface, Italic: true}))
		}
	}
	return a.frame(fmt.Sprintf("Markierungen (%d)", len(o.rows)), "Enter öffnen · Entf löschen · tippen filtert · Esc schließen", w, body)
}

// ====================================================================== help

type helpOverlay struct{ scroll int }

func (h *helpOverlay) Name() string { return "help" }

func newHelp() *helpOverlay { return &helpOverlay{} }

func (h *helpOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	switch m.String() {
	case "esc", "q", "?", "f1":
		a.pop()
	case "down", "j":
		h.scroll++
	case "up", "k":
		h.scroll = max(0, h.scroll-1)
	case "pgdown", "space":
		h.scroll += 10
	case "pgup":
		h.scroll = max(0, h.scroll-10)
	}
	return nil
}

func (h *helpOverlay) View(a *App) string {
	t := a.theme
	w := a.overlayWidth(false)
	lines := strings.Split(strings.TrimRight(HelpText, "\n"), "\n")
	maxRows := max(3, a.h*92/100-2)
	h.scroll = max(0, min(h.scroll, len(lines)-maxRows))
	var body []Line
	for _, s := range lines[h.scroll:] {
		if strings.HasPrefix(s, "#") {
			body = append(body, Text(strings.TrimPrefix(s, "# "), Attr{Fg: t.AccentText, Bg: t.Surface, Bold: true}))
			continue
		}
		body = append(body, Text(s, a.surface()))
	}
	return a.frame("Hilfe", "↑↓ scrollen · Esc / q / ? schließen", w, body)
}

// ====================================================================== command palette (F2)

type paletteCmd struct {
	name, help string
	run        func(a *App) tea.Cmd
}

type paletteOverlay struct {
	cmds  []paletteCmd
	shown []int
	list  List
	in    Input
}

func (p *paletteOverlay) Name() string { return "palette" }

func (a *App) paletteCommands() []paletteCmd {
	return []paletteCmd{
		{"Darstellung: hell", "helles Theme (gespeichert)", func(a *App) tea.Cmd { return a.SetMode("light") }},
		{"Darstellung: dunkel", "dunkles Theme (gespeichert)", func(a *App) tea.Cmd { return a.SetMode("dark") }},
		{"Darstellung: automatisch", "nach Terminal-Hintergrund", func(a *App) tea.Cmd { return a.SetMode("auto") }},
		{"Projekte", "Projekt wählen / anlegen", func(a *App) tea.Cmd { return a.openProjects() }},
		{"Markierungen", "alle Markierungen", func(a *App) tea.Cmd { return a.openHighlights() }},
		{"Im Gesetz springen", "Strg+G – § nach Nummer oder Überschrift", func(a *App) tea.Cmd { return a.openLawNav(true) }},
		{"Im Gesetz suchen", "Strg+F – Volltext im offenen Gesetz", func(a *App) tea.Cmd { return a.openLawNav(false) }},
		{"Verweise", "r – BGBl, Judikatur, RV, EU", func(a *App) tea.Cmd { return a.references() }},
		{"Fassungen dieses §", "f – Historie, frühere/spätere Fassung, Diff", func(a *App) tea.Cmd { return a.openFassungen() }},
		{"Fassung zum Stichtag", "D – Gesetz/§ zu einem Datum", func(a *App) tea.Cmd { return a.openLawAt() }},
		{"Judikatur zum §", "J – OGH/VwGH/VfGH/BVwG, neueste zuerst", func(a *App) tea.Cmd { return a.openJudikatur() }},
		{"Beobachten ein/aus", "W – § bzw. Gesetz auf der Watchlist", func(a *App) tea.Cmd { return a.watchToggle() }},
		{"Gesetz beobachten ein/aus", "ganzes offenes Gesetz auf der Watchlist", func(a *App) tea.Cmd { return a.watchToggleWhat(true) }},
		{"Watchlist", "Strg+W – geändert seit letztem Besuch", func(a *App) tea.Cmd { return a.openWatchlist() }},
		{"Watchlist jetzt prüfen", "neue BGBl seit dem letzten Besuch?", func(a *App) tea.Cmd { return a.watchCheck(true) }},
		{"Zitat kopieren", "y – z. B. § 879 ABGB idF BGBl I 2018/32 (OSC 52)", func(a *App) tea.Cmd { return a.copyCitation() }},
		{"Inhaltsverzeichnis ein/aus", "Strg+B", func(a *App) tea.Cmd { a.tocHidden = !a.tocHidden; return nil }},
		{"Hilfe", "alle Tasten", func(a *App) tea.Cmd { a.push(newHelp()); return nil }},
		{"Beenden", "ris-navigator schließen", func(a *App) tea.Cmd { return a.quit() }},
	}
}

func (a *App) openPalette() tea.Cmd {
	p := &paletteOverlay{cmds: a.paletteCommands(), in: NewInput("Befehl …", "")}
	p.refilter()
	a.push(p)
	return nil
}

func (p *paletteOverlay) refilter() {
	words := strings.Fields(strings.ToLower(p.in.String()))
	p.shown = p.shown[:0]
	for i, c := range p.cmds {
		hay := strings.ToLower(c.name + " " + c.help)
		ok := true
		for _, w := range words {
			if !strings.Contains(hay, w) {
				ok = false
			}
		}
		if ok {
			p.shown = append(p.shown, i)
		}
	}
	p.list = List{N: len(p.shown), Cursor: 0}
	if len(p.shown) == 0 {
		p.list.Cursor = -1
	}
}

func (p *paletteOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	s := m.String()
	switch s {
	case "esc", "f2":
		a.pop()
		return nil
	case "enter":
		if p.list.Cursor >= 0 {
			c := p.cmds[p.shown[p.list.Cursor]]
			a.pop()
			return c.run(a)
		}
		return nil
	case "up", "down", "pgup", "pgdown":
		p.list.Move(s, a.listHeight(4))
		return nil
	}
	if changed, _ := p.in.Key(s, m.Text); changed {
		p.refilter()
	}
	return nil
}

func (p *paletteOverlay) View(a *App) string {
	t := a.theme
	w := a.overlayWidth(false)
	inner := w - 4
	body := []Line{p.in.View(inner, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel})}
	h := a.listHeight(4)
	p.list.Clamp(h)
	for i := p.list.Offset; i < len(p.shown) && i < p.list.Offset+h; i++ {
		c := p.cmds[p.shown[i]]
		l := Text(c.name, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		l.Add("  "+c.help, a.muted())
		body = append(body, a.selRow(l.Fit(inner, a.surface()), i == p.list.Cursor))
	}
	return a.frame("Befehle", "Enter ausführen · tippen filtert · Esc schließen", w, body)
}

// ====================================================================== Strg+G / Strg+F

type lawNav struct {
	jump     bool
	in       Input
	targets  []rpc.FindTarget
	matches  []rpc.SearchMatch
	list     List
	seq      int
	busy     bool
	status   string
	cancel   context.CancelFunc
	key      string
	label    string
	searched string
}

func (n *lawNav) Name() string { return "lawnav" }
func (n *lawNav) Busy() bool   { return n.busy }

func (a *App) openLawNav(jump bool) tea.Cmd {
	if a.session == nil {
		return a.toastCmd("", "Zuerst ein Gesetz öffnen", "warning")
	}
	if !jump && a.lastSearch != nil && a.lastSearch.key == a.session.Key {
		n := a.lastSearch // reopen with the previous query and hits
		n.list.N = len(n.matches)
		if a.hitIdx >= 0 && a.hitIdx < len(n.matches) {
			n.list.Cursor = a.hitIdx
		}
		a.push(n)
		return nil
	}
	n := &lawNav{jump: jump, key: a.session.Key, label: a.session.Law.Label}
	if jump {
		n.in = NewInput("1295 · § 5a · Art. 7 · Wort aus der Überschrift", "")
	} else {
		n.in = NewInput("Suchtext + Enter (ab der Leseposition)", "")
	}
	n.list.Cursor = -1
	a.push(n)
	return nil
}

func (n *lawNav) stop() {
	if n.cancel != nil {
		n.cancel()
		n.cancel = nil
	}
}

func (n *lawNav) find(a *App) tea.Cmd {
	n.stop()
	n.seq++
	seq := n.seq
	text := n.in.String()
	if strings.TrimSpace(text) == "" {
		n.targets, n.list = nil, List{Cursor: -1}
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	n.cancel = cancel
	n.busy = true
	return tea.Batch(a.startSpin(), a.callCtx(ctx, "session_find", map[string]any{"key": n.key, "text": text},
		typed(func(a *App, ts []rpc.FindTarget, err error) tea.Cmd {
			if seq != n.seq {
				return nil
			}
			n.busy = false
			if err != nil {
				if !errors.Is(err, context.Canceled) {
					n.status = errText(err)
				}
				return nil
			}
			n.targets = ts
			n.list = List{N: len(ts), Cursor: 0}
			if len(ts) == 0 {
				n.list.Cursor = -1
			}
			return nil
		})))
}

func (n *lawNav) search(a *App) tea.Cmd {
	n.stop()
	text := strings.TrimSpace(n.in.String())
	if text == "" {
		return nil
	}
	n.matches, n.list, n.busy, n.status = nil, List{Cursor: -1}, true, "sucht …"
	start := ""
	if p := a.reader.CursorPart(); p != nil {
		start = p.Doc.DocID
	}
	ctx, cancel := context.WithCancel(context.Background())
	n.cancel = cancel
	return tea.Batch(a.startSpin(), a.stream(ctx, "session_search", map[string]any{"key": n.key, "start": start, "text": text},
		func(a *App, raw json.RawMessage) tea.Cmd {
			var ms []rpc.SearchMatch
			if json.Unmarshal(raw, &ms) == nil {
				n.matches = append(n.matches, ms...)
				n.list.N = len(n.matches)
				if n.list.Cursor < 0 && len(n.matches) > 0 {
					n.list.Cursor = 0
				}
				return nil
			}
			var pr struct{ Progress, Total int }
			if json.Unmarshal(raw, &pr) == nil && pr.Total > 0 {
				n.status = fmt.Sprintf("durchsucht %d/%d Bestimmungen …", pr.Progress, pr.Total)
			}
			return nil
		},
		typed(func(a *App, d rpc.SearchDone, err error) tea.Cmd {
			n.busy = false
			if err != nil {
				if !errors.Is(err, context.Canceled) {
					n.status = "Fehler: " + errText(err)
				}
				return nil
			}
			n.status = fmt.Sprintf("%d Treffer im ganzen Gesetz (%d Bestimmungen durchsucht)", len(n.matches), d.Checked)
			if d.Limited {
				n.status += " (erste 250)"
			}
			if d.Failures > 0 {
				n.status += fmt.Sprintf(" · %d nicht ladbar", d.Failures)
			}
			return nil
		})))
}

func (n *lawNav) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		if p, ok := msg.(tea.PasteMsg); ok {
			n.in.Insert(p.Content)
			if n.jump {
				return n.find(a)
			}
		}
		return nil
	}
	s := m.String()
	switch s {
	case "esc":
		n.stop()
		a.pop()
		return nil
	case "up", "down", "pgup", "pgdown":
		n.list.Move(s, a.listHeight(6))
		return nil
	case "enter":
		if n.jump {
			if n.list.Cursor >= 0 && n.list.Cursor < len(n.targets) {
				t := n.targets[n.list.Cursor]
				a.pop()
				return a.jumpTo(t.Index, -1, 0, nil)
			}
			return nil
		}
		if n.list.Cursor >= 0 && n.list.Cursor < len(n.matches) && !n.inputDirty() {
			// the search keeps running in the background: n/N walk through all hits
			a.pop()
			a.lastSearch, a.hitsOn = n, true
			return a.gotoHit(n.list.Cursor)
		}
		n.searched = n.in.String()
		a.hitsOn = false
		return n.search(a)
	}
	if changed, _ := n.in.Key(s, m.Text); changed && n.jump {
		return n.find(a)
	}
	return nil
}

// MatchKindLabel is the type column of a Strg+F hit.
func MatchKindLabel(kind string) string {
	switch kind {
	case "section":
		return "§"
	case "heading":
		return "Überschrift"
	}
	return "Text"
}

// matchLine: type · § · context with the hit highlighted.
func (a *App) matchLine(mt rpc.SearchMatch, width int) Line {
	t := a.theme
	kc := map[string]string{"section": t.Badges["badge-law"], "heading": t.Badges["badge-rv"]}[mt.Kind]
	if kc == "" {
		kc = t.Badges["badge-text"]
	}
	l := Text(fmt.Sprintf(" %-11s ", MatchKindLabel(mt.Kind)), Attr{Fg: t.BadgeFg, Bg: kc, Bold: true})
	l.Add(fmt.Sprintf(" %-9s ", truncate(mt.Entry.Section, 9)), Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
	ex := Text(mt.Excerpt, a.surface())
	if mt.ExcerptEnd > mt.ExcerptStart {
		ex.Style(mt.ExcerptStart, mt.ExcerptEnd, func(at *Attr) {
			at.Fg, at.Bg, at.Bold = t.HlFg, t.Accent, true
		})
		// keep the hit visible: cut the context before it if the line is too narrow
		room := width - l.Width()
		if cut := mt.ExcerptEnd - room + 8; cut > 0 && cut < mt.ExcerptStart {
			ex = Line{r: append([]rune("…"), ex.r[cut:]...), a: append([]Attr{a.surface()}, ex.a[cut:]...)}
		}
	}
	l.AddLine(ex)
	return l.Fit(width, a.surface())
}

func (n *lawNav) inputDirty() bool { return n.searched != n.in.String() }

func (n *lawNav) View(a *App) string {
	t := a.theme
	w := a.overlayWidth(false)
	inner := w - 4
	body := []Line{n.in.View(inner, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel})}
	if n.status != "" || n.busy {
		st := n.status
		if n.busy {
			st = a.spinner() + " " + st
		}
		body = append(body, Text(st, a.muted()))
	}
	h := a.listHeight(6)
	n.list.Clamp(h)
	if n.jump {
		for i := n.list.Offset; i < len(n.targets) && i < n.list.Offset+h; i++ {
			body = append(body, a.selRow(Text(n.targets[i].Label, a.surface()).Fit(inner, a.surface()), i == n.list.Cursor))
		}
		if len(n.targets) == 0 && strings.TrimSpace(n.in.String()) != "" && !n.busy {
			body = append(body, Text("Keine Bestimmung gefunden", Attr{Fg: t.Muted, Bg: t.Surface, Italic: true}))
		}
	} else {
		for i := n.list.Offset; i < len(n.matches) && i < n.list.Offset+h; i++ {
			body = append(body, a.selRow(a.matchLine(n.matches[i], inner), i == n.list.Cursor))
		}
		if len(n.matches) == 0 && !n.busy && n.searched != "" && n.searched == n.in.String() {
			body = append(body, Text("Keine Treffer im Gesetz", Attr{Fg: t.Muted, Bg: t.Surface, Italic: true}))
		}
	}
	title := "Springen · " + n.label
	hints := "tippen filtert · ↑↓ wählen · Enter öffnen · Esc schließen"
	if !n.jump {
		title = "Im ganzen Gesetz suchen · " + n.label
		hints = "Enter suchen / Treffer öffnen · ↑↓ wählen · im Text n/N nächster/voriger Treffer · Esc schließen"
	}
	return a.frame(title, hints, w, body)
}
