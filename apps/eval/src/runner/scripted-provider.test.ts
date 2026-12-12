import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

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

const functionCall = z.object({
  type: z.literal('function_call'),
  name: z.string(),
  namespace: z.string().optional(),
  arguments: z.string(),
  call_id: z.string().min(1),
});

const call = async (
  endpoint: string,
  request: {
    input: readonly unknown[];
    tools?: readonly unknown[];
    instructions?: string;
  },
) => {
  const response = await fetch(`${endpoint}/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'scripted-eval-model',
      stream: true,
      ...request,
    }),
  });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const [done, completed] = body
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line): unknown => JSON.parse(line.slice(6)));
  const { item } = z
    .object({
      type: z.literal('response.output_item.done'),
      item: z.looseObject({ type: z.enum(['message', 'function_call']) }),
    })
    .parse(done);
  const outputTokens = item.type === 'message' ? 10 : 20;
  expect(completed).toMatchObject({
    type: 'response.completed',
    response: {
      status: 'completed',
      output: [item],
      usage: {
        input_tokens: 100,
        output_tokens: outputTokens,
        total_tokens: 100 + outputTokens,
      },
    },
  });
  return item;
};

const result = (callId: string, output: unknown) => ({
  type: 'function_call_output',
  call_id: callId,
  output,
});

const task = {
  taskId: '11111111-1111-4111-8111-111111111111',
  projectId: 'p',
  candidateId: 'c',
  baseRevision: 'r',
  scopeRevision: 2,
};
const envelope = {
  taskId: task.taskId,
  projectId: 'p',
  candidateId: 'c',
  baseRevision: 'r',
  expectedScopeRevision: 2,
};

afterEach(async () => {
  await Promise.all(providers.splice(0).map((provider) => provider.stop()));
});

describe('ScriptedProvider', () => {
  it('advances only after the requested music function returns, even on a tool error', async () => {
    const { endpoint } = await start([
      { kind: 'tool', name: 'first', args: {}, envelopeFromLastTask: false },
      { kind: 'text', text: 'done' },
    ]);
    const tools = [{ type: 'function', name: 'mcp__music__first' }];
    const input = [{ role: 'user', content: 'go' }];
    const first = functionCall.parse(await call(endpoint, { input, tools }));
    expect(first).toMatchObject({ name: 'mcp__music__first', arguments: '{}' });
    expect(first.namespace).toBeUndefined();

    const retry = functionCall.parse(
      await call(endpoint, {
        input: [...input, result('unrelated', '{"ok":true}')],
        tools,
      }),
    );
    expect(retry.name).toBe(first.name);
    const second = await call(endpoint, {
      input: [
        ...input,
        retry,
        result(retry.call_id, 'Task not found'),
        { role: 'developer', content: 'continue' },
      ],
      tools,
    });
    expect(second).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'done' }],
    });
  });

  it('repeats a namespaced poll while pending and stops when terminal', async () => {
    const { endpoint } = await start([
      { kind: 'pollOperation', operationId: 'op-1' },
      { kind: 'text', text: 'ready' },
    ]);
    const tools = [
      {
        type: 'namespace',
        name: 'mcp__music',
        tools: [{ type: 'function', name: 'getOperation' }],
      },
    ];
    const first = functionCall.parse(
      await call(endpoint, { input: [], tools }),
    );
    expect(first).toMatchObject({
      namespace: 'mcp__music',
      name: 'getOperation',
      arguments: '{"operationId":"op-1"}',
    });
    const input = [
      first,
      result(first.call_id, [
        { type: 'input_text', text: '{"state":"pending"}' },
      ]),
    ];
    const poll = functionCall.parse(await call(endpoint, { input, tools }));
    expect(poll.call_id).not.toBe(first.call_id);
    expect(poll.name).toBe('getOperation');
    const finished = await call(endpoint, {
      input: [...input, poll, result(poll.call_id, '{"state":"succeeded"}')],
      tools,
    });
    expect(finished.content).toEqual([{ type: 'output_text', text: 'ready' }]);
  });

  it('uses the latest generation plan task in nested and flat envelopes', async () => {
    const { endpoint } = await start([
      {
        kind: 'tool',
        name: 'replaceScopedMusic',
        envelopeFromLastTask: true,
        args: { replacements: [] },
      },
      {
        kind: 'tool',
        name: 'finishTask',
        envelopeFromLastTask: 'flat',
        args: {},
      },
    ]);
    // Round 1 has no context yet, so the provider must ask rather than invent.
    const first = await call(endpoint, {
      input: [{ role: 'user', content: 'edit my confirmed task' }],
    });
    expect(first.content).toEqual([
      {
        type: 'output_text',
        text: 'I need the authoritative Task context before editing.',
      },
    ]);

    const input = [
      result('old', JSON.stringify({ ...task, scopeRevision: 1 })),
      result(
        'plan',
        JSON.stringify([
          {
            type: 'text',
            text: JSON.stringify({ state: 'succeeded', result: { task } }),
          },
        ]),
      ),
    ];
    const edit = functionCall.parse(await call(endpoint, { input }));
    expect(edit.name).toBe('mcp__music__replaceScopedMusic');
    expect(JSON.parse(edit.arguments)).toEqual({ replacements: [], envelope });
    const finish = functionCall.parse(
      await call(endpoint, {
        input: [...input, edit, result(edit.call_id, '{"ok":true}')],
      }),
    );
    expect(finish.name).toBe('mcp__music__finishTask');
    expect(JSON.parse(finish.arguments)).toEqual(envelope);
  });

  it.each(['instructions', 'message'])(
    'substitutes confirmed IDs from %s before reading task context',
    async (source) => {
      const { endpoint, provider } = await start([
        {
          kind: 'tool',
          name: 'getTaskContext',
          envelopeFromLastTask: false,
          args: { taskId: '$TASK_ID', projectId: '$PROJECT_ID' },
        },
        {
          kind: 'tool',
          name: 'finishTask',
          envelopeFromLastTask: 'flat',
          args: {},
        },
      ]);
      provider.setProjectId(task.projectId);
      const text = `taskId: ${task.taskId}`;
      const lookup = functionCall.parse(
        await call(
          endpoint,
          source === 'instructions'
            ? { instructions: text, input: [] }
            : {
                input: [
                  {
                    role: 'developer',
                    content: [{ type: 'input_text', text }],
                  },
                ],
              },
        ),
      );
      expect(JSON.parse(lookup.arguments)).toEqual({
        taskId: task.taskId,
        projectId: task.projectId,
      });
      const finish = functionCall.parse(
        await call(endpoint, {
          input: [
            lookup,
            result(
              lookup.call_id,
              JSON.stringify({ type: 'text', text: JSON.stringify(task) }),
            ),
          ],
        }),
      );
      expect(JSON.parse(finish.arguments)).toEqual(envelope);
    },
  );

  it('does not consume a step on unrelated routes', async () => {
    const { endpoint, provider } = await start([
      { kind: 'text', text: 'hello' },
    ]);
    const rejected = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
    });
    expect(rejected.status).toBe(404);
    expect(provider.getRequestCount()).toBe(0);
    const message = await call(endpoint, { input: [] });
    expect(message.content).toEqual([{ type: 'output_text', text: 'hello' }]);
  });
});
