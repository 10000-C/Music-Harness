import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import {
  isAgentCommand,
  isAgentEvent,
  type AgentEvent,
  type ProjectId,
} from '@agent-music/contracts';
import { MusicCoreMcpHttpServer } from '../../../workstation/src/core/mcp/music-core-mcp-server.js';
import { P0_MCP_TOOL_NAMES } from '../../../workstation/src/core/mcp/music-core-tool-host.js';
import { encodeListeningMp3 } from '../../../workstation/src/renderer/core-client/listening-mp3.js';
import { createAgentService, AgentSettingsStore } from '../index.js';
import { startFakeResponses } from '../workflow/workflow-test-support.js';

it('delivers reference and candidate as native audio through the real CLI on new and resumed turns', async () => {
  const root = await mkdtemp(join(tmpdir(), 'music listening '));
  const paths = {
    runtimeDirectory: join(root, 'run'),
    settingsPath: join(root, 'settings.json'),
    sessionIndexPath: join(root, 'index.json'),
    sessionStorageRoot: join(root, 'sessions'),
  };
  const fake = await startFakeResponses([
    {
      code: 'const r=await tools.mcp__listening__listen({source:"reference"}); audio(r.content[0]);',
    },
    { text: 'reference reviewed' },
    {
      code: 'const r=await tools.mcp__listening__listen({source:"candidate",startMeasure:2,endMeasure:4,includeEffects:false,trackIds:["track.bass","track.keys"]}); audio(r.content[0]); const end=await tools.mcp__listening__listen({source:"candidate",startSeconds:600}); text(end.content[0].text);',
    },
    { text: 'candidate reviewed' },
    { code: 'text(typeof tools.mcp__listening__listen);' },
    { text: 'text only' },
    { text: 'ordinary conversation' },
    { text: 'unverified reply' },
    { error: 'Audio input is not supported by this model.' },
  ]);
  await new AgentSettingsStore(paths.settingsPath).write({
    formatVersion: 1,
    provider: 'custom',
    activeModelConfigId: 'a',
    modelConfigs: [
      {
        id: 'a',
        endpoint: fake.endpoint,
        apiKey: 'fake',
        model: 'gpt-6.3-astra',
      },
    ],
    local: { engine: 'ollama', endpoint: fake.endpoint, model: 'test' },
    agent: { maxRepairAttempts: 0 },
  });
  const projectId = '11111111-1111-4111-8111-111111111111' as ProjectId;
  const mcp = new MusicCoreMcpHttpServer({
    runtimeDirectory: paths.runtimeDirectory,
    resolveProjectId: () => projectId,
    toolHost: {
      listTools: () => P0_MCP_TOOL_NAMES,
      call: () => Promise.reject(new Error('unexpected edit')),
    },
  });
  const service = createAgentService({
    paths,
    rollback: {
      cancelTask: () => Promise.reject(new Error('unexpected rollback')),
    },
  });
  const events: AgentEvent[] = [];
  const requested: unknown[] = [];
  async function recording(sampleRate: number, seconds: number) {
    const samples = Int16Array.from(
      { length: Math.round(sampleRate * seconds) * 2 },
      (_, i) =>
        Math.round(
          16000 *
            Math.sin((Math.floor(i / 2) * 2 * Math.PI * 440) / sampleRate),
        ),
    );
    const blob = encodeListeningMp3({ sampleRate, channels: 2, samples });
    return Buffer.from(await blob.arrayBuffer()).toString('base64');
  }
  const reference = await recording(24000, 60);
  const candidate = await recording(44100, 0.1);
  expect(reference.length).toBeLessThan(1_610_000);
  const emit = (event: AgentEvent) => {
    events.push(event);
    if (event.type !== 'agent.audio.request') return;
    const { request } = event;
    requested.push(request);
    const { sessionId, executionId, clipId } = event;
    const reply = {
      type: 'agent.audio.reply',
      requestId: clipId,
      projectId,
      sessionId,
      executionId,
      clipId,
      clip:
        'startSeconds' in request && request.startSeconds === 600
          ? { ok: false, message: 'Past the end of the Candidate.' }
          : {
              ok: true,
              mp3: request.source === 'reference' ? reference : candidate,
              seconds: request.source === 'reference' ? 60 : 0.1,
              more: false,
            },
    };
    if (!isAgentCommand(reply)) throw new Error('invalid reply');
    void service.handle(reply, emit);
  };
  try {
    await mcp.start();
    const chat = await service.handle(
      { type: 'agent.session.create', projectId, requestId: 'create' },
      emit,
    );
    if (chat.type !== 'agent.session.created') throw new Error('no session');
    const first = { name: 'original.wav', sha256: 'a'.repeat(64) };
    const skipped = { name: 'unheard.wav', sha256: 'b'.repeat(64) };
    for (const input of [
      { listen: ['reference'], audioAsset: first },
      { listen: ['candidate'] },
      { listen: ['reference'], audioAsset: { ...first, name: 'renamed.wav' } },
      { listen: ['candidate'] },
      { listen: ['reference'], audioAsset: skipped },
    ]) {
      const command = {
        type: 'agent.message.send',
        projectId,
        sessionId: chat.session.sessionId,
        requestId: 'send',
        text: 'listen',
        ...input,
      };
      if (!isAgentCommand(command)) throw new Error('invalid request');
      await service.handle(command, emit);
      await service.waitForIdle();
      expect(events.at(-1)).toMatchObject({ type: 'agent.executionCompleted' });
    }
    expect(events.at(-2)).toMatchObject({
      type: 'agent.textDelta',
      text: 'Audio not retrieved this turn: reference.\n\nunverified reply',
    });
    expect(requested).toEqual([
      { source: 'reference' },
      {
        source: 'candidate',
        startMeasure: 2,
        endMeasure: 4,
        includeEffects: false,
        trackIds: ['track.bass', 'track.keys'],
      },
      { source: 'candidate', startSeconds: 600 },
    ]);
    expect(events.every(isAgentEvent)).toBe(true);
    const restored = await service.handle(
      {
        type: 'agent.session.open',
        projectId,
        sessionId: chat.session.sessionId,
        requestId: 'reopen',
      },
      emit,
    );
    if (restored.type !== 'agent.session.opened')
      throw new Error('open failed');
    expect(restored.messages.flatMap((m) => m.audioAsset ?? [])).toEqual([
      first,
    ]);
    expect(
      events.flatMap((e) =>
        e.type === 'agent.textDelta' && e.audioAsset ? [e.audioAsset] : [],
      ),
    ).toEqual([first]);
    const duplicate = JSON.stringify(fake.requests[4]?.input.at(-1));
    expect(duplicate).toContain('original.wav');
    expect(duplicate).toContain(first.sha256);
    expect(duplicate).not.toContain('renamed.wav');
    expect(duplicate).not.toContain('input_audio');
    expect(JSON.stringify(events)).not.toContain(reference.slice(0, 64));
    for (const [index, mp3] of [reference, candidate].entries()) {
      const last = fake.requests[2 * index + 1]?.input.at(-1);
      expect(JSON.stringify(last).includes('audio/mpeg;base64,' + mp3)).toBe(
        true,
      );
    }
    expect(
      events.filter((e) => e.type === 'agent.toolStatus').map((e) => e.status),
    ).toEqual([
      'running',
      'succeeded',
      'running',
      'succeeded',
      'running',
      'failed',
    ]);
    expect(
      events
        .filter((e) => e.type === 'agent.textDelta')
        .map((e) => e.text)
        .slice(0, 4),
    ).toEqual([
      'reference reviewed',
      'candidate reviewed',
      'text only',
      'ordinary conversation',
    ]);
    expect(JSON.stringify(fake.requests[5]?.input.at(-1))).toContain(
      'undefined',
    );
    await service.handle(
      {
        type: 'agent.message.send',
        projectId,
        requestId: 'text-after-audio',
        sessionId: chat.session.sessionId,
        text: 'Continue',
      },
      emit,
    );
    await service.waitForIdle();
    expect(events.at(-1)).toMatchObject({
      type: 'agent.executionFailed',
      message:
        'The provider rejected audio input. This chat may include earlier recordings. Use an audio-capable provider or start a new text-only chat.',
    });
  } finally {
    await service.shutdown();
    await mcp.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 90000);
