//! Quick search: turn free input into precise queries with deterministic rules.
//! Runs synchronously on every keystroke so the UI can show the interpretation live.

use super::model::{Kind, Query};
use regex::Regex;
use std::sync::LazyLock;

macro_rules! re {
    ($name:ident, $pat:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pat).unwrap());
    };
}

re!(RE_ECLI, r"(?i)^ecli:at:([a-z0-9]+):(\d{4}):([a-z0-9.]+)$");
re!(RE_RS, r"(?i)^rs\s*(\d{7})$");
re!(RE_BGBL, r"(?i)^bgbl\.?\s*(?:(i{1,3}|[123])\b\.?)?\s*(?:nr\.?\s*)?(\d{1,4})\s*/\s*(\d{2,4})$");
re!(RE_BGBL_YF, r"(?i)^bgbl\.?\s*(i{1,3}|[123])\.?\s*((?:19|20)\d{2})\s*/\s*(\d{1,4})$");
re!(RE_VWGH, r"(?i)^(?:(ra|ro|fr|fe|ko|ap|ms)\s*)?((?:19|20)\d{2})/(\d{2})/(\d{4})(?:-\d+)?$");
re!(RE_VFGH, r"(?i)^(g|v|e|b|u|w|a|ka|kr|kv|sv|st|wi|f|r)\s*(\d{1,5}(?:-\d+)?)/(\d{2,4})$");
re!(RE_JUSTIZ, r"(?i)^(\d{1,3})\s*([a-z]{1,5})\s*(\d{1,5})\s*/\s*(\d{2,4})\s*([a-z])?$");
re!(RE_BVWG, r"(?i)^([wlig]\d{3})\s+(\d{7}-\d+)$");
re!(RE_LVWG, r"(?i)^lvwg[-\s]");
re!(RE_RV_TITLE, r"(?i)^(?:rv|regv|regierungsvorlagen?)\s*[:\s]\s*(.+)$");
re!(RE_RV_HINT, r"(?i)\b(rv|regv|regierungsvorlage|erl|erläut\w*|eb|erlrv)\b|d\.\s?b\b|\bdb\b|beilagen|blg");
re!(
    RE_RV_NR,
    r"(?i)^(?:(?:erl(?:äut\w*)?|eb|erlrv)\.?\s*)?(?:(?:rv|regv|regierungsvorlage)\.?\s*)?(?:nr\.?\s*)?(\d{1,5})\s*(?:d\.?\s?b\.?|db|der\s+beilagen|beilagen|blg\.?\s*nr\.?|blgnr\.?)?\s*(?:zu\s+den\s+sten\.?\s*prot\w*\.?\s*(?:des\s+nr\.?)?|nr\.?)?\s*,?\s*(?:([ivxl]+|\d{1,2})\.?\s*(?:gp\.?)?)?$"
);
re!(RE_BFG, r"(?i)^(rv|rs|fsrv|ro|vh|ah|av|rd|rr)\s*/\s*(\d{7})\s*/\s*(\d{4})$");
re!(RE_RL, r"(?i)^([a-zäöü][a-zäöü-]*?)\s*((?:19|20)\d{2})?\s*,?\s*(?:rz\.?\s*(\d+[a-z]?))?$");
re!(RE_RL_RZFIRST, r"(?i)^rz\.?\s*(\d+[a-z]?)\s+([a-zäöü][a-zäöü-]*)\s*((?:19|20)\d{2})?$");
re!(RE_FINDOK, r"(?i)^(findok|bfg|bmf|richtlinien?|erlass|ufs)\s*[:\s]\s*(.+)$");
re!(RE_JUD, r"(?i)^(jud(?:ikatur)?|rspr|rechtsprechung|entscheidungen|urteile|ogh|vfgh|vwgh)\s*(?:zu(?:m|r)?\s+)?(.+)$");
re!(RE_SECTION, r"(?i)^\d+[a-z]{0,2}$");
re!(RE_WS, r"\s+");

pub const ARTIKEL_LAWS: &[&str] = &["b-vg", "bvg", "emrk", "stgg", "eu-v", "euv", "aeuv", "grc", "bvg-kinderrechte", "pers-frg"];
const ALIASES: &[(&str, &str)] = &[
    ("bvg", "B-VG"), ("mrk", "EMRK"), ("stgg", "StGG"), ("ugb", "UGB"), ("abgb", "ABGB"),
    ("verfassung", "B-VG"), ("bundesverfassung", "B-VG"), ("strafgesetzbuch", "StGB"),
    ("zivilprozessordnung", "ZPO"), ("exekutionsordnung", "EO"), ("mietrechtsgesetz", "MRG"),
    ("konsumentenschutzgesetz", "KSchG"), ("dsg", "DSG"), ("avg", "AVG"), ("stpo", "StPO"),
];
const RICHTLINIEN: &[(&str, &str)] = &[
    ("estr", "EStR"), ("lstr", "LStR"), ("kstr", "KStR"), ("ustr", "UStR"), ("lrl", "LRL"),
    ("umgrstr", "UmgrStR"), ("vpr", "VPR"), ("invfr", "InvFR"), ("gebr", "GebR"), ("stiftr", "StiftR"),
    ("grestr", "GrEStR"), ("kr", "KR"), ("bao-rl", "BAO-RL"), ("rae", "RAE"), ("dba-rl", "DBA-RL"),
];
const SUB_MARKERS: &[&str] = &["abs", "absatz", "z", "ziff", "ziffer", "lit", "litera", "satz", "s", "ua", "uz"];
const TAIL_MARKERS: &[&str] = &["f", "ff", "ff.", "f.", "idgf", "af", "nf", "ivm"];

fn clean(s: &str) -> String {
    let s = s.trim().replace("§§", "§ ").replace('§', " § ");
    RE_WS.replace_all(&s, " ").trim().to_string()
}

fn roman(x: &str) -> String {
    match x.to_uppercase().as_str() {
        "1" => "I".into(),
        "2" => "II".into(),
        "3" => "III".into(),
        o => o.into(),
    }
}

pub fn to_roman(mut n: u32) -> String {
    let t = [(50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
    let mut out = String::new();
    for (v, s) in t {
        while n >= v {
            out.push_str(s);
            n -= v;
        }
    }
    out
}

pub fn from_roman(s: &str) -> u32 {
    let val = |c| match c {
        'I' => 1,
        'V' => 5,
        'X' => 10,
        'L' => 50,
        _ => 0,
    };
    let cs: Vec<char> = s.to_uppercase().chars().collect();
    let mut total: i64 = 0;
    for i in 0..cs.len() {
        let v = val(cs[i]) as i64;
        if i + 1 < cs.len() && val(cs[i + 1]) as i64 > v { total -= v } else { total += v }
    }
    total.max(0) as u32
}

pub fn norm_gp(gp: Option<&str>) -> Option<String> {
    let g = gp?.trim().trim_end_matches('.').to_uppercase();
    if g.chars().all(|c| c.is_ascii_digit()) && !g.is_empty() {
        return Some(to_roman(g.parse().ok()?));
    }
    if !g.is_empty() && g.chars().all(|c| "IVXL".contains(c)) { Some(g) } else { None }
}

fn law_alias(law: &str) -> String {
    let l = law.to_lowercase();
    ALIASES.iter().find(|(k, _)| *k == l).map(|(_, v)| v.to_string()).unwrap_or_else(|| law.to_string())
}

fn richtlinie(compact: &str) -> Option<Query> {
    let (abk, year, rz) = if let Some(m) = RE_RL_RZFIRST.captures(compact) {
        (m.get(2)?.as_str().to_string(), m.get(3).map(|x| x.as_str().to_string()), m.get(1).map(|x| x.as_str().to_string()))
    } else if let Some(m) = RE_RL.captures(compact) {
        (m.get(1)?.as_str().to_string(), m.get(2).map(|x| x.as_str().to_string()), m.get(3).map(|x| x.as_str().to_string()))
    } else {
        return None;
    };
    let key = abk.to_lowercase();
    let known = RICHTLINIEN.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_string());
    if known.is_none() && !(rz.is_some() && (key.ends_with('r') || key.ends_with("rl"))) {
        return None;
    }
    let mut name = known.unwrap_or(abk);
    if let Some(y) = year {
        name = format!("{name} {y}");
    }
    let mut q = Query::new(Kind::Findok, "Richtlinie · Findok");
    q.law = Some(name);
    q.section = rz;
    Some(q)
}

/// Candidate queries, best first.
pub fn parse(raw: &str) -> Vec<Query> {
    let s = clean(raw);
    if s.is_empty() {
        return vec![];
    }
    let low = s.to_lowercase();
    let compact = low.clone();

    if RE_ECLI.is_match(&compact.replace(' ', "")) {
        let mut q = Query::new(Kind::Decision, "ECLI");
        q.ecli = Some(raw.trim().to_uppercase().replace(' ', ""));
        return vec![q];
    }
    if let Some(m) = RE_RS.captures(&compact) {
        let mut q = Query::new(Kind::Decision, "Rechtssatz");
        q.court = Some("Justiz".into());
        q.rs = Some(format!("RS{}", &m[1]));
        return vec![q];
    }
    if let Some(m) = RE_BGBL_YF.captures(&compact) {
        let mut q = Query::new(Kind::Bgbl, "Bundesgesetzblatt");
        q.bgbl_teil = Some(roman(&m[1]));
        q.bgbl_jahr = Some(m[2].into());
        q.bgbl_nr = Some(m[3].into());
        return vec![q];
    }
    if let Some(m) = RE_BGBL.captures(&compact) {
        let mut q = Query::new(Kind::Bgbl, if m.get(1).is_some() { "Bundesgesetzblatt" } else { "Bundesgesetzblatt (Teil I)" });
        q.bgbl_teil = Some(m.get(1).map(|x| roman(x.as_str())).unwrap_or("I".into()));
        let mut jahr = m[3].to_string();
        if jahr.len() == 2 {
            jahr = format!("{}{}", if jahr.parse::<u32>().unwrap_or(0) < 50 { "20" } else { "19" }, jahr);
        }
        q.bgbl_jahr = Some(jahr);
        q.bgbl_nr = Some(m[2].into());
        return vec![q];
    }
    if let Some(m) = RE_BFG.captures(&compact) {
        let mut q = Query::new(Kind::Findok, "BFG · Findok");
        q.gz = Some(format!("{}/{}/{}", m[1].to_uppercase(), &m[2], &m[3]));
        q.court = Some("BFG".into());
        return vec![q];
    }
    if RE_RV_HINT.is_match(&compact) {
        if let Some(m) = RE_RV_NR.captures(&compact) {
            let mut q = Query::new(Kind::Regv, "Regierungsvorlage · Parlament");
            q.doc_nr = Some(m[1].into());
            q.gp = norm_gp(m.get(2).map(|x| x.as_str()));
            return vec![q];
        }
    }
    if let Some(q) = richtlinie(&compact) {
        return vec![q];
    }
    if let Some(m) = RE_FINDOK.captures(&s) {
        let mut q = Query::new(Kind::Findok, "Findok-Suche");
        q.text = Some(m[2].trim().into());
        q.court = match m[1].to_lowercase().as_str() {
            "bfg" | "ufs" => Some("BFG".into()),
            "bmf" | "richtlinie" | "richtlinien" | "erlass" => Some("BMF".into()),
            _ => None,
        };
        return vec![q];
    }
    if let Some(m) = RE_RV_TITLE.captures(&s) {
        let mut q = Query::new(Kind::Regv, "Regierungsvorlage · Titel");
        q.text = Some(m[1].trim().into());
        return vec![q];
    }
    if let Some(m) = RE_BVWG.captures(&compact) {
        let mut q = Query::new(Kind::Decision, "BVwG");
        q.court = Some("Bvwg".into());
        q.gz = Some(format!("{} {}", m[1].to_uppercase(), &m[2]));
        return vec![q];
    }
    if let Some(m) = RE_VWGH.captures(&compact) {
        let pre = m.get(1).map(|x| {
            let s = x.as_str();
            format!("{}{} ", s[..1].to_uppercase(), &s[1..])
        });
        let mut q = Query::new(Kind::Decision, "VwGH");
        q.court = Some("Vwgh".into());
        q.gz = Some(format!("{}{}/{}/{}", pre.unwrap_or_default(), &m[2], &m[3], &m[4]));
        return vec![q];
    }
    if let Some(m) = RE_JUSTIZ.captures(&compact) {
        let reg = m[2].to_string();
        if !SUB_MARKERS.contains(&reg.as_str()) {
            let mut q = Query::new(Kind::Decision, "OGH / Justiz");
            q.court = Some("Justiz".into());
            let regc = format!("{}{}", reg[..1].to_uppercase(), &reg[1..]);
            q.gz = Some(format!("{}{}{}/{}{}", &m[1], regc, &m[3], &m[4], m.get(5).map(|x| x.as_str()).unwrap_or("")));
            return vec![q];
        }
    }
    if let Some(m) = RE_VFGH.captures(&compact) {
        let mut q = Query::new(Kind::Decision, "VfGH");
        q.court = Some("Vfgh".into());
        q.gz = Some(format!("{} {}/{}", m[1].to_uppercase(), &m[2], &m[3]));
        return vec![q];
    }
    if RE_LVWG.is_match(&compact) {
        let mut q = Query::new(Kind::Decision, "LVwG");
        q.court = Some("Lvwg".into());
        q.gz = Some(s.clone());
        return vec![q];
    }
    if let Some(m) = RE_JUD.captures(&s) {
        let court = match m[1].to_lowercase().as_str() {
            "vfgh" => "Vfgh",
            "vwgh" => "Vwgh",
            _ => "Justiz",
        };
        let inner = parse(&m[2]);
        let mut q = Query::new(Kind::Decision, "Judikatur zur Norm");
        q.court = Some(court.into());
        if let Some(iq) = inner.first().filter(|q| matches!(q.kind(), Kind::Norm | Kind::Law)) {
            q.text = Some(match &iq.section {
                Some(sec) => format!("{} {}", sec, iq.law.clone().unwrap_or_default()),
                None => iq.law.clone().unwrap_or_default(),
            });
        } else {
            q.note = "Judikatur · Volltext";
            q.text = Some(m[2].to_string());
        }
        return vec![q];
    }

    // norm citation
    let toks: Vec<&str> = s.split(' ').collect();
    let mut section_type = "Paragraph";
    let mut section: Option<String> = None;
    let mut law_toks: Vec<String> = vec![];
    let mut skip_next = false;
    let mut explicit = false;
    for t in &toks {
        let tl = t.to_lowercase();
        let tl = tl.trim_matches(|c| c == ',' || c == '.' || c == ';');
        let raw_tl = t.to_lowercase();
        if skip_next {
            skip_next = false;
            continue;
        }
        if tl == "§" {
            explicit = true;
            continue;
        }
        if ["art", "artikel"].contains(&tl) {
            section_type = "Artikel";
            explicit = true;
            continue;
        }
        if ["anl", "anlage"].contains(&tl) {
            section_type = "Anlage";
            explicit = true;
            continue;
        }
        if SUB_MARKERS.contains(&tl) {
            skip_next = true;
            continue;
        }
        if TAIL_MARKERS.contains(&tl) || TAIL_MARKERS.contains(&raw_tl.as_str()) {
            continue;
        }
        if section.is_none() && RE_SECTION.is_match(tl) {
            section = Some(tl.to_string());
            continue;
        }
        if section.is_some() && RE_SECTION.is_match(tl) && law_toks.is_empty() {
            continue;
        }
        law_toks.push(t.trim_matches(|c| c == ',' || c == ';').to_string());
    }
    let law = law_alias(law_toks.join(" ").trim_matches(|c| c == ' ' || c == ',' || c == '.' || c == ';'));
    if let (Some(sec), false) = (&section, law.is_empty()) {
        let mut st = section_type;
        if st == "Paragraph" && !explicit && ARTIKEL_LAWS.contains(&law.to_lowercase().as_str()) {
            st = "Artikel";
        }
        let mut q = Query::new(Kind::Norm, "Normzitat");
        q.law = Some(law);
        q.section = Some(sec.clone());
        q.section_type = st.into();
        return vec![q];
    }
    if !law.is_empty() && law_toks.len() <= 3 && section.is_none() {
        let mut q = Query::new(Kind::Law, "Gesetz");
        q.law = Some(law);
        let mut f = Query::new(Kind::Search, "Volltext");
        f.text = Some(s.clone());
        return vec![q, f];
    }
    let mut f = Query::new(Kind::Search, "Volltext");
    f.text = Some(s);
    vec![f]
}

#[cfg(test)]
mod tests {
    use super::*;
    fn l(s: &str) -> (Kind, String) {
        let q = &parse(s)[0];
        (q.kind(), q.label())
    }
    #[test]
    fn cases() {
        assert_eq!(l("533 abgb"), (Kind::Norm, "§ 533 ABGB".into()));
        assert_eq!(l("§§ 1295 ff ABGB"), (Kind::Norm, "§ 1295 ABGB".into()));
        assert_eq!(l("art 7 b-vg"), (Kind::Norm, "Art. 7 b-vg".into()));
        assert_eq!(l("1295 abs 2 abgb"), (Kind::Norm, "§ 1295 ABGB".into()));
        assert_eq!(l("4 Ob 8/25t"), (Kind::Decision, "4Ob8/25t".into()));
        assert_eq!(l("Ra 2020/01/0001"), (Kind::Decision, "Ra 2020/01/0001".into()));
        assert_eq!(l("G 123/2020"), (Kind::Decision, "G 123/2020".into()));
        assert_eq!(l("RS0014510"), (Kind::Decision, "RS0014510".into()));
        assert_eq!(l("bgbl i 87/2015"), (Kind::Bgbl, "BGBl. I Nr. 87/2015".into()));
        assert_eq!(l("rv 958 xxvii"), (Kind::Regv, "RV 958 d.B. XXVII. GP".into()));
        assert_eq!(l("958 BlgNR 27. GP"), (Kind::Regv, "RV 958 d.B. XXVII. GP".into()));
        assert_eq!(l("rv erbrechts"), (Kind::Regv, "Regierungsvorlage „erbrechts“".into()));
        assert_eq!(l("RV/3100783/2020"), (Kind::Findok, "BFG RV/3100783/2020".into()));
        assert_eq!(l("estr rz 102"), (Kind::Findok, "EStR Rz 102".into()));
        assert_eq!(l("rz 102 estr"), (Kind::Findok, "EStR Rz 102".into()));
        assert_eq!(l("findok liebhaberei"), (Kind::Findok, "Findok „liebhaberei“".into()));
        assert_eq!(l("jud zu 879 abgb").0, Kind::Decision);
        assert_eq!(l("abgb"), (Kind::Law, "ABGB".into()));
        assert_eq!(l("notwehr im strafrecht ausland"), (Kind::Search, "Volltext „notwehr im strafrecht ausland“".into()));
    }
}
