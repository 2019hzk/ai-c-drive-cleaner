use crate::safety::SafetyGuard;
use crate::{
    CleanExecutionResult, DuplicateFileItem, DuplicateGroup, DuplicateScanResult, SkippedFile,
};
use chrono::{DateTime, Local};
use jwalk::WalkDir;
use rayon::prelude::*;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use uuid::Uuid;

const PARTIAL_CHUNK: usize = 8192;
const FULL_BUFFER: usize = 65536;
const MAX_GROUPS: usize = 200;

/// 3-stage parallel duplicate finder:
/// Stage 1: Group by exact file size
/// Stage 2: Parallel partial SHA-256 (first 8KB + last 8KB)
/// Stage 3: Parallel full-file SHA-256
pub fn find_duplicates(
    root_path: &str,
    min_size_mb: u64,
    guard: &SafetyGuard,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<DuplicateScanResult, String> {
    let root = Path::new(root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("目录不存在: {}", root_path));
    }

    let min_bytes = min_size_mb.saturating_mul(1024 * 1024);
    let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    let mut scanned_files = 0u64;

    // Stage 1: Size grouping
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
        let size = meta.len();
        if size == 0 || size < min_bytes {
            continue;
        }
        scanned_files = scanned_files.saturating_add(1);
        by_size.entry(size).or_default().push(path);
    }

    let stage1_candidates: Vec<(u64, PathBuf)> = by_size
        .into_iter()
        .filter(|(_, paths)| paths.len() >= 2)
        .flat_map(|(size, paths)| paths.into_iter().map(move |p| (size, p)))
        .collect();

    // Stage 2: Partial hash
    let partial_hashed: Vec<((u64, String), PathBuf)> = stage1_candidates
        .par_iter()
        .filter_map(|(size, path)| {
            if cancel_flag.load(Ordering::Relaxed) {
                return None;
            }
            let h = compute_partial_hash(path, *size).ok()?;
            Some(((*size, h), path.clone()))
        })
        .collect();

    let mut by_partial: HashMap<(u64, String), Vec<PathBuf>> = HashMap::new();
    for (key, path) in partial_hashed {
        by_partial.entry(key).or_default().push(path);
    }

    let stage2_candidates: Vec<(u64, PathBuf)> = by_partial
        .into_iter()
        .filter(|(_, paths)| paths.len() >= 2)
        .flat_map(|((size, _), paths)| paths.into_iter().map(move |p| (size, p)))
        .collect();

    // Stage 3: Full SHA-256 hash
    let full_hashed: Vec<((u64, String), PathBuf)> = stage2_candidates
        .par_iter()
        .filter_map(|(size, path)| {
            if cancel_flag.load(Ordering::Relaxed) {
                return None;
            }
            let h = compute_full_hash(path).ok()?;
            Some(((*size, h), path.clone()))
        })
        .collect();

    let mut by_full: HashMap<(u64, String), Vec<PathBuf>> = HashMap::new();
    for (key, path) in full_hashed {
        by_full.entry(key).or_default().push(path);
    }

    let mut groups: Vec<DuplicateGroup> = by_full
        .into_iter()
        .filter(|(_, paths)| paths.len() >= 2)
        .map(|((size, hash), paths)| {
            let mut files: Vec<DuplicateFileItem> = paths
                .into_iter()
                .map(|p| {
                    let modified_at = fs::metadata(&p)
                        .ok()
                        .and_then(|m| m.modified().ok())
                        .map(|t| {
                            let dt: DateTime<Local> = t.into();
                            dt.format("%Y-%m-%d %H:%M").to_string()
                        });
                    let name = p
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default();
                    DuplicateFileItem {
                        path: p.to_string_lossy().to_string(),
                        name,
                        modified_at,
                    }
                })
                .collect();
            files.sort_by(|a, b| a.path.cmp(&b.path));
            let wasted_bytes = size.saturating_mul((files.len() as u64).saturating_sub(1));
            DuplicateGroup {
                hash,
                file_size_bytes: size,
                wasted_bytes,
                files,
            }
        })
        .collect();

    groups.sort_by(|a, b| b.wasted_bytes.cmp(&a.wasted_bytes));
    let total_wasted_bytes: u64 = groups.iter().map(|g| g.wasted_bytes).sum();
    groups.truncate(MAX_GROUPS);

    Ok(DuplicateScanResult {
        root_path: root_path.to_string(),
        min_size_mb,
        scanned_files,
        total_wasted_bytes,
        groups,
    })
}

fn compute_partial_hash(path: &Path, size: u64) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; PARTIAL_CHUNK];

    let n = file.read(&mut buf)?;
    hasher.update(&buf[..n]);

    if size > (PARTIAL_CHUNK as u64) * 2 {
        file.seek(SeekFrom::End(-(PARTIAL_CHUNK as i64)))?;
        let m = file.read(&mut buf)?;
        hasher.update(&buf[..m]);
    }

    Ok(hex_encode(&hasher.finalize()))
}

fn compute_full_hash(path: &Path) -> std::io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; FULL_BUFFER];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex_encode(&hasher.finalize()))
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{:02x}", b);
    }
    s
}

/// Safely deletes user-selected duplicate files (defaults to Recycle Bin).
pub fn delete_duplicates(
    paths: Vec<String>,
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
                reason: format!("删除失败: {}", e),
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
        rule_ids: vec!["duplicate_cleaner".to_string()],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn finds_exact_duplicates_and_ignores_same_size_different_content() {
        let dir = tempdir().unwrap();
        let data_a = vec![b'A'; 4096];
        let mut data_b = vec![b'A'; 4096];
        data_b[2048] = b'B'; // Same size, different byte in middle

        fs::write(dir.path().join("copy1.bin"), &data_a).unwrap();
        fs::write(dir.path().join("copy2.bin"), &data_a).unwrap();
        fs::write(dir.path().join("diff.bin"), &data_b).unwrap();
        fs::write(dir.path().join("unique.bin"), vec![b'C'; 1234]).unwrap();

        let guard = SafetyGuard::new(vec![]);
        let cancel = Arc::new(AtomicBool::new(false));
        let res = find_duplicates(&dir.path().to_string_lossy(), 0, &guard, &cancel).unwrap();

        assert_eq!(res.groups.len(), 1);
        assert_eq!(res.groups[0].files.len(), 2);
        assert_eq!(res.groups[0].wasted_bytes, 4096);
        assert_eq!(res.total_wasted_bytes, 4096);
    }
}
