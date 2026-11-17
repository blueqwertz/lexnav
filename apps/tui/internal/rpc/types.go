// Package rpc talks to ris_core.bridge (python -m ris_core.bridge) over line-delimited JSON.
//
// Text offsets (Highlight.Start/End, SearchMatch.Start/End) are Unicode code points (= Go
// runes) per block text: the client announces "codepoint" in hello. All other strings are
// plain UTF-8.
package rpc

import "encoding/json"

// Hit is one document reference (ris_core.models.Hit). Meta stays raw so it round-trips.
type Hit struct {
	DocID          string         `json:"doc_id"`
	Kind           string         `json:"kind"`
	Title          string         `json:"title"`
	Subtitle       string         `json:"subtitle"`
	XMLURL         *string        `json:"xml_url"`
	HTMLURL        *string        `json:"html_url"`
	WebURL         *string        `json:"web_url"`
	Gesetzesnummer *string        `json:"gesetzesnummer"`
	Abbr           *string        `json:"abbr"`
	Section        *string        `json:"section"`
	SectionNum     *string        `json:"section_num"`
	CourtApp       *string        `json:"court_app"`
	GZ             *string        `json:"gz"`
	Date           *string        `json:"date"`
	DocType        *string        `json:"doc_type"`
	Meta           map[string]any `json:"meta"`
	BadgeLabel     string         `json:"badge_label"`
}

// S dereferences an optional string.
func S(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// MetaString returns meta[key] if it is a string.
func (h Hit) MetaString(key string) string {
	if v, ok := h.Meta[key].(string); ok {
		return v
	}
	return ""
}

type Law struct {
	Gesetzesnummer string  `json:"gesetzesnummer"`
	Abbr           *string `json:"abbr"`
	Title          *string `json:"title"`
	Typ            *string `json:"typ"`
	Label          string  `json:"label"`
	Source         string  `json:"source"`
}

type Query struct {
	Kind       string          `json:"kind"`
	Law        *string         `json:"law"`
	Section    *string         `json:"section"`
	Note       string          `json:"note"`
	Label      string          `json:"label"`
	BadgeLabel string          `json:"badge_label"`
	Raw        json.RawMessage `json:"-"`
}

func (q *Query) UnmarshalJSON(b []byte) error {
	type plain Query
	var p plain
	if err := json.Unmarshal(b, &p); err != nil {
		return err
	}
	*q = Query(p)
	q.Raw = append(json.RawMessage(nil), b...)
	return nil
}

func (q Query) MarshalJSON() ([]byte, error) {
	if len(q.Raw) > 0 {
		return q.Raw, nil
	}
	type plain Query
	return json.Marshal(plain(q))
}

type Outcome struct {
	Query   Query  `json:"query"`
	Label   string `json:"label"`
	Note    string `json:"note"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	OpenHit *Hit   `json:"open_hit"`
	Law     *Law   `json:"law"`
	Laws    []Law  `json:"laws"`
	Hits    []Hit  `json:"hits"`
}

type Block struct {
	Style  string `json:"style"`
	Text   string `json:"text"`
	Indent int    `json:"indent"`
}

type Highlight struct {
	ID    int64   `json:"id"`
	Block int     `json:"block"`
	Start int     `json:"start"`
	End   int     `json:"end"`
	Color int     `json:"color"`
	Text  string  `json:"text"`
	Note  *string `json:"note"`
}

// Change is the parsed "Kundmachungsorgan" of a § (last amendment).
type Change struct {
	Text    string `json:"text"`
	Stamm   *Ref   `json:"stamm"`
	Last    *Ref   `json:"last"`
	InForce string `json:"in_force"`
}

// Ref is one Gesetzblatt reference (BGBl. I Nr. 110/2025, JGS Nr. 946/1811 …).
type Ref struct {
	Organ string `json:"organ"`
	Teil  string `json:"teil"`
	Nr    string `json:"nr"`
	Jahr  string `json:"jahr"`
	Label string `json:"label"`
	Query string `json:"query"`
}

type Doc struct {
	DocID      string      `json:"doc_id"`
	Kind       string      `json:"kind"`
	Title      string      `json:"title"`
	Heading    *string     `json:"heading"`
	Blocks     []Block     `json:"blocks"`
	Meta       [][]string  `json:"meta"`
	Hit        *Hit        `json:"hit"`
	Source     string      `json:"source"`
	Reference  string      `json:"reference"`
	Highlights []Highlight `json:"highlights"`
	Changed    *Change     `json:"changed"`
	Citation   string      `json:"citation"`
	Diff       *DiffInfo   `json:"diff"`
	Side       *Side       `json:"side"` // norm_diff with side: true (bridge ≥ 0.3.0)
}

// Side is the paragraph-aligned side-by-side comparison: Doc is the right side (newer
// version, one block per row, style "gap" where only the old side has a paragraph), Left the
// old side's blocks (same length), Marks the changed spans per side ("old" '-', "new" '+').
type Side struct {
	Doc   Doc        `json:"doc"`
	Left  []Block    `json:"left"`
	Marks []DiffMark `json:"marks"`
}

// DiffInfo marks the changed spans of a diff document (code points per block).
type DiffInfo struct {
	Marks   []DiffMark `json:"marks"`
	Added   int        `json:"added"`
	Removed int        `json:"removed"`
	A       string     `json:"a"`
	B       string     `json:"b"`
}

type DiffMark struct {
	Block int    `json:"block"`
	Start int    `json:"start"`
	End   int    `json:"end"`
	Op    string `json:"op"`   // "+" | "-"
	Side  string `json:"side"` // side-by-side: "old" (left) | "new" (right)
}

type Entry struct {
	DocID      string  `json:"doc_id"`
	Section    string  `json:"section"`
	SectionNum *string `json:"section_num"`
	Heading    *string `json:"heading"`
	Depth      int     `json:"depth"`
	Label      string  `json:"label"`
}

type Session struct {
	Key      string         `json:"key"`
	Law      Law            `json:"law"`
	Complete bool           `json:"complete"`
	Info     map[string]any `json:"info"`
	Entries  []Entry        `json:"entries"`
}

func (s *Session) IndexOf(docID string) int {
	for i, e := range s.Entries {
		if e.DocID == docID {
			return i
		}
	}
	return -1
}

type IndexedDoc struct {
	Index int `json:"index"`
	Doc   Doc `json:"doc"`
}

// Opened is the result of session_open (and of open_doc/item_open/highlight_open with
// kind "law"); Kind "doc" carries Doc instead.
type Opened struct {
	Kind    string       `json:"kind"`
	Empty   bool         `json:"empty"`
	Message string       `json:"message"`
	Session *Session     `json:"session"`
	Index   int          `json:"index"`
	Anchor  *string      `json:"anchor"`
	Docs    []IndexedDoc `json:"docs"`
	Errors  []string     `json:"errors"`
	Doc     *Doc         `json:"doc"`
	Summary bool         `json:"summary"`
}

type Docs struct {
	Docs   []IndexedDoc `json:"docs"`
	Errors []string     `json:"errors"`
}

type HistoryRow struct {
	Query string `json:"query"`
	Label string `json:"label"`
}

type Project struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

type Item struct {
	ID       int64   `json:"id"`
	Kind     string  `json:"kind"`
	Ref      string  `json:"ref"`
	Label    string  `json:"label"`
	Title    *string `json:"title"`
	Position int     `json:"position"`
}

type Library struct {
	Projects []Project `json:"projects"`
	Active   int64     `json:"active"`
	Items    []Item    `json:"items"`
	Added    string    `json:"added"`
	Ref      string    `json:"ref"`
}

type HighlightRow struct {
	ID             int64   `json:"id"`
	DocID          string  `json:"doc_id"`
	Gesetzesnummer *string `json:"gesetzesnummer"`
	Section        *string `json:"section"`
	Color          int     `json:"color"`
	Text           string  `json:"text"`
	Note           *string `json:"note"`
	Where          string  `json:"where"`
}

type SummarySection struct {
	Title string   `json:"title"`
	Text  string   `json:"text"`
	Items []string `json:"items"`
}

type Summary struct {
	Available bool             `json:"available"`
	Sections  []SummarySection `json:"sections"`
	Message   string           `json:"message"`
}

type FindTarget struct {
	Index int    `json:"index"`
	DocID string `json:"doc_id"`
	Label string `json:"label"`
}

// SearchMatch is one Strg+F hit. Kind: "section" (the § / Artikel / Anlage designation),
// "heading" (TOC heading or a heading block), "text". Block -1: hit in the TOC (jump to the
// start of the §). ExcerptStart/End mark the hit inside Excerpt (code points).
type SearchMatch struct {
	Index        int    `json:"index"`
	DocID        string `json:"doc_id"`
	Kind         string `json:"kind"`
	KindLabel    string `json:"kind_label"` // § · Art. · Anl. · Rz · Rn · Gliederung · Überschrift · Text
	Label        string `json:"label"`
	Block        int    `json:"block"`
	Start        int    `json:"start"`
	End          int    `json:"end"`
	Excerpt      string `json:"excerpt"`
	ExcerptStart int    `json:"excerpt_start"`
	ExcerptEnd   int    `json:"excerpt_end"`
	Entry        Entry  `json:"entry"`
	Side         string `json:"side"` // side-by-side comparison: "old" (left) | "new" (right)
}

type SearchDone struct {
	Matches  int  `json:"matches"`
	Checked  int  `json:"checked"`
	Total    int  `json:"total"`
	Failures int  `json:"failures"`
	Limited  bool `json:"limited"`
	Complete bool `json:"complete"`
}

type Hello struct {
	Protocol int      `json:"protocol"`
	Version  string   `json:"version"`
	Units    string   `json:"units"`
	Ops      []string `json:"ops"`
	AI       struct {
		Available bool    `json:"available"`
		Name      *string `json:"name"`
		Error     *string `json:"error"`
	} `json:"ai"`
	Settings map[string]*string `json:"settings"`
}

// Version of a § (norm_history).
type Version struct {
	DocID       string  `json:"doc_id"`
	Section     string  `json:"section"`
	ValidFrom   string  `json:"valid_from"`
	ValidTo     *string `json:"valid_to"`
	Kundmachung string  `json:"kundmachung"`
	Change      *Ref    `json:"change"`
	XMLURL      *string `json:"xml_url"`
	WebURL      *string `json:"web_url"`
	Current     bool    `json:"current"`
	Never       bool    `json:"never"`
	Future      bool    `json:"future"`
	Label       string  `json:"label"`
	Span        string  `json:"span"` // "30.07.2026 – 31.12.2026", "01.07.1992 – heute", "ab 01.01.2027"
	Hit         *Hit    `json:"hit"`
}

type DiffSeg struct {
	Op   string `json:"op"` // "=", "-", "+"
	Text string `json:"text"`
}

type DiffBlock struct {
	Style string    `json:"style"`
	Segs  []DiffSeg `json:"segs"`
}

type Diff struct {
	Blocks  []DiffBlock `json:"blocks"`
	Added   int         `json:"added"`
	Removed int         `json:"removed"`
	A       string      `json:"a"`
	B       string      `json:"b"`
}

type Watch struct {
	ID      int64    `json:"id"`
	Kind    string   `json:"kind"` // norm | law
	Label   string   `json:"label"`
	Gnr     string   `json:"gesetzesnummer"`
	Section *string  `json:"section"`
	DocID   *string  `json:"doc_id"`
	Seen    string   `json:"seen"`
	Current string   `json:"current"`
	Changed bool     `json:"changed"`
	OldDoc  *string  `json:"old_doc_id"`
	NewDoc  *string  `json:"new_doc_id"`
	Checked *float64 `json:"checked"`
	Detail  string   `json:"detail"`
}
