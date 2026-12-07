use crate::{AppConfig, CleanExecutionResult, MigrationRecord};
use std::fs;
use std::path::{Path, PathBuf};

const CONFIG_FILE: &str = "config.json";
const LOGS_FILE: &str = "audit_logs.json";
const MIGRATIONS_FILE: &str = "migrations.json";
const MAX_LOG_ENTRIES: usize = 200;

pub struct StorageManager {
    base_dir: PathBuf,
}

impl StorageManager {
    pub fn new(base_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&base_dir);
        Self { base_dir }
    }

    fn config_path(&self) -> PathBuf {
        self.base_dir.join(CONFIG_FILE)
    }

    fn logs_path(&self) -> PathBuf {
        self.base_dir.join(LOGS_FILE)
    }

    fn migrations_path(&self) -> PathBuf {
        self.base_dir.join(MIGRATIONS_FILE)
    }

    pub fn load_migrations(&self) -> Vec<MigrationRecord> {
        let path = self.migrations_path();
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(records) = serde_json::from_str::<Vec<MigrationRecord>>(&content) {
                return records;
            }
        }
        vec![]
    }

    pub fn save_migrations(&self, records: &[MigrationRecord]) -> Result<(), String> {
        let json = serde_json::to_string_pretty(records).map_err(|e| e.to_string())?;
        write_atomic(&self.migrations_path(), &json)
    }

    pub fn load_config(&self) -> AppConfig {
        let path = self.config_path();
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(cfg) = serde_json::from_str::<AppConfig>(&content) {
                return cfg;
            }
        }
        AppConfig::default()
    }

    pub fn save_config(&self, config: &AppConfig) -> Result<(), String> {
        let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
        write_atomic(&self.config_path(), &json)
    }

    pub fn load_logs(&self) -> Vec<CleanExecutionResult> {
        let path = self.logs_path();
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(logs) = serde_json::from_str::<Vec<CleanExecutionResult>>(&content) {
                return logs;
            }
        }
        vec![]
    }

    pub fn append_log(&self, entry: CleanExecutionResult) -> Result<(), String> {
        let mut logs = self.load_logs();
        logs.insert(0, entry);
        if logs.len() > MAX_LOG_ENTRIES {
            logs.truncate(MAX_LOG_ENTRIES);
        }
        let json = serde_json::to_string_pretty(&logs).map_err(|e| e.to_string())?;
        write_atomic(&self.logs_path(), &json)
    }
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, content).map_err(|e| e.to_string())
}
