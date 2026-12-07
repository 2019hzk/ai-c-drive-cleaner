use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum RiskLevel {
    Low,
    #[default]
    Medium,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeleteMode {
    RecycleBin,
    Permanent,
    RecycleBinEmpty,
    OfficialCommand,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanRule {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub paths: Vec<String>,
    pub risk_level: RiskLevel,
    pub delete_mode: DeleteMode,
    pub requires_admin: bool,
    pub default_selected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFileGroup {
    pub id: String,
    pub label: String,
    pub sample_path: String,
    pub size_bytes: u64,
    pub file_count: u64,
    #[serde(skip_serializing, default)]
    pub file_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanCategoryResult {
    pub rule: CleanRule,
    pub total_size_bytes: u64,
    pub file_count: u64,
    pub sample_files: Vec<ScannedFile>,
    #[serde(default)]
    pub groups: Vec<ScanFileGroup>,
    #[serde(skip_serializing, default)]
    pub all_paths: Vec<String>,
    pub accessible: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub current_rule_id: String,
    pub current_rule_name: String,
    pub completed_rules: usize,
    pub total_rules: usize,
    pub accumulated_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFile {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanExecutionResult {
    pub id: String,
    pub timestamp: String,
    pub dry_run: bool,
    #[serde(default)]
    pub clean_mode: Option<String>,
    pub freed_bytes: u64,
    pub deleted_count: u64,
    pub skipped_files: Vec<SkippedFile>,
    pub rule_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskOverview {
    pub mount_point: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    pub usage_percent: f64,
    pub is_admin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntrySummary {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeFileEntry {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskAnalysisResult {
    pub root_path: String,
    pub total_scanned_bytes: u64,
    pub directories: Vec<DirectoryEntrySummary>,
    pub large_files: Vec<LargeFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEndpointConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    pub llm: ModelEndpointConfig,
    pub decision_model: ModelEndpointConfig,
    pub use_separate_decision_model: bool,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            llm: ModelEndpointConfig {
                base_url: "https://api.deepseek.com".to_string(),
                api_key: String::new(),
                model: "deepseek-flash".to_string(),
            },
            decision_model: ModelEndpointConfig {
                base_url: "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone"
                    .to_string(),
                api_key: String::new(),
                model: "decision-model-preview".to_string(),
            },
            use_separate_decision_model: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default)]
    pub whitelist: Vec<String>,
    #[serde(default = "default_true")]
    pub default_to_recycle_bin: bool,
    #[serde(default)]
    pub ai: AiSettings,
}

fn default_true() -> bool {
    true
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            whitelist: vec![],
            default_to_recycle_bin: true,
            ai: AiSettings::default(),
        }
    }
}

// ---------- v0.4: Type-Safe Decision & LLM Models ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DecisionAction {
    Keep,
    MoveToRecycleBin,
    MigrateToDrive,
    OfficialCleanup,
    #[default]
    AskUser,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDirectoryVerdict {
    pub path: String,
    pub app_owner: String,
    pub risk_level: RiskLevel,
    pub action: DecisionAction,
    pub confidence: f32,
    pub safe_probability: Option<f32>,
    pub risk_score: Option<f32>,
    pub summary: String,
    pub side_effects: String,
    pub safety_override_note: Option<String>,
    pub model_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeSafeCleanQuery {
    pub root_path: String,
    pub min_size_mb: u64,
    pub older_than_days: u64,
    pub extensions: Vec<String>,
    pub dry_run: bool,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NaturalLanguagePlanResult {
    pub query: TypeSafeCleanQuery,
    pub matched_files: Vec<ScannedFile>,
    pub total_matched_count: u64,
    pub total_matched_bytes: u64,
    pub all_matched_paths: Vec<String>,
    pub model_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRecommendation {
    pub title: String,
    #[serde(default)]
    pub action: DecisionAction,
    #[serde(default, alias = "estimated_savings")]
    pub estimated_savings: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default, alias = "target_tab")]
    pub target_tab: String,
    #[serde(default, alias = "target_path")]
    pub target_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiHealthReport {
    pub score: u8,
    pub headline: String,
    #[serde(default)]
    pub scanned_summary: String,
    pub recommendations: Vec<AiRecommendation>,
    pub model_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDirectoryScreenItem {
    pub path: String,
    pub risk_level: RiskLevel,
    pub action: DecisionAction,
    pub safe_probability: Option<f32>,
    pub risk_score: Option<f32>,
    pub short_tag: String,
    pub safety_override_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalPlanStep {
    pub title: String,
    #[serde(default)]
    pub action: DecisionAction,
    #[serde(default, alias = "target_path")]
    pub target_path: Option<String>,
    #[serde(default, alias = "estimated_savings")]
    pub estimated_savings: String,
    #[serde(default, alias = "risk_level")]
    pub risk_level: RiskLevel,
    #[serde(default)]
    pub reason: String,
    #[serde(default, alias = "target_tab")]
    pub target_tab: String,
    #[serde(default, alias = "safety_override_note")]
    pub safety_override_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalPlanFinding {
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default, alias = "size_label")]
    pub size_label: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalPlanResult {
    pub goal_summary: String,
    #[serde(default, alias = "estimated_total_savings")]
    pub estimated_total_savings: String,
    #[serde(default, alias = "scanned_summary")]
    pub scanned_summary: String,
    #[serde(default)]
    pub findings: Vec<GoalPlanFinding>,
    #[serde(default)]
    pub steps: Vec<GoalPlanStep>,
    pub model_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RootDirExplanation {
    pub name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default, alias = "role_tag")]
    pub role_tag: String,
    #[serde(default, alias = "risk_level")]
    pub risk_level: RiskLevel,
    #[serde(default)]
    pub explanation: String,
    #[serde(default)]
    pub suggestion: String,
}

// ---------- v0.2: System Slimming ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSlimmingInfo {
    pub hibernation_enabled: bool,
    pub hiberfil_size_bytes: u64,
    pub pagefile_size_bytes: u64,
    pub is_admin: bool,
}

// ---------- v0.2: Social App Cleaner (WeChat / QQ / DingTalk) ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialCategoryItem {
    pub id: String,
    pub app_name: String,
    pub account_name: String,
    pub data_type: String, // "video" | "image" | "file" | "cache"
    pub label: String,
    pub root_path: String,
    pub total_size_bytes: u64,
    pub file_count: u64,
    pub sample_files: Vec<ScannedFile>,
    pub all_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialScanResult {
    pub older_than_days: u64,
    pub total_size_bytes: u64,
    pub total_files: u64,
    pub items: Vec<SocialCategoryItem>,
    pub detected_roots: Vec<String>,
}

// ---------- v0.2: Duplicate File Finder ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateFileItem {
    pub path: String,
    pub name: String,
    pub modified_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub hash: String,
    pub file_size_bytes: u64,
    pub wasted_bytes: u64,
    pub files: Vec<DuplicateFileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateScanResult {
    pub root_path: String,
    pub min_size_mb: u64,
    pub scanned_files: u64,
    pub total_wasted_bytes: u64,
    pub groups: Vec<DuplicateGroup>,
}

// ---------- v0.3: Lossless Junction Migrator ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationCandidate {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub is_junction: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationRecord {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub target_path: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub migrated_at: String,
    pub restored: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub mount_point: String,
    pub total_bytes: u64,
    pub available_bytes: u64,
}

