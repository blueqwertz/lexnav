//! RIS "risdok" XML and generic HTML (Findok, Parlament) -> Blocks.

use super::model::{Block, Style};
use regex::Regex;
use roxmltree::Node;
use std::sync::LazyLock;

static WS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[ \t\u{a0}\u{2009}\u{202f}]+").unwrap());
static WS_ALL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\s\u{a0}\u{2009}\u{202f}]+").unwrap());

const SKIP: &[&str] = &["kzinhalt", "fzinhalt", "layoutdaten", "metadaten", "feld"];
const LAW_META: &[(&str, &str)] = &[
    ("Inkrafttretensdatum", "In Kraft seit"),
    ("Außerkrafttretensdatum", "Außer Kraft"),
    ("Kundmachungsorgan", "Kundmachung"),
    ("Beachte", "Beachte"),
    ("Anmerkung", "Anmerkung"),
    ("Schlagworte", "Schlagworte"),
];
const DECISION_META: &[&str] = &[
    "Gericht", "Entscheidungsdatum", "Geschäftszahl", "European Case Law Identifier (ECLI)", "ECLI",
    "Rechtssatznummer", "Dokumentnummer", "Dokumenttyp", "Index", "Zuletzt aktualisiert am", "Rechtsgebiet",
    "Fundstelle", "Organ", "Entscheidungsart", "Sammlungsnummer", "Geschäftszahlen",
];
const DROP: &[&str] = &[
    "Kurztitel", "§/Artikel/Anlage", "Gesetzesnummer", "Dokumentnummer", "alte Dokumentnummer",
    "Zuletzt aktualisiert am", "Typ", "Langtitel",
];

fn inline_char(t: &str) -> Option<&'static str> {
    Some(match t {
        "gdash" | "ndash" => "–",
        "mdash" => "—",
        "amp" => "&",
        "tab" | "nbsp" => " ",
        "br" => "\n",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        _ => return None,
    })
}

fn tidy(s: &str) -> String {
    let s = WS.replace_all(s, " ");
    s.split('\n').map(str::trim).collect::<Vec<_>>().join("\n").trim().to_string()
}

pub fn text_of(n: Node) -> String {
    let mut out = String::new();
    fn walk(n: Node, out: &mut String) {
        for c in n.children() {
            if c.is_text() {
                out.push_str(c.text().unwrap_or(""));
            } else if c.is_element() {
                let t = c.tag_name().name();
                if SKIP.contains(&t) {
                    continue;
                }
                if let Some(ch) = inline_char(t) {
                    out.push_str(ch);
                    continue;
                }
                if t == "symbol" {
                    walk(c, out);
                    out.push(' ');
                    continue;
                }
                walk(c, out);
            }
        }
    }
    walk(n, &mut out);
    tidy(&out)
}

fn heading_style(typ: &str) -> Style {
    match typ {
        "g1" | "g1min" => Style::H1,
        "g2" | "anlage" => Style::H2,
        "para" | "art" => Style::PTitle,
        _ => Style::H3,
    }
}

fn list_level(n: Node) -> u8 {
    n.parent_element()
        .and_then(|p| p.attribute("ebene"))
        .and_then(|e| e.parse().ok())
        .unwrap_or(1)
}

fn blocks_of(el: Node, out: &mut Vec<(String, Block)>, section: &mut String) {
    for c in el.children().filter(|c| c.is_element()) {
        let t = c.tag_name().name();
        if SKIP.contains(&t) {
            continue;
        }
        let typ = c.attribute("typ").unwrap_or("");
        match t {
            "ueberschrift" => {
                let txt = text_of(c);
                if typ == "titel" {
                    *section = txt;
                    continue;
                }
                if !txt.is_empty() {
                    out.push((section.clone(), Block::new(heading_style(typ), txt)));
                }
            }
            "absatz" => {
                let txt = text_of(c);
                if txt.is_empty() {
                    continue;
                }
                let st = match typ {
                    "abbtext" => Style::Small,
                    "zitat" => Style::Quote,
                    "ueberschrift" => Style::H3,
                    _ => Style::Abs,
                };
                out.push((section.clone(), Block::new(st, txt)));
            }
            "liste" | "aufzaehlung" | "ziffernliste" | "literaliste" => blocks_of(c, out, section),
            "listelem" => {
                // item text without nested lists
                let mut s = String::new();
                for cc in c.children() {
                    if cc.is_element()
                        && matches!(cc.tag_name().name(), "aufzaehlung" | "liste" | "ziffernliste" | "literaliste")
                    {
                        continue;
                    }
                    if cc.is_text() {
                        s.push_str(cc.text().unwrap_or(""));
                    } else if cc.is_element() {
                        let tn = cc.tag_name().name();
                        if let Some(ch) = inline_char(tn) {
                            s.push_str(ch);
                        } else if !SKIP.contains(&tn) {
                            s.push_str(&text_of(cc));
                            s.push(' ');
                        }
                    }
                }
                let txt = tidy(&s);
                let mut b = Block::new(Style::Li, txt);
                b.indent = list_level(c);
                out.push((section.clone(), b));
                for cc in c.children().filter(|x| x.is_element()) {
                    if matches!(cc.tag_name().name(), "aufzaehlung" | "liste" | "ziffernliste" | "literaliste") {
                        blocks_of(cc, out, section);
                    }
                }
            }
            "schlussteil" => {
                let mut b = Block::new(Style::Abs, text_of(c));
                b.indent = c.attribute("ebene").and_then(|e| e.parse().ok()).unwrap_or(0);
                out.push((section.clone(), b));
            }
            "table" => {
                for row in c.descendants().filter(|x| x.tag_name().name() == "tr") {
                    let cells: Vec<String> = row
                        .children()
                        .filter(|x| matches!(x.tag_name().name(), "td" | "th"))
                        .map(text_of)
                        .collect();
                    if cells.iter().any(|x| !x.is_empty()) {
                        out.push((section.clone(), Block::new(Style::Table, cells.join("  │  "))));
                    }
                }
            }
            "abschnitt" | "nutzdaten" | "div" | "gruppe" | "body" => blocks_of(c, out, section),
            _ => {
                let txt = text_of(c);
                if !txt.is_empty() {
                    out.push((section.clone(), Block::new(Style::Abs, txt)));
                }
            }
        }
    }
}

fn parse_risdok(xml: &str) -> Vec<(String, Block)> {
    let Ok(doc) = roxmltree::Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() },
    ) else {
        return vec![(String::new(), Block::new(Style::Note, "Dokument konnte nicht gelesen werden."))];
    };
    let root = doc.root_element();
    let nutz = root.descendants().find(|n| n.tag_name().name() == "nutzdaten").unwrap_or(root);
    let mut out = vec![];
    let mut sec = String::new();
    blocks_of(nutz, &mut out, &mut sec);
    out
}

/// § document: text blocks, info lines, § heading
pub fn law_blocks(xml: &str) -> (Vec<Block>, Vec<(String, String)>, Option<String>) {
    let mut blocks = vec![];
    let mut info: Vec<(String, String)> = vec![];
    let mut heading = None;
    for (sec, b) in parse_risdok(xml) {
        if sec == "Text" {
            if b.style == Style::PTitle && heading.is_none() {
                heading = Some(b.text.clone());
            }
            blocks.push(b);
        } else if let Some((_, label)) = LAW_META.iter().find(|(k, _)| *k == sec) {
            if let Some(x) = info.iter_mut().find(|(l, _)| l == label) {
                x.1.push(' ');
                x.1.push_str(&b.text);
            } else {
                info.push((label.to_string(), b.text));
            }
        }
    }
    (blocks, info, heading)
}

pub fn decision_blocks(xml: &str) -> (Vec<Block>, Vec<(String, String)>) {
    let mut blocks = vec![];
    let mut info = vec![];
    let mut last = String::new();
    for (sec, b) in parse_risdok(xml) {
        if DROP.contains(&sec.as_str()) {
            continue;
        }
        if DECISION_META.contains(&sec.as_str()) {
            info.push((sec, b.text));
            continue;
        }
        if sec != last {
            blocks.push(Block::new(Style::H2, sec.clone()));
            last = sec;
        }
        blocks.push(b);
    }
    (blocks, info)
}

pub fn generic_blocks(xml: &str) -> Vec<Block> {
    let mut blocks = vec![];
    let mut last = String::new();
    for (sec, b) in parse_risdok(xml) {
        if DROP.contains(&sec.as_str()) {
            continue;
        }
        if sec != last && sec != "Text" && !sec.is_empty() {
            blocks.push(Block::new(Style::H2, sec.clone()));
        }
        last = sec;
        blocks.push(b);
    }
    blocks
}

// ------------------------------------------------------------------ HTML

pub fn html_blocks(html: &str) -> Vec<Block> {
    use scraper::{Html, node::Node as HNode};
    let doc = Html::parse_fragment(html);
    let mut out: Vec<Block> = vec![];
    let mut buf = String::new();
    let mut style = Style::Abs;
    let mut indent = 0u8;

    fn flush(out: &mut Vec<Block>, buf: &mut String, style: Style, indent: u8) {
        let txt: String = buf.split('\n').map(|l| WS_ALL.replace_all(l, " ").trim().to_string()).collect::<Vec<_>>().join("\n");
        let txt = txt.trim().to_string();
        buf.clear();
        if txt.is_empty() {
            return;
        }
        let (style, txt) = if style == Style::Rz {
            let n: String = txt.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            (Style::Rz, if n.is_empty() { txt } else { format!("Rz {n}") })
        } else {
            (style, txt)
        };
        if style.is_heading() {
            if let Some(last) = out.last() {
                if last.style == style && last.text == txt {
                    return;
                }
            }
        }
        out.push(Block { style, text: txt, indent });
    }

    fn style_for(tag: &str, class: &str) -> Option<Style> {
        let c = class.to_lowercase();
        Some(match tag {
            "h1" => Style::H1,
            "h2" => Style::H2,
            "h3" | "h4" | "h5" | "h6" => Style::H3,
            "blockquote" => Style::Quote,
            _ if c.contains("randzahl") => Style::Rz,
            _ if c.contains("berschr") || c.contains("heading") || c.contains("titel") => Style::H3,
            _ if c.contains("zitat") => Style::Quote,
            _ if c.contains("fussnote") || c.contains("footnote") => Style::Small,
            _ => return None,
        })
    }

    struct St<'a> {
        out: &'a mut Vec<Block>,
        buf: &'a mut String,
        style: &'a mut Style,
        indent: &'a mut u8,
    }

    fn walk(node: ego_tree::NodeRef<HNode>, st: &mut St, list_depth: u8, row: &mut Option<Vec<String>>) {
        for child in node.children() {
            match child.value() {
                HNode::Text(t) => {
                    if let Some(r) = row.as_mut() {
                        if let Some(last) = r.last_mut() {
                            last.push_str(t);
                        }
                    } else {
                        st.buf.push_str(t);
                    }
                }
                HNode::Element(e) => {
                    let tag = e.name();
                    match tag {
                        "script" | "style" | "head" | "title" | "noscript" | "button" | "svg" | "img" => continue,
                        "br" => {
                            st.buf.push('\n');
                            continue;
                        }
                        "tr" => {
                            flush(st.out, st.buf, *st.style, *st.indent);
                            let mut r: Option<Vec<String>> = Some(vec![]);
                            walk(child, st, list_depth, &mut r);
                            let cells: Vec<String> = r
                                .unwrap_or_default()
                                .into_iter()
                                .map(|c| WS_ALL.replace_all(&c, " ").trim().to_string())
                                .collect();
                            if cells.iter().any(|c| !c.is_empty()) {
                                st.out.push(Block::new(Style::Table, cells.join("  │  ")));
                            }
                            continue;
                        }
                        "td" | "th" if row.is_some() => {
                            row.as_mut().unwrap().push(String::new());
                            walk(child, st, list_depth, row);
                            continue;
                        }
                        _ => {}
                    }
                    if row.is_some() {
                        walk(child, st, list_depth, row);
                        continue;
                    }
                    let block = matches!(
                        tag,
                        "p" | "div" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote" | "dd" | "dt"
                            | "section" | "article" | "table" | "ul" | "ol" | "dl" | "pre" | "caption"
                    );
                    if !block {
                        walk(child, st, list_depth, row);
                        continue;
                    }
                    flush(st.out, st.buf, *st.style, *st.indent);
                    let prev = (*st.style, *st.indent);
                    let depth = if matches!(tag, "ul" | "ol") { list_depth + 1 } else { list_depth };
                    if let Some(s) = style_for(tag, e.attr("class").unwrap_or("")) {
                        *st.style = s;
                    } else if tag == "li" {
                        *st.style = Style::Li;
                    } else if tag != "div" {
                        *st.style = Style::Abs;
                    }
                    *st.indent = if tag == "li" { list_depth.max(1) } else { prev.1 };
                    walk(child, st, depth, row);
                    flush(st.out, st.buf, *st.style, *st.indent);
                    *st.style = prev.0;
                    *st.indent = prev.1;
                }
                _ => {}
            }
        }
    }

    let mut st = St { out: &mut out, buf: &mut buf, style: &mut style, indent: &mut indent };
    let mut row = None;
    walk(doc.tree.root(), &mut st, 0, &mut row);
    let (s, i) = (*st.style, *st.indent);
    flush(st.out, st.buf, s, i);
    out
}

impl Style {
    pub fn is_heading(self) -> bool {
        matches!(self, Style::H1 | Style::H2 | Style::H3 | Style::PTitle)
    }
}
