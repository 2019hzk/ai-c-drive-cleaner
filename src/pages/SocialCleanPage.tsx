import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  MessageSquare,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  cleanSocialItems,
  openInExplorer,
  pickFolderDialog,
  scanSocialApps,
} from "../services/tauri";
import type {
  AiActionIntent,
  CleanExecutionResult,
  SocialScanResult,
} from "../types/cleaner";
import { AiProgressPanel } from "../components/AiProgressPanel";
import {
  CleanModeSelector,
  getCleanActionMeta,
  type CleanExecutionMode,
} from "../components/CleanModeSelector";
import { formatBytes, stripPathQuotes } from "../utils/format";

interface SocialCleanPageProps {
  onRefreshOverview: () => Promise<void>;
  actionIntent?: AiActionIntent | null;
  onClearIntent?: () => void;
}

const AGE_PRESETS = [
  { days: 0, label: "全部时间" },
  { days: 30, label: "30 天前" },
  { days: 90, label: "90 天前（推荐）" },
  { days: 180, label: "180 天前" },
];

export function SocialCleanPage({
  onRefreshOverview,
  actionIntent,
  onClearIntent,
}: SocialCleanPageProps) {
  const [olderThanDays, setOlderThanDays] = useState(0);
  const [customPath, setCustomPath] = useState("");
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [result, setResult] = useState<SocialScanResult | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [cleanMode, setCleanMode] = useState<CleanExecutionMode>("recycle_bin");
  const [lastClean, setLastClean] = useState<CleanExecutionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intentBanner, setIntentBanner] = useState<string | null>(null);

  const handleScan = async (
    days = olderThanDays,
    intent?: AiActionIntent | null
  ) => {
    setOlderThanDays(days);
    setScanning(true);
    setError(null);
    setLastClean(null);
    try {
      const res = await scanSocialApps(days, customPath);
      setResult(res);
      const defaults = new Set<string>();
      if (intent) {
        const text = `${intent.title} ${intent.reason} ${intent.targetPath ?? ""}`.toLowerCase();
        const targetNorm = intent.targetPath?.toLowerCase().replace(/\//g, "\\") ?? "";
        for (const item of res.items) {
          const itemPath = item.rootPath.toLowerCase().replace(/\//g, "\\");
          const pathMatch =
            targetNorm.length > 0 &&
            (itemPath.includes(targetNorm) || targetNorm.includes(itemPath));
          const appMatch =
            (text.includes("qq") && item.appName.toLowerCase().includes("qq")) ||
            (text.includes("微信") && item.appName.includes("微信")) ||
            (text.includes("钉钉") && item.appName.includes("钉钉"));
          const typeMatch =
            (text.includes("缓存") || text.includes("临时") || text.includes("日志")) &&
            item.dataType === "cache";
          if (pathMatch || (appMatch && (typeMatch || !text.includes("仅")))) {
            defaults.add(item.id);
          }
        }
        setIntentBanner(
          `已按 AI 方案「${intent.title}」自动扫描并预选 ${defaults.size} 项（已自动避开聊天记录数据库）`
        );
      } else {
        for (const item of res.items) {
          if (item.dataType === "cache" || item.dataType === "video") {
            defaults.add(item.id);
          }
        }
      }
      setSelectedIds(defaults);
    } catch (err) {
      setError(String(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (actionIntent) {
      handleScan(0, actionIntent);
      onClearIntent?.();
    }
  }, [actionIntent?.nonce]);

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedBytes = useMemo(() => {
    if (!result) return 0;
    return result.items
      .filter((i) => selectedIds.has(i.id))
      .reduce((acc, i) => acc + i.totalSizeBytes, 0);
  }, [result, selectedIds]);

  const actionMeta = getCleanActionMeta(cleanMode);

  const handleClean = async () => {
    if (selectedIds.size === 0) return;
    setCleaning(true);
    setError(null);
    try {
      const res = await cleanSocialItems(
        Array.from(selectedIds),
        actionMeta.dryRun,
        actionMeta.forcePermanent
      );
      setLastClean(res);
      if (!actionMeta.dryRun) {
        await onRefreshOverview();
        await handleScan(olderThanDays);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="space-y-6">
      {intentBanner && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <span>{intentBanner}</span>
          <button
            onClick={() => setIntentBanner(null)}
            className="shrink-0 text-emerald-300/80 hover:text-white"
          >
            关闭
          </button>
        </div>
      )}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-white">
              <MessageSquare className="h-5 w-5 text-emerald-400" />
              微信 / QQ / 钉钉 专清
            </h2>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              自动识别账号目录，仅扫描视频/图片/缓存/接收文件，绝不触碰聊天记录数据库（.db）
            </p>
          </div>

          <button
            onClick={() => handleScan(olderThanDays)}
            disabled={scanning || cleaning}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            <Search className="h-4 w-4" />
            {scanning ? "正在深度扫描..." : "扫描社交软件缓存"}
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400">时间筛选：</span>
          {AGE_PRESETS.map((preset) => (
            <button
              key={preset.days}
              onClick={() => {
                setOlderThanDays(preset.days);
                if (result) handleScan(preset.days);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                olderThanDays === preset.days
                  ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                  : "bg-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-400">自定义目录（可选）：</span>
          <input
            value={customPath}
            onChange={(e) => setCustomPath(stripPathQuotes(e.target.value))}
            placeholder="若微信/QQ数据目录不在默认位置，可浏览选择或粘贴 WeChat Files / Tencent Files 路径"
            className="min-w-72 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white outline-none focus:border-emerald-500"
          />
          <button
            type="button"
            onClick={async () => {
              const picked = await pickFolderDialog(
                customPath || "C:\\Users",
                "选择微信或 QQ 自定义数据文件夹"
              );
              if (picked) setCustomPath(picked);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:border-emerald-500/40 hover:text-emerald-300"
          >
            <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
            浏览
          </button>
        </div>

        {result && result.detectedRoots.length > 0 && (
          <p className="mt-2 font-mono text-[11px] text-slate-500">
            已检测目录：{result.detectedRoots.join("  |  ")}
          </p>
        )}
      </div>

      {scanning && (
        <AiProgressPanel
          title="正在扫描微信 / QQ / 钉钉媒体与缓存文件..."
          accent="emerald"
          stages={[
            "定位本机微信 / QQNT / 钉钉数据目录",
            "按视频、图片、文件与缓存分类统计（自动跳过聊天记录数据库）",
          ]}
        />
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {lastClean && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
            {lastClean.dryRun ? "模拟试跑完成（未删除文件）" : "专清完成"}
          </div>
          <p className="mt-1 text-emerald-200">
            {lastClean.dryRun ? "预计释放" : "已释放"}{" "}
            <strong className="text-white">
              {formatBytes(lastClean.freedBytes)}
            </strong>
            （{lastClean.deletedCount} 个文件）
          </p>
        </div>
      )}

      {result && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4">
            <div className="flex flex-wrap items-center gap-5 text-sm">
              <span>
                发现可清理{" "}
                <strong className="text-white">
                  {formatBytes(result.totalSizeBytes)}
                </strong>
                ，已选{" "}
                <strong className="text-emerald-400">
                  {formatBytes(selectedBytes)}
                </strong>
              </span>
              <CleanModeSelector mode={cleanMode} onChange={setCleanMode} />
            </div>

            <button
              onClick={handleClean}
              disabled={cleaning || selectedIds.size === 0}
              className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition disabled:opacity-40 ${actionMeta.buttonClass}`}
            >
              <Trash2 className="h-4 w-4" />
              {cleaning ? "正在执行..." : actionMeta.label}
            </button>
          </div>

          {result.items.length > 0 ? (
            <div className="space-y-3">
              {result.items.map((item) => {
                const expanded = expandedId === item.id;
                return (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-slate-800 bg-slate-900/60 px-5 py-4"
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(item.id)}
                          onChange={() => toggle(item.id)}
                          className="mt-1 h-4 w-4 accent-emerald-500"
                        />
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-300">
                              {item.appName}
                            </span>
                            <span className="font-medium text-white">
                              {item.label}
                            </span>
                            <span className="text-xs text-slate-400">
                              账号：{item.accountName}
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-[11px] text-slate-500">
                            {item.rootPath}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <p className="text-sm font-semibold text-white">
                            {formatBytes(item.totalSizeBytes)}
                          </p>
                          <p className="text-xs text-slate-400">
                            {item.fileCount} 个文件
                          </p>
                        </div>
                        {item.sampleFiles.length > 0 && (
                          <button
                            onClick={() =>
                              setExpandedId(expanded ? null : item.id)
                            }
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                          >
                            {expanded ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div className="mt-3 max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs">
                        {item.sampleFiles.map((f) => (
                          <div
                            key={f.path}
                            className="flex items-center justify-between gap-3 rounded px-2 py-1 hover:bg-slate-900"
                          >
                            <span className="truncate font-mono text-slate-300">
                              {f.path}
                            </span>
                            <div className="flex shrink-0 items-center gap-3">
                              <span className="text-slate-400">
                                {formatBytes(f.sizeBytes)}
                              </span>
                              <button
                                onClick={() => openInExplorer(f.path)}
                                className="text-sky-400 hover:text-sky-300"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-800 py-14 text-center text-sm text-slate-400">
              {result.detectedRoots.length === 0
                ? "未在当前机器检测到默认微信/QQ/钉钉数据目录"
                : `在当前筛选条件（${olderThanDays > 0 ? `${olderThanDays} 天前` : "全部时间"}）下未发现可清理文件`}
            </div>
          )}
        </>
      )}
    </div>
  );
}
