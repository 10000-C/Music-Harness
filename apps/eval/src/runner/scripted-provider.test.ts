import { afterEach, describe, expect, it } from 'vitest';

import { ScriptedProvider } from './scripted-provider.js';

const providers: ScriptedProvider[] = [];

const start = async (
  script: ConstructorParameters<typeof ScriptedProvider>[0],
) => {
  const provider = new ScriptedProvider(script);
  providers.push(provider);
  const endpoint = await provider.start();
  return { provider, endpoint };
};

interface ChatMessage {
  readonly role: string;
  readonly content?: unknown;
}

const call = async (
  endpoint: string,
  messages: readonly ChatMessage[],
): Promise<string> => {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
  return response.text();
};

afterEach(async () => {
  await Promise.all(providers.splice(0).map((provider) => provider.stop()));
});

describe('ScriptedProvider', () => {
  it('issues the next tool call and then advances after the tool result', async () => {
    const { endpoint } = await start([
      { kind: 'tool', name: 'first', args: {}, envelopeFromLastTask: false },
      { kind: 'text', text: 'done' },
    ]);
    const first = await call(endpoint, [{ role: 'user', content: 'go' }]);
    expect(first).toContain('"name":"first"');

    const second = await call(endpoint, [
      { role: 'user', content: 'go' },
      { role: 'tool', content: '{"ok":true}' },
    ]);
    expect(second).toContain('done');
  });

  it('repeats a poll while the operation is pending and stops when terminal', async () => {
    const { endpoint } = await start([
      { kind: 'pollOperation', operationId: 'op-1' },
      { kind: 'text', text: 'ready' },
    ]);
    const pending = await call(endpoint, [
      { role: 'tool', content: '{"state":"pending"}' },
    ]);
    expect(pending).toContain('"name":"getOperation"');

    const finished = await call(endpoint, [
      { role: 'tool', content: '{"state":"succeeded"}' },
    ]);
    expect(finished).toContain('ready');
  });

  it('flattens the Task envelope for tools whose schema is the envelope itself', async () => {
    const { endpoint } = await start([
      {
        kind: 'tool',
        name: 'finishTask',
        envelopeFromLastTask: 'flat',
        args: {},
      },
    ]);
    // Round 1 has no context yet, so the provider must ask rather than invent.
    const first = await call(endpoint, [
      { role: 'user', content: 'edit my confirmed task' },
    ]);
    expect(first).toContain('authoritative Task context');

    const body = await call(endpoint, [
      { role: 'user', content: 'edit my confirmed task' },
      { role: 'assistant', content: 'I need the authoritative Task context.' },
      {
        role: 'tool',
        content: JSON.stringify({
          taskId: 't',
          projectId: 'p',
          candidateId: 'c',
          baseRevision: 'r',
          scopeRevision: 2,
        }),
      },
    ]);
    expect(body).toContain('finishTask');
    expect(body).toContain('taskId');
    expect(body).toContain('expectedScopeRevision');
    expect(body).not.toContain('envelope');
  });
});
