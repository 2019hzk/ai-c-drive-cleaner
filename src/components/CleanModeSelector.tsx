import { Eye, Flame, Recycle } from "lucide-react";

export type CleanExecutionMode = "dry_run" | "recycle_bin" | "permanent";

interface CleanModeSelectorProps {
  mode: CleanExecutionMode;
  onChange: (mode: CleanExecutionMode) => void;
}

const MODE_OPTIONS: {
  key: CleanExecutionMode;
  label: string;
  tip: string;
  activeCls: string;
  icon: typeof Eye;
}[] = [
  {
    key: "dry_run",
    label: "仅模拟试跑",
    tip: "仅统计可释放空间，不删除任何文件",
    activeCls:
      "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40",
    icon: Eye,
  },
  {
    key: "recycle_bin",
    label: "移入回收站（推荐）",
    tip: "删除到系统回收站，误删可随时还原",
    activeCls:
      "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40",
    icon: Recycle,
  },
  {
    key: "permanent",
    label: "彻底删除",
    tip: "不经过回收站直接永久删除，无法恢复",
    activeCls:
      "bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40",
    icon: Flame,
  },
];

export function CleanModeSelector({ mode, onChange }: CleanModeSelectorProps) {
  return (
    <div className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1">
      {MODE_OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const active = mode === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onChange(opt.key)}
            title={opt.tip}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              active
                ? opt.activeCls
                : "text-slate-400 hover:bg-slate-800/80 hover:text-slate-200"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function getCleanActionMeta(mode: CleanExecutionMode) {
  if (mode === "dry_run") {
    return {
      dryRun: true,
      forcePermanent: false,
      label: "执行模拟试跑",
      buttonClass: "bg-sky-500 text-slate-950 hover:bg-sky-400",
    };
  }
  if (mode === "permanent") {
    return {
      dryRun: false,
      forcePermanent: true,
      label: "彻底删除所选",
      buttonClass: "bg-rose-500 text-white hover:bg-rose-400",
    };
  }
  return {
    dryRun: false,
    forcePermanent: false,
    label: "移入回收站",
    buttonClass: "bg-emerald-500 text-slate-950 hover:bg-emerald-400",
  };
}
