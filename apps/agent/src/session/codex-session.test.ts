import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  AgentConversationMessage,
  AgentSessionId,
} from '@agent-music/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CodexSessions } from './index.js';

const sessionA = '33333333-3333-4333-8333-333333333333' as AgentSessionId;
const sessionB = '44444444-4444-4444-8444-444444444444' as AgentSessionId;
const threadA = '019ab50d-d9fa-7433-96de-a4679272151a';
const threadB = '019ab50d-d9fb-7c32-8101-77361e7f2eb4';
const prompt: AgentConversationMessage = {
  role: 'user',
  text: '换成 3/4 拍。',
};
const reply: AgentConversationMessage = { role: 'assistant', text: '已修改。' };

describe('CodexSessions', () => {
  let directory: string;
  let root: string;
  let sessions: CodexSessions;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'codex-session-'));
    root = join(directory, 'sessions');
    sessions = new CodexSessions(root);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('restores display history before and after binding a Codex thread', async () => {
    await expect(sessions.read(sessionA)).resolves.toStrictEqual({
      messages: [],
    });
    await sessions.append(sessionA, prompt);
    const restarted = new CodexSessions(root);
    await expect(restarted.read(sessionA)).resolves.toStrictEqual({
      messages: [prompt],
    });
    await restarted.bind(sessionA, threadA);
    await restarted.append(sessionA, reply);
    await restarted.bind(sessionA, threadA);

    await expect(new CodexSessions(root).read(sessionA)).resolves.toStrictEqual(
      {
        threadId: threadA,
        messages: [prompt, reply],
      },
    );
  });

  it('restores only validated recording metadata for the original conversation', async () => {
    const audioAsset = { name: '吉他.wav', sha256: 'a'.repeat(64) };
    await sessions.bind(sessionA, threadA);
    await sessions.append(sessionA, { ...reply, audioAsset });
    const restarted = new CodexSessions(root);
    expect((await restarted.read(sessionA)).messages).toEqual([
      { ...reply, audioAsset },
    ]);
    expect((await restarted.read(sessionB)).messages).toEqual([]);
    await expect(
      sessions.append(sessionA, {
        ...reply,
        audioAsset: { ...audioAsset, name: '../private.wav' },
      }),
    ).rejects.toThrow();
  });

  it('isolates threads and messages in the same storage root', async () => {
    await Promise.all([
      sessions.bind(sessionA, threadA),
      sessions.bind(sessionB, threadB),
      sessions.append(sessionA, prompt),
      sessions.append(sessionB, reply),
    ]);
    const restarted = new CodexSessions(root);
    await expect(restarted.read(sessionA)).resolves.toStrictEqual({
      threadId: threadA,
      messages: [prompt],
    });
    await expect(restarted.read(sessionB)).resolves.toStrictEqual({
      threadId: threadB,
      messages: [reply],
    });
  });

  it('orders concurrent writes and rejects rebinding without blocking later appends', async () => {
    const other = new CodexSessions(root);
    await Promise.all([
      sessions.append(sessionA, prompt),
      other.bind(sessionA, threadA),
      expect(sessions.bind(sessionA, threadB)).rejects.toThrow(/already bound/),
      other.append(sessionA, reply),
      expect(sessions.read(sessionA)).resolves.toStrictEqual({
        threadId: threadA,
        messages: [prompt, reply],
      }),
    ]);
    await expect(
      new CodexSessions(root).bind(sessionA, threadB),
    ).rejects.toThrow(/already bound/);
    expect(await readdir(root)).toEqual([`${sessionA}.json`]);
  });

  it('rejects path traversal and invalid thread IDs without creating files', async () => {
    for (const id of [
      '../escape',
      '..\\escape',
      'C:\\escape',
      `${sessionA}/../${sessionB}`,
    ]) {
      const invalid = id as AgentSessionId;
      await expect(sessions.read(invalid)).rejects.toThrow();
      await expect(sessions.bind(invalid, threadA)).rejects.toThrow();
      await expect(sessions.append(invalid, prompt)).rejects.toThrow();
    }
    await expect(sessions.bind(sessionA, 'latest')).rejects.toThrow();
    expect(await readdir(directory)).toEqual([]);
  });

  it.each([
    ['truncated JSON', '{'],
    ['unsupported version', { formatVersion: 2 }],
    ['another session', { sessionId: sessionB }],
    ['invalid thread ID', { threadId: 'not-a-uuid' }],
    ['internal role', { messages: [{ role: 'tool', text: 'hidden' }] }],
    ['invalid text', { messages: [{ role: 'user', text: 42 }] }],
  ])(
    'refuses to read or overwrite a file containing %s',
    async (_, corruption) => {
      await sessions.bind(sessionA, threadA);
      const path = join(root, `${sessionA}.json`);
      const raw =
        typeof corruption === 'string'
          ? corruption
          : JSON.stringify({
              formatVersion: 1,
              sessionId: sessionA,
              threadId: threadA,
              messages: [prompt],
              ...corruption,
            });
      await writeFile(path, raw);

      const restarted = new CodexSessions(root);
      await expect(restarted.read(sessionA)).rejects.toThrow();
      await expect(restarted.append(sessionA, reply)).rejects.toThrow();
      await expect(restarted.bind(sessionA, threadA)).rejects.toThrow();
      expect(await readFile(path, 'utf8')).toBe(raw);
    },
  );
});
