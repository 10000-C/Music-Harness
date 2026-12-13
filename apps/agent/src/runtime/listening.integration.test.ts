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
import { wavHeader } from '../../../workstation/src/shared/wav-format.js';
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
      code: 'const r=await tools.mcp__listening__listenReference({}); audio(r.content[0]);',
    },
    { text: 'reference reviewed' },
    {
      code: 'const r=await tools.mcp__listening__listenCandidate({startSeconds:4}); audio(r.content[0]);',
    },
    { text: 'candidate reviewed' },
    { code: 'text(typeof tools.mcp__listening__listenCandidate);' },
    { text: 'text only' },
    { text: 'unverified reply' },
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
  const requested: string[] = [];
  const wave = (sample: number) =>
    Buffer.concat([wavHeader(4410), Buffer.alloc(4410 * 4, sample)]).toString(
      'base64',
    );
  const emit = (event: AgentEvent) => {
    events.push(event);
    if (event.type !== 'agent.audio.request') return;
    requested.push(`${event.source}:${String(event.startSeconds)}`);
    const { sessionId, executionId, clipId } = event;
    const reply = {
      type: 'agent.audio.reply',
      requestId: clipId,
      projectId,
      sessionId,
      executionId,
      clipId,
      clip: {
        ok: true,
        wav: wave(event.source === 'reference' ? 1 : 2),
        seconds: 0.1,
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
    for (const source of [
      'reference',
      'candidate',
      null,
      'reference',
    ] as const) {
      const command = {
        type: 'agent.message.send',
        projectId,
        sessionId: chat.session.sessionId,
        requestId: 'send',
        text: 'listen',
        ...(source ? { listen: [source] } : {}),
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
    expect(requested).toEqual(['reference:0', 'candidate:4']);
    expect(events.every(isAgentEvent)).toBe(true);
    expect(JSON.stringify(events)).not.toContain('UklGR');
    for (const sample of [1, 2]) {
      const last = fake.requests[2 * sample - 1]?.input.at(-1);
      expect(
        JSON.stringify(last).includes('audio/wav;base64,' + wave(sample)),
      ).toBe(true);
    }
    expect(JSON.stringify(fake.requests[5]?.input.at(-1))).toContain(
      'undefined',
    );
  } finally {
    await service.shutdown();
    await mcp.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 45000);
