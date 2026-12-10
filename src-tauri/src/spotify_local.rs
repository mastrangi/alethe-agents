// Spotify desktop app on macOS, through AppleScript: what is playing and play/pause/next/previous.
// No sign-in and no Spotify developer app. macOS asks once whether Alethe may control Spotify.
// Never launches Spotify: every script checks `is running` first, which sends no Apple Event.

use crate::spotify::NowPlaying;
use crate::spotify_library::valid_uri;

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
    return (player state as text) & sep & (name of t) & sep & (artist of t) & sep & (album of t) & sep & (artwork url of t) & sep & ((duration of t) as text) & sep & (pos as text) & sep & (spotify url of t) & sep & ((sound volume) as text) & sep & (shuffling as text) & sep & (repeating as text)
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
    let uri = f[7].trim();
    let flag = |i: usize| f.get(i).map(|v| v.trim() == "true");
    Some(NowPlaying {
        playing: f[0].trim() == "playing",
        track: track.to_string(),
        artist: f[2].trim().to_string(),
        album: f[3].trim().to_string(),
        cover_url: cover.starts_with("https://").then(|| cover.to_string()),
        duration_ms: f[5].trim().parse().unwrap_or(0),
        progress_ms: f[6].trim().parse().unwrap_or(0),
        track_url: track_url(uri),
        uri: valid_uri(uri, &["track"]).then(|| uri.to_string()),
        volume: f.get(8).and_then(|v| v.trim().parse::<u8>().ok()),
        shuffle: flag(9),
        repeat: flag(10),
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

/// The AppleScript statements for one action. Every value that reaches the script is a validated
/// number, boolean or `spotify:` URI, so nothing from the caller is spliced in as text.
fn control_script(
    action: &str,
    value: Option<f64>,
    uri: Option<&str>,
    context: Option<&str>,
) -> Result<String, String> {
    let number = |min: f64, max: f64| -> Result<f64, String> {
        value
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(min, max))
            .ok_or_else(|| format!("{action} needs a value"))
    };
    let flag = || value.map(|v| if v != 0.0 { "true" } else { "false" });
    let track = || -> Result<&str, String> {
        uri.filter(|u| valid_uri(u, &["track", "episode"]))
            .ok_or_else(|| "invalid uri".to_string())
    };
    let context = match context.filter(|c| !c.is_empty()) {
        Some(c) if valid_uri(c, &["playlist", "album", "artist"]) => Some(c),
        Some(_) => return Err("invalid context".to_string()),
        None => None,
    };
    Ok(match action {
        "playpause" => "playpause".to_string(),
        "play" => "play".to_string(),
        "pause" => "pause".to_string(),
        "next" => "next track".to_string(),
        "previous" => "previous track".to_string(),
        "volume" => format!("set sound volume to {}", number(0.0, 100.0)?.round() as u8),
        "seek" => format!(
            "set player position to {}",
            number(0.0, 86_400.0)?.round() as u64
        ),
        "shuffle" => format!(
            "set shuffling to {}",
            flag().ok_or("shuffle needs a value")?
        ),
        "repeat" => format!("set repeating to {}", flag().ok_or("repeat needs a value")?),
        // A track, optionally inside a playlist/album/artist, or a whole playlist/album/artist.
        "playUri" => match (uri.filter(|u| !u.is_empty()), context) {
            (Some(_), Some(ctx)) => format!("play track \"{}\" in context \"{ctx}\"", track()?),
            (Some(_), None) => format!("play track \"{}\"", track()?),
            (None, Some(ctx)) => format!("play track \"{ctx}\""),
            (None, None) => return Err("nothing to play".to_string()),
        },
        // Listening along: the same track at the same second. Spotify needs a moment after
        // switching tracks before it accepts a position.
        "playAt" => format!(
            "play track \"{}\"\n    delay 0.4\n    set player position to {}",
            track()?,
            number(0.0, 86_400.0)?.round() as u64
        ),
        _ => return Err(format!("unknown action: {action}")),
    })
}

/// Playback commands for the Spotify app (see `control_script`). Does nothing when it is closed.
#[tauri::command]
pub async fn spotify_local_control(
    action: String,
    value: Option<f64>,
    uri: Option<String>,
    context: Option<String>,
) -> Result<(), String> {
    let verb = control_script(&action, value, uri.as_deref(), context.as_deref())?;
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "if application \"Spotify\" is running then\n  tell application \"Spotify\"\n    {verb}\n  end tell\nend if"
        );
        // Only switching songs (`play track`) makes macOS bring Spotify forward.
        let switches_song = matches!(action.as_str(), "playUri" | "playAt");
        let before = switches_song.then(focus::snapshot);
        let result = run_script(&script).await.map(|_| ());
        if let Some(before) = before {
            focus::keep_in_background(&before).await;
        }
        result
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = verb;
        Err(UNSUPPORTED.to_string())
    }
}

/// `play track` activates Spotify: its window comes forward, even when it was minimized or
/// hidden, on this Mac and on every Mac in a jam. When Spotify was not the app in front, it is
/// hidden again whenever it turns active in the next moments; macOS then gives the focus back to
/// the app that had it. AppKit only: no permission involved.
#[cfg(target_os = "macos")]
mod focus {
    use objc2::rc::Retained;
    use objc2_app_kit::{NSRunningApplication, NSWorkspace};
    use objc2_foundation::NSString;
    use std::time::Duration;

    const SPOTIFY: &str = "com.spotify.client";
    const CHECK_EVERY_MS: u64 = 120;
    /// Spotify may activate again once the song loads, so keep watching a little while.
    const WATCH_MS: u64 = 2_000;

    pub struct Before {
        spotify_in_front: bool,
    }

    fn spotify_apps() -> Vec<Retained<NSRunningApplication>> {
        NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(SPOTIFY))
            .iter()
            .collect()
    }

    pub fn snapshot() -> Before {
        let front = NSWorkspace::sharedWorkspace().frontmostApplication();
        Before {
            spotify_in_front: front
                .and_then(|app| app.bundleIdentifier())
                .is_some_and(|id| id.to_string() == SPOTIFY),
        }
    }

    pub async fn keep_in_background(before: &Before) {
        if before.spotify_in_front {
            return;
        }
        let mut waited = 0;
        while waited < WATCH_MS {
            tokio::time::sleep(Duration::from_millis(CHECK_EVERY_MS)).await;
            waited += CHECK_EVERY_MS;
            for app in spotify_apps() {
                if app.isActive() {
                    app.hide();
                }
            }
        }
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
    fn reads_volume_shuffle_and_repeat() {
        let out = line(&[
            "playing",
            "Song",
            "Band",
            "A",
            "",
            "1000",
            "0",
            "spotify:track:abc",
            "65",
            "true",
            "false",
        ]);
        let np = parse_output(&out).unwrap();
        assert_eq!(np.uri.as_deref(), Some("spotify:track:abc"));
        assert_eq!(np.volume, Some(65));
        assert_eq!(np.shuffle, Some(true));
        assert_eq!(np.repeat, Some(false));
    }

    #[test]
    fn control_scripts_only_take_validated_values() {
        assert_eq!(
            control_script("volume", Some(140.0), None, None).unwrap(),
            "set sound volume to 100"
        );
        assert_eq!(
            control_script("seek", Some(-5.0), None, None).unwrap(),
            "set player position to 0"
        );
        assert_eq!(
            control_script("shuffle", Some(1.0), None, None).unwrap(),
            "set shuffling to true"
        );
        assert_eq!(
            control_script(
                "playUri",
                None,
                Some("spotify:track:abc"),
                Some("spotify:playlist:pl1")
            )
            .unwrap(),
            "play track \"spotify:track:abc\" in context \"spotify:playlist:pl1\""
        );
        assert_eq!(
            control_script("playUri", None, None, Some("spotify:album:x1")).unwrap(),
            "play track \"spotify:album:x1\""
        );
        assert!(control_script("playUri", None, Some("spotify:track:a\" & quit"), None).is_err());
        assert!(control_script("playUri", None, None, Some("spotify:track:abc")).is_err());
        assert!(control_script("volume", Some(f64::NAN), None, None).is_err());
        assert!(control_script("rm -rf", None, None, None).is_err());
        assert!(
            control_script("playAt", Some(30.4), Some("spotify:track:abc"), None)
                .unwrap()
                .ends_with("set player position to 30")
        );
    }

    #[test]
    fn rejects_odd_track_ids() {
        assert_eq!(track_url("spotify:track:../x"), None);
        assert_eq!(track_url("spotify:local:a:b"), None);
    }
}
