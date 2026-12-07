use crate::safety::SafetyGuard;
use crate::system::{is_elevated, query_recycle_bin_c};
use crate::{CleanRule, DeleteMode, ScanCategoryResult, ScanFileGroup, ScannedFile};
use chrono::{DateTime, Local};
use jwalk::WalkDir;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const MAX_SAMPLE_FILES: usize = 30;

/// Checks if a short suffix looks like a randomly generated temp ID (e.g. `kGpU6C`, `ifMK1X`, `12345`).
fn looks_like_random_suffix(seg: &str) -> bool {
    if seg.is_empty() || seg.len() > 16 {
        return false;
    }
    let has_digit = seg.chars().any(|c| c.is_ascii_digit());
    let has_upper = seg.chars().any(|c| c.is_ascii_uppercase());
    let has_lower = seg.chars().any(|c| c.is_ascii_lowercase());
    let all_alnum = seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !all_alnum {
        return false;
    }
    // Pure numbers (e.g. "7", "12345") or mixed-case/alphanumeric random tokens of length >= 4
    seg.chars().all(|c| c.is_ascii_digit())
        || (seg.len() >= 4 && ((has_digit && (has_upper || has_lower)) || (has_upper && has_lower)))
}

/// Collapses random temp subfolder names like `puppeteer_dev_chrome_profile-kGpU6C`
/// or `pw-shard-7-ifMK1X` into a clean wildcard group key (`puppeteer_dev_chrome_profile-*`).
pub fn collapse_dir_pattern(dir_name: &str) -> String {
    let lower = dir_name.to_lowercase();
    if lower.starts_with("scoped_dir") {
        return "scoped_dir*".to_string();
    }

    if dir_name.contains('-') {
        let parts: Vec<&str> = dir_name.split('-').collect();
        let mut keep_len = parts.len();
        while keep_len > 1 && looks_like_random_suffix(parts[keep_len - 1]) {
            keep_len -= 1;
        }
        if keep_len < parts.len() {
            return format!("{}-*", parts[..keep_len].join("-"));
        }
    }

    dir_name.to_string()
}

struct GroupAccum {
    sample_path: String,
    size_bytes: u64,
    file_count: u64,
    distinct_dirs: HashSet<String>,
    file_paths: Vec<String>,
}

pub fn scan_rule(
    rule: &CleanRule,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
) -> ScanCategoryResult {
    scan_rule_with_age(rule, 0, guard, cancel_flag)
}

pub fn scan_rule_with_age(
    rule: &CleanRule,
    older_than_days: u64,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
) -> ScanCategoryResult {
    if rule.requires_admin && !is_elevated() {
        return ScanCategoryResult {
            rule: rule.clone(),
            total_size_bytes: 0,
            file_count: 0,
            sample_files: vec![],
            groups: vec![],
            all_paths: vec![],
            accessible: false,
            note: Some("需要以管理员身份运行才能扫描与清理此项".to_string()),
        };
    }

    match rule.delete_mode {
        DeleteMode::RecycleBinEmpty => {
            let (size, count) = query_recycle_bin_c();
            return ScanCategoryResult {
                rule: rule.clone(),
                total_size_bytes: size,
                file_count: count,
                sample_files: vec![],
                groups: vec![],
                all_paths: vec![],
                accessible: true,
                note: if count == 0 {
                    Some("回收站当前为空".to_string())
                } else {
                    None
                },
            };
        }
        DeleteMode::OfficialCommand => {
            return ScanCategoryResult {
                rule: rule.clone(),
                total_size_bytes: 0,
                file_count: 0,
                sample_files: vec![],
                groups: vec![],
                all_paths: vec![],
                accessible: true,
                note: Some("将调用 Windows 官方 DISM 工具自动分析并清理过期组件".to_string()),
            };
        }
        _ => {}
    }

    let cutoff = if older_than_days > 0 {
        SystemTime::now().checked_sub(Duration::from_secs(older_than_days * 86400))
    } else {
        None
    };

    let mut total_size: u64 = 0;
    let mut file_count: u64 = 0;
    let mut all_paths: Vec<String> = Vec::new();
    let mut samples: Vec<ScannedFile> = Vec::new();
    let mut group_map: HashMap<String, GroupAccum> = HashMap::new();
    let mut any_exists = false;

    for raw_root in &rule.paths {
        if cancel_flag.load(Ordering::Relaxed) {
            break;
        }
        let root = Path::new(raw_root);
        if !root.exists() {
            continue;
        }
        any_exists = true;

        for entry_res in WalkDir::new(root).follow_links(false).skip_hidden(false) {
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

            // Derive smart source group from first-level subfolder relative to rule root
            let (group_key, distinct_dir, sample_target) =
                if let Ok(rel) = path.strip_prefix(root) {
                    let mut comps = rel.components();
                    let first = comps.next();
                    let second = comps.next();
                    if let (Some(first_comp), Some(_)) = (first, second) {
                        let dir_name = first_comp.as_os_str().to_string_lossy().to_string();
                        let pattern = collapse_dir_pattern(&dir_name);
                        let dir_full = root.join(&dir_name).to_string_lossy().to_string();
                        (pattern, Some(dir_name), dir_full)
                    } else {
                        (
                            "__root_files__".to_string(),
                            None,
                            root.to_string_lossy().to_string(),
                        )
                    }
                } else {
                    (
                        "__root_files__".to_string(),
                        None,
                        root.to_string_lossy().to_string(),
                    )
                };

            let acc = group_map.entry(group_key).or_insert_with(|| GroupAccum {
                sample_path: sample_target,
                size_bytes: 0,
                file_count: 0,
                distinct_dirs: HashSet::new(),
                file_paths: Vec::new(),
            });
            acc.size_bytes = acc.size_bytes.saturating_add(size);
            acc.file_count = acc.file_count.saturating_add(1);
            if let Some(d) = distinct_dir {
                acc.distinct_dirs.insert(d);
            }
            acc.file_paths.push(path_str.clone());

            let modified_at = meta.modified().ok().map(|t| {
                let dt: DateTime<Local> = t.into();
                dt.format("%Y-%m-%d %H:%M").to_string()
            });

            // Keep top largest files as preview samples
            if samples.len() < MAX_SAMPLE_FILES {
                samples.push(ScannedFile {
                    path: path_str,
                    size_bytes: size,
                    modified_at,
                });
            } else if let Some((min_idx, min_item)) = samples
                .iter()
                .enumerate()
                .min_by_key(|(_, item)| item.size_bytes)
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

    samples.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    // Build sorted groups (keep top MAX_VISIBLE_GROUPS, fold tail into "__others__")
    let mut groups: Vec<ScanFileGroup> = group_map
        .into_iter()
        .map(|(id, acc)| {
            let label = if id == "__root_files__" {
                "根目录下零散文件".to_string()
            } else if acc.distinct_dirs.len() > 1 {
                format!("{}（{} 个同类目录）", id, acc.distinct_dirs.len())
            } else {
                id.clone()
            };
            ScanFileGroup {
                id,
                label,
                sample_path: acc.sample_path,
                size_bytes: acc.size_bytes,
                file_count: acc.file_count,
                file_paths: acc.file_paths,
            }
        })
        .collect();
    groups.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));

    ScanCategoryResult {
        rule: rule.clone(),
        total_size_bytes: total_size,
        file_count,
        sample_files: samples,
        groups,
        all_paths,
        accessible: true,
        note: if !any_exists {
            Some("未检测到对应目录（可能未安装该软件）".to_string())
        } else {
            None
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RiskLevel;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn scans_files_and_respects_whitelist() {
        let dir = tempdir().unwrap();
        let keep_dir = dir.path().join("keep");
        fs::create_dir_all(&keep_dir).unwrap();
        fs::write(dir.path().join("a.tmp"), vec![0u8; 1024]).unwrap();
        fs::write(dir.path().join("b.tmp"), vec![0u8; 2048]).unwrap();
        fs::write(keep_dir.join("secret.tmp"), vec![0u8; 4096]).unwrap();

        let rule = CleanRule {
            id: "test_temp".into(),
            name: "Test".into(),
            category: "Test".into(),
            description: "Test".into(),
            paths: vec![dir.path().to_string_lossy().to_string()],
            risk_level: RiskLevel::Low,
            delete_mode: DeleteMode::RecycleBin,
            requires_admin: false,
            default_selected: true,
        };

        let guard = SafetyGuard::new(vec![keep_dir.to_string_lossy().to_string()]);
        let cancel = Arc::new(AtomicBool::new(false));
        let res = scan_rule(&rule, &guard, &cancel);

        assert_eq!(res.file_count, 2);
        assert_eq!(res.total_size_bytes, 3072);
        assert_eq!(res.sample_files[0].size_bytes, 2048);
    }

    #[test]
    fn collapses_random_temp_subfolders_into_single_group() {
        assert_eq!(
            collapse_dir_pattern("puppeteer_dev_chrome_profile-kGpU6C"),
            "puppeteer_dev_chrome_profile-*"
        );
        assert_eq!(collapse_dir_pattern("pw-shard-7-ifMK1X"), "pw-shard-*");
        assert_eq!(collapse_dir_pattern("scoped_dir12345_6789"), "scoped_dir*");
        assert_eq!(collapse_dir_pattern("my-project"), "my-project");

        let dir = tempdir().unwrap();
        let d1 = dir.path().join("puppeteer_dev_chrome_profile-kGpU6C");
        let d2 = dir.path().join("puppeteer_dev_chrome_profile-OtRkcP");
        fs::create_dir_all(&d1).unwrap();
        fs::create_dir_all(&d2).unwrap();
        fs::write(d1.join("a.bin"), vec![0u8; 1000]).unwrap();
        fs::write(d2.join("b.bin"), vec![0u8; 2000]).unwrap();

        let rule = CleanRule {
            id: "test_group".into(),
            name: "Test".into(),
            category: "Test".into(),
            description: "Test".into(),
            paths: vec![dir.path().to_string_lossy().to_string()],
            risk_level: RiskLevel::Low,
            delete_mode: DeleteMode::RecycleBin,
            requires_admin: false,
            default_selected: true,
        };
        let guard = SafetyGuard::new(vec![]);
        let cancel = Arc::new(AtomicBool::new(false));
        let res = scan_rule(&rule, &guard, &cancel);
        assert_eq!(res.groups.len(), 1);
        assert_eq!(res.groups[0].id, "puppeteer_dev_chrome_profile-*");
        assert_eq!(res.groups[0].file_count, 2);
        assert_eq!(res.groups[0].size_bytes, 3000);
        assert!(res.groups[0].label.contains("2 个同类目录"));
    }
}
