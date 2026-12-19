<div align="center">

<a href="https://radiusbrowser.com">
<img src="./.github/assets/readme-hero.png" width="880" alt="Radius：集网页应用、代码项目与并行 AI 编程助手于一体的开源工作台" />
</a>

### Radius

<p>为工作而生的超级应用。</p>

<h3><a href="https://radiusbrowser.com/download/latest/darwin/arm64">下载 macOS 版</a></h3>

<p><a href="https://radiusbrowser.com/docs">文档</a> &nbsp;&middot;&nbsp; <a href="https://discord.gg/tJ5JAryCWK">Discord</a> &nbsp;&middot;&nbsp; <a href="https://x.com/radius_browser">X</a></p>

<p>
  <a href="https://github.com/sandbox-technologies/radius/stargazers"><img src="https://img.shields.io/github/stars/sandbox-technologies/radius?style=flat&logo=github" alt="GitHub Stars" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat" alt="MIT 许可证" /></a>
  <a href="https://www.ycombinator.com/companies/radiusbrowser"><img src="./.github/assets/badge-yc.svg" alt="获 Y Combinator 支持" /></a>
</p>

<p><sub><a href="./README.md">English</a> &nbsp;&middot;&nbsp; 简体中文</sub></p>

</div>

隆重推出 Radius

- 一个应用覆盖各类工作场景，无需在多款工具间来回切换
- 用 Arc 风格空间（Space）归类管理项目与代码仓库
- 并行运行 Claude Code、Codex、Antigravity 与 Cursor Agent
- 内置 Chromium 浏览器
- 完全开源

## 安装

### curl（macOS）

```bash
curl -fsSL https://radiusbrowser.com/install.sh | sh
```

### Homebrew（macOS）

```bash
brew install --cask sandbox-technologies/tap/radius
```

### 直接下载（macOS）

下载 [Apple Silicon](https://radiusbrowser.com/download/latest/darwin/arm64) 或 [Intel](https://radiusbrowser.com/download/latest/darwin/x64) 版本。

## 快捷键

<div align="center">

| 快捷键 | 操作 |
| --- | --- |
| `Cmd+T` | 新建标签页 |
| `Cmd+N` | 在当前标签组中新建标签页 |
| `Cmd+Opt+N` | 为当前项目新建 Git worktree |
| `Cmd+W` | 关闭标签页 |
| `Cmd+Shift+T` | 重新打开关闭的标签页 |
| `Cmd+D` | 向右分屏 |
| `Cmd+Shift+D` | 向下分屏 |
| `Cmd+\` | 分屏菜单 |
| `Ctrl+Opt+Left` / `Right` | 聚焦上一个 / 下一个分屏窗格 |
| `Cmd+J` | 向下分屏打开终端 |
| `Cmd+Shift+E` | 基于当前页面发起对话 |
| `Cmd+E` | 聚焦对话输入框（网页标签页中为网站设置） |
| `Cmd+O` | 打开项目文件夹 |
| `Cmd+S` | 显示或隐藏侧边栏 |
| `Cmd+L` | 聚焦地址栏 |
| `Cmd+Shift+P` | 打开动作面板 |
| `Cmd+Shift+A` | 搜索标签页 |
| `Cmd+Shift+[` / `]` | 上一个 / 下一个标签页 |
| `Cmd+1` – `Cmd+9` | 切换到第 1–8 个标签页 / 最后一个标签页 |
| `Cmd+Opt+Left` / `Right` | 上一个 / 下一个空间 |
| `Ctrl+1` – `Ctrl+9` | 切换到空间 1–9 |
| `Cmd+[` / `]` | 后退 / 前进 |
| `Cmd+R` / `Cmd+Shift+R` | 重新加载 / 强制重新加载 |
| `Cmd+F` | 在页面中查找 |
| `Cmd+Opt+I` | 打开或关闭开发者工具 |
| `Cmd+,` | 设置 |
| `Cmd+Shift+/` | 所有键盘快捷键 |

</div>

所有快捷键均可在 **设置 → 快捷键** 或 `config.toml` 中自定义。

## 从源码构建

环境要求：**macOS**（推荐 Apple Silicon）、**Xcode Command Line Tools**（`xcode-select --install`）、**Node.js 22+** 与 **pnpm 10.24+**。

```bash
git clone https://github.com/sandbox-technologies/radius.git
cd radius
pnpm install
pnpm dev
```

打包、测试及 macOS 原生模块相关命令请参阅 [DEVELOPMENT.md](./DEVELOPMENT.md)。

## 目录结构

```text
radius/
├── radius/                      桌面应用（Electron 主进程、预加载、渲染进程与 macOS 原生模块）
├── packages/
│   ├── chat-core/               Agent 事件流与对话轮次状态机
│   ├── chat-ui/                 对话记录、输入框与工具调用渲染组件
│   ├── chat-agents/             Agent 协议辅助模块
│   ├── ghostty-terminal/        Ghostty WASM 终端引擎
│   ├── radius-cli/              @sandbox-technologies/radius-cli
│   ├── profile-extractor/       Chrome、Arc、Dia 与 Firefox 配置导入工具
│   ├── contracts/               共享 IPC 与运行时 Schema 定义
│   └── brand/, ui/, ...         设计变量、图标、日志与可观测性模块
└── docs/                        CLI 与项目设置文档
```

## 遥测

官方发行版会收集基础使用统计与崩溃报告，用于及时发现回归问题并了解 Radius 的实际使用情况。我们不会收集访问的 URL、页面内容、搜索词、本地文件或账号凭据。

从源码构建的版本默认关闭遥测与更新检查。如需在任意版本中禁用这两项功能，可设置环境变量 `RADIUS_TELEMETRY_DISABLED=1`。

使用统计中包含 Radius 的安装方式：官网下载、安装脚本或 Homebrew。安装脚本还会上报它发起的安装是否成功，以及版本号与芯片架构，不包含任何可识别你或你的 Mac 的标识。设置 `RADIUS_TELEMETRY_DISABLED=1` 同样会关闭这项上报：

```bash
curl -fsSL https://radiusbrowser.com/install.sh | RADIUS_TELEMETRY_DISABLED=1 sh
```

## 路线图

| 平台 | 状态 |
| --- | :---: |
| macOS | ✅ |
| Windows | ⏳ |
| Linux | ⏳ |

## 参与贡献

欢迎提交问题修复与针对性改进，发起 Pull Request 前请先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。

带有 **`maintainer-only`** 标签的 Issue 仅限核心团队（@mklikushin 与 @QuentinRomeroLauro）处理。如需认领面向社区开放的 Issue，请参照 [认领 Issue](./CONTRIBUTING.md#claiming-an-issue) 的说明在对应 Issue 下评论 `/assign`。

- **文档：** [radiusbrowser.com/docs](https://radiusbrowser.com/docs)
- **社区：** [Discord](https://discord.gg/tJ5JAryCWK) · [X (@radius_browser)](https://x.com/radius_browser) · [GitHub Discussions](https://github.com/sandbox-technologies/radius/discussions)
- **安全：** [SECURITY.md](./SECURITY.md)

## 许可证

本项目源码基于 [MIT 许可证](./LICENSE) 开源。第三方开源声明详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) 与 [`radius/resources/licenses/`](./radius/resources/licenses/)。关于 Radius 名称与标识的使用规范，请参阅 [TRADEMARK.md](./TRADEMARK.md)。
