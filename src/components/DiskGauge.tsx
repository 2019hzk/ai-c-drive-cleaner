import { formatBytes } from "../utils/format";

interface DiskGaugeProps {
  usagePercent: number;
  usedBytes: number;
  totalBytes: number;
  availableBytes: number;
}

export function DiskGauge({
  usagePercent,
  usedBytes,
  totalBytes,
  availableBytes,
}: DiskGaugeProps) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, usagePercent));
  const offset = circumference - (clamped / 100) * circumference;

  const strokeColor =
    clamped >= 85
      ? "stroke-rose-500"
      : clamped >= 70
        ? "stroke-amber-400"
        : "stroke-sky-400";

  return (
    <div className="flex items-center gap-6">
      <div className="relative h-32 w-32 shrink-0">
        <svg className="h-full w-full -rotate-90" viewBox="0 0 128 128">
          <circle
            cx="64"
            cy="64"
            r={radius}
            fill="none"
            strokeWidth="10"
            className="stroke-slate-800"
          />
          <circle
            cx="64"
            cy="64"
            r={radius}
            fill="none"
            strokeWidth="10"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className={`${strokeColor} transition-all duration-500`}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl font-bold text-white">
            {clamped.toFixed(1)}%
          </span>
          <span className="text-xs text-slate-400">已使用</span>
        </div>
      </div>

      <div className="space-y-2 text-sm">
        <div>
          <p className="text-slate-400">C 盘总容量</p>
          <p className="text-base font-semibold text-white">
            {formatBytes(totalBytes)}
          </p>
        </div>
        <div className="flex gap-6">
          <div>
            <p className="text-slate-400">已用空间</p>
            <p className="font-medium text-slate-200">
              {formatBytes(usedBytes)}
            </p>
          </div>
          <div>
            <p className="text-slate-400">可用空间</p>
            <p className="font-medium text-emerald-400">
              {formatBytes(availableBytes)}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
