<div align="center">

# lie

**The Music Harness** — 面向结构化、可控、可编辑音乐创作的本地优先、Agent 优先桌面音乐工作站。

[![English](https://img.shields.io/badge/Language-English-7a828e)](README.md)
[![简体中文](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0078D6)](README.zh-CN.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](#贡献与许可证)
[![Platform: Windows 10/11](https://img.shields.io/badge/Platform-Windows_10%2F11-0078D6?logo=windows&logoColor=white)](#下载与快速开始)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24_%3C25-339933?logo=node.js&logoColor=white)](#从源码运行)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9_%3C10-F69220?logo=pnpm&logoColor=white)](#从源码运行)
[![Architecture](https://img.shields.io/badge/Architecture-Local--First_%7C_Agent--First-success)](#系统架构与-mcp-工具面)

</div>

https://github.com/user-attachments/assets/7784c09b-05ac-4541-b959-a6f8c553d896

> **把它当成音乐领域的 Claude Code：** 用自然语言描述创作意图，在时间轴上框选允许修改的音轨与小节，在 **Current（当前版本）** 与 **Candidate（候选方案）** 之间即时 A/B 试听对比，满意后合并，不满意一键无痕回滚。

---

## 工作方式

```text
自然语言创作意图 + 时间轴授权范围（指定音轨与小节）
                         │
                         ▼
          Codex CLI Agent（受限的 18 个音乐 MCP 工具）
                         │
                         ▼
       独立 Git Worktree（Candidate 沙箱）+ 确定性校验
                         │
                         ▼
             A/B 试听对比：Current vs. Candidate
                  ┌──────┴──────┐
                  ▼             ▼
          [ 应用到 Current ]  [ 丢弃候选 ]
```

**lie** 不把 AI 当成黑盒音频生成器，而是将音乐工程维护为可版本化、可校验的结构化状态：

- **`composition.abc`** 作为单一事实源，管理全部音符、拍号、速度与编曲结构。
- **`sound-config.json`** 管理每条轨道的乐器音色、混音参数（音量、明亮度、声像）及效果器链。

| 维度           | 传统 DAW                    | 端到端音频生成 AI（Suno、Udio） | **lie（The Music Harness）**               |
| :------------- | :-------------------------- | :------------------------------ | :----------------------------------------- |
| **底层表示**   | 复杂二进制工程与插件状态    | 扁平化的成品音频波形            | **规范化 ABC 乐谱 + JSON 音色配置**        |
| **编辑可控性** | 手动路由与钢琴卷帘精细操作  | 局部微调困难，常需整段重抽      | **时间轴 Task Scope 精确限制轨道与小节**   |
| **状态安全**   | 本地撤销栈                  | 生成历史列表                    | **Git Worktree 隔离 + A/B 试听与安全提交** |
| **错误校验**   | 人工试听排查                | 出现瑕疵需重新生成或后期修音    | **确定性小节时值/音高校验 + Agent 自修复** |
| **导出兼容性** | 专有格式与外部 VST 插件依赖 | 仅限成品音频                    | **MIDI、带效果 WAV、五线谱 PDF、MusicXML** |

---

## 核心特性

- **作用域约束编辑与 Git 事务流：** 在时间轴上选中的轨道和小节构成显式权限边界（**Task Scope**）。Agent 在独立的 Git Worktree（`Candidate`）中修改，经确定性语法/小节时值/音高校验与自动修复后供你 A/B 试听，只有点击 **Apply to Current** 才会更新正式工程。超出范围的改动必须先通过 `requestScopeExtension` 申请用户批准。
- **六轨音源与 DSP 效果器链：** 提供 6 个灵活音轨槽位（默认模板为鼓、贝斯、吉他、钢琴、弦乐、管乐），基于 SpessaSynth 与内置 42 组音色的 [FluidR3 GM 音源库](apps/workstation/src/renderer/public/soundfonts/FluidR3-LICENSE.txt)。任意轨道可自由更换音色、调节混音（音量 / 明亮度 / 声像），并挂载最多 **8 个串联 DSP 效果器**（均衡、压缩、混响、延迟、合唱、饱和、失真、滤波），支持手动调整或自然语言让 Agent 编排。
- **内置风格技能库（Music Style Skills）：** 内置 6 套解耦的风格编曲指南 — **Shoegaze**、**Midwest Emo**、**Metal**、**Post-Rock**、**Pop**、**Rap / Trap**（详见 [`music-style-skills/`](music-style-skills/README.md)），Agent 通过只读 MCP 工具按需检索，不自动修改工程。
- **多模型提供方支持：** 支持 **ChatGPT 账号登录**（内置 Codex CLI）、**自定义 API**（支持流式 `POST /v1/responses` 与工具调用的接口）以及 **本地模型**（Ollama / LM Studio）。
- **多格式无损导出：** 支持将已保存的 `Current` 导出为 **标准多轨 MIDI**（`.mid`）、**带完整效果器链的离线混音 WAV**（`.wav`）、基于本地 [Verovio](apps/workstation/src/renderer/public/Verovio-LICENSE.txt) 排版的 **A4 五线谱 PDF**（`.pdf`），以及可在 MuseScore 等打谱软件继续编辑的 **MusicXML**（`.musicxml`）。

---

## 系统架构与 MCP 工具面

lie 采用解耦的多进程 Electron 桌面架构：

```text
Electron 主进程（进程监管、类型化 IPC、应用设置）
 ├── React 渲染进程（多轨时间轴、播控、A/B 试听、SpessaSynth + DSP）
 ├── Codex CLI Agent 运行时（推理循环、MCP 客户端）
 └── Music Core 独立进程（规范化 ABC 引擎、Git Worktree 事务、校验器、MCP 服务）
```

Agent **没有任何文件系统、终端 Shell 或原始 Git 权限**，所有读写均通过 **18 个领域专用 MCP 工具**完成（[Schema 定义](packages/contracts/src/mcp.ts) · [服务实现](apps/workstation/src/core/mcp/music-core-mcp-server.ts)）：

| 类别           | MCP 工具                                                                                                                                   |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| **风格技能**   | `searchSkills`, `getSkill`, `getSkillReference`                                                                                            |
| **范围与计划** | `getTaskContext`, `getScopedComposition`, `submitGenerationPlan`, `requestScopeExtension`, `getOperation`, `cancelOperation`, `finishTask` |
| **乐谱编曲**   | `replaceScopedMusic`, `updateMusicalProperties`, `resizeComposition`                                                                       |
| **音色与效果** | `listSoundOptions`, `getTrackSound`, `updateTrackSound`, `updateTrackMix`, `listEffectOptions`, `setTrackEffects`                          |

---

## 下载与快速开始

### 下载 Windows 安装包（推荐）

前往 [GitHub Releases](https://github.com/10000-C/Music-Harness/releases) 下载最新 Windows x64 构建：

- **`lie.Setup.<version>.exe`** — Windows 安装版（NSIS）
- **`lie.<version>.exe`** — 免安装便携版

> 当前发布包为未签名的 Windows 10/11 x64 版本，发布流程说明见 [`.github/WINDOWS_RELEASE.md`](.github/WINDOWS_RELEASE.md)。

### 从源码运行

**环境要求：** Windows 10/11（主要测试平台）、**Node.js `>=24 <25`**、**pnpm `>=9 <10`**。

```bash
git clone https://github.com/10000-C/Music-Harness.git
cd Music-Harness
pnpm install --frozen-lockfile

# 启动完整本地栈（真实 Music Core + Codex CLI Agent）
pnpm --filter @agent-music/workstation dev:real

# 仅启动前端 UI 开发模式（Mock 核心与 Agent 服务）
pnpm --filter @agent-music/workstation dev
```

**配置模型提供方：** 在欢迎页点击 **Model provider**（或在工程内打开 **Settings**），可选择登录 ChatGPT 账号、填写自定义 API Key 与 Base URL，或连接本地运行中的 Ollama / LM Studio。

<details>
<summary>提示：在 VS Code 内置终端中运行遇到启动报错</summary>

VS Code 会向子终端注入 `ELECTRON_RUN_AS_NODE=1`，导致 Electron 启动异常。先清除该环境变量再运行：

```powershell
# PowerShell
$env:ELECTRON_RUN_AS_NODE = $null
pnpm --filter @agent-music/workstation dev:real
```

</details>

---

## 仓库结构与常用命令

```text
Music-Harness/
├── apps/
│   ├── workstation/        # Electron 桌面端（main / preload / renderer / Music Core）
│   ├── agent/              # 隔离的 Codex CLI 运行时与 MCP 集成
│   └── eval/               # Agent 评测框架与测试集
├── packages/contracts/     # 跨进程领域模型、IPC、音色、效果器与 MCP 契约
├── music-style-skills/     # 内置音乐风格技能库
└── docs/                   # 架构设计、产品 PRD 与验证记录
```

| 命令                                              | 说明                                                           |
| :------------------------------------------------ | :------------------------------------------------------------- |
| `pnpm check`                                      | 完整质量门禁（`format:check` + `lint` + `typecheck` + `test`） |
| `pnpm --filter @agent-music/workstation dev:real` | 启动连接真实 Core 与 Agent 的桌面开发环境                      |
| `pnpm --filter @agent-music/workstation dist`     | 打包 Windows NSIS 安装程序与便携版                             |

---

## 路线图

- [ ] **图形化与符号化混合编辑：** 在 ABC 之外引入钢琴卷帘（Piano Roll）、吉他六线谱与自动化曲线。
- [ ] **神经声学渲染接入：** 探索将结构化 ABC 控制与开源神经音频解码器结合，兼顾高拟真听感与符号级可控性。
- [ ] **跨平台支持：** 提供官方 macOS 与 Linux 桌面构建。
- [ ] **社区生态扩展：** 支持用户自定义风格技能与外部 SoundFont（SF2/SFZ）音源库。

---

## 贡献与许可证

欢迎提交 Issue 与 Pull Request，提交前请确保通过 `pnpm check`。

本项目基于 **Apache License 2.0** 开源，详见 [LICENSE](LICENSE)。
