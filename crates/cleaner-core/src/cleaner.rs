use crate::safety::SafetyGuard;
use crate::system::{empty_recycle_bin_c, hidden_command, is_elevated, query_recycle_bin_c};
use crate::{CleanExecutionResult, CleanRule, DeleteMode, SkippedFile};
use chrono::Local;
use std::fs;
use std::path::Path;
use uuid::Uuid;

pub struct CleanRequestItem {
    pub rule: CleanRule,
    pub paths: Vec<String>,
}

pub fn execute_clean(
    items: Vec<CleanRequestItem>,
    guard: &SafetyGuard,
    dry_run: bool,
    force_permanent: bool,
) -> CleanExecutionResult {
    let mut freed_bytes: u64 = 0;
    let mut deleted_count: u64 = 0;
    let mut skipped_files: Vec<SkippedFile> = Vec::new();
    let mut rule_ids: Vec<String> = Vec::new();

    for item in items {
        rule_ids.push(item.rule.id.clone());

        if item.rule.requires_admin && !is_elevated() {
            skipped_files.push(SkippedFile {
                path: item.rule.name.clone(),
                reason: "需要管理员权限".to_string(),
            });
            continue;
        }

        match item.rule.delete_mode {
            DeleteMode::RecycleBinEmpty => {
                let (size, count) = query_recycle_bin_c();
                if dry_run {
                    freed_bytes = freed_bytes.saturating_add(size);
                    deleted_count = deleted_count.saturating_add(count);
                } else if count > 0 {
                    match empty_recycle_bin_c() {
                        Ok(()) => {
                            freed_bytes = freed_bytes.saturating_add(size);
                            deleted_count = deleted_count.saturating_add(count);
                        }
                        Err(e) => skipped_files.push(SkippedFile {
                            path: "C:\\$Recycle.Bin".to_string(),
                            reason: e,
                        }),
                    }
                }
            }
            DeleteMode::OfficialCommand => {
                if item.rule.id == "dism_winsxs" {
                    if !dry_run {
                        let status = hidden_command("Dism.exe")
                            .args(["/Online", "/Cleanup-Image", "/StartComponentCleanup"])
                            .status();
                        match status {
                            Ok(s) if s.success() => {
                                deleted_count = deleted_count.saturating_add(1);
                            }
                            Ok(s) => skipped_files.push(SkippedFile {
                                path: "DISM StartComponentCleanup".to_string(),
                                reason: format!("DISM 退出码: {:?}", s.code()),
                            }),
                            Err(e) => skipped_files.push(SkippedFile {
                                path: "DISM StartComponentCleanup".to_string(),
                                reason: format!("执行失败: {}", e),
                            }),
                        }
                    }
                }
            }
            DeleteMode::RecycleBin | DeleteMode::Permanent => {
                let use_permanent =
                    force_permanent || item.rule.delete_mode == DeleteMode::Permanent;

                for path_str in item.paths {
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

                    let delete_res = if use_permanent {
                        fs::remove_file(path).map_err(|e| e.to_string())
                    } else {
                        trash::delete(path).map_err(|e| e.to_string())
                    };

                    match delete_res {
                        Ok(()) => {
                            freed_bytes = freed_bytes.saturating_add(size);
                            deleted_count = deleted_count.saturating_add(1);
                        }
                        Err(e) => {
                            skipped_files.push(SkippedFile {
                                path: path_str,
                                reason: format!("文件被占用或无权限: {}", e),
                            });
                        }
                    }
                }
            }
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
        rule_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RiskLevel;
    use tempfile::tempdir;

    #[test]
    fn dry_run_does_not_delete_files() {
        let dir = tempdir().unwrap();
        let f = dir.path().join("demo.tmp");
        fs::write(&f, vec![1u8; 512]).unwrap();

        let rule = CleanRule {
            id: "test".into(),
            name: "Test".into(),
            category: "Test".into(),
            description: "Test".into(),
            paths: vec![],
            risk_level: RiskLevel::Low,
            delete_mode: DeleteMode::Permanent,
            requires_admin: false,
            default_selected: true,
        };

        let guard = SafetyGuard::new(vec![]);
        let res = execute_clean(
            vec![CleanRequestItem {
                rule,
                paths: vec![f.to_string_lossy().to_string()],
            }],
            &guard,
            true,
            true,
        );

        assert!(f.exists());
        assert_eq!(res.freed_bytes, 512);
        assert_eq!(res.deleted_count, 1);
    }

    #[test]
    fn refuses_protected_path_even_on_real_clean() {
        let rule = CleanRule {
            id: "bad".into(),
            name: "Bad".into(),
            category: "Test".into(),
            description: "Test".into(),
            paths: vec![],
            risk_level: RiskLevel::Low,
            delete_mode: DeleteMode::Permanent,
            requires_admin: false,
            default_selected: true,
        };

        let guard = SafetyGuard::new(vec![]);
        let res = execute_clean(
            vec![CleanRequestItem {
                rule,
                paths: vec![r"C:\Windows\System32\kernel32.dll".to_string()],
            }],
            &guard,
            false,
            true,
        );

        assert_eq!(res.deleted_count, 0);
        assert_eq!(res.skipped_files.len(), 1);
    }
}
