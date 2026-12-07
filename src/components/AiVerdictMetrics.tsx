import { HelpCircle } from "lucide-react";
import type { AiDirectoryVerdict, DecisionAction } from "../types/cleaner";

export const DECISION_ACTION_META: Record<
  DecisionAction,
  { text: string; cls: string }
> = {
  keep: {
    text: "建议保留",
    cls: "bg-slate-700 text-slate-200 border-slate-600",
  },
  move_to_recycle_bin: {
    text: "可移入回收站",
    cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  migrate_to_drive: {
    text: "推荐无损搬家到其他盘",
    cls: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  },
  official_cleanup: {
    text: "建议官方工具清理",
    cls: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  ask_user: {
    text: "需人工核对",
    cls: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
};

interface AiVerdictMetricsProps {
  verdict: AiDirectoryVerdict;
}

export function AiVerdictMetrics({ verdict }: AiVerdictMetricsProps) {
  const actionLabel = DECISION_ACTION_META[verdict.action].text;

  return (
    <div className="mt-2.5 space-y-1.5 border-t border-slate-800/80 pt-2.5 text-[11px]">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="inline-flex items-center gap-1 rounded-md bg-slate-900/90 px-2 py-0.5 text-slate-200 ring-1 ring-slate-700/80"
          title="模型在「保留 / 移入回收站 / 无损搬家 / 官方清理 / 人工核对」五选一中对当前建议的把握程度"
        >
          决策动作：<strong className="text-white">{actionLabel}</strong>
          <span className="text-slate-400">
            （置信度 {(verdict.confidence * 100).toFixed(0)}%）
          </span>
          <HelpCircle className="h-3 w-3 text-slate-500" />
        </span>

        {verdict.safeProbability !== null && (
          <span
            className="inline-flex items-center gap-1 rounded-md bg-slate-900/90 px-2 py-0.5 text-slate-200 ring-1 ring-slate-700/80"
            title="属于「可安全一键清理的缓存/临时文件」的概率；数值越低越说明可能含个人文件或软件本体，不建议整目录直接删除"
          >
            可一键清理概率：
            <strong className="text-sky-300">
              {(verdict.safeProbability * 100).toFixed(0)}%
            </strong>
            <HelpCircle className="h-3 w-3 text-slate-500" />
          </span>
        )}

        {verdict.riskScore !== null && (
          <span
            className="inline-flex items-center gap-1 rounded-md bg-slate-900/90 px-2 py-0.5 text-slate-200 ring-1 ring-slate-700/80"
            title="0分=纯缓存无风险 · 1分=低风险 · 2分=中风险(含个人文件) · 3分=高风险(系统核心禁删)"
          >
            删除风险分：
            <strong className="text-amber-300">
              {verdict.riskScore.toFixed(2)} / 3.0
            </strong>
            <HelpCircle className="h-3 w-3 text-slate-500" />
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-300">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-slate-200">风险分刻度：</span>
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
            0 纯缓存无风险
          </span>
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
            1 低风险
          </span>
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300">
            2 中风险(含个人文件)
          </span>
          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
            3 高风险(系统禁删)
          </span>
          <span className="text-slate-400">
            · 可一键清理概率越高越接近纯缓存
          </span>
        </div>
        <span className="font-mono text-[10px] text-slate-400">
          协作模型：{verdict.modelUsed}
        </span>
      </div>
    </div>
  );
}
