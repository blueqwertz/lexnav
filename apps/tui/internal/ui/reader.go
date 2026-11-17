package ui

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// Part is one document in the reading stream (a § of a law, or a single document).
type Part struct {
	Index int // TOC index in the law session, -1 for single documents
	Doc   *rpc.Doc
	Temp  *TempMark // Strg+F hit, shown until Esc
}

// TempMark is a temporary highlight (search hit), not stored.
type TempMark struct{ Block, Start, End int }

type flatBlock struct {
	part, block int
	style       string
	indent      int
	text        []rune
}

type rline struct {
	fb         int // -1: spacer
	start, end int
	pad        int
}

// Pos is a cursor position: flat block + rune offset.
type Pos struct{ FB, Off int }

func (p Pos) Less(o Pos) bool { return p.FB < o.FB || (p.FB == o.FB && p.Off < o.Off) }

const gap = 3

var (
	reLead = regexp.MustCompile(`(?i)^(§\s*\d+[a-z]*\.|Artikel\s+[\dIVXL]+[a-z]*\.|Art\.\s*\d+[a-z]*\.)|^\(\d+[a-z]?\)`)
	reAbs  = regexp.MustCompile(`\s\(\d+[a-z]?\)\s`)
)

var centered = map[string]bool{"h1": true, "h2": true, "ptitle": true}

// Reader renders a stream of documents in Kodex (multi-column, paged) or RIS (one column,
// scrolling) style with a text cursor, selection and highlights. The part under the cursor
// is "the current part": TOC, header and position memory all follow the cursor.
type Reader struct {
	Parts       []*Part
	flat        []flatBlock
	lines       []rline
	Mode        string // "kodex" | "ris"
	ColWidth    int
	RisWidth    int
	W, H        int
	Top         int
	Cursor      Pos
	Anchor      *Pos
	wantCol     int
	layoutOK    bool
	Focused     bool
	Placeholder string
	Side        *SideView // side-by-side comparison: the old version left of the text
}

// SideView is the left column of a side-by-side comparison. The reader's own document is the
// right side (newer version, cursor, selection, search); Left has one block per block of it
// (row by row, style "gap" for an empty cell), wrapped at the same width. Rows take as many
// lines as the longer side, so paragraphs stay level.
type SideView struct {
	Left           []rpc.Block
	Marks          []rpc.DiffMark // changed spans of the left side ('-')
	Temp           *TempMark      // Strg+F hit on the left side
	LTitle, RTitle string
	text           [][]rune
	left           []lline // per laid-out line (parallel to Reader.lines)
}

// lline is one laid-out line of the left side (blk -1: empty).
type lline struct{ blk, start, end, pad int }

// SetSide shows (or with nil removes) the left column; layout and scroll adapt.
func (r *Reader) SetSide(s *SideView) {
	r.Side = s
	if s != nil {
		s.text = make([][]rune, len(s.Left))
		for i, b := range s.Left {
			s.text[i] = []rune(b.Text)
		}
	}
	r.layoutOK = false
	r.relayout()
	r.snapTop()
}

// ClearTemp removes the temporary search highlights (both sides).
func (r *Reader) ClearTemp() bool {
	had := false
	for _, p := range r.Parts {
		had = had || p.Temp != nil
		p.Temp = nil
	}
	if r.Side != nil {
		had = had || r.Side.Temp != nil
		r.Side.Temp = nil
	}
	return had
}

// sideW: width of each column in side-by-side mode.
func (r *Reader) sideW() int { return max(20, (max(1, r.W)-gap)/2) }

// bodyH: text rows (side-by-side uses the first row for the column titles).
func (r *Reader) bodyH() int {
	if r.Side != nil {
		return max(1, r.H-1)
	}
	return max(1, r.H)
}

func NewReader() *Reader {
	return &Reader{Mode: "kodex", ColWidth: 46, RisWidth: 96, wantCol: -1, W: 80, H: 20,
		Placeholder: "Strg+K / '/' → Quick Search  (z.B. 533 abgb · 4 Ob 8/25t · bgbl i 87/2015)"}
}

// ------------------------------------------------------------------ content

func (r *Reader) rebuildFlat() {
	r.flat = r.flat[:0]
	for pi, p := range r.Parts {
		for bi, b := range p.Doc.Blocks {
			r.flat = append(r.flat, flatBlock{pi, bi, b.Style, b.Indent, []rune(b.Text)})
		}
	}
	r.layoutOK = false
}

func (r *Reader) firstFB(part int) int {
	for i, f := range r.flat {
		if f.part >= part {
			return i
		}
	}
	return max(0, len(r.flat)-1)
}

// FBOf returns the flat block index of (part, block).
func (r *Reader) FBOf(part, block int) int {
	for i, f := range r.flat {
		if f.part == part && f.block == block {
			return i
		}
	}
	return r.firstFB(part)
}

// SetParts replaces the stream and puts the cursor on (part, block, off).
func (r *Reader) SetParts(parts []*Part, part, block, off int) {
	r.Parts = parts
	r.rebuildFlat()
	r.Anchor = nil
	r.relayout()
	r.Cursor = r.clampPos(Pos{r.FBOf(part, block), off})
	r.Top = r.lineOf(r.Cursor)
	r.topToSpacer()
	r.snapTop()
}

func (r *Reader) AppendParts(parts []*Part) {
	if len(parts) == 0 {
		return
	}
	r.Parts = append(r.Parts, parts...)
	r.rebuildFlat()
	r.relayout()
}

// PrependParts inserts parts before the stream; the visible text stays where it is.
func (r *Reader) PrependParts(parts []*Part) {
	if len(parts) == 0 {
		return
	}
	oldLines, oldFlat := len(r.lines), len(r.flat)
	r.Parts = append(append([]*Part{}, parts...), r.Parts...)
	r.rebuildFlat()
	shift := len(r.flat) - oldFlat
	r.Cursor.FB += shift
	if r.Anchor != nil {
		a := *r.Anchor
		a.FB += shift
		r.Anchor = &a
	}
	r.relayout()
	r.Top += len(r.lines) - oldLines
}

// Relayout after a width/mode change or changed highlights (keeps the cursor).
func (r *Reader) Relayout() {
	r.layoutOK = false
	r.relayout()
	r.snapTop()
}

// CursorPart is the part under the cursor (nil when empty).
func (r *Reader) CursorPart() *Part {
	if r.Cursor.FB >= 0 && r.Cursor.FB < len(r.flat) {
		return r.Parts[r.flat[r.Cursor.FB].part]
	}
	return nil
}

func (r *Reader) CursorPartIdx() int {
	if r.Cursor.FB >= 0 && r.Cursor.FB < len(r.flat) {
		return r.flat[r.Cursor.FB].part
	}
	return -1
}

// CursorBlock returns (part, block, offset) of the cursor.
func (r *Reader) CursorBlock() (int, int, int) {
	if r.Cursor.FB < 0 || r.Cursor.FB >= len(r.flat) {
		return -1, -1, 0
	}
	f := r.flat[r.Cursor.FB]
	return f.part, f.block, r.Cursor.Off
}

func (r *Reader) PartIndexOfKey(idx int) int {
	for i, p := range r.Parts {
		if p.Index == idx {
			return i
		}
	}
	return -1
}

// Keys returns the TOC indices currently in the stream (min, max) or ok=false.
func (r *Reader) KeyRange() (lo, hi int, ok bool) {
	lo, hi = 1<<30, -1
	for _, p := range r.Parts {
		if p.Index >= 0 {
			lo, hi, ok = min(lo, p.Index), max(hi, p.Index), true
		}
	}
	return
}

// GotoText puts the cursor on the first block of part starting with prefix.
func (r *Reader) GotoText(prefix string, part int) bool {
	pl := strings.ToLower(prefix)
	for i, f := range r.flat {
		if part >= 0 && f.part != part {
			continue
		}
		if strings.HasPrefix(strings.ToLower(string(f.text)), pl) {
			r.Cursor = Pos{i, 0}
			r.snapTop()
			return true
		}
	}
	return false
}

// GotoPart puts the cursor at the start of part idx (top of view).
func (r *Reader) GotoPart(part int) {
	r.Cursor = Pos{r.firstFB(part), 0}
	r.Top = r.lineOf(r.Cursor)
	r.topToSpacer()
	r.snapTop()
}

// GotoBlock puts the cursor on (part, block, off) and scrolls it into view.
func (r *Reader) GotoBlock(part, block, off int) {
	r.Cursor = r.clampPos(Pos{r.FBOf(part, block), off})
	r.snapTop()
}

func (r *Reader) topToSpacer() {
	if r.Top > 0 && r.Top < len(r.lines) && r.lines[r.Top-1].fb < 0 {
		r.Top--
	}
}

// ------------------------------------------------------------------ geometry

func (r *Reader) effColWidth() int {
	return max(20, min(r.ColWidth, max(1, r.W)))
}

func (r *Reader) TextWidth() int {
	if r.Side != nil {
		return r.sideW()
	}
	if r.Mode == "kodex" {
		return r.effColWidth()
	}
	return max(20, min(r.RisWidth, max(1, r.W)))
}

func (r *Reader) NCols() int {
	if r.Mode != "kodex" || r.Side != nil {
		return 1
	}
	return max(1, (r.W+gap)/(r.effColWidth()+gap))
}

func (r *Reader) PageLines() int { return r.bodyH() * r.NCols() }

func wrapOffsets(text []rune, width, firstPad, restPad int) [][3]int {
	var out [][3]int
	base := 0
	paras := strings.Split(string(text), "\n")
	for _, ps := range paras {
		para := []rune(ps)
		n := len(para)
		i := 0
		if n == 0 {
			pad := restPad
			if len(out) == 0 {
				pad = firstPad
			}
			out = append(out, [3]int{base, base, pad})
		}
		for i < n {
			pad := restPad
			if len(out) == 0 {
				pad = firstPad
			}
			avail := max(8, width-pad)
			if n-i <= avail {
				out = append(out, [3]int{base + i, base + n, pad})
				break
			}
			cut := -1
			for j := min(n-1, i+avail); j > i; j-- {
				if para[j] == ' ' {
					cut = j
					break
				}
			}
			if cut <= i {
				cut = i + avail
				out = append(out, [3]int{base + i, base + cut, pad})
				i = cut
			} else {
				out = append(out, [3]int{base + i, base + cut, pad})
				i = cut + 1
			}
		}
		base += n + 1
	}
	return out
}

func (r *Reader) relayout() {
	if r.layoutOK {
		return
	}
	r.layoutOK = true
	width := r.TextWidth()
	var lines []rline
	side := r.Side
	var left []lline
	empty := lline{blk: -1}
	spacer := func() {
		lines = append(lines, rline{fb: -1})
		left = append(left, empty)
	}
	last := -1
	for i, f := range r.flat {
		if last >= 0 && f.part != last {
			spacer()
		} else if len(lines) > 0 && (f.style == "h1" || f.style == "h2" || f.style == "h3" || f.style == "ptitle") &&
			lines[len(lines)-1].fb != -1 {
			spacer()
		}
		last = f.part
		var rl []rline
		for _, w := range wrapBlock(f.text, f.style, f.indent, width) {
			rl = append(rl, rline{i, w[0], w[1], w[2]})
		}
		var ll []lline
		if side != nil && f.block < len(side.Left) {
			lb := side.Left[f.block]
			for _, w := range wrapBlock(side.text[f.block], lb.Style, lb.Indent, width) {
				ll = append(ll, lline{f.block, w[0], w[1], w[2]})
			}
		}
		for k := 0; k < max(len(rl), len(ll)); k++ {
			if k < len(rl) {
				lines = append(lines, rl[k])
			} else {
				lines = append(lines, rline{fb: -1}) // the left side is longer: keep the rows level
			}
			if k < len(ll) {
				left = append(left, ll[k])
			} else {
				left = append(left, empty)
			}
		}
		if f.style == "h1" || f.style == "h2" ||
			(f.style == "meta" && i+1 < len(r.flat) && r.flat[i+1].style != "meta") {
			spacer()
		}
	}
	r.lines = lines
	if side != nil {
		side.left = left
	}
}

// wrapBlock wraps one block's text: hanging indent for list items, indent per level, centred
// headings. Returns [start, end, pad] per line.
func wrapBlock(text []rune, style string, indent, width int) [][3]int {
	first, rest := 0, 0
	if style == "li" {
		lvl := max(1, indent)
		sym := len([]rune(strings.SplitN(string(text), " ", 2)[0])) + 1
		first = 2*(lvl-1) + 1
		rest = first + min(sym, 6)
	} else if indent > 0 {
		first, rest = 2*indent, 2*indent
	}
	out := wrapOffsets(text, width, first, rest)
	if centered[style] {
		for k := range out {
			out[k][2] = max(0, (width-(out[k][1]-out[k][0]))/2)
		}
	}
	return out
}

// SetSize changes the text area; layout and scroll adapt.
func (r *Reader) SetSize(w, h int) {
	if w == r.W && h == r.H {
		return
	}
	r.W, r.H = max(1, w), max(1, h)
	r.layoutOK = false
	r.relayout()
	r.snapTop()
}

func (r *Reader) lineOf(p Pos) int {
	r.relayout()
	best := 0
	for i, ln := range r.lines {
		if ln.fb == p.FB {
			if ln.start <= p.Off && p.Off <= ln.end {
				return i
			}
			best = i
		} else if ln.fb > p.FB {
			break
		}
	}
	return best
}

func (r *Reader) snapTop() {
	n := len(r.lines)
	cl := r.lineOf(r.Cursor)
	if r.Mode == "kodex" {
		pl := r.PageLines()
		for cl < r.Top {
			r.Top = max(0, r.Top-pl)
		}
		for cl >= r.Top+pl {
			r.Top += pl
		}
	} else {
		h := r.bodyH()
		if cl < r.Top {
			r.Top = max(0, cl-2)
		} else if cl >= r.Top+h {
			r.Top = cl - h + 3
		}
	}
	r.Top = max(0, min(r.Top, max(0, n-1)))
}

// cursorIntoView moves the cursor onto a visible line after scrolling (the cursor, not the
// scroll position, decides which § is current).
func (r *Reader) cursorIntoView() {
	n := len(r.lines)
	if n == 0 {
		return
	}
	vis := r.PageLines()
	cl := r.lineOf(r.Cursor)
	if cl >= r.Top && cl < r.Top+vis {
		return
	}
	target := r.Top
	if cl >= r.Top+vis {
		target = min(n-1, r.Top+vis-1)
		for target > r.Top && r.lines[target].fb < 0 {
			target--
		}
	} else {
		for target < n-1 && r.lines[target].fb < 0 {
			target++
		}
	}
	ln := r.lines[target]
	if ln.fb >= 0 {
		r.Cursor = Pos{ln.fb, ln.start}
	}
}

// Needs reports whether the stream should be extended (+1 forward, -1 backward).
func (r *Reader) Needs() (fwd, back bool) {
	n := len(r.lines)
	if n == 0 {
		return false, false
	}
	pl := r.PageLines()
	return r.Top+2*pl >= n, r.Top < pl
}

func (r *Reader) clampPos(p Pos) Pos {
	if len(r.flat) == 0 {
		return Pos{}
	}
	p.FB = max(0, min(p.FB, len(r.flat)-1))
	p.Off = max(0, min(p.Off, len(r.flat[p.FB].text)))
	return p
}

// ------------------------------------------------------------------ actions

func (r *Reader) setCursor(p Pos) {
	if len(r.flat) == 0 {
		return
	}
	r.Cursor = r.clampPos(p)
	r.snapTop()
}

// Move moves the cursor d lines (keeping the column).
func (r *Reader) Move(d int) {
	if len(r.lines) == 0 {
		return
	}
	cl := r.lineOf(r.Cursor)
	cur := r.lines[cl]
	col := r.wantCol
	if col < 0 {
		col = r.Cursor.Off - cur.start
	}
	i := cl + d
	for i >= 0 && i < len(r.lines) && r.lines[i].fb < 0 {
		i += d
	}
	if i < 0 || i >= len(r.lines) {
		return
	}
	ln := r.lines[i]
	r.setCursor(Pos{ln.fb, min(ln.start+col, ln.end)})
	r.wantCol = col
}

func (r *Reader) Char(d int) {
	r.wantCol = -1
	if len(r.flat) == 0 {
		return
	}
	fb, off := r.Cursor.FB, r.Cursor.Off+d
	if off > len(r.flat[fb].text) && fb+1 < len(r.flat) {
		fb, off = fb+1, 0
	} else if off < 0 && fb > 0 {
		fb, off = fb-1, len(r.flat[fb-1].text)
	}
	r.setCursor(Pos{fb, off})
}

func isWord(c rune) bool { return unicode.IsLetter(c) || unicode.IsDigit(c) || c == '_' }

func (r *Reader) Word(d int) {
	r.wantCol = -1
	if len(r.flat) == 0 {
		return
	}
	fb, off := r.Cursor.FB, r.Cursor.Off
	t := r.flat[fb].text
	if d > 0 {
		i := off
		for i < len(t) && !isWord(t[i]) {
			i++
		}
		for i < len(t) && isWord(t[i]) {
			i++
		}
		if i < len(t) {
			for i < len(t) && unicode.IsSpace(t[i]) {
				i++
			}
			off = i
		} else if fb+1 < len(r.flat) {
			fb, off = fb+1, 0
		} else {
			off = len(t)
		}
	} else {
		if off == 0 && fb > 0 {
			fb, off = fb-1, len(r.flat[fb-1].text)
		} else {
			i := off
			for i > 0 && unicode.IsSpace(t[i-1]) {
				i--
			}
			for i > 0 && !unicode.IsSpace(t[i-1]) {
				i--
			}
			off = i
		}
	}
	r.setCursor(Pos{fb, off})
}

// Page flips a page (Kodex) or a screen (RIS). Returns false at the edge of the stream.
func (r *Reader) Page(d int) bool {
	if len(r.lines) == 0 {
		return false
	}
	step := r.PageLines()
	if r.Mode != "kodex" {
		step = max(1, r.bodyH()-2)
	}
	n := len(r.lines)
	nt := max(0, min(r.Top+d*step, max(0, n-1)))
	if nt == r.Top {
		return false
	}
	r.Top = nt
	i := r.Top
	for i < n && r.lines[i].fb < 0 {
		i++
	}
	if i < n {
		r.Cursor = Pos{r.lines[i].fb, r.lines[i].start}
	}
	return true
}

// ScrollLines scrolls the view (RIS mode / mouse wheel); the cursor stays visible.
func (r *Reader) ScrollLines(d int) {
	r.Top = max(0, min(r.Top+d, max(0, len(r.lines)-1)))
	r.cursorIntoView()
}

// PartStep moves to the next/previous part. Returns false at the edge (→ extend first).
func (r *Reader) PartStep(d int) bool {
	if len(r.flat) == 0 {
		return false
	}
	t := r.flat[r.Cursor.FB].part + d
	if t < 0 || t >= len(r.Parts) {
		return false
	}
	r.GotoPart(t)
	return true
}

func (r *Reader) Edge(d int) {
	if len(r.flat) == 0 {
		return
	}
	if d < 0 {
		r.setCursor(Pos{0, 0})
	} else {
		r.setCursor(Pos{len(r.flat) - 1, 0})
	}
}

func (r *Reader) ToggleSelect() {
	if r.Anchor != nil {
		r.Anchor = nil
		return
	}
	a := r.Cursor
	r.Anchor = &a
}

func (r *Reader) selRange() (Pos, Pos, bool) {
	if r.Anchor == nil {
		return Pos{}, Pos{}, false
	}
	a, b := *r.Anchor, r.Cursor
	if b.Less(a) {
		a, b = b, a
	}
	return a, b, true
}

// Span is part of a selection inside one block.
type Span struct {
	Part, Block, Start, End int
}

// SelectionSpans: the selection per block, or the cursor's whole block without selection.
func (r *Reader) SelectionSpans() []Span {
	a, z, ok := r.selRange()
	if !ok {
		if len(r.flat) == 0 {
			return nil
		}
		f := r.flat[r.Cursor.FB]
		return []Span{{f.part, f.block, 0, len(f.text)}}
	}
	var out []Span
	for fb := a.FB; fb <= z.FB; fb++ {
		f := r.flat[fb]
		s, e := 0, len(f.text)
		if fb == a.FB {
			s = a.Off
		}
		if fb == z.FB {
			e = z.Off
		}
		if s < e {
			out = append(out, Span{f.part, f.block, s, e})
		}
	}
	return out
}

func (r *Reader) SelectedText() string {
	var out []string
	for _, s := range r.SelectionSpans() {
		t := []rune(r.Parts[s.Part].Doc.Blocks[s.Block].Text)
		out = append(out, string(t[s.Start:min(s.End, len(t))]))
	}
	return strings.Join(out, "\n")
}

// MarksAtCursor: highlight ids under the cursor, else all in the cursor's block.
func (r *Reader) MarksAtCursor() (*Part, []int64) {
	if len(r.flat) == 0 {
		return nil, nil
	}
	f := r.flat[r.Cursor.FB]
	p := r.Parts[f.part]
	var at, all []int64
	for _, h := range p.Doc.Highlights {
		if h.Block == f.block {
			all = append(all, h.ID)
			if h.Start <= r.Cursor.Off && r.Cursor.Off <= h.End {
				at = append(at, h.ID)
			}
		}
	}
	if len(at) > 0 {
		return p, at
	}
	return p, all
}

func (r *Reader) ToggleMode() {
	if r.Mode == "kodex" {
		r.Mode = "ris"
	} else {
		r.Mode = "kodex"
	}
	r.layoutOK = false
	r.relayout()
	r.Top = r.lineOf(r.Cursor)
	r.snapTop()
}

func (r *Reader) ChangeWidth(d int) {
	if r.Mode == "kodex" {
		r.ColWidth = max(28, min(90, r.ColWidth+d))
	} else {
		r.RisWidth = max(40, min(160, r.RisWidth+2*d))
	}
	r.layoutOK = false
	r.relayout()
	r.Top = r.lineOf(r.Cursor)
	r.snapTop()
}

// PosAt maps a click inside the text area (x, y relative to it) to a position.
func (r *Reader) PosAt(x, y int) (Pos, bool) {
	if len(r.lines) == 0 {
		return Pos{}, false
	}
	h := r.bodyH()
	c, xin := 0, x
	if r.Side != nil {
		y-- // column titles
		if xin >= r.sideW()+gap {
			xin -= r.sideW() + gap
		} else {
			xin = 0 // a click on the old version puts the cursor at the start of the row
		}
	} else if r.Mode == "kodex" {
		cw := r.effColWidth() + gap
		c = max(0, min(r.NCols()-1, x/cw))
		xin = x - c*cw
	}
	i := r.Top + c*h + y
	if i < 0 || i >= len(r.lines) {
		return Pos{}, false
	}
	ln := r.lines[i]
	if ln.fb < 0 {
		return Pos{}, false
	}
	off := ln.start + max(0, min(xin-ln.pad, ln.end-ln.start))
	return Pos{ln.fb, off}, true
}

// SetCursorAt is a click: cursor there (and anchor for dragging).
func (r *Reader) SetCursorAt(p Pos) {
	r.Cursor = r.clampPos(p)
	r.wantCol = -1
}

// ------------------------------------------------------------------ rendering

func (r *Reader) blockAttr(t Theme, style string) Attr {
	switch style {
	case "h1":
		return Attr{Bold: true, Underline: true}
	case "h2", "ptitle":
		return Attr{Bold: true}
	case "h3":
		return Attr{Bold: true, Italic: true}
	case "meta", "small", "table", "partsep":
		return Attr{Fg: t.Muted}
	case "quote":
		return Attr{Italic: true}
	case "rz":
		return Attr{Bold: true, Fg: t.Rz}
	case "note":
		return Attr{Italic: true, Fg: t.Note}
	}
	return Attr{}
}

func (r *Reader) lineText(t Theme, ln rline, showCursor bool, sa, sz Pos, sel bool) Line {
	out := Line{}
	if ln.fb < 0 {
		return out
	}
	f := r.flat[ln.fb]
	raw := f.text[ln.start:ln.end]
	out.Add(strings.Repeat(" ", ln.pad), Attr{})
	p := ln.pad
	base := r.blockAttr(t, f.style)
	out.Add(string(raw), base)
	if ln.start == 0 && (f.style == "abs" || f.style == "li") {
		if m := reLead.FindStringIndex(string(f.text)); m != nil && m[1] > 0 {
			end := len([]rune(string(f.text)[:m[1]]))
			out.Style(p, p+min(end, len(raw)), func(a *Attr) { a.Bold = true })
		}
	}
	rawS := string(raw)
	for _, m := range reAbs.FindAllStringIndex(rawS, -1) {
		s := len([]rune(rawS[:m[0]])) + 1
		e := len([]rune(rawS[:m[1]])) - 1
		out.Style(p+s, p+e, func(a *Attr) { a.Bold = true })
	}
	part := r.Parts[f.part]
	for _, h := range part.Doc.Highlights {
		if h.Block == f.block {
			s, e := max(h.Start, ln.start), min(h.End, ln.end)
			if s < e {
				bg := t.HL(h.Color)
				out.Style(p+s-ln.start, p+e-ln.start, func(a *Attr) { a.Fg, a.Bg = t.HlFg, bg })
			}
		}
	}
	if part.Doc.Diff != nil {
		for _, dm := range part.Doc.Diff.Marks {
			if dm.Block != f.block {
				continue
			}
			s, e := max(dm.Start, ln.start), min(dm.End, ln.end)
			if s < e {
				del := dm.Op == "-"
				out.Style(p+s-ln.start, p+e-ln.start, func(a *Attr) {
					if del {
						a.Fg, a.Bg, a.Strike = t.DelFg, t.DelBg, true
					} else {
						a.Fg, a.Bg, a.Underline = t.AddFg, t.AddBg, true
					}
				})
			}
		}
	}
	if tm := part.Temp; tm != nil && tm.Block == f.block {
		s, e := max(tm.Start, ln.start), min(tm.End, ln.end)
		if s < e {
			out.Style(p+s-ln.start, p+e-ln.start, func(a *Attr) {
				a.Fg, a.Bg, a.Underline = t.HlFg, t.Accent, true
			})
		}
	}
	if sel && sa.FB <= ln.fb && ln.fb <= sz.FB {
		s, e := 0, len(f.text)
		if ln.fb == sa.FB {
			s = sa.Off
		}
		if ln.fb == sz.FB {
			e = sz.Off
		}
		s, e = max(s, ln.start), min(e, ln.end)
		if s < e {
			out.Style(p+s-ln.start, p+e-ln.start, func(a *Attr) { a.Reverse, a.Underline = true, true })
		}
	}
	if showCursor && ln.fb == r.Cursor.FB && ln.start <= r.Cursor.Off && r.Cursor.Off <= ln.end {
		c := p + r.Cursor.Off - ln.start
		if c >= len(out.r) {
			out.Add(" ", Attr{})
		}
		out.Style(c, c+1, func(a *Attr) { a.Reverse = !a.Reverse })
	}
	return out
}

// View renders the text area (W×H) with background bg.
func (r *Reader) View(t Theme, loading string) string {
	base := Attr{Fg: t.Fg, Bg: t.Bg}
	if len(r.Parts) == 0 {
		rows := []Line{{}, Text(" "+r.Placeholder, Attr{Fg: t.Muted})}
		if loading != "" {
			rows = []Line{{}, Text(" "+loading, Attr{Fg: t.Muted})}
		}
		return Box(rows, r.W, r.H, base)
	}
	r.relayout()
	if r.Side != nil {
		return r.viewSide(t, loading)
	}
	h := max(1, r.H)
	sa, sz, sel := r.selRange()
	cl := r.lineOf(r.Cursor)
	ncols := r.NCols()
	cw := r.TextWidth()
	if ncols == 1 {
		cw = r.W
	}
	rows := make([]Line, h)
	for c := 0; c < ncols; c++ {
		for y := 0; y < h; y++ {
			i := r.Top + c*h + y
			var l Line
			if i < len(r.lines) {
				l = r.lineText(t, r.lines[i], r.Focused && i == cl, sa, sz, sel)
			}
			l = l.Fit(cw, Attr{})
			if c > 0 {
				rows[y].Add(" │ ", Attr{Fg: t.Muted})
			}
			rows[y].AddLine(l)
		}
	}
	if loading != "" && h > 0 {
		rows[h-1] = Text(" "+loading+" ", Attr{Fg: t.Muted, Italic: true}).Fit(r.W, Attr{})
	}
	return Box(rows, r.W, r.H, base)
}

// Status: "Kodex 2×46 · S. 3/9 (geladen)" or "RIS · S. …", plus selection hint.
func (r *Reader) Status() string {
	if len(r.lines) == 0 {
		return ""
	}
	pl := r.PageLines()
	page := r.Top/pl + 1
	pages := max(1, (len(r.lines)+pl-1)/pl)
	var s string
	if r.Side != nil {
		s = fmt.Sprintf("S. %d/%d", page, pages)
	} else if r.Mode == "kodex" {
		s = fmt.Sprintf("Kodex %d×%d · S. %d/%d (geladen)", r.NCols(), r.effColWidth(), page, pages)
	} else {
		s = fmt.Sprintf("RIS · S. %d/%d", page, pages)
	}
	if r.Anchor != nil {
		s += " · Auswahl aktiv (1-4 färben)"
	}
	return s
}

// ------------------------------------------------------------------ side-by-side

// viewSide renders the comparison: column titles, then old (left) │ new (right), row by row.
func (r *Reader) viewSide(t Theme, loading string) string {
	base := Attr{Fg: t.Fg, Bg: t.Bg}
	sw := r.sideW()
	h := r.bodyH()
	sa, sz, sel := r.selRange()
	cl := r.lineOf(r.Cursor)
	sepA := Attr{Fg: t.Muted}
	title := Attr{Fg: t.Muted, Bold: true, Underline: true}
	rows := make([]Line, 0, r.H)
	head := Text(truncate(r.Side.LTitle, sw), title).Fit(sw, Attr{})
	head.Add(" │ ", sepA)
	head.AddLine(Text(truncate(r.Side.RTitle, sw), title).Fit(sw, Attr{}))
	rows = append(rows, head)
	for y := 0; y < h; y++ {
		i := r.Top + y
		var l, rt Line
		if i < len(r.lines) {
			rt = r.lineText(t, r.lines[i], r.Focused && i == cl, sa, sz, sel)
			if i < len(r.Side.left) {
				l = r.leftLineText(t, r.Side.left[i])
			}
		}
		row := l.Fit(sw, Attr{})
		row.Add(" │ ", sepA)
		row.AddLine(rt.Fit(sw, Attr{}))
		rows = append(rows, row)
	}
	if loading != "" && len(rows) > 0 {
		rows[len(rows)-1] = Text(" "+loading+" ", Attr{Fg: t.Muted, Italic: true}).Fit(r.W, Attr{})
	}
	return Box(rows, r.W, r.H, base)
}

// leftLineText: one line of the old version (struck red where removed, Strg+F hit).
func (r *Reader) leftLineText(t Theme, ln lline) Line {
	out := Line{}
	if ln.blk < 0 || ln.blk >= len(r.Side.text) {
		return out
	}
	text := r.Side.text[ln.blk]
	style := r.Side.Left[ln.blk].Style
	raw := text[ln.start:ln.end]
	p := ln.pad
	out.Add(strings.Repeat(" ", p), Attr{})
	out.Add(string(raw), r.blockAttr(t, style))
	if ln.start == 0 && (style == "abs" || style == "li") {
		if m := reLead.FindStringIndex(string(text)); m != nil && m[1] > 0 {
			end := len([]rune(string(text)[:m[1]]))
			out.Style(p, p+min(end, len(raw)), func(a *Attr) { a.Bold = true })
		}
	}
	for _, dm := range r.Side.Marks {
		if dm.Block != ln.blk {
			continue
		}
		s, e := max(dm.Start, ln.start), min(dm.End, ln.end)
		if s < e {
			out.Style(p+s-ln.start, p+e-ln.start, func(a *Attr) { a.Fg, a.Bg, a.Strike = t.DelFg, t.DelBg, true })
		}
	}
	if tm := r.Side.Temp; tm != nil && tm.Block == ln.blk {
		s, e := max(tm.Start, ln.start), min(tm.End, ln.end)
		if s < e {
			out.Style(p+s-ln.start, p+e-ln.start, func(a *Attr) { a.Fg, a.Bg, a.Underline = t.HlFg, t.Accent, true })
		}
	}
	return out
}

// LeftText is the old version's text in the rows of the cursor's block (tests, copy).
func (r *Reader) LeftText(block int) string {
	if r.Side == nil || block < 0 || block >= len(r.Side.Left) {
		return ""
	}
	return r.Side.Left[block].Text
}
