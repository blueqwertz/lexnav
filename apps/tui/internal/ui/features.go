package ui

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// Brief steps 3/4: amendments (BGBl) per §, versions (Fassungen) + diff, law at a date,
// case law citing a §, watchlist, citation to the clipboard.

// versionView is set while the reader shows one version (or a diff) of a §.
type versionView struct {
	versions []rpc.Version // oldest first
	idx      int
	law      *rpc.Session // the session we came from (to return with Esc)
	lawDoc   string
	diff     bool
	cmp      *comparison // diff / Fassungsvergleich shown (nil: one version)
}

// comparison is a diff in the reader, shown as side-by-side (old left, new right, paragraphs
// level) or as markup (one text, struck red / underlined green); `s` switches.
type comparison struct {
	kind           string // "current" (viewed Fassung ↔ geltende) | "previous" (d) | "watch"
	old, new       rpc.Version
	markup         *rpc.Doc  // word diff as one text
	side           *rpc.Side // nil: bridge < 0.3.0 → markup only
	lTitle, rTitle string
}

// sideMinWidth: below this width (terminal, or one side of the split view) side-by-side
// falls back to markup.
const sideMinWidth = 100

func (a *App) normPart() *Part {
	p := a.reader.CursorPart()
	if p == nil || p.Doc.Kind != "norm" || p.Doc.Hit == nil || rpc.S(p.Doc.Hit.Gesetzesnummer) == "" {
		return nil
	}
	return p
}

// ---------------------------------------------------------------------- references: history

// expandHistory turns the "Fassungen dieses §" entry of a results list into the versions.
func (a *App) expandHistory(r *resultsOverlay, it resultItem) tea.Cmd {
	docID := it.hit.MetaString("history")
	if docID == "" {
		return nil
	}
	if it.hit.Meta["expanded"] == true {
		return nil
	}
	it.hit.Meta["expanded"] = true
	r.loading = true
	return tea.Batch(a.startSpin(), a.call("norm_history", map[string]any{"doc_id": docID},
		typed(func(a *App, vs []rpc.Version, err error) tea.Cmd {
			r.loading = false
			if err != nil {
				it.hit.Meta["expanded"] = false
				return a.toastCmd("", "Fassungen nicht ladbar: "+errText(err), "error")
			}
			pos := 0
			for i, x := range r.items {
				if x.hit == it.hit {
					pos = i + 1
				}
			}
			var add []resultItem
			for i := len(vs) - 1; i >= 0; i-- {
				add = append(add, resultItem{hit: versionHit(vs[i], docID)})
			}
			r.items = append(r.items[:pos], append(add, r.items[pos:]...)...)
			cur := r.list.Cursor
			r.refilter()
			r.list.Cursor = min(cur+1, len(r.shown)-1)
			it.hit.Subtitle = fmt.Sprintf("%d Fassungen · Enter öffnet · c Vergleich mit geltender · d Diff zur vorigen", len(vs))
			return nil
		})))
}

// versionHit makes a list entry from a version (meta.version keeps the full record).
func versionHit(v rpc.Version, base string) *rpc.Hit {
	raw, _ := json.Marshal(v)
	var vm map[string]any
	_ = json.Unmarshal(raw, &vm)
	title := "  ↳ " + v.Label
	return &rpc.Hit{DocID: "ver:" + v.DocID, Kind: "norm", Title: title, BadgeLabel: "Fassung",
		Meta: map[string]any{"version": vm, "base": base}}
}

func hitVersion(h rpc.Hit) (rpc.Version, bool) {
	var v rpc.Version
	raw, err := json.Marshal(h.Meta["version"])
	if err != nil || h.Meta["version"] == nil {
		return v, false
	}
	return v, json.Unmarshal(raw, &v) == nil
}

func (a *App) openVersionHit(h rpc.Hit) tea.Cmd {
	v, ok := hitVersion(h)
	if !ok || v.Hit == nil {
		return nil
	}
	base := h.MetaString("base")
	if base == "" {
		return a.openVersion(v, nil, 0)
	}
	// all versions of the § (cached in the bridge), so that c (Vergleich) and < > work
	return a.call("norm_history", map[string]any{"doc_id": base}, typed(func(a *App, vs []rpc.Version, err error) tea.Cmd {
		for i := range vs {
			if err == nil && vs[i].DocID == v.DocID {
				return a.openVersion(vs[i], vs, i)
			}
		}
		return a.openVersion(v, nil, 0)
	}))
}

// openVersion shows one version of a § in the reader ("Fassung … " in the header).
func (a *App) openVersion(v rpc.Version, list []rpc.Version, idx int) tea.Cmd {
	if v.Hit == nil {
		return nil
	}
	a.loading++
	back := a.session
	backDoc := ""
	if p := a.reader.CursorPart(); p != nil {
		backDoc = p.Doc.DocID
	}
	if a.vview != nil {
		back, backDoc = a.vview.law, a.vview.lawDoc
	}
	return tea.Batch(a.startSpin(), a.call("norm_version", map[string]any{"hit": v.Hit}, typed(func(a *App, d rpc.Doc, err error) tea.Cmd {
		a.loading--
		if err != nil {
			return a.toastCmd("Fehler beim Laden", errText(err), "error")
		}
		cmd := a.applyOpened(rpc.Opened{Kind: "doc", Doc: &d}, openCtx{})
		a.vview = &versionView{versions: list, idx: idx, law: back, lawDoc: backDoc}
		a.viewBadge = "Fassung " + versionSpan(v)
		switch {
		case v.Future:
			a.viewBadge += " (künftig)"
		case v.Current:
			a.viewBadge += " (geltend)"
		}
		return cmd
	})))
}

// ---------------------------------------------------------------------- Fassungen overlay (f)

func (a *App) openFassungen() tea.Cmd {
	if a.vview != nil && len(a.vview.versions) > 0 {
		return a.showVersions(a.vview.versions, a.vview.lawDoc)
	}
	p := a.normPart()
	if p == nil {
		return a.toastCmd("", "Fassungen gibt es für Bestimmungen eines Gesetzes (§ / Artikel)", "warning")
	}
	docID := p.Doc.DocID
	a.loading++
	return tea.Batch(a.startSpin(), a.call("norm_history", map[string]any{"doc_id": docID}, typed(func(a *App, vs []rpc.Version, err error) tea.Cmd {
		a.loading--
		if err != nil {
			return a.toastCmd("", "Fassungen nicht ladbar: "+errText(err), "error")
		}
		if len(vs) == 0 {
			return a.toastCmd("", "Keine Fassungen gefunden", "warning")
		}
		return a.showVersions(vs, docID)
	})))
}

func (a *App) showVersions(vs []rpc.Version, base string) tea.Cmd {
	title := "Fassungen"
	if p := a.reader.CursorPart(); p != nil {
		title = "Fassungen · " + strings.Split(p.Doc.Title, " · ")[0]
	}
	r := &resultsOverlay{purpose: "versions", title: fmt.Sprintf("%s · %d", title, len(vs)),
		hints: "Enter öffnen · c Vergleich mit geltender · d Diff zur vorigen · Esc schließen"}
	for i := len(vs) - 1; i >= 0; i-- {
		r.items = append(r.items, resultItem{hit: versionHit(vs[i], base)})
	}
	r.init()
	for i, it := range r.items {
		if v, _ := hitVersion(*it.hit); v.Current {
			r.list.Cursor = i
		}
	}
	idxOf := func(it resultItem) int {
		v, _ := hitVersion(*it.hit)
		for i := range vs {
			if vs[i].DocID == v.DocID {
				return i
			}
		}
		return -1
	}
	r.onPick = func(a *App, it resultItem) tea.Cmd {
		i := idxOf(it)
		if i < 0 {
			return nil
		}
		return a.openVersion(vs[i], vs, i)
	}
	r.extra = func(a *App, it resultItem, k string) (tea.Cmd, bool) {
		i := idxOf(it)
		if i < 0 {
			return nil, false
		}
		switch k {
		case "d":
			if i == 0 {
				return a.noEarlier(vs[0]), true
			}
			a.pop()
			return a.openDiff(vs[i-1], vs[i], vs, i), true
		case "c":
			if cur := currentIdx(vs); cur < 0 || cur == i {
				return a.nothingToCompare(cur), true
			}
			a.pop()
			return a.openCompare(vs, i), true
		}
		return nil, false
	}
	a.push(r)
	return nil
}

// openDiff shows what changed old → new (d: the version before) – side-by-side or markup.
func (a *App) openDiff(old, new rpc.Version, list []rpc.Version, idx int) tea.Cmd {
	title := fmt.Sprintf("%s · Änderungen %s → %s", new.Section, germanDate(old.ValidFrom), germanDate(new.ValidFrom))
	if new.Change != nil {
		title += " · " + new.Change.Label
	}
	c := &comparison{kind: "previous", old: old, new: new,
		lTitle: "Fassung " + versionSpan(old), rTitle: "Fassung " + versionSpan(new)}
	if new.Current {
		c.rTitle = "geltende Fassung " + versionSpan(new)
	}
	return a.loadCompare(c, title, list, idx)
}

func currentIdx(vs []rpc.Version) int {
	for i := range vs {
		if vs[i].Current {
			return i
		}
	}
	return -1
}

// nothingToCompare: c on the geltende Fassung (or without one in the RIS).
func (a *App) nothingToCompare(cur int) tea.Cmd {
	if cur < 0 {
		return a.toastCmd("", "Keine geltende Fassung im RIS – nichts zu vergleichen", "info")
	}
	return a.toastCmd("", "Geltende Fassung – nichts zu vergleichen", "info")
}

// openCompare: Fassungsvergleich of version i with the geltende Fassung (older left, newer
// right – for a future version the geltende is the older one).
func (a *App) openCompare(list []rpc.Version, i int) tea.Cmd {
	cur := currentIdx(list)
	if cur < 0 || cur == i || i < 0 || i >= len(list) {
		return a.nothingToCompare(cur)
	}
	v, g := list[i], list[cur]
	c := &comparison{kind: "current", old: v, new: g,
		lTitle: "Fassung " + versionSpan(v), rTitle: "geltende Fassung " + versionSpan(g)}
	if i > cur {
		c.old, c.new = g, v
		c.lTitle, c.rTitle = "geltende Fassung "+versionSpan(g), "künftige Fassung "+versionSpan(v)
	}
	what := g.Section
	if g.Hit != nil && rpc.S(g.Hit.Abbr) != "" {
		what += " " + rpc.S(g.Hit.Abbr)
	}
	title := what + " · Vergleich mit der geltenden Fassung"
	return a.loadCompare(c, title, list, i)
}

// compareCurrent is c in the text: viewed Fassung ↔ geltende; in the Vergleich again → back
// to the Fassung alone.
func (a *App) compareCurrent() tea.Cmd {
	v := a.vview
	if v == nil {
		return a.toastCmd("", "Fassungsvergleich: zuerst eine ältere Fassung öffnen (f bzw. r → Fassungen)", "info")
	}
	if v.cmp != nil && v.cmp.kind == "current" && v.idx < len(v.versions) {
		return a.openVersion(v.versions[v.idx], v.versions, v.idx)
	}
	if len(v.versions) == 0 || v.idx >= len(v.versions) {
		return a.toastCmd("", "Vergleich mit der geltenden Fassung: zuerst eine Fassung öffnen (f)", "info")
	}
	if cur := currentIdx(v.versions); cur < 0 || cur == v.idx {
		return a.nothingToCompare(cur)
	}
	return a.openCompare(v.versions, v.idx)
}

// loadCompare fetches the word diff plus the side-by-side rows (one call) and shows them.
func (a *App) loadCompare(c *comparison, title string, list []rpc.Version, idx int) tea.Cmd {
	back, backDoc := a.session, ""
	if p := a.reader.CursorPart(); p != nil {
		backDoc = p.Doc.DocID
	}
	if a.vview != nil {
		back, backDoc = a.vview.law, a.vview.lawDoc
	}
	a.loading++
	return tea.Batch(a.startSpin(), a.call("norm_diff", map[string]any{"a": c.old.DocID, "b": c.new.DocID, "title": title, "side": true},
		typed(func(a *App, d rpc.Doc, err error) tea.Cmd {
			a.loading--
			if err != nil {
				return a.toastCmd("", "Diff nicht möglich: "+errText(err), "error")
			}
			c.side, d.Side = d.Side, nil
			c.markup = &d
			a.vview = &versionView{versions: list, idx: idx, law: back, lawDoc: backDoc, diff: true, cmp: c}
			return a.showCompare(true)
		})))
}

// compareLayout: what the comparison shows now – "side" or "markup" (chosen layout, but
// markup when the terminal is too narrow or the bridge sent no side-by-side rows).
func (a *App) compareLayout() string {
	v := a.vview
	if v == nil || v.cmp == nil || v.cmp.side == nil || a.cmpLayout == "markup" || a.cmpWidth() < sideMinWidth {
		return "markup"
	}
	return "side"
}

// showCompare puts the comparison into the reader in the current layout (cursor stays at
// the same paragraph where it can).
func (a *App) showCompare(announce bool) tea.Cmd {
	v := a.vview
	if v == nil || v.cmp == nil {
		return nil
	}
	c := v.cmp
	keep := ""
	if a.single != nil && (strings.HasPrefix(a.single.DocID, "cmp:") || strings.HasPrefix(a.single.DocID, "diff:")) {
		_, b, _ := a.reader.CursorBlock()
		if b >= 0 && b < len(a.single.Blocks) {
			keep = a.single.Blocks[b].Text
		}
	}
	layout := a.compareLayout()
	var cmd tea.Cmd
	if layout == "side" {
		doc := c.side.Doc
		info := &rpc.DiffInfo{A: c.old.DocID, B: c.new.DocID}
		if c.markup.Diff != nil {
			info.Added, info.Removed = c.markup.Diff.Added, c.markup.Diff.Removed
		}
		var left []rpc.DiffMark
		for _, m := range c.side.Marks {
			if m.Side == "old" {
				left = append(left, m)
			} else {
				info.Marks = append(info.Marks, m)
			}
		}
		doc.Diff = info
		cmd = a.applyOpened(rpc.Opened{Kind: "doc", Doc: &doc}, openCtx{})
		a.reader.SetSide(&SideView{Left: c.side.Left, Marks: left, LTitle: c.lTitle, RTitle: c.rTitle})
	} else {
		doc := *c.markup
		cmd = a.applyOpened(rpc.Opened{Kind: "doc", Doc: &doc}, openCtx{})
	}
	a.vview = v
	a.layout()
	if keep != "" {
		k := []rune(keep)
		a.reader.GotoText(string(k[:min(len(k), 40)]), 0)
		a.syncTOC(false)
	}
	a.viewBadge = a.compareBadge()
	if announce && layout == "markup" && a.cmpLayout != "markup" && c.side != nil {
		if a.split() {
			return tea.Batch(cmd, a.toastCmd("", "Split-Ansicht: zu schmal für side-by-side – Markup", "info"))
		}
		return tea.Batch(cmd, a.toastCmd("", fmt.Sprintf("Zu schmal für side-by-side (< %d Spalten) – Markup", sideMinWidth), "info"))
	}
	return cmd
}

// compareBadge: "Fassung 01.03.1991 ↔ geltend · +12 −5 · side-by-side" (header).
func (a *App) compareBadge() string {
	c := a.vview.cmp
	counts := ""
	if c.markup != nil && c.markup.Diff != nil {
		counts = fmt.Sprintf("+%d −%d", c.markup.Diff.Added, c.markup.Diff.Removed)
	}
	layout := "side-by-side"
	if a.compareLayout() == "markup" {
		layout = "Markup"
	}
	switch c.kind {
	case "current":
		what := "Fassung " + germanDate(c.old.ValidFrom) + " ↔ geltend"
		if c.new.Future {
			what = "geltend ↔ künftig ab " + germanDate(c.new.ValidFrom)
		}
		return what + " · " + counts + " · " + layout
	}
	return "Diff " + counts + " · " + layout
}

// toggleCompareLayout is s in a comparison: side-by-side ↔ markup (remembered).
func (a *App) toggleCompareLayout() tea.Cmd {
	v := a.vview
	if v == nil || v.cmp == nil {
		return a.toastCmd("", "s wechselt im Vergleich zwischen side-by-side und Markup – c vergleicht mit der geltenden Fassung", "info")
	}
	if v.cmp.side == nil {
		return a.toastCmd("", "Side-by-side braucht eine neuere Bridge (uv sync) – Markup", "warning")
	}
	if a.cmpLayout == "markup" {
		a.cmpLayout = "side"
	} else {
		a.cmpLayout = "markup"
	}
	save := a.call("set_setting", map[string]any{"key": "compare_layout", "value": a.cmpLayout}, nil)
	if a.cmpLayout == "side" && a.cmpWidth() < sideMinWidth {
		a.viewBadge = a.compareBadge()
		return tea.Batch(save, a.toastCmd("", fmt.Sprintf("Side-by-side gewählt – braucht ≥ %d Spalten, bis dahin Markup", sideMinWidth), "info"))
	}
	return tea.Batch(save, a.showCompare(false))
}

// relayoutCompare: after a resize the comparison may have to change between side and markup.
func (a *App) relayoutCompare() tea.Cmd {
	if a.vview == nil || a.vview.cmp == nil {
		return nil
	}
	if (a.reader.Side != nil) != (a.compareLayout() == "side") {
		return a.showCompare(true)
	}
	return nil
}

// stepVersion: < / > while a version is shown → older / newer version (diff stays a diff).
func (a *App) stepVersion(d int) tea.Cmd {
	v := a.vview
	if v == nil || len(v.versions) == 0 {
		return nil
	}
	i := v.idx + d
	if i < 0 || i >= len(v.versions) {
		if i < 0 {
			return a.noEarlier(v.versions[0])
		}
		return a.toastCmd("", "Keine spätere Fassung im RIS", "info")
	}
	if v.cmp != nil && v.cmp.kind == "current" {
		if v.versions[i].Current {
			return tea.Batch(a.openVersion(v.versions[i], v.versions, i),
				a.toastCmd("", "Geltende Fassung – nichts zu vergleichen", "info"))
		}
		return a.openCompare(v.versions, i)
	}
	if v.diff {
		if i == 0 {
			return a.noEarlier(v.versions[0])
		}
		return a.openDiff(v.versions[i-1], v.versions[i], v.versions, i)
	}
	return a.openVersion(v.versions[i], v.versions, i)
}

// backToLaw: Esc in a version/diff view returns to the § in the law.
func (a *App) backToLaw() tea.Cmd {
	v := a.vview
	if v == nil || v.law == nil {
		return nil
	}
	a.vview = nil
	law := v.law.Law
	return a.openLaw(law, nil, v.lawDoc, false, openCtx{})
}

// ---------------------------------------------------------------------- law at a date (D)

type dateOverlay struct {
	in  Input
	err string
}

func (d *dateOverlay) Name() string { return "date" }

var reDate = regexp.MustCompile(`^\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\s*$`)

// ParseDate: TT.MM.JJJJ or JJJJ-MM-TT → ISO.
func ParseDate(s string) (string, bool) {
	if m := reDate.FindStringSubmatch(s); m != nil {
		t, err := time.Parse("2.1.2006", m[1]+"."+m[2]+"."+m[3])
		if err == nil {
			return t.Format("2006-01-02"), true
		}
	}
	if t, err := time.Parse("2006-01-02", strings.TrimSpace(s)); err == nil {
		return t.Format("2006-01-02"), true
	}
	return "", false
}

func (a *App) openLawAt() tea.Cmd {
	if a.session == nil && a.vview == nil {
		return a.toastCmd("", "Zuerst ein Gesetz öffnen", "warning")
	}
	if a.session != nil && a.session.Law.Source != "ris" {
		return a.toastCmd("", "Fassungen zum Stichtag gibt es für Bundesrecht (RIS)", "warning")
	}
	a.push(&dateOverlay{in: NewInput("TT.MM.JJJJ, z. B. 01.01.2015", "")})
	return nil
}

func (d *dateOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	switch m.String() {
	case "esc":
		a.pop()
		return nil
	case "enter":
		iso, ok := ParseDate(d.in.String())
		if !ok {
			d.err = "Datum als TT.MM.JJJJ eingeben"
			return nil
		}
		a.pop()
		return a.lawAt(iso)
	}
	if ch, _ := d.in.Key(m.String(), m.Text); ch {
		d.err = ""
	}
	return nil
}

func (d *dateOverlay) View(a *App) string {
	t := a.theme
	w := min(a.overlayWidth(false), 70)
	body := []Line{d.in.View(w-4, Attr{Fg: t.Fg, Bg: t.Panel}, Attr{Fg: t.Muted, Bg: t.Panel}),
		Text("Das Gesetz in der an diesem Tag geltenden Fassung, am selben §.", a.muted())}
	if d.err != "" {
		body = append(body, Text(d.err, Attr{Fg: t.Error, Bg: t.Surface, Bold: true}))
	}
	return a.frame("Fassung zum Stichtag", "Enter öffnen · Esc schließen", w, body)
}

func (a *App) lawAt(iso string) tea.Cmd {
	s := a.session
	if s == nil && a.vview != nil {
		s = a.vview.law
	}
	if s == nil {
		return nil
	}
	section := ""
	if p := a.reader.CursorPart(); p != nil && p.Doc.Hit != nil {
		section = rpc.S(p.Doc.Hit.Section)
	}
	a.loading++
	law := s.Law
	return tea.Batch(a.startSpin(), a.call("law_at", map[string]any{"law": law, "date": iso, "section": section},
		typed(func(a *App, o rpc.Opened, err error) tea.Cmd {
			a.loading--
			if err != nil {
				return a.toastCmd("Fehler beim Laden", errText(err), "error")
			}
			if o.Empty {
				return a.toastCmd("", law.Label+": am "+germanDate(iso)+" keine geltenden Bestimmungen", "warning")
			}
			o.Kind = "law"
			return a.applyOpened(o, openCtx{note: law.Label + " · Fassung vom " + germanDate(iso)})
		})))
}

// ---------------------------------------------------------------------- Judikatur (J)

func (a *App) openJudikatur() tea.Cmd {
	p := a.normPart()
	if p == nil {
		return a.toastCmd("", "Judikatur gibt es zu Bestimmungen eines Gesetzes (§ / Artikel)", "warning")
	}
	what := strings.Split(p.Doc.Title, " · ")[0]
	r := &resultsOverlay{purpose: "jud", title: "Judikatur zu " + what, loading: true,
		hints: "Enter öffnen · tippen filtert · neueste zuerst · Esc schließen"}
	r.init()
	a.push(r)
	add := func(hits []rpc.Hit) {
		for i := range hits {
			h := hits[i]
			r.items = append(r.items, resultItem{hit: &h})
		}
		sortByDate(r.items)
		cur := r.list.Cursor
		r.refilter()
		if cur > 0 {
			r.list.Cursor = min(cur, len(r.shown)-1)
		}
	}
	return tea.Batch(a.startSpin(), a.stream(context.Background(), "judikatur", map[string]any{"doc_id": p.Doc.DocID},
		func(a *App, raw json.RawMessage) tea.Cmd {
			var ev struct {
				Hits []rpc.Hit `json:"hits"`
			}
			if json.Unmarshal(raw, &ev) == nil {
				add(ev.Hits)
			}
			return nil
		},
		typed(func(a *App, res struct {
			Norm string    `json:"norm"`
			Hits []rpc.Hit `json:"hits"`
		}, err error) tea.Cmd {
			r.loading = false
			if err != nil {
				return a.toastCmd("", "Judikatur nicht ladbar: "+errText(err), "error")
			}
			if len(r.items) == 0 { // came from the cache: no events
				add(res.Hits)
			}
			r.title = fmt.Sprintf("Judikatur zu %s · %d", what, len(r.items))
			if len(r.items) == 0 {
				r.title = "Keine Judikatur zu " + what + " (Norm " + res.Norm + ")"
			}
			return nil
		})))
}

func sortByDate(items []resultItem) {
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && rpc.S(items[j].hit.Date) > rpc.S(items[j-1].hit.Date); j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
}

// ---------------------------------------------------------------------- watchlist (W, Strg+W)

func (a *App) watchToggle() tea.Cmd { return a.watchToggleWhat(false) }

func (a *App) watchToggleWhat(law bool) tea.Cmd {
	if a.fassung != "" || a.vview != nil {
		return a.toastCmd("", "Beobachten geht nur in der geltenden Fassung (Esc bzw. § neu öffnen)", "warning")
	}
	data := map[string]any{}
	if law {
		if a.session == nil || a.session.Law.Source != "ris" {
			return a.toastCmd("", "Beobachten geht für Bundesrecht (RIS)", "warning")
		}
		data["key"], data["law"] = a.session.Key, true
	} else {
		p := a.normPart()
		if p == nil {
			return a.toastCmd("", "Beobachten geht für Bestimmungen eines Gesetzes (§ / Artikel)", "warning")
		}
		data["doc_id"] = p.Doc.DocID
	}
	return a.call("watch_toggle", data, typed(func(a *App, r struct {
		Watching bool        `json:"watching"`
		Label    string      `json:"label"`
		List     []rpc.Watch `json:"list"`
	}, err error) tea.Cmd {
		if err != nil {
			return a.toastCmd("", errText(err), "error")
		}
		a.watches = r.List
		a.countChanged()
		if r.Watching {
			return a.toastCmd("", r.Label+" wird beobachtet (Strg+W: Watchlist)", "info")
		}
		return a.toastCmd("", r.Label+" nicht mehr beobachtet", "info")
	}))
}

func (a *App) countChanged() {
	a.watchChanged = 0
	for _, w := range a.watches {
		if w.Changed {
			a.watchChanged++
		}
	}
}

// watchCheck runs at start (asynchronous, never blocking): changed → badge + toast.
func (a *App) watchCheck(force bool) tea.Cmd {
	return a.stream(context.Background(), "watch_check", map[string]any{"force": force}, nil,
		typed(func(a *App, r struct {
			List    []rpc.Watch `json:"list"`
			Changed int         `json:"changed"`
		}, err error) tea.Cmd {
			if err != nil {
				return nil
			}
			before := a.watchChanged
			a.watches = r.List
			a.countChanged()
			if a.watchChanged > 0 && a.watchChanged != before {
				return a.toastCmd("Watchlist", fmt.Sprintf("%d beobachtete Bestimmung(en) geändert – Strg+W", a.watchChanged), "warning")
			}
			if force {
				return a.toastCmd("", "Watchlist geprüft", "info")
			}
			return nil
		}))
}

type watchOverlay struct {
	list List
	busy bool
}

func (w *watchOverlay) Name() string { return "watch" }
func (w *watchOverlay) Busy() bool   { return w.busy }

func (a *App) openWatchlist() tea.Cmd {
	o := &watchOverlay{}
	o.list = List{N: len(a.watches)}
	a.push(o)
	return a.call("watch_list", nil, typed(func(a *App, l []rpc.Watch, err error) tea.Cmd {
		if err == nil {
			a.watches = l
			a.countChanged()
			o.list.N = len(l)
			o.list.Clamp(a.listHeight(6))
		}
		return nil
	}))
}

func (w *watchOverlay) Update(a *App, msg tea.Msg) tea.Cmd {
	m, ok := msg.(tea.KeyPressMsg)
	if !ok {
		return nil
	}
	s := m.String()
	w.list.N = len(a.watches)
	switch s {
	case "esc":
		a.pop()
		return nil
	case "up", "down", "pgup", "pgdown", "home", "end":
		w.list.Move(s, a.listHeight(6))
		return nil
	case "r":
		w.busy = true
		return tea.Batch(a.startSpin(), a.watchCheck(true), func() tea.Msg { return nil })
	}
	c := w.list.Cursor
	if c < 0 || c >= len(a.watches) {
		return nil
	}
	wt := a.watches[c]
	upd := typed(func(a *App, l []rpc.Watch, err error) tea.Cmd {
		if err == nil {
			a.watches = l
			a.countChanged()
			w.list.N = len(l)
			w.list.Clamp(a.listHeight(6))
		}
		return nil
	})
	switch s {
	case "delete", "backspace":
		return a.call("watch_remove", map[string]any{"id": wt.ID}, upd)
	case "s":
		return a.call("watch_seen", map[string]any{"id": wt.ID}, upd)
	case "enter":
		a.pop()
		seen := a.call("watch_seen", map[string]any{"id": wt.ID}, upd)
		law := rpc.Law{Gesetzesnummer: wt.Gnr, Label: wt.Label, Source: "ris"}
		if wt.Kind == "norm" && wt.Changed && wt.OldDoc != nil && wt.NewDoc != nil && *wt.OldDoc != *wt.NewDoc {
			old := rpc.Version{DocID: *wt.OldDoc, Section: rpc.S(wt.Section), ValidFrom: "bisher"}
			nv := rpc.Version{DocID: *wt.NewDoc, Section: rpc.S(wt.Section), ValidFrom: "jetzt"}
			return tea.Batch(seen, a.openDiffIDs(old, nv, wt.Label+" · geändert seit letztem Besuch · "+wt.Detail))
		}
		if wt.Kind == "norm" && wt.NewDoc != nil {
			return tea.Batch(seen, a.openLaw(law, nil, *wt.NewDoc, false, openCtx{}))
		}
		return tea.Batch(seen, a.openLaw(law, nil, "", true, openCtx{}))
	}
	return nil
}

// openDiffIDs: diff of two documents by id with a given title (watchlist).
func (a *App) openDiffIDs(old, new rpc.Version, title string) tea.Cmd {
	a.vview = nil
	c := &comparison{kind: "watch", old: old, new: new, lTitle: "zuletzt gesehen", rTitle: "jetzt geltend"}
	return a.loadCompare(c, title, nil, 0)
}

func (w *watchOverlay) View(a *App) string {
	t := a.theme
	width := a.overlayWidth(true)
	inner := width - 4
	var body []Line
	if len(a.watches) == 0 {
		body = append(body, Text("Noch nichts beobachtet. Im Text: W (§) · F2 → „Gesetz beobachten“", Attr{Fg: t.Muted, Bg: t.Surface, Italic: true}))
	}
	h := a.listHeight(8)
	w.list.N = len(a.watches)
	w.list.Clamp(h)
	for i := w.list.Offset; i < len(a.watches) && i < w.list.Offset+h; i++ {
		wt := a.watches[i]
		l := Line{}
		if wt.Changed {
			l.AddLine(a.badge("Watch"))
			l.Add(" ", a.surface())
		} else {
			l.Add("          ", a.surface())
		}
		l.Add(fmt.Sprintf("%-18s ", truncate(wt.Label, 18)), Attr{Fg: t.Fg, Bg: t.Surface, Bold: true})
		detail := wt.Detail
		if detail == "" {
			if wt.Kind == "law" {
				detail = "ganzes Gesetz · " + wt.Current
			} else {
				detail = "unverändert"
			}
		}
		l.Add(detail, a.muted())
		body = append(body, a.selRow(l.Fit(inner, a.surface()), i == w.list.Cursor))
	}
	title := "Watchlist"
	if a.watchChanged > 0 {
		title = fmt.Sprintf("Watchlist · %d geändert seit letztem Besuch", a.watchChanged)
	}
	hints := "Enter → Diff/öffnen · s gesehen · Entf entfernen · r jetzt prüfen · Esc schließen"
	if w.busy && a.loading == 0 {
		w.busy = false
	}
	return a.frame(title, hints, width, body)
}

// ---------------------------------------------------------------------- citation (y)

func (a *App) copyCitation() tea.Cmd {
	p := a.reader.CursorPart()
	if p == nil {
		return nil
	}
	c := p.Doc.Citation
	if c == "" {
		c = p.Doc.Title
	}
	return tea.Batch(tea.SetClipboard(c), a.toastCmd("", "Zitat kopiert: "+c, "info"))
}

// versionSpan: the bridge's span; older bridges: same rule ("– heute" only if in force).
func versionSpan(v rpc.Version) string {
	if v.Span != "" {
		return v.Span
	}
	switch {
	case v.ValidTo != nil:
		return germanDate(v.ValidFrom) + " – " + germanDate(*v.ValidTo)
	case v.Current:
		return germanDate(v.ValidFrom) + " – heute"
	}
	return "ab " + germanDate(v.ValidFrom)
}

// noEarlier: toast for `d` when the RIS has no earlier version of the §.
func (a *App) noEarlier(v rpc.Version) tea.Cmd {
	msg := "Keine frühere Fassung im RIS"
	if v.Section != "" {
		msg += " – " + v.Section + " gilt in dieser Fassung seit " + germanDate(v.ValidFrom)
	}
	return a.toastCmd("", msg, "info")
}

// diffPrevious: `d` in the text – what the last amendment changed in the § under the cursor
// (in a version view: the shown version against the one before it).
func (a *App) diffPrevious() tea.Cmd {
	if v := a.vview; v != nil && len(v.versions) > 0 {
		if v.idx <= 0 {
			return a.noEarlier(v.versions[0])
		}
		return a.openDiff(v.versions[v.idx-1], v.versions[v.idx], v.versions, v.idx)
	}
	p := a.normPart()
	if p == nil {
		return a.toastCmd("", "Diff gibt es für Bestimmungen eines Gesetzes (§ / Artikel)", "warning")
	}
	docID := p.Doc.DocID
	a.loading++
	return tea.Batch(a.startSpin(), a.call("norm_history", map[string]any{"doc_id": docID}, typed(func(a *App, vs []rpc.Version, err error) tea.Cmd {
		a.loading--
		if err != nil {
			return a.toastCmd("", "Fassungen nicht ladbar: "+errText(err), "error")
		}
		idx := -1
		for i, v := range vs {
			if v.DocID == docID {
				idx = i
			}
		}
		if idx < 0 {
			for i, v := range vs {
				if v.Current {
					idx = i
				}
			}
		}
		switch {
		case len(vs) == 0:
			return a.toastCmd("", "Keine Fassungen im RIS gefunden", "info")
		case idx <= 0:
			v := vs[max(0, idx)]
			return a.noEarlier(v)
		}
		return a.openDiff(vs[idx-1], vs[idx], vs, idx)
	})))
}
