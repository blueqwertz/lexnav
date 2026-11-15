mod core;

use std::sync::Arc;

fn probe(args: &[String]) {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let store = Arc::new(core::store::Store::open(std::path::PathBuf::from(&args[0])));
    let nav = core::nav::Navigator::new(store);
    rt.block_on(async {
        for q in &args[1..] {
            let t = std::time::Instant::now();
            let out = nav.search(q).await;
            println!("\n== {q} [{}] {:?} msg={:?} hits={} open={:?} law={:?}", out.label, t.elapsed(), out.message, out.hits.len(),
                out.open_hit.as_ref().map(|h| &h.title), out.law.as_ref().map(|l| &l.key));
            let mut hit = out.open_hit.clone().or(out.hits.first().cloned());
            if let Some(h) = hit.take() {
                let h = nav.promote(h).await;
                let law = out.law.clone().or(h.session.clone().map(|k| core::model::LawRef { key: k, abbr: h.abbr.clone(), title: Some(h.title.clone()), typ: None }));
                if let (Some(law), true) = (law, h.kind() != core::model::Kind::Decision) {
                    let s = nav.open_session(&law, Some(&h)).await.unwrap();
                    let i = s.index_of(&h.doc_id).unwrap_or(0);
                    println!("   session {} entries, idx {i}: {:?}", s.entries.len(), s.entries.iter().take(3).map(|e| e.label()).collect::<Vec<_>>());
                    let d = nav.session_doc(&s.law, &s.entries[i], s.extra.as_ref()).await.unwrap();
                    println!("   doc {} ({} blocks) {:?}", d.title, d.blocks.len(), d.blocks.iter().take(4).map(|b| (b.style, b.text.chars().take(50).collect::<String>())).collect::<Vec<_>>());
                    let t = std::time::Instant::now();
                    let s2 = nav.load_toc(s).await.unwrap();
                    println!("   full toc {} in {:?}", s2.entries.len(), t.elapsed());
                } else {
                    let d = nav.document(&h).await.unwrap();
                    println!("   doc {} ({} blocks) info={:?} {:?}", d.title, d.blocks.len(), d.info.iter().take(3).collect::<Vec<_>>(), d.blocks.iter().take(3).map(|b| (b.style, b.text.chars().take(50).collect::<String>())).collect::<Vec<_>>());
                    if h.kind() == core::model::Kind::Decision {
                        let s = nav.summary(&h).await;
                        println!("   summary available={} {:?}", s.available, s.sections.iter().map(|x| &x.0).collect::<Vec<_>>());
                    }
                }
            }
        }
    });
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--probe") {
        probe(&args[2..]);
        return;
    }
}
