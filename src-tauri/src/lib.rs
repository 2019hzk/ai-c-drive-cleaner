pub mod commands;

use cleaner_core::logger::StorageManager;
use commands::AppState;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            app.manage(AppState {
                data_dir: data_dir.clone(),
                storage: StorageManager::new(data_dir),
                cancel_flag: Arc::new(AtomicBool::new(false)),
                last_scan: Mutex::new(HashMap::new()),
                last_social_scan: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_disk_overview,
            commands::list_drives,
            commands::get_rules,
            commands::start_scan,
            commands::cancel_scan,
            commands::get_scan_group_files,
            commands::execute_cleanup,
            commands::analyze_disk,
            commands::get_system_slimming_info,
            commands::set_hibernation,
            commands::scan_social_apps,
            commands::clean_social_items,
            commands::scan_duplicates,
            commands::clean_duplicates,
            commands::list_migration_candidates,
            commands::inspect_migration_candidate,
            commands::get_migration_records,
            commands::migrate_directory,
            commands::restore_migration,
            commands::ai_test_connection,
            commands::ai_inspect_directory,
            commands::ai_batch_screen_directories,
            commands::ai_plan_goal_cleanup,
            commands::ai_plan_natural_language,
            commands::ai_explain_root_dirs,
            commands::ai_generate_health_report,
            commands::get_config,
            commands::save_config,
            commands::get_audit_logs,
            commands::relaunch_admin,
            commands::open_in_explorer,
            commands::open_external_url,
            commands::pick_folder_dialog,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
