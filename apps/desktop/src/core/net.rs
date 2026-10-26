//! HTTP clients: RIS OGD v2.6, Findok (BMF), Parlament open data, shrinkwrap.legal.

use super::model::{Hit, Kind, Summary};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

pub const RIS: &str = "https://data.bka.gv.at/ris/api/v2.6";
pub const RIS_DOC: &str = "https://ogd.ris.bka.gv.at/Dokumente";
pub const FINDOK: &str = "https://findok.bmf.gv.at/findok";
pub const PARL: &str = "https://www.parlament.gv.at";
pub const SHRINK: &str = "https://api.shrinkwrap.legal/api";

pub type R<T> = Result<T, String>;

#[derive(Clone)]
pub struct Net {
    pub http: reqwest::Client,
    sem: Arc<Semaphore>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn as_list(v: &Value) -> Vec<&Value> {
    match v {
        Value::Array(a) => a.iter().collect(),
        Value::Null => vec![],
        o => vec![o],
    }
}

fn items(v: &Value) -> Vec<String> {
    let v = v.get("item").unwrap_or(v);
    as_list(v).into_iter().filter_map(|x| x.as_str().map(String::from)).filter(|s| !s.is_empty()).collect()
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| !x.is_empty())
}

pub fn strip_tags(x: &str) -> String {
    let mut out = String::with_capacity(x.len());
    let mut inside = false;
    for c in x.chars() {
        match c {
            '<' => inside = true,
            '>' => inside = false,
            _ if !inside => out.push(if c == '\u{a0}' { ' ' } else { c }),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn size_name(n: u32) -> &'static str {
    match n {
        0..=10 => "Ten",
        11..=20 => "Twenty",
        21..=50 => "Fifty",
        _ => "OneHundred",
    }
}

impl Net {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .user_agent("Mozilla/5.0 (ris-navigator desktop)")
            .timeout(Duration::from_secs(40))
            .connect_timeout(Duration::from_secs(10))
            .pool_max_idle_per_host(8)
            .gzip(true)
            .build()
            .expect("http client");
        Net { http, sem: Arc::new(Semaphore::new(8)) }
    }

    async fn get_text(&self, url: &str, query: &[(&str, String)]) -> R<String> {
        let _p = self.sem.acquire().await.map_err(err)?;
        let mut last = String::new();
        for attempt in 0..3 {
            match self.http.get(url).query(query).send().await {
                Ok(r) if r.status().is_success() => return r.text().await.map_err(err),
                Ok(r) if r.status().as_u16() == 404 => return Err("404".into()),
                Ok(r) => last = format!("HTTP {}", r.status()),
                Err(e) => last = e.to_string(),
            }
            tokio::time::sleep(Duration::from_millis(500 * (attempt + 1))).await;
        }
        Err(last)
    }

    async fn get_json(&self, url: &str, query: &[(&str, String)]) -> R<Value> {
        let t = self.get_text(url, query).await?;
        serde_json::from_str(&t).map_err(err)
    }

    pub async fn fetch(&self, url: &str) -> R<String> {
        self.get_text(url, &[]).await
    }

    // ============================================================ RIS
    async fn ris_search(&self, endpoint: &str, params: Vec<(&str, String)>, page: u32, size: u32) -> R<(u32, Vec<Value>)> {
        let mut q: Vec<(&str, String)> = params.into_iter().filter(|(_, v)| !v.is_empty()).collect();
        q.push(("Seitennummer", page.to_string()));
        q.push(("DokumenteProSeite", size_name(size).into()));
        let d = self.get_json(&format!("{RIS}/{endpoint}"), &q).await?;
        let r = &d["OgdSearchResult"];
        if let Some(e) = r.get("Error") {
            return Err(e.get("Message").and_then(|m| m.as_str()).unwrap_or("RIS-Fehler").to_string());
        }
        let res = &r["OgdDocumentResults"];
        let total = res["Hits"]["#text"].as_str().and_then(|x| x.parse().ok()).unwrap_or(0);
        let rows = as_list(&res["OgdDocumentReference"]).into_iter().map(|x| x["Data"].clone()).collect();
        Ok((total, rows))
    }

    pub async fn find_laws(&self, title: &str) -> R<Vec<Hit>> {
        let (_, rows) = self
            .ris_search("Bundesrecht", vec![("Applikation", "BrKons".into()), ("Titel", title.into()), ("Fassung.FassungVom", today())], 1, 100)
            .await?;
        let mut seen = std::collections::HashSet::new();
        Ok(rows.iter().map(parse_brkons).filter(|h| seen.insert(h.session.clone())).collect())
    }

    pub async fn norms(&self, gnr: &str, von: Option<&str>, bis: Option<&str>, typ: Option<&str>, page: u32, size: u32) -> R<(u32, Vec<Hit>)> {
        let mut p = vec![("Applikation", "BrKons".to_string()), ("Gesetzesnummer", gnr.into()), ("Fassung.FassungVom", today())];
        if von.is_some() || bis.is_some() {
            p.push(("Abschnitt.Von", von.unwrap_or("").into()));
            p.push(("Abschnitt.Bis", bis.unwrap_or("").into()));
            p.push(("Abschnitt.Typ", typ.unwrap_or("Paragraph").into()));
        }
        let (t, rows) = self.ris_search("Bundesrecht", p, page, size).await?;
        Ok((t, rows.iter().map(parse_brkons).collect()))
    }

    pub async fn law_toc(&self, gnr: &str) -> R<Vec<Hit>> {
        let (total, mut first) = self.norms(gnr, None, None, None, 1, 100).await?;
        let pages = total.div_ceil(100);
        let futs = (2..=pages).map(|p| self.norms(gnr, None, None, None, p, 100));
        for r in futures_util::future::join_all(futs).await {
            first.extend(r?.1);
        }
        Ok(first)
    }

    pub async fn bgbl(&self, teil: &str, nr: &str, jahr: &str) -> R<Vec<Hit>> {
        let app = if jahr.parse::<u32>().unwrap_or(0) >= 2004 { "BgblAuth" } else { "BgblAlt" };
        let t = match teil {
            "I" => "1",
            "II" => "2",
            "III" => "3",
            x => x,
        };
        let (_, rows) = self
            .ris_search("Bundesrecht", vec![("Applikation", app.into()), ("Bgblnummer", format!("{nr}/{jahr}")), ("Teil", t.into())], 1, 20)
            .await?;
        let hits: Vec<Hit> = rows.iter().map(|d| parse_generic(d, Kind::Bgbl)).collect();
        let want = format!("_{jahr}_{teil}_{nr}");
        let exact: Vec<Hit> = hits.iter().filter(|h| h.doc_id.ends_with(&want)).cloned().collect();
        Ok(if exact.is_empty() { hits } else { exact })
    }

    pub async fn ris_regv(&self, titel: &str) -> R<Vec<Hit>> {
        let (_, rows) = self
            .ris_search("Bundesrecht", vec![("Applikation", "RegV".into()), ("Titel", titel.into())], 1, 50)
            .await?;
        Ok(rows.iter().map(|d| parse_generic(d, Kind::Regv)).collect())
    }

    pub async fn fulltext(&self, words: &str) -> R<Vec<Hit>> {
        let (_, rows) = self
            .ris_search("Bundesrecht", vec![("Applikation", "BrKons".into()), ("Suchworte", words.into()), ("Fassung.FassungVom", today())], 1, 50)
            .await?;
        Ok(rows.iter().map(parse_brkons).collect())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn judikatur(&self, app: &str, gz: Option<&str>, rs: Option<&str>, suchworte: Option<&str>, norm: Option<&str>, rechtssaetze: bool, size: u32) -> R<Vec<Hit>> {
        let mut p = vec![
            ("Applikation", app.to_string()),
            ("Geschaeftszahl", gz.unwrap_or("").into()),
            ("Rechtssatznummer", rs.unwrap_or("").into()),
            ("Suchworte", suchworte.unwrap_or("").into()),
            ("Norm", norm.unwrap_or("").into()),
        ];
        if rs.is_none() {
            p.push(("Dokumenttyp.SucheInEntscheidungstexten", "true".into()));
        }
        if rechtssaetze {
            p.push(("Dokumenttyp.SucheInRechtssaetzen", "true".into()));
        }
        let (_, rows) = self.ris_search("Judikatur", p, 1, size).await?;
        let mut hits: Vec<Hit> = rows.iter().map(parse_judikatur).collect();
        if let Some(gz) = gz {
            let key = norm_gz(gz);
            hits.sort_by_key(|h| (norm_gz(h.gz.as_deref().unwrap_or("")) != key, h.doc_type.as_deref() != Some("Text")));
        }
        Ok(hits)
    }

    // ============================================================ shrinkwrap
    pub async fn shrinkwrap_laws(&self, q: &str) -> R<Vec<Value>> {
        let v = self
            .get_json(&format!("{SHRINK}/norm/laws"), &[("jurisdiction", "AT".into()), ("query", q.into()), ("limit", "10".into())])
            .await?;
        Ok(as_list(&v).into_iter().cloned().collect())
    }

    pub async fn shrinkwrap_summary(&self, court_app: &str, doc_id: &str) -> R<Option<Value>> {
        let court = match court_app {
            "Justiz" => "Justiz",
            "Vwgh" => "VwGH",
            "Vfgh" => "VfGH",
            "Bvwg" => "BVwG",
            "Lvwg" => "LVwG",
            "Dsk" => "DSB",
            "Gbk" => "GBK",
            _ => return Ok(None),
        };
        match self.get_json(&format!("{SHRINK}/case-law/shrinkwrap/{court}/{doc_id}"), &[]).await {
            Ok(v) => Ok(Some(v)),
            Err(e) if e == "404" => Ok(None),
            Err(e) => Err(e),
        }
    }

    // ============================================================ Findok
    pub async fn findok_search(&self, text: Option<&str>, titel: Option<&str>, typen: &[&str], size: u32) -> R<Vec<(String, u32, Vec<Hit>)>> {
        use futures_util::StreamExt;
        let now = chrono::Local::now();
        let mut q: Vec<(&str, String)> = vec![
            ("page", "1".into()),
            ("size", size.to_string()),
            ("inklVerweise", "true".into()),
            ("inklUfs", "false".into()),
            ("nurAmtlVeroeff", "false".into()),
            ("inklThesaurus", "true".into()),
            ("typen", typen.join(",")),
            ("rv", "1997".into()),
            ("gueltigkeitRequest.datum", now.format("%Y-%m-%d").to_string()),
            ("gueltigkeitRequest.jahr", now.format("%Y").to_string()),
            ("gueltigkeitRequest.gueltigkeit", "GUELTIG_AM".into()),
            ("sort.value", "1".into()),
        ];
        if let Some(t) = text {
            q.push(("suchbegriff", t.into()));
        }
        if let Some(t) = titel {
            q.push(("titel", t.into()));
        }
        let _p = self.sem.acquire().await.map_err(err)?;
        let resp = self
            .http
            .get(format!("{FINDOK}/api/dokumente"))
            .query(&q)
            .header("Accept", "text/event-stream")
            .send()
            .await
            .map_err(err)?;
        if resp.status().as_u16() == 404 {
            return Ok(vec![]);
        }
        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        let mut out = vec![];
        let mut expected: Option<usize> = None;
        while let Some(chunk) = stream.next().await {
            buf.push_str(&String::from_utf8_lossy(&chunk.map_err(err)?));
            while let Some(i) = buf.find('\n') {
                let line: String = buf.drain(..=i).collect();
                let Some(data) = line.trim_end().strip_prefix("data:") else { continue };
                let Ok(ev) = serde_json::from_str::<Value>(data) else { continue };
                if expected.is_none() {
                    expected = Some(
                        as_list(&ev["tabStruct"]).iter().map(|t| as_list(&t["registerNamen"]).len()).sum(),
                    );
                }
                let reg = s(&ev, "registerName").unwrap_or_default();
                let pr = &ev["pageResults"];
                let total = pr["totalSize"].as_u64().unwrap_or(0) as u32;
                let hits = as_list(&pr["searchResults"]).into_iter().map(|r| findok_hit(r, &reg)).collect();
                out.push((reg, total, hits));
                if expected.is_some_and(|e| e > 0 && out.len() >= e) {
                    return Ok(out);
                }
            }
        }
        Ok(out)
    }

    async fn findok_get(&self, path: &str, q: &[(&str, String)]) -> R<Option<Value>> {
        match self.get_text(&format!("{FINDOK}/api/{path}"), q).await {
            Ok(t) if t.trim().is_empty() => Ok(None),
            Ok(t) => Ok(serde_json::from_str(&t).ok()),
            Err(e) if e == "404" || e.contains("500") || e.contains("204") => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub async fn findok_volltext(&self, ids: &Value) -> R<Option<Value>> {
        let q: Vec<(&str, String)> = ["dokumentId", "konsehId", "segmentId", "indexName", "recordId"]
            .into_iter()
            .filter_map(|k| s(ids, k).map(|v| (k, v)))
            .collect();
        self.findok_get("volltext", &q).await
    }

    pub async fn findok_abkz(&self, abkz: &str) -> R<Option<Value>> {
        Ok(self.findok_get("volltext/abkz", &[("abkz", abkz.into())]).await?.filter(|d| d.get("konsehId").is_some_and(|x| x.is_string())))
    }

    pub async fn findok_gz(&self, gz: &str) -> R<Option<Value>> {
        Ok(self.findok_get("volltext/gz", &[("gz", gz.into())]).await?.filter(|d| d.get("dokumentId").is_some_and(|x| x.is_string())))
    }

    // ============================================================ Parlament
    pub async fn parl_rv_list(&self, gp: &str) -> R<Vec<Value>> {
        let _p = self.sem.acquire().await.map_err(err)?;
        let r = self
            .http
            .post(format!("{PARL}/Filter/api/filter/data/101"))
            .query(&[("js", "eval"), ("showAll", "true")])
            .json(&json!({"GP_CODE": [gp], "VHG": ["RV"], "DOKTYP": ["RV"]}))
            .send()
            .await
            .map_err(err)?;
        let d: Value = r.json().await.map_err(err)?;
        let names: Vec<String> = as_list(&d["header"])
            .iter()
            .map(|h| h.get("label").and_then(|x| x.as_str()).or(h.as_str()).unwrap_or("").to_string())
            .collect();
        let idx = |n: &str| names.iter().position(|x| x == n);
        let (gi, ni, ti, di, si) = (idx("GP_CODE"), idx("INR"), idx("Betreff"), idx("Datum"), idx("Abstimmung 3. Lesung"));
        let get = |row: &Value, i: Option<usize>| -> String {
            i.and_then(|i| row.get(i)).map(|v| v.as_str().map(String::from).unwrap_or_else(|| if v.is_null() { String::new() } else { v.to_string() })).unwrap_or_default()
        };
        Ok(as_list(&d["rows"])
            .into_iter()
            .map(|row| json!({"gp": get(row, gi), "nr": get(row, ni), "title": get(row, ti), "date": get(row, di), "status": get(row, si)}))
            .collect())
    }

    pub async fn parl_gegenstand(&self, gp: &str, nr: &str) -> R<Option<Value>> {
        match self.get_json(&format!("{PARL}/gegenstand/{gp}/I/{nr}"), &[("json", "true".into())]).await {
            Ok(v) => Ok(v.get("content").cloned()),
            Err(e) if e == "404" => Ok(None),
            Err(e) => Err(e),
        }
    }
}

pub fn norm_gz(gz: &str) -> String {
    gz.split_whitespace().collect::<String>().to_lowercase()
}

fn urls(d: &Value) -> (Option<String>, Option<String>) {
    let refs = as_list(&d["Dokumentliste"]["ContentReference"]);
    let main = refs.iter().find(|r| r["ContentType"] == "MainDocument").or(refs.first());
    let mut xml = None;
    let mut html = None;
    if let Some(m) = main {
        for u in as_list(&m["Urls"]["ContentUrl"]) {
            match u["DataType"].as_str() {
                Some("Xml") if xml.is_none() => xml = s(u, "Url"),
                Some("Html") if html.is_none() => html = s(u, "Url"),
                _ => {}
            }
        }
    }
    (xml, html)
}

pub fn parse_brkons(d: &Value) -> Hit {
    let m = &d["Metadaten"];
    let br = &m["Bundesrecht"];
    let k = &br["BrKons"];
    let (xml, _) = urls(d);
    let sec = s(k, "ArtikelParagraphAnlage").unwrap_or_default();
    Hit {
        doc_id: s(&m["Technisch"], "ID").unwrap_or_default(),
        kind: Some(Kind::Norm),
        title: s(br, "Kurztitel").unwrap_or_default(),
        subtitle: sec.clone(),
        xml_url: xml,
        web_url: s(&m["Allgemein"], "DokumentUrl"),
        session: s(k, "Gesetzesnummer"),
        abbr: s(k, "Abkuerzung"),
        section: Some(sec),
        section_num: s(k, "Paragraphnummer"),
        date: s(k, "Inkrafttretensdatum"),
        doc_type: s(k, "Typ"),
        ..Default::default()
    }
}

pub fn parse_judikatur(d: &Value) -> Hit {
    let m = &d["Metadaten"];
    let j = &m["Judikatur"];
    let app = s(&m["Technisch"], "Applikation").unwrap_or("Justiz".into());
    let sub = &j[app.as_str()];
    let gzs = items(&j["Geschaeftszahl"]);
    let gz = gzs.first().map(|g| g.split(';').next().unwrap_or("").trim().to_string()).unwrap_or_default();
    let (xml, _) = urls(d);
    let doc_type = s(j, "Dokumenttyp").unwrap_or_default();
    let court = s(sub, "Gericht").or(s(&m["Technisch"], "Organ")).unwrap_or(app.clone());
    let rs = items(&sub["Rechtssatznummern"]);
    let date = s(j, "Entscheidungsdatum");
    let title = if doc_type == "Rechtssatz" && !rs.is_empty() { format!("{court} {gz} ({})", rs[0]) } else { format!("{court} {gz}") };
    Hit {
        doc_id: s(&m["Technisch"], "ID").unwrap_or_default(),
        kind: Some(Kind::Decision),
        subtitle: format!("{doc_type} · {}", date.clone().unwrap_or_default()),
        title,
        xml_url: xml,
        web_url: s(&m["Allgemein"], "DokumentUrl"),
        court_app: Some(app),
        gz: Some(gz),
        date,
        doc_type: Some(doc_type),
        snippet: Some(items(&j["Normen"]).join(", ")).filter(|x| !x.is_empty()),
        ..Default::default()
    }
}

pub fn parse_generic(d: &Value, kind: Kind) -> Hit {
    let m = &d["Metadaten"];
    let br = &m["Bundesrecht"];
    let (xml, _) = urls(d);
    let sub = br.as_object().and_then(|o| o.values().find(|v| v.is_object())).cloned().unwrap_or(Value::Null);
    let parts: Vec<String> = ["Abkuerzung", "Beschlussdatum", "Ausgabedatum"].iter().filter_map(|k| s(&sub, k)).collect();
    Hit {
        doc_id: s(&m["Technisch"], "ID").unwrap_or_default(),
        kind: Some(kind),
        title: s(br, "Kurztitel").or(s(br, "Titel")).unwrap_or_default(),
        subtitle: parts.join(" · "),
        xml_url: xml,
        web_url: s(&m["Allgemein"], "DokumentUrl"),
        date: s(&sub, "Beschlussdatum").or(s(&sub, "Ausgabedatum")),
        ..Default::default()
    }
}

pub fn findok_ids(v: &Value) -> Value {
    let mut o = serde_json::Map::new();
    for k in ["dokumentId", "segmentId", "konsehId", "indexName"] {
        if let Some(x) = s(v, k) {
            o.insert(k.into(), Value::String(x));
        }
    }
    Value::Object(o)
}

pub fn findok_web(ids: &Value) -> String {
    let q: Vec<String> = ["dokumentId", "segmentId", "konsehId", "indexName"]
        .iter()
        .filter_map(|k| s(ids, k).map(|v| format!("{k}={v}")))
        .collect();
    format!("{FINDOK}/volltext?{}", q.join("&"))
}

fn findok_hit(r: &Value, reg: &str) -> Hit {
    let ids = findok_ids(r);
    let gueltig = s(r, "gueltigAbString").map(|g| format!(" · {g}")).unwrap_or_default();
    Hit {
        doc_id: s(r, "segmentId").or(s(r, "dokumentId")).unwrap_or_default(),
        kind: Some(Kind::Findok),
        title: strip_tags(&s(r, "title").unwrap_or_default()),
        subtitle: format!("{}{}", strip_tags(&s(r, "dokumenttyp").unwrap_or_default()), gueltig),
        web_url: Some(findok_web(&ids)),
        court_app: Some(if reg == "BFG" { "Bfg".into() } else { "Findok".into() }),
        ids: Some(ids),
        snippet: s(r, "snippet").map(|x| strip_tags(&x)),
        doc_type: Some(reg.to_string()),
        ..Default::default()
    }
}

pub fn to_summary(data: Option<&Value>) -> Summary {
    let fields = [
        ("zeitungstitel_rechtszeitschrift", "Titel"),
        ("zusammenfassung_3_saetze", "Kurz"),
        ("sachverhalt", "Sachverhalt"),
        ("begehren", "Begehren"),
        ("gegenvorbringen", "Gegenvorbringen"),
        ("entscheidung_gericht", "Entscheidung"),
        ("schlussfolgerungen", "Rechtssätze"),
        ("wichtige_normen", "Normen"),
        ("hauptrechtsgebiete", "Rechtsgebiete"),
        ("unterrechtsgebiete", "Stichworte"),
        ("zusammenfassung_3_absaetze", "Zusammenfassung"),
    ];
    let Some(d) = data else {
        return Summary { available: false, message: "Keine shrinkwrap.legal-Zusammenfassung verfügbar.".into(), sections: vec![] };
    };
    let sm = &d["summary"];
    if !sm.is_object() {
        return Summary { available: false, message: "Zusammenfassung (noch) nicht verfügbar.".into(), sections: vec![] };
    }
    let mut out = vec![];
    let art: Vec<String> = ["art", "ausgang", "rechtsmittel"].iter().filter_map(|k| s(sm, k)).collect();
    if !art.is_empty() {
        out.push(("Art".to_string(), vec![art.join(" · ")]));
    }
    for (k, label) in fields {
        let v = &sm[k];
        let vals: Vec<String> = match v {
            Value::String(x) if !x.trim().is_empty() => vec![x.trim().to_string()],
            Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from).or_else(|| (!x.is_null()).then(|| x.to_string()))).collect(),
            _ => vec![],
        };
        if !vals.is_empty() {
            out.push((label.to_string(), vals));
        }
    }
    Summary { available: true, message: String::new(), sections: out }
}
