import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
} from "lucide-react";
import {
  CleanModeSelector,
  getCleanActionMeta,
  type CleanExecutionMode,
} from "../components/CleanModeSelector";
import { DiskGauge } from "../components/DiskGauge";
import {
  cancelScan,
  executeCleanup,
  getScanGroupFiles,
  onScanProgress,
  openInExplorer,
  relaunchAdmin,
  startScan,
} from "../services/tauri";
import type {
  AiActionIntent,
  CleanExecutionResult,
  DiskOverview,
  ScanCategoryResult,
  ScanProgressEvent,
  ScannedFile,
} from "../types/cleaner";
import { formatBytes, getRiskMeta } from "../utils/format";

interface CleanerPageProps {
  overview: DiskOverview | null;
  onRefreshOverview: () => Promise<void>;
  actionIntent?: AiActionIntent | null;
  onClearIntent?: () => void;
  resetNonce?: number;
}

function matchRuleIdsFromIntent(intent: AiActionIntent): Set<string> {
  const text = `${intent.title} ${intent.reason} ${intent.targetPath ?? ""}`.toLowerCase();
  const matched = new Set<string>();
  if (text.includes("用户临时") || text.includes("%temp%") || (text.includes("临时") && !text.includes("windows 临时"))) {
    matched.add("user_temp");
  }
  if (text.includes("windows 临时") || text.includes("windows\\temp") || text.includes("系统临时") || text.includes("临时文件")) {
    matched.add("windows_temp");
  }
  if (text.includes("回收站")) matched.add("recycle_bin");
  if (text.includes("edge") || text.includes("浏览器")) matched.add("edge_cache");
  if (text.includes("chrome") || text.includes("浏览器")) matched.add("chrome_cache");
  if (text.includes("错误报告") || text.includes("wer")) matched.add("windows_wer");
  if (text.includes("npm") || text.includes("pnpm") || text.includes("开发缓存")) matched.add("npm_cache");
  if (text.includes("pip") || text.includes("python") || text.includes("开发缓存")) matched.add("pip_cache");
  if (text.includes("huggingface") || text.includes("模型缓存")) matched.add("huggingface_cache");
  if (text.includes("ollama")) matched.add("ollama_models");
  if (text.includes("cargo") || text.includes("rust") || text.includes("开发缓存")) matched.add("cargo_cache");
  if (text.includes("gradle") || text.includes("开发缓存")) matched.add("gradle_cache");
  if (text.includes("maven") || text.includes(".m2")) matched.add("maven_cache");
  if (text.includes("vscode") || text.includes("cursor") || text.includes("编辑器")) matched.add("ide_cache");
  if (text.includes("更新") || text.includes("update") || text.includes("softwaredistribution")) {
    matched.add("windows_update_cache");
  }
  if (text.includes("传递优化") || text.includes("delivery")) matched.add("delivery_optimization");
  if (text.includes("缩略图") || text.includes("thumb")) matched.add("thumb_cache");
  if (text.includes("蓝屏") || text.includes("minidump")) matched.add("minidump");
  if (text.includes("winsxs") || text.includes("dism")) matched.add("dism_winsxs");
  return matched;
}

const AGE_FILTERS = [
  { days: 0, label: "全部文件" },
  { days: 7, label: "7 天前（推荐）" },
  { days: 30, label: "30 天前" },
];

export function CleanerPage({
  overview,
  onRefreshOverview,
  actionIntent,
  onClearIntent,
  resetNonce,
}: CleanerPageProps) {
  const [results, setResults] = useState<ScanCategoryResult[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [excludedGroups, setExcludedGroups] = useState<
    Record<string, string[]>
  >({});
  const [olderThanDays, setOlderThanDays] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [groupSearch, setGroupSearch] = useState<Record<string, string>>({});
  const [visibleGroupLimit, setVisibleGroupLimit] = useState<
    Record<string, number>
  >({});
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [groupFilesCache, setGroupFilesCache] = useState<
    Record<string, ScannedFile[]>
  >({});
  const [loadingGroupKey, setLoadingGroupKey] = useState<string | null>(null);
  const [collapsedGroupSections, setCollapsedGroupSections] = useState<
    Record<string, boolean>
  >({});
  const [copiedGroupKey, setCopiedGroupKey] = useState<string | null>(null);

  const handleCopyGroupName = (gKey: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedGroupKey(gKey);
    setTimeout(() => {
      setCopiedGroupKey((cur) => (cur === gKey ? null : cur));
    }, 1500);
  };
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [progress, setProgress] = useState<ScanProgressEvent | null>(null);
  const [cleanMode, setCleanMode] = useState<CleanExecutionMode>("recycle_bin");
  const [lastResult, setLastResult] = useState<CleanExecutionResult | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    onScanProgress((evt) => setProgress(evt)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const [intentBanner, setIntentBanner] = useState<string | null>(null);
  const [focusedRuleIds, setFocusedRuleIds] = useState<string[] | null>(null);

  const handleScan = async (
    intent?: AiActionIntent | null,
    daysOverride?: number,
    onlyRuleIdsOverride?: string[] | null
  ) => {
    const activeDays = daysOverride ?? olderThanDays;
    if (daysOverride !== undefined) setOlderThanDays(daysOverride);

    let targetRuleIds: string[] | undefined;
    if (onlyRuleIdsOverride !== undefined) {
      targetRuleIds =
        onlyRuleIdsOverride && onlyRuleIdsOverride.length > 0
          ? onlyRuleIdsOverride
          : undefined;
      setFocusedRuleIds(targetRuleIds ?? null);
    } else if (intent) {
      const matched = Array.from(matchRuleIdsFromIntent(intent));
      targetRuleIds = matched.length > 0 ? matched : undefined;
      setFocusedRuleIds(targetRuleIds ?? null);
    } else {
      targetRuleIds = focusedRuleIds ?? undefined;
    }

    setErrorMsg(null);
    setLastResult(null);
    setScanning(true);
    setProgress(null);
    setExcludedGroups({});
    setGroupFilesCache({});
    setExpandedGroupKey(null);
    setVisibleGroupLimit({});
    try {
      const scanRes = await startScan(activeDays, targetRuleIds);
      setResults(scanRes);
      const defaults = new Set<string>();
      const intentMatched = targetRuleIds ? new Set(targetRuleIds) : null;

      for (const item of scanRes) {
        if (!item.accessible) continue;
        if (intentMatched && intentMatched.size > 0) {
          if (intentMatched.has(item.rule.id)) {
            defaults.add(item.rule.id);
          }
        } else if (item.rule.defaultSelected && item.totalSizeBytes > 0) {
          defaults.add(item.rule.id);
        }
      }
      setSelectedIds(defaults);

      // In focused single-rule mode, auto-expand its source groups for immediate inspection
      if (
        targetRuleIds &&
        scanRes.length === 1 &&
        scanRes[0].accessible &&
        (scanRes[0].groups?.length ?? 0) > 0
      ) {
        setExpandedId(scanRes[0].rule.id);
      }

      if (intent) {
        setIntentBanner(
          `AI 专注模式：已定向扫描「${intent.title}」并预选 ${defaults.size} 项，核对后直接点右侧执行即可`
        );
      }
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (actionIntent) {
      handleScan(actionIntent);
      onClearIntent?.();
    }
  }, [actionIntent?.nonce]);

  useEffect(() => {
    if (resetNonce && !actionIntent) {
      setFocusedRuleIds(null);
      setIntentBanner(null);
    }
  }, [resetNonce]);

  const handleCancel = async () => {
    await cancelScan();
    setScanning(false);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleExpandGroup = async (ruleId: string, groupId: string) => {
    const key = `${ruleId}::${groupId}`;
    if (expandedGroupKey === key) {
      setExpandedGroupKey(null);
      return;
    }
    setExpandedGroupKey(key);
    if (groupFilesCache[key]) return;
    setLoadingGroupKey(key);
    try {
      const files = await getScanGroupFiles(ruleId, groupId, 30);
      setGroupFilesCache((prev) => ({ ...prev, [key]: files }));
    } catch {
      setGroupFilesCache((prev) => ({ ...prev, [key]: [] }));
    } finally {
      setLoadingGroupKey(null);
    }
  };

  const toggleGroup = (item: ScanCategoryResult, groupId: string) => {
    const ruleId = item.rule.id;
    const allGroupIds = (item.groups ?? []).map((g) => g.id);
    const currentExcluded = new Set(excludedGroups[ruleId] ?? []);
    if (currentExcluded.has(groupId)) {
      currentExcluded.delete(groupId);
    } else {
      currentExcluded.add(groupId);
    }
    const nextExcluded = Array.from(currentExcluded);
    setExcludedGroups((prev) => ({ ...prev, [ruleId]: nextExcluded }));

    // Sync parent rule checkbox: if all groups unchecked -> uncheck rule; if any checked -> check rule
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (nextExcluded.length >= allGroupIds.length) {
        next.delete(ruleId);
      } else {
        next.add(ruleId);
      }
      return next;
    });
  };

  const setAllGroups = (item: ScanCategoryResult, selectAll: boolean) => {
    const ruleId = item.rule.id;
    const allGroupIds = (item.groups ?? []).map((g) => g.id);
    setExcludedGroups((prev) => ({
      ...prev,
      [ruleId]: selectAll ? [] : allGroupIds,
    }));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (selectAll) next.add(ruleId);
      else next.delete(ruleId);
      return next;
    });
  };

  const getRuleSelectedStats = (item: ScanCategoryResult) => {
    const groups = item.groups ?? [];
    const excluded = new Set(excludedGroups[item.rule.id] ?? []);
    if (groups.length === 0 || excluded.size === 0) {
      return { bytes: item.totalSizeBytes, files: item.fileCount };
    }
    let bytes = 0;
    let files = 0;
    for (const g of groups) {
      if (!excluded.has(g.id)) {
        bytes += g.sizeBytes;
        files += g.fileCount;
      }
    }
    return { bytes, files };
  };

  const selectedSummary = useMemo(() => {
    let bytes = 0;
    let files = 0;
    for (const item of results) {
      if (selectedIds.has(item.rule.id)) {
        const st = getRuleSelectedStats(item);
        bytes += st.bytes;
        files += st.files;
      }
    }
    return { bytes, files };
  }, [results, selectedIds, excludedGroups]);

  const groupedResults = useMemo(() => {
    const map = new Map<string, ScanCategoryResult[]>();
    for (const item of results) {
      const list = map.get(item.rule.category) ?? [];
      list.push(item);
      map.set(item.rule.category, list);
    }
    return Array.from(map.entries());
  }, [results]);

  const actionMeta = getCleanActionMeta(cleanMode);

  const handleClean = async () => {
    if (selectedIds.size === 0) return;
    setErrorMsg(null);
    setCleaning(true);
    try {
      const res = await executeCleanup(
        Array.from(selectedIds),
        actionMeta.dryRun,
        actionMeta.forcePermanent,
        excludedGroups
      );
      setLastResult(res);
      if (!actionMeta.dryRun) {
        await onRefreshOverview();
        await handleScan();
      }
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Overview Banner */}
      {intentBanner && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200">
          <span>{intentBanner}</span>
          <button
            onClick={() => setIntentBanner(null)}
            className="shrink-0 text-sky-300/80 hover:text-white"
          >
            关闭
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        {overview ? (
          <DiskGauge
            usagePercent={overview.usagePercent}
            usedBytes={overview.usedBytes}
            totalBytes={overview.totalBytes}
            availableBytes={overview.availableBytes}
          />
        ) : (
          <div className="text-sm text-slate-400">正在读取 C 盘空间信息...</div>
        )}

        <div className="flex flex-col items-end gap-3">
          <div className="flex flex-wrap items-center justify-end gap-3">
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1">
              {AGE_FILTERS.map((f) => (
                <button
                  key={f.days}
                  type="button"
                  disabled={scanning || cleaning}
                  onClick={() => {
                    if (results.length > 0) {
                      handleScan(null, f.days);
                    } else {
                      setOlderThanDays(f.days);
                    }
                  }}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                    olderThanDays === f.days
                      ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                      : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            {scanning ? (
              <button
                onClick={handleCancel}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-500/20 px-5 py-3 text-sm font-medium text-rose-300 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
              >
                <Square className="h-4 w-4" />
                停止扫描
              </button>
            ) : (
              <button
                onClick={() => {
                  setIntentBanner(null);
                  handleScan(null, undefined, []);
                }}
                disabled={cleaning}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-6 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-sky-500/20 transition hover:bg-sky-400 disabled:opacity-50"
              >
                <Play className="h-4 w-4 fill-current" />
                {results.length > 0 ? "重新扫描 C 盘" : "开始安全扫描"}
              </button>
            )}
          </div>
          <p className="flex items-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            只读扫描，绝不自动删除任何文件；内置系统核心目录保护
          </p>
        </div>
      </div>

      {/* Progress Bar */}
      {scanning && progress && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4">
          <div className="mb-2 flex items-center justify-between text-xs text-sky-200">
            <span className="flex items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              正在扫描：{progress.currentRuleName} ({progress.completedRules}/
              {progress.totalRules})
            </span>
            <span>已发现可清理：{formatBytes(progress.accumulatedBytes)}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-sky-400 transition-all duration-300"
              style={{
                width: `${
                  progress.totalRules > 0
                    ? Math.round(
                        (progress.completedRules / progress.totalRules) * 100
                      )
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Error Message */}
      {errorMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Execution Result Banner */}
      {lastResult && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="h-5 w-5 text-emerald-400" />
              {lastResult.dryRun ? "模拟试跑完成（未删除任何文件）" : "清理完成"}
            </div>
            <span className="text-xs text-emerald-300/80">
              {lastResult.timestamp}
            </span>
          </div>
          <p className="mt-1 text-emerald-200/90">
            {lastResult.dryRun ? "预计可释放" : "已成功释放"}{" "}
            <strong className="text-white">
              {formatBytes(lastResult.freedBytes)}
            </strong>{" "}
            （共 {lastResult.deletedCount} 个文件
            {lastResult.skippedFiles.length > 0
              ? `，跳过 ${lastResult.skippedFiles.length} 个占用或受保护项`
              : ""}
            ）
          </p>
        </div>
      )}

      {/* Action Footer Bar when results exist */}
      {results.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4">
          <div className="flex flex-wrap items-center gap-5 text-sm">
            <span>
              已选 <strong className="text-sky-400">{selectedIds.size}</strong>{" "}
              项，共{" "}
              <strong className="text-white">
                {formatBytes(selectedSummary.bytes)}
              </strong>{" "}
              ({selectedSummary.files} 个文件)
            </span>

            <CleanModeSelector mode={cleanMode} onChange={setCleanMode} />
          </div>

          <button
            onClick={handleClean}
            disabled={cleaning || selectedIds.size === 0}
            className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${actionMeta.buttonClass}`}
          >
            <Trash2 className="h-4 w-4" />
            {cleaning ? "正在执行..." : actionMeta.label}
          </button>
        </div>
      )}

      {/* Categorized Rules List */}
      {groupedResults.length > 0 ? (
        <div className="space-y-5">
          {groupedResults.map(([category, items]) => (
            <div
              key={category}
              className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60"
            >
              <div className="border-b border-slate-800 bg-slate-900 px-5 py-3 text-xs font-semibold tracking-wider text-slate-400 uppercase">
                {category}
              </div>
              <div className="divide-y divide-slate-800/70">
                {items.map((item) => {
                  const risk = getRiskMeta(item.rule.riskLevel);
                  const isExpanded = expandedId === item.rule.id;
                  const isChecked = selectedIds.has(item.rule.id);

                  return (
                    <div key={item.rule.id} className="px-5 py-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            disabled={!item.accessible}
                            checked={isChecked}
                            onChange={() => toggleSelect(item.rule.id)}
                            className="mt-1 h-4 w-4 rounded border-slate-600 bg-slate-800 accent-sky-500 disabled:opacity-40"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-white">
                                {item.rule.name}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${risk.className}`}
                              >
                                {risk.label}
                              </span>
                              {item.rule.requiresAdmin && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                                  <Lock className="h-3 w-3" />
                                  需管理员
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-xs text-slate-400">
                              {item.rule.description}
                            </p>
                            {item.note && (
                              <p className="mt-1 text-xs text-amber-300/90">
                                {item.note}
                                {!item.accessible &&
                                  item.rule.requiresAdmin && (
                                    <button
                                      onClick={() => relaunchAdmin()}
                                      className="ml-2 underline hover:text-amber-200"
                                    >
                                      以管理员身份重启
                                    </button>
                                  )}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-4">
                          <div className="text-right">
                            {(() => {
                              const st = getRuleSelectedStats(item);
                              const partial =
                                (excludedGroups[item.rule.id]?.length ?? 0) > 0 &&
                                isChecked;
                              return (
                                <>
                                  <p className="text-sm font-semibold text-white">
                                    {formatBytes(partial ? st.bytes : item.totalSizeBytes)}
                                    {partial && (
                                      <span className="ml-1 text-[11px] font-normal text-sky-400">
                                        / {formatBytes(item.totalSizeBytes)}
                                      </span>
                                    )}
                                  </p>
                                  <p className="text-xs text-slate-400">
                                    {partial ? `${st.files} / ` : ""}
                                    {item.fileCount} 个文件
                                  </p>
                                </>
                              );
                            })()}
                          </div>
                          {(item.sampleFiles.length > 0 ||
                            (item.groups && item.groups.length > 0)) && (
                            <button
                              onClick={() =>
                                setExpandedId(isExpanded ? null : item.rule.id)
                              }
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                              title="展开按来源分组勾选与大文件预览"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Smart Source Groups + Sample Files Preview */}
                      {isExpanded &&
                        (item.sampleFiles.length > 0 ||
                          (item.groups && item.groups.length > 0)) && (
                          <div className="mt-3 space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                            {item.groups && item.groups.length > 0 && (() => {
                              const kw = (
                                groupSearch[item.rule.id] ?? ""
                              )
                                .trim()
                                .toLowerCase();
                              const filtered = kw
                                ? item.groups.filter((g) =>
                                    g.label.toLowerCase().includes(kw)
                                  )
                                : item.groups;
                              const limit =
                                visibleGroupLimit[item.rule.id] ?? 14;
                              const shown = filtered.slice(0, limit);
                              const remaining = filtered.slice(limit);
                              const remainingBytes = remaining.reduce(
                                (acc, g) => acc + g.sizeBytes,
                                0
                              );
                              const isSectionCollapsed =
                                !!collapsedGroupSections[item.rule.id];
                              return (
                                <div>
                                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCollapsedGroupSections((prev) => ({
                                          ...prev,
                                          [item.rule.id]: !isSectionCollapsed,
                                        }))
                                      }
                                      className="inline-flex items-center gap-1 font-medium text-sky-300 transition hover:text-sky-200"
                                      title={
                                        isSectionCollapsed
                                          ? "点击展开来源分组列表"
                                          : "点击收起来源分组列表"
                                      }
                                    >
                                      {isSectionCollapsed ? (
                                        <ChevronRight className="h-3.5 w-3.5" />
                                      ) : (
                                        <ChevronDown className="h-3.5 w-3.5" />
                                      )}
                                      按来源分组勾选（已选{" "}
                                      {item.groups.length -
                                        (excludedGroups[item.rule.id]?.length ??
                                          0)}
                                      /{item.groups.length}{" "}
                                      组，点左箭头可展开看明细）
                                    </button>
                                    {!isSectionCollapsed && (
                                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                        {item.groups.length > 8 && (
                                          <input
                                            value={
                                              groupSearch[item.rule.id] ?? ""
                                            }
                                            onChange={(e) =>
                                              setGroupSearch((prev) => ({
                                                ...prev,
                                                [item.rule.id]: e.target.value,
                                              }))
                                            }
                                            placeholder="搜分组名..."
                                            className="w-32 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-white outline-none focus:border-sky-500"
                                          />
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setAllGroups(item, true)
                                          }
                                          className="rounded bg-slate-800 px-2 py-0.5 text-slate-300 hover:bg-slate-700"
                                        >
                                          全选
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setAllGroups(item, false)
                                          }
                                          className="rounded bg-slate-800 px-2 py-0.5 text-slate-300 hover:bg-slate-700"
                                        >
                                          全不选
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                  {!isSectionCollapsed && (
                                    <>
                                      <div className="max-h-72 space-y-1 overflow-y-auto text-xs">
                                    {shown.map((grp) => {
                                      const excluded = (
                                        excludedGroups[item.rule.id] ?? []
                                      ).includes(grp.id);
                                      const grpChecked = isChecked && !excluded;
                                      const gKey = `${item.rule.id}::${grp.id}`;
                                      const isGrpExpanded =
                                        expandedGroupKey === gKey;
                                      const isLoadingGrp =
                                        loadingGroupKey === gKey;
                                      const grpFiles = groupFilesCache[gKey];

                                      return (
                                        <div key={grp.id}>
                                          <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-900">
                                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  toggleExpandGroup(
                                                    item.rule.id,
                                                    grp.id
                                                  )
                                                }
                                                className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                                                title="按需展开查看该分组下最大文件"
                                              >
                                                {isGrpExpanded ? (
                                                  <ChevronDown className="h-3.5 w-3.5" />
                                                ) : (
                                                  <ChevronRight className="h-3.5 w-3.5" />
                                                )}
                                              </button>
                                              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                                                <input
                                                  type="checkbox"
                                                  checked={grpChecked}
                                                  onChange={() =>
                                                    toggleGroup(item, grp.id)
                                                  }
                                                  className="h-3.5 w-3.5 shrink-0 accent-sky-500"
                                                />
                                                <span
                                                  className={`truncate font-mono ${
                                                    grpChecked
                                                      ? "text-slate-200"
                                                      : "text-slate-500 line-through"
                                                  }`}
                                                  title={grp.samplePath}
                                                >
                                                  {grp.label}
                                                </span>
                                              </label>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-2.5">
                                              <span className="text-slate-400">
                                                {formatBytes(grp.sizeBytes)} ·{" "}
                                                {grp.fileCount} 个文件
                                              </span>
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  handleCopyGroupName(
                                                    gKey,
                                                    grp.id === "__root_files__"
                                                      ? grp.label
                                                      : grp.id
                                                  )
                                                }
                                                className="text-slate-400 hover:text-sky-300"
                                                title="复制分组名"
                                              >
                                                {copiedGroupKey === gKey ? (
                                                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                                                ) : (
                                                  <Copy className="h-3.5 w-3.5" />
                                                )}
                                              </button>
                                              {grp.samplePath && (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    openInExplorer(
                                                      grp.samplePath
                                                    )
                                                  }
                                                  className="text-sky-400 hover:text-sky-300"
                                                  title="在资源管理器中定位该目录"
                                                >
                                                  <FolderOpen className="h-3.5 w-3.5" />
                                                </button>
                                              )}
                                            </div>
                                          </div>

                                          {isGrpExpanded && (
                                            <div className="mt-1 mb-2 ml-6 space-y-1 rounded-lg border border-slate-800/80 bg-slate-900/70 p-2 text-[11px]">
                                              {isLoadingGrp ? (
                                                <p className="py-1 text-slate-400">
                                                  正在按需加载该分组明细...
                                                </p>
                                              ) : grpFiles &&
                                                grpFiles.length > 0 ? (
                                                grpFiles.map((f) => (
                                                  <div
                                                    key={f.path}
                                                    className="flex items-center justify-between gap-2 rounded px-1.5 py-0.5 hover:bg-slate-800/70"
                                                  >
                                                    <span
                                                      className="truncate font-mono text-slate-300"
                                                      title={f.path}
                                                    >
                                                      {f.path}
                                                    </span>
                                                    <div className="flex shrink-0 items-center gap-2">
                                                      <span className="text-slate-400">
                                                        {formatBytes(
                                                          f.sizeBytes
                                                        )}
                                                      </span>
                                                      <button
                                                        type="button"
                                                        onClick={() =>
                                                          openInExplorer(f.path)
                                                        }
                                                        className="text-sky-400 hover:text-sky-300"
                                                        title="定位文件"
                                                      >
                                                        <FolderOpen className="h-3 w-3" />
                                                      </button>
                                                    </div>
                                                  </div>
                                                ))
                                              ) : (
                                                <p className="py-1 text-slate-500">
                                                  暂无可预览文件
                                                </p>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                    {shown.length === 0 && (
                                      <p className="py-3 text-center text-slate-500">
                                        没有匹配「{kw}」的分组
                                      </p>
                                    )}
                                  </div>

                                  {remaining.length > 0 && (
                                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2 text-[11px] text-slate-400">
                                      <span>
                                        还有{" "}
                                        <strong className="text-slate-200">
                                          {remaining.length}
                                        </strong>{" "}
                                        个小目录未展开（共{" "}
                                        {formatBytes(remainingBytes)}）
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setVisibleGroupLimit((prev) => ({
                                              ...prev,
                                              [item.rule.id]: limit + 25,
                                            }))
                                          }
                                          className="rounded-md bg-sky-500/15 px-2.5 py-1 text-sky-300 hover:bg-sky-500/25"
                                        >
                                          展开更多 (+25)
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setVisibleGroupLimit((prev) => ({
                                              ...prev,
                                              [item.rule.id]: filtered.length,
                                            }))
                                          }
                                          className="rounded-md bg-slate-800 px-2.5 py-1 text-slate-300 hover:bg-slate-700"
                                        >
                                          展开全部 ({filtered.length})
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                    </>
                                  )}
                                </div>
                              );
                            })()}

                            {(!item.groups || item.groups.length === 0) &&
                              item.sampleFiles.length > 0 && (
                                <div>
                                  <p className="mb-1.5 text-xs font-medium text-slate-400">
                                    最大文件预览（前 {item.sampleFiles.length}{" "}
                                    项）
                                  </p>
                                <div className="max-h-40 space-y-1 overflow-y-auto text-xs">
                                  {item.sampleFiles.map((file) => (
                                    <div
                                      key={file.path}
                                      className="flex items-center justify-between gap-3 rounded-lg px-2 py-1 hover:bg-slate-900"
                                    >
                                      <span
                                        className="truncate font-mono text-slate-300"
                                        title={file.path}
                                      >
                                        {file.path}
                                      </span>
                                      <div className="flex shrink-0 items-center gap-3">
                                        <span className="text-slate-400">
                                          {formatBytes(file.sizeBytes)}
                                        </span>
                                        <button
                                          onClick={() =>
                                            openInExplorer(file.path)
                                          }
                                          className="text-sky-400 hover:text-sky-300"
                                          title="在资源管理器中打开"
                                        >
                                          <FolderOpen className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : (
        !scanning && (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 py-16 text-center">
            <p className="text-sm text-slate-400">
              点击右上角「开始安全扫描」，先只读分析 C 盘可释放空间
            </p>
          </div>
        )
      )}
    </div>
  );
}
