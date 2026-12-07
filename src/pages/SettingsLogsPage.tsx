import { useEffect, useState } from "react";
import { FolderOpen, History, Plus, Shield, Trash2 } from "lucide-react";
import {
  DEFAULT_AI_SETTINGS,
  getAuditLogs,
  getConfig,
  pickFolderDialog,
  saveConfig,
} from "../services/tauri";
import type { AppConfig, CleanExecutionResult } from "../types/cleaner";
import {
  formatBytes,
  formatCleanModeBadge,
  formatRuleIdLabel,
  stripPathQuotes,
} from "../utils/format";

export function SettingsLogsPage() {
  const [config, setConfig] = useState<AppConfig>({
    whitelist: [],
    defaultToRecycleBin: true,
    ai: DEFAULT_AI_SETTINGS,
  });
  const [newPath, setNewPath] = useState("");
  const [logs, setLogs] = useState<CleanExecutionResult[]>([]);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    getConfig().then(setConfig);
    getAuditLogs().then(setLogs);
  }, []);

  const persist = async (next: AppConfig) => {
    setConfig(next);
    await saveConfig(next);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleAddWhitelist = async (overridePath?: string) => {
    const trimmed = stripPathQuotes(overridePath ?? newPath);
    if (!trimmed || config.whitelist.includes(trimmed)) return;
    await persist({
      ...config,
      whitelist: [...config.whitelist, trimmed],
    });
    setNewPath("");
  };

  const handleRemoveWhitelist = async (target: string) => {
    await persist({
      ...config,
      whitelist: config.whitelist.filter((p) => p !== target),
    });
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Whitelist Manager */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-semibold text-white">
            <Shield className="h-4 w-4 text-emerald-400" />
            自定义白名单（永久跳过）
          </h3>
          {savedNotice && (
            <span className="text-xs text-emerald-400">已保存</span>
          )}
        </div>

        <p className="mb-4 text-xs text-slate-400">
          除内置的 Windows 核心目录保护外，添加到此列表的路径在扫描和清理时都会被强制跳过。
        </p>

        <div className="mb-4 flex flex-wrap gap-2">
          <input
            value={newPath}
            onChange={(e) => setNewPath(stripPathQuotes(e.target.value))}
            onKeyDown={(e) => e.key === "Enter" && handleAddWhitelist()}
            placeholder="例如 C:\Users\Administrator\Documents"
            className="min-w-48 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
          />
          <button
            type="button"
            onClick={async () => {
              const picked = await pickFolderDialog(
                newPath || "C:\\Users",
                "选择需要加入永久保护白名单的文件夹"
              );
              if (picked) {
                setNewPath(picked);
                await handleAddWhitelist(picked);
              }
            }}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300"
            title="浏览选择文件夹并自动加入白名单"
          >
            <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
            浏览选择
          </button>
          <button
            onClick={() => handleAddWhitelist()}
            className="inline-flex items-center gap-1 rounded-xl bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400"
          >
            <Plus className="h-4 w-4" />
            添加
          </button>
        </div>

        <div className="space-y-2">
          {config.whitelist.map((path) => (
            <div
              key={path}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
            >
              <span className="truncate font-mono text-slate-300">{path}</span>
              <button
                onClick={() => handleRemoveWhitelist(path)}
                className="text-slate-400 hover:text-rose-400"
                title="移除白名单"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
          {config.whitelist.length === 0 && (
            <p className="py-6 text-center text-xs text-slate-500">
              尚未添加自定义白名单路径
            </p>
          )}
        </div>
      </div>

      {/* Audit Logs */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
        <h3 className="mb-4 flex items-center gap-2 font-semibold text-white">
          <History className="h-4 w-4 text-sky-400" />
          清理审计日志
        </h3>

        <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
          {logs.map((log) => {
            const modeBadge = formatCleanModeBadge(log.cleanMode, log.dryRun);
            const readableRules = log.ruleIds.map(formatRuleIdLabel).join("、");
            return (
              <div
                key={log.id}
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-emerald-400">
                      释放 {formatBytes(log.freedBytes)}（{log.deletedCount} 个文件）
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] ${modeBadge.className}`}
                    >
                      {modeBadge.label}
                    </span>
                  </div>
                  <span className="text-slate-500">{log.timestamp}</span>
                </div>
                <p className="mt-1.5 text-slate-300">
                  清理项目：{readableRules || "自定义清理"}
                  {log.skippedFiles.length > 0 && (
                    <span className="text-slate-500">
                      {" "}· 自动跳过受保护/占用项 {log.skippedFiles.length} 个
                    </span>
                  )}
                </p>
              </div>
            );
          })}
          {logs.length === 0 && (
            <p className="py-12 text-center text-xs text-slate-500">
              暂无清理记录
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
