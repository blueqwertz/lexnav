//! Plain data shared by the core and the UI.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Kind {
    Norm,
    Law,
    Decision,
    Bgbl,
    Regv,
    Findok,
    Search,
}

/// A precise request derived from quick-search input.
#[derive(Clone, Debug, Default)]
pub struct Query {
    pub kind: Option<Kind>,
    pub law: Option<String>,
    pub section: Option<String>,
    pub section_type: String, // Paragraph | Artikel | Anlage
    pub court: Option<String>,
    pub gz: Option<String>,
    pub rs: Option<String>,
    pub ecli: Option<String>,
    pub bgbl_teil: Option<String>,
    pub bgbl_nr: Option<String>,
    pub bgbl_jahr: Option<String>,
    pub gp: Option<String>,
    pub doc_nr: Option<String>,
    pub text: Option<String>,
    pub note: &'static str,
}

impl Query {
    pub fn new(kind: Kind, note: &'static str) -> Self {
        Query { kind: Some(kind), section_type: "Paragraph".into(), note, ..Default::default() }
    }
    pub fn kind(&self) -> Kind {
        self.kind.unwrap_or(Kind::Search)
    }
    pub fn label(&self) -> String {
        let o = |x: &Option<String>| x.clone().unwrap_or_default();
        match self.kind() {
            Kind::Norm => {
                let sym = if self.section_type == "Artikel" { "Art." } else if self.section_type == "Anlage" { "Anl." } else { "§" };
                format!("{sym} {} {}", o(&self.section), o(&self.law))
            }
            Kind::Law => o(&self.law),
            Kind::Decision => self
                .rs
                .clone()
                .or(self.gz.clone())
                .or(self.ecli.clone())
                .unwrap_or_else(|| format!("Judikatur zu {}", o(&self.text))),
            Kind::Bgbl => format!("BGBl. {} Nr. {}/{}", o(&self.bgbl_teil), o(&self.bgbl_nr), o(&self.bgbl_jahr)),
            Kind::Regv => match &self.doc_nr {
                Some(n) => match &self.gp {
                    Some(gp) => format!("RV {n} d.B. {gp}. GP"),
                    None => format!("RV {n} d.B."),
                },
                None => format!("Regierungsvorlage „{}“", o(&self.text)),
            },
            Kind::Findok => {
                if let Some(l) = &self.law {
                    match &self.section {
                        Some(rz) => format!("{l} Rz {rz}"),
                        None => l.clone(),
                    }
                } else if let Some(gz) = &self.gz {
                    format!("BFG {gz}")
                } else {
                    format!("Findok „{}“", o(&self.text))
                }
            }
            Kind::Search => format!("Volltext „{}“", o(&self.text)),
        }
    }
}

/// One document reference (search result or provision).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Hit {
    pub doc_id: String,
    pub kind: Option<Kind>,
    pub title: String,
    pub subtitle: String,
    pub xml_url: Option<String>,
    pub web_url: Option<String>,
    /// Session key: RIS Gesetzesnummer, "findok:<abkz>" or "parl:<GP>:I:<nr>"
    pub session: Option<String>,
    pub abbr: Option<String>,
    pub section: Option<String>,
    pub section_num: Option<String>,
    pub court_app: Option<String>,
    pub gz: Option<String>,
    pub date: Option<String>,
    pub doc_type: Option<String>,
    /// Findok ids (dokumentId, segmentId, konsehId, indexName) as JSON object
    pub ids: Option<serde_json::Value>,
    pub snippet: Option<String>,
}

impl Hit {
    pub fn kind(&self) -> Kind {
        self.kind.unwrap_or(Kind::Search)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Style {
    H1,
    H2,
    H3,
    PTitle, // § heading
    Abs,
    Li,
    Meta,
    Small,
    Table,
    Quote,
    Rz, // Randzahl
    Note,
}

#[derive(Clone, Debug)]
pub struct Block {
    pub style: Style,
    pub text: String,
    pub indent: u8,
}

impl Block {
    pub fn new(style: Style, text: impl Into<String>) -> Self {
        Block { style, text: text.into(), indent: 0 }
    }
}

#[derive(Clone, Debug)]
pub struct Document {
    pub doc_id: String,
    pub kind: Kind,
    pub title: String,
    pub heading: Option<String>,
    pub blocks: Vec<Block>,
    pub hit: Hit,
    pub info: Vec<(String, String)>,
}

#[derive(Clone, Debug)]
pub struct TocEntry {
    pub doc_id: String,
    pub section: String,
    pub section_num: Option<String>,
    pub heading: Option<String>,
    pub url: Option<String>,
    pub depth: u8,
}

impl TocEntry {
    pub fn label(&self) -> String {
        match &self.heading {
            Some(h) if !h.is_empty() => format!("{}  {}", self.section, h),
            _ => self.section.clone(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct LawRef {
    pub key: String, // Gesetzesnummer | findok:<abkz> | parl:<gp>:I:<nr>
    pub abbr: Option<String>,
    pub title: Option<String>,
    pub typ: Option<String>,
}

impl LawRef {
    pub fn label(&self) -> String {
        self.abbr.clone().unwrap_or_else(|| {
            let t = self.title.clone().unwrap_or_else(|| self.key.clone());
            t.chars().take(14).collect()
        })
    }
    pub fn source(&self) -> Source {
        source_of(&self.key)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Ris,
    Findok,
    Parl,
}

pub fn source_of(key: &str) -> Source {
    if key.starts_with("findok:") {
        Source::Findok
    } else if key.starts_with("parl:") {
        Source::Parl
    } else {
        Source::Ris
    }
}

#[derive(Clone, Debug)]
pub struct Session {
    pub law: LawRef,
    pub entries: Vec<TocEntry>,
    pub complete: bool,
    /// Findok: ids of the Richtlinie (dokumentId/konsehId/indexName)
    pub extra: Option<serde_json::Value>,
}

impl Session {
    pub fn index_of(&self, doc_id: &str) -> Option<usize> {
        self.entries.iter().position(|e| e.doc_id == doc_id)
    }
}

/// Result of a quick search.
#[derive(Clone, Debug, Default)]
pub struct Outcome {
    pub label: String,
    pub note: &'static str,
    pub hits: Vec<Hit>,
    pub open_hit: Option<Hit>,
    pub law: Option<LawRef>,
    pub laws: Vec<LawRef>,
    pub message: String,
}

impl Outcome {
    pub fn ok(&self) -> bool {
        self.open_hit.is_some() || !self.hits.is_empty() || self.law.is_some() || !self.laws.is_empty()
    }
}

#[derive(Clone, Debug)]
pub struct Summary {
    pub available: bool,
    pub message: String,
    pub sections: Vec<(String, Vec<String>)>,
}

#[derive(Clone, Debug)]
pub struct Highlight {
    pub id: i64,
    pub doc_id: String,
    pub law_key: Option<String>,
    pub section: Option<String>,
    pub block: usize,
    pub start: usize, // char offsets
    pub end: usize,
    pub color: u8,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct ProjectItem {
    pub id: i64,
    pub kind: String, // law | doc
    pub r#ref: String,
    pub label: String,
    pub title: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Project {
    pub id: i64,
    pub name: String,
}
