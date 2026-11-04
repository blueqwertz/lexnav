package ui

import (
	"context"
	"fmt"
	"strings"
)

func contextBG() context.Context { return context.Background() }

// renderGriff: Kodex-style register tabs, one coloured row per project item.
func (a *App) renderGriff(g geometry) string {
	t := a.theme
	base := Attr{Fg: t.Fg, Bg: t.Panel}
	rows := []Line{Text(" "+a.projectName(), Attr{Fg: t.Muted, Bg: t.Panel, Bold: true})}
	h := g.mainH - 1
	lw := g.griffW - 3
	if lw < 1 {
		lw = 1
	}
	for i := a.griff.Offset; i < len(a.lib.Items) && len(rows) <= h; i++ {
		it := a.lib.Items[i]
		tab := t.Tab(i)
		active := it.Ref == a.activeRef
		label := it.Label
		if label == "" {
			label = "?"
		}
		l := Line{}
		l.Add("▌", Attr{Fg: tab, Bg: t.Panel})
		la := Attr{Fg: tab, Bg: t.Panel, Bold: true}
		if active {
			la = Attr{Fg: t.HlFg, Bg: tab, Bold: true}
		}
		if a.focus == "griff" && i == a.griff.Cursor {
			la.Reverse = !la.Reverse
		}
		l.AddLine(Text(truncate(label, lw), la).Fit(lw, la))
		if i < 9 {
			l.Add(fmt.Sprintf("%d", i+1), Attr{Fg: t.Muted, Bg: t.Panel})
		}
		rows = append(rows, l)
	}
	if len(a.lib.Items) == 0 && g.griffW >= 10 {
		rows = append(rows, Text(" + Gesetz", Attr{Fg: t.Muted, Bg: t.Panel}),
			Text("   hinzu-", Attr{Fg: t.Muted, Bg: t.Panel}), Text("   fügen", Attr{Fg: t.Muted, Bg: t.Panel}))
	}
	return Box(rows, g.griffW, g.mainH, base)
}

// TOCLabel is the single-line label of TOC row i (depth indent, cut with "…").
func (a *App) TOCLabel(i, width int) string {
	if a.session != nil {
		e := a.session.Entries[i]
		return truncate(strings.Repeat("  ", e.Depth)+e.Label, width)
	}
	return truncate(a.tocOutline[i].label, width)
}

// renderTOC: title + entries; the § under the reader's cursor is highlighted.
func (a *App) renderTOC(g geometry) string {
	t := a.theme
	base := Attr{Fg: t.Fg, Bg: t.Bg}
	title := "Inhalt"
	if a.session != nil {
		title = fmt.Sprintf("%s · %d", a.session.Law.Label, len(a.session.Entries))
		if !a.session.Complete {
			title += " …"
		}
	} else if a.single != nil {
		title = "Gliederung"
	}
	rows := []Line{Text(" "+title, Attr{Fg: t.Muted, Bg: t.Bg, Bold: true})}
	cur := a.TOCCurrent()
	w := g.tocW - 1
	for i := a.toc.Offset; i < a.toc.N && len(rows) < g.mainH; i++ {
		at := Attr{Fg: t.Fg, Bg: t.Bg}
		if i == cur && a.session != nil {
			at = Attr{Fg: t.Fg, Bg: t.Select, Bold: true}
		}
		if a.focus == "toc" && i == a.toc.Cursor {
			at.Reverse = true
		}
		l := Text(" ", at)
		l.AddLine(Text(a.TOCLabel(i, w), at).Fit(w, at))
		rows = append(rows, l)
	}
	return Box(rows, g.tocW, g.mainH, base)
}

func (a *App) renderSummary(g geometry) string {
	t := a.theme
	base := Attr{Fg: t.Fg, Bg: t.Surface}
	w := g.sumW - 2
	var rows []Line
	add := func(s string, at Attr) {
		for _, ln := range wrapPlain(s, w) {
			rows = append(rows, Text(" "+ln, at))
		}
	}
	rows = append(rows, Text(" shrinkwrap.legal", Attr{Fg: t.Fg, Bg: t.Surface, Bold: true}).
		AddLineR(Text("  KI-generiert · ohne Gewähr", Attr{Fg: t.Muted, Bg: t.Surface})), Line{})
	switch {
	case a.summaryLoading:
		add("shrinkwrap.legal-Zusammenfassung wird geladen …", Attr{Fg: t.Muted, Bg: t.Surface, Italic: true})
	case a.summary == nil:
	case !a.summary.Available:
		msg := a.summary.Message
		if msg == "" {
			msg = "Keine Zusammenfassung."
		}
		add(msg, Attr{Fg: t.Fg, Bg: t.Surface, Italic: true})
	default:
		for _, s := range a.summary.Sections {
			add(s.Title, Attr{Fg: t.Fg, Bg: t.Surface, Bold: true, Underline: true})
			if s.Items != nil {
				for _, it := range s.Items {
					add("• "+it, base)
				}
			} else {
				add(s.Text, base)
			}
			rows = append(rows, Line{})
		}
	}
	if a.summaryScroll > max(0, len(rows)-g.mainH) {
		a.summaryScroll = max(0, len(rows)-g.mainH)
	}
	return Box(rows[min(a.summaryScroll, len(rows)):], g.sumW, g.mainH, base)
}

// AddLineR is AddLine returning the line (for chaining in literals).
func (l Line) AddLineR(o Line) Line {
	l.AddLine(o)
	return l
}
