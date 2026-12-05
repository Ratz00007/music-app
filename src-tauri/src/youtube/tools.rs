use super::*;

fn tools_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("tools"))
        .map_err(|e| format!("cannot resolve app data dir: {e}"))
}

pub(super) fn yt_dlp_exe(app: &AppHandle) -> Result<PathBuf, String> {
    let bundled = tools_dir(app)?.join("yt-dlp.exe");
    if bundled.is_file() {
        return Ok(bundled);
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local_app_data).join("Programs").join("Python");
        if let Ok(entries) = std::fs::read_dir(&base) {
            for entry in entries.flatten() {
                let candidate = entry.path().join("Scripts").join("yt-dlp.exe");
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("yt-dlp.exe");
            if candidate.is_file() {
                return Ok(candidate);
            }
            let candidate_no_ext = dir.join("yt-dlp");
            if candidate_no_ext.is_file() {
                return Ok(candidate_no_ext);
            }
        }
    }
    Ok(bundled)
}

pub fn yt_dlp_installed(app: &AppHandle) -> bool {
    yt_dlp_exe(app).map(|p| p.is_file()).unwrap_or(false)
}

/// Download the official standalone yt-dlp.exe (no Python needed).
#[tauri::command]
pub async fn install_yt_dlp(app: AppHandle) -> Result<String, String> {
    let dir = tools_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create tools dir: {e}"))?;
    let tmp = dir.join("yt-dlp.exe.part");
    let url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
    let resp = crate::client()
        .get(url)
        .timeout(Duration::from_secs(300))
        .send()
        .await
        .map_err(|e| format!("download failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("download failed: HTTP {status}"));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("read failed: {e}"))?;
    if bytes.is_empty() {
        return Err(String::from("downloaded file is empty"));
    }
    tokio::fs::write(&tmp, &bytes)
        .await
        .map_err(|e| format!("write failed: {e}"))?;
    let final_path = dir.join("yt-dlp.exe");
    std::fs::rename(&tmp, &final_path).map_err(|e| format!("finalize failed: {e}"))?;
    Ok(format!(
        "Installed yt-dlp ({} MB)",
        bytes.len() / 1024 / 1024
    ))
}

#[tauri::command]
pub fn yt_dlp_status(app: AppHandle) -> String {
    if yt_dlp_installed(&app) {
        String::from("installed")
    } else {
        String::from("not_installed")
    }
}
