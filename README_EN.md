<div align="center">

# C-Drive Cleaner (C 盘空间清理助手)

**Open-source, lightweight, safety-first Windows disk cleaner, space analyzer & lossless migrator**
**Built with Rust + Tauri v2 · Dual-Model AI Decision Loop · Deterministic Rust SafetyGuard**

[简体中文](./README.md) | **English**

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](#)
[![Built with: Tauri v2 + Rust](https://img.shields.io/badge/Built%20with-Tauri%20v2%20%2B%20Rust-orange.svg)](#)
[![Frontend: React 19 + Tailwind v4](https://img.shields.io/badge/Frontend-React%2019%20%2B%20Tailwind%20v4-38bdf8.svg)](#)

</div>

---

> **Why another Windows disk cleaner?**
> Rule-only cleaners cannot explain mysterious multi-gigabyte folders (local AI models, Electron/AppData caches, unknown app data), while letting an LLM delete files directly is unsafe.
>
> **C-Drive Cleaner** combines a **deterministic Rust `SafetyGuard`** (hard veto over OS directories & user whitelists) with a **reliable AI decision engine** (Forced Function Calling + automatic self-correction retry + local Ollama offline support):
> - **AI suggests, code enforces**: Only sanitized path/size metadata is sent (never file contents), and AI has zero direct delete permission.
> - **Migrate instead of blind deletion**: Move bulky folders to D:/E: seamlessly via NTFS Junctions with pre-flight space checks, automatic rollback on error, and one-click restore.

<div align="center">
  <img src="./docs/screenshots/demo.gif" alt="C-Drive Cleaner Demo" width="900" />
</div>

---

## Demo

<div align="center">
  <img src="./docs/screenshots/demo.gif" alt="Live dual-model demo: AI advisor, directory inspection, space analysis and batch risk screening (Chinese UI)" width="1280" />
</div>

Recorded from the desktop app at 1280 × 860, 12 fps (Chinese UI). Focuses on the AI advisor and space analyzer: goal-based diagnosis, dual-model directory inspection, decision-model batch screening, safety probabilities, risk scores and actionable explanations. Inspection results show the actual collaborating models: `decision-model-preview + deepseek-flash`. The demo performs scanning, analysis and inspection only.

---

## Key Features

- **Goal-Oriented AI Advisor & Directory Inspector (Optional)**
  - Works **100% offline without any API key** for all core cleaning, migration, duplicate finding, and disk analysis tools.
  - Supports **DeepSeek / OpenAI-compatible APIs**, **Alibaba Cloud Bailian Decision Model** (fast risk/probability scoring), and one-click **Local Ollama (100% offline & free)**.
  - Uses **Forced Function Calling (`tools` + `tool_choice`)** with automatic `json_object` fallback and error-aware self-correction retries.
  - Target-drive isolation: asking about `D:` only scans `D:`; asking about a non-existent drive letter short-circuits in 0ms with zero token cost.
- **Safe Cleaner (19 Built-in Rules + Smart Source Grouping)**
  - Covers Windows temp, browsers (Edge/Chrome cache only), **Developer & Local AI caches** (Hugging Face, Ollama, npm/pnpm, pip, Cargo, Gradle, Maven, VS Code/Cursor), Windows Update, and official DISM WinSxS cleanup.
  - Collapses noisy temp subfolders into readable source groups with keyword search, age filter (all / 7d / 30d), lazy file preview, per-group exclusion, and 3 execution modes (**Dry-Run / Recycle Bin [default] / Permanent**).
- **Lossless NTFS Junction Migrator**
  - Pre-checks real folder size, file count, junction status, and target drive free space before migrating.
  - Copies & verifies file integrity before creating an NTFS Junction; rolls back automatically on failure and maintains a one-click restore ledger.
- **Multi-Drive Panorama, Space Analyzer & SHA-256 Duplicate Finder**
  - Interactive donut chart across all mounted drives (`C:`, `D:`, `E:`, ...), instant 0ms cached back-navigation during drill-down, automatic NTFS reparse-point skipping, and 3-stage SHA-256 duplicate detection.
- **WeChat / QQ / DingTalk Media Cleaner**
  - Hard-coded isolation of chat databases (`.db`), cleaning only old media/cache files by age (30 / 90 / 180 days).

---

## Safety & Architecture

```mermaid
flowchart LR
    U["User Goal / Folder Path"] --> S["Local Read-Only Scanner (Rust + jwalk/rayon)"]
    S -->|"Sanitized path & size metadata only<br/>Never reads file contents"| AI["Dual-Model AI Engine<br/>Decision Model + DeepSeek / Local Ollama"]
    AI -->|"Forced Function Calling<br/>+ Self-Correction Retry"| G["Deterministic Rust SafetyGuard<br/>(Hard veto on OS dirs & whitelist)"]
    G -->|"Actionable Safe Plan"| UI["One-Click Handoff<br/>Analyzer / Junction Migrator / Recycle Bin / Duplicates"]
```

---

## Quick Start

### Download Portable Binary
Download `C-Drive-Cleaner-Windows-x64-Portable.exe` and `SHA256SUMS.txt` from [GitHub Releases](../../releases) (built transparently via GitHub Actions). No installation required.

### Build from Source
Prerequisites: Windows 10/11, Node.js 20+, `pnpm`, Rust stable toolchain.

```bash
pnpm install
cargo test -p cleaner-core
pnpm tauri dev
pnpm tauri build --no-bundle
```

---

## Roadmap
- [x] **v0.5.0**: Forced Function Calling + retry engine, multi-drive panorama & target-drive isolation, 19 built-in rules (including Hugging Face / Ollama / Cargo / Gradle / IDE caches), one-click local Ollama preset, native folder picker, GitHub Actions CI/Release.
- [ ] **v0.6.0**: Direct NTFS `$MFT` reading (1–2s full-drive scan) & Windows `RestartManager` locking-process detection.
- [ ] **v0.7.0**: Read-only MCP Server built on `cleaner-core` for Claude Code / Codex + external JSON/TOML rule packs.

## License
Released under the [MIT License](./LICENSE).
