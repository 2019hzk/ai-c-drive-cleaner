use cleaner_core::ai::{
    batch_screen_directories as core_ai_batch_screen,
    explain_root_directories as core_ai_explain_root_dirs,
    generate_health_report as core_ai_health_report,
    inspect_directory_with_ai as core_ai_inspect_dir,
    plan_goal_cleanup as core_ai_goal_plan,
    plan_natural_language_cleanup as core_ai_nl_plan,
    test_model_connection as core_ai_test_connection,
};
use cleaner_core::analyzer::analyze_directory;
use cleaner_core::cleaner::{execute_clean, CleanRequestItem};
use cleaner_core::duplicates::{delete_duplicates, find_duplicates};
use cleaner_core::logger::StorageManager;
use cleaner_core::migrator::{
    inspect_candidate, list_recommended_candidates, migrate_directory as core_migrate_directory,
    restore_migration as core_restore_migration,
};
use cleaner_core::rules::builtin_rules;
use cleaner_core::safety::SafetyGuard;
use cleaner_core::scanner::scan_rule_with_age;
use cleaner_core::slimming::{get_system_slimming_info as core_slimming_info, set_hibernation as core_set_hibernation};
use cleaner_core::social::{clean_social_paths, scan_social_apps as core_scan_social};
use cleaner_core::system::{get_c_drive_overview, list_drives as core_list_drives, relaunch_as_admin};
use cleaner_core::{
    AiDirectoryScreenItem, AiDirectoryVerdict, AiHealthReport, AppConfig, CleanExecutionResult,
    CleanRule, DirectoryEntrySummary, DiskAnalysisResult, DiskOverview, DriveInfo, DuplicateScanResult,
    GoalPlanResult, MigrationCandidate, MigrationRecord, ModelEndpointConfig,
    NaturalLanguagePlanResult, RootDirExplanation, ScanCategoryResult, ScanProgressEvent,
    ScannedFile, SocialCategoryItem, SocialScanResult, SystemSlimmingInfo,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, State, Window};

pub struct AppState {
    pub data_dir: PathBuf,
    pub storage: StorageManager,
    pub cancel_flag: Arc<AtomicBool>,
    pub last_scan: Mutex<HashMap<String, ScanCategoryResult>>,
    pub last_social_scan: Mutex<HashMap<String, SocialCategoryItem>>,
}

#[tauri::command]
pub fn get_disk_overview() -> DiskOverview {
    get_c_drive_overview()
}

#[tauri::command]
pub fn list_drives() -> Vec<DriveInfo> {
    core_list_drives()
}

#[tauri::command]
pub fn get_rules() -> Vec<CleanRule> {
    builtin_rules()
}

#[tauri::command]
pub fn cancel_scan(state: State<'_, AppState>) {
    state.cancel_flag.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub async fn start_scan(
    window: Window,
    state: State<'_, AppState>,
    older_than_days: Option<u64>,
    only_rule_ids: Option<Vec<String>>,
) -> Result<Vec<ScanCategoryResult>, String> {
    state.cancel_flag.store(false, Ordering::Relaxed);
    let cancel_flag = state.cancel_flag.clone();
    let config = state.storage.load_config();
    let all_rules = builtin_rules();
    let rules: Vec<CleanRule> = match only_rule_ids {
        Some(ids) if !ids.is_empty() => all_rules
            .into_iter()
            .filter(|r| ids.contains(&r.id))
            .collect(),
        _ => all_rules,
    };
    let min_age_days = older_than_days.unwrap_or(0);

    let results = tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        let total_rules = rules.len();
        let mut results = Vec::with_capacity(total_rules);
        let mut accumulated_bytes: u64 = 0;

        for (idx, rule) in rules.iter().enumerate() {
            if cancel_flag.load(Ordering::Relaxed) {
                break;
            }
            let _ = window.emit(
                "scan-progress",
                ScanProgressEvent {
                    current_rule_id: rule.id.clone(),
                    current_rule_name: rule.name.clone(),
                    completed_rules: idx,
                    total_rules,
                    accumulated_bytes,
                },
            );

            let res = scan_rule_with_age(rule, min_age_days, &guard, &cancel_flag);
            accumulated_bytes = accumulated_bytes.saturating_add(res.total_size_bytes);
            results.push(res);
        }

        let _ = window.emit(
            "scan-progress",
            ScanProgressEvent {
                current_rule_id: "done".into(),
                current_rule_name: "扫描完成".into(),
                completed_rules: total_rules,
                total_rules,
                accumulated_bytes,
            },
        );

        results
    })
    .await
    .map_err(|e| format!("扫描线程异常: {}", e))?;

    if let Ok(mut guard) = state.last_scan.lock() {
        guard.clear();
        for item in &results {
            guard.insert(item.rule.id.clone(), item.clone());
        }
    }

    Ok(results)
}

#[tauri::command]
pub async fn get_scan_group_files(
    state: State<'_, AppState>,
    rule_id: String,
    group_id: String,
    limit: Option<usize>,
) -> Result<Vec<ScannedFile>, String> {
    let max_items = limit.unwrap_or(30).clamp(1, 100);
    let paths: Vec<String> = {
        let guard = state
            .last_scan
            .lock()
            .map_err(|_| "无法锁定扫描缓存".to_string())?;
        let Some(cat) = guard.get(&rule_id) else {
            return Ok(vec![]);
        };
        let Some(grp) = cat.groups.iter().find(|g| g.id == group_id) else {
            return Ok(vec![]);
        };
        grp.file_paths.clone()
    };

    tauri::async_runtime::spawn_blocking(move || {
        use std::fs;
        let mut files: Vec<ScannedFile> = paths
            .into_iter()
            .take(3000)
            .filter_map(|p| {
                let meta = fs::metadata(&p).ok()?;
                let size_bytes = meta.len();
                Some(ScannedFile {
                    path: p,
                    size_bytes,
                    modified_at: None,
                })
            })
            .collect();
        files.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
        files.truncate(max_items);
        files
    })
    .await
    .map_err(|e| format!("加载分组文件失败: {}", e))
}

#[tauri::command]
pub async fn execute_cleanup(
    state: State<'_, AppState>,
    rule_ids: Vec<String>,
    dry_run: bool,
    force_permanent: bool,
    excluded_groups: Option<HashMap<String, Vec<String>>>,
) -> Result<CleanExecutionResult, String> {
    let config = state.storage.load_config();
    let excluded_map = excluded_groups.unwrap_or_default();

    let request_items: Vec<CleanRequestItem> = {
        let guard = state
            .last_scan
            .lock()
            .map_err(|_| "无法锁定扫描缓存".to_string())?;
        rule_ids
            .iter()
            .filter_map(|id| {
                guard.get(id).map(|scan_res| {
                    let paths = if let Some(excluded) = excluded_map.get(id) {
                        if !excluded.is_empty() && !scan_res.groups.is_empty() {
                            scan_res
                                .groups
                                .iter()
                                .filter(|g| !excluded.contains(&g.id))
                                .flat_map(|g| g.file_paths.iter().cloned())
                                .collect()
                        } else {
                            scan_res.all_paths.clone()
                        }
                    } else {
                        scan_res.all_paths.clone()
                    };
                    CleanRequestItem {
                        rule: scan_res.rule.clone(),
                        paths,
                    }
                })
            })
            .collect()
    };

    if request_items.is_empty() {
        return Err("请先执行扫描并选择至少一个清理项".to_string());
    }

    let result = tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        execute_clean(request_items, &guard, dry_run, force_permanent)
    })
    .await
    .map_err(|e| format!("清理线程异常: {}", e))?;

    if !dry_run {
        let _ = state.storage.append_log(result.clone());
    }

    Ok(result)
}

#[tauri::command]
pub async fn analyze_disk(
    state: State<'_, AppState>,
    root_path: String,
    min_large_file_mb: Option<u64>,
) -> Result<DiskAnalysisResult, String> {
    state.cancel_flag.store(false, Ordering::Relaxed);
    let cancel_flag = state.cancel_flag.clone();

    tauri::async_runtime::spawn_blocking(move || {
        analyze_directory(&root_path, min_large_file_mb, &cancel_flag)
    })
    .await
    .map_err(|e| format!("空间分析线程异常: {}", e))?
}

// ---------- v0.2: System Slimming ----------

#[tauri::command]
pub fn get_system_slimming_info() -> SystemSlimmingInfo {
    core_slimming_info()
}

#[tauri::command]
pub async fn set_hibernation(enabled: bool) -> Result<SystemSlimmingInfo, String> {
    tauri::async_runtime::spawn_blocking(move || core_set_hibernation(enabled))
        .await
        .map_err(|e| format!("执行异常: {}", e))?
}

// ---------- v0.2: Social App Cleaner ----------

#[tauri::command]
pub async fn scan_social_apps(
    state: State<'_, AppState>,
    older_than_days: u64,
    custom_path: Option<String>,
) -> Result<SocialScanResult, String> {
    state.cancel_flag.store(false, Ordering::Relaxed);
    let cancel_flag = state.cancel_flag.clone();
    let config = state.storage.load_config();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_scan_social(older_than_days, custom_path, &guard, &cancel_flag)
    })
    .await
    .map_err(|e| format!("社交软件扫描异常: {}", e))?;

    if let Ok(mut guard) = state.last_social_scan.lock() {
        guard.clear();
        for item in &result.items {
            guard.insert(item.id.clone(), item.clone());
        }
    }

    Ok(result)
}

#[tauri::command]
pub async fn clean_social_items(
    state: State<'_, AppState>,
    item_ids: Vec<String>,
    dry_run: bool,
    force_permanent: bool,
) -> Result<CleanExecutionResult, String> {
    let config = state.storage.load_config();
    let mut paths = Vec::new();
    let mut tags = Vec::new();

    {
        let guard = state
            .last_social_scan
            .lock()
            .map_err(|_| "无法锁定社交扫描缓存".to_string())?;
        for id in &item_ids {
            if let Some(item) = guard.get(id) {
                paths.extend(item.all_paths.clone());
                tags.push(format!("{}-{}", item.app_name, item.label));
            }
        }
    }

    if paths.is_empty() {
        return Err("请先扫描并勾选至少一个清理项".to_string());
    }

    let result = tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        clean_social_paths(paths, tags, &guard, dry_run, force_permanent)
    })
    .await
    .map_err(|e| format!("社交清理线程异常: {}", e))?;

    if !dry_run {
        let _ = state.storage.append_log(result.clone());
    }

    Ok(result)
}

// ---------- v0.2: Duplicate File Finder ----------

#[tauri::command]
pub async fn scan_duplicates(
    state: State<'_, AppState>,
    root_path: String,
    min_size_mb: u64,
) -> Result<DuplicateScanResult, String> {
    state.cancel_flag.store(false, Ordering::Relaxed);
    let cancel_flag = state.cancel_flag.clone();
    let config = state.storage.load_config();

    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        find_duplicates(&root_path, min_size_mb, &guard, &cancel_flag)
    })
    .await
    .map_err(|e| format!("查重线程异常: {}", e))?
}

#[tauri::command]
pub async fn clean_duplicates(
    state: State<'_, AppState>,
    paths: Vec<String>,
    dry_run: bool,
    force_permanent: bool,
) -> Result<CleanExecutionResult, String> {
    if paths.is_empty() {
        return Err("请至少勾选一个要删除的重复文件".to_string());
    }
    let config = state.storage.load_config();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        delete_duplicates(paths, &guard, dry_run, force_permanent)
    })
    .await
    .map_err(|e| format!("重复文件清理异常: {}", e))?;

    if !dry_run {
        let _ = state.storage.append_log(result.clone());
    }

    Ok(result)
}

// ---------- v0.3: Lossless Junction Migrator ----------

#[tauri::command]
pub async fn list_migration_candidates() -> Result<Vec<MigrationCandidate>, String> {
    tauri::async_runtime::spawn_blocking(list_recommended_candidates)
        .await
        .map_err(|e| format!("读取推荐目录异常: {}", e))
}

#[tauri::command]
pub async fn inspect_migration_candidate(
    state: State<'_, AppState>,
    source_path: String,
) -> Result<MigrationCandidate, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        inspect_candidate(&source_path, &guard)
    })
    .await
    .map_err(|e| format!("检测目录异常: {}", e))?
}

#[tauri::command]
pub fn get_migration_records(state: State<'_, AppState>) -> Vec<MigrationRecord> {
    state.storage.load_migrations()
}

#[tauri::command]
pub async fn migrate_directory(
    state: State<'_, AppState>,
    source_path: String,
    target_parent: String,
) -> Result<MigrationRecord, String> {
    let config = state.storage.load_config();
    let data_dir = state.data_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        let storage = StorageManager::new(data_dir);
        core_migrate_directory(&source_path, &target_parent, &guard, &storage)
    })
    .await
    .map_err(|e| format!("搬家线程异常: {}", e))?
}

#[tauri::command]
pub async fn restore_migration(
    state: State<'_, AppState>,
    migration_id: String,
) -> Result<MigrationRecord, String> {
    let data_dir = state.data_dir.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let storage = StorageManager::new(data_dir);
        core_restore_migration(&migration_id, &storage)
    })
    .await
    .map_err(|e| format!("还原线程异常: {}", e))?
}

// ---------- v0.4: Type-Safe AI Decision & LLM ----------

#[tauri::command]
pub async fn ai_test_connection(endpoint: ModelEndpointConfig) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || core_ai_test_connection(&endpoint))
        .await
        .map_err(|e| format!("测试线程异常: {}", e))?
}

#[tauri::command]
pub async fn ai_inspect_directory(
    state: State<'_, AppState>,
    dir_path: String,
) -> Result<AiDirectoryVerdict, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_ai_inspect_dir(&dir_path, &config.ai, &guard)
    })
    .await
    .map_err(|e| format!("AI 鉴定线程异常: {}", e))?
}

#[tauri::command]
pub async fn ai_plan_natural_language(
    state: State<'_, AppState>,
    prompt: String,
) -> Result<NaturalLanguagePlanResult, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_ai_nl_plan(&prompt, &config.ai, &guard)
    })
    .await
    .map_err(|e| format!("AI 规划线程异常: {}", e))?
}

#[tauri::command]
pub async fn ai_batch_screen_directories(
    state: State<'_, AppState>,
    dir_paths: Vec<String>,
) -> Result<Vec<AiDirectoryScreenItem>, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_ai_batch_screen(&dir_paths, &config.ai, &guard)
    })
    .await
    .map_err(|e| format!("批量快筛线程异常: {}", e))?
}

#[tauri::command]
pub async fn ai_plan_goal_cleanup(
    state: State<'_, AppState>,
    goal_prompt: String,
) -> Result<GoalPlanResult, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_ai_goal_plan(&goal_prompt, &config.ai, &guard)
    })
    .await
    .map_err(|e| format!("智能瘦身规划线程异常: {}", e))?
}

#[tauri::command]
pub async fn ai_explain_root_dirs(
    state: State<'_, AppState>,
    dirs: Vec<DirectoryEntrySummary>,
) -> Result<Vec<RootDirExplanation>, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_ai_explain_root_dirs(&dirs, &config.ai, &guard)
    })
    .await
    .map_err(|e| format!("目录解读线程异常: {}", e))?
}

#[tauri::command]
pub async fn ai_generate_health_report(
    state: State<'_, AppState>,
) -> Result<AiHealthReport, String> {
    let config = state.storage.load_config();
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SafetyGuard::new(config.whitelist);
        core_ai_health_report(&config.ai, &guard)
    })
    .await
    .map_err(|e| format!("AI 体检线程异常: {}", e))?
}

// ---------- Config / Logs / System ----------

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> AppConfig {
    state.storage.load_config()
}

#[tauri::command]
pub fn save_config(state: State<'_, AppState>, config: AppConfig) -> Result<(), String> {
    state.storage.save_config(&config)
}

#[tauri::command]
pub fn get_audit_logs(state: State<'_, AppState>) -> Vec<CleanExecutionResult> {
    state.storage.load_logs()
}

#[tauri::command]
pub fn relaunch_admin() -> Result<(), String> {
    relaunch_as_admin()
}

#[tauri::command]
pub fn open_in_explorer(path: String) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg("/select,")
        .arg(&path)
        .spawn()
        .map_err(|e| format!("无法打开资源管理器: {}", e))?;
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("仅允许打开 http/https 链接".to_string());
    }
    cleaner_core::system::hidden_command("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", trimmed])
        .spawn()
        .map_err(|e| format!("无法打开浏览器: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn pick_folder_dialog(
    initial_path: Option<String>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$dlg = New-Object System.Windows.Forms.FolderBrowserDialog
$dlg.ShowNewFolderButton = $true
if ($env:CLEANER_PICKER_TITLE) { $dlg.Description = $env:CLEANER_PICKER_TITLE }
if ($env:CLEANER_PICKER_INIT -and (Test-Path -LiteralPath $env:CLEANER_PICKER_INIT)) {
    $dlg.SelectedPath = $env:CLEANER_PICKER_INIT
}
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$res = $dlg.ShowDialog($owner)
$owner.Dispose()
if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Out.Write($dlg.SelectedPath)
}
"#;

        let mut cmd = cleaner_core::system::hidden_command("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-Sta", "-Command", script]);
        if let Some(t) = title {
            if !t.trim().is_empty() {
                cmd.env("CLEANER_PICKER_TITLE", t.trim());
            }
        }
        if let Some(init) = initial_path {
            let cleaned = init.trim().trim_matches('"').trim_matches('\'');
            if !cleaned.is_empty() {
                cmd.env("CLEANER_PICKER_INIT", cleaned);
            }
        }

        let output = cmd
            .output()
            .map_err(|e| format!("无法打开文件夹选择窗口: {}", e))?;
        let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if selected.is_empty() {
            Ok(None)
        } else {
            Ok(Some(selected))
        }
    })
    .await
    .map_err(|e| format!("文件夹选择异常: {}", e))?
}
