import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRightLeft,
  Bot,
  FileWarning,
  Folder,
  FolderOpen,
  HardDrive,
  Power,
  Search,
  Square,
  Zap,
} from "lucide-react";
import { AiProgressPanel } from "../components/AiProgressPanel";
import {
  AiVerdictMetrics,
  DECISION_ACTION_META,
} from "../components/AiVerdictMetrics";
import {
  aiBatchScreenDirectories,
  aiInspectDirectory,
  analyzeDisk,
  cancelScan,
  getSystemSlimmingInfo,
  openInExplorer,
  pickFolderDialog,
  relaunchAdmin,
  setHibernation,
} from "../services/tauri";
import type {
  AiActionIntent,
  AiDirectoryScreenItem,
  AiDirectoryVerdict,
  DiskAnalysisResult,
  SystemSlimmingInfo,
} from "../types/cleaner";
import { formatBytes, getRiskMeta, stripPathQuotes } from "../utils/format";

interface AnalyzerPageProps {
  onRefreshOverview?: () => Promise<void>;
  actionIntent?: AiActionIntent | null;
  onClearIntent?: () => void;
  onNavigateAction?: (intent: AiActionIntent) => void;
}

function isNonRootDrivePath(path: string): boolean {
  const trimmed = path.trim();
  return trimmed.length > 0 && !/^[a-zA-Z]:\\?$/.test(trimmed);
}

export function AnalyzerPage({
  onRefreshOverview,
  actionIntent,
  onClearIntent,
  onNavigateAction,
}: AnalyzerPageProps) {
  const [rootPath, setRootPath] = useState("C:\\");
  const [analyzingPath, setAnalyzingPath] = useState<string | null>(null);
  const [minMb, setMinMb] = useState(100);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DiskAnalysisResult | null>(null);
  const [history, setHistory] = useState<DiskAnalysisResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [slimming, setSlimming] = useState<SystemSlimmingInfo | null>(null);
  const [togglingHiber, setTogglingHiber] = useState(false);
  const [inspectingPath, setInspectingPath] = useState<string | null>(null);
  const [aiVerdict, setAiVerdict] = useState<AiDirectoryVerdict | null>(null);
  const [batchScreening, setBatchScreening] = useState(false);
  const [screenMap, setScreenMap] = useState<
    Record<string, AiDirectoryScreenItem>
  >({});
  const [intentBanner, setIntentBanner] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (actionIntent) {
      setIntentBanner(`AI 联动：「${actionIntent.title}」— ${actionIntent.reason}`);
      if (actionIntent.targetPath) {
        runAnalyze(actionIntent.targetPath, false);
      }
      onClearIntent?.();
    }
  }, [actionIntent?.nonce]);

  const handleAiInspect = async (dirPath: string) => {
    setInspectingPath(dirPath);
    setError(null);
    try {
      const v = await aiInspectDirectory(dirPath);
      setAiVerdict(v);
    } catch (err) {
      setError(String(err));
    } finally {
      setInspectingPath(null);
    }
  };

  const handleBatchScreen = async () => {
    if (!result || result.directories.length === 0) return;
    setBatchScreening(true);
    setError(null);
    try {
      const paths = result.directories.slice(0, 8).map((d) => d.path);
      const items = await aiBatchScreenDirectories(paths);
      const next: Record<string, AiDirectoryScreenItem> = {};
      for (const item of items) {
        next[item.path] = item;
      }
      setScreenMap(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setBatchScreening(false);
    }
  };

  useEffect(() => {
    getSystemSlimmingInfo().then(setSlimming).catch(() => {});
  }, []);

  const handleToggleHibernation = async () => {
    if (!slimming) return;
    setTogglingHiber(true);
    setError(null);
    try {
      const updated = await setHibernation(!slimming.hibernationEnabled);
      setSlimming(updated);
      if (onRefreshOverview) await onRefreshOverview();
    } catch (err) {
      setError(String(err));
    } finally {
      setTogglingHiber(false);
    }
  };

  const runAnalyze = async (target: string, pushHistory = false) => {
    const cleanedTarget = stripPathQuotes(target);
    if (!cleanedTarget) return;
    if (loading) {
      cancelScan().catch(() => {});
    }
    const seq = ++requestSeqRef.current;
    const prevResult = result;
    setAnalyzingPath(cleanedTarget);
    setRootPath(cleanedTarget);
    setLoading(true);
    setError(null);
    try {
      const res = await analyzeDisk(cleanedTarget, minMb);
      if (seq !== requestSeqRef.current) return;
      if (
        pushHistory &&
        prevResult &&
        prevResult.rootPath.toLowerCase() !== cleanedTarget.toLowerCase()
      ) {
        setHistory((prev) => [...prev, prevResult]);
      }
      setResult(res);
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setError(String(err));
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setAnalyzingPath(null);
      }
    }
  };

  const handleCancelAnalyze = () => {
    requestSeqRef.current += 1;
    cancelScan().catch(() => {});
    setLoading(false);
    setAnalyzingPath(null);
  };

  const handleBack = () => {
    if (history.length === 0) return;
    if (loading) {
      requestSeqRef.current += 1;
      cancelScan().catch(() => {});
      setLoading(false);
      setAnalyzingPath(null);
    }
    const prevSnapshot = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    setRootPath(prevSnapshot.rootPath);
    setResult(prevSnapshot);
    setError(null);
  };

  const handleMigrateDir = (dirPath: string) => {
    if (!onNavigateAction || !isNonRootDrivePath(dirPath)) return;
    const folderName = dirPath.replace(/\\+$/, "").split("\\").pop() || dirPath;
    onNavigateAction({
      targetTab: "migrator",
      targetPath: dirPath,
      title: `无损搬家：${folderName}`,
      reason:
        "来自「空间分析与瘦身」确认后的目录，可直接无损迁移到其他盘并保留原路径软链接。",
      nonce: Date.now(),
    });
  };

  const canActOnCurrentRoot = isNonRootDrivePath(rootPath);

  return (
    <div className="space-y-6">
      {intentBanner && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200">
          <div className="min-w-0 flex-1 space-y-1">
            <p>{intentBanner}</p>
            <p className="text-[11px] text-sky-300/80">
              核对内部文件后，可直接点击下方目录右侧的「搬家」一键迁往其他盘，或点击「定位」在资源管理器中按需手动清理。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {canActOnCurrentRoot && onNavigateAction && (
              <button
                onClick={() => handleMigrateDir(rootPath)}
                className="inline-flex items-center gap-1 rounded-lg bg-violet-500/20 px-2.5 py-1 text-[11px] font-medium text-violet-200 ring-1 ring-violet-500/40 transition hover:bg-violet-500/30"
              >
                <ArrowRightLeft className="h-3 w-3" />
                搬家当前目录
              </button>
            )}
            {canActOnCurrentRoot && (
              <button
                onClick={() => openInExplorer(rootPath)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/30 bg-slate-900/60 px-2.5 py-1 text-[11px] text-sky-200 transition hover:bg-slate-800"
              >
                <FolderOpen className="h-3 w-3" />
                定位当前目录
              </button>
            )}
            <button
              onClick={() => setIntentBanner(null)}
              className="shrink-0 pl-1 text-sky-300/80 hover:text-white"
            >
              关闭
            </button>
          </div>
        </div>
      )}
      {/* System Slimming Panel (Hibernation & Pagefile) */}
      {slimming && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-white">
                <Power className="h-4 w-4 text-amber-400" />
                系统休眠文件
              </p>
              <p className="mt-1 text-xs text-slate-400">
                当前占用{" "}
                <strong className="text-amber-300">
                  {formatBytes(slimming.hiberfilSizeBytes)}
                </strong>
                （关闭后立即释放，但将停用休眠与快速启动）
              </p>
            </div>
            {slimming.isAdmin ? (
              <button
                onClick={handleToggleHibernation}
                disabled={togglingHiber}
                className={`shrink-0 rounded-xl px-4 py-2 text-xs font-semibold transition ${
                  slimming.hibernationEnabled
                    ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40 hover:bg-amber-500/30"
                    : "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"
                }`}
              >
                {togglingHiber
                  ? "处理中..."
                  : slimming.hibernationEnabled
                    ? "关闭休眠释放空间"
                    : "重新开启休眠"}
              </button>
            ) : (
              <button
                onClick={() => relaunchAdmin()}
                className="shrink-0 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-300 hover:text-amber-300"
              >
                提权后切换
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-white">
                <Zap className="h-4 w-4 text-sky-400" />
                虚拟内存页面文件
              </p>
              <p className="mt-1 text-xs text-slate-400">
                当前占用{" "}
                <strong className="text-sky-300">
                  {formatBytes(slimming.pagefileSizeBytes)}
                </strong>
                （仅作体积展示；如需迁移请通过 Windows 高级系统设置调整）
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Disk Analyzer Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          {history.length > 0 && (
            <button
              onClick={handleBack}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回上级
            </button>
          )}
          <div className="flex min-w-64 flex-1 items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2">
            <HardDrive className="h-4 w-4 shrink-0 text-slate-400" />
            <input
              value={rootPath}
              onChange={(e) => setRootPath(stripPathQuotes(e.target.value))}
              className="w-full bg-transparent text-sm text-white outline-none"
              placeholder="输入分析目录，例如 C:\"
            />
            <button
              type="button"
              onClick={async () => {
                const picked = await pickFolderDialog(
                  rootPath || "C:\\",
                  "选择要分析空间占用的目录"
                );
                if (picked) {
                  setRootPath(picked);
                  runAnalyze(picked, true);
                }
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700 hover:text-sky-300"
              title="浏览选择要分析的文件夹"
            >
              <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
              浏览
            </button>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            大文件阈值(MB)
            <input
              type="number"
              min={10}
              value={minMb}
              onChange={(e) => setMinMb(Number(e.target.value) || 50)}
              className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-center text-white outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canActOnCurrentRoot && onNavigateAction && (
            <button
              onClick={() => handleMigrateDir(rootPath)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-500/15 px-3.5 py-2.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
              title="将当前目录一键带入「C 盘无损搬家」"
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              搬家当前目录
            </button>
          )}
          {canActOnCurrentRoot && (
            <button
              onClick={() => openInExplorer(rootPath)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              title="在资源管理器中打开当前目录"
            >
              <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
              定位
            </button>
          )}
          {loading ? (
            <button
              onClick={handleCancelAnalyze}
              className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-5 py-2.5 text-sm font-semibold text-rose-200 transition hover:bg-rose-500/25"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              停止分析
            </button>
          ) : (
            <button
              onClick={() => runAnalyze(rootPath, false)}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400"
            >
              <Search className="h-4 w-4" />
              分析空间占用
            </button>
          )}
        </div>
      </div>

      {loading && (
        <AiProgressPanel
          title={`正在多线程分析 ${analyzingPath ?? rootPath} 的空间占用...`}
          accent="sky"
          stages={[
            `并行遍历 ${analyzingPath ?? rootPath} 下的目录树`,
            "聚合各子目录真实体积与文件数量",
            `筛选 ≥ ${minMb} MB 的大文件并生成排行榜`,
          ]}
        />
      )}

      {batchScreening && (
        <AiProgressPanel
          title="智能决策模型正在并发快筛前 8 个目录..."
          accent="violet"
          stages={[
            "提取各目录脱敏路径与后缀元数据",
            "智能决策模型并发评估安全概率与风险分",
            "结合内置安全守卫生成风险标识",
          ]}
        />
      )}

      {inspectingPath && (
        <AiProgressPanel
          title={`双模型正在深度鉴定 ${inspectingPath}...`}
          accent="violet"
          stages={[
            "提取目录脱敏结构与样本文件名",
            "智能决策模型打分 + 通用大模型生成深度解读",
          ]}
        />
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          {error}
        </div>
      )}

      {aiVerdict && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-500/10 p-4 text-xs text-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Bot className="h-4 w-4 text-violet-300" />
              <span className="font-semibold text-white">
                AI 鉴定：{aiVerdict.appOwner}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] ${getRiskMeta(aiVerdict.riskLevel).className}`}
              >
                {getRiskMeta(aiVerdict.riskLevel).label}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] ${DECISION_ACTION_META[aiVerdict.action].cls}`}
              >
                {DECISION_ACTION_META[aiVerdict.action].text}
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                {aiVerdict.path}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {aiVerdict.action !== "keep" &&
                isNonRootDrivePath(aiVerdict.path) &&
                onNavigateAction && (
                  <button
                    onClick={() => handleMigrateDir(aiVerdict.path)}
                    className="inline-flex items-center gap-1 rounded-lg bg-violet-500/20 px-2.5 py-1 text-[11px] font-medium text-violet-200 ring-1 ring-violet-500/40 transition hover:bg-violet-500/30"
                  >
                    <ArrowRightLeft className="h-3 w-3" />
                    搬家此目录
                  </button>
                )}
              <button
                onClick={() => openInExplorer(aiVerdict.path)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/70 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                title="在资源管理器中打开此目录"
              >
                <FolderOpen className="h-3 w-3 text-sky-400" />
                定位
              </button>
              <button
                onClick={() => setAiVerdict(null)}
                className="pl-1 text-slate-400 hover:text-white"
              >
                关闭
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-100">
            {aiVerdict.summary}
          </p>
          <div className="mt-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-100/95">
            <span className="font-semibold text-amber-300">影响与注意事项：</span>
            {aiVerdict.sideEffects}
          </div>
          {aiVerdict.safetyOverrideNote && (
            <p className="mt-1 text-rose-300">{aiVerdict.safetyOverrideNote}</p>
          )}
          <AiVerdictMetrics verdict={aiVerdict} />
        </div>
      )}

      {result && (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Directory Breakdown */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-white">
                目录体积排行（可点击下钻）
              </h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleBatchScreen}
                  disabled={batchScreening || result.directories.length === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-violet-500/20 px-2.5 py-1 text-[11px] font-medium text-violet-300 hover:bg-violet-500/30 disabled:opacity-40"
                  title="用智能决策模型并发快筛前 8 个目录的安全风险"
                >
                  <Bot className="h-3.5 w-3.5" />
                  {batchScreening ? "快筛中..." : "智能快筛前 8 目录"}
                </button>
                <span className="text-xs text-slate-400">
                  当前扫描：{formatBytes(result.totalScannedBytes)}
                </span>
              </div>
            </div>
            <div className="space-y-3">
              {result.directories.slice(0, 15).map((dir) => {
                const pct =
                  result.totalScannedBytes > 0
                    ? (dir.sizeBytes / result.totalScannedBytes) * 100
                    : 0;
                const screened = screenMap[dir.path];
                return (
                  <div
                    key={dir.path}
                    onClick={() => runAnalyze(dir.path, true)}
                    className="cursor-pointer rounded-xl border border-slate-800/80 bg-slate-950/60 p-3 transition hover:border-sky-500/40"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
                      <span className="flex flex-wrap items-center gap-2 font-medium text-slate-200">
                        <Folder className="h-4 w-4 shrink-0 text-sky-400" />
                        {dir.name}
                        {screened && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] ${getRiskMeta(screened.riskLevel).className}`}
                          >
                            {screened.shortTag}
                            {screened.safeProbability !== null &&
                              ` ${(screened.safeProbability * 100).toFixed(0)}%`}
                          </span>
                        )}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono text-xs text-slate-300">
                          {formatBytes(dir.sizeBytes)} ({pct.toFixed(1)}%)
                        </span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAiInspect(dir.path);
                          }}
                          disabled={inspectingPath === dir.path}
                          className="inline-flex items-center gap-1 rounded-md bg-violet-500/20 px-2 py-0.5 text-[11px] text-violet-300 hover:bg-violet-500/30"
                          title="使用双模型深度鉴定该目录归属与清理风险"
                        >
                          <Bot className="h-3 w-3" />
                          {inspectingPath === dir.path ? "鉴定中" : "深度鉴定"}
                        </button>
                        {onNavigateAction && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleMigrateDir(dir.path);
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-indigo-500/20 px-2 py-0.5 text-[11px] text-indigo-300 hover:bg-indigo-500/30"
                            title="将该目录一键带入「C 盘无损搬家」"
                          >
                            <ArrowRightLeft className="h-3 w-3" />
                            搬家
                          </button>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openInExplorer(dir.path);
                          }}
                          className="inline-flex items-center rounded-md border border-slate-700/80 bg-slate-900/70 p-1 text-sky-400 hover:bg-slate-800 hover:text-sky-300"
                          title="在资源管理器中打开该目录，核对后可按需手动清理"
                        >
                          <FolderOpen className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full bg-sky-400"
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {result.directories.length === 0 && (
                <p className="py-8 text-center text-xs text-slate-500">
                  当前目录下无子文件夹
                </p>
              )}
            </div>
          </div>

          {/* Top Large Files */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-semibold text-white">
                <FileWarning className="h-4 w-4 text-amber-400" />
                大文件排行 (≥ {minMb} MB)
              </h3>
              <span className="text-xs text-slate-400">
                共 {result.largeFiles.length} 个
              </span>
            </div>
            <div className="max-h-[480px] space-y-2 overflow-y-auto pr-1">
              {result.largeFiles.map((file) => (
                <div
                  key={file.path}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-slate-950/60 px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-200">
                      {file.name}
                    </p>
                    <p
                      className="truncate font-mono text-[11px] text-slate-500"
                      title={file.path}
                    >
                      {file.path}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <span className="font-semibold text-amber-300">
                      {formatBytes(file.sizeBytes)}
                    </span>
                    <button
                      onClick={() => openInExplorer(file.path)}
                      className="rounded-lg p-1.5 text-sky-400 hover:bg-slate-800"
                      title="在资源管理器中定位"
                    >
                      <FolderOpen className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
              {result.largeFiles.length === 0 && (
                <p className="py-8 text-center text-xs text-slate-500">
                  未发现超过 {minMb} MB 的大文件
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
