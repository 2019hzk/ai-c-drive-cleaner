import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Bot,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSearch,
  HardDrive,
  PieChart,
  PlugZap,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { AiProgressPanel } from "../components/AiProgressPanel";
import { AiVerdictMetrics } from "../components/AiVerdictMetrics";
import { RootDirPieChart } from "../components/RootDirPieChart";
import {
  aiExplainRootDirs,
  aiGenerateHealthReport,
  aiInspectDirectory,
  aiPlanGoalCleanup,
  aiTestConnection,
  analyzeDisk,
  DEFAULT_AI_SETTINGS,
  getConfig,
  listDrives,
  openExternalUrl,
  openInExplorer,
  pickFolderDialog,
  saveConfig,
} from "../services/tauri";
import type {
  AiActionIntent,
  AiDirectoryVerdict,
  AiHealthReport,
  AppConfig,
  DecisionAction,
  DirectoryEntrySummary,
  DriveInfo,
  GoalPlanResult,
  RootDirExplanation,
} from "../types/cleaner";
import { getRiskMeta, stripPathQuotes } from "../utils/format";

interface AiAssistantPageProps {
  onRefreshOverview?: () => Promise<void>;
  onNavigateAction: (intent: AiActionIntent) => void;
}

const ACTION_LABELS: Record<DecisionAction, { text: string; cls: string }> = {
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

const GOAL_EXAMPLES = [
  "帮我安全腾出 20GB 空间，不要动工作文档和微信聊天记录",
  "我是开发者，想清理编译缓存和残留安装包，不要影响正在运行的软件",
  "C 盘空间紧张，帮我看看哪些大文件夹最适合无损搬家到 D 盘",
];

function detectGoalDriveLabel(prompt: string): string {
  const lower = prompt.toLowerCase();
  const hasC =
    lower.includes("系统盘") ||
    /(?:^|[^a-z0-9])c\s*(?:盘|:|：)/i.test(prompt);
  const nonCMatch = prompt.match(/(?:^|[^a-z0-9])([d-z])\s*(?:盘|:|：)/i);
  if (nonCMatch && !hasC) {
    return `${nonCMatch[1].toUpperCase()} 盘`;
  }
  if (nonCMatch && hasC) {
    return "本机磁盘";
  }
  return "C 盘";
}

function isLocalEndpoint(baseUrl: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(baseUrl.trim());
}

export function AiAssistantPage({ onNavigateAction }: AiAssistantPageProps) {
  const [config, setConfig] = useState<AppConfig>({
    whitelist: [],
    defaultToRecycleBin: true,
    ai: DEFAULT_AI_SETTINGS,
  });
  const [showLlmKey, setShowLlmKey] = useState(false);
  const [showDecisionKey, setShowDecisionKey] = useState(false);
  const [configOpen, setConfigOpen] = useState(true);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [testingWhich, setTestingWhich] = useState<"llm" | "decision" | null>(
    null
  );

  // Goal-Oriented AI Advisor (Real C-drive Snapshot + LLM)
  const [goalPrompt, setGoalPrompt] = useState("");
  const [planning, setPlanning] = useState(false);
  const [goalPlan, setGoalPlan] = useState<GoalPlanResult | null>(null);

  // Dual-Model Directory Inspector
  const [inspectPath, setInspectPath] = useState("");
  const [inspecting, setInspecting] = useState(false);
  const [verdict, setVerdict] = useState<AiDirectoryVerdict | null>(null);

  // Real-Data Health Report
  const [generatingReport, setGeneratingReport] = useState(false);
  const [report, setReport] = useState<AiHealthReport | null>(null);

  // Drive Root Directory Panorama (Pie Chart + LLM Guide)
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [panoramaDrive, setPanoramaDrive] = useState("C:\\");
  const [scanningRoot, setScanningRoot] = useState(false);
  const [rootDirs, setRootDirs] = useState<DirectoryEntrySummary[]>([]);
  const [rootTotalBytes, setRootTotalBytes] = useState(0);
  const [explainingRoot, setExplainingRoot] = useState(false);
  const [rootExplanations, setRootExplanations] = useState<
    Record<string, RootDirExplanation>
  >({});
  const [subTab, setSubTab] = useState<"panorama" | "advisor" | "inspect">(
    "advisor"
  );
  const [autoScannedPanorama, setAutoScannedPanorama] = useState(false);

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getConfig().then((cfg) => {
      setConfig(cfg);
      if (
        cfg.ai.llm.apiKey ||
        cfg.ai.decisionModel.apiKey ||
        isLocalEndpoint(cfg.ai.llm.baseUrl)
      ) {
        setConfigOpen(false);
      }
    });
    listDrives()
      .then(setDrives)
      .catch(() => {});
  }, []);

  const ensureLlmKeyConfigured = (): boolean => {
    if (!config.ai.llm.apiKey.trim() && !isLocalEndpoint(config.ai.llm.baseUrl)) {
      setConfigOpen(true);
      setError(
        "尚未填写「通用大模型」访问密钥（或切换为本地 Ollama 离线模式）。已为你自动展开上方配置面板。"
      );
      return false;
    }
    return true;
  };

  const ensureAnyModelKeyConfigured = (): boolean => {
    const activeDecision = config.ai.useSeparateDecisionModel
      ? config.ai.decisionModel
      : config.ai.llm;
    const hasDecision =
      Boolean(activeDecision.apiKey.trim()) ||
      isLocalEndpoint(activeDecision.baseUrl);
    const hasLlm =
      Boolean(config.ai.llm.apiKey.trim()) ||
      isLocalEndpoint(config.ai.llm.baseUrl);
    if (!hasDecision && !hasLlm) {
      setConfigOpen(true);
      setError(
        "尚未填写模型访问密钥（或切换为本地 Ollama 离线模式）。已为你自动展开上方配置面板。"
      );
      return false;
    }
    return true;
  };

  const handleSaveConfig = async () => {
    setError(null);
    await saveConfig(config);
    setSaveMsg("模型配置已安全保存到本机（不会写入代码仓库）");
    setTimeout(() => setSaveMsg(null), 3000);
  };

  const handleTest = async (which: "llm" | "decision") => {
    setTestingWhich(which);
    setTestMsg(null);
    setError(null);
    try {
      const endpoint =
        which === "llm" ? config.ai.llm : config.ai.decisionModel;
      const msg = await aiTestConnection(endpoint);
      setTestMsg(msg);
    } catch (err) {
      setError(String(err));
    } finally {
      setTestingWhich(null);
    }
  };

  const handleGoalPlan = async () => {
    if (!goalPrompt.trim()) return;
    if (drives.length > 0) {
      const mentioned = Array.from(
        goalPrompt.matchAll(/(?:^|[^a-z0-9])([a-z])\s*(?:盘|:|：)/gi),
        (m) => m[1].toUpperCase()
      );
      const uniqueMentioned = Array.from(new Set(mentioned));
      const existingLetters = new Set(
        drives.map((d) => d.mountPoint.slice(0, 1).toUpperCase())
      );
      const missing = uniqueMentioned.filter((ch) => !existingLetters.has(ch));
      if (missing.length > 0) {
        setError(
          `未在本机检测到 ${missing.map((c) => `${c} 盘`).join("、")}（当前可用磁盘：${drives.map((d) => d.mountPoint).join("、")}），请确认盘符是否正确或外接硬盘已连接。`
        );
        return;
      }
    }
    if (!ensureLlmKeyConfigured()) return;
    setPlanning(true);
    setError(null);
    try {
      await saveConfig(config);
      const res = await aiPlanGoalCleanup(goalPrompt);
      setGoalPlan(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setPlanning(false);
    }
  };

  const handleInspect = async () => {
    const cleaned = stripPathQuotes(inspectPath);
    if (!cleaned) return;
    if (!ensureAnyModelKeyConfigured()) return;
    setInspectPath(cleaned);
    setInspecting(true);
    setError(null);
    try {
      await saveConfig(config);
      const res = await aiInspectDirectory(cleaned);
      setVerdict(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setInspecting(false);
    }
  };

  const handleScanRootPanorama = async (driveOverride?: string) => {
    const targetDrive = driveOverride ?? panoramaDrive;
    if (driveOverride && driveOverride !== panoramaDrive) {
      setPanoramaDrive(driveOverride);
      setRootExplanations({});
    }
    setScanningRoot(true);
    setError(null);
    try {
      const res = await analyzeDisk(targetDrive, 100);
      setRootDirs(res.directories);
      setRootTotalBytes(res.totalScannedBytes);
    } catch (err) {
      setError(String(err));
    } finally {
      setScanningRoot(false);
    }
  };

  useEffect(() => {
    if (
      subTab === "panorama" &&
      !autoScannedPanorama &&
      rootDirs.length === 0 &&
      !scanningRoot
    ) {
      setAutoScannedPanorama(true);
      handleScanRootPanorama();
    }
  }, [subTab]);

  const handleExplainRootDirs = async () => {
    if (rootDirs.length === 0) return;
    if (!ensureLlmKeyConfigured()) return;
    setExplainingRoot(true);
    setError(null);
    try {
      await saveConfig(config);
      const list = await aiExplainRootDirs(rootDirs.slice(0, 12));
      const map: Record<string, RootDirExplanation> = {};
      for (const item of list) {
        map[item.name.toLowerCase()] = item;
        map[item.path.toLowerCase()] = item;
      }
      setRootExplanations(map);
    } catch (err) {
      setError(String(err));
    } finally {
      setExplainingRoot(false);
    }
  };

  const handleHealthReport = async () => {
    if (!ensureLlmKeyConfigured()) return;
    setGeneratingReport(true);
    setError(null);
    try {
      await saveConfig(config);
      const res = await aiGenerateHealthReport();
      setReport(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setGeneratingReport(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Model Settings Accordion */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-white">
              <Bot className="h-5 w-5 text-sky-400" />
              AI 决策助手
            </h2>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-400">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              仅发送脱敏路径统计，绝不上传文件内容；AI 建议强制经过内置安全守卫校验
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1">
              {[
                { key: "panorama" as const, label: "全景图鉴", icon: PieChart },
                { key: "advisor" as const, label: "瘦身顾问", icon: Sparkles },
                {
                  key: "inspect" as const,
                  label: "目录鉴定",
                  icon: FolderSearch,
                },
              ].map((t) => {
                const Icon = t.icon;
                const active = subTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setSubTab(t.key)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                        : "text-slate-400 hover:bg-slate-800/80 hover:text-slate-200"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => setConfigOpen((v) => !v)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs text-slate-200 hover:bg-slate-700"
            >
              {configOpen ? "收起模型配置" : "展开双模型配置"}
            </button>
          </div>
        </div>

        {configOpen && (
          <div className="mt-5 space-y-5 border-t border-slate-800 pt-5">
            {/* 1. General Model Config */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-sky-300">
                    1. 通用大模型（用于瘦身方案规划、深度目录解读与健康体检）
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      openExternalUrl("https://platform.deepseek.com/api_keys")
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300 transition hover:bg-sky-500/20"
                    title="前往 DeepSeek 开放平台申请密钥"
                  >
                    <ExternalLink className="h-3 w-3" />
                    申请密钥指南
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const usingLocal = isLocalEndpoint(config.ai.llm.baseUrl);
                      setConfig({
                        ...config,
                        ai: {
                          ...config.ai,
                          useSeparateDecisionModel: usingLocal ? true : false,
                          llm: usingLocal
                            ? { ...DEFAULT_AI_SETTINGS.llm }
                            : {
                                baseUrl: "http://127.0.0.1:11434/v1",
                                apiKey: "",
                                model: "qwen2.5:7b",
                              },
                        },
                      });
                      setSaveMsg(
                        usingLocal
                          ? "已切回 DeepSeek 云端默认配置，请填入密钥后保存"
                          : "已切换为本地 Ollama 离线预设（无需密钥），请确认本机已运行 Ollama 后保存"
                      );
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300 transition hover:bg-emerald-500/20"
                    title="一键切换本地 Ollama 完全离线免费模型，无需 API 密钥"
                  >
                    {isLocalEndpoint(config.ai.llm.baseUrl)
                      ? "切回 DeepSeek 默认"
                      : "本地 Ollama（离线免费）"}
                  </button>
                </div>
                <button
                  onClick={() => handleTest("llm")}
                  disabled={testingWhich !== null}
                  className="inline-flex items-center gap-1 rounded bg-sky-500/20 px-2.5 py-1 text-[11px] text-sky-300 hover:bg-sky-500/30"
                >
                  <PlugZap className="h-3 w-3" />
                  {testingWhich === "llm" ? "测试中..." : "测试连通性"}
                </button>
              </div>

              <div className="grid gap-3 md:grid-cols-3">
                <input
                  value={config.ai.llm.baseUrl}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      ai: {
                        ...config.ai,
                        llm: { ...config.ai.llm, baseUrl: e.target.value },
                      },
                    })
                  }
                  placeholder="接口地址 (如 https://api.deepseek.com)"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-sky-500"
                />
                <div className="relative">
                  <input
                    type={showLlmKey ? "text" : "password"}
                    value={config.ai.llm.apiKey}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        ai: {
                          ...config.ai,
                          llm: { ...config.ai.llm, apiKey: e.target.value },
                        },
                      })
                    }
                    placeholder="访问密钥 (如 sk-...)"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pr-8 pl-3 text-xs text-white outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLlmKey((v) => !v)}
                    className="absolute top-2 right-2 text-slate-400 hover:text-white"
                  >
                    {showLlmKey ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <input
                  value={config.ai.llm.model}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      ai: {
                        ...config.ai,
                        llm: { ...config.ai.llm, model: e.target.value },
                      },
                    })
                  }
                  placeholder="模型名称 (如 deepseek-flash)"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-sky-500"
                />
              </div>
            </div>

            {/* 2. Separate Decision Model */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-violet-300">
                    <input
                      type="checkbox"
                      checked={config.ai.useSeparateDecisionModel}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          ai: {
                            ...config.ai,
                            useSeparateDecisionModel: e.target.checked,
                          },
                        })
                      }
                      className="accent-violet-500"
                    />
                    2. 独立配置智能决策模型（阿里云百炼 · 用于毫秒级批量快筛与风险打分）
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      openExternalUrl("https://bailian.console.aliyun.com/")
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[11px] text-violet-300 transition hover:bg-violet-500/20"
                    title="前往阿里云百炼控制台申请密钥"
                  >
                    <ExternalLink className="h-3 w-3" />
                    申请密钥指南
                  </button>
                </div>
                {config.ai.useSeparateDecisionModel && (
                  <button
                    onClick={() => handleTest("decision")}
                    disabled={testingWhich !== null}
                    className="inline-flex items-center gap-1 rounded bg-violet-500/20 px-2.5 py-1 text-[11px] text-violet-300 hover:bg-violet-500/30"
                  >
                    <PlugZap className="h-3 w-3" />
                    {testingWhich === "decision" ? "测试中..." : "测试连通性"}
                  </button>
                )}
              </div>

              {config.ai.useSeparateDecisionModel && (
                <div className="grid gap-3 md:grid-cols-3">
                  <input
                    value={config.ai.decisionModel.baseUrl}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        ai: {
                          ...config.ai,
                          decisionModel: {
                            ...config.ai.decisionModel,
                            baseUrl: e.target.value,
                          },
                        },
                      })
                    }
                    placeholder="接口地址 (如 .../compatible-mode/v1/systemone)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-violet-500"
                  />
                  <div className="relative">
                    <input
                      type={showDecisionKey ? "text" : "password"}
                      value={config.ai.decisionModel.apiKey}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          ai: {
                            ...config.ai,
                            decisionModel: {
                              ...config.ai.decisionModel,
                              apiKey: e.target.value,
                            },
                          },
                        })
                      }
                      placeholder="百炼访问密钥 (sk-ws-...)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 py-2 pr-8 pl-3 text-xs text-white outline-none focus:border-violet-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDecisionKey((v) => !v)}
                      className="absolute top-2 right-2 text-slate-400 hover:text-white"
                    >
                      {showDecisionKey ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                  <input
                    value={config.ai.decisionModel.model}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        ai: {
                          ...config.ai,
                          decisionModel: {
                            ...config.ai.decisionModel,
                            model: e.target.value,
                          },
                        },
                      })
                    }
                    placeholder="模型名称 (decision-model-preview)"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-violet-500"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-emerald-400">
                {saveMsg || testMsg}
              </div>
              <button
                onClick={handleSaveConfig}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                <Save className="h-3.5 w-3.5" />
                保存配置到本机
              </button>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs whitespace-pre-wrap text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Sub-tab 1: Drive Root Directory Panorama Pie Chart + AI Plain-Chinese Guide */}
      {subTab === "panorama" && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 font-semibold text-white">
                <PieChart className="h-4 w-4 text-sky-400" />
                {panoramaDrive.replace(/\\+$/, "")} 盘根目录全景占比与目录作用图鉴
              </h3>
              <p className="mt-1 text-xs text-slate-400">
                支持切换本机任意磁盘，先看清根目录下每个文件夹占了多大、是什么产生的、能不能动，再清理更放心。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {drives.length > 1 && (
                <div className="inline-flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-950/80 p-1">
                  {drives.map((d) => {
                    const label = d.mountPoint.replace(/\\+$/, "");
                    const active =
                      panoramaDrive.toUpperCase() ===
                      d.mountPoint.toUpperCase();
                    return (
                      <button
                        key={d.mountPoint}
                        type="button"
                        disabled={scanningRoot}
                        onClick={() => handleScanRootPanorama(d.mountPoint)}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${
                          active
                            ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                            : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        }`}
                      >
                        <HardDrive className="h-3 w-3" />
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
              <button
                onClick={() => handleScanRootPanorama()}
                disabled={scanningRoot}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${scanningRoot ? "animate-spin" : ""}`}
                />
                {scanningRoot
                  ? `正在扫描 ${panoramaDrive.replace(/\\+$/, "")}...`
                  : rootDirs.length > 0
                    ? "重新扫描全景"
                    : "扫描磁盘全景"}
              </button>
              {rootDirs.length > 0 && (
                <button
                  onClick={handleExplainRootDirs}
                  disabled={explainingRoot}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-violet-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-400 disabled:opacity-40"
                  title="调用通用大模型结合样本文件深度解读每个目录（尤其是非标准第三方目录）"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {explainingRoot ? "AI 解读中..." : "AI 解读目录作用"}
                </button>
              )}
            </div>
          </div>

          {scanningRoot && (
            <div className="mb-4">
              <AiProgressPanel
                title={`正在只读扫描 ${panoramaDrive} 根目录全景...`}
                accent="sky"
                stages={[
                  `并行遍历 ${panoramaDrive} 根目录一级文件夹`,
                  "统计各目录真实占用体积与文件数",
                  "生成环形占比图与目录用途说明",
                ]}
              />
            </div>
          )}

          {explainingRoot && (
            <div className="mb-4">
              <AiProgressPanel
                title={`通用大模型正在深度解读 ${panoramaDrive} 各目录作用...`}
                accent="violet"
                stages={[
                  "提取非标准第三方目录的脱敏样本信息（不读文件内容）",
                  "发送脱敏统计至通用大模型生成目录作用解读",
                  "经内置安全守卫校验风险标签与禁删保护",
                ]}
              />
            </div>
          )}

          {rootDirs.length > 0 ? (
            <div className="space-y-4">
              <RootDirPieChart
                driveLabel={`${panoramaDrive.replace(/\\+$/, "")} `}
                dirs={rootDirs}
                totalBytes={rootTotalBytes}
                explanations={rootExplanations}
                onOpenExplorer={(p) => openInExplorer(p)}
                onDrillDown={(dir) =>
                  onNavigateAction({
                    nonce: Date.now(),
                    targetTab: "analyzer",
                    title: `查看 ${dir.name} 目录空间详情`,
                    reason: `从 ${panoramaDrive} 根目录全景图下钻分析`,
                    targetPath: dir.path,
                  })
                }
              />
              <div className="flex justify-end border-t border-slate-800/80 pt-3">
                <button
                  type="button"
                  onClick={() => setSubTab("advisor")}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500/15 px-4 py-2 text-xs font-medium text-sky-300 ring-1 ring-sky-500/30 hover:bg-sky-500/25"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  看懂目录了？前往「瘦身顾问」定制清理方案 →
                </button>
              </div>
            </div>
          ) : !scanningRoot ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 py-14 text-center text-xs text-slate-400">
              点击右上角「扫描 C 盘全景」，生成 C 盘根目录环形占比图与用途说明（只读扫描，约 2~5 秒）
            </div>
          ) : null}
        </div>
      )}

      {/* Sub-tab 2: Goal-Oriented AI Advisor + Integrated Health Check */}
      {subTab === "advisor" && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 font-semibold text-white">
                  <Sparkles className="h-4 w-4 text-sky-400" />
                  AI 智能瘦身总顾问（目标导向）
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  用一句话描述你想排查的问题、空间目标或不想动的内容，AI 会结合本机真实占用情况为你分析并生成安全方案。
                </p>
              </div>
              <button
                onClick={handleHealthReport}
                disabled={generatingReport}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40"
              >
                <Activity className="h-3.5 w-3.5" />
                {generatingReport ? "实测体检中..." : "一键体检评分"}
              </button>
            </div>

            <div className="mt-4 flex gap-2">
              <input
                value={goalPrompt}
                onChange={(e) => setGoalPrompt(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleGoalPlan()}
                placeholder="例如：帮我安全腾出 20GB 空间，不要动工作文档和微信聊天记录"
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-sky-500"
              />
              <button
                onClick={handleGoalPlan}
                disabled={planning || !goalPrompt.trim()}
                className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                {planning ? "正在实测并定制方案..." : "实测并生成方案"}
              </button>
            </div>

            <div className="mt-2.5 flex flex-wrap gap-2">
              {GOAL_EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  onClick={() => setGoalPrompt(ex)}
                  className="rounded-lg bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                >
                  {ex}
                </button>
              ))}
            </div>

            {planning && (() => {
              const targetLabel = detectGoalDriveLabel(goalPrompt);
              return (
                <div className="mt-4">
                  <AiProgressPanel
                    title={`AI 智能瘦身总顾问正在分析 ${targetLabel}...`}
                    accent="sky"
                    stages={[
                      `正在只读扫描本机 ${targetLabel} 真实占用数据`,
                      "结合你的问题整理占用排行与处理建议",
                      "经内置安全守卫校验并生成一键联动操作",
                    ]}
                  />
                </div>
              );
            })()}

            {generatingReport && (
              <div className="mt-4">
                <AiProgressPanel
                  title="正在基于本机真实数据生成 C 盘深度体检报告..."
                  accent="emerald"
                  stages={[
                    "采集 C 盘容量、缓存与大目录真实快照",
                    "通用大模型综合评估健康分与前 3 项瘦身建议",
                  ]}
                />
              </div>
            )}
          </div>

          {/* Independent Card 2: AI Generated Diagnosis & Action Plan */}
          {goalPlan && (
            <div className="space-y-5 rounded-2xl border border-slate-800 bg-slate-900/60 p-6 text-xs">
              {/* Conclusion Header */}
              <div className="space-y-2.5 border-b border-slate-800 pb-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-300">
                      诊断结论
                    </span>
                    <p className="text-sm font-semibold text-white">
                      {goalPlan.goalSummary}
                    </p>
                  </div>
                  {goalPlan.estimatedTotalSavings &&
                    /[1-9]\d*(\.\d+)?\s*(kb|mb|gb|tb)/i.test(
                      goalPlan.estimatedTotalSavings
                    ) && (
                      <span className="shrink-0 rounded-lg bg-emerald-500/15 px-3 py-1 font-semibold text-emerald-300">
                        预计可释放：{goalPlan.estimatedTotalSavings}
                      </span>
                    )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>{goalPlan.scannedSummary}</span>
                  <span className="font-mono text-slate-500">
                    模型：{goalPlan.modelUsed}
                  </span>
                </div>
              </div>

              {/* Detail Sections: Ranking + Actionable Suggestions */}
              <div className="space-y-4">
                {/* Part 1: Top 3 Usage Ranking */}
                {goalPlan.findings && goalPlan.findings.length > 0 && (
                  <div className="space-y-2 rounded-xl border border-sky-500/20 bg-sky-500/5 p-3.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-sky-300">
                        占用排行（前 {goalPlan.findings.length} 项）
                      </span>
                      <span className="text-[11px] text-slate-400">
                        仅查看，不修改文件
                      </span>
                    </div>
                    <div className="space-y-2">
                      {goalPlan.findings.map((item, idx) => (
                        <div
                          key={idx}
                          className="flex items-start justify-between gap-3 rounded-lg border border-slate-800/90 bg-slate-900/80 px-3 py-2.5"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-sky-500/20 text-[11px] font-bold text-sky-300">
                                {idx + 1}
                              </span>
                              <span className="font-semibold text-white">
                                {item.name}
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                                {item.sizeLabel}
                              </span>
                            </div>
                            <p className="text-slate-300">{item.note}</p>
                            {item.path && (
                              <p className="truncate font-mono text-[11px] text-slate-500">
                                {item.path}
                              </p>
                            )}
                          </div>
                          {item.path && (
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                onClick={() =>
                                  onNavigateAction({
                                    nonce: Date.now(),
                                    targetTab: "analyzer",
                                    title: `查看 ${item.name} 占用详情`,
                                    reason: item.note,
                                    targetPath: item.path,
                                  })
                                }
                                className="rounded bg-sky-500/15 px-2 py-1 text-[11px] text-sky-300 hover:bg-sky-500/25"
                              >
                                空间分析
                              </button>
                              <button
                                onClick={() => openInExplorer(item.path!)}
                                className="rounded bg-slate-800 p-1 text-slate-300 hover:text-sky-300"
                                title="在资源管理器中定位"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Part 2: Actionable Suggestions */}
                <div className="space-y-2.5 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-emerald-300">
                      处理建议
                    </span>
                    <span className="text-[11px] text-slate-400">
                      先确认，再安全操作
                    </span>
                  </div>
                  {goalPlan.steps.map((step, i) => (
                    <div
                      key={i}
                      className="rounded-lg border border-slate-800/90 bg-slate-900/80 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-100">
                              {i + 1}. {step.title}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] ${getRiskMeta(step.riskLevel).className}`}
                            >
                              {getRiskMeta(step.riskLevel).label}
                            </span>
                            {(() => {
                              const isViewOnly =
                                step.targetTab === "analyzer" &&
                                (step.action === "keep" ||
                                  step.action === "ask_user");
                              const badge = isViewOnly
                                ? {
                                    text: "查看空间详情",
                                    cls: "bg-sky-500/15 text-sky-300 border-sky-500/30",
                                  }
                                : ACTION_LABELS[step.action];
                              const savings = step.estimatedSavings?.trim() ?? "";
                              const hasNumericSavings =
                                /[1-9]\d*(\.\d+)?\s*(kb|mb|gb|tb)/i.test(savings);
                              return (
                                <>
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] ${badge.cls}`}
                                  >
                                    {badge.text}
                                  </span>
                                  {hasNumericSavings && (
                                    <span className="font-medium text-emerald-400">
                                      {savings}
                                    </span>
                                  )}
                                </>
                              );
                            })()}
                          </div>
                          <p className="text-slate-300">{step.reason}</p>
                          {step.targetPath && (
                            <div className="flex items-center gap-2 pt-0.5">
                              <span className="font-mono text-[11px] text-slate-400">
                                {step.targetPath}
                              </span>
                              <button
                                onClick={() => openInExplorer(step.targetPath!)}
                                className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                                title="在资源管理器中定位该目录"
                              >
                                <FolderOpen className="h-3.5 w-3.5" />
                                定位
                              </button>
                            </div>
                          )}
                          {step.safetyOverrideNote && (
                            <div className="mt-1 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-rose-200">
                              {step.safetyOverrideNote}
                            </div>
                          )}
                        </div>
                        <button
                          onClick={() =>
                            onNavigateAction({
                              nonce: Date.now(),
                              targetTab: step.targetTab,
                              title: step.title,
                              reason: step.reason,
                              targetPath: step.targetPath,
                            })
                          }
                          className={`shrink-0 rounded-lg px-3 py-1.5 font-medium transition ${
                            step.targetTab === "analyzer"
                              ? "bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                              : step.targetTab === "migrator"
                                ? "bg-violet-500/15 text-violet-300 hover:bg-violet-500/25"
                                : "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                          }`}
                        >
                          {step.targetTab === "analyzer"
                            ? "空间分析"
                            : step.targetTab === "migrator"
                              ? "前往搬家"
                              : step.targetTab === "duplicates"
                                ? "前往查重"
                                : "前往清理"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {report && (
            <div className="rounded-2xl border border-emerald-500/25 bg-slate-900/60 p-5 text-xs">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-white">
                  <Activity className="h-4 w-4 text-emerald-400" />C 盘真实数据体检报告
                </div>
                <span className="rounded-lg bg-sky-500/20 px-2.5 py-1 text-sm font-bold text-sky-300">
                  {report.score} 分
                </span>
              </div>
              {report.scannedSummary && (
                <p className="mb-2.5 rounded-lg bg-slate-950/70 px-3 py-1.5 text-[11px] text-slate-400">
                  {report.scannedSummary}
                </p>
              )}
              <p className="mb-3 font-medium text-slate-100">
                {report.headline}
              </p>
              <div className="space-y-2">
                {report.recommendations.map((rec, i) => (
                  <div
                    key={i}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-medium text-slate-100">
                        {i + 1}. {rec.title}{" "}
                        <span className="text-emerald-400">
                          ({rec.estimatedSavings})
                        </span>
                      </p>
                      <p className="text-slate-400">{rec.reason}</p>
                      {rec.targetPath && (
                        <button
                          onClick={() => openInExplorer(rec.targetPath!)}
                          className="inline-flex items-center gap-1 pt-0.5 font-mono text-[11px] text-sky-400 hover:text-sky-300"
                        >
                          <FolderOpen className="h-3 w-3" />
                          {rec.targetPath}
                        </button>
                      )}
                    </div>
                    <button
                      onClick={() =>
                        onNavigateAction({
                          nonce: Date.now(),
                          targetTab: rec.targetTab,
                          title: rec.title,
                          reason: rec.reason,
                          targetPath: rec.targetPath,
                        })
                      }
                      className="shrink-0 rounded bg-sky-500/15 px-2.5 py-1 text-sky-300 hover:bg-sky-500/25"
                    >
                      前往处理
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: Unknown Directory Dual-Model Inspector */}
      {subTab === "inspect" && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <h3 className="flex items-center gap-2 font-semibold text-white">
            <FolderSearch className="h-4 w-4 text-violet-400" />
            未知目录双模型深度鉴定
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            先由智能决策模型快速评估安全概率与风险分，再由通用大模型结合真实文件名给出深度解读；系统受保护目录强制由安全守卫兜底。
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            <input
              value={inspectPath}
              onChange={(e) => setInspectPath(stripPathQuotes(e.target.value))}
              onKeyDown={(e) => e.key === "Enter" && handleInspect()}
              placeholder="输入或浏览选择看不懂的 C 盘目录，例如 C:\ProgramData\Package Cache"
              className="min-w-64 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-violet-500"
            />
            <button
              type="button"
              onClick={async () => {
                const picked = await pickFolderDialog(
                  inspectPath || "C:\\",
                  "选择需要 AI 深度鉴定的文件夹"
                );
                if (picked) setInspectPath(picked);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-200 hover:border-violet-500/40 hover:text-violet-200"
              title="浏览选择文件夹"
            >
              <FolderOpen className="h-4 w-4 text-violet-400" />
              浏览
            </button>
            <button
              onClick={handleInspect}
              disabled={inspecting || !inspectPath.trim()}
              className="shrink-0 rounded-xl bg-violet-500 px-5 py-2.5 text-sm font-semibold text-white hover:bg-violet-400 disabled:opacity-40"
            >
              {inspecting ? "双模型分析中..." : "深度鉴定"}
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-2">
            {[
              "C:\\ProgramData\\Package Cache",
              "C:\\EdgeViewCache",
              "C:\\Users\\Administrator\\AppData\\Local\\Temp",
            ].map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setInspectPath(p)}
                className="rounded-lg bg-slate-800/80 px-2.5 py-1 font-mono text-[11px] text-slate-300 hover:bg-slate-700"
              >
                {p}
              </button>
            ))}
          </div>

          {inspecting && (
            <div className="mt-4">
              <AiProgressPanel
                title="双模型正在协同深度鉴定该目录..."
                accent="violet"
                stages={[
                  "提取脱敏目录结构与后缀分布（绝不读取文件内容）",
                  "智能决策模型快速评估安全概率与风险分",
                  "通用大模型结合样本文件名生成深度解读",
                ]}
              />
            </div>
          )}

          {verdict && (
            <div className="mt-5 space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-white">
                    {verdict.appOwner}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] ${getRiskMeta(verdict.riskLevel).className}`}
                  >
                    {getRiskMeta(verdict.riskLevel).label}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] ${ACTION_LABELS[verdict.action].cls}`}
                  >
                    {ACTION_LABELS[verdict.action].text}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {verdict.action !== "keep" &&
                    !/^[a-zA-Z]:\\?$/.test(verdict.path.trim()) && (
                      <button
                        type="button"
                        onClick={() =>
                          onNavigateAction({
                            nonce: Date.now(),
                            targetTab: "migrator",
                            targetPath: verdict.path,
                            title: `无损搬家：${verdict.appOwner}`,
                            reason: verdict.summary,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-violet-500/20 px-2.5 py-1 text-[11px] font-medium text-violet-200 ring-1 ring-violet-500/40 hover:bg-violet-500/30"
                      >
                        <ArrowRightLeft className="h-3 w-3" />
                        搬家此目录
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => openInExplorer(verdict.path)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/70 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                  >
                    <FolderOpen className="h-3 w-3 text-sky-400" />
                    定位
                  </button>
                </div>
              </div>
              <p className="text-sm leading-relaxed text-slate-100">
                {verdict.summary}
              </p>
              <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-100/95">
                <span className="font-semibold text-amber-300">
                  影响与注意事项：
                </span>
                {verdict.sideEffects}
              </div>
              {verdict.safetyOverrideNote && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200">
                  {verdict.safetyOverrideNote}
                </div>
              )}
              <AiVerdictMetrics verdict={verdict} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
