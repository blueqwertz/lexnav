package ui

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"

	tea "charm.land/bubbletea/v2"

	"github.com/blueqwertz/ris-navigator/apps/tui/internal/rpc"
)

// fake is an in-memory bridge: handlers per op, every call recorded.
type fake struct {
	mu       sync.Mutex
	handlers map[string]func(data map[string]any, emit func(any)) (any, error)
	calls    []string
	data     map[string][]map[string]any
}

func newFake() *fake {
	f := &fake{handlers: map[string]func(map[string]any, func(any)) (any, error){}, data: map[string][]map[string]any{}}
	ok := func(v any) func(map[string]any, func(any)) (any, error) {
		return func(map[string]any, func(any)) (any, error) { return v, nil }
	}
	f.handlers["hello"] = ok(map[string]any{"protocol": 1, "units": "codepoint", "ai": map[string]any{"available": false, "error": "TYPESAFE_API_KEY nicht gesetzt"},
		"settings": map[string]any{"start_search": "0"}})
	f.handlers["library"] = ok(map[string]any{"projects": []any{map[string]any{"id": 1, "name": "Allgemein", "count": 0}}, "active": 1, "items": []any{}})
	f.handlers["history"] = ok([]any{map[string]any{"query": "533 abgb", "label": "§ 533 ABGB"}})
	for _, op := range []string{"set_setting", "record_position", "session_prefetch", "remember_law"} {
		f.handlers[op] = ok(true)
	}
	f.handlers["session_headings"] = ok(map[string]any{"done": true})
	f.handlers["parse"] = func(d map[string]any, _ func(any)) (any, error) {
		return map[string]any{"queries": []any{map[string]any{"kind": "norm", "label": "§ " + fmt.Sprint(d["text"]), "badge_label": "Gesetz"}}}, nil
	}
	return f
}

func (f *fake) Call(ctx context.Context, op string, data any, onEvent func(json.RawMessage)) (json.RawMessage, error) {
	var m map[string]any
	b, _ := json.Marshal(data)
	_ = json.Unmarshal(b, &m)
	f.mu.Lock()
	f.calls = append(f.calls, op)
	f.data[op] = append(f.data[op], m)
	h := f.handlers[op]
	f.mu.Unlock()
	if h == nil {
		return nil, &rpc.Error{Message: "Unbekannter Befehl: " + op, Type: "ValueError"}
	}
	emit := func(v any) {
		if onEvent != nil {
			raw, _ := json.Marshal(v)
			onEvent(raw)
		}
	}
	v, err := h(m, emit)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	raw, _ := json.Marshal(v)
	return raw, nil
}

func (f *fake) count(op string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if c == op {
			n++
		}
	}
	return n
}

func (f *fake) last(op string) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	if l := f.data[op]; len(l) > 0 {
		return l[len(l)-1]
	}
	return nil
}

// ---------------------------------------------------------------------- StPO fixture

// stpoSections: § 1 … § 516 with the lettered §§ around 115 (115a … 115h) – like the real
// StPO, whose TOC has ~600 rows; the bug report was cursor in § 240, header § 238, TOC § 115h.
func stpoSections() []string {
	var out []string
	for i := 1; i <= 516; i++ {
		out = append(out, fmt.Sprint(i))
		if i == 115 {
			for _, c := range "abcdefgh" {
				out = append(out, fmt.Sprintf("115%c", c))
			}
		}
	}
	return out
}

func stpoEntry(i int, sec string) map[string]any {
	heading := fmt.Sprintf("Sehr lange Überschrift der Bestimmung %s über Beweisaufnahme, Verfahrensrechte und Fristen", sec)
	return map[string]any{"doc_id": "NOR" + sec, "section": "§ " + sec, "section_num": sec,
		"heading": heading, "depth": 0, "label": "§ " + sec + "  " + heading}
}

func stpoDoc(sec string) map[string]any {
	var blocks []any
	blocks = append(blocks, map[string]any{"style": "ptitle", "text": "Überschrift zu § " + sec})
	for k := 1; k <= 3; k++ {
		blocks = append(blocks, map[string]any{"style": "abs", "text": fmt.Sprintf("(%d) Absatz %d von § %s: %s", k, k, sec,
			strings.Repeat("Das Gericht hat die Beweise in der Hauptverhandlung aufzunehmen. ", 2))})
	}
	return map[string]any{"doc_id": "NOR" + sec, "kind": "norm", "title": "§ " + sec + " StPO",
		"heading": "Überschrift zu § " + sec, "blocks": blocks, "meta": []any{}, "highlights": []any{},
		"source": "https://www.ris.bka.gv.at/Dokument.wxe?Dokumentnummer=NOR" + sec,
		"hit": map[string]any{"doc_id": "NOR" + sec, "kind": "norm", "title": "Strafprozeßordnung 1975",
			"section": "§ " + sec, "gesetzesnummer": "10002326", "abbr": "StPO", "meta": map[string]any{}}}
}

// withStPO installs a StPO session: search "238 stpo" opens § 238.
func (f *fake) withStPO() []string {
	secs := stpoSections()
	var entries []any
	for i, s := range secs {
		entries = append(entries, stpoEntry(i, s))
	}
	session := map[string]any{"key": "10002326", "law": map[string]any{"gesetzesnummer": "10002326", "abbr": "StPO",
		"title": "Strafprozeßordnung 1975", "label": "StPO", "source": "ris"}, "complete": true, "info": map[string]any{},
		"entries": entries}
	index := func(sec string) int {
		for i, s := range secs {
			if s == sec {
				return i
			}
		}
		return -1
	}
	docs := func(idxs []int) []any {
		var out []any
		for _, i := range idxs {
			if i >= 0 && i < len(secs) {
				out = append(out, map[string]any{"index": i, "doc": stpoDoc(secs[i])})
			}
		}
		return out
	}
	f.handlers["search"] = func(d map[string]any, _ func(any)) (any, error) {
		sec := strings.Fields(fmt.Sprint(d["text"]))[0]
		return map[string]any{"ok": true, "label": "§ " + sec + " StPO", "note": "§ " + sec + " StPO",
			"query":    map[string]any{"kind": "norm", "label": "§ " + sec + " StPO"},
			"open_hit": stpoDoc(sec)["hit"], "law": session["law"]}, nil
	}
	f.handlers["session_open"] = func(d map[string]any, _ func(any)) (any, error) {
		idx := 0
		if fo, ok := d["focus"].(map[string]any); ok {
			idx = index(strings.TrimPrefix(fmt.Sprint(fo["section"]), "§ "))
		}
		if fd, ok := d["focus_doc"].(string); ok && fd != "" {
			idx = max(0, index(strings.TrimPrefix(fd, "NOR")))
		}
		var w []int
		for i := max(0, idx-1); i < min(len(secs), idx+batch); i++ {
			w = append(w, i)
		}
		return map[string]any{"session": session, "index": idx, "docs": docs(w), "errors": []any{}}, nil
	}
	f.handlers["session_docs"] = func(d map[string]any, _ func(any)) (any, error) {
		var idxs []int
		for _, v := range d["indices"].([]any) {
			idxs = append(idxs, int(v.(float64)))
		}
		return map[string]any{"docs": docs(idxs), "errors": []any{}}, nil
	}
	return secs
}

// ---------------------------------------------------------------------- key helpers

func key(s string) tea.KeyPressMsg {
	switch s {
	case "enter":
		return tea.KeyPressMsg{Code: tea.KeyEnter}
	case "esc":
		return tea.KeyPressMsg{Code: tea.KeyEscape}
	case "space":
		return tea.KeyPressMsg{Code: tea.KeySpace, Text: " "}
	case "pgdown":
		return tea.KeyPressMsg{Code: tea.KeyPgDown}
	case "pgup":
		return tea.KeyPressMsg{Code: tea.KeyPgUp}
	case "down":
		return tea.KeyPressMsg{Code: tea.KeyDown}
	case "up":
		return tea.KeyPressMsg{Code: tea.KeyUp}
	case "tab":
		return tea.KeyPressMsg{Code: tea.KeyTab}
	case "delete":
		return tea.KeyPressMsg{Code: tea.KeyDelete}
	case "f2":
		return tea.KeyPressMsg{Code: tea.KeyF2}
	}
	if strings.HasPrefix(s, "ctrl+") {
		return tea.KeyPressMsg{Code: rune(s[5]), Mod: tea.ModCtrl}
	}
	r := []rune(s)[0]
	return tea.KeyPressMsg{Code: r, Text: s}
}

func typeText(send func(tea.Msg), s string) {
	for _, r := range s {
		if r == ' ' {
			send(key("space"))
			continue
		}
		send(tea.KeyPressMsg{Code: r, Text: string(r)})
	}
}

// drive runs msgs through Update synchronously, executing returned commands (like the
// runtime, but deterministic): batches are flattened, ticks are skipped.
func drive(t *testing.T, a *App, msgs ...tea.Msg) {
	if t != nil {
		t.Helper()
	}
	for _, m := range msgs {
		run(a, m, 0)
	}
}

func run(a *App, m tea.Msg, depth int) {
	if depth > 200 || m == nil {
		return
	}
	_, cmd := a.Update(m)
	execCmd(a, cmd, depth)
}

func execCmd(a *App, cmd tea.Cmd, depth int) {
	if cmd == nil {
		return
	}
	msg := cmd()
	switch m := msg.(type) {
	case tea.BatchMsg:
		for _, c := range m {
			execCmd(a, c, depth+1)
		}
	case spinTick, toastExpired:
		// timers: not in synchronous tests
	default:
		if isSequence(msg) {
			return
		}
		run(a, msg, depth+1)
	}
}

func isSequence(m tea.Msg) bool {
	return fmt.Sprintf("%T", m) == "tea.sequenceMsg"
}
