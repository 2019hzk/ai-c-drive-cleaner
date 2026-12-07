use crate::safety::{expand_env_path, SafetyGuard};
use crate::system::hidden_command;
use crate::{CleanExecutionResult, ScannedFile, SkippedFile, SocialCategoryItem, SocialScanResult};
use chrono::{DateTime, Local};
use jwalk::WalkDir;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use uuid::Uuid;

const MAX_SAMPLES: usize = 25;

/// Discovers WeChat, QQ/QQNT, and DingTalk data directories on Windows.
pub fn discover_social_roots() -> Vec<(String, PathBuf)> {
    let mut found: Vec<(String, PathBuf)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut push_if_exists = |app: &str, path: PathBuf| {
        if path.exists() && path.is_dir() {
            let key = path.to_string_lossy().to_lowercase();
            if seen.insert(key) {
                found.push((app.to_string(), path));
            }
        }
    };

    // 1. WeChat registry path & 3ebffe94.ini custom path
    if let Some(reg_path) = query_wechat_registry_path() {
        push_if_exists("微信", reg_path);
    }
    if let Some(ini_path) = read_wechat_ini_path() {
        push_if_exists("微信", ini_path);
    }

    // 2. Standard WeChat / WeChat 4.0 paths
    for tpl in [
        r"%USERPROFILE%\Documents\WeChat Files",
        r"%USERPROFILE%\Documents\xwechat_files",
    ] {
        if let Some(p) = expand_env_path(tpl) {
            push_if_exists("微信", p);
        }
    }

    // 3. QQ / QQNT (UserDataInfo.ini + default)
    if let Some(qq_ini) = read_qq_ini_path() {
        push_if_exists("QQ", qq_ini);
    }
    if let Some(p) = expand_env_path(r"%USERPROFILE%\Documents\Tencent Files") {
        push_if_exists("QQ", p);
    }

    // 4. DingTalk
    for tpl in [
        r"%APPDATA%\DingTalk",
        r"%USERPROFILE%\Documents\DingTalk",
    ] {
        if let Some(p) = expand_env_path(tpl) {
            push_if_exists("钉钉", p);
        }
    }

    found
}

fn query_wechat_registry_path() -> Option<PathBuf> {
    let output = hidden_command("reg")
        .args([
            "query",
            r"HKCU\Software\Tencent\WeChat",
            "/v",
            "FileSavePath",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        if line.contains("FileSavePath") && line.contains("REG_SZ") {
            let parts: Vec<&str> = line.split("REG_SZ").collect();
            if parts.len() == 2 {
                let raw = parts[1].trim();
                if raw.eq_ignore_ascii_case("MyDocument:") || raw.is_empty() {
                    return expand_env_path(r"%USERPROFILE%\Documents\WeChat Files");
                }
                let p = PathBuf::from(raw);
                let wechat_sub = p.join("WeChat Files");
                if wechat_sub.exists() {
                    return Some(wechat_sub);
                }
                return Some(p);
            }
        }
    }
    None
}

fn read_wechat_ini_path() -> Option<PathBuf> {
    let ini = expand_env_path(r"%APPDATA%\Tencent\WeChat\All Users\config\3ebffe94.ini")?;
    let raw = fs::read_to_string(ini).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("MyDocument:") {
        return None;
    }
    let p = PathBuf::from(trimmed);
    let sub = p.join("WeChat Files");
    if sub.exists() {
        Some(sub)
    } else if p.exists() {
        Some(p)
    } else {
        None
    }
}

fn read_qq_ini_path() -> Option<PathBuf> {
    let ini = expand_env_path(r"%PUBLIC%\Documents\Tencent\QQ\UserDataInfo.ini")
        .or_else(|| expand_env_path(r"%USERPROFILE%\Documents\Tencent Files\UserDataInfo.ini"))?;
    let raw = fs::read_to_string(ini).ok()?;
    for line in raw.lines() {
        if let Some(val) = line.strip_prefix("UserDataSavePath=") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if p.exists() {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// Scans discovered social app directories (plus optional custom path) for safe-to-clean media & cache files.
/// Never touches chat database files (`Msg/`, `nt_db/`, `*.db`).
pub fn scan_social_apps(
    older_than_days: u64,
    custom_path: Option<String>,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
) -> SocialScanResult {
    let mut roots = discover_social_roots();
    if let Some(cp) = custom_path {
        let trimmed = cp.trim();
        if !trimmed.is_empty() {
            let pb = PathBuf::from(trimmed);
            if pb.exists() && pb.is_dir() {
                let lower = trimmed.to_lowercase();
                let app_label = if lower.contains("tencent") || lower.contains("qq") {
                    "QQ"
                } else if lower.contains("dingtalk") {
                    "钉钉"
                } else {
                    "微信"
                };
                roots.push((app_label.to_string(), pb));
            }
        }
    }
    scan_social_roots(&roots, older_than_days, guard, cancel_flag)
}

pub fn scan_social_roots(
    roots: &[(String, PathBuf)],
    older_than_days: u64,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
) -> SocialScanResult {
    let cutoff = if older_than_days > 0 {
        SystemTime::now().checked_sub(Duration::from_secs(older_than_days * 86400))
    } else {
        None
    };

    let mut items: Vec<SocialCategoryItem> = Vec::new();
    let mut detected_roots: Vec<String> = Vec::new();

    for (app_name, root) in roots {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        detected_roots.push(format!("{}: {}", app_name, root.to_string_lossy()));

        match app_name.as_str() {
            "微信" => scan_wechat_root(root, cutoff, guard, cancel_flag, &mut items),
            "QQ" => scan_qq_root(root, cutoff, guard, cancel_flag, &mut items),
            "钉钉" => scan_dingtalk_root(root, cutoff, guard, cancel_flag, &mut items),
            _ => {}
        }
    }

    items.sort_by(|a, b| b.total_size_bytes.cmp(&a.total_size_bytes));
    let total_size_bytes = items.iter().map(|i| i.total_size_bytes).sum();
    let total_files = items.iter().map(|i| i.file_count).sum();

    SocialScanResult {
        older_than_days,
        total_size_bytes,
        total_files,
        items,
        detected_roots,
    }
}

fn scan_wechat_root(
    root: &Path,
    cutoff: Option<SystemTime>,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
    out: &mut Vec<SocialCategoryItem>,
) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let skip_dirs = ["all users", "applet", "wmpf", "backup"];

    for entry in entries.flatten() {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        let acc_path = entry.path();
        if !acc_path.is_dir() {
            continue;
        }
        let acc_name = entry.file_name().to_string_lossy().to_string();
        if skip_dirs.contains(&acc_name.to_lowercase().as_str()) {
            continue;
        }

        // WeChat 3.x (FileStorage\*) & WeChat 4.0 (msg\*)
        let targets: &[(&str, &str, &[&str])] = &[
            ("video", "聊天视频", &[r"FileStorage\Video", r"msg\video"]),
            (
                "image",
                "聊天图片与附件缓存",
                &[r"FileStorage\Image", r"FileStorage\MsgAttach", r"msg\attach"],
            ),
            ("file", "接收的文件", &[r"FileStorage\File", r"msg\file"]),
            (
                "cache",
                "朋友圈与临时缓存",
                &[r"FileStorage\Cache", r"FileStorage\Sns", r"cache"],
            ),
        ];

        for (data_type, label, rel_paths) in targets {
            let dirs: Vec<PathBuf> = rel_paths
                .iter()
                .map(|r| acc_path.join(r))
                .filter(|p| p.exists() && p.is_dir())
                .collect();
            if dirs.is_empty() {
                continue;
            }
            if let Some(item) = collect_social_category(
                "微信",
                &acc_name,
                data_type,
                label,
                &dirs,
                cutoff,
                guard,
                cancel_flag,
            ) {
                out.push(item);
            }
        }
    }
}

fn scan_qq_root(
    root: &Path,
    cutoff: Option<SystemTime>,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
    out: &mut Vec<SocialCategoryItem>,
) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        let acc_path = entry.path();
        if !acc_path.is_dir() {
            continue;
        }
        let acc_name = entry.file_name().to_string_lossy().to_string();
        if acc_name.eq_ignore_ascii_case("All Users") {
            continue;
        }

        // Handle QQNT global cache directory (`Tencent Files\nt_qq\global\...`)
        if acc_name.eq_ignore_ascii_case("nt_qq") {
            let global_dirs: Vec<PathBuf> = [
                r"global\nt_temp",
                r"global\nt_data\log",
                r"global\nt_data\log-cache",
                r"global\nt_data\Emoji",
                r"global\nt_data\avatar",
            ]
            .iter()
            .map(|r| acc_path.join(r))
            .filter(|p| p.exists() && p.is_dir())
            .collect();
            if !global_dirs.is_empty() {
                if let Some(item) = collect_social_category(
                    "QQ",
                    "全局公共缓存",
                    "cache",
                    "QQNT 全局临时与日志缓存",
                    &global_dirs,
                    cutoff,
                    guard,
                    cancel_flag,
                ) {
                    out.push(item);
                }
            }
            continue;
        }

        let targets: &[(&str, &str, &[&str])] = &[
            ("video", "QQ 聊天视频", &[r"Video", r"nt_qq\nt_data\Video"]),
            (
                "image",
                "QQ 聊天图片与表情缓存",
                &[
                    r"Image\Group2",
                    r"Image\C2C",
                    r"nt_qq\nt_data\Pic",
                    r"nt_qq\nt_data\Emoji",
                    r"nt_qq\nt_data\avatar",
                ],
            ),
            (
                "file",
                "QQ 接收文件与闪传",
                &[r"FileRecv", r"nt_qq\nt_data\File", r"nt_qq\nt_data\flashfransfer"],
            ),
            (
                "cache",
                "QQ 临时文件、语音与日志缓存",
                &[
                    r"Audio",
                    r"nt_qq\nt_temp",
                    r"nt_qq\nt_data\Ptt",
                    r"nt_qq\nt_data\log",
                    r"nt_qq\nt_data\log-cache",
                ],
            ),
        ];

        for (data_type, label, rel_paths) in targets {
            let dirs: Vec<PathBuf> = rel_paths
                .iter()
                .map(|r| acc_path.join(r))
                .filter(|p| p.exists() && p.is_dir())
                .collect();
            if dirs.is_empty() {
                continue;
            }
            if let Some(item) = collect_social_category(
                "QQ",
                &acc_name,
                data_type,
                label,
                &dirs,
                cutoff,
                guard,
                cancel_flag,
            ) {
                out.push(item);
            }
        }
    }
}

fn scan_dingtalk_root(
    root: &Path,
    cutoff: Option<SystemTime>,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
    out: &mut Vec<SocialCategoryItem>,
) {
    let dirs: Vec<PathBuf> = ["Cache", "FileStorage", "Image"]
        .iter()
        .map(|s| root.join(s))
        .filter(|p| p.exists() && p.is_dir())
        .collect();
    if dirs.is_empty() {
        return;
    }
    if let Some(item) = collect_social_category(
        "钉钉",
        "本地缓存",
        "cache",
        "钉钉图片与临时缓存",
        &dirs,
        cutoff,
        guard,
        cancel_flag,
    ) {
        out.push(item);
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_social_category(
    app_name: &str,
    account_name: &str,
    data_type: &str,
    label: &str,
    dirs: &[PathBuf],
    cutoff: Option<SystemTime>,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
) -> Option<SocialCategoryItem> {
    let mut total_size = 0u64;
    let mut file_count = 0u64;
    let mut all_paths = Vec::new();
    let mut samples: Vec<ScannedFile> = Vec::new();

    for dir in dirs {
        for entry_res in WalkDir::new(dir).follow_links(false).skip_hidden(false) {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let Ok(entry) = entry_res else {
                continue;
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            // Extra safety: never touch SQLite chat databases
            if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                let lower = ext.to_lowercase();
                if lower == "db" || lower == "db-wal" || lower == "db-shm" {
                    continue;
                }
            }
            if !guard.is_safe(&path) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if let Some(cut) = cutoff {
                if let Ok(mtime) = meta.modified() {
                    if mtime > cut {
                        continue;
                    }
                }
            }

            let size = meta.len();
            total_size = total_size.saturating_add(size);
            file_count = file_count.saturating_add(1);
            let path_str = path.to_string_lossy().to_string();
            all_paths.push(path_str.clone());

            let modified_at = meta.modified().ok().map(|t| {
                let dt: DateTime<Local> = t.into();
                dt.format("%Y-%m-%d %H:%M").to_string()
            });

            if samples.len() < MAX_SAMPLES {
                samples.push(ScannedFile {
                    path: path_str,
                    size_bytes: size,
                    modified_at,
                });
            } else if let Some((min_idx, min_item)) = samples
                .iter()
                .enumerate()
                .min_by_key(|(_, s)| s.size_bytes)
            {
                if size > min_item.size_bytes {
                    samples[min_idx] = ScannedFile {
                        path: path_str,
                        size_bytes: size,
                        modified_at,
                    };
                }
            }
        }
    }

    if file_count == 0 {
        return None;
    }

    samples.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    Some(SocialCategoryItem {
        id: format!("{}:{}:{}", app_name, account_name, data_type),
        app_name: app_name.to_string(),
        account_name: account_name.to_string(),
        data_type: data_type.to_string(),
        label: label.to_string(),
        root_path: dirs[0].to_string_lossy().to_string(),
        total_size_bytes: total_size,
        file_count,
        sample_files: samples,
        all_paths,
    })
}

/// Safely deletes selected social media/cache paths (Recycle Bin by default).
pub fn clean_social_paths(
    paths: Vec<String>,
    rule_tags: Vec<String>,
    guard: &SafetyGuard,
    dry_run: bool,
    force_permanent: bool,
) -> CleanExecutionResult {
    let mut freed_bytes = 0u64;
    let mut deleted_count = 0u64;
    let mut skipped_files = Vec::new();

    for path_str in paths {
        let path = Path::new(&path_str);
        if let Err(reason) = guard.check_path(path) {
            skipped_files.push(SkippedFile {
                path: path_str,
                reason,
            });
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let size = meta.len();
        if dry_run {
            freed_bytes = freed_bytes.saturating_add(size);
            deleted_count = deleted_count.saturating_add(1);
            continue;
        }

        let res = if force_permanent {
            fs::remove_file(path).map_err(|e| e.to_string())
        } else {
            trash::delete(path).map_err(|e| e.to_string())
        };

        match res {
            Ok(()) => {
                freed_bytes = freed_bytes.saturating_add(size);
                deleted_count = deleted_count.saturating_add(1);
            }
            Err(e) => skipped_files.push(SkippedFile {
                path: path_str,
                reason: format!("文件被占用或无权限: {}", e),
            }),
        }
    }

    let clean_mode = if dry_run {
        "dry_run"
    } else if force_permanent {
        "permanent"
    } else {
        "recycle_bin"
    };

    CleanExecutionResult {
        id: Uuid::new_v4().to_string(),
        timestamp: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        dry_run,
        clean_mode: Some(clean_mode.to_string()),
        freed_bytes,
        deleted_count,
        skipped_files,
        rule_ids: rule_tags,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn wechat_scan_never_touches_chat_db_and_categorizes_media() {
        let dir = tempdir().unwrap();
        let acc = dir.path().join("wxid_demo123");
        fs::create_dir_all(acc.join(r"FileStorage\Video")).unwrap();
        fs::create_dir_all(acc.join(r"FileStorage\Cache")).unwrap();
        fs::create_dir_all(acc.join("Msg")).unwrap();

        fs::write(acc.join(r"FileStorage\Video\clip.mp4"), vec![0u8; 4096]).unwrap();
        fs::write(acc.join(r"FileStorage\Cache\thumb.jpg"), vec![0u8; 1024]).unwrap();
        fs::write(acc.join(r"FileStorage\Cache\should_skip.db"), vec![0u8; 2048]).unwrap();
        fs::write(acc.join(r"Msg\MSG0.db"), vec![0u8; 8192]).unwrap();

        let guard = SafetyGuard::new(vec![]);
        let cancel = Arc::new(AtomicBool::new(false));
        let res = scan_social_roots(
            &[("微信".to_string(), dir.path().to_path_buf())],
            0,
            &guard,
            &cancel,
        );

        assert_eq!(res.total_files, 2);
        assert_eq!(res.total_size_bytes, 5120);
        assert_eq!(res.items.len(), 2);
        assert!(res
            .items
            .iter()
            .all(|i| !i.all_paths.iter().any(|p| p.ends_with(".db"))));
    }
}
