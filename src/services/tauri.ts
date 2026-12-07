import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AiDirectoryScreenItem,
  AiDirectoryVerdict,
  AiHealthReport,
  AppConfig,
  CleanExecutionResult,
  DirectoryEntrySummary,
  DiskAnalysisResult,
  DiskOverview,
  DriveInfo,
  DuplicateScanResult,
  GoalPlanResult,
  MigrationCandidate,
  MigrationRecord,
  ModelEndpointConfig,
  NaturalLanguagePlanResult,
  RootDirExplanation,
  ScanCategoryResult,
  ScanProgressEvent,
  ScannedFile,
  SocialScanResult,
  SystemSlimmingInfo,
} from "../types/cleaner";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function getDiskOverview(): Promise<DiskOverview> {
  if (!isTauriRuntime()) {
    return {
      mountPoint: "C:\\",
      totalBytes: 256 * 1024 ** 3,
      usedBytes: 198 * 1024 ** 3,
      availableBytes: 58 * 1024 ** 3,
      usagePercent: 77.3,
      isAdmin: false,
    };
  }
  return invoke<DiskOverview>("get_disk_overview");
}

export async function startScan(
  olderThanDays = 0,
  onlyRuleIds?: string[]
): Promise<ScanCategoryResult[]> {
  if (!isTauriRuntime()) {
    return [
      {
        rule: {
          id: "user_temp",
          name: "用户临时文件（预览模拟数据）",
          category: "系统日常缓存",
          description: "当前处于纯浏览器预览模式，在 Tauri 桌面端运行后将读取真实 C 盘数据。",
          paths: ["C:\\Users\\Demo\\AppData\\Local\\Temp"],
          riskLevel: "low",
          deleteMode: "recycle_bin",
          requiresAdmin: false,
          defaultSelected: true,
        },
        totalSizeBytes: 842 * 1024 ** 2,
        fileCount: 318,
        sampleFiles: [
          {
            path: "C:\\Users\\Demo\\AppData\\Local\\Temp\\installer_cache.tmp",
            sizeBytes: 185 * 1024 ** 2,
            modifiedAt: "2026-12-03 14:20",
          },
        ],
        allPaths: [],
        accessible: true,
        note: null,
      },
      {
        rule: {
          id: "windows_update_cache",
          name: "Windows 更新下载缓存（预览模拟数据）",
          category: "系统深度清理",
          description: "系统更新已安装后残留的下载包，需要管理员权限清理。",
          paths: ["C:\\Windows\\SoftwareDistribution\\Download"],
          riskLevel: "medium",
          deleteMode: "permanent",
          requiresAdmin: true,
          defaultSelected: false,
        },
        totalSizeBytes: 2.4 * 1024 ** 3,
        fileCount: 54,
        sampleFiles: [],
        allPaths: [],
        accessible: false,
        note: "需要以管理员身份运行才能扫描与清理此项",
      },
    ];
  }
  return invoke<ScanCategoryResult[]>("start_scan", {
    olderThanDays,
    onlyRuleIds: onlyRuleIds && onlyRuleIds.length > 0 ? onlyRuleIds : null,
  });
}

export async function cancelScan(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("cancel_scan");
}

export async function getScanGroupFiles(
  ruleId: string,
  groupId: string,
  limit = 30
): Promise<ScannedFile[]> {
  if (!isTauriRuntime()) return [];
  return invoke<ScannedFile[]>("get_scan_group_files", {
    ruleId,
    groupId,
    limit,
  });
}

export async function onScanProgress(
  handler: (event: ScanProgressEvent) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<ScanProgressEvent>("scan-progress", (e) => handler(e.payload));
}

export async function executeCleanup(
  ruleIds: string[],
  dryRun: boolean,
  forcePermanent: boolean,
  excludedGroups?: Record<string, string[]>
): Promise<CleanExecutionResult> {
  if (!isTauriRuntime()) {
    return {
      id: "mock-clean",
      timestamp: new Date().toLocaleString(),
      dryRun,
      freedBytes: 842 * 1024 ** 2,
      deletedCount: 318,
      skippedFiles: [],
      ruleIds,
    };
  }
  return invoke<CleanExecutionResult>("execute_cleanup", {
    ruleIds,
    dryRun,
    forcePermanent,
    excludedGroups: excludedGroups ?? {},
  });
}

export async function analyzeDisk(
  rootPath: string,
  minLargeFileMb?: number
): Promise<DiskAnalysisResult> {
  if (!isTauriRuntime()) {
    return {
      rootPath,
      totalScannedBytes: 180 * 1024 ** 3,
      directories: [
        { name: "Users", path: "C:\\Users", sizeBytes: 72 * 1024 ** 3, fileCount: 142300 },
        { name: "Windows", path: "C:\\Windows", sizeBytes: 42 * 1024 ** 3, fileCount: 215000 },
        { name: "Program Files", path: "C:\\Program Files", sizeBytes: 38 * 1024 ** 3, fileCount: 64100 },
      ],
      largeFiles: [
        {
          name: "pagefile.sys",
          path: "C:\\pagefile.sys",
          sizeBytes: 8 * 1024 ** 3,
          modifiedAt: "2026-12-04 09:00",
        },
      ],
    };
  }
  return invoke<DiskAnalysisResult>("analyze_disk", {
    rootPath,
    minLargeFileMb: minLargeFileMb ?? 50,
  });
}

export const DEFAULT_AI_SETTINGS = {
  llm: {
    baseUrl: "https://api.deepseek.com",
    apiKey: "",
    model: "deepseek-flash",
  },
  decisionModel: {
    baseUrl: "https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/systemone",
    apiKey: "",
    model: "decision-model-preview",
  },
  useSeparateDecisionModel: true,
};

export async function getConfig(): Promise<AppConfig> {
  if (!isTauriRuntime()) {
    return {
      whitelist: ["C:\\Users\\Demo\\Documents"],
      defaultToRecycleBin: true,
      ai: DEFAULT_AI_SETTINGS,
    };
  }
  const cfg = await invoke<AppConfig>("get_config");
  return {
    ...cfg,
    ai: cfg.ai ?? DEFAULT_AI_SETTINGS,
  };
}

export async function saveConfig(config: AppConfig): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("save_config", { config });
}

export async function getAuditLogs(): Promise<CleanExecutionResult[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CleanExecutionResult[]>("get_audit_logs");
}

export async function relaunchAdmin(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("relaunch_admin");
}

export async function openInExplorer(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("open_in_explorer", { path });
}

export async function getSystemSlimmingInfo(): Promise<SystemSlimmingInfo> {
  if (!isTauriRuntime()) {
    return {
      hibernationEnabled: true,
      hiberfilSizeBytes: 12.8 * 1024 ** 3,
      pagefileSizeBytes: 8 * 1024 ** 3,
      isAdmin: false,
    };
  }
  return invoke<SystemSlimmingInfo>("get_system_slimming_info");
}

export async function setHibernation(
  enabled: boolean
): Promise<SystemSlimmingInfo> {
  if (!isTauriRuntime()) {
    return {
      hibernationEnabled: enabled,
      hiberfilSizeBytes: enabled ? 12.8 * 1024 ** 3 : 0,
      pagefileSizeBytes: 8 * 1024 ** 3,
      isAdmin: true,
    };
  }
  return invoke<SystemSlimmingInfo>("set_hibernation", { enabled });
}

export async function scanSocialApps(
  olderThanDays: number,
  customPath?: string
): Promise<SocialScanResult> {
  if (!isTauriRuntime()) {
    return {
      olderThanDays,
      totalSizeBytes: 6.4 * 1024 ** 3,
      totalFiles: 1280,
      detectedRoots: ["微信: C:\\Users\\Demo\\Documents\\WeChat Files"],
      items: [
        {
          id: "微信:wxid_demo:video",
          appName: "微信",
          accountName: "wxid_demo",
          dataType: "video",
          label: "聊天视频",
          rootPath: "C:\\Users\\Demo\\Documents\\WeChat Files\\wxid_demo\\FileStorage\\Video",
          totalSizeBytes: 4.1 * 1024 ** 3,
          fileCount: 245,
          sampleFiles: [
            {
              path: "C:\\Users\\Demo\\Documents\\WeChat Files\\wxid_demo\\FileStorage\\Video\\2026-08\\demo.mp4",
              sizeBytes: 128 * 1024 ** 2,
              modifiedAt: "2026-08-12 19:30",
            },
          ],
          allPaths: [],
        },
      ],
    };
  }
  return invoke<SocialScanResult>("scan_social_apps", {
    olderThanDays,
    customPath: customPath?.trim() ? customPath.trim() : null,
  });
}

export async function cleanSocialItems(
  itemIds: string[],
  dryRun: boolean,
  forcePermanent: boolean
): Promise<CleanExecutionResult> {
  if (!isTauriRuntime()) {
    return {
      id: "mock-social",
      timestamp: new Date().toLocaleString(),
      dryRun,
      freedBytes: 4.1 * 1024 ** 3,
      deletedCount: 245,
      skippedFiles: [],
      ruleIds: itemIds,
    };
  }
  return invoke<CleanExecutionResult>("clean_social_items", {
    itemIds,
    dryRun,
    forcePermanent,
  });
}

export async function scanDuplicates(
  rootPath: string,
  minSizeMb: number
): Promise<DuplicateScanResult> {
  if (!isTauriRuntime()) {
    return {
      rootPath,
      minSizeMb,
      scannedFiles: 8420,
      totalWastedBytes: 1.2 * 1024 ** 3,
      groups: [],
    };
  }
  return invoke<DuplicateScanResult>("scan_duplicates", {
    rootPath,
    minSizeMb,
  });
}

export async function cleanDuplicates(
  paths: string[],
  dryRun: boolean,
  forcePermanent: boolean
): Promise<CleanExecutionResult> {
  if (!isTauriRuntime()) {
    return {
      id: "mock-dup",
      timestamp: new Date().toLocaleString(),
      dryRun,
      freedBytes: 512 * 1024 ** 2,
      deletedCount: paths.length,
      skippedFiles: [],
      ruleIds: ["duplicate_cleaner"],
    };
  }
  return invoke<CleanExecutionResult>("clean_duplicates", {
    paths,
    dryRun,
    forcePermanent,
  });
}

export async function listDrives(): Promise<DriveInfo[]> {
  if (!isTauriRuntime()) {
    return [
      { mountPoint: "C:\\", totalBytes: 256 * 1024 ** 3, availableBytes: 48 * 1024 ** 3 },
      { mountPoint: "D:\\", totalBytes: 1024 * 1024 ** 3, availableBytes: 520 * 1024 ** 3 },
    ];
  }
  return invoke<DriveInfo[]>("list_drives");
}

export async function listMigrationCandidates(): Promise<MigrationCandidate[]> {
  if (!isTauriRuntime()) {
    return [
      {
        name: "下载文件夹 (Downloads)",
        path: "C:\\Users\\Demo\\Downloads",
        sizeBytes: 18.4 * 1024 ** 3,
        fileCount: 342,
        isJunction: false,
      },
    ];
  }
  return invoke<MigrationCandidate[]>("list_migration_candidates");
}

export async function inspectMigrationCandidate(
  sourcePath: string
): Promise<MigrationCandidate> {
  return invoke<MigrationCandidate>("inspect_migration_candidate", {
    sourcePath,
  });
}

export async function getMigrationRecords(): Promise<MigrationRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<MigrationRecord[]>("get_migration_records");
}

export async function migrateDirectory(
  sourcePath: string,
  targetParent: string
): Promise<MigrationRecord> {
  return invoke<MigrationRecord>("migrate_directory", {
    sourcePath,
    targetParent,
  });
}

export async function restoreMigration(
  migrationId: string
): Promise<MigrationRecord> {
  return invoke<MigrationRecord>("restore_migration", { migrationId });
}

export async function aiTestConnection(
  endpoint: ModelEndpointConfig
): Promise<string> {
  if (!isTauriRuntime()) {
    return `预览模式：模拟连接 ${endpoint.model} 成功`;
  }
  return invoke<string>("ai_test_connection", { endpoint });
}

export async function aiInspectDirectory(
  dirPath: string
): Promise<AiDirectoryVerdict> {
  return invoke<AiDirectoryVerdict>("ai_inspect_directory", { dirPath });
}

export async function aiBatchScreenDirectories(
  dirPaths: string[]
): Promise<AiDirectoryScreenItem[]> {
  return invoke<AiDirectoryScreenItem[]>("ai_batch_screen_directories", {
    dirPaths,
  });
}

export async function aiPlanGoalCleanup(
  goalPrompt: string
): Promise<GoalPlanResult> {
  return invoke<GoalPlanResult>("ai_plan_goal_cleanup", { goalPrompt });
}

export async function aiExplainRootDirs(
  dirs: DirectoryEntrySummary[]
): Promise<RootDirExplanation[]> {
  return invoke<RootDirExplanation[]>("ai_explain_root_dirs", { dirs });
}

export async function aiPlanNaturalLanguage(
  prompt: string
): Promise<NaturalLanguagePlanResult> {
  return invoke<NaturalLanguagePlanResult>("ai_plan_natural_language", {
    prompt,
  });
}

export async function aiGenerateHealthReport(): Promise<AiHealthReport> {
  return invoke<AiHealthReport>("ai_generate_health_report");
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_external_url", { url });
}

export async function pickFolderDialog(
  initialPath?: string,
  title?: string
): Promise<string | null> {
  if (!isTauriRuntime()) {
    const manual = window.prompt(title ?? "请输入文件夹路径：", initialPath ?? "C:\\");
    return manual?.trim() ? manual.trim() : null;
  }
  return invoke<string | null>("pick_folder_dialog", {
    initialPath: initialPath?.trim() ? initialPath.trim() : null,
    title: title ?? "请选择文件夹",
  });
}

