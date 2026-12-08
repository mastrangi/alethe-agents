// Spotify desktop app on macOS, through AppleScript: what is playing and play/pause/next/previous.
// No sign-in and no Spotify developer app. macOS asks once whether Alethe may control Spotify.
// Never launches Spotify: every script checks `is running` first, which sends no Apple Event.

use crate::spotify::NowPlaying;

/// Field separator in the script output (ASCII unit separator), never part of a track name.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SEP: char = '\u{1f}';

#[cfg(target_os = "macos")]
const CURRENT_SCRIPT: &str = r#"
if application "Spotify" is running then
  tell application "Spotify"
    if player state is stopped then return ""
    set t to current track
    set sep to character id 31
    set pos to (player position * 1000) as integer
    return (player state as text) & sep & (name of t) & sep & (artist of t) & sep & (album of t) & sep & (artwork url of t) & sep & ((duration of t) as text) & sep & (pos as text) & sep & (spotify url of t)
  end tell
end if
return ""
"#;

/// Spotify answered "not authorized" (-1743): the person declined the macOS prompt.
pub const DENIED: &str = "spotify_local_denied";
pub const UNSUPPORTED: &str = "spotify_local_unsupported";

/// Turns `spotify:track:<id>` into a web link; anything else (ads, local files) gets none.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn track_url(uri: &str) -> Option<String> {
    let id = uri.strip_prefix("spotify:track:")?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    Some(format!("https://open.spotify.com/track/{id}"))
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn parse_output(out: &str) -> Option<NowPlaying> {
    let out = out.trim_end_matches(['\n', '\r']);
    if out.is_empty() {
        return None;
    }
    let f: Vec<&str> = out.split(SEP).collect();
    if f.len() < 8 {
        return None;
    }
    let track = f[1].trim();
    if track.is_empty() {
        return None;
    }
    let cover = f[4].trim();
    Some(NowPlaying {
        playing: f[0].trim() == "playing",
        track: track.to_string(),
        artist: f[2].trim().to_string(),
        album: f[3].trim().to_string(),
        cover_url: cover
            .starts_with("https://")
            .then(|| cover.to_string()),
        duration_ms: f[5].trim().parse().unwrap_or(0),
        progress_ms: f[6].trim().parse().unwrap_or(0),
        track_url: track_url(f[7].trim()),
    })
}

#[cfg(target_os = "macos")]
async fn run_script(script: &str) -> Result<String, String> {
    use std::time::Duration;

    let child = tokio::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(Duration::from_secs(5), child)
        .await
        .map_err(|_| "spotify_local_timeout".to_string())?
        .map_err(|e| format!("osascript: {e}"))?;
    if output.status.success() {
        return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if stderr.contains("-1743") {
        return Err(DENIED.to_string());
    }
    // -600 / -1728: Spotify quit or had no track between the check and the call.
    if stderr.contains("-600") || stderr.contains("-1728") {
        return Ok(String::new());
    }
    Err(format!("osascript: {}", stderr.trim()))
}

/// The track in the Spotify app on this Mac, or None when it is closed, stopped or elsewhere.
#[tauri::command]
pub async fn spotify_local_current() -> Result<Option<NowPlaying>, String> {
    #[cfg(target_os = "macos")]
    {
        let out = run_script(CURRENT_SCRIPT).await?;
        Ok(parse_output(&out))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

/// `playpause`, `next` or `previous` on the Spotify app. Does nothing when it is not open.
#[tauri::command]
pub async fn spotify_local_control(action: String) -> Result<(), String> {
    let verb = match action.as_str() {
        "playpause" => "playpause",
        "next" => "next track",
        "previous" => "previous track",
        _ => return Err(format!("unknown action: {action}")),
    };
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "if application \"Spotify\" is running then\n  tell application \"Spotify\" to {verb}\nend if"
        );
        run_script(&script).await.map(|_| ())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = verb;
        Err(UNSUPPORTED.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(fields: &[&str]) -> String {
        fields.join(&SEP.to_string())
    }

    #[test]
    fn parses_a_playing_track() {
        let out = line(&[
            "playing",
            "Song",
            "Band",
            "Album",
            "https://i.scdn.co/image/abc",
            "215000",
            "42000",
            "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
        ]) + "\n";
        let np = parse_output(&out).unwrap();
        assert!(np.playing);
        assert_eq!(np.track, "Song");
        assert_eq!(np.artist, "Band");
        assert_eq!(np.duration_ms, 215000);
        assert_eq!(np.progress_ms, 42000);
        assert_eq!(
            np.track_url.as_deref(),
            Some("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC")
        );
    }

    #[test]
    fn paused_ads_and_empty_output() {
        let paused = line(&["paused", "Song", "Band", "A", "", "1", "0", "spotify:ad:1"]);
        let np = parse_output(&paused).unwrap();
        assert!(!np.playing);
        assert_eq!(np.cover_url, None);
        assert_eq!(np.track_url, None);

        assert!(parse_output("").is_none());
        assert!(parse_output("\n").is_none());
        assert!(parse_output(&line(&["playing", "", "", "", "", "0", "0", ""])).is_none());
        assert!(parse_output("playing").is_none());
    }

    #[test]
    fn rejects_odd_track_ids() {
        assert_eq!(track_url("spotify:track:../x"), None);
        assert_eq!(track_url("spotify:local:a:b"), None);
    }
}
