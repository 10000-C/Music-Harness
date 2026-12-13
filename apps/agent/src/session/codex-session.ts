import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import {
  isAudioAsset,
  type AudioAsset,
  type AgentConversationMessage,
  type AgentSessionId,
} from '@agent-music/contracts';
import { z } from 'zod';

// Keep only display history and reference metadata here, never audio bytes.
interface Session {
  readonly threadId?: string;
  readonly messages: readonly AgentConversationMessage[];
}

const uuid = z.uuid().toLowerCase();
const thread = z
  .union([z.uuidv7(), z.uuidv4()])
  .transform((id) => id.toLowerCase());
const messageSchema = z.union([
  z.strictObject({ role: z.literal('user'), text: z.string() }),
  z
    .strictObject({
      role: z.literal('assistant'),
      text: z.string(),
      audioAsset: z.custom<AudioAsset>(isAudioAsset).optional(),
    })
    .transform(({ text, audioAsset }) => ({
      role: 'assistant' as const,
      text,
      ...(audioAsset ? { audioAsset } : {}),
    })),
]);
const documentSchema = z.strictObject({
  formatVersion: z.literal(1),
  sessionId: uuid,
  threadId: thread.optional(),
  messages: z.array(messageSchema),
});

const load = async (path: string, id: string): Promise<Session> => {
  let raw: string;
  try {
    if (!(await lstat(path)).isFile()) {
      throw new Error('Expected a regular Codex session file');
    }
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { messages: [] };
    }
    throw error;
  }

  const { sessionId, threadId, messages } = documentSchema.parse(
    JSON.parse(raw),
  );
  if (sessionId !== id) {
    throw new Error('Codex session ID does not match its file');
  }
  return threadId === undefined ? { messages } : { threadId, messages };
};

const save = async (
  path: string,
  id: string,
  session: Session,
): Promise<void> => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const document = { formatVersion: 1, sessionId: id, ...session };
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, JSON.stringify(document), {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
};

// Serialize each file across store instances in the local agent process.
const pending = new Map<string, Promise<unknown>>();

export class CodexSessions {
  public constructor(private readonly root: string) {}

  public read(sessionId: AgentSessionId): Promise<Session> {
    return this.access(sessionId, (session) => session);
  }

  public bind(sessionId: AgentSessionId, threadId: string): Promise<void> {
    return this.access(sessionId, async (session, path, id) => {
      const next = thread.parse(threadId);
      if (session.threadId === next) return;
      if (session.threadId !== undefined) {
        throw new Error('Session is already bound to a different Codex thread');
      }
      await save(path, id, { ...session, threadId: next });
    });
  }

  public append(
    sessionId: AgentSessionId,
    message: AgentConversationMessage,
  ): Promise<void> {
    return this.access(sessionId, (session, path, id) =>
      save(path, id, {
        ...session,
        messages: [...session.messages, messageSchema.parse(message)],
      }),
    );
  }

  private async access<T>(
    sessionId: AgentSessionId,
    operation: (session: Session, path: string, id: string) => T | Promise<T>,
  ): Promise<T> {
    const id = uuid.parse(sessionId);
    const path = resolve(this.root, `${id}.json`);
    const previous = pending.get(path) ?? Promise.resolve();
    const run = async (): Promise<T> =>
      operation(await load(path, id), path, id);
    const current = previous.then(run, run);
    pending.set(path, current);
    try {
      return await current;
    } finally {
      if (pending.get(path) === current) pending.delete(path);
    }
  }
}
