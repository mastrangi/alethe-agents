//! Tokens spent over the whole history kept on this machine: every Claude Code transcript (the
//! default account and the extra ones) and every Codex session. Counts what the models actually
//! processed — input, output and cache writes — and leaves cache reads out, since they re-read
//! the same context on every turn and would swamp the total.
//!
//! Files are parsed once and kept per path; a later call only re-reads the files that changed.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rec {
    /// Hash of the Claude message id; one reply is logged once per content block. 0 = no id.
    id: u64,
    at_ms: i64,
    tokens: u64,
    cost: f64,
    codex: bool,
}

struct FileScan {
    len: u64,
    modified: Option<SystemTime>,
    recs: Vec<Rec>,
}

static CACHE: Mutex<Option<HashMap<PathBuf, FileScan>>> = Mutex::new(None);

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TokenDay {
    pub date: String,
    pub tokens: u64,
    pub cost_usd: f64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TokenAgent {
    pub agent: String,
    pub total: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TokenHistory {
    pub total: u64,
    pub cost_usd: f64,
    /// Local days, oldest first, only days with tokens; the last 400 at most.
    pub days: Vec<TokenDay>,
    pub by_agent: Vec<TokenAgent>,
}

fn hash_str(value: &str) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut hasher);
    hasher.finish().max(1)
}

fn timestamp_ms(value: &serde_json::Value) -> Option<i64> {
    let raw = value.get("timestamp")?.as_str()?;
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|t| t.timestamp_millis())
}

fn parse_claude(reader: impl BufRead) -> Vec<Rec> {
    let mut out = Vec::new();
    for line in reader.lines().map_while(Result::ok) {
        // Cheap filter: most lines carry no usage.
        if !line.contains("\"usage\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let Some(message) = value.get("message") else {
            continue;
        };
        let Some(usage) = message.get("usage") else {
            continue;
        };
        let model = message.get("model").and_then(|v| v.as_str()).unwrap_or("");
        if model == "<synthetic>" {
            continue;
        }
        let u = |k: &str| usage.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
        let cc = usage.get("cache_creation");
        let cc5 = cc
            .and_then(|c| c.get("ephemeral_5m_input_tokens"))
            .and_then(|v| v.as_u64());
        let cc1 = cc
            .and_then(|c| c.get("ephemeral_1h_input_tokens"))
            .and_then(|v| v.as_u64());
        let (cw5, cw1) = match (cc5, cc1) {
            (Some(a), Some(b)) => (a, b),
            _ => (u("cache_creation_input_tokens"), 0),
        };
        let (input, output, cache_read) = (
            u("input_tokens"),
            u("output_tokens"),
            u("cache_read_input_tokens"),
        );
        let tokens = input + output + cw5 + cw1;
        let Some(at_ms) = timestamp_ms(&value) else {
            continue;
        };
        if tokens == 0 {
            continue;
        }
        out.push(Rec {
            id: message
                .get("id")
                .and_then(|v| v.as_str())
                .map(hash_str)
                .unwrap_or(0),
            at_ms,
            tokens,
            cost: crate::agent_cost::claude_cost_usd(model, input, output, cache_read, cw5, cw1)
                .unwrap_or(0.0),
            codex: false,
        });
    }
    out
}

/// Codex logs a running total per session; each event adds what grew since the last one.
fn parse_codex(reader: impl BufRead) -> Vec<Rec> {
    let mut out = Vec::new();
    let mut previous = 0u64;
    for line in reader.lines().map_while(Result::ok) {
        if !line.contains("token_count") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let payload = value.get("payload");
        if payload.and_then(|p| p.get("type")).and_then(|v| v.as_str()) != Some("token_count") {
            continue;
        }
        let Some(total) = payload
            .and_then(|p| p.get("info"))
            .and_then(|i| i.get("total_token_usage"))
        else {
            continue;
        };
        let u = |k: &str| total.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
        // `input_tokens` includes the cached part; keep only what was new.
        let current =
            u("input_tokens").saturating_sub(u("cached_input_tokens")) + u("output_tokens");
        let delta = current.saturating_sub(previous);
        previous = previous.max(current);
        let Some(at_ms) = timestamp_ms(&value) else {
            continue;
        };
        if delta > 0 {
            out.push(Rec {
                id: 0,
                at_ms,
                tokens: delta,
                cost: 0.0,
                codex: true,
            });
        }
    }
    out
}

fn scan(path: &Path, codex: bool) -> Vec<Rec> {
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    let reader = BufReader::new(file);
    if codex {
        parse_codex(reader)
    } else {
        parse_claude(reader)
    }
}

fn local_day(at_ms: i64, utc_offset_minutes: i32) -> Option<String> {
    let local = at_ms + i64::from(utc_offset_minutes) * 60_000;
    chrono::DateTime::from_timestamp_millis(local).map(|t| t.date_naive().to_string())
}

fn summarize<'a>(
    files: impl Iterator<Item = &'a Vec<Rec>>,
    utc_offset_minutes: i32,
) -> TokenHistory {
    let mut seen: HashSet<u64> = HashSet::new();
    let mut days: HashMap<String, (u64, f64)> = HashMap::new();
    let (mut claude, mut codex, mut cost) = (0u64, 0u64, 0f64);
    for recs in files {
        for rec in recs {
            // A resumed or forked session copies earlier replies; count each one once.
            if rec.id != 0 && !seen.insert(rec.id) {
                continue;
            }
            if rec.codex {
                codex += rec.tokens;
            } else {
                claude += rec.tokens;
            }
            cost += rec.cost;
            if let Some(day) = local_day(rec.at_ms, utc_offset_minutes) {
                let entry = days.entry(day).or_insert((0, 0.0));
                entry.0 += rec.tokens;
                entry.1 += rec.cost;
            }
        }
    }
    let mut days: Vec<TokenDay> = days
        .into_iter()
        .map(|(date, (tokens, cost_usd))| TokenDay {
            date,
            tokens,
            cost_usd,
        })
        .collect();
    days.sort_by(|a, b| a.date.cmp(&b.date));
    if days.len() > 400 {
        days.drain(..days.len() - 400);
    }
    let mut by_agent = vec![
        TokenAgent {
            agent: "Claude Code".into(),
            total: claude,
        },
        TokenAgent {
            agent: "Codex".into(),
            total: codex,
        },
    ];
    by_agent.retain(|a| a.total > 0);
    by_agent.sort_by(|a, b| b.total.cmp(&a.total));
    TokenHistory {
        total: claude + codex,
        cost_usd: cost,
        days,
        by_agent,
    }
}

fn history_inner(claude_config_dirs: Vec<String>, utc_offset_minutes: i32) -> TokenHistory {
    let mut claude_roots: Vec<PathBuf> = Vec::new();
    claude_roots.extend(crate::claude_sessions::claude_projects_dir());
    for dir in &claude_config_dirs {
        if let Some(root) = crate::claude_sessions::claude_config_dir(Some(dir)) {
            claude_roots.push(root.join("projects"));
        }
    }
    let mut seen_roots = HashSet::new();
    let mut files: Vec<(PathBuf, bool)> = Vec::new();
    for root in claude_roots {
        let key = fs::canonicalize(&root).unwrap_or(root.clone());
        if !root.is_dir() || !seen_roots.insert(key) {
            continue;
        }
        let mut found = Vec::new();
        crate::codex_sessions::collect_jsonl_files(&root, &mut found);
        files.extend(found.into_iter().map(|p| (p, false)));
    }
    if let Some(root) = crate::codex_sessions::codex_sessions_dir() {
        let mut found = Vec::new();
        crate::codex_sessions::collect_jsonl_files(&root, &mut found);
        files.extend(found.into_iter().map(|p| (p, true)));
    }

    let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let cache = guard.get_or_insert_with(HashMap::new);
    let present: HashSet<&PathBuf> = files.iter().map(|(p, _)| p).collect();
    cache.retain(|path, _| present.contains(path));
    for (path, codex) in &files {
        let meta = fs::metadata(path).ok();
        let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = meta.and_then(|m| m.modified().ok());
        let fresh = cache
            .get(path)
            .is_some_and(|scan| scan.len == len && scan.modified == modified);
        if !fresh {
            cache.insert(
                path.clone(),
                FileScan {
                    len,
                    modified,
                    recs: scan(path, *codex),
                },
            );
        }
    }
    // Oldest files first, so the original of a copied reply is the one kept.
    let mut ordered: Vec<(&PathBuf, &FileScan)> = cache.iter().collect();
    ordered.sort_by(|a, b| a.1.modified.cmp(&b.1.modified).then(a.0.cmp(b.0)));
    summarize(
        ordered.into_iter().map(|(_, scan)| &scan.recs),
        utc_offset_minutes,
    )
}

#[tauri::command]
pub async fn get_token_history(
    claude_config_dirs: Vec<String>,
    utc_offset_minutes: i32,
) -> Result<TokenHistory, String> {
    tokio::task::spawn_blocking(move || {
        history_inner(claude_config_dirs, utc_offset_minutes.clamp(-840, 840))
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLAUDE: &str = r#"{"type":"user","message":{"role":"user","content":"oi"},"timestamp":"2026-12-07T10:00:00Z"}
{"message":{"id":"msg_1","model":"claude-sonnet-4-5","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":1000,"cache_creation_input_tokens":20}},"timestamp":"2026-12-07T10:00:01Z"}
{"message":{"id":"msg_1","model":"claude-sonnet-4-5","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":1000,"cache_creation_input_tokens":20}},"timestamp":"2026-12-07T10:00:02Z"}
{"message":{"id":"msg_2","model":"<synthetic>","usage":{"input_tokens":99,"output_tokens":99}},"timestamp":"2026-12-07T10:00:03Z"}
{"message":{"id":"msg_3","model":"claude-opus-4-5","usage":{"input_tokens":1,"output_tokens":2}},"timestamp":"2026-12-08T02:30:00Z"}
"#;

    const CODEX: &str = r#"{"timestamp":"2026-12-07T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10}}}}
{"timestamp":"2026-12-07T10:01:00Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":150,"cached_input_tokens":60,"output_tokens":30}}}}
{"timestamp":"2026-12-07T10:02:00Z","type":"event_msg","payload":{"type":"token_count","info":null}}
"#;

    #[test]
    fn claude_counts_each_reply_once_without_cache_reads() {
        let recs = parse_claude(CLAUDE.as_bytes());
        assert_eq!(
            recs.len(),
            3,
            "the synthetic reply is skipped, the duplicate line is still parsed"
        );
        let history = summarize([recs].iter(), 0);
        // msg_1 once (10+5+20) + msg_3 (1+2).
        assert_eq!(history.total, 38);
        assert!(history.cost_usd > 0.0);
    }

    #[test]
    fn codex_adds_what_the_running_total_grew() {
        let recs = parse_codex(CODEX.as_bytes());
        // 100-40+10 = 70, then 150-60+30 = 120 → +50.
        assert_eq!(
            recs.iter().map(|r| r.tokens).collect::<Vec<_>>(),
            vec![70, 50]
        );
        let history = summarize([recs].iter(), 0);
        assert_eq!(history.by_agent[0].agent, "Codex");
        assert_eq!(history.total, 120);
    }

    #[test]
    fn days_follow_the_local_clock() {
        let recs = parse_claude(CLAUDE.as_bytes());
        // 02:30 UTC on the 8th is still the 7th in São Paulo (UTC-3).
        let history = summarize([recs.clone()].iter(), -180);
        assert_eq!(history.days.len(), 1);
        assert_eq!(history.days[0].date, "2026-12-07");
        let utc = summarize([recs].iter(), 0);
        assert_eq!(
            utc.days.iter().map(|d| d.date.as_str()).collect::<Vec<_>>(),
            vec!["2026-12-07", "2026-12-08"]
        );
    }
}

#[cfg(test)]
mod real_machine {
    /// `cargo test --lib token_history::real_machine -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn reads_this_machine() {
        let start = std::time::Instant::now();
        let first = super::history_inner(Vec::new(), -180);
        let cold = start.elapsed();
        let start = std::time::Instant::now();
        let again = super::history_inner(Vec::new(), -180);
        println!(
            "total {} cost {:.2} days {} agents {:?} cold {:?} warm {:?}",
            first.total, first.cost_usd, first.days.len(), first.by_agent, cold, start.elapsed()
        );
        assert_eq!(first.total, again.total);
    }
}
