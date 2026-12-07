<div align="center">

# C 盘空间清理助手 (C-Drive Cleaner)

**开源、轻量、安全优先的 Windows 磁盘瘦身与无损搬家助手**
**Rust + Tauri v2 原生驱动 · 双模型 AI 决策闭环 · 确定性安全守卫一票否决**

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](#)
[![Built with: Tauri v2 + Rust](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-orange.svg)](#)
[![Frontend: React 19 + Tailwind v4](https://img.shields.io/badge/Frontend-React%2019%20%2B%20Tailwind%20v4-38bdf8.svg)](#)

**简体中文** | [English](./README_EN.md)

</div>

---

> **为什么再造一个 C 盘清理工具？**
> 传统清理工具只认写死的固定规则，面对如今动辄几十 GB 的 **AI 客户端数据、本地模型缓存（Ollama / Hugging Face）、微信/QQ 媒体、AppData 陌生文件夹** 往往束手无策；而直接让大模型删文件又存在幻觉误删风险。
>
> **C 盘空间清理助手**将「**Rust 确定性安全守卫**」与「**双模型 AI 决策引擎（强制 Function Calling + 自动纠错重试）**」结合：
> - **AI 只负责看懂并出方案**，绝不直接触碰文件系统，且只上传脱敏路径统计，**绝不上传任何文件内容**；
> - **Rust `SafetyGuard` 拥有最高一票否决权**，系统核心目录与自定义白名单从代码层硬性拦截；
> - **能搬家就不硬删**，支持 NTFS 联接点无损迁移到 D/E 盘并保留一键还原台账。

## 功能演示

<div align="center">
  <img src="./docs/screenshots/demo.gif" alt="双模型实机演示：AI 目标诊断、目录深度鉴定、空间分析与批量风险快筛" width="1280" />
</div>

实机录制，1280 × 860、12 fps。重点展示 AI 决策助手与空间分析：目标诊断、目录双模型深度鉴定、决策模型批量快筛，以及安全概率、风险评分和处理建议。鉴定结果显示真实协作模型 `decision-model-preview + deepseek-flash`；演示仅进行扫描、分析与鉴定。

---

## 核心特性一览

### 1. AI 决策助手（可选开启 · 支持云端双模型与本地 Ollama 离线免费）
不配置任何 API 密钥时，所有本地清理、微信/QQ 专清、无损搬家、查重与空间分析功能 **100% 离线可用**；开启 AI 后解锁三大智能能力：
- **AI 智能瘦身总顾问（目标导向）**：用一句话说出目标与排除约束（如 *「帮我安全腾出 20GB，不要动工作文档和微信聊天记录」* 或 *「查询 D 盘占用最大的目录」*），程序先实测本机真实快照，再通过 **强制 Function Calling + 协议降级 + 报错上下文自动纠错重试** 输出「诊断结论 + 占用排行前 3 + 标准处理建议」，支持一键联动直达各执行页。
- **多盘根目录全景图鉴**：动态枚举本机所有磁盘（`C:` / `D:` / `E:` ...），生成交互式环形占比图与目录用途说明，支持调用大模型深度解读陌生第三方文件夹，点击即可下钻分析。
- **未知目录双模型深度鉴定**：支持 **阿里云百炼决策模型（快速量化可清理概率与风险分）+ 通用大模型（DeepSeek / 本地 Ollama / 任意 OpenAI 兼容接口）** 双模型协同，也支持一键切换 **本地 Ollama（完全离线免费）**。
- **目标盘隔离 & 防误触发**：纯问 D 盘时只扫 D 盘绝不混入 C 盘噪音；问本机不存在的盘符（如 F 盘）0 秒拦截，零扫描、零 Token 消耗。

### 2. 安全清理（19 条内置规则 · 智能来源归组）
- 覆盖 **系统日常缓存**（Temp、回收站、错误报告、缩略图）、**浏览器缓存**（Edge / Chrome，绝不碰书签与登录态）、**AI 模型与开发者缓存**（Hugging Face、Ollama、npm/pnpm、pip、Cargo、Gradle、Maven、VS Code / Cursor）、**系统深度清理**（Windows 更新缓存、传递优化、蓝屏日志、DISM WinSxS 官方清理）。
- **智能按来源归组 + 懒加载预览**：自动将杂乱的随机临时文件夹折叠为可读来源分组，支持关键词检索、按文件时间筛选（全部 / 7 天前 / 30 天前）、单组懒加载查看最大文件，并可精细排除单个分组。
- **三档清理模式**：**仅模拟试跑（只统计不删）** / **移入回收站（默认推荐）** / **彻底删除**。

### 3. 微信 / QQ / 钉钉专项清理
- 自动识别 **微信 3.x / 微信 4.0 / QQNT / 钉钉** 数据目录（同时支持浏览选择自定义目录）。
- **物理隔离聊天数据库**：硬编码永久跳过 `Msg` / `MicroMsg.db` / `nt_db` 等核心数据库，仅针对聊天视频、图片附件、接收文件与临时缓存按时间筛选清理（30 / 90 / 180 天前）。

### 4. C 盘目录无损搬家（NTFS 联接点迁移 + 一键还原）
- 先实时预检源目录体积、文件数、是否已是联接点，并自动比对目标盘剩余空间。
- 执行「**完整复制 → 数量与体积核对 → 建立原路径 NTFS Junction 联接点 → 释放 C 盘物理占用**」安全流水线；任意步骤失败自动回滚，迁移后原软件无感知继续运行，**搬家台账支持随时一键还原回 C 盘**。

### 5. 多线程空间分析 & SHA-256 重复文件查重
- **空间分析与瘦身**：多线程并行统计任意磁盘/目录体积排行与大文件排行，自动跳过 Windows NTFS 联接点防止重复统计；支持点击下钻、返回上级 **0 毫秒秒回缓存快照**、随时中断、跨页状态保留，且每行目录可直接发起 **深度鉴定 / 无损搬家 / 资源管理器定位**；同时内置系统休眠文件开关与虚拟内存展示。
- **重复文件极速查重**：采用「体积分组 → 首尾 8KB 局部哈希 → 全量 SHA-256 校验」三级比对，支持一键勾选多余副本移入回收站。

### 6. 全站安全底线与审计留痕
- **Rust `SafetyGuard` 硬性拦截**：`C:\Windows\System32`、`Program Files`、磁盘根目录、系统引导文件及用户自定义白名单均在底层强制拒绝删除与搬家。
- **中文清理审计日志**：完整记录每次清理的时间、清理模式（移入回收站/彻底删除）、释放体积与涉及项目。
- **常驻侧边栏 C 盘容量看板**：在任意功能页清理或搬家后，左侧边栏实时刷新 C 盘可用空间。

---

## 安全与双模型架构

```mermaid
flowchart LR
    U["用户目标 / 目录路径"] --> S["本地只读扫描器 (Rust + jwalk/rayon)"]
    S -->|"仅脱敏路径与体积统计<br/>绝不上传文件内容"| AI["双模型 AI 引擎<br/>百炼决策模型 + DeepSeek / 本地 Ollama"]
    AI -->|"Forced Function Calling<br/>+ 自动纠错重试"| G["Rust SafetyGuard 确定性守卫<br/>(硬性一票否决系统目录与白名单)"]
    G -->|"结构化安全方案"| UI["一键联动执行<br/>空间分析 / 无损搬家 / 回收站清理 / 查重"]
```

---

## 与同类开源工具对比

| 维度 | 传统规则清理器 | 纯 AI 聊天/脚本方案 | **本项目 (C-Drive Cleaner)** |
| :--- | :---: | :---: | :---: |
| **技术栈与分发** | Python / Electron（体积较大） | CLI / PowerShell 脚本 | **Rust + Tauri v2 绿色单文件便携 `.exe`** |
| **陌生第三方 / AI 大目录识别** | 仅靠固定规则，看不懂不敢删 | 需手动复制贴给聊天窗口 | **本地实测快照 + 双模型深度鉴定与风险量化** |
| **误删防护机制** | 依赖人工判断 | 依赖模型自觉（有幻觉风险） | **Rust `SafetyGuard` 代码层一票否决 + 默认回收站** |
| **微信 / QQ 专项保护** | 多数无支持 | 需手动排查 | **硬编码隔离聊天数据库 `.db`，按时间安全专清** |
| **大目录无损搬家** | 部分支持 | 仅出文字建议 | **搬家前预检 + NTFS 联接点 + 异常回滚 + 一键还原台账** |
| **隐私与离线可用** | 离线可用 | 强依赖云端 | **非 AI 功能 100% 离线；AI 支持本地 Ollama 零费用离线** |

---

## 快速开始

### 方式一：直接下载便携版（推荐）
1. 前往本仓库 [Releases](../../releases) 页面下载 `C-Drive-Cleaner-Windows-x64-Portable.exe`（由 GitHub Actions 云端透明构建，附带 `SHA256SUMS.txt` 校验值）。
2. 免安装，双击直接运行；清理 Windows 更新缓存、DISM WinSxS 或开关系统休眠时，点击左下角 **「以管理员身份重启」** 即可。

### 方式二：配置 AI（可选）
- **云端模式**：打开「AI 决策助手 → 展开双模型配置」，点击 **「申请密钥指南」** 获取 DeepSeek 或阿里云百炼 API Key，填入并保存到本机（配置仅保存在本机用户目录，绝不写入仓库）。
- **完全离线免费模式**：点击 **「本地 Ollama（离线免费）」** 一键切换至 `http://127.0.0.1:11434/v1`（无需 API Key，需本机已启动 Ollama 并拉取如 `qwen2.5:7b` 等模型）。

### 方式三：从源码构建
前置环境：Node.js 20+、`pnpm`、Rust stable 工具链（Windows 10/11，WebView2 运行时）。

```bash
# 1. 安装前端依赖
pnpm install

# 2. 运行 Rust 核心单元测试（默认在隔离临时目录运行，绝不触碰真实 C 盘）
cargo test -p cleaner-core

# 3. 启动本地开发模式
pnpm tauri dev

# 4. 构建独立便携版 Release .exe
pnpm tauri build --no-bundle
# 产物位置：target/release/c-drive-cleaner.exe
```

---

## 目录结构

```text
c-drive-cleaner/
├── crates/cleaner-core/        # 纯 Rust 核心引擎（零 UI 依赖，可独立测试与复用）
│   └── src/
│       ├── ai.rs               # 双模型协同、强制 Function Calling、纠错重试与多盘采样
│       ├── analyzer.rs         # 多线程空间分析（自动跳过 NTFS 联接点）
│       ├── cleaner.rs          # 三档安全清理执行器
│       ├── duplicates.rs       # SHA-256 三级重复文件查重
│       ├── migrator.rs         # NTFS 联接点无损搬家与一键还原
│       ├── rules.rs            # 19 条内置安全清理规则（含 AI/开发者缓存）
│       ├── safety.rs           # 确定性安全守卫（系统路径与白名单硬拦截）
│       ├── scanner.rs          # 并发扫描、时间筛选与智能来源归组
│       ├── slimming.rs         # 休眠文件与虚拟内存检测控制
│       └── social.rs           # 微信 3.x/4.0、QQNT、钉钉媒体专清（隔离 .db）
├── src-tauri/                  # Tauri v2 桌面壳与薄 IPC 命令层
├── src/                        # React 19 + TypeScript + Tailwind CSS v4 前端
│   ├── components/             # 环形全景图、三档清理选择器、AI 风险指标、进度面板
│   └── pages/                  # 安全清理 / AI 助手 / 微信专清 / 无损搬家 / 查重 / 空间分析 / 设置
└── .github/workflows/          # GitHub Actions CI 校验与自动 Release 构建
```

---

## Roadmap

- [x] **v0.5.0**：双模型强制 Function Calling + 纠错重试、多盘全景图鉴与目标盘隔离、19 条内置规则（含 Hugging Face / Ollama / Cargo / Gradle / IDE 缓存）、本地 Ollama 离线预设、原生文件夹选择器、GitHub Actions 自动构建。
- [ ] **v0.6.0**：管理员模式下支持 **NTFS `$MFT` 主文件表秒级直读**（全盘扫描压至 1~2 秒级）。
- [ ] **v0.6.0**：接入 Windows **RestartManager 占用进程检测**，搬家与清理前自动提示占用文件的具体进程。
- [ ] **v0.7.0**：基于 `cleaner-core` 提供**只读 MCP Server**，让 Claude Code / Codex 等编码 Agent 安全接入磁盘体检能力。
- [ ] **v0.7.0**：支持外部 JSON/TOML 清理规则包导入导出与交互式 Treemap 视图。

---

## 免责声明与开源协议

- 本项目基于 [MIT License](./LICENSE) 开源，完全免费、无广告、无遥测。
- 涉及文件清理与目录迁移的操作前，建议优先使用默认的 **「移入回收站」** 或 **「仅模拟试跑」** 模式，重要个人数据请始终做好备份。
