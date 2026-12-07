import { useState } from "react";
import { FolderOpen, Search, Sparkles } from "lucide-react";
import type { DirectoryEntrySummary, RiskLevel, RootDirExplanation } from "../types/cleaner";
import { formatBytes, getRiskMeta } from "../utils/format";

interface RootDirPieChartProps {
  driveLabel?: string;
  dirs: DirectoryEntrySummary[];
  totalBytes: number;
  explanations: Record<string, RootDirExplanation>;
  onOpenExplorer: (path: string) => void;
  onDrillDown: (dir: DirectoryEntrySummary) => void;
}

const SLICE_COLORS = [
  "#38bdf8", // sky-400
  "#a78bfa", // violet-400
  "#34d399", // emerald-400
  "#fbbf24", // amber-400
  "#fb7185", // rose-400
  "#22d3ee", // cyan-400
  "#818cf8", // indigo-400
  "#94a3b8", // slate-400
];

interface BuiltinDirInfo {
  roleTag: string;
  riskLevel: RiskLevel;
  explanation: string;
  suggestion: string;
}

function getBuiltinRootDirInfo(name: string): BuiltinDirInfo {
  switch (name.toLowerCase()) {
    case "windows":
      return {
        roleTag: "系统核心 · 禁删",
        riskLevel: "high",
        explanation:
          "Windows 操作系统本体所在目录（内核、驱动、系统服务与更新组件）。",
        suggestion: "严禁手动删除；仅可通过「安全清理」清理内部 Temp 或更新缓存。",
      };
    case "users":
      return {
        roleTag: "主要清理区",
        riskLevel: "low",
        explanation:
          "存放个人桌面、文档、下载、微信/QQ 数据以及各类软件缓存（AppData）。",
        suggestion: "C 盘瘦身主战场：缓存可安全清理，大文件推荐无损搬家到 D 盘。",
      };
    case "program files":
    case "program files (x86)":
      return {
        roleTag: "软件本体 · 勿删",
        riskLevel: "high",
        explanation:
          "已安装的 64 位 / 32 位桌面应用程序主程序文件存放目录。",
        suggestion: "切勿直接删文件夹；不需要的软件请走系统卸载。",
      };
    case "programdata":
      return {
        roleTag: "应用共享数据",
        riskLevel: "medium",
        explanation:
          "各类软件共用的配置、安装包缓存（Package Cache）及日志数据。",
        suggestion: "切勿整目录删除；建议点「下钻」或用 AI 鉴定具体子目录。",
      };
    case "recovery":
      return {
        roleTag: "系统恢复 · 禁删",
        riskLevel: "high",
        explanation: "Windows 系统恢复环境（WinRE），用于蓝屏修复与重置系统。",
        suggestion: "体积很小且关乎系统急救，严禁删除。",
      };
    case "perflogs":
      return {
        roleTag: "系统性能日志",
        riskLevel: "low",
        explanation: "Windows 自带的性能监视器日志存放目录，平时几乎不占空间。",
        suggestion: "通常为空，保留即可。",
      };
    case "$recycle.bin":
      return {
        roleTag: "系统回收站",
        riskLevel: "low",
        explanation: "存放你已删除但尚未彻底清空的文件。",
        suggestion: "确认无误删文件后，可在「安全清理」一键清空。",
      };
    default:
      return {
        roleTag: "第三方/未知目录",
        riskLevel: "medium",
        explanation:
          "非 Windows 标准根目录，通常由某个第三方软件、开发工具或驱动单独创建。",
        suggestion: "点击右上角「AI 解读目录作用」让大模型结合样本文件精准说明。",
      };
  }
}

export function RootDirPieChart({
  driveLabel = "C 盘",
  dirs,
  totalBytes,
  explanations,
  onOpenExplorer,
  onDrillDown,
}: RootDirPieChartProps) {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const visibleDirs = dirs.slice(0, 10);
  const effectiveTotal =
    totalBytes > 0
      ? totalBytes
      : visibleDirs.reduce((acc, d) => acc + d.sizeBytes, 0);

  // Build SVG donut segments
  const radius = 72;
  const circumference = 2 * Math.PI * radius;
  let offsetAcc = 0;

  const slices = visibleDirs.map((dir, idx) => {
    const ratio = effectiveTotal > 0 ? dir.sizeBytes / effectiveTotal : 0;
    const rawLen = ratio * circumference;
    const gap = visibleDirs.length > 1 && rawLen > 4 ? 2 : 0;
    const segLen = Math.max(0, rawLen - gap);
    const dashOffset = -offsetAcc;
    offsetAcc += rawLen;
    return {
      dir,
      idx,
      ratio,
      pct: ratio * 100,
      color: SLICE_COLORS[idx % SLICE_COLORS.length],
      segLen,
      dashOffset,
    };
  });

  const activeSlice = activeIdx !== null ? slices[activeIdx] : null;

  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr] lg:items-start">
      {/* Left: SVG Donut Chart */}
      <div className="flex flex-col items-center justify-center lg:sticky lg:top-4 lg:pt-2">
        <div className="relative h-52 w-52">
          <svg
            viewBox="0 0 180 180"
            className="h-full w-full -rotate-90 transform"
          >
            <circle
              cx="90"
              cy="90"
              r={radius}
              fill="none"
              stroke="#1e293b"
              strokeWidth="22"
            />
            {slices.map((s) => {
              const isActive = activeIdx === s.idx;
              const isDimmed = activeIdx !== null && !isActive;
              return (
                <circle
                  key={s.dir.path}
                  cx="90"
                  cy="90"
                  r={radius}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={isActive ? 26 : 22}
                  strokeDasharray={`${s.segLen} ${circumference}`}
                  strokeDashoffset={s.dashOffset}
                  opacity={isDimmed ? 0.35 : 1}
                  className="cursor-pointer transition-all duration-200"
                  onMouseEnter={() => setActiveIdx(s.idx)}
                  onMouseLeave={() => setActiveIdx(null)}
                  onClick={() =>
                    setActiveIdx((cur) => (cur === s.idx ? null : s.idx))
                  }
                />
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
            {activeSlice ? (
              <>
                <span className="max-w-[110px] truncate text-xs font-semibold text-white">
                  {activeSlice.dir.name}
                </span>
                <span className="mt-0.5 text-base font-bold text-sky-300">
                  {formatBytes(activeSlice.dir.sizeBytes)}
                </span>
                <span className="text-[11px] text-slate-400">
                  {activeSlice.pct.toFixed(1)}%
                </span>
              </>
            ) : (
              <>
                <span className="text-[11px] text-slate-400">
                  {driveLabel}根目录
                </span>
                <span className="mt-0.5 text-base font-bold text-white">
                  {formatBytes(effectiveTotal)}
                </span>
                <span className="text-[11px] text-slate-400">
                  共 {dirs.length} 个目录
                </span>
              </>
            )}
          </div>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">
          悬停或点击扇区高亮对应目录
        </p>
      </div>

      {/* Right: Directory List with Built-in + LLM Explanations */}
      <div className="space-y-2.5">
        {slices.map((s) => {
          const aiInfo =
            explanations[s.dir.name.toLowerCase()] ??
            explanations[s.dir.path.toLowerCase()];
          const info = aiInfo ?? getBuiltinRootDirInfo(s.dir.name);
          const risk = getRiskMeta(info.riskLevel);
          const isActive = activeIdx === s.idx;

          return (
            <div
              key={s.dir.path}
              onMouseEnter={() => setActiveIdx(s.idx)}
              onMouseLeave={() => setActiveIdx(null)}
              className={`rounded-xl border px-3.5 py-2.5 text-xs transition ${
                isActive
                  ? "border-sky-500/50 bg-slate-900"
                  : "border-slate-800/90 bg-slate-950/60 hover:border-slate-700"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="font-mono font-semibold text-white">
                    {s.dir.name}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] ${risk.className}`}
                  >
                    {info.roleTag}
                  </span>
                  {aiInfo && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">
                      <Sparkles className="h-2.5 w-2.5" />
                      AI 解读
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="font-mono text-slate-300">
                    {formatBytes(s.dir.sizeBytes)}{" "}
                    <span className="text-slate-500">
                      ({s.pct.toFixed(1)}%)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onDrillDown(s.dir)}
                    className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-sky-300 hover:bg-slate-700"
                    title="在空间分析中下钻查看内部大文件"
                  >
                    <Search className="h-2.5 w-2.5" />
                    下钻
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenExplorer(s.dir.path)}
                    className="text-slate-400 hover:text-sky-300"
                    title="在资源管理器中打开"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                <span className="text-slate-400">作用：</span>
                {info.explanation.replace(/^作用[：:]\s*/, "")}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                建议：{info.suggestion.replace(/^建议[：:]\s*/, "")}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
