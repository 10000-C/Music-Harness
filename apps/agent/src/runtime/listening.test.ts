import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  isAgentCommand,
  type AgentEvent,
  type AgentExecutionId,
  type AgentSessionId,
  type ProjectId,
} from '@agent-music/contracts';
import { ListeningRequests } from './listening.js';

const send = {
  type: 'agent.message.send',
  requestId: 'send',
  projectId: randomUUID() as ProjectId,
  sessionId: randomUUID() as AgentSessionId,
  text: 'Compare.',
  listen: ['reference', 'candidate'],
} as const;

it('rejects paths, unknown sources, duplicate grants and oversized clip durations at the IPC boundary', () => {
  expect(isAgentCommand(send)).toBe(true);
  for (const listen of [
    ['C:/recording.wav'],
    ['current'],
    ['candidate', 'candidate'],
    [],
    { path: 'input.wav' },
  ]) {
    expect(isAgentCommand({ ...send, listen })).toBe(false);
  }
  const reply = {
    type: 'agent.audio.reply',
    projectId: send.projectId,
    sessionId: send.sessionId,
    requestId: 'reply',
    executionId: randomUUID(),
    clipId: randomUUID(),
  };
  expect(
    isAgentCommand({
      ...reply,
      clip: {
        ok: true,
        seconds: 61,
        wav: 'UklGR' + 'A'.repeat(59),
        more: true,
      },
    }),
  ).toBe(false);
  expect(
    isAgentCommand({ ...reply, clip: { ok: false, message: 'No candidate' } }),
  ).toBe(true);
});

it('ignores replies from other executions and cancels the pending audio read', async () => {
  const requests = new ListeningRequests();
  const events: AgentEvent[] = [];
  const port = requests.forTurn(send, (event) => {
    events.push(event);
  });
  if (!port) throw new Error('missing listening tools');
  const controller = new AbortController();
  const result = port.read(
    randomUUID() as AgentExecutionId,
    'candidate',
    1,
    controller.signal,
  );
  const event = events[0];
  if (event?.type !== 'agent.audio.request')
    throw new Error('no audio request');
  requests.reply({
    type: 'agent.audio.reply',
    requestId: 'stale',
    clipId: event.clipId,
    projectId: event.projectId,
    sessionId: event.sessionId,
    executionId: randomUUID() as AgentExecutionId,
    clip: { ok: false, message: 'Wrong execution' },
  });
  controller.abort();
  await expect(result).rejects.toThrow('Listening cancelled');
});
