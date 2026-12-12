import { join, dirname } from 'node:path';
import { z } from 'zod';
import type {
  AgentSessionId,
  McpRuntimeDescriptor,
  ProjectId,
} from '@agent-music/contracts';
import {
  noopAgentDiagnostics,
  type AgentDiagnostics,
  type DiagnosticExecution,
} from '../diagnostics/index.js';
import { CodexSessions } from '../session/index.js';
import { AgentSettingsError, type ActiveModel } from '../settings/index.js';
import type {
  AgentRuntimeFactoryPort,
  AgentRuntimePort,
} from '../workflow/index.js';
import type { RuntimeEvent } from '../workflow/agent-workflow.js';
import { AGENT_SYSTEM_PROMPT } from './agent-system-prompt.js';
import {
  codexFailure,
  runLocalCodex,
  type CodexRunner,
  type CodexTurn,
} from './codex-cli.js';
import { musicStyleContext } from './music-style-skills.js';

interface CodexDependencies {
  readonly storageRoot: string;
  readonly codexHome?: string;
  readonly settings: { getActiveModelConfig(): Promise<ActiveModel> };
  readonly descriptors: { read(): Promise<McpRuntimeDescriptor> };
  readonly diagnostics?: AgentDiagnostics;
  readonly run?: CodexRunner;
}

const eventSchema = z.object({
  type: z.string(),
  thread_id: z.uuid().optional(),
  item: z.unknown().optional(),
  usage: z
    .object({
      input_tokens: z.number(),
      output_tokens: z.number(),
      cached_input_tokens: z.number().optional(),
    })
    .nullish(),
});
const message = z.object({
  type: z.literal('agent_message'),
  text: z.string(),
});
const mcpItem = z.object({
  type: z.literal('mcp_tool_call'),
  id: z.string(),
  server: z.literal('music'),
  tool: z.string(),
  arguments: z.unknown(),
  status: z.string(),
  result: z
    .object({
      content: z.array(z.unknown()),
      structured_content: z.unknown().optional(),
    })
    .nullish(),
});

function toolValue(
  result: NonNullable<z.infer<typeof mcpItem>['result']>,
): unknown {
  if (result.structured_content != null) return result.structured_content;
  for (const block of result.content) {
    const text = z
      .object({ type: z.literal('text'), text: z.string() })
      .safeParse(block);
    if (text.success) {
      try {
        return JSON.parse(text.data.text) as unknown;
      } catch {
        return text.data.text;
      }
    }
  }
  return undefined;
}

export class CodexAgentRuntimeFactory implements AgentRuntimeFactoryPort {
  private readonly sessions: CodexSessions;
  constructor(private readonly deps: CodexDependencies) {
    this.sessions = new CodexSessions(deps.storageRoot);
  }

  public async create(
    _projectId: ProjectId,
    sessionId: AgentSessionId,
    options: {
      readonly instructions: string;
      readonly repairMode: boolean;
      readonly diagnosticContext?: DiagnosticExecution;
    },
  ): Promise<AgentRuntimePort> {
    const { threadId } = await this.sessions.read(sessionId);
    const model = await this.deps.settings
      .getActiveModelConfig()
      .catch((error: unknown) => {
        if (
          error instanceof AgentSettingsError &&
          error.code === 'SETTINGS_NOT_FOUND'
        )
          return undefined;
        throw error;
      });
    const home =
      this.deps.codexHome ?? join(dirname(this.deps.storageRoot), 'codex');
    const mcp = await this.deps.descriptors.read();
    const sessions = this.sessions;
    const run = this.deps.run ?? runLocalCodex;
    const diagnostics = this.deps.diagnostics ?? noopAgentDiagnostics;
    const context = options.diagnosticContext;
    return {
      async *stream(
        text,
        signal,
      ): AsyncGenerator<RuntimeEvent, { stopReason: string }, undefined> {
        const turn: CodexTurn = {
          home,
          cwd: join(home, 'workspaces', sessionId),
          threadId,
          model,
          mcp,
          repairMode: options.repairMode,
          instructions: AGENT_SYSTEM_PROMPT,
          // Resume retains the original developer instructions. Task and repair context change each turn.
          prompt: [
            options.instructions,
            await musicStyleContext(text ?? ''),
            text ?? 'Repair the current task and call finishTask again.',
          ]
            .filter(Boolean)
            .join('\n\n'),
        };
        let started = false;
        let completed = false;
        let reply: string | undefined;
        for await (const raw of run(turn, signal)) {
          const event = eventSchema.parse(raw);
          if (event.type === 'thread.started') {
            if (
              !event.thread_id ||
              started ||
              (threadId && threadId !== event.thread_id)
            )
              throw codexFailure('Codex returned an unexpected thread ID.');
            if (!threadId) await sessions.bind(sessionId, event.thread_id);
            if (text !== undefined)
              await sessions.append(sessionId, { role: 'user', text });
            started = true;
            if (context)
              diagnostics.record({
                type: 'codex.turn.started',
                context,
                threadId: event.thread_id,
              });
          } else if (event.type === 'turn.failed') {
            throw codexFailure(
              'Codex could not complete this turn. Check authentication, model and Responses API endpoint.',
            );
          } else if (event.type === 'turn.completed') {
            completed = true;
            const u = event.usage;
            if (context)
              diagnostics.record({
                type: 'codex.turn.ended',
                context,
                ...(u
                  ? {
                      usage: {
                        inputTokens: u.input_tokens,
                        outputTokens: u.output_tokens,
                        totalTokens: u.input_tokens + u.output_tokens,
                        ...(u.cached_input_tokens === undefined
                          ? {}
                          : { cacheReadInputTokens: u.cached_input_tokens }),
                      },
                    }
                  : {}),
              });
          } else if (
            event.type === 'item.completed' ||
            event.type === 'item.started'
          ) {
            const msg = message.safeParse(event.item);
            if (msg.success && event.type === 'item.completed')
              reply = msg.data.text;
            const tool = mcpItem.safeParse(event.item);
            if (!tool.success) continue;
            const { id, tool: name, status, result } = tool.data;
            const activity = {
              type: 'toolStatus',
              callId: id,
              toolName: name,
            } as const;
            if (event.type === 'item.started') {
              yield { ...activity, status: 'running' };
              if (context)
                diagnostics.record({
                  type: 'tool.call.started',
                  context,
                  toolUseId: id,
                  toolName: name,
                  input: tool.data.arguments,
                });
              continue;
            }
            const success = status === 'completed' && result != null;
            if (context)
              diagnostics.record({
                type: 'tool.call.ended',
                context,
                toolUseId: id,
                toolName: name,
                status: success ? 'success' : 'error',
                result,
              });
            yield { ...activity, status: success ? 'succeeded' : 'failed' };
            if (success) yield { type: 'tool', name, value: toolValue(result) };
          }
        }
        if (signal.aborted) return { stopReason: 'cancelled' };
        if (!started || !completed || !reply?.trim())
          throw codexFailure('Codex ended without a final response.');
        await sessions.append(sessionId, { role: 'assistant', text: reply });
        yield { type: 'reply', text: reply };
        return { stopReason: 'endTurn' };
      },
      dispose: () => Promise.resolve(),
    };
  }
}
