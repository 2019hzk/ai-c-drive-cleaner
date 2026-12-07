import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRightLeft,
  Bot,
  Copy,
  HardDrive,
  MessageSquare,
  PieChart,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { AiAssistantPage } from "./pages/AiAssistantPage";
import { AnalyzerPage } from "./pages/AnalyzerPage";
import { CleanerPage } from "./pages/CleanerPage";
import { DuplicatesPage } from "./pages/DuplicatesPage";
import { MigratorPage } from "./pages/MigratorPage";
import { SettingsLogsPage } from "./pages/SettingsLogsPage";
import { SocialCleanPage } from "./pages/SocialCleanPage";
import {
  getDiskOverview,
  isTauriRuntime,
  relaunchAdmin,
} from "./services/tauri";
import type { AiActionIntent, DiskOverview } from "./types/cleaner";
import { formatBytes } from "./utils/format";

type TabKey =
  | "cleaner"
  | "ai"
  | "social"
  | "migrator"
  | "duplicates"
  | "analyzer"
  | "settings";

export function App() {
  const [tab, setTab] = useState<TabKey>("cleaner");
  const [overview, setOverview] = useState<DiskOverview | null>(null);
  const [refreshingDisk, setRefreshingDisk] = useState(false);
  const [actionIntent, setActionIntent] = useState<AiActionIntent | null>(null);
  const [manualNavNonce, setManualNavNonce] = useState(0);
  const [returnToTab, setReturnToTab] = useState<{
    key: TabKey;
    label: string;
  } | null>(null);

  const navItems: { key: TabKey; label: string; icon: typeof Sparkles }[] = [
    { key: "cleaner", label: "安全清理", icon: Sparkles },
    { key: "ai", label: "AI 决策助手", icon: Bot },
    { key: "social", label: "微信 / QQ 专清", icon: MessageSquare },
    { key: "migrator", label: "C 盘无损搬家", icon: ArrowRightLeft },
    { key: "duplicates", label: "重复文件查重", icon: Copy },
    { key: "analyzer", label: "空间分析与瘦身", icon: PieChart },
    { key: "settings", label: "白名单与日志", icon: SlidersHorizontal },
  ];

  const handleNavigateAction = (intent: AiActionIntent) => {
    const validTabs: TabKey[] = [
      "cleaner",
      "social",
      "migrator",
      "duplicates",
      "analyzer",
      "settings",
    ];
    const dest: TabKey = validTabs.includes(intent.targetTab as TabKey)
      ? (intent.targetTab as TabKey)
      : "cleaner";
    if (dest !== tab) {
      const curItem = navItems.find((i) => i.key === tab);
      if (curItem) {
        setReturnToTab({ key: curItem.key, label: curItem.label });
      }
    }
    setActionIntent({ ...intent, targetTab: dest });
    setTab(dest);
  };

  const refreshOverview = async () => {
    setRefreshingDisk(true);
    try {
      const data = await getDiskOverview();
      setOverview(data);
    } finally {
      setRefreshingDisk(false);
    }
  };

  useEffect(() => {
    refreshOverview();
  }, []);

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-800/80 bg-slate-900/50 p-4">
        <div className="mb-8 flex items-center gap-3 px-2 pt-1">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-500/20 text-sky-400 ring-1 ring-sky-500/30">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold text-white">C 盘清理助手</h1>
            <p className="text-[11px] text-slate-400">v0.5 · 智能清理</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => {
                  setActionIntent(null);
                  setReturnToTab(null);
                  setManualNavNonce((n) => n + 1);
                  setTab(item.key);
                }}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30"
                    : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Persistent C-Drive Space Mini Gauge & Admin Status */}
        <div className="space-y-3 border-t border-slate-800 pt-4 text-xs">
          {overview && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-300">C 盘可用空间</span>
                <button
                  type="button"
                  onClick={refreshOverview}
                  title="刷新 C 盘实时剩余空间"
                  className="text-slate-400 transition hover:text-sky-300"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${refreshingDisk ? "animate-spin text-sky-400" : ""}`}
                  />
                </button>
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-sm font-bold text-emerald-300">
                  {formatBytes(overview.availableBytes)}
                </span>
                <span className="text-[11px] text-slate-500">
                  共 {formatBytes(overview.totalBytes)}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all duration-500 ${
                    overview.usagePercent >= 88
                      ? "bg-rose-500"
                      : overview.usagePercent >= 72
                        ? "bg-amber-400"
                        : "bg-sky-400"
                  }`}
                  style={{
                    width: `${Math.min(100, Math.max(2, overview.usagePercent))}%`,
                  }}
                />
              </div>
              <p className="mt-1.5 text-[10px] text-slate-500">
                已用 {overview.usagePercent.toFixed(1)}%（清理或搬家后实时更新）
              </p>
            </div>
          )}

          {!isTauriRuntime() && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">
              当前为浏览器 UI 预览模式
            </div>
          )}
          {overview?.isAdmin ? (
            <div className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-emerald-300">
              <ShieldCheck className="h-4 w-4" />
              管理员权限已启用
            </div>
          ) : (
            <button
              onClick={() => relaunchAdmin()}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-slate-300 transition hover:border-amber-500/40 hover:text-amber-200"
            >
              <ShieldAlert className="h-4 w-4 text-amber-400" />
              以管理员身份重启
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6 lg:p-8">
        <div className="mx-auto max-w-5xl">
          {returnToTab && returnToTab.key !== tab && (
            <div className="mb-4 flex items-center">
              <button
                type="button"
                onClick={() => {
                  const target = returnToTab.key;
                  setReturnToTab(null);
                  setTab(target);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-sky-500/40 hover:text-sky-300"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                返回「{returnToTab.label}」（保留刚才的浏览位置）
              </button>
            </div>
          )}
          <div className={tab === "ai" ? "" : "hidden"}>
            <AiAssistantPage
              onRefreshOverview={refreshOverview}
              onNavigateAction={handleNavigateAction}
            />
          </div>
          <div className={tab === "analyzer" ? "" : "hidden"}>
            <AnalyzerPage
              onRefreshOverview={refreshOverview}
              actionIntent={
                actionIntent?.targetTab === "analyzer" ? actionIntent : null
              }
              onClearIntent={() => setActionIntent(null)}
              onNavigateAction={handleNavigateAction}
            />
          </div>
          {tab === "cleaner" && (
            <CleanerPage
              overview={overview}
              onRefreshOverview={refreshOverview}
              actionIntent={
                actionIntent?.targetTab === "cleaner" ? actionIntent : null
              }
              onClearIntent={() => setActionIntent(null)}
              resetNonce={manualNavNonce}
            />
          )}
          {tab === "social" && (
            <SocialCleanPage
              onRefreshOverview={refreshOverview}
              actionIntent={
                actionIntent?.targetTab === "social" ? actionIntent : null
              }
              onClearIntent={() => setActionIntent(null)}
            />
          )}
          {tab === "migrator" && (
            <MigratorPage
              onRefreshOverview={refreshOverview}
              actionIntent={
                actionIntent?.targetTab === "migrator" ? actionIntent : null
              }
              onClearIntent={() => setActionIntent(null)}
              resetNonce={manualNavNonce}
            />
          )}
          {tab === "duplicates" && (
            <DuplicatesPage
              onRefreshOverview={refreshOverview}
              actionIntent={
                actionIntent?.targetTab === "duplicates" ? actionIntent : null
              }
              onClearIntent={() => setActionIntent(null)}
            />
          )}
          {tab === "settings" && <SettingsLogsPage />}
        </div>
      </main>
    </div>
  );
}

export default App;
