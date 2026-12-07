use crate::migrator::is_reparse_point;
use crate::{DirectoryEntrySummary, DiskAnalysisResult, LargeFileEntry};
use chrono::{DateTime, Local};
use jwalk::WalkDir;
use rayon::prelude::*;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const DEFAULT_MIN_LARGE_FILE_BYTES: u64 = 50 * 1024 * 1024; // 50 MB
const MAX_LARGE_FILES: usize = 50;

/// Analyzes immediate child directories under `root_path` in parallel and collects Top-N large files.
pub fn analyze_directory(
    root_path: &str,
    min_large_file_mb: Option<u64>,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<DiskAnalysisResult, String> {
    let root = Path::new(root_path);
    if !root.exists() {
        return Err(format!("目录不存在: {}", root_path));
    }

    let min_bytes = min_large_file_mb
        .map(|mb| mb * 1024 * 1024)
        .unwrap_or(DEFAULT_MIN_LARGE_FILE_BYTES);

    let entries = fs::read_dir(root).map_err(|e| format!("无法读取目录 {}: {}", root_path, e))?;
    let mut child_dirs = Vec::new();
    let mut root_files_size = 0u64;
    let mut root_large_files: Vec<LargeFileEntry> = Vec::new();

    for entry_res in entries {
        let Ok(entry) = entry_res else {
            continue;
        };
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || is_reparse_point(&path) {
            continue;
        }
        if meta.is_dir() {
            child_dirs.push(path);
        } else if meta.is_file() {
            let size = meta.len();
            root_files_size = root_files_size.saturating_add(size);
            if size >= min_bytes {
                root_large_files.push(LargeFileEntry {
                    name: entry.file_name().to_string_lossy().to_string(),
                    path: path.to_string_lossy().to_string(),
                    size_bytes: size,
                    modified_at: format_mtime(&meta),
                });
            }
        }
    }

    let dir_results: Vec<(DirectoryEntrySummary, Vec<LargeFileEntry>)> = child_dirs
        .par_iter()
        .map(|dir| {
            let mut dir_size: u64 = 0;
            let mut file_count: u64 = 0;
            let mut local_large: Vec<LargeFileEntry> = Vec::new();

            for entry_res in WalkDir::new(dir)
                .follow_links(false)
                .skip_hidden(false)
                .process_read_dir(|_depth, _path, _state, children| {
                    for child in children.iter_mut().flatten() {
                        if child.file_type.is_dir() && is_reparse_point(&child.path()) {
                            child.read_children_path = None;
                        }
                    }
                })
            {
                if cancel_flag.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(entry) = entry_res else {
                    continue;
                };
                if !entry.file_type().is_file() {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                let size = meta.len();
                dir_size = dir_size.saturating_add(size);
                file_count = file_count.saturating_add(1);

                if size >= min_bytes {
                    local_large.push(LargeFileEntry {
                        name: entry.file_name().to_string_lossy().to_string(),
                        path: entry.path().to_string_lossy().to_string(),
                        size_bytes: size,
                        modified_at: format_mtime(&meta),
                    });
                }
            }

            let summary = DirectoryEntrySummary {
                name: dir
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| dir.to_string_lossy().to_string()),
                path: dir.to_string_lossy().to_string(),
                size_bytes: dir_size,
                file_count,
            };
            (summary, local_large)
        })
        .collect();

    let mut directories = Vec::with_capacity(dir_results.len());
    let mut large_files = root_large_files;
    let mut total_scanned = root_files_size;

    for (summary, mut lf) in dir_results {
        total_scanned = total_scanned.saturating_add(summary.size_bytes);
        directories.push(summary);
        large_files.append(&mut lf);
    }

    directories.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    large_files.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    large_files.truncate(MAX_LARGE_FILES);

    Ok(DiskAnalysisResult {
        root_path: root_path.to_string(),
        total_scanned_bytes: total_scanned,
        directories,
        large_files,
    })
}

fn format_mtime(meta: &fs::Metadata) -> Option<String> {
    meta.modified().ok().map(|t| {
        let dt: DateTime<Local> = t.into();
        dt.format("%Y-%m-%d %H:%M").to_string()
    })
}
