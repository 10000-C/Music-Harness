# lie

### The Music Harness

An agent-first music workstation for structured, controllable, and editable composition.

A **local-first, agent-first desktop music creation workstation**. You describe a musical idea in natural language; an agent, constrained by a local MCP tool surface, creates and edits a structured composition. The [ABC](https://abcnotation.com/) score owns the notes. `sound-config.json` owns each track’s instrument, volume, brightness, and pan.

The desktop runs a pinned copy of Codex CLI for chat. See the [product direction](docs/product/music-workspace-direction.md) for the proposed cross-device workspace and audio tools.

> **Think Claude Code for music:** describe an intent, let the agent edit a structured project, audition the candidate, then accept or reject the change.

- **Electron desktop app** (Windows 10/11 first) with a **React + TypeScript** renderer.
- The renderer talks to a **core service** (a separate child process) over typed IPC — not directly to the filesystem or Git.
- The core service owns the music domain: compositions are stored as a single canonical `composition.abc`, and edits are staged through a **Candidate → Task → Git worktree** transaction model before being accepted as the new `Current`.
- Current and Candidate use SpessaSynth with a local 42-preset [FluidR3 GM SoundFont](apps/workstation/src/renderer/public/soundfonts/FluidR3-LICENSE.txt). The same MIDI and SoundFont drive offline stereo WAV export from saved Current. Mute and Solo affect monitoring only.
- The **agent service** runs `codex exec` with the local Music Core MCP server. Each chat binds to one Codex thread on its first turn.

## Ask for arranging advice

Try "Consult the post-rock skill and suggest how to build a crescendo. Don't edit the project." The agent can search [six built-in music skills](music-style-skills/README.md), read a workflow, and request a detailed guide separately. Chat shows the MCP calls. Mentioning a genre does not automatically attach a guide. Reading a skill does not create a candidate or authorize edits.

## Export a score

Open **Export Current**. Choose **Sheet music PDF** for a printable A4 score or **MusicXML score** for a `.musicxml` file you can edit in notation software. Click **Choose destination**, then **Start Export**.

Both formats use all six parts from the saved Current. Apply any Candidate changes you want to include first. The workstation lays out the PDF locally with [Verovio](apps/workstation/src/renderer/public/Verovio-LICENSE.txt). No external notation app is required. Choose WAV instead to preserve the sound of your effects.

## Change a track sound

1. Select a numbered track. Choose an instrument in the header, then click its preset name to search the matching sounds. Every slot accepts any of the 42 presets. You can use six guitars with independent tones, mixes and effects.
2. Click **Preview** to hear a short example, even on an empty track. During playback, changing the instrument affects upcoming notes. Use **Volume**, **Brightness**, and **Pan** to adjust the sound. The defaults are 100, 64, and 64 on a 0–127 scale. **Undo draft** restores the auditioned version without a Git write.
3. Select **Save as candidate**. If a candidate already exists, select **Candidate** before editing and use **Update candidate**. This preserves its arrangement. Compare **Current** and **Candidate** at the same playhead position.
4. **Apply to Current** saves all proposed changes together. **Discard** drops the entire candidate. Exports and Save As use the accepted Current only.

Try asking Codex: “Switch just the guitar to nylon, reduce its volume by 20%, and leave all notes alone.” Sound-only plans use `soundOnly: true` and `wholeProject` with only the selected track IDs. The instrument and mix tools are `listSoundOptions`, `getTrackSound`, `updateTrackSound`, and `updateTrackMix`.

Old projects with no sound file use the original defaults without changing the checkout on open. The first accepted sound change adds the file. External MIDI players can interpret CC7, CC74, and CC10 differently. Use WAV to share the rendered sound.

## Add audio effects

1. Select a track and open **Effects**. Use **Add effect** for one insert or choose a factory preset to replace the chain. Each track supports up to eight inserts, processed left to right.
2. Select an insert to edit its controls. Use the arrows to move it. **Bypass** keeps the settings but removes the processor from the signal path. **Reset** restores that insert’s defaults. **Instrument** returns to the sound controls.
3. **Save preset** stores a named copy of the chain in this desktop profile for other projects. It does not save the track. Use **Save as candidate** and **Apply to Current** to commit the sound to the project.
4. Export **Full mix WAV** for the processed audio. Standard MIDI retains notes, instruments and MIDI controls, not audio inserts.

Try “Add a subtle chorus followed by a small room reverb on the guitar, without changing any notes.” Codex can inspect `listEffectOptions` and `getTrackSound`, then use `setTrackEffects` to propose the complete ordered chain. Personal presets stay local. [Effect definitions and examples](docs/product/effect-library-sound-design.md) describe how presets are stored.

To check the real audio processors, run `pnpm --filter @agent-music/workstation exec node scripts/check-effects.mjs`. The check renders each insert in Electron and compares bypass, effect order and tails using PCM samples.

## Default instruments

| Track   | MIDI channel | GM program (zero-based) | Preset          |
| ------- | -----------: | ----------------------: | --------------- |
| Drums   |           10 |                       0 | Standard Kit    |
| Bass    |            1 |                      33 | Fingered Bass   |
| Guitar  |            2 |                      27 | Clean Guitar    |
| Piano   |            3 |                       0 | Grand Piano     |
| Strings |            4 |                      48 | String Ensemble |
| Winds   |            5 |                      73 | Flute           |

The table shows the starting template, not fixed roles. The first drum kit uses GM channel 10. Extra kits use GS rhythm mode, which some external MIDI players do not support. When slot 01 is melodic, it uses channel 6. Changing an instrument leaves the written notes untouched. Drum kits use GM percussion pitches. In C major, `C,,` plays the kick, `D,,` the snare and `^F,,` the closed hi-hat. MIDI files carry bank and program events, not samples. External players use their own sound banks.

The app ships `studio.sf3`. To rebuild it, extract `FluidR3_GM.sf2` from the Debian package linked in the license notice. With FFmpeg and libvorbis installed, run `pnpm exec tsx apps/workstation/src/dev/build-studio-soundfont.ts /path/to/FluidR3_GM.sf2` from the repository root.
<p align="left">
  <a href="#license"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows_10%2F11_First-0078D6?logo=windows&logoColor=white" alt="Platform: Windows First" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D24_%3C25-339933?logo=node.js&logoColor=white" alt="Node.js version" />
  <img src="https://img.shields.io/badge/pnpm-%3E%3D9_%3C10-F69220?logo=pnpm&logoColor=white" alt="pnpm version" />
  <img src="https://img.shields.io/badge/Architecture-Local--First_%7C_Agent--First-success" alt="Architecture" />
</p>

---

<!-- DEMO PLACEHOLDER: Add walkthrough video, GIF, or screenshot here (e.g. ![lie Walkthrough](docs/assets/demo.gif)) -->

## The 10-Second Pitch: How lie Works

lie brings explicit boundaries, validation, and transactional workflows inspired by modern software engineering into music composition.

```
User Intent (Natural Language)
               │
               ▼
   Bounded Task Scope (UI-Selected Measures & Tracks)
               │
               ▼
   Codex CLI Agent Runtime
               │
               ▼
   Music Core MCP Tools (Constrained Musical Mutation Surface)
               │
               ▼
   Candidate Workspace (Isolated Git Worktree)
               │
               ▼
   Deterministic Validation (Barline, Meter & Velocity Diagnostics)
               │
               ▼
   A/B Audition (Compare Stable Current vs Proposed Candidate)
               │
       ┌───────┴───────┐
       ▼               ▼
[ Accept Change ]  [ Reject Change ]
(Advance Project)  (Clean Rollback)
```

---

## What is lie?

### Comparison & Problem Space

| Dimension            | Traditional DAWs & DAW-MCPs (Ableton, Logic, Cubase)     | End-to-End Generative AI (Suno, Udio)                                    | **lie (The Music Harness)**                                       |
| :------------------- | :------------------------------------------------------- | :----------------------------------------------------------------------- | :---------------------------------------------------------------- |
| **Representation**   | Complex project state & plugin-specific formats          | Primarily rendered audio outputs                                         | **Project Canonical ABC Profile (structured text)**               |
| **AI Interaction**   | External scripting overhead & GUI automation constraints | Prompt-in, flattened-waveform-out                                        | **Constrained, domain-specific MCP tool surface**                 |
| **Edit Control**     | Manual routing overhead; high barrier to entry           | Limited fine-grained structural editing                                  | **UI Task Scope restricts edits to designated measures/tracks**   |
| **State Management** | Local undo history                                       | Generation-oriented revision workflow                                    | **Git-backed `Current` vs `Candidate` isolation**                 |
| **Verification**     | Manual auditioning for errors                            | Output-level issues often require regeneration or external audio editing | **Deterministic syntax & duration checks with agent self-repair** |
| **Portability**      | Proprietary project formats & plugin dependencies        | Primarily rendered audio output                                          | **Multi-track Standard MIDI (.mid) & rendered WAV export**        |

### Core Philosophy: The Music Harness

lie does not treat AI as a monolithic audio generator. Instead, it provides an **agentic music harness**:

- The human creator directs **what** to compose via natural language and defines **where** to compose via timeline UI selection.
- The language model reasons about harmony, arrangement, and groove, but is restricted to a **constrained MCP tool surface with explicit authorization boundaries**.
- Project mutations are validated deterministically, audited in an isolated workspace, and merged into the project only upon explicit user acceptance.

---

## Key Features

### 1. Project Canonical ABC Profile

Musical compositions are stored in a canonicalized ABC profile defined by lie. This structured, text-based representation serves as the single source of truth from which all downstream artifacts are deterministically derived:

- Multi-track Standard MIDI (`.mid`) files
- Playback engine runtime states (openDAW / SpessaSynth)
- Rendered audio exports (`.wav`)

### 2. Opinionated Six-Role Arrangement Model

To maintain a clear, intentionally constrained arrangement model, the current workstation scope organizes projects around a fixed six-role ensemble:

- 🥁 `track.drums`: Rhythmic foundation, groove, velocity dynamics, and fills
- 🎸 `track.bass`: Harmonic root motion and rhythmic anchor
- 🎸 `track.guitar`: Rhythmic comping, riffs, arpeggios, and lead lines
- 🎹 `track.keys`: Chords, harmonic pad textures, and counter-melodies
- 🎻 `track.strings`: Sustained pads, dynamic swells, and counterpoint
- 🎷 `track.winds`: Melodic accents, solo lines, and horn stabs

### 3. Scope-Constrained Editing (Bounded Task Scope)

When the user highlights specific measures and tracks on the timeline, that selection establishes an explicit authorization boundary (**Task Scope**):

- The Agent is authorized to modify _only_ the designated tracks and time range.
- The Agent cannot alter measures or tracks outside this active scope.
- If broader modifications are required, the Agent must request a `requestScopeExtension` operation, which requires explicit user approval before execution.

### 4. Candidate Transactions & A/B Audition

- **Stable Current Baseline:** The verified baseline composition remains untouched during agent execution.
- **Isolated Candidate:** The Agent stages mutations inside an isolated Git worktree branch (`Candidate`).
- **A/B Audition:** The user can switch playback between the stable `Current` state and the proposed `Candidate` state inside the desktop shell.
- **Accept / Reject Workflow:** Accepting advances the project to the new revision; rejecting cleanly discards the candidate worktree without project state leakage.

### 5. Deterministic Validation & Autonomous Self-Repair

Before a candidate reaches user audition, it passes through an automated validation engine:

- **Barline & Duration Checks:** Verifies that every voice strictly matches the tick duration dictated by the project meter.
- **Tie-Chain Integrity:** Confirms tied notes resolve to matching pitches across measure boundaries.
- **MIDI Parameter Boundaries:** Enforces velocity bounds (`1–127`) and pitch ranges.
- **Tick-0 Authority:** Verifies that global tempo (`Q:`) and time signature (`M:`) are established exclusively at Tick-0 to prevent voice desynchronization.
- **Structured Error Feedback:** Syntax and tick discrepancy errors are returned to the Agent as structured diagnostics, enabling autonomous self-repair cycles before user evaluation.

### 6. Portable Outputs

- Export multi-track **Standard MIDI** files for further arrangement and production in external DAWs.
- Export rendered **WAV** audio stems directly from the desktop workstation.

---

## System Architecture

lie is structured as a decoupled, multi-process desktop system to maintain responsive UI, clear process isolation, and fault boundaries.

```
┌────────────────────────────────────────────────────────────────────────┐
│                   Electron Main (Service Supervisor)                   │
│  - Process Lifecycles, Supervision & Heartbeats                        │
│  - Typed IPC Router & Security Boundaries                              │
│  - Settings & API Key Storage                                          │
└───────────────┬────────────────────────────────────────┬───────────────┘
                │                                        │
┌───────────────▼────────────────┐      ┌────────────────▼───────────────┐
│       React Renderer           │      │   Codex CLI Agent Runtime      │
│  - Multi-track Timeline UI     │      │  - Agentic Workflow Engine     │
│  - Transport & A/B Audition    │      │  - LLM Prompt & Reasoning Loop │
│  - openDAW / SpessaSynth SF2   │      │  - Style Skill Loader          │
│  - Playback Engine             │      │  - MCP Client                  │
└───────────────┬────────────────┘      └────────────────┬───────────────┘
                │ Typed IPC                              │ Loopback HTTP / SSE
┌───────────────▼────────────────────────────────────────▼───────────────┐
│                       Music Core Utility Process                       │
│  - Project State & Canonical ABC Engine                                │
│  - Git Worktree Transaction Engine (Current vs Candidate)              │
│  - Domain MCP Tools (Fail-closed authorization fences)                 │
│  - Deterministic Barline, Meter & Velocity Validators                  │
└────────────────────────────────────────────────────────────────────────┘
```

### Agent Tool Surface

The Agent is not exposed filesystem, shell, or raw Git tools. All queries and musical modifications occur exclusively through typed Model Context Protocol (MCP) tools exposed by the Music Core process.

Authoritative schemas are defined in [`packages/contracts/src/mcp.ts`](packages/contracts/src/mcp.ts) and implemented in [`apps/workstation/src/core/mcp/music-core-mcp-server.ts`](apps/workstation/src/core/mcp/music-core-mcp-server.ts). The current implementation exposes 10 domain-specific tools:

| MCP Tool Name             | Functionality & Constraints                                                         |
| :------------------------ | :---------------------------------------------------------------------------------- |
| `getTaskContext`          | Reads active candidate task context, task ID, and scope parameters.                 |
| `getScopedComposition`    | Returns canonical ABC fragments strictly inside the authorized Task Scope.          |
| `submitGenerationPlan`    | Registers a multi-step composition roadmap for initial user review.                 |
| `requestScopeExtension`   | Submits an asynchronous operation to request expanded track/bar permissions.        |
| `getOperation`            | Polls the authoritative status of long-running operations (plans/extensions).       |
| `cancelOperation`         | Explicitly retracts a pending scope or plan operation.                              |
| `replaceScopedMusic`      | Writes validated voice fragments exclusively into the authorized track/time window. |
| `updateMusicalProperties` | Updates global meter and initial tempo at Tick-0 authority.                         |
| `resizeComposition`       | Adjusts project measure count (decoupled from write authorization).                 |
| `finishTask`              | Runs final preflight validation and seals the Candidate for user audition.          |

---

## Built-in Music Style Skills

lie includes modular musical craft guides located in `music-style-skills/`. These skills direct symbolic composition parameters—harmonic density, voicing, rhythm, register, dynamics, and arrangement roles:

- 🎸 **Shoegaze (`shoegaze`):** Slow harmonic rhythm, extended chord voicings (`maj7`, `add9`, `sus2`), pedal tones across chord changes, sustained melodic beds, and understated vocal-role melodies.
- 🌧️ **Midwest Emo (`midwest-emo`):** Clean arpeggiated figures, suspended intervals, angular dynamic contrasts (loud-quiet transitions), suspended chord voicings, and syncopated drumming.
- ⚡ **Metal (`metal`):** Syncopated down-beat rhythms, pedal tones, rapid double-bass drum patterns, syncopated accents, and minor/phrygian voice-leading.
- 🌌 **Post-Rock (`post-rock`):** Long-form dynamic arcs, repeated melodic motifs across expanding registers, and gradual multi-voice density builds.
- 🎤 **Pop (`pop`):** Concise functional chord loops, syncopated four-on-the-floor kick grooves, transparent instrument register separation, and focused top-line phrases.
- 🎧 **Rap / Trap (`rap`):** Syncopated sub-bass root motion, subdivided hi-hat divisions (triplets and 32nds), snare placements, and sparse harmonic counter-lines.

---

## Repository Layout

```
Music-Harness/
├── apps/
│   ├── workstation/              # Electron desktop application
│   │   └── src/
│   │       ├── main/             # Electron main process & service supervisor
│   │       ├── preload/          # Secure IPC context bridge
│   │       ├── renderer/         # React UI (timeline, transport, agent panel, playback)
│   │       ├── core/             # Music core: ABC engine, Git transactions, MCP tools
│   │       └── shared/           # Typed IPC contracts and bridges
│   └── agent/                    # Agent runtime (isolated Codex CLI + MCP)
├── packages/
│   └── contracts/                # Cross-boundary domain schemas, IPC types & MCP schemas
├── music-style-skills/           # Decoupled genre style knowledge bases
├── docs/                         # Architecture specifications and product PRDs
└── patches/                      # Locked pnpm patches (spessasynth_lib)
```

---

## Getting Started

### Prerequisites

- **Operating System:** Windows 10/11 is the primary tested platform. macOS/Linux support is not yet officially validated.
- **Node.js:** `>=24 <25` (enforced via `.node-version` and `.npmrc`)
- **pnpm:** `>=9 <10` (enforced via `package.json`)

### Installation

1. **Clone the repository:**

   ```bash
   git clone https://github.com/10000-C/Music-Harness.git
   cd Music-Harness
   ```

2. **Install workspace dependencies:**
   ```bash
   pnpm install --frozen-lockfile
   ```
   > **Note:** `.npmrc` enforces `engine-strict=true`. Installation will fail if run on an unsupported Node.js version.
   > The workspace includes a locked patch (`patches/spessasynth_lib@4.3.14.patch`) that reconciles `spessasynth_lib` type definitions with `BasicMIDI`.

### Running the Desktop App

To start the Electron application in development mode:

```bash
# UI-only development (default stubs)
pnpm --filter @agent-music/workstation dev
```

This starts electron-vite in dev mode: it builds the main/preload processes, serves the renderer at `http://localhost:5173`, and opens the Electron window.

There are three service-fleet modes, selected by environment variables (see [`service-entry-resolver.ts`](apps/workstation/src/main/service-entry-resolver.ts)):

| Mode                              | Env vars                      | core (project) service            | agent service            |
| --------------------------------- | ----------------------------- | --------------------------------- | ------------------------ |
| UI-only (default `pnpm dev`)      | `AGENT_MUSIC_FAKE_SERVICES=1` | fake stub                         | fake stub                |
| Real core + fake agent            | `AGENT_MUSIC_FAKE_AGENT=1`    | real project service + MCP server | fake stub                |
| Full real stack (`pnpm dev:real`) | _(none)_                      | real project service + MCP server | isolated Codex CLI + MCP |

The default `dev` script uses `AGENT_MUSIC_FAKE_SERVICES=1`, so **both** services are stubs — the UI renders, but `project.create` and other core commands are silently dropped.

Open **Model provider** on the welcome screen or **Settings** in a project. Choose a provider and select **Save Changes**:

- **Account** uses the app's own Codex login. Select **Sign in with ChatGPT** to open the browser. Alternatively run `pnpm --filter @agent-music/agent codex:login` from the repository root. The CLI uses `~/.agent-music/codex`, not your terminal's `~/.codex`.
- **Custom API** uses a model, API base URL and key. Leave the key blank to reuse it at the same URL. Changing URLs requires a new key. Keys are stored in the local `settings.json`, not in the project. Existing API-only settings select this mode until you change it.
- **Local Model** connects to an already running Ollama or LM Studio server on loopback. Enter an installed model name. The app neither downloads models nor forwards the saved API key to the local server.

Both API modes need streaming `POST /v1/responses` with tool support. Switching preserves saved profiles and does not fall back to another provider on failure. The next message in an existing chat can send its history to the new provider. Start a new chat to keep that context separate. Older threads originally created with the built-in `openai` provider can only resume in Account mode.

To run with the **real Music Core service** (enabling project creation, Git worktrees, and ABC compilation) and a stub agent:

```bash
# Bash / Zsh
cd apps/workstation
AGENT_MUSIC_FAKE_AGENT=1 AGENT_MUSIC_INCLUDE_FAKE_SERVICES=1 electron-vite dev

# PowerShell (Windows)
cd apps/workstation
$env:AGENT_MUSIC_FAKE_AGENT = "1"
$env:AGENT_MUSIC_INCLUDE_FAKE_SERVICES = "1"
electron-vite dev
```

### Common Gotchas

#### VS Code Terminal (`ELECTRON_RUN_AS_NODE`)

If launching from VS Code's integrated terminal results in:

```
SyntaxError: The requested module 'electron' does not provide an export named 'BrowserWindow'
```

VS Code injects `ELECTRON_RUN_AS_NODE=1` into child terminal environments. Unset it before running:

```bash
# Bash / Zsh
unset ELECTRON_RUN_AS_NODE
pnpm --filter @agent-music/workstation dev

# PowerShell
$env:ELECTRON_RUN_AS_NODE = $null
pnpm --filter @agent-music/workstation dev
```

---

## Scripts Reference

### Root Workspace

| Command          | Description                                                          |
| :--------------- | :------------------------------------------------------------------- |
| `pnpm check`     | Runs full CI checks (`format:check` + `lint` + `typecheck` + `test`) |
| `pnpm typecheck` | TypeScript type checking across all workspace packages               |
| `pnpm lint`      | Runs ESLint                                                          |
| `pnpm format`    | Auto-formats code with Prettier                                      |
| `pnpm test`      | Executes workspace test suite via Vitest                             |

### Workstation (`apps/workstation`)

| Command                  | Description                                 |
| :----------------------- | :------------------------------------------ |
| `pnpm dev`               | Starts Electron workstation in dev mode     |
| `pnpm dev:renderer`      | Runs only the Vite renderer server          |
| `pnpm build`             | Production build via electron-vite          |
| `pnpm test`              | Runs workstation unit and integration tests |
| `pnpm smoke:shell`       | Desktop shell smoke test suite              |
| `pnpm smoke:spessasynth` | SpessaSynth playback smoke test suite       |

---

## Roadmap

- [ ] **Acoustic / Neural Rendering:** Explore pairing lie's structured ABC harness with open-weights neural acoustic decoders (e.g., yue2) for high-fidelity audio synthesis while maintaining full symbolic control.
- [ ] **LLM-Programmable Timbre & DSP Effects:** Enable the Agent to author and modulate DSP effects (reverbs, delays, distortions, filter chains) directly through natural language.
- [ ] **Hybrid Graphical & Symbolic Editing:** Add interactive **Piano Roll**, **Guitar Tablature**, and **Automation Curves** to the timeline alongside symbolic ABC generation.
- [ ] **Community Style & SoundFont Ecosystem:** Standardize specifications for user-contributed musical style skills and SoundFont (SF2/SFZ) instrument banks.

---

## Contributing

Contributions are welcome! Please ensure:

1. All changes pass `pnpm check`.
2. Any music mutation preserves the canonical ABC invariants and permission boundaries.
3. Commit messages follow conventional commit guidelines.

---

## License

lie (Music Harness) is licensed under the **Apache License, Version 2.0**. See the [LICENSE](LICENSE) file in the repository root for the full license text.
