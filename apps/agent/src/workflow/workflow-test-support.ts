import { once } from 'node:events';
import { createServer } from 'node:http';

import type { AgentEvent } from '@agent-music/contracts';
import { onTestFinished } from 'vitest';
import { z } from 'zod';

import type { MusicCoreToolName } from '../../../workstation/src/core/mcp/music-core-tool-host.js';
import type {
  AgentWorkflow,
  StartAgentExecutionInput,
} from './agent-workflow.js';

type ModelTurn =
  | {
      readonly toolCall: {
        readonly name: MusicCoreToolName;
        readonly arguments: Readonly<Record<string, unknown>>;
      };
    }
  | {
      readonly error: string;
      readonly errorCode?: string;
      readonly status?: number;
    }
  | { readonly code: string }
  | { readonly text: string };

const functionTool = z.object({
  type: z.literal('function'),
  name: z.string(),
});
const namespaceTool = z.object({
  type: z.literal('namespace'),
  name: z.string(),
  tools: z.array(functionTool),
});
const responsesRequest = z.object({
  model: z.string(),
  stream: z.literal(true),
  input: z.array(z.unknown()),
  instructions: z.string().optional(),
  tools: z.array(z.unknown()).default([]),
});

// Echo the function address advertised by this CLI, not just the MCP tool name.
const musicFunctions = (tools: unknown[]) => {
  const functions = new Map<string, { name: string; namespace?: string }>();
  for (const tool of tools) {
    const flat = functionTool.safeParse(tool);
    if (flat.success && flat.data.name.startsWith('mcp__music__')) {
      functions.set(flat.data.name.slice('mcp__music__'.length), {
        name: flat.data.name,
      });
      continue;
    }
    const namespace = namespaceTool.safeParse(tool);
    if (
      namespace.success &&
      ['music', 'mcp__music', 'mcp__music__'].includes(namespace.data.name)
    ) {
      for (const { name } of namespace.data.tools) {
        functions.set(name, { name, namespace: namespace.data.name });
      }
    }
  }
  return functions;
};

const event = (type: string, fields: Record<string, unknown>) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

export const startFakeResponses = async (
  turns: readonly ModelTurn[] | (() => ModelTurn),
) => {
  const requests: z.infer<typeof responsesRequest>[] = [];
  const authorization: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      raw += chunk;
    });
    request.on('end', () => {
      try {
        const body = responsesRequest.parse(JSON.parse(raw));
        authorization.push(request.headers.authorization);
        const index = requests.push(body);
        const turn = typeof turns === 'function' ? turns() : turns[index - 1];
        if (turn === undefined) throw new Error('Unexpected model call');
        if ('error' in turn) {
          if (turn.status === 413) {
            response
              .writeHead(413, { 'content-type': 'text/html' })
              .end(turn.error);
            return;
          }
          response
            .writeHead(turn.status ?? 400, {
              'content-type': 'application/json',
            })
            .end(
              JSON.stringify({
                error: {
                  code: turn.errorCode ?? 'invalid_value',
                  type: 'invalid_request_error',
                  param: 'input',
                  message: turn.error,
                },
              }),
            );
          return;
        }
        const id = String(index);
        let item;
        if ('code' in turn) {
          item = {
            type: 'custom_tool_call',
            namespace: 'functions',
            name: 'exec',
            id: `ctc_${id}`,
            call_id: `call_${id}`,
            input: turn.code,
            status: 'completed',
          };
        } else if ('toolCall' in turn) {
          const { name, arguments: args } = turn.toolCall;
          const address = musicFunctions(body.tools).get(name);
          if (address === undefined)
            throw new Error(`Missing music tool: ${name}`);
          item = {
            type: 'function_call',
            id: `fc_${id}`,
            call_id: `call_${id}`,
            ...address,
            arguments: JSON.stringify(args),
            status: 'completed',
          };
        } else {
          item = {
            type: 'message',
            id: `msg_${id}`,
            status: 'completed',
            role: 'assistant',
            content: [
              { type: 'output_text', text: turn.text, annotations: [] },
            ],
          };
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(
          event('response.output_item.done', { output_index: 0, item }),
        );
        response.end(
          event('response.completed', {
            response: {
              id: `resp_${id}`,
              object: 'response',
              model: body.model,
              status: 'completed',
              output: [item],
              usage: {
                input_tokens: 1,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 1,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: 2,
              },
            },
          }),
        );
      } catch (error) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: { message: String(error), type: 'invalid_request_error' },
          }),
        );
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => server[Symbol.asyncDispose]());
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Fake Responses server failed to bind');
  }
  return {
    endpoint: `http://127.0.0.1:${String(address.port)}/v1`,
    requests,
    authorization,
  };
};

export const modelToolNames = (
  request: z.infer<typeof responsesRequest> | undefined,
) => [...musicFunctions(request?.tools ?? []).keys()];

export const runWorkflow = async (
  workflow: AgentWorkflow,
  input: StartAgentExecutionInput,
): Promise<readonly AgentEvent[]> => {
  const events: AgentEvent[] = [];
  workflow.startExecution(input, (event) => events.push(event));
  await workflow.waitForIdle();
  return events;
};
