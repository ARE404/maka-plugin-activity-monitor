# Activity Monitor for Maka

A standalone community Quick Tool plugin (`maka.activity-monitor`) for [Maka](https://github.com/apache/maka) that brings live CPU, memory, and process inspection plus safe process termination directly into Maka's Quick Launcher — with zero custom Host Rust code required.

面向 [Maka](https://github.com/apache/maka) 的独立社区快捷工具插件（`maka.activity-monitor`），无需修改主仓 Rust 代码，在标准原生 Maka 中即可一键安装，在快捷启动器内实时查看 CPU、内存与进程状态并安全退出无响应任务。

## Features / 功能特性

- **Live System & Process Overview / 实时系统与进程总览**：CPU%、内存用量、进程总数，以及支持按 CPU / 内存 / 名称 / PID 升降序排列的 2.5s 自动刷新列表。
- **Fast Search & Keyboard Navigation / 快速筛选与全键盘操作**：支持按进程名、PID、命令行与用户实时筛选；内置 `↑` / `↓` / `Ctrl+N` / `Ctrl+P` / `Cmd+R` / `Esc` 导航，以及二次确认态下的 `Enter` 快捷确认；一键复制 PID 或完整命令。
- **Defense-in-Depth Safety Guards / 多重安全防线**：
  - Strict no-shell subprocess invocation (`/bin/ps`, `/usr/sbin/sysctl`, `/usr/bin/vm_stat`, `/bin/kill` on macOS; `ps`/`/proc`/`kill` on Linux; `System32` `tasklist.exe`/`taskkill.exe` on Windows) with 4s timeouts, stdout/stderr caps, 4 KiB command truncation, and single-flight snapshot serialization.
  - Fail-closed protection for system critical processes (`PID <= 1`, Windows `PID === 4`), the Maka Host itself, and its entire ancestor chain.
  - Live PID + process name + start-time token re-verification before signaling to prevent PID-reuse mistakes, plus inline two-step confirmation in the UI.
  - User-only caller enforcement and durable mutation validation for `stop`.
- **Self-Contained 12-Language UI / 内置 12 国语言**：完整内置 `en`、`zh-CN`、`zh-TW`、`zh-HK`、`ja`、`ko`、`es`、`fr`、`de`、`pt-BR`、`ru`、`it` 翻译词典，不依赖主仓新增文案或图标。

## Installation / 安装方式

### Option 1: Maka Marketplace (Recommended / 推荐)

1. Open **Settings → Plugins → Community** in Maka.
2. Search for **Activity Monitor** (`ARE404/maka-plugin-activity-monitor`) under **Quick Tools**.
3. Click **Install** — Maka automatically installs both the JS Host service and NSH UI entries and wires them together.
4. Open the Quick Launcher and type `activity`, `monitor`, `cpu`, `活动监视器`, or `top`.

### Option 2: Install from Release URL / 通过 Release 链接安装

Download or install the latest release artifact directly:

```
https://github.com/ARE404/maka-plugin-activity-monitor/releases/latest/download/plugin.maka-plugin
```

## Development & Building / 开发与构建

Requirements: Node.js 22+ and the `maka` CLI.

```sh
# Run unit tests (parsers, security guards, JS Host, formatting & 12 locales)
npm test

# Build host.js + ui.js, inspect package, and export dist/plugin.maka-plugin
npm run build

# Verify exported bundle integrity and contract alignment
npm run check
```

## Architecture / 架构说明

- `maka.extension.json`: Declares both `application.host` (dedicated JavaScript realm running `host.js`) and `application.ui` (`ui.js` importing the same-package Host service and contributing `maka.quick-launcher.tool` + `maka.quick-launcher.panel`).
- `src/host.ts`, `src/parser.ts`, `src/guard.ts`, `src/contract.ts`: Cross-platform JS Host service bundled into a single zero-import `host.js`.
- `src/ui.tsx`, `src/theme.tsx`, `src/icons.tsx`, `src/locales.ts`, `src/format.ts`: Self-contained NSH UI compiled with `maka application build-ui`.

## License / 许可证

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
