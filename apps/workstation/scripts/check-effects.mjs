/* global OfflineAudioContext */
// pnpm --filter @agent-music/workstation exec node scripts/check-effects.mjs
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'vite';
import electron from 'electron';

const dir = await mkdtemp(join(tmpdir(), 'studio-fx-check-'));
try {
  await build({
    configFile: false,
    publicDir: false,
    base: './',
    logLevel: 'error',
    build: {
      outDir: dir,
      emptyOutDir: false,
      rollupOptions: {
        input: join(import.meta.dirname, 'effect-check-entry.mjs'),
        preserveEntrySignatures: 'strict',
        output: { format: 'iife', name: 'studio', entryFileNames: 'graph.js' },
      },
    },
  });
  await writeFile(join(dir, 'index.html'), '<script src="graph.js"></script>');
  const check = async () => {
    const render = async (effects) => {
      const ctx = new OfflineAudioContext(2, 44100, 44100);
      const input = ctx.createBufferSource();
      input.buffer = ctx.createBuffer(2, 11025, 44100);
      for (let ch = 0; ch < 2; ch++) {
        const data = input.buffer.getChannelData(ch);
        for (let i = 0; i < data.length; i++)
          data[i] = 0.24 * Math.sin(i * 0.4) + 0.12 * Math.sin(i * 0.03);
      }
      const graph = globalThis.studio.buildEffectGraph(ctx, effects);
      input.connect(graph.input);
      graph.output.connect(ctx.destination);
      input.start();
      const result = await ctx.startRendering();
      graph.dispose();
      return result.getChannelData(0);
    };
    const diff = (a, b) =>
      a.reduce((max, v, i) => Math.max(max, Math.abs(v - b[i])), 0);
    const dry = await render([]);
    const results = {};
    for (const kind of [
      'eq',
      'compressor',
      'filter',
      'saturation',
      'distortion',
      'chorus',
      'delay',
      'reverb',
    ]) {
      const fx = { id: kind + '@1', params: kind === 'eq' ? { high: -9 } : {} };
      const bypass = await render([{ ...fx, bypass: true }]);
      const active = await render([fx]);
      const change = diff(dry, active);
      if (
        !(change > 0.005) ||
        diff(dry, bypass) !== 0 ||
        !active.some((v) => Math.abs(v) > 0.01)
      )
        throw new Error('Bad audio output: ' + kind);
      if (
        ['delay', 'reverb'].includes(kind) &&
        !active.subarray(15000).some((v) => Math.abs(v) > 0.0001)
      )
        throw new Error('Missing tail: ' + kind);
      results[kind] = change;
    }
    const chain = [{ id: 'filter@1' }, { id: 'distortion@1' }];
    if (!(diff(await render(chain), await render(chain.reverse())) > 0.01))
      throw new Error('Insert order ignored');
    results.chunked = await globalThis.studio.verifyChunkBoundaries();
    return results;
  };
  const main = join(dir, 'check.cjs');
  await writeFile(
    main,
    `const {app,BrowserWindow}=require('electron');
app.setPath('userData',require('node:path').join(__dirname,'profile'));
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false});await win.loadFile(require('node:path').join(__dirname,'index.html'));
 console.log(await win.webContents.executeJavaScript(${JSON.stringify(`(${check.toString()})().catch(e=>{throw new Error(e.message)})`)}));app.quit();
}).catch(e=>{console.error(e);app.exit(1)});`,
  );
  execFileSync(electron, [main], { stdio: 'inherit', timeout: 30000 });
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
