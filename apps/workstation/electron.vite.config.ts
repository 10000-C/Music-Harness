import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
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
