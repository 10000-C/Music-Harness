import { createServer, type Server, type ServerResponse } from 'node:http';

import type { EvalCase, ScriptStep } from '../domain/index.js';

interface OpenAiMessage {
  readonly role: string;
  readonly content?: unknown;
}

interface OpenAiRequest {
  readonly messages?: readonly OpenAiMessage[];
}

const TASK_ID_INSTRUCTION = /taskId:\s*([0-9a-f-]{36})\b/i;

/**
 * A confirmed Task's IDs arrive in the execution instructions (system prompt),
 * not in a Tool result, until the Agent reads the context itself.
 */
const taskIdFromInstructions = (
  messages: readonly OpenAiMessage[],
): string | undefined => {
  for (const message of messages) {
    const text = contentText(message.content);
    const match = text === undefined ? null : TASK_ID_INSTRUCTION.exec(text);
    const candidate = match?.[1];
    if (candidate !== undefined) {
      return candidate;
    }
  }
  return undefined;
};

interface TaskContextLike {
  readonly taskId: string;
  readonly projectId: string;
  readonly candidateId: string;
  readonly baseRevision: string;
  readonly scopeRevision: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const contentText = (content: unknown): string | undefined => {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const parts = content
    .map((item) =>
      isRecord(item) && typeof item.text === 'string' ? item.text : undefined,
    )
    .filter((text): text is string => text !== undefined);
  return parts.length === 0 ? undefined : parts.join('');
};

const parseJson = (text: string | undefined): unknown => {
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const taskContextIn = (value: unknown): TaskContextLike | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  if (
    typeof value.taskId === 'string' &&
    typeof value.projectId === 'string' &&
    typeof value.candidateId === 'string' &&
    typeof value.baseRevision === 'string' &&
    typeof value.scopeRevision === 'number'
  ) {
    return value as unknown as TaskContextLike;
  }
  // getOperation wraps a succeeded generation plan as { result: { task } }.
  return taskContextIn(isRecord(value.result) ? value.result.task : undefined);
};

const lastToolMessage = (
  messages: readonly OpenAiMessage[],
): OpenAiMessage | undefined => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'tool') {
      return messages[index];
    }
  }
  return undefined;
};

const latestTaskContext = (
  messages: readonly OpenAiMessage[],
): TaskContextLike | undefined => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'tool') {
      continue;
    }
    const context = taskContextIn(parseJson(contentText(message.content)));
    if (context !== undefined) {
      return context;
    }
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
  messages: readonly OpenAiMessage[],
  variables: { readonly projectId: string | undefined },
): Record<string, unknown> => {
  const context = latestTaskContext(messages);
  const args = substitute(step.args, {
    projectId: variables.projectId,
    taskId: context?.taskId ?? taskIdFromInstructions(messages),
  }) as Record<string, unknown>;
  if (step.envelopeFromLastTask === false) {
    return args;
  }
  if (context === undefined) {
    throw new Error(
      `Scripted ${step.name} needs an authoritative Task context in the conversation`,
    );
  }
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

const operationPending = (messages: readonly OpenAiMessage[]): boolean => {
  const tool = lastToolMessage(messages);
  const result = parseJson(contentText(tool?.content));
  return isRecord(result) && result.state === 'pending';
};

const writeToolCall = (
  response: ServerResponse,
  name: string,
  args: unknown,
  callId: string,
): void => {
  response.write(
    `data: ${JSON.stringify({
      id: callId,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'scripted-eval-model',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`,
  );
  response.write(
    `data: ${JSON.stringify({
      id: callId,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'scripted-eval-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    })}\n\n`,
  );
  response.write(
    `data: ${JSON.stringify({
      id: callId,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'scripted-eval-model',
      choices: [],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })}\n\n`,
  );
  response.end('data: [DONE]\n\n');
};

const writeText = (response: ServerResponse, text: string): void => {
  response.write(
    `data: ${JSON.stringify({
      id: 'scripted-text',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'scripted-eval-model',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: text },
          finish_reason: null,
        },
      ],
    })}\n\n`,
  );
  response.write(
    `data: ${JSON.stringify({
      id: 'scripted-text',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'scripted-eval-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    })}\n\n`,
  );
  response.write(
    `data: ${JSON.stringify({
      id: 'scripted-text',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'scripted-eval-model',
      choices: [],
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
    })}\n\n`,
  );
  response.end('data: [DONE]\n\n');
};

/**
 * Deterministic OpenAI-compatible provider replaying an eval script. It is the
 * only fake in the evaluation path: Core, MCP, Candidate, and the Agent loop
 * are production implementations.
 */
export class ScriptedProvider {
  private server: Server | undefined;
  private endpoint: string | undefined;
  private stepIndex = 0;
  private awaitingToolResult = false;
  private projectId: string | undefined;
  private failure: string | undefined;
  private requestCount = 0;

  public constructor(
    private readonly script: NonNullable<EvalCase['script']>,
  ) {}

  public async start(): Promise<string> {
    const server = createServer((request, response) => {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        raw += chunk;
      });
      request.on('end', () => {
        try {
          const messages = (JSON.parse(raw) as OpenAiRequest).messages ?? [];
          this.requestCount += 1;
          this.respond(response, messages);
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

  private respond(
    response: ServerResponse,
    messages: readonly OpenAiMessage[],
  ): void {
    if (this.awaitingToolResult && messages.at(-1)?.role === 'tool') {
      this.awaitingToolResult = false;
      const current = this.script[this.stepIndex];
      if (current?.kind === 'pollOperation' && operationPending(messages)) {
        this.awaitingToolResult = true;
        writeToolCall(
          response,
          'getOperation',
          { operationId: current.operationId },
          `scripted-${String(this.stepIndex)}`,
        );
        return;
      }
      this.stepIndex += 1;
    }

    const step = this.script[this.stepIndex];
    if (step === undefined) {
      writeText(response, 'Script complete.');
      return;
    }
    if (step.kind === 'text') {
      this.stepIndex += 1;
      if (step.delayMs) {
        const timer = setTimeout(() => {
          if (!response.destroyed) writeText(response, step.text);
        }, step.delayMs);
        timer.unref();
      } else {
        writeText(response, step.text);
      }
      return;
    }
    this.awaitingToolResult = true;
    if (step.kind === 'pollOperation') {
      writeToolCall(
        response,
        'getOperation',
        { operationId: step.operationId },
        `scripted-${String(this.stepIndex)}`,
      );
      return;
    }
    let args: Record<string, unknown>;
    try {
      args = buildArgs(step, messages, { projectId: this.projectId });
    } catch {
      // The script asked for an envelope before any context exists. Replay a
      // model that reads its context first instead of inventing identifiers.
      this.awaitingToolResult = false;
      writeText(
        response,
        'I need the authoritative Task context before editing.',
      );
      return;
    }
    writeToolCall(
      response,
      step.name,
      args,
      `scripted-${String(this.stepIndex)}`,
    );
  }
}
