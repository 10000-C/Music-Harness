import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  _electron,
  type ElectronApplication,
  type Page,
} from 'playwright-core';
import type {
  AgentCommand,
  AgentEvent,
  CandidateCommand,
  ProjectCommand,
  ProjectId,
} from '@agent-music/contracts';
import type {
  AgentSettings,
  CandidateStateSnapshot,
  CoreCandidateEventNotification,
  DesktopBridge,
  PlaybackSnapshotSource,
} from '@agent-music/workstation/desktop-api';

export type BridgeObservation =
  | { readonly kind: 'agent'; readonly at: number; readonly value: AgentEvent }
  | {
      readonly kind: 'candidate';
      readonly at: number;
      readonly value: CoreCandidateEventNotification;
    };

interface ObservationWindow extends Window {
  __agentEvalEvents?: BridgeObservation[];
}

const execFileAsync = promisify(execFile);
const workstationDirectory = fileURLToPath(
  new URL('../../../workstation/', import.meta.url),
);

export const productionEnvironment = (
  home: string,
  inherited: NodeJS.ProcessEnv = process.env,
): Record<string, string> => {
  const env = Object.fromEntries(
    Object.entries(inherited).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  for (const key of [
    'ELECTRON_RUN_AS_NODE',
    'ELECTRON_RENDERER_URL',
    'NODE_OPTIONS',
    'AGENT_MUSIC_SMOKE',
    'AGENT_MUSIC_FAKE_SERVICES',
    'AGENT_MUSIC_FAKE_AGENT',
    'AGENT_MUSIC_AGENT_ENTRY',
    'AGENT_MUSIC_REAL_CORE',
    'AGENT_MUSIC_SPESSA_SPIKE',
  ])
    Reflect.deleteProperty(env, key);
  return { ...env, AGENT_MUSIC_HOME: home, AGENT_MUSIC_DIAGNOSTICS: '1' };
};

/** Uses only the preload API. No service instance or Main internals are available here. */
export class DesktopDriver {
  private readonly output: string[] = [];
  private constructor(
    readonly app: ElectronApplication,
    private readonly page: Page,
  ) {
    for (const stream of [app.process().stdout, app.process().stderr])
      stream?.on('data', (chunk: Buffer) => {
        this.output.push(chunk.toString());
      });
  }

  static async launch(home: string): Promise<DesktopDriver> {
    const main = join(workstationDirectory, 'out', 'main', 'index.js');
    await access(main).catch(() => {
      throw new Error(
        'Build the production desktop first: pnpm --filter @agent-music/workstation build',
      );
    });
    const executable: unknown = createRequire(
      join(workstationDirectory, 'package.json'),
    )('electron');
    if (typeof executable !== 'string')
      throw new Error('Electron executable is unavailable');
    const app = await _electron.launch({
      executablePath: executable,
      args: [main, `--user-data-dir=${join(home, 'browser')}`],
      cwd: workstationDirectory,
      env: productionEnvironment(home),
      timeout: 40_000,
    });
    try {
      const page = await app.firstWindow({ timeout: 40_000 });
      page.setDefaultTimeout(15_000);
      const deadline = Date.now() + 40_000;
      for (;;) {
        const state = await page.evaluate(async () =>
          window.agentMusic?.getServiceSnapshot(),
        );
        if (state?.core === 'ready' && state.agent === 'ready') break;
        if (Date.now() >= deadline)
          throw new Error(
            `Production services did not become ready: ${JSON.stringify(state)}`,
          );
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await page.evaluate(() => {
        const bridge = window.agentMusic;
        if (!bridge) throw new Error('Production preload API is unavailable');
        const observed = window as ObservationWindow;
        observed.__agentEvalEvents = [];
        bridge.onAgentEvent((value) => {
          observed.__agentEvalEvents?.push({
            kind: 'agent',
            at: Date.now(),
            value,
          });
        });
        bridge.onCandidateEvent((value) => {
          observed.__agentEvalEvents?.push({
            kind: 'candidate',
            at: Date.now(),
            value,
          });
        });
      });
      return new DesktopDriver(app, page);
    } catch (error) {
      await app.close().catch(() => undefined);
      throw error;
    }
  }

  async buildHashes(): Promise<Readonly<Record<string, string>>> {
    const files = [
      'main/index.js',
      'main/agent-service-entry.js',
      'main/project-service-entry.js',
      'preload/index.cjs',
      'renderer/index.html',
    ];
    return Object.fromEntries(
      await Promise.all(
        files.map(async (file): Promise<[string, string]> => [
          file,
          createHash('sha256')
            .update(await readFile(join(workstationDirectory, 'out', file)))
            .digest('hex'),
        ]),
      ),
    );
  }

  agent(command: AgentCommand): ReturnType<DesktopBridge['dispatchAgent']> {
    return this.page.evaluate(async (value) => {
      if (!window.agentMusic)
        throw new Error('Production preload API is unavailable');
      return window.agentMusic.dispatchAgent(value);
    }, command);
  }

  project(
    command: ProjectCommand,
  ): ReturnType<DesktopBridge['dispatchProject']> {
    return this.page.evaluate(async (value) => {
      if (!window.agentMusic)
        throw new Error('Production preload API is unavailable');
      return window.agentMusic.dispatchProject(value);
    }, command);
  }

  candidate(
    command: CandidateCommand,
  ): ReturnType<DesktopBridge['dispatchCandidate']> {
    return this.page.evaluate(async (value) => {
      if (!window.agentMusic)
        throw new Error('Production preload API is unavailable');
      return window.agentMusic.dispatchCandidate(value);
    }, command);
  }

  settings(
    settings: AgentSettings,
  ): ReturnType<DesktopBridge['writeSettings']> {
    return this.page.evaluate(async (value) => {
      if (!window.agentMusic)
        throw new Error('Production preload API is unavailable');
      return window.agentMusic.writeSettings(value);
    }, settings);
  }

  async state(projectId: ProjectId): Promise<CandidateStateSnapshot> {
    const result = await this.page.evaluate(async (id) => {
      if (!window.agentMusic)
        throw new Error('Production preload API is unavailable');
      return window.agentMusic.readCandidateState(id);
    }, projectId);
    if (!result.ok) throw new Error(`${result.code}: ${result.userMessage}`);
    return result.state;
  }

  async snapshot(projectId: ProjectId, source: PlaybackSnapshotSource) {
    const result = await this.page.evaluate(
      async ({ id, reference }) => {
        if (!window.agentMusic)
          throw new Error('Production preload API is unavailable');
        const reply = await window.agentMusic.readPlaybackSnapshot(
          id,
          reference,
        );
        if (!reply.ok) throw new Error(`${reply.code}: ${reply.userMessage}`);
        const { compilation } = reply.snapshot;
        return {
          revision: reply.snapshot.revision,
          ...compilation,
          midiDocument: {
            ...compilation.midiDocument,
            fileBytes: Array.from(compilation.midiDocument.fileBytes),
          },
        };
      },
      { id: projectId, reference: source },
    );
    if (result.revision !== source.revision)
      throw new Error(
        'Playback snapshot revision does not match the requested authority',
      );
    return result;
  }

  async current() {
    const result = await this.page.evaluate(async () => {
      if (!window.agentMusic)
        throw new Error('Production preload API is unavailable');
      const reply = await window.agentMusic.readCurrentPlayback();
      if (reply?.type !== 'playback.current')
        throw new Error(
          'Current playback is unavailable through production IPC',
        );
      const { compilation } = reply;
      return {
        revision: reply.revision,
        ...compilation,
        midiDocument: {
          ...compilation.midiDocument,
          fileBytes: Array.from(compilation.midiDocument.fileBytes),
        },
      };
    });
    return result;
  }

  async events(): Promise<readonly BridgeObservation[]> {
    return this.page.evaluate(
      () => (window as ObservationWindow).__agentEvalEvents ?? [],
    );
  }

  async close(): Promise<void> {
    const pid = this.app.process().pid;
    try {
      await Promise.race([
        (async () => {
          const exited = new Promise<void>((resolve) =>
            this.app.process().once('exit', () => {
              resolve();
            }),
          );
          void this.app.close().catch(() => undefined);
          await exited;
        })(),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => {
            reject(
              new Error(
                `Desktop shutdown timed out: ${this.output.join('').slice(-4000)}`,
              ),
            );
          }, 15_000);
          timer.unref();
        }),
      ]);
    } catch (error) {
      if (pid !== undefined && this.app.process().exitCode === null) {
        if (process.platform === 'win32')
          await execFileAsync('taskkill', ['/pid', String(pid), '/t', '/f']);
        else this.app.process().kill('SIGKILL');
      }
      throw error;
    }
  }
}
