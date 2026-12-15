# Agent Music Workstation

A **local-first, agent-first desktop music creation workstation**. You describe a musical idea in natural language; an agent, constrained by a local MCP tool surface, creates and edits a structured composition. The [ABC](https://abcnotation.com/) score owns the notes. `sound-config.json` owns each track’s instrument, volume, brightness, and pan.

The desktop runs a pinned copy of Codex CLI for chat. See the [product direction](docs/product/music-workspace-direction.md) for the proposed cross-device workspace and audio tools.

## How it works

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

## Repository layout

```
agent-music-workstation/
├── apps/
│   ├── workstation/        # Electron app (main + preload + React renderer)
│   │   └── src/
│   │       ├── main/       # Electron main process, service supervisor
│   │       ├── preload/    # context bridge
│   │       ├── renderer/   # React UI (timeline, transport, agent panel, playback)
│   │       ├── core/       # music domain: project, composition, candidate
│   │       └── shared/     # typed bridges shared across process boundaries
│   └── agent/              # agent runtime (isolated Codex CLI + MCP)
└── packages/
    └── contracts/          # cross-boundary domain types & schemas
```

Detailed process/module boundaries are specified in [`docs/architecture/Agent Music Workstation System Architecture.md`](docs/architecture/Agent%20Music%20Workstation%20System%20Architecture.md) and the product scope in [`docs/product/Agent Music Workstation PRD.md`](docs/product/Agent%20Music%20Workstation%20PRD.md).

## Requirements

- **Node.js `>=24 <25`** (see `.node-version`)
- **pnpm `>=9 <10`** (see `package.json` `packageManager`)

## Setup

```bash
pnpm install
```

`engine-strict` is on (`.npmrc`), so the install will refuse to run on the wrong Node version.

The workstation keeps a small pnpm patch for `spessasynth_lib@4.3.14` in
[`patches/spessasynth_lib@4.3.14.patch`](patches/spessasynth_lib@4.3.14.patch).
It reconciles the package's `MIDIData.embeddedSoundBank` declaration with its
`BasicMIDI` base type and does not change runtime code. If TypeScript reports
`MIDIData`/`BasicMIDI` incompatibility after switching branches, reinstall the
workspace with Node 24 so pnpm reapplies the locked patch:

```bash
pnpm install --frozen-lockfile
```

## Running the desktop app

```bash
pnpm --filter @agent-music/workstation dev
# or: cd apps/workstation && pnpm dev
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

Start the **full production stack** with real Core and Codex:

```bash
pnpm --filter @agent-music/workstation dev:real
# or: cd apps/workstation && pnpm dev:real
```

### Environment variables

| Variable                    | Description                                                           | Default                           |
| --------------------------- | --------------------------------------------------------------------- | --------------------------------- |
| `AGENT_MUSIC_HOME`          | Root directory for runtime descriptor, settings, and session storage  | `~/.agent-music`                  |
| `AGENT_MUSIC_AGENT_ENTRY`   | File path override for the Agent child process entry script           | `out/main/agent-service-entry.js` |
| `AGENT_MUSIC_FAKE_SERVICES` | Set to `1` to run all services as lightweight stubs                   | _(unset)_                         |
| `AGENT_MUSIC_FAKE_AGENT`    | Set to `1` to run only the Agent service as a stub while Core is real | _(unset)_                         |

### Known gotcha: VS Code terminal

If you launch the app from VS Code's integrated terminal and get:

```
SyntaxError: The requested module 'electron' does not provide an export named 'BrowserWindow'
```

VS Code exports `ELECTRON_RUN_AS_NODE=1` into the environment, which makes the spawned Electron run in plain-Node mode. Unset it first:

```bash
unset ELECTRON_RUN_AS_NODE   # bash/zsh
# PowerShell: $env:ELECTRON_RUN_AS_NODE = $null
pnpm --filter @agent-music/workstation dev
```

## Scripts

Root:

| Command                             | What it does                     |
| ----------------------------------- | -------------------------------- |
| `pnpm typecheck`                    | TypeScript across the workspace  |
| `pnpm lint`                         | ESLint                           |
| `pnpm format` / `pnpm format:check` | Prettier write / check           |
| `pnpm test`                         | Vitest (workspace)               |
| `pnpm check`                        | format + lint + typecheck + test |

Workstation (`apps/workstation`):

| Command                  | What it does                                                    |
| ------------------------ | --------------------------------------------------------------- |
| `pnpm dev`               | Launch the Electron app in stub dev mode                        |
| `pnpm dev:real`          | Launch with real Core (MCP server) and real Agent child process |
| `pnpm dev:renderer`      | Run only the renderer dev server                                |
| `pnpm build`             | Production build via electron-vite                              |
| `pnpm test`              | Unit/integration tests                                          |
| `pnpm smoke:shell`       | Desktop-shell smoke test with fake services (builds first)      |
| `pnpm smoke:real`        | Real dual-process smoke test with embedded MCP server           |
| `pnpm smoke:spessasynth` | SpessaSynth playback smoke test (builds first)                  |

## License

Open source, local-first. Compatible with the AGPL distribution model — see the product requirements document for the intended release terms.
