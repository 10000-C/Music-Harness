import { createServer, type Server, type ServerResponse } from 'node:http';
import { z } from 'zod';

import type { EvalCase, ScriptStep } from '../domain/index.js';

const requestSchema = z.object({
  instructions: z.string().nullish(),
  input: z.array(
    z.object({
      type: z.string().optional(),
      content: z.unknown().optional(),
      call_id: z.string().optional(),
      output: z.unknown().optional(),
    }),
  ),
  tools: z
    .array(
      z.object({
        type: z.string(),
        name: z.string().optional(),
        tools: z.array(z.object({ name: z.string() })).optional(),
      }),
    )
    .default([]),
});

type ResponsesRequest = z.infer<typeof requestSchema>;

const taskContextSchema = z.object({
  taskId: z.string(),
  projectId: z.string(),
  candidateId: z.string(),
  baseRevision: z.string(),
  scopeRevision: z.number(),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const contentText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      isRecord(part) && typeof part.text === 'string' ? part.text : '',
    )
    .join('');
};

// Codex can send MCP content parts directly or serialize them into a string.
const toolResult = (output: unknown): unknown => {
  let value = output;
  for (;;) {
    if (Array.isArray(value)) {
      value = contentText(value);
    } else if (isRecord(value) && Array.isArray(value.content)) {
      value = contentText(value.content);
    } else if (isRecord(value) && typeof value.text === 'string') {
      value = value.text;
    } else if (typeof value === 'string') {
      try {
        value = JSON.parse(
          value.replace(/^Wall time: [\d.]+ seconds\nOutput:\s*/, ''),
        ) as unknown;
      } catch {
        // Tool failures can be plain text, not JSON.
        return undefined;
      }
    } else {
      return value;
    }
  }
};

const latestTaskContext = (input: ResponsesRequest['input']) => {
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const item = input[index];
    if (item?.type !== 'function_call_output') continue;
    const result = toolResult(item.output);
    // getOperation wraps a succeeded generation plan as { result: { task } }.
    const task =
      isRecord(result) && isRecord(result.result) ? result.result.task : result;
    const context = taskContextSchema.safeParse(task);
    if (context.success) return context.data;
  }
  return undefined;
};

const taskIdFromInstructions = ({ instructions, input }: ResponsesRequest) => {
  const pattern = /taskId:\s*([0-9a-f-]{36})\b/i;
  const taskId = pattern.exec(instructions ?? '')?.[1];
  if (taskId) return taskId;
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const match = pattern.exec(contentText(input[index]?.content));
    if (match) return match[1];
  }
  return undefined;
};

const substitute = (
  value: unknown,
  variables: {
    readonly projectId: string | undefined;
    readonly taskId: string | undefined;
  },
): unknown => {
  if (typeof value === 'string') {
    if (value === '$PROJECT_ID') return variables.projectId;
    if (value === '$TASK_ID') return variables.taskId;
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => substitute(item, variables));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        substitute(item, variables),
      ]),
    );
  }
  return value;
};

const buildArgs = (
  step: Extract<ScriptStep, { kind: 'tool' }>,
  request: ResponsesRequest,
  projectId: string | undefined,
): Record<string, unknown> | undefined => {
  const context = latestTaskContext(request.input);
  const variables = {
    projectId,
    taskId: context?.taskId ?? taskIdFromInstructions(request),
  };
  const args = Object.fromEntries(
    Object.entries(step.args).map(([key, value]) => [
      key,
      substitute(value, variables),
    ]),
  );
  if (step.envelopeFromLastTask === false) return args;
  if (context === undefined) return undefined;
  const envelope = {
    taskId: context.taskId,
    projectId: context.projectId,
    candidateId: context.candidateId,
    baseRevision: context.baseRevision,
    expectedScopeRevision: context.scopeRevision,
  };
  return step.envelopeFromLastTask === 'flat'
    ? { ...args, ...envelope }
    : { ...args, envelope };
};

const musicFunction = (tools: ResponsesRequest['tools'], name: string) => {
  for (const tool of tools) {
    if (
      tool.type === 'namespace' &&
      tool.name &&
      ['music', 'mcp__music', 'mcp__music__'].includes(tool.name) &&
      tool.tools?.some((fn) => fn.name === name)
    ) {
      return { namespace: tool.name, name };
    }
  }
  return { name: `mcp__music__${name}` };
};

const writeResponse = (
  response: ServerResponse,
  id: string,
  item:
    | {
        type: 'message';
        role: 'assistant';
        content: { type: 'output_text'; text: string }[];
      }
    | {
        type: 'function_call';
        name: string;
        namespace?: string;
        arguments: string;
        call_id: string;
      },
): void => {
  const output = {
    ...item,
    id: item.type === 'message' ? `msg_${id}` : `fc_${id}`,
    status: 'completed',
  };
  const outputTokens = item.type === 'message' ? 10 : 20;
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (type: string, data: Record<string, unknown>) => {
    response.write(
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
    );
  };
  event('response.output_item.done', { output_index: 0, item: output });
  event('response.completed', {
    response: {
      id: `resp_${id}`,
      object: 'response',
      status: 'completed',
      model: 'scripted-eval-model',
      output: [output],
      usage: {
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 100 + outputTokens,
      },
    },
  });
  response.end();
};

/**
 * Deterministic Responses API provider replaying an eval script. It is the
 * only fake in the evaluation path: Core, MCP, Candidate, and the Agent loop
 * are production implementations.
 */
export class ScriptedProvider {
  private server: Server | undefined;
  private endpoint: string | undefined;
  private stepIndex = 0;
  private awaitingCallId: string | undefined;
  private projectId: string | undefined;
  private failure: string | undefined;
  private requestCount = 0;

  public constructor(
    private readonly script: NonNullable<EvalCase['script']>,
    private readonly beforeText?: Promise<void>,
    private readonly onToolResult?: (name: string, result: unknown) => void,
  ) {}

  public async start(): Promise<string> {
    const server = createServer((request, response) => {
      if (
        request.method !== 'POST' ||
        request.url?.split('?')[0] !== '/v1/responses'
      ) {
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
          const body = requestSchema.parse(JSON.parse(raw));
          this.requestCount += 1;
          this.respond(response, body);
        } catch (error) {
          this.failure =
            error instanceof Error ? error.message : 'Scripted provider failed';
          if (!response.headersSent) {
            response.writeHead(500, { 'content-type': 'application/json' });
          }
          response.end(JSON.stringify({ error: { message: this.failure } }));
        }
      });
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Scripted provider failed to bind');
    }
    this.endpoint = `http://127.0.0.1:${String(address.port)}/v1`;
    return this.endpoint;
  }

  public getEndpoint(): string {
    if (this.endpoint === undefined) {
      throw new Error('Scripted provider has not started');
    }
    return this.endpoint;
  }

  public setProjectId(projectId: string): void {
    this.projectId = projectId;
  }

  public getFailure(): string | undefined {
    return this.failure;
  }

  public getRequestCount(): number {
    return this.requestCount;
  }

  public async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server === undefined) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
      server.closeAllConnections();
    });
  }

  private respond(response: ServerResponse, request: ResponsesRequest): void {
    if (this.awaitingCallId !== undefined) {
      const output = request.input.find(
        (item) =>
          item.type === 'function_call_output' &&
          item.call_id === this.awaitingCallId,
      );
      if (output) {
        const current = this.script[this.stepIndex];
        const result = toolResult(output.output);
        if (current?.kind === 'tool') this.onToolResult?.(current.name, result);
        if (
          current?.kind !== 'pollOperation' ||
          !isRecord(result) ||
          result.state !== 'pending'
        ) {
          this.stepIndex += 1;
        }
        this.awaitingCallId = undefined;
      }
    }

    const id = String(this.requestCount);
    const writeText = (text: string) => {
      writeResponse(response, id, {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text }],
      });
    };
    const step = this.script[this.stepIndex];
    if (step === undefined) {
      writeText('Script complete.');
      return;
    }
    if (step.kind === 'text') {
      this.stepIndex += 1;
      const reply = () => {
        if (!response.destroyed) writeText(step.text);
      };
      if (step.delayMs) setTimeout(reply, step.delayMs).unref();
      else if (this.beforeText) void this.beforeText.then(reply);
      else reply();
      return;
    }
    const name = step.kind === 'pollOperation' ? 'getOperation' : step.name;
    const args =
      step.kind === 'pollOperation'
        ? { operationId: step.operationId }
        : buildArgs(step, request, this.projectId);
    if (args === undefined) {
      writeText('I need the authoritative Task context before editing.');
      return;
    }
    this.awaitingCallId = `call_${id}`;
    writeResponse(response, id, {
      type: 'function_call',
      ...musicFunction(request.tools, name),
      arguments: JSON.stringify(args),
      call_id: this.awaitingCallId,
    });
  }
}
