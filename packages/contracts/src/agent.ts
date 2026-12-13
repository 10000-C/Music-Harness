import {
  isTrackIdArray,
  type TrackId,
  type CandidateId,
  type ProjectId,
  type TaskId,
} from './domain.js';

declare const agentSessionIdBrand: unique symbol;
declare const agentExecutionIdBrand: unique symbol;

export type AgentSessionId = string & {
  readonly [agentSessionIdBrand]: true;
};

export type AgentExecutionId = string & {
  readonly [agentExecutionIdBrand]: true;
};

export interface AgentSessionSummary {
  readonly sessionId: AgentSessionId;
  readonly projectId: ProjectId;
  readonly createdAt: string;
}

export interface AudioAsset {
  readonly name: string;
  readonly sha256: string;
}

export interface AgentConversationMessage {
  readonly audioAsset?: AudioAsset;
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

interface AgentCommandBase {
  readonly requestId: string;
  readonly projectId: ProjectId;
}

export type ListeningSource = 'reference' | 'current' | 'candidate';
interface ListenSeconds {
  readonly startSeconds?: number;
  readonly durationSeconds?: number;
}
export type ProjectListenRequest = {
  readonly source: 'current' | 'candidate';
  readonly trackIds?: readonly TrackId[];
  readonly includeEffects?: boolean;
} & (
  ListenSeconds | { readonly startMeasure: number; readonly endMeasure: number }
);
export type ListeningRequest =
  ({ readonly source: 'reference' } & ListenSeconds) | ProjectListenRequest;

export type ListeningClip =
  | {
      readonly ok: true;
      readonly mp3: string;
      readonly seconds: number;
      readonly more: boolean;
    }
  | { readonly ok: false; readonly message: string };

export type AgentCommand =
  | (AgentCommandBase & {
      readonly type: 'agent.audio.reply';
      readonly clipId: string;
      readonly executionId: AgentExecutionId;
      readonly sessionId: AgentSessionId;
      readonly clip: ListeningClip;
    })
  | (AgentCommandBase & {
      readonly type: 'agent.session.list';
    })
  | (AgentCommandBase & {
      readonly type: 'agent.session.create';
    })
  | (AgentCommandBase & {
      readonly type: 'agent.session.open';
      readonly sessionId: AgentSessionId;
    })
  | (AgentCommandBase & {
      readonly type: 'agent.session.getActive';
    })
  | (AgentCommandBase & {
      readonly type: 'agent.message.send';
      readonly listen?: readonly ListeningSource[];
      readonly audioAsset?: AudioAsset;
      readonly sessionId: AgentSessionId;
      readonly task?: {
        readonly taskId: TaskId;
        readonly candidateId: CandidateId;
      };
      readonly text: string;
    })
  | (AgentCommandBase & {
      readonly type: 'agent.execution.cancel';
    })
  | (AgentCommandBase & {
      readonly type: 'agent.execution.state';
    });

export type AgentCommandResult =
  | { readonly type: 'agent.audio.received'; readonly requestId: string }
  | {
      readonly type: 'agent.session.listed';
      readonly requestId: string;
      readonly sessions: readonly AgentSessionSummary[];
    }
  | {
      readonly type: 'agent.session.created';
      readonly requestId: string;
      readonly session: AgentSessionSummary;
    }
  | {
      readonly type: 'agent.session.opened';
      readonly requestId: string;
      readonly session: AgentSessionSummary;
      readonly messages: readonly AgentConversationMessage[];
    }
  | {
      readonly type: 'agent.session.active';
      readonly requestId: string;
      readonly session?: AgentSessionSummary;
      readonly messages?: readonly AgentConversationMessage[];
    }
  | {
      readonly type: 'agent.message.accepted';
      readonly requestId: string;
      readonly executionId: AgentExecutionId;
    }
  | {
      readonly type: 'agent.execution.cancelAccepted';
      readonly requestId: string;
    }
  | {
      readonly type: 'agent.execution.stateReported';
      readonly requestId: string;
      readonly running: boolean;
      readonly activeTask: boolean;
    };

interface AgentEventBase {
  readonly projectId: ProjectId;
  readonly sessionId: AgentSessionId;
  readonly executionId: AgentExecutionId;
}

export interface AgentToolActivity {
  readonly callId: string;
  readonly toolName: string;
  readonly status: 'running' | 'succeeded' | 'failed';
  readonly summary?: string;
}

export type AgentEvent =
  | (AgentEventBase & {
      readonly type: 'agent.audio.request';
      readonly clipId: string;
      readonly request: ListeningRequest;
    })
  | (AgentEventBase & AgentToolActivity & { readonly type: 'agent.toolStatus' })
  | (AgentEventBase & {
      readonly type: 'agent.textDelta';
      readonly audioAsset?: AudioAsset;
      readonly text: string;
    })
  | (AgentEventBase & {
      readonly type: 'agent.executionCompleted';
    })
  | (AgentEventBase & {
      readonly type: 'agent.executionFailed';
      readonly code: string;
      readonly message: string;
    })
  | (AgentEventBase & {
      readonly type: 'agent.executionCancelled';
    });

export const isTerminalAgentEvent = (event: AgentEvent): boolean =>
  event.type === 'agent.executionCompleted' ||
  event.type === 'agent.executionFailed' ||
  event.type === 'agent.executionCancelled';

export type AgentProcessCommand =
  | {
      readonly type: 'agent.process.health';
      readonly requestId: string;
    }
  | {
      readonly type: 'agent.process.shutdown';
      readonly requestId: string;
    };

export type AgentProcessEvent =
  | { readonly type: 'agent.process.ready' }
  | {
      readonly type: 'agent.process.healthy';
      readonly requestId: string;
    }
  | {
      readonly type: 'agent.process.stopped';
      readonly requestId: string;
    }
  | {
      readonly type: 'agent.process.commandResult';
      readonly result: AgentCommandResult;
    }
  | {
      readonly type: 'agent.process.agentEvent';
      readonly event: AgentEvent;
    }
  | {
      readonly type: 'agent.process.commandFailed';
      readonly requestId: string;
      readonly code: string;
      readonly message: string;
    }
  | {
      readonly type: 'agent.process.fatal';
      readonly code: string;
      readonly message: string;
    };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyAllowedKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean => {
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => allowed.has(key))
  );
};

const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isSessionSummary = (value: unknown): value is AgentSessionSummary =>
  isRecord(value) &&
  hasOnlyAllowedKeys(value, ['sessionId', 'projectId', 'createdAt']) &&
  isUuid(value.sessionId) &&
  isUuid(value.projectId) &&
  isNonEmptyString(value.createdAt);

export const isAudioAsset = (value: unknown): value is AudioAsset =>
  isRecord(value) &&
  hasOnlyAllowedKeys(value, ['name', 'sha256']) &&
  isNonEmptyString(value.name) &&
  value.name.length <= 255 &&
  !value.name.includes('/') &&
  !value.name.includes(String.fromCharCode(92)) &&
  !/[\p{Cc}]/u.test(value.name) &&
  typeof value.sha256 === 'string' &&
  /^[a-f0-9]{64}$/u.test(value.sha256);

const isConversationMessage = (
  value: unknown,
): value is AgentConversationMessage =>
  isRecord(value) &&
  hasOnlyAllowedKeys(value, ['role', 'text'], ['audioAsset']) &&
  (value.audioAsset === undefined ||
    (value.role === 'assistant' && isAudioAsset(value.audioAsset))) &&
  (value.role === 'user' || value.role === 'assistant') &&
  typeof value.text === 'string';

const isConversationMessages = (
  value: unknown,
): value is readonly AgentConversationMessage[] =>
  Array.isArray(value) && value.every(isConversationMessage);

const isCommandBase = (
  value: Record<string, unknown>,
): value is Record<string, unknown> & {
  readonly requestId: string;
  readonly projectId: ProjectId;
} => isNonEmptyString(value.requestId) && isUuid(value.projectId);

const isListeningSource = (v: unknown): v is ListeningSource =>
  v === 'reference' || v === 'current' || v === 'candidate';
export function isListeningRequest(value: unknown): value is ListeningRequest {
  if (!isRecord(value) || !isListeningSource(value.source)) return false;
  const project = value.source !== 'reference';
  if (value.trackIds !== undefined && !isTrackIdArray(value.trackIds))
    return false;
  if (
    value.includeEffects !== undefined &&
    typeof value.includeEffects !== 'boolean'
  )
    return false;
  const mix = project ? ['trackIds', 'includeEffects'] : [];
  if ('startMeasure' in value || 'endMeasure' in value) {
    return (
      project &&
      hasOnlyAllowedKeys(
        value,
        ['source', 'startMeasure', 'endMeasure'],
        mix,
      ) &&
      typeof value.startMeasure === 'number' &&
      Number.isSafeInteger(value.startMeasure) &&
      value.startMeasure >= 1 &&
      typeof value.endMeasure === 'number' &&
      Number.isSafeInteger(value.endMeasure) &&
      value.endMeasure >= value.startMeasure
    );
  }
  return (
    hasOnlyAllowedKeys(
      value,
      ['source'],
      [...mix, 'startSeconds', 'durationSeconds'],
    ) &&
    (value.startSeconds === undefined ||
      (typeof value.startSeconds === 'number' &&
        value.startSeconds >= 0 &&
        value.startSeconds <= 1200)) &&
    (value.durationSeconds === undefined ||
      (typeof value.durationSeconds === 'number' &&
        value.durationSeconds >= 0.025 &&
        value.durationSeconds <= 60))
  );
}
// 60 seconds at 192 kbps plus encoder delay and final frame padding.
const maxClipBase64 = Math.ceil((61 * 192000) / 8 / 3) * 4;
const isListeningClip = (v: unknown): v is ListeningClip =>
  isRecord(v) &&
  (v.ok === false
    ? hasOnlyAllowedKeys(v, ['ok', 'message']) &&
      typeof v.message === 'string' &&
      v.message.length <= 256
    : v.ok === true &&
      hasOnlyAllowedKeys(v, ['ok', 'mp3', 'seconds', 'more']) &&
      typeof v.more === 'boolean' &&
      typeof v.seconds === 'number' &&
      v.seconds >= 0.025 &&
      v.seconds <= 60 &&
      typeof v.mp3 === 'string' &&
      v.mp3.length <= maxClipBase64 &&
      v.mp3.length >= 64 &&
      v.mp3.length % 4 === 0 &&
      // The encoder starts with a raw Layer III frame (24 kHz mono/stereo or 44.1 kHz stereo), not an ID3 tag.
      (v.mp3.startsWith('//Ok') ||
        v.mp3.startsWith('//Pk') ||
        v.mp3.startsWith('//uw')) &&
      /^[A-Za-z0-9+/]+={0,2}$/u.test(v.mp3));

export const isAgentCommand = (value: unknown): value is AgentCommand => {
  if (!isRecord(value) || !isCommandBase(value)) {
    return false;
  }

  switch (value.type) {
    case 'agent.session.list':
    case 'agent.session.create':
    case 'agent.session.getActive':
    case 'agent.execution.cancel':
    case 'agent.execution.state':
      return hasOnlyAllowedKeys(value, ['type', 'requestId', 'projectId']);
    case 'agent.session.open':
      return (
        hasOnlyAllowedKeys(value, [
          'type',
          'requestId',
          'projectId',
          'sessionId',
        ]) && isUuid(value.sessionId)
      );
    case 'agent.audio.reply':
      return (
        hasOnlyAllowedKeys(value, [
          'type',
          'requestId',
          'projectId',
          'executionId',
          'sessionId',
          'clipId',
          'clip',
        ]) &&
        isUuid(value.executionId) &&
        isUuid(value.sessionId) &&
        isUuid(value.clipId) &&
        isListeningClip(value.clip)
      );
    case 'agent.message.send':
      return (
        hasOnlyAllowedKeys(
          value,
          ['type', 'requestId', 'projectId', 'sessionId', 'text'],
          ['task', 'listen', 'audioAsset'],
        ) &&
        (value.audioAsset === undefined ||
          (isAudioAsset(value.audioAsset) &&
            Array.isArray(value.listen) &&
            value.listen.includes('reference'))) &&
        (value.listen === undefined ||
          (Array.isArray(value.listen) &&
            value.listen.length >= 1 &&
            value.listen.length <= 3 &&
            value.listen.every(isListeningSource) &&
            new Set(value.listen).size === value.listen.length)) &&
        isUuid(value.sessionId) &&
        (value.task === undefined ||
          (isRecord(value.task) &&
            hasOnlyAllowedKeys(value.task, ['taskId', 'candidateId']) &&
            isUuid(value.task.taskId) &&
            isUuid(value.task.candidateId))) &&
        isNonEmptyString(value.text)
      );
    default:
      return false;
  }
};

export const isAgentCommandResult = (
  value: unknown,
): value is AgentCommandResult => {
  if (!isRecord(value) || !isNonEmptyString(value.requestId)) {
    return false;
  }

  switch (value.type) {
    case 'agent.session.listed':
      return (
        hasOnlyAllowedKeys(value, ['type', 'requestId', 'sessions']) &&
        Array.isArray(value.sessions) &&
        value.sessions.every(isSessionSummary)
      );
    case 'agent.session.created':
      return (
        hasOnlyAllowedKeys(value, ['type', 'requestId', 'session']) &&
        isSessionSummary(value.session)
      );
    case 'agent.session.opened':
      return (
        hasOnlyAllowedKeys(value, [
          'type',
          'requestId',
          'session',
          'messages',
        ]) &&
        isSessionSummary(value.session) &&
        isConversationMessages(value.messages)
      );
    case 'agent.session.active':
      return (
        hasOnlyAllowedKeys(
          value,
          ['type', 'requestId'],
          ['session', 'messages'],
        ) &&
        (value.session === undefined || isSessionSummary(value.session)) &&
        (value.messages === undefined ||
          isConversationMessages(value.messages)) &&
        !(value.session === undefined && value.messages !== undefined)
      );
    case 'agent.message.accepted':
      return (
        hasOnlyAllowedKeys(value, ['type', 'requestId', 'executionId']) &&
        isUuid(value.executionId)
      );
    case 'agent.audio.received':
    case 'agent.execution.cancelAccepted':
      return hasOnlyAllowedKeys(value, ['type', 'requestId']);
    case 'agent.execution.stateReported':
      return (
        hasOnlyAllowedKeys(value, [
          'type',
          'requestId',
          'running',
          'activeTask',
        ]) &&
        typeof value.running === 'boolean' &&
        typeof value.activeTask === 'boolean'
      );
    default:
      return false;
  }
};

export const isAgentEvent = (value: unknown): value is AgentEvent => {
  if (
    !isRecord(value) ||
    !isUuid(value.projectId) ||
    !isUuid(value.sessionId) ||
    !isUuid(value.executionId)
  ) {
    return false;
  }

  switch (value.type) {
    case 'agent.audio.request':
      return (
        hasOnlyAllowedKeys(value, [
          'type',
          'projectId',
          'sessionId',
          'executionId',
          'clipId',
          'request',
        ]) &&
        isUuid(value.clipId) &&
        isListeningRequest(value.request)
      );
    case 'agent.toolStatus':
      return (
        hasOnlyAllowedKeys(
          value,
          [
            'type',
            'projectId',
            'sessionId',
            'executionId',
            'callId',
            'toolName',
            'status',
          ],
          ['summary'],
        ) &&
        isNonEmptyString(value.callId) &&
        isNonEmptyString(value.toolName) &&
        (value.status === 'running' ||
          value.status === 'succeeded' ||
          value.status === 'failed') &&
        (value.summary === undefined || isNonEmptyString(value.summary))
      );
    case 'agent.textDelta':
      return (
        hasOnlyAllowedKeys(
          value,
          ['type', 'projectId', 'sessionId', 'executionId', 'text'],
          ['audioAsset'],
        ) &&
        (value.audioAsset === undefined || isAudioAsset(value.audioAsset)) &&
        typeof value.text === 'string'
      );
    case 'agent.executionCompleted':
    case 'agent.executionCancelled':
      return hasOnlyAllowedKeys(value, [
        'type',
        'projectId',
        'sessionId',
        'executionId',
      ]);
    case 'agent.executionFailed':
      return (
        hasOnlyAllowedKeys(value, [
          'type',
          'projectId',
          'sessionId',
          'executionId',
          'code',
          'message',
        ]) &&
        isNonEmptyString(value.code) &&
        isNonEmptyString(value.message)
      );
    default:
      return false;
  }
};

export const isAgentProcessCommand = (
  value: unknown,
): value is AgentProcessCommand =>
  isRecord(value) &&
  hasOnlyAllowedKeys(value, ['type', 'requestId']) &&
  (value.type === 'agent.process.health' ||
    value.type === 'agent.process.shutdown') &&
  isNonEmptyString(value.requestId);

export const isAgentProcessEvent = (
  value: unknown,
): value is AgentProcessEvent => {
  if (!isRecord(value)) {
    return false;
  }

  switch (value.type) {
    case 'agent.process.ready':
      return hasOnlyAllowedKeys(value, ['type']);
    case 'agent.process.healthy':
    case 'agent.process.stopped':
      return (
        hasOnlyAllowedKeys(value, ['type', 'requestId']) &&
        isNonEmptyString(value.requestId)
      );
    case 'agent.process.commandResult':
      return (
        hasOnlyAllowedKeys(value, ['type', 'result']) &&
        isAgentCommandResult(value.result)
      );
    case 'agent.process.agentEvent':
      return (
        hasOnlyAllowedKeys(value, ['type', 'event']) &&
        isAgentEvent(value.event)
      );
    case 'agent.process.commandFailed':
      return (
        hasOnlyAllowedKeys(value, ['type', 'requestId', 'code', 'message']) &&
        isNonEmptyString(value.requestId) &&
        isNonEmptyString(value.code) &&
        isNonEmptyString(value.message)
      );
    case 'agent.process.fatal':
      return (
        hasOnlyAllowedKeys(value, ['type', 'code', 'message']) &&
        isNonEmptyString(value.code) &&
        isNonEmptyString(value.message)
      );
    default:
      return false;
  }
};
