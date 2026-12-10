//! Custom background picture for the window. The chosen picture is copied into the active
//! profile's folder (on the Mac converted to JPEG and reduced by `sips`, so HEIC and very large
//! pictures work and stay light), and the interface reads it back as bytes.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::AppHandle;

use crate::profiles::{active_profile_state, profile_data_dir_for_id};

const WALLPAPER_PREFIX: &str = "wallpaper-";
/// Longest side kept: sharp on a 5K screen, a few hundred KB.
const MAX_SIDE_PX: u32 = 2880;
const MAX_READ_BYTES: u64 = 40 * 1024 * 1024;

fn active_profile_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let profile = active_profile_state(app)?;
    profile_data_dir_for_id(app, &profile.id)
}

fn is_wallpaper_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with(WALLPAPER_PREFIX))
}

/// Removes every earlier copy except `keep`.
fn remove_old_wallpapers(dir: &Path, keep: Option<&Path>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if is_wallpaper_file(&path) && Some(path.as_path()) != keep {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn copy_extension(source: &Path) -> Result<&'static str, String> {
    let ext = source
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" => Ok("jpg"),
        "png" => Ok("png"),
        "webp" => Ok("webp"),
        "gif" => Ok("gif"),
        _ => Err("appearance_unsupported_image".to_string()),
    }
}

#[cfg(target_os = "macos")]
fn convert(source: &Path, dir: &Path, stamp: u128) -> Result<PathBuf, String> {
    let dest = dir.join(format!("{WALLPAPER_PREFIX}{stamp}.jpg"));
    let output = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "jpeg", "-s", "formatOptions", "85", "-Z"])
        .arg(MAX_SIDE_PX.to_string())
        .arg(source)
        .arg("--out")
        .arg(&dest)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() && dest.is_file() {
        Ok(dest)
    } else {
        let _ = fs::remove_file(&dest);
        Err("appearance_unsupported_image".to_string())
    }
}

#[cfg(not(target_os = "macos"))]
fn convert(source: &Path, dir: &Path, stamp: u128) -> Result<PathBuf, String> {
    let dest = dir.join(format!("{WALLPAPER_PREFIX}{stamp}.{}", copy_extension(source)?));
    fs::copy(source, &dest).map_err(|error| error.to_string())?;
    Ok(dest)
}

/// Copies `source` into the active profile as its background picture and returns the new path.
#[tauri::command]
pub async fn appearance_import_wallpaper(app: AppHandle, source: String) -> Result<String, String> {
    let source = PathBuf::from(source);
    if !source.is_file() {
        return Err("appearance_image_not_found".to_string());
    }
    let dir = active_profile_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or_default();
    let dest = tauri::async_runtime::spawn_blocking({
        let dir = dir.clone();
        move || convert(&source, &dir, stamp)
    })
    .await
    .map_err(|error| error.to_string())??;
    remove_old_wallpapers(&dir, Some(&dest));
    Ok(dest.to_string_lossy().into_owned())
}

/// Forgets the active profile's background picture.
#[tauri::command]
pub fn appearance_clear_wallpaper(app: AppHandle) -> Result<(), String> {
    remove_old_wallpapers(&active_profile_dir(&app)?, None);
    Ok(())
}

/// The bytes of a background picture saved by `appearance_import_wallpaper` (only those).
#[tauri::command]
pub fn appearance_read_wallpaper(
    app: AppHandle,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let path = PathBuf::from(path);
    let dir = active_profile_dir(&app)?;
    let inside = path.parent().is_some_and(|parent| parent == dir) && is_wallpaper_file(&path);
    if !inside {
        return Err("appearance_image_not_found".to_string());
    }
    let size = fs::metadata(&path)
        .map_err(|_| "appearance_image_not_found".to_string())?
        .len();
    if size > MAX_READ_BYTES {
        return Err("appearance_unsupported_image".to_string());
    }
    let bytes = fs::read(&path).map_err(|_| "appearance_image_not_found".to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// The picture on this Mac's desktop (main screen). Dynamic and aerial wallpapers that are not
/// a single picture file are reported as `appearance_mac_wallpaper_unavailable`.
#[tauri::command]
pub async fn appearance_mac_wallpaper(app: AppHandle) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            use objc2::MainThreadMarker;
            use objc2_app_kit::{NSScreen, NSWorkspace};
            let path = MainThreadMarker::new()
                .and_then(NSScreen::mainScreen)
                .and_then(|screen| NSWorkspace::sharedWorkspace().desktopImageURLForScreen(&screen))
                .and_then(|url| url.path())
                .map(|path| path.to_string());
            let _ = tx.send(path);
        })
        .map_err(|error| error.to_string())?;
        let path = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
            .await
            .map_err(|error| error.to_string())?;
        match path {
            Some(path) if Path::new(&path).is_file() => Ok(path),
            _ => Err("appearance_mac_wallpaper_unavailable".to_string()),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("appearance_mac_wallpaper_unavailable".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_saved_wallpapers_count() {
        assert!(is_wallpaper_file(Path::new("/x/wallpaper-123.jpg")));
        assert!(!is_wallpaper_file(Path::new("/x/projects.json")));
        assert!(!is_wallpaper_file(Path::new("/x/")));
    }

    #[test]
    fn copy_keeps_known_picture_types() {
        assert_eq!(copy_extension(Path::new("a.JPEG")).unwrap(), "jpg");
        assert_eq!(copy_extension(Path::new("a.png")).unwrap(), "png");
        assert!(copy_extension(Path::new("a.heic")).is_err());
    }

    #[test]
    fn removes_older_copies_only() {
        let dir = std::env::temp_dir().join(format!("alethe-wallpaper-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let old = dir.join("wallpaper-1.jpg");
        let keep = dir.join("wallpaper-2.jpg");
        let other = dir.join("projects.json");
        for file in [&old, &keep, &other] {
            fs::write(file, b"x").unwrap();
        }
        remove_old_wallpapers(&dir, Some(&keep));
        assert!(!old.exists());
        assert!(keep.exists());
        assert!(other.exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
