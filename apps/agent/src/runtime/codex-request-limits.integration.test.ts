import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentSessionId, ProjectId } from '@agent-music/contracts';
import { expect, it } from 'vitest';
import { MusicCoreMcpHttpServer } from '../../../workstation/src/core/mcp/music-core-mcp-server.js';
import { P0_MCP_TOOL_NAMES } from '../../../workstation/src/core/mcp/music-core-tool-host.js';
import { startFakeResponses } from '../workflow/workflow-test-support.js';
import {
  codexTurnFailure,
  CodexAgentRuntimeFactory,
} from './codex-agent-factory.js';

it.each([
  {
    response: {
      status: 413,
      error:
        '<html><title>413 Request Entity Too Large</title>private-gateway</html>',
    },
    code: 'REQUEST_TOO_LARGE',
  },
  {
    response: {
      errorCode: 'audio_too_large',
      error: 'The combined audio input is too large.',
    },
    code: 'AUDIO_TOO_LARGE',
  },
])(
  'reports $code without exposing upstream content',
  async ({ response, code }) => {
    const root = await mkdtemp(join(tmpdir(), 'music-limit-'));
    const fake = await startFakeResponses(() => response);
    const projectId = randomUUID() as ProjectId;
    const mcp = new MusicCoreMcpHttpServer({
      runtimeDirectory: join(root, 'run'),
      resolveProjectId: () => projectId,
      toolHost: {
        listTools: () => P0_MCP_TOOL_NAMES,
        call: () => Promise.reject(new Error('unexpected tool')),
      },
    });
    try {
      const descriptor = await mcp.start();
      const factory = new CodexAgentRuntimeFactory({
        storageRoot: join(root, 'sessions'),
        descriptors: { read: () => Promise.resolve(descriptor) },
        settings: {
          getActiveModelConfig: () =>
            Promise.resolve({
              id: 'limit',
              model: 'gpt-6.3-astra',
              apiKey: 'fake',
              endpoint: fake.endpoint,
            }),
        },
      });
      const runtime = await factory.create(
        projectId,
        randomUUID() as AgentSessionId,
        { instructions: '', repairMode: false },
      );
      try {
        const error: unknown = await runtime
          .stream('Continue.', AbortSignal.timeout(40000))
          .next()
          .catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(Error);
        expect(error).toMatchObject({ code });
        expect(String(error)).toContain('new chat');
        expect(String(error)).not.toContain('private-gateway');
        expect(String(error)).not.toContain(fake.endpoint);
      } finally {
        await runtime.dispose();
      }
    } finally {
      await mcp.stop();
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  45000,
);

it('recognizes structured errors and avoids treating unrelated numbers as HTTP status codes', () => {
  expect(
    codexTurnFailure({ message: 'Invalid recording', code: 'audio_too_large' })
      .code,
  ).toBe('AUDIO_TOO_LARGE');
  expect(codexTurnFailure({ message: 'HTTP 413' }).code).toBe(
    'REQUEST_TOO_LARGE',
  );
  expect(
    codexTurnFailure({ message: 'unexpected status 401: request id 413' }).code,
  ).toBe('AGENT_EXECUTION_FAILED');
});
