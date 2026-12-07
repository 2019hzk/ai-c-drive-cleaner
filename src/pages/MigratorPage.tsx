import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  FolderInput,
  FolderOpen,
  HardDrive,
  Info,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { AiProgressPanel } from "../components/AiProgressPanel";
import {
  getMigrationRecords,
  inspectMigrationCandidate,
  listDrives,
  listMigrationCandidates,
  migrateDirectory,
  pickFolderDialog,
  restoreMigration,
} from "../services/tauri";
import type {
  AiActionIntent,
  DriveInfo,
  MigrationCandidate,
  MigrationRecord,
} from "../types/cleaner";
import { formatBytes, stripPathQuotes } from "../utils/format";

interface MigratorPageProps {
  onRefreshOverview: () => Promise<void>;
  actionIntent?: AiActionIntent | null;
  onClearIntent?: () => void;
  resetNonce?: number;
}

export function MigratorPage({
  onRefreshOverview,
  actionIntent,
  onClearIntent,
  resetNonce,
}: MigratorPageProps) {
  const [candidates, setCandidates] = useState<MigrationCandidate[]>([]);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [records, setRecords] = useState<MigrationRecord[]>([]);
  const [sourcePath, setSourcePath] = useState("");
  const [targetParent, setTargetParent] = useState("D:\\CDrive_Migrated");
  const [loading, setLoading] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intentBanner, setIntentBanner] = useState<string | null>(null);
  const [focusedFromAi, setFocusedFromAi] = useState(false);
  const [prechecking, setPrechecking] = useState(false);
  const [precheck, setPrecheck] = useState<MigrationCandidate | null>(null);
  const [precheckError, setPrecheckError] = useState<string | null>(null);

  useEffect(() => {
    if (actionIntent) {
      if (actionIntent.targetPath) {
        setSourcePath(stripPathQuotes(actionIntent.targetPath));
      }
      setFocusedFromAi(true);
      setIntentBanner(
        `AI 推荐无损搬家：「${actionIntent.title}」${actionIntent.targetPath ? `（已自动填入目录 ${actionIntent.targetPath}）` : ""}`
      );
      onClearIntent?.();
    }
  }, [actionIntent?.nonce]);

  useEffect(() => {
    const cleaned = stripPathQuotes(sourcePath);
    if (!cleaned || /^[a-zA-Z]:\\?$/.test(cleaned)) {
      setPrecheck(null);
      setPrecheckError(null);
      setPrechecking(false);
      return;
    }
    let cancelled = false;
    setPrechecking(true);
    setPrecheckError(null);
    const timer = setTimeout(() => {
      inspectMigrationCandidate(cleaned)
        .then((res) => {
          if (!cancelled) {
            setPrecheck(res);
            setPrecheckError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setPrecheck(null);
            setPrecheckError(String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setPrechecking(false);
        });
    }, 320);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sourcePath]);

  const selectedTargetDrive = useMemo(() => {
    const drivePrefix = stripPathQuotes(targetParent).slice(0, 2).toUpperCase();
    return drives.find((d) =>
      d.mountPoint.toUpperCase().startsWith(drivePrefix)
    );
  }, [drives, targetParent]);

  const spaceShortage =
    precheck &&
    !precheck.isJunction &&
    selectedTargetDrive &&
    selectedTargetDrive.availableBytes < precheck.sizeBytes + 50 * 1024 * 1024;

  useEffect(() => {
    if (resetNonce && !actionIntent) {
      setFocusedFromAi(false);
      setIntentBanner(null);
    }
  }, [resetNonce]);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [cands, drv, recs] = await Promise.all([
        listMigrationCandidates(),
        listDrives(),
        getMigrationRecords(),
      ]);
      setCandidates(cands);
      setDrives(drv);
      setRecords(recs);
      const nonC = drv.find((d) => !d.mountPoint.toUpperCase().startsWith("C:"));
      if (nonC) {
        const cleanMount = nonC.mountPoint.replace(/\\+$/, "");
        setTargetParent(`${cleanMount}\\CDrive_Migrated`);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleMigrate = async (src = sourcePath) => {
    const trimmedSrc = stripPathQuotes(src);
    const trimmedTarget = stripPathQuotes(targetParent);
    if (!trimmedSrc || !trimmedTarget) {
      setError("请填写源目录路径和目标盘存放目录");
      return;
    }
    setMigrating(true);
    setError(null);
    setMessage(null);
    try {
      const rec = await migrateDirectory(trimmedSrc, trimmedTarget);
      setMessage(
        `搬家成功！已将「${rec.name}」(${formatBytes(rec.sizeBytes)}) 无损迁至 ${rec.targetPath}，原路径已建立 NTFS 联接点。`
      );
      setSourcePath("");
      setFocusedFromAi(false);
      await onRefreshOverview();
      await loadAll();
    } catch (err) {
      setError(String(err));
    } finally {
      setMigrating(false);
    }
  };

  const handleRestore = async (id: string) => {
    setRestoringId(id);
    setError(null);
    setMessage(null);
    try {
      const rec = await restoreMigration(id);
      setMessage(`已将「${rec.name}」完整还原回原路径：${rec.sourcePath}`);
      await onRefreshOverview();
      await loadAll();
    } catch (err) {
      setError(String(err));
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="space-y-6">
      {intentBanner && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-xs text-violet-200">
          <span>{intentBanner}</span>
          <div className="flex shrink-0 items-center gap-3">
            {focusedFromAi && (
              <button
                onClick={() => setFocusedFromAi(false)}
                className="rounded-md bg-violet-500/20 px-2.5 py-1 text-violet-200 hover:bg-violet-500/30"
              >
                展开全部推荐与台账
              </button>
            )}
            <button
              onClick={() => setIntentBanner(null)}
              className="text-violet-300/80 hover:text-white"
            >
              关闭
            </button>
          </div>
        </div>
      )}
      {/* Header & Manual Migration Form */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="mb-4">
          <h2 className="flex items-center gap-2 text-lg font-bold text-white">
            <ArrowRightLeft className="h-5 w-5 text-violet-400" />
            C 盘目录无损搬家（NTFS 联接点迁移）
          </h2>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            先完整复制并校验文件一致性，再建立 NTFS Junction 联接点；任何步骤失败自动回滚，支持一键还原。
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-slate-400">
              C 盘源目录（可浏览选择或从下方推荐点选）
            </label>
            <div className="flex items-center gap-2">
              <input
                value={sourcePath}
                onChange={(e) => setSourcePath(stripPathQuotes(e.target.value))}
                placeholder="例如 C:\Users\Administrator\Downloads"
                className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const picked = await pickFolderDialog(
                    sourcePath || "C:\\Users",
                    "选择要从 C 盘无损搬家的文件夹"
                  );
                  if (picked) setSourcePath(picked);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 transition hover:border-violet-500/40 hover:text-violet-200"
                title="浏览选择文件夹"
              >
                <FolderOpen className="h-3.5 w-3.5 text-violet-400" />
                浏览
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-400">
              目标盘存放目录
            </label>
            <div className="flex items-center gap-2">
              <input
                value={targetParent}
                onChange={(e) =>
                  setTargetParent(stripPathQuotes(e.target.value))
                }
                placeholder="例如 D:\CDrive_Migrated"
                className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-violet-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const picked = await pickFolderDialog(
                    targetParent || "D:\\",
                    "选择目标盘存放位置（不要选 C 盘）"
                  );
                  if (picked) setTargetParent(picked);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 transition hover:border-violet-500/40 hover:text-violet-200"
                title="浏览选择目标存放文件夹"
              >
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                浏览
              </button>
            </div>
          </div>
        </div>

        {/* Real-time Source Precheck & Process Lock Reminder */}
        {sourcePath.trim() && (
          <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3 text-xs">
            {prechecking ? (
              <p className="text-slate-400">
                正在预检源目录体积与目标盘剩余空间...
              </p>
            ) : precheckError ? (
              <p className="flex items-center gap-1.5 text-rose-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {precheckError}
              </p>
            ) : precheck ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate-200">
                    预检目录：<strong className="text-white">{precheck.name}</strong>
                    {precheck.isJunction ? (
                      <span className="ml-2 rounded bg-amber-500/20 px-2 py-0.5 text-[11px] text-amber-300">
                        已是联接点（已搬过家，无需重复迁移）
                      </span>
                    ) : (
                      <>
                        {" "}· 预计腾出 C 盘{" "}
                        <strong className="text-emerald-300">
                          {formatBytes(precheck.sizeBytes)}
                        </strong>{" "}
                        （共 {precheck.fileCount} 个文件）
                      </>
                    )}
                  </span>
                  {selectedTargetDrive && !precheck.isJunction && (
                    <span
                      className={
                        spaceShortage ? "text-rose-300" : "text-emerald-300"
                      }
                    >
                      {spaceShortage
                        ? `目标盘 ${selectedTargetDrive.mountPoint} 剩余 ${formatBytes(selectedTargetDrive.availableBytes)}（空间不足）`
                        : `目标盘 ${selectedTargetDrive.mountPoint} 剩余 ${formatBytes(selectedTargetDrive.availableBytes)}（空间充足）`}
                    </span>
                  )}
                </div>
                {!precheck.isJunction && (
                  <p className="flex items-center gap-1.5 text-[11px] text-amber-300/90">
                    <Info className="h-3.5 w-3.5 shrink-0" />
                    搬家前请先退出该目录对应的软件（如微信、客户端或编辑器），避免文件被后台占用导致迁移中断。
                  </p>
                )}
              </div>
            ) : null}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>可用目标盘：</span>
            {drives
              .filter((d) => !d.mountPoint.toUpperCase().startsWith("C:"))
              .map((d) => {
                const clean = d.mountPoint.replace(/\\+$/, "");
                return (
                  <button
                    key={d.mountPoint}
                    onClick={() => setTargetParent(`${clean}\\CDrive_Migrated`)}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    <HardDrive className="h-3 w-3 text-sky-400" />
                    {clean}（剩余 {formatBytes(d.availableBytes)}）
                  </button>
                );
              })}
          </div>

          <button
            onClick={() => handleMigrate()}
            disabled={
              migrating ||
              !sourcePath.trim() ||
              Boolean(precheckError) ||
              Boolean(precheck?.isJunction) ||
              Boolean(spaceShortage)
            }
            className="inline-flex items-center gap-2 rounded-xl bg-violet-500 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-400 disabled:opacity-40"
          >
            <FolderInput className="h-4 w-4" />
            {migrating ? "正在安全复制并迁移..." : "开始无损搬家"}
          </button>
        </div>
      </div>

      {migrating && (
        <AiProgressPanel
          title={`正在将 ${stripPathQuotes(sourcePath)} 安全迁移至 ${stripPathQuotes(targetParent)}...`}
          accent="violet"
          stages={[
            "完整复制目录文件至目标盘并核对文件数与总体积",
            "在原 C 盘路径创建透明联接点并验证可正常读写",
            "清理原物理副本释放 C 盘空间（如遇占用自动安全回滚）",
          ]}
        />
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {message && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
          <span>{message}</span>
        </div>
      )}

      {!focusedFromAi && (
        <div className="grid gap-6 lg:grid-cols-2">
        {/* Recommended C: Candidates */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="mb-4 font-semibold text-white">
            推荐搬家的 C 盘目录
          </h3>
          {loading ? (
            <p className="py-8 text-center text-xs text-slate-400">
              正在检测 C 盘用户与软件目录...
            </p>
          ) : (
            <div className="space-y-2.5">
              {candidates.map((cand) => (
                <div
                  key={cand.path}
                  className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-white">
                        {cand.name}
                      </span>
                      {cand.isJunction && (
                        <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                          已搬家(联接点)
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                      {cand.path}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {!cand.isJunction && (
                      <>
                        <span className="font-semibold text-slate-200">
                          {formatBytes(cand.sizeBytes)}
                        </span>
                        <button
                          onClick={() => setSourcePath(cand.path)}
                          className="rounded-lg bg-violet-500/20 px-2.5 py-1 text-violet-300 hover:bg-violet-500/30"
                        >
                          选择
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {candidates.length === 0 && (
                <p className="py-8 text-center text-xs text-slate-500">
                  未检测到常见可搬家目录，可在上方手动输入路径
                </p>
              )}
            </div>
          )}
        </div>

        {/* Migration Ledger & One-Click Restore */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
          <h3 className="mb-4 font-semibold text-white">
            搬家台账（支持一键还原回 C 盘）
          </h3>
          <div className="space-y-3">
            {records.map((rec) => (
              <div
                key={rec.id}
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-white">
                    {rec.name} ({formatBytes(rec.sizeBytes)})
                  </span>
                  {rec.restored ? (
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-400">
                      已还原
                    </span>
                  ) : (
                    <button
                      onClick={() => handleRestore(rec.id)}
                      disabled={restoringId === rec.id}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1 text-amber-300 hover:bg-amber-500/25 disabled:opacity-40"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {restoringId === rec.id ? "还原中..." : "一键还原"}
                    </button>
                  )}
                </div>
                <p className="mt-1.5 truncate font-mono text-[11px] text-slate-400">
                  原路径：{rec.sourcePath}
                </p>
                <p className="truncate font-mono text-[11px] text-sky-400/80">
                  现位置：{rec.targetPath}
                </p>
                <p className="mt-1 text-[10px] text-slate-500">
                  迁移时间：{rec.migratedAt} · {rec.fileCount} 个文件
                </p>
              </div>
            ))}
            {records.length === 0 && (
              <p className="py-12 text-center text-xs text-slate-500">
                暂无搬家记录
              </p>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
