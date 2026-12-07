import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FolderOpen,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  cleanDuplicates,
  openInExplorer,
  pickFolderDialog,
  scanDuplicates,
} from "../services/tauri";
import type {
  AiActionIntent,
  CleanExecutionResult,
  DuplicateScanResult,
} from "../types/cleaner";
import { AiProgressPanel } from "../components/AiProgressPanel";
import {
  CleanModeSelector,
  getCleanActionMeta,
  type CleanExecutionMode,
} from "../components/CleanModeSelector";
import { formatBytes, stripPathQuotes } from "../utils/format";

interface DuplicatesPageProps {
  onRefreshOverview: () => Promise<void>;
  actionIntent?: AiActionIntent | null;
  onClearIntent?: () => void;
}

export function DuplicatesPage({
  onRefreshOverview,
  actionIntent,
  onClearIntent,
}: DuplicatesPageProps) {
  const [rootPath, setRootPath] = useState("C:\\Users");
  const [minSizeMb, setMinSizeMb] = useState(5);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [result, setResult] = useState<DuplicateScanResult | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [cleanMode, setCleanMode] = useState<CleanExecutionMode>("recycle_bin");
  const [lastClean, setLastClean] = useState<CleanExecutionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleScan = async (overrideRoot?: string) => {
    const target = overrideRoot ?? rootPath;
    if (overrideRoot) setRootPath(overrideRoot);
    setScanning(true);
    setError(null);
    setLastClean(null);
    setSelectedPaths(new Set());
    try {
      const res = await scanDuplicates(target, minSizeMb);
      setResult(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (actionIntent) {
      handleScan(actionIntent.targetPath ?? undefined);
      onClearIntent?.();
    }
  }, [actionIntent?.nonce]);

  const selectAllExtraCopies = () => {
    if (!result) return;
    const next = new Set<string>();
    for (const group of result.groups) {
      // Keep the first file, select all duplicate copies
      group.files.slice(1).forEach((f) => next.add(f.path));
    }
    setSelectedPaths(next);
  };

  const togglePath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const selectedBytes = useMemo(() => {
    if (!result) return 0;
    let total = 0;
    for (const g of result.groups) {
      for (const f of g.files) {
        if (selectedPaths.has(f.path)) total += g.fileSizeBytes;
      }
    }
    return total;
  }, [result, selectedPaths]);

  const actionMeta = getCleanActionMeta(cleanMode);

  const handleClean = async () => {
    if (selectedPaths.size === 0) return;
    setCleaning(true);
    setError(null);
    try {
      const res = await cleanDuplicates(
        Array.from(selectedPaths),
        actionMeta.dryRun,
        actionMeta.forcePermanent
      );
      setLastClean(res);
      if (!actionMeta.dryRun) {
        await onRefreshOverview();
        await handleScan();
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="mb-4">
          <h2 className="flex items-center gap-2 text-lg font-bold text-white">
            <Copy className="h-5 w-5 text-sky-400" />
            重复文件极速查重（SHA-256 三级校验）
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            按「体积分组 → 首尾 8KB 局部哈希 → 全量 SHA-256 哈希」精准比对，默认移入回收站，安全可逆。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-64 flex-1 items-center gap-2">
            <input
              value={rootPath}
              onChange={(e) => setRootPath(stripPathQuotes(e.target.value))}
              className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-sky-500"
              placeholder="输入查重目录，例如 C:\Users"
            />
            <button
              type="button"
              onClick={async () => {
                const picked = await pickFolderDialog(
                  rootPath || "C:\\Users",
                  "选择要查找重复文件的目录"
                );
                if (picked) setRootPath(picked);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:border-sky-500/40 hover:text-sky-300"
              title="浏览选择查重目录"
            >
              <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
              浏览
            </button>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            最小体积(MB)
            <input
              type="number"
              min={1}
              value={minSizeMb}
              onChange={(e) => setMinSizeMb(Number(e.target.value) || 1)}
              className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-center text-white outline-none"
            />
          </label>
          <button
            onClick={() => handleScan()}
            disabled={scanning}
            className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
          >
            <Search className="h-4 w-4" />
            {scanning ? "多线程查重中..." : "开始查重"}
          </button>
        </div>
      </div>

      {scanning && (
        <AiProgressPanel
          title={`正在查重 ${rootPath} 中 ≥ ${minSizeMb} MB 的重复文件...`}
          accent="sky"
          stages={[
            "按文件体积快速初筛候选文件",
            "并行计算首尾 8KB 局部哈希过滤",
            "全量 SHA-256 精确校验确认完全一致的重复副本",
          ]}
        />
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertTriangle className="h-4 w-4" />
          <span>{error}</span>
        </div>
      )}

      {lastClean && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
            {lastClean.dryRun ? "模拟试跑完成" : "重复文件已移入回收站"}
          </div>
          <p className="mt-1 text-emerald-200">
            {lastClean.dryRun ? "预计释放" : "已释放"}{" "}
            <strong className="text-white">
              {formatBytes(lastClean.freedBytes)}
            </strong>
            （{lastClean.deletedCount} 个副本）
          </p>
        </div>
      )}

      {result && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4 text-sm">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                发现{" "}
                <strong className="text-white">{result.groups.length}</strong>{" "}
                组重复文件，可释放{" "}
                <strong className="text-amber-300">
                  {formatBytes(result.totalWastedBytes)}
                </strong>
              </span>
              {result.groups.length > 0 && (
                <button
                  onClick={selectAllExtraCopies}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/30 hover:bg-sky-500/25"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  一键勾选多余副本（每组保留 1 份）
                </button>
              )}
              <CleanModeSelector mode={cleanMode} onChange={setCleanMode} />
            </div>

            <button
              onClick={handleClean}
              disabled={cleaning || selectedPaths.size === 0}
              className={`inline-flex items-center gap-2 rounded-xl px-5 py-2 text-sm font-semibold transition disabled:opacity-40 ${actionMeta.buttonClass}`}
            >
              <Trash2 className="h-4 w-4" />
              {cleaning
                ? "正在执行..."
                : `${actionMeta.label} (${formatBytes(selectedBytes)})`}
            </button>
          </div>

          <div className="space-y-4">
            {result.groups.map((group) => (
              <div
                key={group.hash}
                className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60"
              >
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-5 py-2.5 text-xs text-slate-400">
                  <span>
                    单文件 {formatBytes(group.fileSizeBytes)} · 共{" "}
                    {group.files.length} 份 · 可省{" "}
                    <strong className="text-amber-300">
                      {formatBytes(group.wastedBytes)}
                    </strong>
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    SHA256: {group.hash.slice(0, 12)}…
                  </span>
                </div>
                <div className="divide-y divide-slate-800/70">
                  {group.files.map((file, idx) => (
                    <div
                      key={file.path}
                      className="flex items-center justify-between gap-3 px-5 py-2.5 text-xs"
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                        <input
                          type="checkbox"
                          checked={selectedPaths.has(file.path)}
                          onChange={() => togglePath(file.path)}
                          className="accent-emerald-500"
                        />
                        <span className="truncate font-mono text-slate-200">
                          {file.path}
                        </span>
                        {idx === 0 && (
                          <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                            建议保留
                          </span>
                        )}
                      </label>
                      <button
                        onClick={() => openInExplorer(file.path)}
                        className="text-sky-400 hover:text-sky-300"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {result.groups.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-800 py-14 text-center text-sm text-slate-400">
                在 {result.rootPath} 中未发现 ≥ {minSizeMb} MB 的重复文件
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
