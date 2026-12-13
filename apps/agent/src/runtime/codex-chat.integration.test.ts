import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type {
  AgentEvent,
  AgentSessionId,
  ProjectId,
} from '@agent-music/contracts';
import { MusicCoreMcpHttpServer } from '../../../workstation/src/core/mcp/music-core-mcp-server.js';
import { P0_MCP_TOOL_NAMES } from '../../../workstation/src/core/mcp/music-core-tool-host.js';
import {
  createAgentService,
  AgentSettingsStore,
  type AgentSettings,
} from '../index.js';
import { CodexSessions } from '../session/index.js';
import { startFakeResponses } from '../workflow/workflow-test-support.js';
import { codexEnvironment } from './codex-cli.js';

it('isolates credentials and user configuration from the ordinary Codex CLI', () => {
  const env = codexEnvironment('private-home');
  expect(env.CODEX_HOME).toBe('private-home');
  expect(env.HOME).toBe(join('private-home', 'profile'));
  expect(env.USERPROFILE).toBe(env.HOME);
  expect(env).not.toHaveProperty('OPENAI_API_KEY');
  expect(env).not.toHaveProperty('CODEX_API_KEY');
  expect(env).not.toHaveProperty('CODEX_THREAD_ID');
});

it('resumes A after B and a service restart without leaking B or local skills into the prompt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'music chat '));
  const paths = {
    runtimeDirectory: join(root, 'runtime'),
    settingsPath: join(root, 'settings.json'),
    sessionIndexPath: join(root, 'index.json'),
    sessionStorageRoot: join(root, 'sessions'),
  };
  const projectId = '11111111-1111-4111-8111-111111111111' as ProjectId;
  const fake = await startFakeResponses([
    { text: 'first response' },
    { text: 'private B response' },
    { text: 'continued A response' },
    { text: 'api again' },
  ]);
  const local = await startFakeResponses([{ text: 'local response' }]);
  const store = new AgentSettingsStore(paths.settingsPath);
  const settings: AgentSettings = {
    formatVersion: 1,
    provider: 'custom',
    activeModelConfigId: 'test',
    modelConfigs: [
      {
        id: 'test',
        endpoint: fake.endpoint,
        apiKey: 'fixture-key',
        model: 'workflow-test-model',
      },
    ],
    local: {
      engine: 'ollama',
      endpoint: local.endpoint,
      model: 'local-test-model',
    },
    agent: { maxRepairAttempts: 0 },
  };
  await store.write(settings);
  await mkdir(join(root, 'codex'));
  await writeFile(
    join(root, 'codex', 'auth.json'),
    JSON.stringify({
      OPENAI_API_KEY: 'isolated-account-test-key',
      auth_mode: 'apikey',
    }),
  );
  const mcp = new MusicCoreMcpHttpServer({
    runtimeDirectory: paths.runtimeDirectory,
    resolveProjectId: () => projectId,
    toolHost: {
      listTools: () => P0_MCP_TOOL_NAMES,
      call: () => Promise.reject(new Error('unexpected tool')),
    },
  });
  const make = () =>
    createAgentService({
      paths,
      rollback: {
        cancelTask: () => Promise.reject(new Error('unexpected rollback')),
      },
    });
  let service = make();
  const send = async (sessionId: AgentSessionId, text: string) => {
    const events: AgentEvent[] = [];
    await service.handle(
      {
        type: 'agent.message.send',
        projectId,
        sessionId,
        requestId: 'send',
        text,
      },
      (event) => events.push(event),
    );
    await service.waitForIdle();
    expect(events.map((e) => e.type)).toEqual([
      'agent.textDelta',
      'agent.executionCompleted',
    ]);
    return events[0];
  };
  const create = async () => {
    const result = await service.handle(
      { type: 'agent.session.create', projectId, requestId: 'new' },
      () => undefined,
    );
    if (result.type !== 'agent.session.created')
      throw new Error('create failed');
    return result.session.sessionId;
  };
  try {
    await mcp.start();
    const a = await create();
    const prompt = '第一段 "A"\n$HOME & echo\nPost Rock / Shoegaze';
    expect(await send(a, prompt)).toMatchObject({ text: 'first response' });
    const b = await create();
    await send(b, 'private B message');
    const history = new CodexSessions(paths.sessionStorageRoot);
    const first = (await history.read(a)).threadId;
    expect(first).toBeTruthy();
    expect((await history.read(b)).threadId).not.toBe(first);
    await service.shutdown();
    service = make();
    expect(
      await service.handle(
        {
          type: 'agent.session.open',
          projectId,
          sessionId: a,
          requestId: 'open',
        },
        () => undefined,
      ),
    ).toMatchObject({
      messages: [
        { role: 'user', text: prompt },
        { role: 'assistant', text: 'first response' },
      ],
    });
    expect(await send(a, 'Continue.')).toMatchObject({
      text: 'continued A response',
    });
    expect((await history.read(a)).threadId).toBe(first);
    const [initial, second, resumed] = fake.requests.map((r) =>
      JSON.stringify(r.input),
    );
    expect(initial?.includes('<skills_instructions>')).toBe(false);
    expect(initial?.includes('Post Rock / Shoegaze')).toBe(true);
    expect(initial?.includes('# Shoegaze Style Guide')).toBe(false);
    expect(initial?.includes('# Post-Rock Arranging')).toBe(false);
    expect(initial?.includes('# Post-Rock Style Guide')).toBe(false);
    expect(second?.includes('first response')).toBe(false);
    expect(resumed?.includes('first response')).toBe(true);
    expect(resumed?.includes('private B')).toBe(false);
    const latestPrompt = JSON.stringify(fake.requests[2]?.input.at(-1));
    expect(latestPrompt).toContain('No confirmed Task for this turn');
    expect(latestPrompt).toContain('wholeProject with all six tracks');
    expect(latestPrompt).toContain('Continue.');
    await store.write({ ...settings, provider: 'local' });
    expect(await send(a, 'Try local.')).toMatchObject({
      text: 'local response',
    });
    expect(local.requests[0]?.model).toBe('local-test-model');
    expect(local.authorization).toEqual([undefined]);
    await store.write(settings);
    expect(await send(a, 'Back to API.')).toMatchObject({ text: 'api again' });
    expect(fake.authorization.at(-1)).toBe('Bearer fixture-key');
    expect(
      JSON.stringify(fake.requests.at(-1)?.input).includes('local response'),
    ).toBe(true);
    expect((await history.read(a)).threadId).toBe(first);
  } finally {
    await service.shutdown();
    await mcp.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 45000);
