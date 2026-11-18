package ui

import (
	"os"
	"strings"
	"unicode"

	"github.com/mattn/go-runewidth"
)

// Attr is the look of one cell. Colours are hex strings ("" = inherit the line default).
type Attr struct {
	Fg, Bg                                          string
	Bold, Italic, Underline, Faint, Reverse, Strike bool
}

func (a Attr) sgr() string {
	var p []string
	if a.Bold {
		p = append(p, "1")
	}
	if a.Faint {
		p = append(p, "2")
	}
	if a.Italic {
		p = append(p, "3")
	}
	if a.Underline {
		p = append(p, "4")
	}
	if a.Reverse {
		p = append(p, "7")
	}
	if a.Strike {
		p = append(p, "9")
	}
	if a.Fg != "" {
		p = append(p, sgrColor(a.Fg, true))
	}
	if a.Bg != "" {
		p = append(p, sgrColor(a.Bg, false))
	}
	if len(p) == 0 {
		return ""
	}
	return "\x1b[" + strings.Join(p, ";") + "m"
}

// Line is a row of styled runes being built.
type Line struct {
	r []rune
	a []Attr
	// Full: an input field – the overlay frame draws it edge to edge (no inner padding).
	Full bool
}

// strikeOverlay draws struck text with a combining long stroke (U+0336) after each rune,
// for terminals that ignore SGR 9 (macOS Terminal.app). RIS_NAVIGATOR_STRIKE=overlay|sgr
// forces either way.
var strikeOverlay = func() bool {
	switch os.Getenv("RIS_NAVIGATOR_STRIKE") {
	case "overlay":
		return true
	case "sgr":
		return false
	}
	return os.Getenv("TERM_PROGRAM") == "Apple_Terminal"
}()

func init() {
	// Box drawing, "…", "·", arrows are one cell in every terminal we target; never let a
	// CJK locale make go-runewidth count them double (the frame would shift).
	runewidth.DefaultCondition.EastAsianWidth = false
}

func (l *Line) Add(s string, a Attr) *Line {
	for _, r := range s {
		l.r = append(l.r, r)
		l.a = append(l.a, a)
	}
	return l
}

func (l *Line) AddLine(o Line) *Line {
	l.r = append(l.r, o.r...)
	l.a = append(l.a, o.a...)
	return l
}

func (l *Line) Width() int { return runewidth.StringWidth(string(l.r)) }

func (l *Line) Plain() string { return string(l.r) }

// Style applies f to the attrs of runes [from, to).
func (l *Line) Style(from, to int, f func(*Attr)) {
	if from < 0 {
		from = 0
	}
	if to > len(l.a) {
		to = len(l.a)
	}
	for i := from; i < to; i++ {
		f(&l.a[i])
	}
}

// Fit truncates to width cells (with "…" if cut) and pads with spaces in attr pad.
func (l Line) Fit(width int, pad Attr) Line {
	out := Line{}
	w := 0
	full := l.Width() > width
	limit := width
	if full {
		limit = width - 1
	}
	for i, r := range l.r {
		rw := runewidth.RuneWidth(r)
		if w+rw > limit {
			break
		}
		out.r = append(out.r, r)
		out.a = append(out.a, l.a[i])
		w += rw
	}
	if full && width > 0 {
		a := pad
		if len(out.a) > 0 {
			a = out.a[len(out.a)-1]
		}
		out.r = append(out.r, '…')
		out.a = append(out.a, a)
		w++
	}
	for ; w < width; w++ {
		out.r = append(out.r, ' ')
		out.a = append(out.a, pad)
	}
	return out
}

// Render emits the line with SGR sequences; base fills in empty Fg/Bg.
func (l Line) Render(base Attr) string {
	var b strings.Builder
	var cur Attr
	open := false
	for i, r := range l.r {
		a := l.a[i]
		if a.Fg == "" {
			a.Fg = base.Fg
		}
		if a.Bg == "" {
			a.Bg = base.Bg
		}
		if !open || a != cur {
			if open {
				b.WriteString("\x1b[0m")
			}
			b.WriteString(a.sgr())
			cur, open = a, true
		}
		if r == '\t' || unicode.IsControl(r) {
			r = ' '
		}
		b.WriteRune(r)
		if strikeOverlay && a.Strike && runewidth.RuneWidth(r) == 1 {
			b.WriteRune('\u0336')
		}
	}
	if open {
		b.WriteString("\x1b[0m")
	}
	return b.String()
}

// Text makes a one-attr line.
func Text(s string, a Attr) Line {
	l := Line{}
	l.Add(s, a)
	return l
}

// Box renders rows (each fitted to width) and pads to height with blank rows.
func Box(rows []Line, width, height int, base Attr) string {
	var out []string
	for i := 0; i < height; i++ {
		var l Line
		if i < len(rows) {
			l = rows[i]
		}
		out = append(out, l.Fit(width, Attr{}).Render(base))
	}
	return strings.Join(out, "\n")
}

// truncate shortens plain text to width cells with "…".
func truncate(s string, width int) string {
	if runewidth.StringWidth(s) <= width {
		return s
	}
	if width <= 1 {
		return "…"
	}
	return runewidth.Truncate(s, width-1, "") + "…"
}

// ---------------------------------------------------------------------- input field

// Input is a one-line text field (cursor, word delete, home/end, paste).
type Input struct {
	Value       []rune
	Pos         int
	Placeholder string
	Focused     bool
}

func NewInput(placeholder, value string) Input {
	r := []rune(value)
	return Input{Value: r, Pos: len(r), Placeholder: placeholder, Focused: true}
}

func (in *Input) String() string { return string(in.Value) }

func (in *Input) Set(s string) {
	in.Value = []rune(s)
	in.Pos = len(in.Value)
}

// Key handles editing keys; returns true if the value or cursor changed / key was consumed.
func (in *Input) Key(k string, text string) (changed, consumed bool) {
	switch k {
	case "left", "ctrl+b":
		if in.Pos > 0 {
			in.Pos--
		}
		return false, true
	case "right", "ctrl+f":
		if in.Pos < len(in.Value) {
			in.Pos++
		}
		return false, true
	case "home", "ctrl+a":
		in.Pos = 0
		return false, true
	case "end", "ctrl+e":
		in.Pos = len(in.Value)
		return false, true
	case "backspace", "ctrl+h":
		if in.Pos > 0 {
			in.Value = append(in.Value[:in.Pos-1], in.Value[in.Pos:]...)
			in.Pos--
			return true, true
		}
		return false, true
	case "delete", "ctrl+d":
		if in.Pos < len(in.Value) {
			in.Value = append(in.Value[:in.Pos], in.Value[in.Pos+1:]...)
			return true, true
		}
		return false, true
	case "ctrl+w", "alt+backspace", "ctrl+backspace":
		i := in.Pos
		for i > 0 && in.Value[i-1] == ' ' {
			i--
		}
		for i > 0 && in.Value[i-1] != ' ' {
			i--
		}
		in.Value = append(in.Value[:i], in.Value[in.Pos:]...)
		changed := i != in.Pos
		in.Pos = i
		return changed, true
	case "ctrl+u":
		in.Value = in.Value[in.Pos:]
		in.Pos = 0
		return true, true
	case "alt+left", "ctrl+left":
		for in.Pos > 0 && in.Value[in.Pos-1] == ' ' {
			in.Pos--
		}
		for in.Pos > 0 && in.Value[in.Pos-1] != ' ' {
			in.Pos--
		}
		return false, true
	case "alt+right", "ctrl+right":
		for in.Pos < len(in.Value) && in.Value[in.Pos] == ' ' {
			in.Pos++
		}
		for in.Pos < len(in.Value) && in.Value[in.Pos] != ' ' {
			in.Pos++
		}
		return false, true
	}
	if text != "" && !strings.ContainsAny(text, "\n\r") {
		in.Insert(text)
		return true, true
	}
	return false, false
}

func (in *Input) Insert(s string) {
	s = strings.NewReplacer("\n", " ", "\r", " ", "\t", " ").Replace(s)
	r := []rune(s)
	v := append([]rune{}, in.Value[:in.Pos]...)
	v = append(v, r...)
	v = append(v, in.Value[in.Pos:]...)
	in.Value = v
	in.Pos += len(r)
}

// View renders the field into width cells; the cursor is a reverse cell when focused.
func (in *Input) View(width int, a, placeholder Attr) Line {
	l := Line{}
	if len(in.Value) == 0 {
		if in.Focused {
			c := a
			c.Reverse = true
			l.Add(" ", c)
		}
		l.Add(in.Placeholder, placeholder)
		out := l.Fit(width, a)
		out.Full = true
		return out
	}
	// scroll so that the cursor stays visible
	start := 0
	for runewidth.StringWidth(string(in.Value[start:in.Pos])) > width-2 && start < in.Pos {
		start++
	}
	for i := start; i < len(in.Value); i++ {
		c := a
		if in.Focused && i == in.Pos {
			c.Reverse = true
		}
		l.Add(string(in.Value[i]), c)
	}
	if in.Focused && in.Pos == len(in.Value) {
		c := a
		c.Reverse = true
		l.Add(" ", c)
	}
	out := l.Fit(width, a)
	out.Full = true
	return out
}

// ---------------------------------------------------------------------- list

// List is a cursor + scroll offset over n single-line rows.
type List struct {
	N      int
	Cursor int // -1: nothing highlighted
	Offset int
}

func (ls *List) Clamp(height int) {
	if ls.N == 0 {
		ls.Cursor, ls.Offset = -1, 0
		return
	}
	if ls.Cursor >= ls.N {
		ls.Cursor = ls.N - 1
	}
	if height < 1 {
		height = 1
	}
	if ls.Cursor >= 0 {
		if ls.Cursor < ls.Offset {
			ls.Offset = ls.Cursor
		}
		if ls.Cursor >= ls.Offset+height {
			ls.Offset = ls.Cursor - height + 1
		}
	}
	if ls.Offset > ls.N-height {
		ls.Offset = ls.N - height
	}
	if ls.Offset < 0 {
		ls.Offset = 0
	}
}

// Center scrolls so that the cursor is in the middle (TOC follows the reader).
func (ls *List) Center(height int) {
	if ls.Cursor < 0 {
		return
	}
	ls.Offset = ls.Cursor - height/2
	ls.Clamp(height)
}

// Move handles up/down/pgup/pgdown/home/end; true if it was a list key.
func (ls *List) Move(k string, height int) bool {
	if ls.N == 0 {
		return false
	}
	switch k {
	case "down", "ctrl+n", "j":
		if ls.Cursor < 0 {
			ls.Cursor = 0
		} else if ls.Cursor < ls.N-1 {
			ls.Cursor++
		}
	case "up", "ctrl+p", "k":
		if ls.Cursor < 0 {
			ls.Cursor = ls.N - 1
		} else if ls.Cursor > 0 {
			ls.Cursor--
		}
	case "pgdown":
		ls.Cursor = min(ls.N-1, max(0, ls.Cursor)+max(1, height-1))
	case "pgup":
		ls.Cursor = max(0, ls.Cursor-max(1, height-1))
	case "home":
		ls.Cursor = 0
	case "end":
		ls.Cursor = ls.N - 1
	default:
		return false
	}
	ls.Clamp(height)
	return true
}
