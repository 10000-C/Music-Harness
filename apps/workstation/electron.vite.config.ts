import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'electron-vite';
import { styleSkills } from './src/core/mcp/skill-library.js';

const skillRoot = new URL('../../music-style-skills/', import.meta.url);
const skillFiles = Object.fromEntries(
  styleSkills.flatMap(({ slug }) =>
    ['SKILL.md', 'references/style-guide.md'].map((file) => {
      const key = `${slug}/${file}`;
      const url = new URL(key, skillRoot);
      return [key, existsSync(url) ? readFileSync(url, 'utf8') : ''];
    }),
  ),
);

export default defineConfig({
  main: {
    define: { __MUSIC_SKILL_FILES__: JSON.stringify(skillFiles) },
    plugins: [
      {
        name: 'music-skill-attribution',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'music-style-skills/SOURCES.md',
            source: readFileSync(new URL('SOURCES.md', skillRoot)),
          });
        },
      },
    ],
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input:
          process.env.AGENT_MUSIC_INCLUDE_FAKE_SERVICES === '1'
            ? {
                index: 'src/main/index.ts',
                'agent-service-entry': 'src/agent/agent-service-entry.ts',
                'fake-service-entry': 'src/test-support/fake-service-entry.ts',
                'project-service-entry':
                  'src/core/project/project-service-entry.ts',
              }
            : {
                index: 'src/main/index.ts',
                'agent-service-entry': 'src/agent/agent-service-entry.ts',
                'project-service-entry':
                  'src/core/project/project-service-entry.ts',
              },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: 'src/preload/index.ts',
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: 'src/renderer',
    server: {
      // Pin the dev server to IPv4 loopback. Left unset, Vite binds only the
      // resolved `localhost` (::1 on modern Windows/Node), but electron-vite
      // builds ELECTRON_RENDERER_URL as `http://localhost:<port>` — and
      // Chromium resolves `localhost` to 127.0.0.1 there, so the window's
      // first loadURL hits a refused connection. Naming the host explicitly
      // keeps the two addresses identical.
      host: '127.0.0.1',
      port: 5173,
    },
    esbuild: {
      jsx: 'automatic',
    },
    optimizeDeps: {
      // Pre-bundle the renderer's static dependencies so the first page load
      // does not trigger Vite's cold-start dependency re-optimization (which
      // forces a full reload and renders blank in the Electron window).
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-dev-runtime',
        'spessasynth_core',
        'spessasynth_lib',
        'midi-file',
      ],
    },
  },
});
