import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  isAgentCommand,
  isListeningRequest,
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
  expect(
    isAgentCommand({ ...send, listen: ['reference', 'current', 'candidate'] }),
  ).toBe(true);
  for (const listen of [
    ['C:/recording.wav'],
    ['draft'],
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
  const clip = {
    ok: true,
    seconds: 1,
    mp3: '//uw' + 'A'.repeat(60),
    more: true,
  };
  expect(isAgentCommand({ ...reply, clip })).toBe(true);
  for (const bad of [
    { seconds: 61 },
    { mp3: 'UklGR' + 'A'.repeat(59) },
    { mp3: '//uw' + 'A'.repeat(2_000_000) },
    { mp3: '//uw' + '?'.repeat(60) },
  ]) {
    expect(isAgentCommand({ ...reply, clip: { ...clip, ...bad } })).toBe(false);
  }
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
    { source: 'candidate', startSeconds: 1 },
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

it('only allows measure ranges and mix controls on project sources', () => {
  const candidate = {
    source: 'candidate',
    trackIds: ['track.bass', 'track.keys'],
    includeEffects: false,
    startMeasure: 2,
    endMeasure: 4,
  };
  expect(isListeningRequest(candidate)).toBe(true);
  expect(isListeningRequest({ ...candidate, source: 'current' })).toBe(true);
  expect(
    isListeningRequest({
      source: 'reference',
      startSeconds: 1,
      durationSeconds: 3,
    }),
  ).toBe(true);
  for (const invalid of [
    { ...candidate, source: 'reference' },
    { source: 'reference', includeEffects: true },
    { ...candidate, startSeconds: 0 },
    { ...candidate, durationSeconds: 10 },
    { ...candidate, endMeasure: 1 },
    { source: 'candidate', startMeasure: 1 },
    { ...candidate, trackIds: ['track.bass', 'track.bass'] },
    { ...candidate, trackIds: [] },
    { source: 'reference', durationSeconds: 61 },
  ])
    expect(isListeningRequest(invalid)).toBe(false);
});
