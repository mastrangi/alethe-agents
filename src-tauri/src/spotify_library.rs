// Spotify Web API library calls for the Spotify panel: search, the person's playlists, liked songs,
// the queue, and playing something. Uses the sign-in from `spotify.rs`; the endpoints follow the
// February 2026 Web API (search `limit` ≤ 10, playlist rows under `/items` with the track in `item`).

use reqwest::Method;
use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;

use crate::secure_store::OsSecretStore;
use crate::spotify::{
    active_profile_id, ensure_fresh_access_token, http_client, resolve_credentials,
};

const API: &str = "https://api.spotify.com/v1";
const SEARCH_LIMIT: u32 = 10;
const PAGE_LIMIT: u32 = 50;

#[derive(Serialize, Debug, PartialEq)]
pub struct SpotifyTrack {
    pub uri: String,
    pub name: String,
    pub artist: String,
    pub album: String,
    pub cover_url: Option<String>,
    pub duration_ms: u64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SpotifyPlaylist {
    pub id: String,
    pub uri: String,
    pub name: String,
    pub owner: String,
    pub cover_url: Option<String>,
    pub total: u64,
}

#[derive(Serialize, Debug)]
pub struct SearchResults {
    pub tracks: Vec<SpotifyTrack>,
    pub playlists: Vec<SpotifyPlaylist>,
}

#[derive(Serialize, Debug)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: u64,
    pub offset: u32,
}

/// `spotify:<kind>:<base62 id>` for one of the allowed kinds; anything else is refused.
pub(crate) fn valid_uri(uri: &str, kinds: &[&str]) -> bool {
    let mut parts = uri.split(':');
    let (Some("spotify"), Some(kind), Some(id), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    kinds.contains(&kind) && valid_id(id)
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

fn str_of(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// The largest image (Spotify lists them largest first).
fn first_image(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_array)
        .and_then(|images| images.first())
        .and_then(|image| image.get("url"))
        .and_then(Value::as_str)
        .filter(|url| url.starts_with("https://"))
        .map(String::from)
}

pub(crate) fn parse_track(item: &Value) -> Option<SpotifyTrack> {
    let uri = item.get("uri")?.as_str()?;
    if !valid_uri(uri, &["track"]) {
        return None;
    }
    let artist = item
        .get("artists")
        .and_then(Value::as_array)
        .map(|artists| {
            artists
                .iter()
                .filter_map(|artist| artist.get("name").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let album = item.get("album");
    Some(SpotifyTrack {
        uri: uri.to_string(),
        name: str_of(item, "name"),
        artist,
        album: album.map(|a| str_of(a, "name")).unwrap_or_default(),
        cover_url: first_image(album.and_then(|a| a.get("images"))),
        duration_ms: item.get("duration_ms").and_then(Value::as_u64).unwrap_or(0),
    })
}

pub(crate) fn parse_playlist(item: &Value) -> Option<SpotifyPlaylist> {
    let id = item.get("id")?.as_str()?;
    if !valid_id(id) {
        return None;
    }
    // `items.total` since February 2026; `tracks.total` on older answers.
    let total = ["items", "tracks"]
        .iter()
        .find_map(|key| {
            item.get(*key)
                .and_then(|v| v.get("total"))
                .and_then(Value::as_u64)
        })
        .unwrap_or(0);
    Some(SpotifyPlaylist {
        id: id.to_string(),
        uri: format!("spotify:playlist:{id}"),
        name: str_of(item, "name"),
        owner: item
            .get("owner")
            .map(|owner| str_of(owner, "display_name"))
            .unwrap_or_default(),
        cover_url: first_image(item.get("images")),
        total,
    })
}

fn tracks_from(items: Option<&Value>, row_key: Option<&str>) -> Vec<SpotifyTrack> {
    items
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|row| match row_key {
                    // Playlist rows carry the track in `item` (February 2026) or `track` (older).
                    Some(key) => row
                        .get(key)
                        .filter(|v| v.is_object())
                        .or_else(|| row.get("track").filter(|v| v.is_object())),
                    None => Some(row),
                })
                .filter_map(parse_track)
                .collect()
        })
        .unwrap_or_default()
}

fn total_of(value: &Value) -> u64 {
    value.get("total").and_then(Value::as_u64).unwrap_or(0)
}

/// One Web API call with the stored sign-in. 204 answers `None`. Errors are short codes the UI
/// translates: `spotify_not_connected`, `spotify_forbidden` (scope missing or not Premium),
/// `spotify_not_found`, `spotify_no_device`, `spotify_rate_limited`.
async fn call(
    app: &AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Result<Option<Value>, String> {
    let profile_id = active_profile_id(app)?;
    let credentials = resolve_credentials(&profile_id, client_id, client_secret, &OsSecretStore)
        .map_err(|error| {
            if error.starts_with("secure_store_") {
                error
            } else {
                "spotify_not_connected".to_string()
            }
        })?;
    let access = ensure_fresh_access_token(app, &credentials)
        .await
        .map_err(|error| {
            if error == "not connected" {
                "spotify_not_connected".to_string()
            } else {
                error
            }
        })?;
    let mut request = http_client()
        .request(method, format!("{API}{path}"))
        .header("Authorization", format!("Bearer {access}"));
    request = match body {
        Some(body) => request.json(&body),
        // POST/PUT without a body still need a length for Spotify.
        None => request.header("Content-Length", "0"),
    };
    let response = request
        .send()
        .await
        .map_err(|error| format!("spotify request: {error}"))?;
    let status = response.status().as_u16();
    match status {
        204 => return Ok(None),
        200..=299 => {}
        401 => return Err("spotify_not_connected".to_string()),
        403 => return Err("spotify_forbidden".to_string()),
        404 => {
            let text = response.text().await.unwrap_or_default();
            return Err(
                if text.contains("NO_ACTIVE_DEVICE") || text.contains("No active device") {
                    "spotify_no_device".to_string()
                } else {
                    "spotify_not_found".to_string()
                },
            );
        }
        429 => return Err("spotify_rate_limited".to_string()),
        _ => return Err(format!("spotify request failed ({status})")),
    }
    let text = response.text().await.map_err(|error| error.to_string())?;
    if text.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str(&text)
        .map(Some)
        .map_err(|error| format!("spotify parse: {error}"))
}

#[tauri::command]
pub async fn spotify_search(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    query: String,
    offset: Option<u32>,
) -> Result<SearchResults, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(SearchResults {
            tracks: vec![],
            playlists: vec![],
        });
    }
    let query: String = query.chars().take(200).collect();
    let path = format!(
        "/search?type=track,playlist&limit={SEARCH_LIMIT}&offset={}&q={}",
        offset.unwrap_or(0).min(990),
        urlencoding::encode(&query)
    );
    let json = call(&app, client_id, client_secret, Method::GET, &path, None)
        .await?
        .unwrap_or(Value::Null);
    let tracks = tracks_from(json.get("tracks").and_then(|t| t.get("items")), None);
    let playlists = json
        .get("playlists")
        .and_then(|p| p.get("items"))
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(parse_playlist).collect())
        .unwrap_or_default();
    Ok(SearchResults { tracks, playlists })
}

#[tauri::command]
pub async fn spotify_playlists(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    offset: Option<u32>,
) -> Result<Page<SpotifyPlaylist>, String> {
    let offset = offset.unwrap_or(0);
    let path = format!("/me/playlists?limit={PAGE_LIMIT}&offset={offset}");
    let json = call(&app, client_id, client_secret, Method::GET, &path, None)
        .await?
        .unwrap_or(Value::Null);
    let items = json
        .get("items")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(parse_playlist).collect())
        .unwrap_or_default();
    Ok(Page {
        items,
        total: total_of(&json),
        offset,
    })
}

/// Tracks of one playlist. Spotify only lists the items of playlists the person owns or
/// collaborates on; for others this fails with `spotify_forbidden` or `spotify_not_found`, and the
/// panel still offers to play the whole playlist.
#[tauri::command]
pub async fn spotify_playlist_tracks(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    playlist_id: String,
    offset: Option<u32>,
) -> Result<Page<SpotifyTrack>, String> {
    if !valid_id(&playlist_id) {
        return Err("invalid playlist id".to_string());
    }
    let offset = offset.unwrap_or(0);
    let path = format!(
        "/playlists/{playlist_id}/items?limit={PAGE_LIMIT}&offset={offset}&additional_types=track"
    );
    let json = call(&app, client_id, client_secret, Method::GET, &path, None)
        .await?
        .unwrap_or(Value::Null);
    Ok(Page {
        items: tracks_from(json.get("items"), Some("item")),
        total: total_of(&json),
        offset,
    })
}

#[tauri::command]
pub async fn spotify_saved_tracks(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    offset: Option<u32>,
) -> Result<Page<SpotifyTrack>, String> {
    let offset = offset.unwrap_or(0);
    let path = format!("/me/tracks?limit={PAGE_LIMIT}&offset={offset}");
    let json = call(&app, client_id, client_secret, Method::GET, &path, None)
        .await?
        .unwrap_or(Value::Null);
    Ok(Page {
        items: tracks_from(json.get("items"), Some("track")),
        total: total_of(&json),
        offset,
    })
}

/// What plays next, in order (Spotify returns up to about 20).
#[tauri::command]
pub async fn spotify_queue(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
) -> Result<Vec<SpotifyTrack>, String> {
    let json = call(
        &app,
        client_id,
        client_secret,
        Method::GET,
        "/me/player/queue",
        None,
    )
    .await?
    .unwrap_or(Value::Null);
    Ok(tracks_from(json.get("queue"), None))
}

/// Adds a track to the end of the queue on the active device (Premium).
#[tauri::command]
pub async fn spotify_queue_add(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    uri: String,
) -> Result<(), String> {
    if !valid_uri(&uri, &["track", "episode"]) {
        return Err("invalid uri".to_string());
    }
    let path = format!("/me/player/queue?uri={}", urlencoding::encode(&uri));
    call(&app, client_id, client_secret, Method::POST, &path, None).await?;
    Ok(())
}

/// Plays a track (optionally inside a playlist or album) or a whole playlist/album (Premium).
/// With `this_mac`, on the Spotify app of this computer: through the Web API it starts without
/// bringing Spotify's window forward, which the AppleScript `play track` always does.
/// `position_ms` starts the track there (listening together).
#[tauri::command]
pub async fn spotify_play(
    app: AppHandle,
    client_id: Option<String>,
    client_secret: Option<String>,
    uri: Option<String>,
    context: Option<String>,
    position_ms: Option<u64>,
    this_mac: Option<bool>,
) -> Result<(), String> {
    let uri = uri.filter(|u| !u.is_empty());
    let context = context.filter(|c| !c.is_empty());
    if let Some(uri) = &uri {
        if !valid_uri(uri, &["track", "episode"]) {
            return Err("invalid uri".to_string());
        }
    }
    if let Some(context) = &context {
        if !valid_uri(context, &["playlist", "album", "artist"]) {
            return Err("invalid context".to_string());
        }
    }
    let mut body = match (uri, context) {
        (Some(uri), Some(context)) => {
            serde_json::json!({ "context_uri": context, "offset": { "uri": uri } })
        }
        (None, Some(context)) => serde_json::json!({ "context_uri": context }),
        (Some(uri), None) => serde_json::json!({ "uris": [uri] }),
        (None, None) => return Err("nothing to play".to_string()),
    };
    if let Some(position) = position_ms.filter(|p| *p < 86_400_000) {
        body["position_ms"] = serde_json::json!(position);
    }
    let mut path = "/me/player/play".to_string();
    if this_mac.unwrap_or(false) {
        let devices = call(
            &app,
            client_id.clone(),
            client_secret.clone(),
            Method::GET,
            "/me/player/devices",
            None,
        )
        .await?
        .unwrap_or(Value::Null);
        let id = this_computer_device(&devices, computer_name().as_deref())
            .ok_or_else(|| "spotify_no_device".to_string())?;
        path = format!("/me/player/play?device_id={}", urlencoding::encode(&id));
    }
    call(&app, client_id, client_secret, Method::PUT, &path, Some(body)).await?;
    Ok(())
}

/// This Mac's name as Spotify shows its desktop app ("MacBook Air de Matheus").
fn computer_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("/usr/sbin/scutil")
            .args(["--get", "ComputerName"])
            .output()
            .ok()?;
        let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (out.status.success() && !name.is_empty()).then_some(name)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// The Spotify desktop app of this computer among the account's devices: the one named like this
/// computer, else the active computer, else the only computer. None when the app is not open.
fn this_computer_device(devices: &Value, name: Option<&str>) -> Option<String> {
    let computers: Vec<&Value> = devices
        .get("devices")
        .and_then(Value::as_array)?
        .iter()
        .filter(|d| {
            d.get("type")
                .and_then(Value::as_str)
                .is_some_and(|t| t.eq_ignore_ascii_case("computer"))
                && !d.get("is_restricted").and_then(Value::as_bool).unwrap_or(false)
        })
        .collect();
    let id = |d: &&Value| d.get("id").and_then(Value::as_str).map(String::from);
    if let Some(name) = name {
        if let Some(found) = computers
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some(name))
        {
            return id(found);
        }
    }
    if let Some(active) = computers
        .iter()
        .find(|d| d.get("is_active").and_then(Value::as_bool) == Some(true))
    {
        return id(active);
    }
    match computers.as_slice() {
        [only] => id(only),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_this_computer_among_the_devices() {
        let devices = json!({ "devices": [
            { "id": "phone", "type": "Smartphone", "name": "iPhone", "is_active": true },
            { "id": "other", "type": "Computer", "name": "Work PC", "is_active": false },
            { "id": "mine", "type": "Computer", "name": "MacBook Air de Ana", "is_active": false },
        ]});
        assert_eq!(this_computer_device(&devices, Some("MacBook Air de Ana")).as_deref(), Some("mine"));
        // Name unknown: two computers and none active is ambiguous.
        assert_eq!(this_computer_device(&devices, None), None);
        let one = json!({ "devices": [
            { "id": "phone", "type": "Smartphone", "name": "iPhone", "is_active": true },
            { "id": "mac", "type": "Computer", "name": "Mac", "is_active": false },
        ]});
        assert_eq!(this_computer_device(&one, Some("Other name")).as_deref(), Some("mac"));
        assert_eq!(this_computer_device(&json!({ "devices": [] }), None), None);
    }

    #[test]
    fn uris_are_strict() {
        assert!(valid_uri(
            "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
            &["track"]
        ));
        assert!(!valid_uri(
            "spotify:track:4uLU6hMCjMI75M1A2tKUQC",
            &["playlist"]
        ));
        assert!(!valid_uri("spotify:track:", &["track"]));
        assert!(!valid_uri("spotify:track:a\" & quit", &["track"]));
        assert!(!valid_uri("spotify:track:abc:extra", &["track"]));
        assert!(!valid_uri("https://open.spotify.com/track/abc", &["track"]));
    }

    #[test]
    fn parses_tracks_and_playlists_from_new_and_old_shapes() {
        let track = json!({
            "uri": "spotify:track:abc123",
            "name": "Song",
            "duration_ms": 1000,
            "artists": [{ "name": "A" }, { "name": "B" }],
            "album": { "name": "Album", "images": [{ "url": "https://i.scdn.co/big" }, { "url": "https://i.scdn.co/small" }] }
        });
        let parsed = parse_track(&track).unwrap();
        assert_eq!(parsed.artist, "A, B");
        assert_eq!(parsed.cover_url.as_deref(), Some("https://i.scdn.co/big"));

        let rows = json!([
            { "item": track.clone(), "track": true },
            { "track": track.clone() },
            { "item": null },
            { "item": { "uri": "spotify:local:x:y:z:1", "name": "Local" } }
        ]);
        assert_eq!(tracks_from(Some(&rows), Some("item")).len(), 2);

        let new_shape = json!({ "id": "pl1", "name": "Mine", "owner": { "display_name": "Me" }, "items": { "total": 7 }, "images": [] });
        let old_shape = json!({ "id": "pl2", "name": "Old", "tracks": { "total": 3 } });
        assert_eq!(parse_playlist(&new_shape).unwrap().total, 7);
        assert_eq!(parse_playlist(&old_shape).unwrap().total, 3);
        assert_eq!(
            parse_playlist(&new_shape).unwrap().uri,
            "spotify:playlist:pl1"
        );
        assert!(parse_playlist(&json!({ "id": "../x" })).is_none());
    }
}
