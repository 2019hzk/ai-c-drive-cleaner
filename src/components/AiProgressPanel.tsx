import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";

interface AiProgressPanelProps {
  title: string;
  stages: string[];
  accent?: "sky" | "violet" | "emerald";
}

const ACCENT_STYLES = {
  sky: {
    box: "border-sky-500/30 bg-sky-500/10",
    title: "text-sky-200",
    spinner: "text-sky-400",
    bar: "bg-sky-400",
  },
  violet: {
    box: "border-violet-500/30 bg-violet-500/10",
    title: "text-violet-200",
    spinner: "text-violet-400",
    bar: "bg-violet-400",
  },
  emerald: {
    box: "border-emerald-500/30 bg-emerald-500/10",
    title: "text-emerald-200",
    spinner: "text-emerald-400",
    bar: "bg-emerald-400",
  },
};

export function AiProgressPanel({
  title,
  stages,
  accent = "sky",
}: AiProgressPanelProps) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const start = Date.now();
    setElapsedMs(0);
    const timer = window.setInterval(() => {
      setElapsedMs(Date.now() - start);
    }, 100);
    return () => window.clearInterval(timer);
  }, [title]);

  const elapsedSec = elapsedMs / 1000;
  // Advance visual stage smoothly every ~2.5s while capping at the final stage until done
  const currentStage = Math.min(
    stages.length - 1,
    Math.floor(elapsedSec / 2.5)
  );
  // Smooth asymptotic progress (0% -> 92% max while waiting)
  const pct = Math.min(92, Math.round((1 - Math.exp(-elapsedSec / 6)) * 95));
  const style = ACCENT_STYLES[accent];

  return (
    <div className={`rounded-xl border p-4 text-xs ${style.box}`}>
      <div className="flex items-center justify-between gap-3">
        <div className={`flex items-center gap-2 font-semibold ${style.title}`}>
          <Loader2 className={`h-4 w-4 animate-spin ${style.spinner}`} />
          <span>{title}</span>
        </div>
        <span className="font-mono text-[11px] text-slate-300">
          已耗时 {elapsedSec.toFixed(1)}s
        </span>
      </div>

      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800/90">
        <div
          className={`h-full rounded-full transition-all duration-300 ${style.bar}`}
          style={{ width: `${Math.max(8, pct)}%` }}
        />
      </div>

      <div className="mt-3 space-y-1.5">
        {stages.map((label, idx) => {
          const done = idx < currentStage;
          const active = idx === currentStage;
          return (
            <div
              key={label}
              className={`flex items-center gap-2 ${
                done
                  ? "text-emerald-300"
                  : active
                    ? "font-medium text-white"
                    : "text-slate-500"
              }`}
            >
              {done ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : active ? (
                <Loader2
                  className={`h-3.5 w-3.5 shrink-0 animate-spin ${style.spinner}`}
                />
              ) : (
                <span className="ml-1 mr-1 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-600" />
              )}
              <span>{label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
