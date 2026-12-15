import { BrowserWindow, dialog, session } from 'electron';
import { join } from 'node:path';
import { writeSmokeLog } from './smoke-log.js';

interface RendererSmokeState {
  readonly require: string;
  readonly process: string;
  readonly ipc: string;
  readonly bridge: readonly string[];
  readonly snapshot: {
    readonly core: string;
    readonly agent: string;
  };
  readonly ui: {
    readonly shell: boolean;
    readonly trackCount: number;
    readonly agentTitle: string | null;
  };
  readonly projectFlow?: string;
}

interface SpessaSynthSmokeState {
  readonly require: string;
  readonly process: string;
  readonly ipc: string;
  readonly bridge: readonly string[];
  readonly report: {
    readonly schemaVersion: number;
    readonly status: string;
    readonly phase: string;
    readonly checks: readonly unknown[];
  };
}

interface MainWindowOptions {
  readonly onRendererReady?: (state: RendererSmokeState) => void;
  readonly onSpessaSynthReady?: (state: SpessaSynthSmokeState) => void;
}

export const secureWebPreferences = (): Electron.WebPreferences => ({
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  preload: join(__dirname, '../preload/index.cjs'),
});
const spessaSynthQuery = (): Record<string, string> | undefined =>
  process.env.AGENT_MUSIC_SPESSA_SPIKE === '1'
    ? {
        'spessa-spike': '1',
        ...(process.env.AGENT_MUSIC_AUDIBLE === '1' ? { audible: '1' } : {}),
      }
    : undefined;

export const loadRenderer = (window: BrowserWindow): Promise<void> => {
  const query = spessaSynthQuery();
  if (process.env.ELECTRON_RENDERER_URL) {
    const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL);
    if (query !== undefined) {
      for (const [key, value] of Object.entries(query)) {
        rendererUrl.searchParams.set(key, value);
      }
    }
    return window.loadURL(rendererUrl.toString());
  }
  return window.loadFile(join(__dirname, '../renderer/index.html'), {
    ...(query === undefined ? {} : { query }),
  });
};
export const createMainWindow = (
  options: MainWindowOptions = {},
): BrowserWindow => {
  const smokeWidth = Number.parseInt(
    process.env.AGENT_MUSIC_WINDOW_WIDTH ?? '1512',
    10,
  );
  const window = new BrowserWindow({
    show: false,
    title: 'lie',
    icon: join(
      __dirname,
      process.env.ELECTRON_RENDERER_URL
        ? '../../src/renderer/public/lie.ico'
        : '../renderer/lie.ico',
    ),
    width: Number.isFinite(smokeWidth) ? smokeWidth : 1512,
    height: 982,
    minWidth: 1080,
    minHeight: 720,
    useContentSize: true,
    backgroundColor: '#090a0d',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#090a0d',
      symbolColor: '#8c94a8',
      height: 38,
    },
    webPreferences: secureWebPreferences(),
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'Discard unsaved sound changes?',
      detail: 'Stay to save your sound as a candidate.',
      buttons: ['Stay', 'Discard and leave'],
      defaultId: 0,
      cancelId: 0,
    });
    // In Electron, cancelling this event permits navigation after beforeunload blocked it.
    if (choice === 1) event.preventDefault();
  });
  window.setMenu(null); // Completely remove the ugly legacy Windows menu
  window.webContents.on('will-navigate', (event, url) => {
    // Allow same-origin navigation to the Vite dev server (HMR full reloads)
    // while still blocking navigation away from the app.
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl !== undefined && url.startsWith(devUrl)) return;
    event.preventDefault();
  });
  window.once('ready-to-show', () => {
    window.show();
  });
  if (process.env.AGENT_MUSIC_SMOKE === '1') {
    window.webContents.once('did-finish-load', () => {
      writeSmokeLog('SMOKE:renderer-loaded');
      if (process.env.AGENT_MUSIC_SPESSA_SPIKE === '1') {
        void window.webContents
          .executeJavaScript(
            `(async () => {
              const deadline = Date.now() + 5000;
              while (globalThis.__spessaSynthSpikeReport === undefined && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 25));
              }
              const reportPromise = globalThis.__spessaSynthSpikeReport;
              if (reportPromise === undefined) {
                throw new Error('SpessaSynth report promise was not registered.');
              }
              const report = await Promise.race([
                reportPromise,
                new Promise((resolve) => setTimeout(() => resolve({
                  schemaVersion: 1,
                  mode: 'generated',
                  status: 'failed',
                  phase: 'boot',
                  checks: [],
                  error: 'SpessaSynth renderer probe timed out.'
                }), 20000))
              ]);
              return {
                require: typeof globalThis.require,
                process: typeof globalThis.process,
                ipc: typeof globalThis.ipcRenderer,
                bridge: Object.keys(globalThis.agentMusic ?? {}).sort(),
                report
              };
            })()`,
          )
          .then((value: unknown) => {
            if (
              typeof value === 'object' &&
              value !== null &&
              typeof (value as Partial<SpessaSynthSmokeState>).require ===
                'string' &&
              typeof (value as Partial<SpessaSynthSmokeState>).process ===
                'string' &&
              typeof (value as Partial<SpessaSynthSmokeState>).ipc ===
                'string' &&
              Array.isArray((value as Partial<SpessaSynthSmokeState>).bridge) &&
              typeof (value as Partial<SpessaSynthSmokeState>).report ===
                'object'
            ) {
              options.onSpessaSynthReady?.(value as SpessaSynthSmokeState);
            } else {
              writeSmokeLog(
                `SMOKE:spessasynth-state-invalid:${JSON.stringify(value)}`,
              );
            }
          })
          .catch((error: unknown) => {
            writeSmokeLog(`SMOKE:spessasynth-state-error:${String(error)}`);
          });
        return;
      }
      void window.webContents
        .executeJavaScript(
          `(async () => {
            const bridge = globalThis.agentMusic;
            await new Promise((resolve) => {
              const deadline = Date.now() + 10000;
              const poll = async () => {
                const snapshot = await bridge?.getServiceSnapshot?.();
                const domReady =
                  document.querySelector('.live-project-workspace, .workstation-shell') !== null;
                const coreReady = snapshot?.core === 'ready';
                if ((domReady && coreReady) || Date.now() >= deadline) {
                  resolve(undefined);
                  return;
                }
                setTimeout(poll, 25);
              };
              void poll();
            });
            const projectPath = ${JSON.stringify(process.env.AGENT_MUSIC_B2_SMOKE_PROJECT ?? '')};
            let projectFlow;
            if (projectPath.length > 0) {
              const created = await bridge?.dispatchProject?.({
                type: 'project.create',
                requestId: 'electron-project-create',
                projectPath
              });
              const closed = created?.ok === true
                ? await bridge?.dispatchProject?.({ type: 'project.close', requestId: 'electron-project-close' })
                : undefined;
              projectFlow = created?.ok === true && created.event?.type === 'project.opened' && closed?.ok === true && closed.event?.type === 'project.closed'
                ? 'passed'
                : 'failed';
            }
            return {
              require: typeof globalThis.require,
              process: typeof globalThis.process,
              ipc: typeof globalThis.ipcRenderer,
              bridge: Object.keys(bridge ?? {}).sort(),
              snapshot: await bridge?.getServiceSnapshot?.(),
              projectFlow,
              ui: {
                shell: document.querySelector('.live-project-workspace, .workstation-shell') !== null,
                trackCount: document.querySelectorAll('.track-row[data-track-id]').length,
                agentTitle:
                  document.querySelector(
                    '.agent-panel__header h2, .agent-chat__header h2',
                  )?.textContent ?? null,
              }
            };
          })()`,
        )
        .then((value: unknown) => {
          if (
            typeof value === 'object' &&
            value !== null &&
            typeof (value as Partial<RendererSmokeState>).require ===
              'string' &&
            typeof (value as Partial<RendererSmokeState>).process ===
              'string' &&
            typeof (value as Partial<RendererSmokeState>).ipc === 'string' &&
            Array.isArray((value as Partial<RendererSmokeState>).bridge) &&
            typeof (value as Partial<RendererSmokeState>).snapshot ===
              'object' &&
            typeof (value as Partial<RendererSmokeState>).ui === 'object'
          ) {
            options.onRendererReady?.(value as RendererSmokeState);
          } else {
            writeSmokeLog(
              `SMOKE:renderer-state-invalid:${JSON.stringify(value)}`,
            );
          }
        })
        .catch((error: unknown) => {
          writeSmokeLog(`SMOKE:renderer-state-error:${String(error)}`);
        });
    });
  }
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => {
      callback(false);
    },
  );
  void loadRenderer(window);
  return window;
};
