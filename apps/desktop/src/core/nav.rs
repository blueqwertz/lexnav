//! Navigator: quick search -> precise requests, sessions (law / Richtlinie / RV) and documents.

use super::doc::{decision_blocks, generic_blocks, html_blocks, law_blocks};
use super::model::*;
use super::net::{self, Net, R};
use super::query::{self, ARTIKEL_LAWS, from_roman, to_roman};
use super::store::{Store, TocRow};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

const DAY: f64 = 24.0 * 3600.0;
pub const CURRENT_GP: &str = "XXVIII";

fn key(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

fn js(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| !x.is_empty())
}

fn gps(n: u32) -> Vec<String> {
    let k = from_roman(CURRENT_GP);
    (0..n).filter(|i| k > *i).map(|i| to_roman(k - i)).collect()
}

#[derive(Clone)]
pub struct Navigator {
    pub net: Net,
    pub store: Arc<Store>,
    locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
}

pub fn ecli_to_gz(ecli: &str) -> (String, Option<String>) {
    let parts: Vec<&str> = ecli.split(':').collect();
    if parts.len() < 5 {
        return ("Justiz".into(), None);
    }
    let court = parts[2];
    let app = if court.starts_with("VFGH") {
        "Vfgh"
    } else if court.starts_with("VWGH") {
        "Vwgh"
    } else if court.starts_with("BVWG") {
        "Bvwg"
    } else {
        "Justiz"
    };
    if app == "Justiz" {
        let re = regex::Regex::new(r"^0*(\d+)([A-Z]+)0*(\d+)\.(\d{2})([A-Z]?)").unwrap();
        if let Some(m) = re.captures(parts[4]) {
            let reg = &m[2];
            let regc = format!("{}{}", &reg[..1], reg[1..].to_lowercase());
            return (app.into(), Some(format!("{}{}{}/{}{}", &m[1], regc, &m[3], &m[4], m[5].to_lowercase())));
        }
    }
    (app.into(), None)
}

impl Navigator {
    pub fn new(store: Arc<Store>) -> Self {
        Navigator { net: Net::new(), store, locks: Default::default() }
    }

    fn lock_for(&self, k: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.locks.lock().unwrap().entry(k.to_string()).or_default().clone()
    }

    /// Cached text fetch with per-key single flight.
    async fn cached<F, Fut>(&self, k: &str, max_age: Option<f64>, f: F) -> R<String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = R<String>>,
    {
        if let Some(v) = self.store.cache_get(k, max_age) {
            return Ok(v);
        }
        let l = self.lock_for(k);
        let _g = l.lock().await;
        if let Some(v) = self.store.cache_get(k, max_age) {
            return Ok(v);
        }
        let v = f().await?;
        self.store.cache_put(k, &v);
        Ok(v)
    }

    async fn cached_json<F, Fut>(&self, k: &str, max_age: Option<f64>, f: F) -> R<Option<Value>>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = R<Option<Value>>>,
    {
        let r = self
            .cached(k, max_age, || async {
                match f().await? {
                    Some(v) => Ok(v.to_string()),
                    None => Err("__none__".into()),
                }
            })
            .await;
        match r {
            Ok(t) => Ok(serde_json::from_str(&t).ok()),
            Err(e) if e == "__none__" => Ok(None),
            Err(e) => Err(e),
        }
    }

    // ============================================================ quick search
    pub async fn search(&self, text: &str) -> Outcome {
        let queries = query::parse(text);
        let mut last: Option<Outcome> = None;
        let mut fuzzy: Option<Outcome> = None;
        let n = queries.len();
        for q in queries {
            let out = self.run(&q).await;
            if q.kind() == Kind::Law && !out.laws.is_empty() && n > 1 {
                fuzzy = Some(out);
                continue;
            }
            if out.ok() {
                self.store.history_add(text, &out.label);
                return out;
            }
            last = Some(out);
        }
        if let Some(f) = fuzzy {
            if !last.as_ref().is_some_and(|l| l.ok()) {
                return f;
            }
        }
        let mut o = last.unwrap_or_default();
        if o.message.is_empty() {
            o.message = "Keine Treffer.".into();
        }
        o
    }

    pub async fn run(&self, q: &Query) -> Outcome {
        let mut o = match q.kind() {
            Kind::Norm => self.run_norm(q).await,
            Kind::Law => {
                let laws = self.resolve_law(q.law.as_deref().unwrap_or("")).await;
                if laws.len() == 1 {
                    Ok(Outcome { law: laws.into_iter().next(), ..Default::default() })
                } else {
                    let msg = if laws.is_empty() { format!("Gesetz „{}“ nicht gefunden", q.law.clone().unwrap_or_default()) } else { String::new() };
                    Ok(Outcome { laws, message: msg, ..Default::default() })
                }
            }
            Kind::Decision => self.run_decision(q).await,
            Kind::Bgbl => self
                .net
                .bgbl(q.bgbl_teil.as_deref().unwrap_or("I"), q.bgbl_nr.as_deref().unwrap_or(""), q.bgbl_jahr.as_deref().unwrap_or(""))
                .await
                .map(|hits| Outcome { open_hit: (hits.len() == 1).then(|| hits[0].clone()), hits, ..Default::default() }),
            Kind::Regv => self.run_regv(q).await,
            Kind::Findok => self.run_findok(q).await,
            Kind::Search => self.net.fulltext(q.text.as_deref().unwrap_or("")).await.map(|hits| Outcome { hits, ..Default::default() }),
        }
        .unwrap_or_else(|e| Outcome { message: e, ..Default::default() });
        o.label = q.label();
        o.note = q.note;
        o
    }

    async fn run_norm(&self, q: &Query) -> R<Outcome> {
        let laws = self.resolve_law(q.law.as_deref().unwrap_or("")).await;
        if laws.is_empty() {
            return Ok(Outcome { message: format!("Gesetz „{}“ nicht gefunden", q.law.clone().unwrap_or_default()), ..Default::default() });
        }
        if laws.len() > 1 {
            return Ok(Outcome { laws, message: "Mehrere Gesetze – bitte wählen".into(), ..Default::default() });
        }
        let mut law = laws.into_iter().next().unwrap();
        let sec = q.section.clone().unwrap_or_default();
        let mut types = vec![q.section_type.clone()];
        if q.section_type != "Anlage" {
            types.push(if q.section_type == "Paragraph" { "Artikel".into() } else { "Paragraph".into() });
        }
        let ab = law.abbr.clone().unwrap_or_default().to_lowercase();
        if ARTIKEL_LAWS.contains(&ab.as_str()) || law.typ.as_deref().is_some_and(|t| t.contains("Vertrag")) {
            types.sort_by_key(|t| t != "Artikel");
        }
        for typ in types {
            let (_, hits) = self.net.norms(&law.key, Some(&sec), Some(&sec), Some(&typ), 1, 20).await?;
            let exact = hits.iter().find(|h| h.section_num.as_deref().unwrap_or("").eq_ignore_ascii_case(&sec)).cloned();
            if let Some(hit) = exact.or(hits.first().cloned()) {
                if law.abbr.is_none() {
                    law.abbr = hit.abbr.clone();
                }
                return Ok(Outcome { open_hit: Some(hit), law: Some(law), ..Default::default() });
            }
        }
        let msg = format!("{sec} nicht in {} gefunden – Inhaltsverzeichnis", law.label());
        Ok(Outcome { law: Some(law), message: msg, ..Default::default() })
    }

    async fn run_decision(&self, q: &Query) -> R<Outcome> {
        let mut app = q.court.clone().unwrap_or("Justiz".into());
        let mut gz = q.gz.clone();
        let single = |hits: Vec<Hit>| Outcome { open_hit: (hits.len() == 1).then(|| hits[0].clone()), hits, ..Default::default() };
        if let Some(e) = &q.ecli {
            let (a, g) = ecli_to_gz(e);
            app = a;
            gz = g;
            if gz.is_none() {
                return Ok(single(self.net.judikatur(&app, None, None, Some(&format!("\"{e}\"")), None, false, 20).await?));
            }
        }
        if let Some(rs) = &q.rs {
            return Ok(single(self.net.judikatur(&app, None, Some(rs), None, None, false, 20).await?));
        }
        if let Some(gz) = gz {
            let mut hits = self.net.judikatur(&app, Some(&gz), None, None, None, false, 50).await?;
            if hits.is_empty() && gz.contains(' ') {
                hits = self.net.judikatur(&app, Some(&gz.replace(' ', "")), None, None, None, false, 50).await?;
            }
            let k = net::norm_gz(&gz);
            let texts: Vec<&Hit> = hits.iter().filter(|h| net::norm_gz(h.gz.as_deref().unwrap_or("")) == k && h.doc_type.as_deref() == Some("Text")).collect();
            let open = if texts.len() == 1 { Some(texts[0].clone()) } else if hits.len() == 1 { Some(hits[0].clone()) } else { None };
            return Ok(Outcome { open_hit: open, hits, ..Default::default() });
        }
        if let Some(t) = &q.text {
            let parts: Vec<&str> = t.splitn(2, ' ').collect();
            let mut hits = if parts.len() == 2 && parts[0].chars().any(|c| c.is_ascii_digit()) {
                self.net.judikatur(&app, None, None, None, Some(&format!("{} §{}", parts[1], parts[0])), true, 100).await?
            } else {
                self.net.judikatur(&app, None, None, Some(t), None, false, 50).await?
            };
            hits.sort_by(|a, b| b.date.cmp(&a.date));
            return Ok(Outcome { hits, ..Default::default() });
        }
        Ok(Outcome { message: "Keine Entscheidungsdaten erkannt".into(), ..Default::default() })
    }

    // ============================================================ laws
    pub async fn resolve_law(&self, name: &str) -> Vec<LawRef> {
        let k = key(name);
        if k.is_empty() {
            return vec![];
        }
        if let Some((g, a, t, ty)) = self.store.law_get(&k) {
            return vec![LawRef { key: g, abbr: a, title: t, typ: ty }];
        }
        let mut cands: Vec<LawRef> = vec![];
        if let Ok(rows) = self.net.shrinkwrap_laws(name).await {
            for r in rows {
                let abbrs: Vec<String> = r["abkuerzungen"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
                let Some(g) = js(&r, "gesetzesnummer") else { continue };
                let lr = LawRef { key: g, abbr: abbrs.first().cloned(), title: js(&r, "kurztitel"), typ: js(&r, "typ") };
                if abbrs.iter().any(|a| key(a) == k) || key(lr.title.as_deref().unwrap_or("")) == k {
                    self.store.law_put(&k, &lr.key, lr.abbr.as_deref(), lr.title.as_deref(), lr.typ.as_deref());
                    return vec![lr];
                }
                cands.push(lr);
            }
        }
        if let Ok(hits) = self.net.find_laws(name).await {
            for h in hits {
                let lr = LawRef { key: h.session.clone().unwrap_or_default(), abbr: h.abbr.clone(), title: Some(h.title.clone()), typ: h.doc_type.clone() };
                if key(h.abbr.as_deref().unwrap_or("")) == k {
                    self.store.law_put(&k, &lr.key, lr.abbr.as_deref(), lr.title.as_deref(), lr.typ.as_deref());
                    return vec![lr];
                }
                if !cands.iter().any(|c| c.key == lr.key) {
                    cands.push(lr);
                }
            }
        }
        cands.truncate(15);
        cands
    }

    fn cached_session(&self, law: &LawRef) -> Option<Session> {
        let rows = self.store.toc_rows(&law.key);
        if rows.is_empty() {
            return None;
        }
        let meta = self.store.toc_meta(&law.key);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
        let fresh = meta.as_ref().is_some_and(|m| m.1 && now - m.0 < 7.0 * DAY);
        let mut law = law.clone();
        if law.abbr.is_none() {
            law.abbr = meta.as_ref().and_then(|m| m.3.clone());
        }
        if law.title.is_none() {
            law.title = meta.as_ref().and_then(|m| m.2.clone());
        }
        let entries = rows
            .into_iter()
            .map(|r| TocEntry { doc_id: r.doc_id, section: r.section, section_num: r.section_num, heading: r.heading, url: r.url, depth: 0 })
            .collect();
        Some(Session { law, entries, complete: fresh, extra: None })
    }

    /// Fast start: cached TOC or a provisional one around `focus`; full TOC via `load_toc`.
    pub async fn open_session(&self, law: &LawRef, focus: Option<&Hit>) -> R<Session> {
        match law.source() {
            Source::Findok => return self.findok_session(law).await,
            Source::Parl => return self.parl_session(law).await,
            Source::Ris => {}
        }
        if let Some(s) = self.cached_session(law) {
            if focus.is_none_or(|f| s.index_of(&f.doc_id).is_some()) {
                return Ok(s);
            }
        }
        let mut law = law.clone();
        let entries = if let Some(f) = focus {
            let n: u32 = f.section_num.as_deref().unwrap_or("").chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
            let typ = if f.section.as_deref().unwrap_or("").starts_with("Art") { "Artikel" } else { "Paragraph" };
            let hits = self
                .net
                .norms(&law.key, Some(&n.saturating_sub(8).to_string()), Some(&(n + 8).to_string()), Some(typ), 1, 100)
                .await
                .map(|x| x.1)
                .unwrap_or_else(|_| vec![f.clone()]);
            let mut e: Vec<TocEntry> = hits.iter().map(toc_from_hit).collect();
            if !e.iter().any(|x| x.doc_id == f.doc_id) {
                e.insert(0, toc_from_hit(f));
            }
            e
        } else {
            let hits = self.net.norms(&law.key, None, None, None, 1, 100).await.map(|x| x.1).unwrap_or_default();
            if law.abbr.is_none() {
                law.abbr = hits.first().and_then(|h| h.abbr.clone());
            }
            hits.iter().map(toc_from_hit).collect()
        };
        Ok(Session { law, entries, complete: false, extra: None })
    }

    pub async fn load_toc(&self, mut s: Session) -> R<Session> {
        if s.law.source() != Source::Ris || s.complete {
            s.complete = true;
            return Ok(s);
        }
        let hits = self.net.law_toc(&s.law.key).await?;
        if hits.is_empty() {
            return Ok(s);
        }
        if s.law.abbr.is_none() {
            s.law.abbr = hits[0].abbr.clone();
        }
        if s.law.title.is_none() {
            s.law.title = Some(hits[0].title.clone());
        }
        let old: HashMap<String, Option<String>> = s.entries.iter().map(|e| (e.doc_id.clone(), e.heading.clone())).collect();
        let cached: HashMap<String, Option<String>> = self.store.toc_rows(&s.law.key).into_iter().map(|r| (r.doc_id, r.heading)).collect();
        let rows: Vec<TocRow> = hits
            .iter()
            .map(|h| TocRow {
                doc_id: h.doc_id.clone(),
                section: h.section.clone().unwrap_or_default(),
                section_num: h.section_num.clone(),
                heading: old.get(&h.doc_id).cloned().flatten().or(cached.get(&h.doc_id).cloned().flatten()),
                url: h.xml_url.clone(),
            })
            .collect();
        self.store.toc_save(&s.law.key, &rows, s.law.title.as_deref(), s.law.abbr.as_deref());
        s.entries = rows
            .into_iter()
            .map(|r| TocEntry { doc_id: r.doc_id, section: r.section, section_num: r.section_num, heading: r.heading, url: r.url, depth: 0 })
            .collect();
        s.complete = true;
        Ok(s)
    }

    async fn ris_xml(&self, doc_id: &str, url: &str) -> R<String> {
        let u = url.to_string();
        self.cached(&format!("xml:{doc_id}"), None, || async move { self.net.fetch(&u).await }).await
    }

    /// One provision / segment / RV part of a session.
    pub async fn session_doc(&self, law: &LawRef, e: &TocEntry, extra: Option<&Value>) -> R<Document> {
        match law.source() {
            Source::Ris => {
                let url = e.url.clone().unwrap_or_else(|| format!("{}/Bundesnormen/{id}/{id}.xml", net::RIS_DOC, id = e.doc_id));
                let xml = self.ris_xml(&e.doc_id, &url).await?;
                let (blocks, info, heading) = law_blocks(&xml);
                if let Some(h) = &heading {
                    if e.heading.as_deref() != Some(h) {
                        self.store.toc_set_heading(&e.doc_id, h);
                    }
                }
                let hit = Hit {
                    doc_id: e.doc_id.clone(),
                    kind: Some(Kind::Norm),
                    title: law.title.clone().unwrap_or_default(),
                    xml_url: e.url.clone(),
                    web_url: Some(format!("https://www.ris.bka.gv.at/Dokumente/Bundesnormen/{}/{}.html", e.doc_id, e.doc_id)),
                    session: Some(law.key.clone()),
                    abbr: law.abbr.clone(),
                    section: Some(e.section.clone()),
                    section_num: e.section_num.clone(),
                    ..Default::default()
                };
                Ok(Document { doc_id: e.doc_id.clone(), kind: Kind::Norm, title: format!("{} {}", e.section, law.label()), heading, blocks, hit, info })
            }
            Source::Findok => {
                let mut ids = extra.cloned().unwrap_or(json!({}));
                ids["segmentId"] = json!(e.doc_id);
                let (html, meta) = self.findok_doc(&ids).await?;
                let hit = Hit {
                    doc_id: e.doc_id.clone(),
                    kind: Some(Kind::Findok),
                    title: law.title.clone().unwrap_or_default(),
                    web_url: Some(net::findok_web(&ids)),
                    session: Some(law.key.clone()),
                    abbr: law.abbr.clone(),
                    section: Some(e.section.clone()),
                    ids: Some(ids),
                    ..Default::default()
                };
                let info = [("Gültig", js(&meta, "inkraft")), ("Dokument", js(&meta, "doktitel"))]
                    .into_iter()
                    .filter_map(|(k, v)| v.map(|v| (k.to_string(), v)))
                    .collect();
                Ok(Document { doc_id: e.doc_id.clone(), kind: Kind::Findok, title: format!("{} · {}", law.label(), e.section), heading: None, blocks: html_blocks(&html), hit, info })
            }
            Source::Parl => {
                let url = e.url.clone().unwrap_or_default();
                let html = self.cached(&format!("parl:html:{url}"), Some(30.0 * DAY), || async { self.net.fetch(&url).await }).await?;
                let hit = Hit {
                    doc_id: e.doc_id.clone(),
                    kind: Some(Kind::Regv),
                    title: law.title.clone().unwrap_or_default(),
                    web_url: Some(url.clone()),
                    session: Some(law.key.clone()),
                    abbr: law.abbr.clone(),
                    section: Some(e.section.clone()),
                    ..Default::default()
                };
                Ok(Document { doc_id: e.doc_id.clone(), kind: Kind::Regv, title: format!("{} · {}", law.label(), e.section), heading: None, blocks: html_blocks(&html), hit, info: vec![] })
            }
        }
    }

    // ============================================================ Findok
    async fn findok_doc(&self, ids: &Value) -> R<(String, Value)> {
        let k = format!("findok:vt:{}", js(ids, "segmentId").or(js(ids, "dokumentId")).unwrap_or_default());
        let ids2 = ids.clone();
        let v = self
            .cached_json(&k, Some(30.0 * DAY), || async move {
                let Some(d) = self.net.findok_volltext(&ids2).await? else { return Ok(None) };
                Ok(Some(json!({
                    "html": d["content"].as_str().unwrap_or(""),
                    "meta": {
                        "titel": js(&d, "titel"), "doktitel": js(&d["dokumentTitel"], "titel"),
                        "inkraft": js(&d, "inkraftString"),
                        "hasToc": d["segmentData"]["hasInhaltsverzeichnis"].as_bool().unwrap_or(false),
                        "indexName": js(&d, "indexName"), "segmentId": js(&d, "segmentId"),
                        "dokumentId": js(&d, "dokumentId"), "konsehId": js(&d, "konsehId"),
                    }
                })))
            })
            .await?
            .ok_or("Findok-Dokument nicht ladbar")?;
        Ok((v["html"].as_str().unwrap_or("").to_string(), v["meta"].clone()))
    }

    async fn findok_rl(&self, abkz: &str) -> R<Option<Value>> {
        let a = abkz.to_string();
        self.cached_json(&format!("findok:abkz:{}", abkz.to_lowercase()), Some(7.0 * DAY), || async move { self.net.findok_abkz(&a).await }).await
    }

    pub async fn resolve_richtlinie(&self, name: &str) -> R<Option<Value>> {
        if let Some(d) = self.findok_rl(name).await? {
            return Ok(Some(d));
        }
        if let Some((_, Some(abbr), _, _)) = self.store.law_get(&format!("findok:{}", key(name))) {
            if let Some(d) = self.findok_rl(&abbr).await? {
                return Ok(Some(d));
            }
        }
        for (_, _, hits) in self.net.findok_search(None, Some(name), &["BMF"], 10).await? {
            for h in hits {
                let abk = h.title.split(',').next().unwrap_or("").trim().to_string();
                if abk.to_lowercase().starts_with(&name.to_lowercase()) {
                    if let Some(d) = self.findok_rl(&abk).await? {
                        self.store.law_put(&format!("findok:{}", key(name)), &format!("findok:{abk}"), Some(&abk), js(&d, "titel").as_deref(), Some("RL"));
                        return Ok(Some(d));
                    }
                }
            }
        }
        Ok(None)
    }

    fn findok_toc(d: &Value) -> Vec<(String, String, u8, String)> {
        let mut out = vec![];
        fn walk(v: &Value, depth: u8, out: &mut Vec<(String, String, u8, String)>) {
            for u in v.as_array().into_iter().flatten() {
                if !u["deleted"].as_bool().unwrap_or(false) {
                    if let Some(seg) = js(u, "segmentId") {
                        out.push((seg, net::strip_tags(&js(u, "linkText").unwrap_or_default()), depth, js(u, "randzahlen").unwrap_or_default()));
                    }
                }
                walk(&u["childrenUeberschrifte"], depth + 1, out);
            }
        }
        walk(&d["inhaltsdokumentData"]["ueberschriften"], 0, &mut out);
        out
    }

    fn rz_range(s: &str) -> Option<(u32, u32)> {
        let nums: Vec<u32> = regex::Regex::new(r"\d+").unwrap().find_iter(s).filter_map(|m| m.as_str().parse().ok()).collect();
        Some((*nums.iter().min()?, *nums.iter().max()?))
    }

    async fn findok_session(&self, law: &LawRef) -> R<Session> {
        let abk = law.key.trim_start_matches("findok:");
        let d = self.findok_rl(abk).await?.ok_or("Richtlinie nicht gefunden")?;
        let mut law = law.clone();
        law.title = law.title.or(js(&d, "titel"));
        let extra = json!({"dokumentId": js(&d, "dokumentId"), "konsehId": js(&d, "konsehId"), "indexName": js(&d, "indexName")});
        let mut seen = std::collections::HashSet::new();
        let entries = Self::findok_toc(&d)
            .into_iter()
            .filter(|(seg, ..)| seen.insert(seg.clone()))
            .map(|(seg, label, depth, rz)| TocEntry { doc_id: seg, section: label, section_num: None, heading: Some(rz).filter(|x| !x.is_empty()), url: None, depth })
            .collect();
        Ok(Session { law, entries, complete: true, extra: Some(extra) })
    }

    async fn run_findok(&self, q: &Query) -> R<Outcome> {
        if let Some(name) = &q.law {
            let Some(d) = self.resolve_richtlinie(name).await? else {
                return Ok(Outcome { message: format!("Richtlinie „{name}“ nicht in Findok gefunden"), ..Default::default() });
            };
            let titel = js(&d, "titel").unwrap_or(name.clone());
            let abk = titel.split(',').next().unwrap_or(name).trim().to_string();
            let law = LawRef { key: format!("findok:{abk}"), abbr: Some(abk.clone()), title: Some(titel), typ: Some("Richtlinie".into()) };
            if let Some(rz) = &q.section {
                let n: u32 = rz.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
                let toc = Self::findok_toc(&d);
                let mut best: Option<&(String, String, u8, String)> = None;
                for t in &toc {
                    if let Some((a, b)) = Self::rz_range(&t.3) {
                        if a <= n && n <= b && best.is_none_or(|x| t.2 >= x.2) {
                            best = Some(t);
                        }
                    }
                }
                if best.is_none() {
                    best = toc.iter().filter_map(|t| Self::rz_range(&t.3).filter(|r| r.0 <= n).map(|r| (r.0, t))).max_by_key(|x| x.0).map(|x| x.1);
                }
                if let Some(t) = best {
                    let hit = Hit { doc_id: t.0.clone(), kind: Some(Kind::Findok), title: abk.clone(), session: Some(law.key.clone()), abbr: Some(abk), section: Some(t.1.clone()), ..Default::default() };
                    return Ok(Outcome { open_hit: Some(hit), law: Some(law), ..Default::default() });
                }
            }
            return Ok(Outcome { law: Some(law), ..Default::default() });
        }
        if let Some(gz) = &q.gz {
            if let Some(d) = self.net.findok_gz(gz).await? {
                let ids = net::findok_ids(&d);
                let hit = Hit {
                    doc_id: js(&d, "segmentId").or(js(&d, "dokumentId")).unwrap_or_default(),
                    kind: Some(Kind::Findok),
                    title: net::strip_tags(&js(&d, "titel").unwrap_or(gz.clone())),
                    subtitle: net::strip_tags(&js(&d["dokumentTitel"], "titel").unwrap_or_default()),
                    web_url: Some(net::findok_web(&ids)),
                    court_app: Some("Bfg".into()),
                    gz: Some(gz.clone()),
                    ids: Some(ids),
                    ..Default::default()
                };
                return Ok(Outcome { open_hit: Some(hit), ..Default::default() });
            }
        }
        let typen: Vec<&str> = match q.court.as_deref() {
            Some(c) => vec![c],
            None => vec!["BMF", "BFG"],
        };
        let res = self.net.findok_search(q.text.as_deref().or(q.gz.as_deref()), None, &typen, 30).await?;
        let hits: Vec<Hit> = res.into_iter().flat_map(|(_, _, h)| h).collect();
        let msg = if hits.is_empty() { "Keine Findok-Treffer".to_string() } else { String::new() };
        Ok(Outcome { hits, message: msg, ..Default::default() })
    }

    /// Findok search hits that belong to a Richtlinie open as a session.
    pub async fn promote(&self, mut hit: Hit) -> Hit {
        if hit.kind() != Kind::Findok || hit.session.is_some() {
            return hit;
        }
        let Some(ids) = hit.ids.clone() else { return hit };
        if let Ok((_, meta)) = self.findok_doc(&ids).await {
            if meta["hasToc"].as_bool().unwrap_or(false) && js(&meta, "indexName").as_deref() == Some("findok-bmf") {
                if let Some(t) = js(&meta, "titel") {
                    let abk = t.split(',').next().unwrap_or("").trim().to_string();
                    if let Ok(Some(_)) = self.findok_rl(&abk).await {
                        hit.session = Some(format!("findok:{abk}"));
                        hit.abbr = Some(abk);
                        if let Some(seg) = js(&meta, "segmentId") {
                            hit.doc_id = seg;
                        }
                    }
                }
            }
        }
        hit
    }

    // ============================================================ Parlament
    async fn gegenstand(&self, gp: &str, nr: &str) -> R<Option<Value>> {
        let (g, n) = (gp.to_string(), nr.to_string());
        self.cached_json(&format!("parl:geg:{gp}:{nr}"), Some(3.0 * DAY), || async move { self.net.parl_gegenstand(&g, &n).await }).await
    }

    async fn rv_list(&self, gp: &str) -> R<Vec<Value>> {
        let g = gp.to_string();
        let v = self
            .cached_json(&format!("parl:rvlist:{gp}"), Some(DAY), || async move { Ok(Some(Value::Array(self.net.parl_rv_list(&g).await?))) })
            .await?;
        Ok(v.and_then(|v| v.as_array().cloned()).unwrap_or_default())
    }

    fn rv_hit(gp: &str, nr: &str, title: &str, date: &str, status: &str) -> Hit {
        let k = format!("parl:{gp}:I:{nr}");
        let mut sub = format!("RV {nr} d.B. {gp}. GP");
        if !date.is_empty() {
            sub.push_str(&format!(" · {date}"));
        }
        if !status.is_empty() {
            sub.push_str(&format!(" · {status}"));
        }
        Hit {
            doc_id: k.clone(),
            kind: Some(Kind::Regv),
            title: title.into(),
            subtitle: sub,
            web_url: Some(format!("{}/gegenstand/{gp}/I/{nr}", net::PARL)),
            session: Some(k),
            abbr: Some(format!("RV {nr}/{gp}")),
            date: Some(date.into()).filter(|d: &String| !d.is_empty()),
            ..Default::default()
        }
    }

    async fn run_regv(&self, q: &Query) -> R<Outcome> {
        if let Some(nr) = &q.doc_nr {
            let list = match &q.gp {
                Some(g) => vec![g.clone()],
                None => gps(2),
            };
            for gp in list {
                if let Some(c) = self.gegenstand(&gp, nr).await? {
                    let hit = Self::rv_hit(&gp, nr, &js(&c, "title").unwrap_or_default(), &js(&c, "einlangen").unwrap_or_default().chars().take(10).collect::<String>(), &js(&c, "type").unwrap_or_default());
                    let law = LawRef { key: hit.doc_id.clone(), abbr: hit.abbr.clone(), title: Some(hit.title.clone()), typ: js(&c, "type") };
                    return Ok(Outcome { open_hit: Some(hit), law: Some(law), ..Default::default() });
                }
            }
            return Ok(Outcome { message: format!("RV {nr} nicht gefunden"), ..Default::default() });
        }
        let text = q.text.clone().unwrap_or_default().to_lowercase();
        let words: Vec<&str> = text.split_whitespace().collect();
        let lists = futures_util::future::join_all(gps(4).into_iter().map(|g| async move { self.rv_list(&g).await })).await;
        let mut hits = vec![];
        for rows in lists.into_iter().flatten() {
            for r in rows {
                let t = js(&r, "title").unwrap_or_default();
                let tl = t.to_lowercase();
                if words.iter().all(|w| tl.contains(w)) {
                    hits.push(Self::rv_hit(&js(&r, "gp").unwrap_or_default(), &js(&r, "nr").unwrap_or_default(), &t, &js(&r, "date").unwrap_or_default(), &js(&r, "status").unwrap_or_default()));
                }
            }
        }
        if hits.is_empty() {
            hits = self.net.ris_regv(&text).await.unwrap_or_default();
        }
        hits.truncate(80);
        Ok(Outcome { open_hit: (hits.len() == 1).then(|| hits[0].clone()), hits, ..Default::default() })
    }

    async fn parl_session(&self, law: &LawRef) -> R<Session> {
        let p: Vec<&str> = law.key.split(':').collect();
        let (gp, nr) = (p.get(1).copied().unwrap_or(""), p.get(3).copied().unwrap_or(""));
        let c = self.gegenstand(gp, nr).await?.ok_or("Gegenstand nicht gefunden")?;
        let mut law = law.clone();
        law.title = law.title.or(js(&c, "title"));
        let mut entries = vec![];
        for (i, g) in c["documents"].as_array().into_iter().flatten().enumerate() {
            let html = g["documents"].as_array().into_iter().flatten().find(|d| d["type"] == "HTML").and_then(|d| js(d, "link"));
            if let Some(h) = html {
                entries.push(TocEntry { doc_id: format!("{}#{i}", law.key), section: js(g, "title").unwrap_or("Dokument".into()), section_num: None, heading: None, url: Some(format!("{}{h}", net::PARL)), depth: 0 });
            }
        }
        Ok(Session { law, entries, complete: true, extra: None })
    }

    // ============================================================ single documents
    pub async fn document(&self, hit: &Hit) -> R<Document> {
        if hit.kind() == Kind::Findok {
            if let Some(ids) = &hit.ids {
                let (html, meta) = self.findok_doc(ids).await?;
                let info = [("Dokument", js(&meta, "doktitel")), ("Gültig", js(&meta, "inkraft"))]
                    .into_iter()
                    .filter_map(|(k, v)| v.map(|v| (k.to_string(), v)))
                    .collect();
                return Ok(Document { doc_id: hit.doc_id.clone(), kind: Kind::Findok, title: js(&meta, "titel").unwrap_or(hit.title.clone()), heading: None, blocks: html_blocks(&html), hit: hit.clone(), info });
            }
        }
        let Some(url) = &hit.xml_url else {
            return Ok(Document { doc_id: hit.doc_id.clone(), kind: hit.kind(), title: hit.title.clone(), heading: None, blocks: vec![Block::new(Style::Note, "Kein Volltext verfügbar.")], hit: hit.clone(), info: vec![] });
        };
        let xml = self.ris_xml(&hit.doc_id, url).await?;
        Ok(match hit.kind() {
            Kind::Norm => {
                let (blocks, info, heading) = law_blocks(&xml);
                Document { doc_id: hit.doc_id.clone(), kind: Kind::Norm, title: format!("{} {}", hit.section.clone().unwrap_or_default(), hit.abbr.clone().unwrap_or_default()), heading, blocks, hit: hit.clone(), info }
            }
            Kind::Decision => {
                let (blocks, info) = decision_blocks(&xml);
                Document { doc_id: hit.doc_id.clone(), kind: Kind::Decision, title: hit.title.clone(), heading: None, blocks, hit: hit.clone(), info }
            }
            k => Document { doc_id: hit.doc_id.clone(), kind: k, title: hit.title.clone(), heading: None, blocks: generic_blocks(&xml), hit: hit.clone(), info: vec![] },
        })
    }

    pub async fn summary(&self, hit: &Hit) -> Summary {
        let app = hit.court_app.clone().unwrap_or_default();
        if hit.doc_id.starts_with("JJR_") || hit.doc_type.as_deref() == Some("Rechtssatz") {
            return Summary { available: false, message: "Für Rechtssätze gibt es keine Zusammenfassung.".into(), sections: vec![] };
        }
        let k = format!("sw:{}", hit.doc_id);
        if let Some(v) = self.store.cache_get(&k, Some(7.0 * DAY)).and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
            return net::to_summary(Some(&v));
        }
        match self.net.shrinkwrap_summary(&app, &hit.doc_id).await {
            Ok(Some(v)) => {
                if v["summary"].is_object() {
                    self.store.cache_put(&k, &v.to_string());
                }
                net::to_summary(Some(&v))
            }
            Ok(None) => net::to_summary(None),
            Err(e) => Summary { available: false, message: format!("shrinkwrap.legal nicht erreichbar: {e}"), sections: vec![] },
        }
    }
}

fn toc_from_hit(h: &Hit) -> TocEntry {
    TocEntry { doc_id: h.doc_id.clone(), section: h.section.clone().unwrap_or_default(), section_num: h.section_num.clone(), heading: None, url: h.xml_url.clone(), depth: 0 }
}
