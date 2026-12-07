//! Saves a chat attachment from the friends server to a path the person picked in a save dialog.
//! The download happens here so a large file never crosses the webview bridge.

use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

/// The friends server; the same host is in `src/lib/friends/api.ts` and the CSP.
const FRIENDS_SERVER: &str = "https://alethe.nextprospect.com.br";
const MAX_BYTES: u64 = 30 * 1024 * 1024;

fn valid_file_id(id: &str) -> bool {
    (20..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn http_client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(reqwest::Client::new)
}

#[tauri::command]
pub async fn save_friend_file(file_id: String, token: String, path: String) -> Result<(), String> {
    if !valid_file_id(&file_id) {
        return Err("bad file id".into());
    }
    let target = std::path::PathBuf::from(path.trim());
    if !target.is_absolute() || target.parent().is_none_or(|dir| !dir.is_dir()) {
        return Err("bad path".into());
    }
    let resp = http_client()
        .get(format!("{FRIENDS_SERVER}/api/files/{file_id}"))
        .bearer_auth(token.trim())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("download failed: {}", resp.status()));
    }
    // Written beside the target and renamed at the end, so a failed download leaves nothing half-done.
    let partial = target.with_extension("alethe-download");
    let mut out = tokio::fs::File::create(&partial)
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut written = 0u64;
    let result: Result<(), String> = async {
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| e.to_string())?;
            written += chunk.len() as u64;
            if written > MAX_BYTES {
                return Err("file too large".into());
            }
            out.write_all(&chunk).await.map_err(|e| e.to_string())?;
        }
        out.flush().await.map_err(|e| e.to_string())
    }
    .await;
    drop(out);
    if let Err(error) = result {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error);
    }
    tokio::fs::rename(&partial, &target)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::valid_file_id;

    #[test]
    fn only_server_issued_ids_are_accepted() {
        assert!(valid_file_id("abcDEF012_-abcDEF012_-ab"));
        assert!(!valid_file_id("../../etc/passwd-aaaaaaaaaaaa"));
        assert!(!valid_file_id("short"));
        assert!(!valid_file_id("abcDEF012_-abcDEF012_-ab?x=1"));
    }
}
