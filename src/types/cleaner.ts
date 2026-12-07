export type RiskLevel = "low" | "medium" | "high";

export type DeleteMode =
  | "recycle_bin"
  | "permanent"
  | "recycle_bin_empty"
  | "official_command";

export interface CleanRule {
  id: string;
  name: string;
  category: string;
  description: string;
  paths: string[];
  riskLevel: RiskLevel;
  deleteMode: DeleteMode;
  requiresAdmin: boolean;
  defaultSelected: boolean;
}

export interface ScannedFile {
  path: string;
  sizeBytes: number;
  modifiedAt: string | null;
}

export interface ScanFileGroup {
  id: string;
  label: string;
  samplePath: string;
  sizeBytes: number;
  fileCount: number;
}

export interface ScanCategoryResult {
  rule: CleanRule;
  totalSizeBytes: number;
  fileCount: number;
  sampleFiles: ScannedFile[];
  groups?: ScanFileGroup[];
  allPaths?: string[];
  accessible: boolean;
  note: string | null;
}

export interface ScanProgressEvent {
  currentRuleId: string;
  currentRuleName: string;
  completedRules: number;
  totalRules: number;
  accumulatedBytes: number;
}

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface CleanExecutionResult {
  id: string;
  timestamp: string;
  dryRun: boolean;
  cleanMode?: string | null;
  freedBytes: number;
  deletedCount: number;
  skippedFiles: SkippedFile[];
  ruleIds: string[];
}

export interface DiskOverview {
  mountPoint: string;
  totalBytes: number;
  availableBytes: number;
  usedBytes: number;
  usagePercent: number;
  isAdmin: boolean;
}

export interface DirectoryEntrySummary {
  name: string;
  path: string;
  sizeBytes: number;
  fileCount: number;
}

export interface LargeFileEntry {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: string | null;
}

export interface DiskAnalysisResult {
  rootPath: string;
  totalScannedBytes: number;
  directories: DirectoryEntrySummary[];
  largeFiles: LargeFileEntry[];
}

export interface ModelEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiSettings {
  llm: ModelEndpointConfig;
  decisionModel: ModelEndpointConfig;
  useSeparateDecisionModel: boolean;
}

export interface AppConfig {
  whitelist: string[];
  defaultToRecycleBin: boolean;
  ai: AiSettings;
}

export type DecisionAction =
  | "keep"
  | "move_to_recycle_bin"
  | "migrate_to_drive"
  | "official_cleanup"
  | "ask_user";

export interface AiDirectoryVerdict {
  path: string;
  appOwner: string;
  riskLevel: RiskLevel;
  action: DecisionAction;
  confidence: number;
  safeProbability: number | null;
  riskScore: number | null;
  summary: string;
  sideEffects: string;
  safetyOverrideNote: string | null;
  modelUsed: string;
}

export interface TypeSafeCleanQuery {
  rootPath: string;
  minSizeMb: number;
  olderThanDays: number;
  extensions: string[];
  dryRun: boolean;
  explanation: string;
}

export interface NaturalLanguagePlanResult {
  query: TypeSafeCleanQuery;
  matchedFiles: ScannedFile[];
  totalMatchedCount: number;
  totalMatchedBytes: number;
  allMatchedPaths: string[];
  modelUsed: string;
}

export interface AiRecommendation {
  title: string;
  action: DecisionAction;
  estimatedSavings: string;
  reason: string;
  targetTab: string;
  targetPath?: string | null;
}

export interface AiHealthReport {
  score: number;
  headline: string;
  scannedSummary?: string;
  recommendations: AiRecommendation[];
  modelUsed: string;
}

export interface AiDirectoryScreenItem {
  path: string;
  riskLevel: RiskLevel;
  action: DecisionAction;
  safeProbability: number | null;
  riskScore: number | null;
  shortTag: string;
  safetyOverrideNote: string | null;
}

export interface GoalPlanStep {
  title: string;
  action: DecisionAction;
  targetPath?: string | null;
  estimatedSavings: string;
  riskLevel: RiskLevel;
  reason: string;
  targetTab: string;
  safetyOverrideNote?: string | null;
}

export interface GoalPlanFinding {
  name: string;
  path?: string | null;
  sizeLabel: string;
  note: string;
}

export interface GoalPlanResult {
  goalSummary: string;
  estimatedTotalSavings: string;
  scannedSummary: string;
  findings?: GoalPlanFinding[];
  steps: GoalPlanStep[];
  modelUsed: string;
}

export interface AiActionIntent {
  nonce: number;
  targetTab: string;
  title: string;
  reason: string;
  targetPath?: string | null;
}

export interface RootDirExplanation {
  name: string;
  path: string;
  roleTag: string;
  riskLevel: RiskLevel;
  explanation: string;
  suggestion: string;
}

export interface SystemSlimmingInfo {
  hibernationEnabled: boolean;
  hiberfilSizeBytes: number;
  pagefileSizeBytes: number;
  isAdmin: boolean;
}

export interface SocialCategoryItem {
  id: string;
  appName: string;
  accountName: string;
  dataType: string;
  label: string;
  rootPath: string;
  totalSizeBytes: number;
  fileCount: number;
  sampleFiles: ScannedFile[];
  allPaths: string[];
}

export interface SocialScanResult {
  olderThanDays: number;
  totalSizeBytes: number;
  totalFiles: number;
  items: SocialCategoryItem[];
  detectedRoots: string[];
}

export interface DuplicateFileItem {
  path: string;
  name: string;
  modifiedAt: string | null;
}

export interface DuplicateGroup {
  hash: string;
  fileSizeBytes: number;
  wastedBytes: number;
  files: DuplicateFileItem[];
}

export interface DuplicateScanResult {
  rootPath: string;
  minSizeMb: number;
  scannedFiles: number;
  totalWastedBytes: number;
  groups: DuplicateGroup[];
}

export interface MigrationCandidate {
  name: string;
  path: string;
  sizeBytes: number;
  fileCount: number;
  isJunction: boolean;
}

export interface MigrationRecord {
  id: string;
  name: string;
  sourcePath: string;
  targetPath: string;
  sizeBytes: number;
  fileCount: number;
  migratedAt: string;
  restored: boolean;
}

export interface DriveInfo {
  mountPoint: string;
  totalBytes: number;
  availableBytes: number;
}

