use crate::logger::StorageManager;
use crate::safety::{expand_env_path, normalize_path_str, SafetyGuard};
use crate::social::discover_social_roots;
use crate::system::hidden_command;
use crate::{MigrationCandidate, MigrationRecord};
use chrono::Local;
use jwalk::WalkDir;
use std::fs;
use std::path::{Path, PathBuf};
use sysinfo::Disks;
use uuid::Uuid;

const SAFETY_MARGIN_BYTES: u64 = 50 * 1024 * 1024; // 50 MB buffer on target drive

/// Checks whether a directory is a Windows NTFS junction / symlink reparse point.
pub fn is_reparse_point(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        return (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Lists common C: drive user/app folders that are good candidates for lossless migration.
pub fn list_recommended_candidates() -> Vec<MigrationCandidate> {
    let mut paths: Vec<(String, PathBuf)> = Vec::new();
    let presets = [
        ("下载文件夹 (Downloads)", r"%USERPROFILE%\Downloads"),
        ("文档文件夹 (Documents)", r"%USERPROFILE%\Documents"),
        ("视频文件夹 (Videos)", r"%USERPROFILE%\Videos"),
        ("图片文件夹 (Pictures)", r"%USERPROFILE%\Pictures"),
    ];

    for (label, tpl) in presets {
        if let Some(p) = expand_env_path(tpl) {
            if p.exists() && p.is_dir() && p.to_string_lossy().to_uppercase().starts_with("C:") {
                paths.push((label.to_string(), p));
            }
        }
    }

    for (app, p) in discover_social_roots() {
        if p.to_string_lossy().to_uppercase().starts_with("C:") {
            paths.push((format!("{} 数据目录", app), p));
        }
    }

    paths
        .into_iter()
        .map(|(name, p)| {
            let junction = is_reparse_point(&p);
            let (size_bytes, file_count) = if junction {
                (0, 0)
            } else {
                measure_dir(&p)
            };
            MigrationCandidate {
                name,
                path: p.to_string_lossy().to_string(),
                size_bytes,
                file_count,
                is_junction: junction,
            }
        })
        .collect()
}

pub fn inspect_candidate(
    source_path: &str,
    guard: &SafetyGuard,
) -> Result<MigrationCandidate, String> {
    let p = Path::new(source_path);
    if !p.exists() || !p.is_dir() {
        return Err(format!("源目录不存在或不是文件夹: {}", source_path));
    }
    let junction = is_reparse_point(p);
    if !junction {
        guard.check_path(p)?;
    }
    let (size_bytes, file_count) = if junction { (0, 0) } else { measure_dir(p) };
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| source_path.to_string());

    Ok(MigrationCandidate {
        name,
        path: source_path.to_string(),
        size_bytes,
        file_count,
        is_junction: junction,
    })
}

/// Transactionally migrates `source_path` to `target_parent/<dir_name>` and leaves an NTFS Junction
/// at `source_path` so applications continue working seamlessly.
pub fn migrate_directory(
    source_path: &str,
    target_parent: &str,
    guard: &SafetyGuard,
    storage: &StorageManager,
) -> Result<MigrationRecord, String> {
    let source = Path::new(source_path);
    let parent = Path::new(target_parent);

    if !source.exists() || !source.is_dir() {
        return Err(format!("源目录不存在: {}", source_path));
    }
    if is_reparse_point(source) {
        return Err("该目录已经是软链接/联接点，无需重复搬家".to_string());
    }
    guard.check_path(source)?;

    let dir_name = source
        .file_name()
        .ok_or_else(|| "无法解析源目录名称".to_string())?
        .to_string_lossy()
        .to_string();

    fs::create_dir_all(parent).map_err(|e| format!("无法创建目标父目录: {}", e))?;
    let target = parent.join(&dir_name);
    if target.exists() {
        return Err(format!(
            "目标路径已存在，为避免覆盖已中止: {}",
            target.to_string_lossy()
        ));
    }

    // Prevent migrating a directory into itself
    let norm_src = normalize_path_str(source_path);
    let norm_tgt = normalize_path_str(&target.to_string_lossy());
    if norm_tgt == norm_src || norm_tgt.starts_with(&format!("{}\\", norm_src)) {
        return Err("不能将目录搬家到自身内部".to_string());
    }

    // Check disk space on target drive
    let (source_bytes, source_files) = measure_dir(source);
    check_drive_free_space(&target, source_bytes)?;

    // Step 1: Copy recursively to target
    let (copied_bytes, copied_files) = match copy_dir_recursive(source, &target) {
        Ok(stats) => stats,
        Err(e) => {
            let _ = fs::remove_dir_all(&target);
            return Err(format!("复制文件到目标盘失败（已自动清理残留）: {}", e));
        }
    };

    // Step 2: Verify integrity
    if copied_files != source_files || copied_bytes != source_bytes {
        let _ = fs::remove_dir_all(&target);
        return Err(format!(
            "文件完整性校验不一致（源 {} 文件 / {} 字节，目标 {} 文件 / {} 字节），已安全中止",
            source_files, source_bytes, copied_files, copied_bytes
        ));
    }

    // Step 3: Rename original source to backup (catches locked files before creating junction)
    let backup_path = source.with_file_name(format!("{}.__cleaner_bak", dir_name));
    if backup_path.exists() {
        let _ = fs::remove_dir_all(&target);
        return Err(format!(
            "存在遗留备份目录 {}，请先手动处理",
            backup_path.to_string_lossy()
        ));
    }

    if let Err(e) = fs::rename(source, &backup_path) {
        let _ = fs::remove_dir_all(&target);
        return Err(format!(
            "源目录中有文件正在被程序占用，无法搬家（请先退出微信/相关软件后重试）: {}",
            e
        ));
    }

    // Step 4: Create NTFS Junction at original source pointing to target
    if let Err(e) = create_ntfs_junction(source, &target) {
        // Auto-rollback!
        let _ = fs::rename(&backup_path, source);
        let _ = fs::remove_dir_all(&target);
        return Err(format!("创建 NTFS 联接点失败（已自动回滚原目录）: {}", e));
    }

    // Step 5: Verify junction is readable, then clean up backup
    if !is_reparse_point(source) {
        let _ = fs::remove_dir(source);
        let _ = fs::rename(&backup_path, source);
        let _ = fs::remove_dir_all(&target);
        return Err("联接点校验失败，已自动回滚原目录".to_string());
    }

    let _ = fs::remove_dir_all(&backup_path);

    let record = MigrationRecord {
        id: Uuid::new_v4().to_string(),
        name: dir_name,
        source_path: source.to_string_lossy().to_string(),
        target_path: target.to_string_lossy().to_string(),
        size_bytes: copied_bytes,
        file_count: copied_files,
        migrated_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        restored: false,
    };

    let mut records = storage.load_migrations();
    records.insert(0, record.clone());
    storage.save_migrations(&records)?;

    Ok(record)
}

/// Restores a previously migrated directory back to its original location.
pub fn restore_migration(
    migration_id: &str,
    storage: &StorageManager,
) -> Result<MigrationRecord, String> {
    let mut records = storage.load_migrations();
    let idx = records
        .iter()
        .position(|r| r.id == migration_id && !r.restored)
        .ok_or_else(|| "未找到对应的有效搬家记录".to_string())?;

    let source = PathBuf::from(&records[idx].source_path);
    let target = PathBuf::from(&records[idx].target_path);

    if !target.exists() || !target.is_dir() {
        return Err(format!("目标搬家目录不存在: {}", target.to_string_lossy()));
    }
    if !is_reparse_point(&source) {
        return Err(format!(
            "原路径不再是联接点，无法自动还原: {}",
            source.to_string_lossy()
        ));
    }

    let (target_bytes, target_files) = measure_dir(&target);
    check_drive_free_space(&source, target_bytes)?;

    // Remove ONLY the junction link (does not touch target contents)
    fs::remove_dir(&source).map_err(|e| format!("无法移除联接点: {}", e))?;

    // Copy files back to original source
    match copy_dir_recursive(&target, &source) {
        Ok((copied_bytes, copied_files))
            if copied_bytes == target_bytes && copied_files == target_files =>
        {
            let _ = fs::remove_dir_all(&target);
            records[idx].restored = true;
            let updated = records[idx].clone();
            storage.save_migrations(&records)?;
            Ok(updated)
        }
        Ok(_) | Err(_) => {
            // Rollback: remove partial copy and recreate junction so zero data is lost
            let _ = fs::remove_dir_all(&source);
            let _ = create_ntfs_junction(&source, &target);
            Err("还原复制过程中发生错误，已自动恢复原联接点，数据完好无损".to_string())
        }
    }
}

fn measure_dir(root: &Path) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut files = 0u64;
    for entry in WalkDir::new(root)
        .follow_links(false)
        .skip_hidden(false)
        .into_iter()
        .flatten()
    {
        if entry.file_type().is_file() {
            if let Ok(m) = entry.metadata() {
                bytes = bytes.saturating_add(m.len());
                files = files.saturating_add(1);
            }
        }
    }
    (bytes, files)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<(u64, u64)> {
    fs::create_dir_all(dst)?;
    let mut total_bytes = 0u64;
    let mut total_files = 0u64;

    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&src_path)?;

        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let (b, f) = copy_dir_recursive(&src_path, &dst_path)?;
            total_bytes = total_bytes.saturating_add(b);
            total_files = total_files.saturating_add(f);
        } else if meta.is_file() {
            let copied = fs::copy(&src_path, &dst_path)?;
            total_bytes = total_bytes.saturating_add(copied);
            total_files = total_files.saturating_add(1);
        }
    }
    Ok((total_bytes, total_files))
}

fn check_drive_free_space(path: &Path, needed_bytes: u64) -> Result<(), String> {
    let prefix = path
        .to_string_lossy()
        .chars()
        .take(2)
        .collect::<String>()
        .to_uppercase();
    let disks = Disks::new_with_refreshed_list();
    if let Some(disk) = disks.iter().find(|d| {
        d.mount_point()
            .to_string_lossy()
            .to_uppercase()
            .starts_with(&prefix)
    }) {
        let required = needed_bytes.saturating_add(SAFETY_MARGIN_BYTES);
        if disk.available_space() < required {
            return Err(format!(
                "目标磁盘 {} 可用空间不足（需要至少 {} MB）",
                prefix,
                required / (1024 * 1024)
            ));
        }
    }
    Ok(())
}

fn create_ntfs_junction(link_path: &Path, target_path: &Path) -> Result<(), String> {
    let output = hidden_command("cmd")
        .args([
            "/C",
            "mklink",
            "/J",
            &link_path.to_string_lossy(),
            &target_path.to_string_lossy(),
        ])
        .output()
        .map_err(|e| format!("无法调用 mklink: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        return Err(format!("{} {}", stdout.trim(), stderr.trim()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn migrates_via_ntfs_junction_and_restores_cleanly() {
        let sandbox = tempdir().unwrap();
        let src_dir = sandbox.path().join("my_app_data");
        let dst_parent = sandbox.path().join("migrated_store");
        let storage_dir = sandbox.path().join("state");

        fs::create_dir_all(src_dir.join("sub")).unwrap();
        fs::write(src_dir.join("hello.txt"), b"hello-cleaner").unwrap();
        fs::write(src_dir.join("sub\\nested.bin"), vec![42u8; 2048]).unwrap();

        let guard = SafetyGuard::new(vec![]);
        let storage = StorageManager::new(storage_dir);

        // 1. Migrate
        let rec = migrate_directory(
            &src_dir.to_string_lossy(),
            &dst_parent.to_string_lossy(),
            &guard,
            &storage,
        )
        .expect("migration should succeed");

        assert!(is_reparse_point(&src_dir));
        assert_eq!(rec.file_count, 2);
        assert_eq!(fs::read(src_dir.join("hello.txt")).unwrap(), b"hello-cleaner");
        assert!(Path::new(&rec.target_path).exists());

        // 2. Restore
        let restored = restore_migration(&rec.id, &storage).expect("restore should succeed");
        assert!(restored.restored);
        assert!(!is_reparse_point(&src_dir));
        assert!(!Path::new(&rec.target_path).exists());
        assert_eq!(fs::read(src_dir.join("hello.txt")).unwrap(), b"hello-cleaner");
        assert_eq!(fs::read(src_dir.join("sub\\nested.bin")).unwrap().len(), 2048);
    }

    #[test]
    fn blocks_migrating_protected_system_path() {
        let sandbox = tempdir().unwrap();
        let guard = SafetyGuard::new(vec![]);
        let storage = StorageManager::new(sandbox.path().join("state"));
        let res = migrate_directory(
            r"C:\Windows\System32",
            &sandbox.path().to_string_lossy(),
            &guard,
            &storage,
        );
        assert!(res.is_err());
    }
}
