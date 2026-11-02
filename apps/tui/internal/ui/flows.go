package ui

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"runtime"
	"strings"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// openCtx says what to do after an open succeeded/failed (results list → retry, remember).
type openCtx struct {
	note        string
	results     *resultsOverlay // reopen without the law if it turns out empty
	chosenLaw   *rpc.Law
	rememberFor *rpc.Query
}

// ---------------------------------------------------------------------- search outcome

// handleOutcome opens what a search found (port of the Textual app's handle_outcome).
func (a *App) handleOutcome(out rpc.Outcome, ctx openCtx) tea.Cmd {
	if ctx.note == "" {
		ctx.note = out.Note
	}
	switch {
	case out.OpenHit != nil && out.Law != nil:
		return a.openLaw(*out.Law, out.OpenHit, "", false, ctx)
	case out.OpenHit != nil:
		return a.openDoc(*out.OpenHit, ctx)
	case out.Law != nil && len(out.Laws) == 0 && len(out.Hits) == 0:
		if out.Message != "" {
			return tea.Batch(a.openLaw(*out.Law, nil, "", false, ctx), a.toastCmd("", out.Message, "warning"))
		}
		return a.openLaw(*out.Law, nil, "", false, ctx)
	case len(out.Laws) > 0 || len(out.Hits) > 0:
		a.push(newOutcomeResults(out))
		return nil
	}
	msg := out.Message
	if msg == "" {
		msg = "Nichts gefunden"
	}
	return a.toastCmd("", msg, "warning")
}

// pickResult: something was chosen in a results list.
func (a *App) pickResult(ro *resultsOverlay, it resultItem) tea.Cmd {
	if it.law != nil {
		law := *it.law
		q := ro.out.Query
		if q.Kind == "norm" {
			a.loading++
			return tea.Batch(a.startSpin(), a.call("choose_law", map[string]any{"query": q, "law": law},
				typed(func(a *App, out rpc.Outcome, err error) tea.Cmd {
					a.loading--
					if err != nil {
						return a.toastCmd("Fehler beim Laden", errText(err), "error")
					}
					if !out.OK {
						return a.retryResults(ro, law, out.Message)
					}
					qq := q
					return a.handleOutcome(out, openCtx{note: out.Note, results: ro, chosenLaw: &law, rememberFor: &qq})
				})))
		}
		return a.openLaw(law, nil, "", false, openCtx{note: law.Label, results: ro, chosenLaw: &law})
	}
	h := it.hit
	if h == nil {
		return nil
	}
	if jq, ok := h.Meta["jev_query"]; ok && jq != nil {
		a.loading++
		return tea.Batch(a.startSpin(), a.call("run_query", map[string]any{"query": jq},
			typed(func(a *App, out rpc.Outcome, err error) tea.Cmd {
				a.loading--
				if err != nil {
					return a.toastCmd("Fehler beim Laden", errText(err), "error")
				}
				return a.handleOutcome(out, openCtx{})
			})))
	}
	if ro.purpose == "refs" {
		return a.followReference(*h)
	}
	return a.openDoc(*h, openCtx{})
}

// retryResults shows the list again without a law that turned out empty.
func (a *App) retryResults(ro *resultsOverlay, law rpc.Law, msg string) tea.Cmd {
	if msg == "" {
		msg = law.Label + ": keine geltenden Bestimmungen (aufgehoben?) – bitte anderes Gesetz wählen"
	}
	var laws []rpc.Law
	for _, l := range ro.out.Laws {
		if l.Gesetzesnummer != law.Gesetzesnummer {
			laws = append(laws, l)
		}
	}
	if len(laws) == 0 && len(ro.out.Hits) == 0 {
		return a.toastCmd("", msg, "error")
	}
	out := ro.out
	out.Laws = laws
	a.push(newOutcomeResults(out))
	return a.toastCmd("", msg, "error")
}

func (a *App) followReference(h rpc.Hit) tea.Cmd {
	if name := h.MetaString("law_name"); name != "" {
		a.status = "suche Gesetz „" + name + "“ …"
		a.loading++
		return tea.Batch(a.startSpin(), a.call("open_law_name", map[string]any{"name": name},
			typed(func(a *App, out rpc.Outcome, err error) tea.Cmd {
				a.loading--
				if err != nil {
					return a.toastCmd("Fehler beim Laden", errText(err), "error")
				}
				return a.handleOutcome(out, openCtx{})
			})))
	}
	if v, ok := h.Meta["version"]; ok && v != nil {
		return a.openVersionHit(h)
	}
	if q := h.MetaString("query"); q != "" {
		a.status = "suche „" + q + "“ …"
		return a.searchAndOpen(q)
	}
	return a.openDoc(h, openCtx{})
}

func (a *App) searchAndOpen(q string) tea.Cmd {
	a.loading++
	return tea.Batch(a.startSpin(), a.call("search", map[string]any{"text": q, "context": a.searchContext()},
		typed(func(a *App, out rpc.Outcome, err error) tea.Cmd {
			a.loading--
			if err != nil {
				return a.toastCmd("Fehler beim Laden", errText(err), "error")
			}
			return a.handleOutcome(out, openCtx{})
		})))
}

// searchContext is the compact context for the Jev fallback.
func (a *App) searchContext() map[string]any {
	ctx := map[string]any{}
	p := a.reader.CursorPart()
	if a.session != nil {
		ctx["offenes_gesetz"] = a.session.Law.Label
		if p != nil {
			s := p.Doc.Title
			if p.Doc.Heading != nil && *p.Doc.Heading != "" {
				s += " – " + *p.Doc.Heading
			}
			ctx["offenes_dokument"] = s
		}
	} else if a.single != nil {
		ctx["offenes_dokument"] = truncate(a.single.Title, 120)
	}
	var gb []string
	for _, it := range a.lib.Items {
		if it.Kind == "law" && len(gb) < 12 {
			gb = append(gb, it.Label)
		}
	}
	if len(gb) > 0 {
		ctx["griffband"] = gb
	}
	return ctx
}

// ---------------------------------------------------------------------- opening

func (a *App) openLaw(law rpc.Law, focus *rpc.Hit, focusDoc string, resume bool, ctx openCtx) tea.Cmd {
	a.status = "öffne " + law.Label + " …"
	a.loading++
	data := map[string]any{"law": law, "resume": resume}
	if focus != nil {
		data["focus"] = focus
	}
	if focusDoc != "" {
		data["focus_doc"] = focusDoc
	}
	return tea.Batch(a.startSpin(), a.call("session_open", data, typed(func(a *App, o rpc.Opened, err error) tea.Cmd {
		a.loading--
		if err != nil {
			a.status = ""
			return a.toastCmd("Fehler beim Laden", errText(err), "error")
		}
		o.Kind = "law"
		return a.applyOpened(o, ctx)
	})))
}

func (a *App) openDoc(h rpc.Hit, ctx openCtx) tea.Cmd {
	a.status = "lade " + truncate(h.Title, 50) + " …"
	a.loading++
	return tea.Batch(a.startSpin(), a.call("open_doc", map[string]any{"hit": h}, typed(func(a *App, o rpc.Opened, err error) tea.Cmd {
		a.loading--
		if err != nil {
			a.status = ""
			return a.toastCmd("Fehler beim Laden", errText(err), "error")
		}
		return a.applyOpened(o, ctx)
	})))
}

// applyOpened shows a session window or a single document.
func (a *App) applyOpened(o rpc.Opened, ctx openCtx) tea.Cmd {
	var cmds []tea.Cmd
	if o.Kind != "none" && !o.Empty {
		a.vview, a.viewBadge = nil, ""
		if o.Session == nil || a.lastSearch == nil || a.lastSearch.key != o.Session.Key {
			if a.lastSearch != nil {
				a.lastSearch.stop()
			}
			a.lastSearch, a.hitsOn = nil, false
		}
	}
	switch o.Kind {
	case "none":
		return a.toastCmd("", o.Message, "info")
	case "doc":
		if o.Doc == nil {
			return nil
		}
		a.session, a.single, a.fassung = nil, o.Doc, ""
		a.reader.SetParts([]*Part{{Index: -1, Doc: o.Doc}}, 0, 0, 0)
		a.activeRef = o.Doc.DocID
		a.tocOutline = nil
		for bi, b := range o.Doc.Blocks {
			if b.Style == "h1" || b.Style == "h2" {
				a.tocOutline = append(a.tocOutline, tocItem{truncate(b.Text, 60), 0, bi})
			}
		}
		a.toc = List{N: len(a.tocOutline), Cursor: -1}
		a.summary, a.summaryScroll = nil, 0
		a.summaryVisible = o.Summary
		if o.Summary && o.Doc.Hit != nil {
			a.summaryLoading = true
			cmds = append(cmds, a.loadSummary(*o.Doc.Hit))
		}
	default:
		if o.Empty || o.Session == nil {
			if ctx.results != nil && ctx.chosenLaw != nil {
				return a.retryResults(ctx.results, *ctx.chosenLaw, o.Message)
			}
			a.status = ""
			return a.toastCmd("", o.Message, "error")
		}
		a.session, a.single = o.Session, nil
		a.fassung = ""
		if f, ok := o.Session.Info["fassung"].(string); ok {
			a.fassung = f
		}
		a.summaryVisible, a.summary = false, nil
		parts := a.partsFrom(o.Docs)
		pi := 0
		for i, p := range parts {
			if p.Index == o.Index {
				pi = i
			}
		}
		a.reader.SetParts(parts, pi, 0, 0)
		if o.Anchor != nil && *o.Anchor != "" {
			a.reader.GotoText(*o.Anchor, pi)
		}
		a.activeRef = o.Session.Law.Gesetzesnummer
		a.toc = List{N: len(o.Session.Entries), Cursor: o.Index}
		a.partChanged = ""
		cmds = append(cmds, a.toastErrors(o.Errors))
		key := o.Session.Key
		if !o.Session.Complete {
			cmds = append(cmds, a.loadFullTOC(key))
		} else {
			cmds = append(cmds, a.headings(key))
		}
		cmds = append(cmds, a.prefetch(key, o.Index))
		if ctx.rememberFor != nil && ctx.chosenLaw != nil {
			cmds = append(cmds, a.call("remember_law", map[string]any{"query": ctx.rememberFor, "law": ctx.chosenLaw}, nil))
		}
	}
	a.status = ""
	a.focus = "reader"
	a.layout()
	cmds = append(cmds, a.afterMove())
	if ctx.note != "" {
		cmds = append(cmds, a.toastCmd("", ctx.note, "info"))
	}
	a.syncGriff()
	return tea.Batch(cmds...)
}

func (a *App) partsFrom(docs []rpc.IndexedDoc) []*Part {
	parts := make([]*Part, 0, len(docs))
	for i := range docs {
		d := docs[i].Doc
		parts = append(parts, &Part{Index: docs[i].Index, Doc: &d})
	}
	return parts
}

// toastErrors: one toast per batch of failing §§ (the bridge reports each only once).
func (a *App) toastErrors(errs []string) tea.Cmd {
	if len(errs) == 0 {
		return nil
	}
	more := ""
	if len(errs) > 1 {
		more = fmt.Sprintf(" (+%d weitere)", len(errs)-1)
	}
	return a.toastCmd("Bestimmung nicht ladbar", errs[0]+more, "error")
}

func (a *App) loadFullTOC(key string) tea.Cmd {
	return a.call("session_toc", map[string]any{"key": key}, typed(func(a *App, s rpc.Session, err error) tea.Cmd {
		if err != nil {
			return a.toastCmd("", "Inhaltsverzeichnis unvollständig: "+errText(err), "warning")
		}
		if a.session == nil || a.session.Key != key {
			return nil
		}
		a.session = &s
		for _, p := range a.reader.Parts { // TOC indices changed: re-key loaded parts
			p.Index = s.IndexOf(p.Doc.DocID)
		}
		a.toc.N = len(s.Entries)
		a.syncTOC(true)
		return a.headings(key)
	}))
}

func (a *App) headings(key string) tea.Cmd {
	around := max(0, a.TOCCurrent())
	return a.stream(contextBG(), "session_headings", map[string]any{"key": key, "around": around},
		func(a *App, raw json.RawMessage) tea.Cmd {
			var ev struct {
				Headings []struct {
					Index   int    `json:"index"`
					Heading string `json:"heading"`
					Label   string `json:"label"`
				} `json:"headings"`
			}
			if json.Unmarshal(raw, &ev) != nil || a.session == nil || a.session.Key != key {
				return nil
			}
			for _, h := range ev.Headings {
				if h.Index < len(a.session.Entries) {
					hd := h.Heading
					a.session.Entries[h.Index].Heading = &hd
					a.session.Entries[h.Index].Label = h.Label
				}
			}
			return nil
		}, nil)
}

func (a *App) prefetch(key string, idx int) tea.Cmd {
	return a.call("session_prefetch", map[string]any{"key": key, "index": idx, "radius": 8}, nil)
}

// extend loads the next/previous batch of §§ into the stream.
func (a *App) extend(dir int) tea.Cmd {
	s := a.session
	if s == nil || a.extending != 0 {
		return nil
	}
	lo, hi, ok := a.reader.KeyRange()
	if !ok {
		return nil
	}
	var idxs []int
	if dir > 0 {
		for i := hi + 1; i < min(len(s.Entries), hi+1+batch); i++ {
			idxs = append(idxs, i)
		}
	} else {
		for i := max(0, lo-batch); i < lo; i++ {
			idxs = append(idxs, i)
		}
	}
	if len(idxs) == 0 {
		a.pendingStep, a.pendingPage = 0, 0
		return nil
	}
	a.extending = dir
	key := s.Key
	return a.call("session_docs", map[string]any{"key": key, "indices": idxs}, typed(func(a *App, d rpc.Docs, err error) tea.Cmd {
		a.extending = 0
		if err != nil {
			a.pendingStep, a.pendingPage = 0, 0
			return a.toastCmd("", "Nachladen fehlgeschlagen: "+errText(err), "error")
		}
		if a.session == nil || a.session.Key != key {
			return nil
		}
		parts := a.partsFrom(d.Docs)
		if dir > 0 {
			a.reader.AppendParts(parts)
		} else {
			a.reader.PrependParts(parts)
		}
		if a.pendingStep != 0 {
			a.reader.PartStep(a.pendingStep)
		}
		if a.pendingPage != 0 {
			a.reader.Page(a.pendingPage)
		}
		a.pendingStep, a.pendingPage = 0, 0
		next := idxs[0]
		if dir > 0 {
			next = idxs[len(idxs)-1]
		}
		return tea.Batch(a.toastErrors(d.Errors), a.prefetch(key, next), a.afterMove())
	}))
}

// tocJump opens TOC entry idx (in the stream: scroll there; else load a window around it).
func (a *App) tocJump(idx int) tea.Cmd {
	if a.session == nil {
		if idx >= 0 && idx < len(a.tocOutline) {
			it := a.tocOutline[idx]
			a.reader.GotoBlock(it.part, it.block, 0)
			a.focus = "reader"
		}
		return a.afterMove()
	}
	return a.jumpTo(idx, -1, 0, nil)
}

// jumpTo shows § idx with the cursor on (block, off); temp marks a search hit.
func (a *App) jumpTo(idx, block, off int, temp *TempMark) tea.Cmd {
	s := a.session
	if s == nil || idx < 0 || idx >= len(s.Entries) {
		return nil
	}
	if pi := a.reader.PartIndexOfKey(idx); pi >= 0 {
		a.reader.Parts[pi].Temp = temp
		if block >= 0 {
			a.reader.GotoBlock(pi, block, off)
		} else {
			a.reader.GotoPart(pi)
		}
		a.focus = "reader"
		a.syncTOC(true)
		return a.afterMove()
	}
	var idxs []int
	for i := max(0, idx-1); i < min(len(s.Entries), idx+batch); i++ {
		idxs = append(idxs, i)
	}
	key := s.Key
	a.loading++
	return tea.Batch(a.startSpin(), a.call("session_docs", map[string]any{"key": key, "indices": idxs}, typed(func(a *App, d rpc.Docs, err error) tea.Cmd {
		a.loading--
		if err != nil {
			return a.toastCmd("Fehler beim Laden", errText(err), "error")
		}
		if a.session == nil || a.session.Key != key {
			return nil
		}
		parts := a.partsFrom(d.Docs)
		pi := 0
		for i, p := range parts {
			if p.Index == idx {
				pi = i
				p.Temp = temp
			}
		}
		a.reader.SetParts(parts, pi, max(0, block), off)
		a.focus = "reader"
		a.syncTOC(true)
		return tea.Batch(a.toastErrors(d.Errors), a.prefetch(key, idx), a.afterMove())
	})))
}

func (a *App) loadSummary(h rpc.Hit) tea.Cmd {
	id := h.DocID
	return a.call("summary", map[string]any{"hit": h}, typed(func(a *App, s rpc.Summary, err error) tea.Cmd {
		if a.single == nil || a.single.DocID != id {
			return nil
		}
		a.summaryLoading = false
		if err != nil {
			s = rpc.Summary{Message: "shrinkwrap.legal nicht erreichbar: " + errText(err)}
		}
		a.summary = &s
		return nil
	}))
}

// ---------------------------------------------------------------------- highlights

func (a *App) mark(color int) tea.Cmd {
	spans := a.reader.SelectionSpans()
	a.reader.Anchor = nil
	byPart := map[int][]map[string]int{}
	var order []int
	for _, s := range spans {
		if _, ok := byPart[s.Part]; !ok {
			order = append(order, s.Part)
		}
		byPart[s.Part] = append(byPart[s.Part], map[string]int{"block": s.Block, "start": s.Start, "end": s.End})
	}
	var cmds []tea.Cmd
	for _, pi := range order {
		p := a.reader.Parts[pi]
		id := p.Doc.DocID
		cmds = append(cmds, a.call("marks_add", map[string]any{"doc_id": id, "color": color, "spans": byPart[pi]},
			typed(func(a *App, r struct {
				Highlights []rpc.Highlight `json:"highlights"`
			}, err error) tea.Cmd {
				if err != nil {
					return a.toastCmd("", "Markieren fehlgeschlagen: "+errText(err), "error")
				}
				a.setMarks(id, r.Highlights)
				return nil
			})))
	}
	return tea.Batch(cmds...)
}

func (a *App) setMarks(docID string, hl []rpc.Highlight) {
	for _, p := range a.reader.Parts {
		if p.Doc.DocID == docID {
			p.Doc.Highlights = hl
		}
	}
}

func (a *App) unmark() tea.Cmd {
	p, ids := a.reader.MarksAtCursor()
	if p == nil || len(ids) == 0 {
		return nil
	}
	id := p.Doc.DocID
	return a.call("marks_remove", map[string]any{"doc_id": id, "ids": ids}, typed(func(a *App, r struct {
		Highlights []rpc.Highlight `json:"highlights"`
	}, err error) tea.Cmd {
		if err != nil {
			return a.toastCmd("", errText(err), "error")
		}
		a.setMarks(id, r.Highlights)
		return a.toastCmd("", "Markierung entfernt", "info")
	}))
}

// dropMark removes a highlight id from every loaded part (overview delete).
func (a *App) dropMark(id int64) {
	for _, p := range a.reader.Parts {
		hl := p.Doc.Highlights[:0]
		for _, h := range p.Doc.Highlights {
			if h.ID != id {
				hl = append(hl, h)
			}
		}
		p.Doc.Highlights = hl
	}
}

// ---------------------------------------------------------------------- projects / griffband

func (a *App) loadLibrary(toast string) tea.Cmd {
	return a.call("library", nil, typed(func(a *App, l rpc.Library, err error) tea.Cmd {
		return a.setLibrary(l, err)
	}))
}

func (a *App) setLibrary(l rpc.Library, err error) tea.Cmd {
	if err != nil {
		return a.toastCmd("", "Projekte: "+errText(err), "error")
	}
	a.lib = l
	a.griff.N = len(l.Items)
	a.griff.Clamp(a.geom().mainH - 1)
	return nil
}

func (a *App) projectName() string {
	for _, p := range a.lib.Projects {
		if p.ID == a.lib.Active {
			return p.Name
		}
	}
	return ""
}

func (a *App) syncGriff() {
	for i, it := range a.lib.Items {
		if it.Ref == a.activeRef {
			if a.focus != "griff" {
				a.griff.Cursor = i
			}
			return
		}
	}
}

func (a *App) addToProject() tea.Cmd {
	data := map[string]any{}
	switch {
	case a.session != nil:
		data["key"] = a.session.Key
	case a.single != nil:
		data["doc_id"] = a.single.DocID
	default:
		return nil
	}
	return a.call("project_add_current", data, typed(func(a *App, l rpc.Library, err error) tea.Cmd {
		if err != nil {
			return a.toastCmd("", errText(err), "error")
		}
		a.setLibrary(l, nil)
		a.activeRef = l.Ref
		a.syncGriff()
		return a.toastCmd("", l.Added+" → Griffband", "info")
	}))
}

func (a *App) openGriff(i int) tea.Cmd {
	if i < 0 || i >= len(a.lib.Items) {
		return nil
	}
	it := a.lib.Items[i]
	a.status = "öffne " + it.Label + " …"
	a.loading++
	return tea.Batch(a.startSpin(), a.call("item_open", map[string]any{"id": it.ID}, typed(func(a *App, o rpc.Opened, err error) tea.Cmd {
		a.loading--
		if err != nil {
			a.status = ""
			return a.toastCmd("Fehler beim Laden", errText(err), "error")
		}
		return a.applyOpened(o, openCtx{})
	})))
}

// ---------------------------------------------------------------------- references

func (a *App) references() tea.Cmd {
	p := a.reader.CursorPart()
	data := map[string]any{}
	what := ""
	if a.session != nil {
		data["key"] = a.session.Key
		what = a.session.Law.Label
	}
	if p != nil {
		data["doc_id"] = p.Doc.DocID
		if what == "" {
			what = p.Doc.Title
		}
		if a.session != nil {
			what = p.Doc.Title
		}
	}
	a.loading++
	return tea.Batch(a.startSpin(), a.call("references", data, typed(func(a *App, hits []rpc.Hit, err error) tea.Cmd {
		a.loading--
		if err != nil {
			return a.toastCmd("", "Verweise nicht ladbar: "+errText(err), "error")
		}
		if len(hits) == 0 {
			return a.toastCmd("", "Keine Verweise für dieses Dokument", "warning")
		}
		a.push(newRefsResults("Verweise · "+what, hits))
		return nil
	})))
}

// ---------------------------------------------------------------------- misc

func openURL(url string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", url).Start()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
	}
	return exec.Command("xdg-open", url).Start()
}

func lower(s string) string { return strings.ToLower(s) }

// gotoHit jumps to Strg+F hit i (wraps around); n/N in the reader call it.
func (a *App) gotoHit(i int) tea.Cmd {
	n := a.lastSearch
	if n == nil || len(n.matches) == 0 {
		a.hitsOn = false
		return nil
	}
	i = ((i % len(n.matches)) + len(n.matches)) % len(n.matches)
	a.hitIdx, a.hitsOn = i, true
	n.list.Cursor = i
	mt := n.matches[i]
	for _, p := range a.reader.Parts {
		p.Temp = nil
	}
	if mt.Block < 0 {
		return a.jumpTo(mt.Index, -1, 0, nil)
	}
	return a.jumpTo(mt.Index, mt.Block, mt.Start, &TempMark{mt.Block, mt.Start, mt.End})
}

// hitStatus: "Treffer 3/27 · n/N" while walking through Strg+F hits.
func (a *App) hitStatus() string {
	if !a.hitsOn || a.lastSearch == nil || len(a.lastSearch.matches) == 0 {
		return ""
	}
	more := ""
	if a.lastSearch.busy {
		more = "+"
	}
	return fmt.Sprintf("Treffer %d/%d%s „%s“ · n/N · Esc", a.hitIdx+1, len(a.lastSearch.matches), more,
		truncate(a.lastSearch.searched, 20))
}
