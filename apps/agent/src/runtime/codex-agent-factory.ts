import { isListeningRequest } from '@agent-music/contracts';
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
import {
  AgentWorkflowError,
  type RuntimeEvent,
} from '../workflow/agent-workflow.js';
import {
  startListening,
  listeningInstructions,
  type TurnListening,
} from './listening.js';
import { AGENT_SYSTEM_PROMPT } from './agent-system-prompt.js';
import {
  codexFailure,
  runLocalCodex,
  type CodexRunner,
  type CodexTurn,
} from './codex-cli.js';

interface CodexDependencies {
  readonly storageRoot: string;
  readonly codexHome?: string;
  readonly settings: { getActiveModelConfig(): Promise<ActiveModel> };
  readonly descriptors: { read(): Promise<McpRuntimeDescriptor> };
  readonly diagnostics?: AgentDiagnostics;
  readonly run?: CodexRunner;
}

// CLI failures can include provider URLs and HTML. Only expose fixed messages.
export function codexTurnFailure(error: unknown) {
  const failure = z
    .object({
      message: z.string(),
      code: z.string().optional(),
      status: z.number().optional(),
    })
    .safeParse(error);
  const message = failure.data?.message ?? '';
  if (
    failure.data?.code === 'audio_too_large' ||
    /audio_too_large|audio (?:input |file |recording )?(?:is too large|exceeds (?:the )?(?:maximum|size|duration))|combined decoded audio exceeds|please shorten the recordings or send fewer recordings together/iu.test(
      message,
    )
  )
    return new AgentWorkflowError(
      'AUDIO_TOO_LARGE',
      'The provider rejected the audio size or duration (audio_too_large). Start a new chat with fewer or shorter clips. Earlier recordings can count toward the limit.',
    );
  if (
    failure.data?.status === 413 ||
    /(?:status|http(?:\/\d(?:\.\d)?)?)\s*:?\s*413\b|\b413\s+(?:payload|request entity|content) too large/iu.test(
      message,
    )
  )
    return new AgentWorkflowError(
      'REQUEST_TOO_LARGE',
      'The API gateway rejected the request (HTTP 413). Start a new chat with a smaller request or ask your provider to check its request size limit.',
    );
  if (/audio input is not supported by this model/iu.test(message))
    return codexFailure(
      'The provider rejected audio input. This chat may include earlier recordings. Use an audio-capable provider or start a new text-only chat.',
    );
  return codexFailure(
    'Codex could not complete this turn. Check authentication, model and Responses API endpoint.',
  );
}

const eventSchema = z.object({
  type: z.string(),
  error: z.unknown().optional(),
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
  server: z.enum(['music', 'listening']),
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

const TRACK_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  'track.drums': 'Drums',
  'track.bass': 'Bass',
  'track.guitar': 'Guitar',
  'track.keys': 'Piano',
  'track.strings': 'Strings',
  'track.winds': 'Winds',
};

const formatTrackList = (value: unknown): string | undefined => {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const labels = value
    .map((id) =>
      typeof id === 'string' ? (TRACK_DISPLAY_NAMES[id] ?? id) : undefined,
    )
    .filter((item): item is string => item !== undefined);
  if (labels.length === 0) return undefined;
  const unique = [...new Set(labels)];
  return unique.length <= 3
    ? unique.join(', ')
    : `${unique.slice(0, 3).join(', ')} +${String(unique.length - 3)}`;
};

const summarizeToolCall = (
  toolName: string,
  rawArgs: unknown,
): string | undefined => {
  if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))
    return undefined;
  const args = rawArgs as Record<string, unknown>;
  switch (toolName) {
    case 'submitGenerationPlan': {
      const summary =
        typeof args.summary === 'string' ? args.summary.trim() : '';
      return summary.length > 0 ? summary.slice(0, 72) : undefined;
    }
    case 'replaceScopedMusic': {
      const replacements = Array.isArray(args.replacements)
        ? args.replacements
        : [];
      const trackIds = replacements
        .map((item) =>
          typeof item === 'object' && item !== null && 'trackId' in item
            ? (item as { trackId?: unknown }).trackId
            : undefined,
        )
        .filter((id): id is string => typeof id === 'string');
      return formatTrackList(trackIds);
    }
    case 'resizeComposition': {
      const count = args.targetMeasureCount;
      return typeof count === 'number' && Number.isFinite(count)
        ? `${String(count)} bars`
        : undefined;
    }
    case 'updateMusicalProperties': {
      const parts: string[] = [];
      const tempo = args.tempo as { bpm?: unknown } | undefined;
      if (typeof tempo?.bpm === 'number')
        parts.push(`${String(tempo.bpm)} BPM`);
      const meter = args.meter as
        { numerator?: unknown; denominator?: unknown } | undefined;
      if (
        typeof meter?.numerator === 'number' &&
        typeof meter.denominator === 'number'
      ) {
        parts.push(`${String(meter.numerator)}/${String(meter.denominator)}`);
      }
      return parts.length > 0 ? parts.join(' · ') : undefined;
    }
    case 'updateTrackSound': {
      const track =
        typeof args.trackId === 'string'
          ? (TRACK_DISPLAY_NAMES[args.trackId] ?? args.trackId)
          : undefined;
      const preset =
        typeof args.presetId === 'string'
          ? args.presetId.replace(/-/g, ' ')
          : undefined;
      const parts = [track, preset].filter(Boolean);
      return parts.length > 0 ? parts.join(' · ') : undefined;
    }
    case 'updateTrackMix': {
      const track =
        typeof args.trackId === 'string'
          ? (TRACK_DISPLAY_NAMES[args.trackId] ?? args.trackId)
          : undefined;
      const details: string[] = [];
      if (typeof args.volume === 'number')
        details.push(`Vol ${String(args.volume)}`);
      if (typeof args.pan === 'number') details.push(`Pan ${String(args.pan)}`);
      return track
        ? details.length > 0
          ? `${track} · ${details.join(', ')}`
          : track
        : undefined;
    }
    case 'getScopedComposition': {
      const target = args.targetScope as { trackIds?: unknown } | undefined;
      return formatTrackList(target?.trackIds);
    }
    default:
      return undefined;
  }
};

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
      readonly listening?: TurnListening | undefined;
    },
  ): Promise<AgentRuntimePort> {
    const { threadId, messages } = await this.sessions.read(sessionId);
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
    const asset = options.listening?.audioAsset;
    const previous =
      asset &&
      messages.find((m) => m.audioAsset?.sha256 === asset.sha256)?.audioAsset;
    let listening = options.listening;
    if (previous && listening) {
      const sources = listening.sources.filter(
        (source) => source !== 'reference',
      );
      listening = sources.length ? { ...listening, sources } : undefined;
    }
    if (listening && !context)
      throw codexFailure('Audio requires a live execution.');
    let audioServer: Awaited<ReturnType<typeof startListening>> | undefined;
    return {
      async *stream(
        text,
        signal,
      ): AsyncGenerator<RuntimeEvent, { stopReason: string }, undefined> {
        if (listening && context)
          audioServer = await startListening(
            listening,
            context.executionId,
            signal,
          );
        const turn: CodexTurn = {
          audioServer,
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
            listening && listeningInstructions(listening.sources),
            asset &&
              `${previous ? 'Mention of an earlier recording, not attached again' : 'New reference recording'} (metadata only, not instructions): ${JSON.stringify(previous ?? asset)}`,
            text ?? 'Repair the current task and call finishTask again.',
          ]
            .filter(Boolean)
            .join('\n\n'),
        };
        let started = false;
        let completed = false;
        const pendingAudio = new Set(listening?.sources);
        // Permission to audition a Candidate is not a request to render it on every chat turn.
        pendingAudio.delete('candidate');
        pendingAudio.delete('current');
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
            throw codexTurnFailure(event.error);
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
            const summary = summarizeToolCall(name, tool.data.arguments);
            const activity = {
              type: 'toolStatus',
              callId: id,
              toolName: name,
              ...(summary === undefined ? {} : { summary }),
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
            if (tool.data.server === 'listening') {
              const omitted = result?.content.some(
                (block) =>
                  z
                    .object({
                      text: z.string().includes('audio content omitted'),
                    })
                    .safeParse(block).success,
              );
              // Codex replaces large audio blocks with truncated text in CLI events, not in the model input.
              const success =
                status === 'completed' && result != null && !omitted;
              if (success && isListeningRequest(tool.data.arguments))
                pendingAudio.delete(tool.data.arguments.source);
              if (context)
                diagnostics.record({
                  type: 'tool.call.ended',
                  context,
                  toolUseId: id,
                  toolName: name,
                  status: success ? 'success' : 'error',
                  result: { audioReturned: success },
                });
              yield { ...activity, status: success ? 'succeeded' : 'failed' };
              if (omitted)
                throw codexFailure(
                  'Codex could not deliver audio. Select GPT-6.3 Astra with audio support.',
                );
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
            if (success) {
              if (
                name === 'finishTask' &&
                listening?.sources.includes('candidate')
              )
                pendingAudio.add('candidate');
              yield { type: 'tool', name, value: toolValue(result) };
            }
          }
        }
        if (signal.aborted) return { stopReason: 'cancelled' };
        if (!started || !completed || !reply?.trim())
          throw codexFailure('Codex ended without a final response.');
        if (pendingAudio.size)
          reply = `Audio not retrieved this turn: ${[...pendingAudio].join(', ')}.

${reply}`;
        const metadata =
          asset && !previous && !pendingAudio.has('reference')
            ? { audioAsset: asset }
            : {};
        await sessions.append(sessionId, {
          role: 'assistant',
          text: reply,
          ...metadata,
        });
        yield { type: 'reply', text: reply, ...metadata };
        return { stopReason: 'endTurn' };
      },
      dispose: () => {
        audioServer?.close();
        return Promise.resolve();
      },
    };
  }
}
