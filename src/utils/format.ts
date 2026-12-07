import type { RiskLevel } from "../types/cleaner";

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

export function getRiskMeta(level: RiskLevel): {
  label: string;
  className: string;
} {
  switch (level) {
    case "low":
      return {
        label: "低风险 · 安全",
        className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      };
    case "medium":
      return {
        label: "中风险 · 建议核对",
        className: "bg-amber-500/15 text-amber-300 border-amber-500/30",
      };
    case "high":
      return {
        label: "高风险 · 系统级",
        className: "bg-rose-500/15 text-rose-300 border-rose-500/30",
      };
  }
}

export function stripPathQuotes(raw: string): string {
  return raw.replace(/^[\s"'“”]+|[\s"'“”]+$/g, "");
}

const RULE_NAME_MAP: Record<string, string> = {
  user_temp: "用户临时文件",
  windows_temp: "Windows 临时文件",
  recycle_bin: "回收站",
  edge_cache: "Edge 浏览器缓存",
  chrome_cache: "Chrome 浏览器缓存",
  windows_wer: "Windows 错误报告存档",
  npm_cache: "npm / pnpm 本地缓存",
  pip_cache: "Python pip 下载缓存",
  huggingface_cache: "Hugging Face 模型缓存",
  ollama_models: "Ollama 本地大模型文件",
  cargo_cache: "Rust Cargo 依赖缓存",
  gradle_cache: "Gradle 构建缓存",
  maven_cache: "Maven 本地仓库缓存",
  ide_cache: "VS Code / Cursor 编辑器缓存",
  windows_update_cache: "Windows 更新下载缓存",
  delivery_optimization: "Windows 传递优化缓存",
  thumb_cache: "资源管理器缩略图缓存",
  minidump: "系统蓝屏转储日志",
  dism_winsxs: "WinSxS 组件存储官方清理",
  duplicate_cleaner: "重复文件查重清理",
};

export function formatRuleIdLabel(id: string): string {
  return RULE_NAME_MAP[id] ?? id;
}

export function formatCleanModeBadge(
  cleanMode?: string | null,
  dryRun?: boolean
): { label: string; className: string } {
  if (dryRun || cleanMode === "dry_run") {
    return {
      label: "模拟试跑",
      className: "border-sky-500/30 bg-sky-500/15 text-sky-300",
    };
  }
  if (cleanMode === "permanent") {
    return {
      label: "彻底删除",
      className: "border-rose-500/30 bg-rose-500/15 text-rose-300",
    };
  }
  return {
    label: "移入回收站",
    className: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
  };
}
