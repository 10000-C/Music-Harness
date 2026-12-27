<div align="center">

# lie

**The Music Harness** — a local-first, agent-first desktop music workstation for structured, controllable, and editable composition.

[![English](https://img.shields.io/badge/Language-English-0078D6)](README.md)
[![简体中文](https://img.shields.io/badge/%E8%AF%AD%E8%A8%80-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-7a828e)](README.zh-CN.md)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](#contributing--license)
[![Platform: Windows 10/11](https://img.shields.io/badge/Platform-Windows_10%2F11-0078D6?logo=windows&logoColor=white)](#download--quick-start)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24_%3C25-339933?logo=node.js&logoColor=white)](#run-from-source)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D9_%3C10-F69220?logo=pnpm&logoColor=white)](#run-from-source)
[![Architecture](https://img.shields.io/badge/Architecture-Local--First_%7C_Agent--First-success)](#architecture--mcp-surface)

</div>

https://github.com/user-attachments/assets/7784c09b-05ac-4541-b959-a6f8c553d896

> **Think Claude Code for music:** describe a musical idea in natural language, scope the target tracks and bars on the timeline, audition the agent's staged **Candidate** side-by-side against **Current**, and accept or cleanly discard the change.

---

## How It Works

```text
Natural-Language Intent + Timeline Scope (Tracks & Bars)
                         │
                         ▼
          Codex CLI Agent (18 Music Core MCP Tools)
                         │
                         ▼
      Isolated Git Worktree ("Candidate") + Validation
                         │
                         ▼
             A/B Audition: Current vs. Candidate
                  ┌──────┴──────┐
                  ▼             ▼
         [ Apply to Current ] [ Discard ]
```

Instead of generating flattened audio waveforms, **lie** treats music as versioned, structured state:

- **`composition.abc`** owns the notes, meter, tempo, and arrangement.
- **`sound-config.json`** owns each track's instrument preset, mix (volume, brightness, pan), and audio effect chain.

| Dimension          | Traditional DAWs                  | End-to-End Audio AI (Suno, Udio) | **lie (The Music Harness)**                         |
| :----------------- | :-------------------------------- | :------------------------------- | :-------------------------------------------------- |
| **Representation** | Complex binary project states     | Flattened waveform output        | **Canonical ABC score + JSON sound config**         |
| **Edit Control**   | Manual routing & piano-roll work  | Regenerate whole clips           | **Timeline Task Scope fences tracks & bars**        |
| **Safety**         | Local undo stack                  | Generation history               | **Git worktree `Current` / `Candidate` + A/B diff** |
| **Verification**   | Manual listening                  | Re-roll on errors                | **Deterministic barline/meter/pitch self-repair**   |
| **Portability**    | Proprietary formats & VST lock-in | Audio files only                 | **MIDI, WAV (with FX), Sheet PDF & MusicXML**       |

---

## Key Features

- **Scoped Agent Editing & Git Transactions:** Highlighting tracks and measures creates an explicit **Task Scope**. The agent edits inside an isolated Git worktree (`Candidate`), runs deterministic syntax/barline/pitch validation with self-repair, and never touches `Current` until you click **Apply to Current**. Broader edits require explicit approval via `requestScopeExtension`.
- **Six-Track Sound & DSP Engine:** Six flexible track slots (defaulting to Drums, Bass, Guitar, Piano, Strings, Winds) driven by SpessaSynth with a bundled 42-preset [FluidR3 GM SoundFont](apps/workstation/src/renderer/public/soundfonts/FluidR3-LICENSE.txt). Every slot accepts any preset, mix controls (volume, brightness, pan), and up to **8 ordered DSP inserts** (EQ, Compressor, Reverb, Delay, Chorus, Saturation, Distortion, Filter) editable manually or by the agent.
- **Built-in Style Skills:** Six decoupled genre craft guides — **Shoegaze**, **Midwest Emo**, **Metal**, **Post-Rock**, **Pop**, and **Rap / Trap** ([`music-style-skills/`](music-style-skills/README.md)) — consulted on demand via read-only MCP tools without authorizing project edits.
- **Flexible Model Providers:** Use your **ChatGPT Account** (bundled Codex CLI), a **Custom API** (any streaming `POST /v1/responses` endpoint with tool support), or a **Local Model** (Ollama / LM Studio).
- **Portable Exports:** Export saved `Current` directly to **Standard MIDI** (`.mid`), **Full-mix WAV** (`.wav`, offline render with DSP effects), printable A4 **Sheet Music PDF** (`.pdf` via local [Verovio](apps/workstation/src/renderer/public/Verovio-LICENSE.txt)), and **MusicXML** (`.musicxml`).

---

## Architecture & MCP Surface

lie runs as a decoupled multi-process Electron desktop app:

```text
Electron Main (Supervisor, Typed IPC, Settings)
 ├── React Renderer (Timeline UI, Transport, A/B Audition, SpessaSynth + DSP)
 ├── Codex CLI Agent Runtime (Reasoning Loop, MCP Client)
 └── Music Core Utility Process (Canonical ABC, Git Worktrees, Validators, MCP Server)
```

The agent has **no filesystem, shell, or raw Git access**. All interactions pass through **18 typed MCP tools** ([schemas](packages/contracts/src/mcp.ts) · [server](apps/workstation/src/core/mcp/music-core-mcp-server.ts)):

| Category         | MCP Tools                                                                                                                                  |
| :--------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| **Skills**       | `searchSkills`, `getSkill`, `getSkillReference`                                                                                            |
| **Scope & Plan** | `getTaskContext`, `getScopedComposition`, `submitGenerationPlan`, `requestScopeExtension`, `getOperation`, `cancelOperation`, `finishTask` |
| **Composition**  | `replaceScopedMusic`, `updateMusicalProperties`, `resizeComposition`                                                                       |
| **Sound & FX**   | `listSoundOptions`, `getTrackSound`, `updateTrackSound`, `updateTrackMix`, `listEffectOptions`, `setTrackEffects`                          |

---

## Download & Quick Start

### Windows Release (Recommended)

Download the latest Windows x64 build from [GitHub Releases](https://github.com/10000-C/Music-Harness/releases):

- **`lie.Setup.<version>.exe`** — Windows installer (NSIS)
- **`lie.<version>.exe`** — Portable executable

> Releases are currently unsigned Windows 10/11 x64 builds. See [`.github/WINDOWS_RELEASE.md`](.github/WINDOWS_RELEASE.md) for release details.

### Run from Source

**Prerequisites:** Windows 10/11 (primary tested platform), **Node.js `>=24 <25`**, **pnpm `>=9 <10`**.

```bash
git clone https://github.com/10000-C/Music-Harness.git
cd Music-Harness
pnpm install --frozen-lockfile

# Full local stack (real Music Core + Codex CLI agent)
pnpm --filter @agent-music/workstation dev:real

# UI-only development (stubbed core & agent services)
pnpm --filter @agent-music/workstation dev
```

**Configure a Model Provider:** Open **Model provider** on the welcome screen (or **Settings** in a project) to sign in with ChatGPT, enter a custom API key/base URL, or point to a local Ollama / LM Studio server.

<details>
<summary>Tip: Running from VS Code's integrated terminal</summary>

VS Code sets `ELECTRON_RUN_AS_NODE=1`, which breaks Electron startup. Clear it first:

```powershell
# PowerShell
$env:ELECTRON_RUN_AS_NODE = $null
pnpm --filter @agent-music/workstation dev:real
```

</details>

---

## Repository Layout & Commands

```text
Music-Harness/
├── apps/
│   ├── workstation/        # Electron app (main, preload, renderer, Music Core)
│   ├── agent/              # Isolated Codex CLI runtime + MCP integration
│   └── eval/               # Agent evaluation harness & suites
├── packages/contracts/     # Shared domain, IPC, sound, effect & MCP schemas
├── music-style-skills/     # Built-in genre style skill library
└── docs/                   # Architecture specs, PRDs & verification logs
```

| Command                                           | Description                                               |
| :------------------------------------------------ | :-------------------------------------------------------- |
| `pnpm check`                                      | Full gate: `format:check` + `lint` + `typecheck` + `test` |
| `pnpm --filter @agent-music/workstation dev:real` | Launch Electron app with real Core + Agent services       |
| `pnpm --filter @agent-music/workstation dist`     | Build Windows NSIS installer and portable executable      |

---

## Roadmap

- [ ] **Hybrid Graphical & Symbolic Editing:** Piano roll, guitar tablature, and automation lanes alongside ABC.
- [ ] **Neural / Acoustic Rendering:** Pair symbolic ABC control with open-weights neural acoustic decoders.
- [ ] **Cross-Platform Support:** Official macOS and Linux desktop builds.
- [ ] **Community Ecosystem:** User-installable style skills and custom SoundFont (SF2/SFZ) banks.

---

## Contributing & License

Contributions are welcome — please run `pnpm check` before opening a pull request.

Licensed under the **Apache License 2.0**. See [LICENSE](LICENSE) for details.
