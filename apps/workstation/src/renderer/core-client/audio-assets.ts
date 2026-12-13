import {
  isAudioAsset,
  type AudioAsset,
  type AgentConversationMessage,
} from '@agent-music/contracts';

export interface Recording {
  readonly file: File;
  readonly asset: AudioAsset;
}

export interface AudioSelection {
  readonly upload?: Recording;
  readonly mentions: readonly AudioAsset[];
}

export async function identifyRecording(file: File): Promise<Recording> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    await file.arrayBuffer(),
  );
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  const asset = { name: file.name, sha256 };
  if (!isAudioAsset(asset)) throw new Error('Invalid recording name.');
  return { file, asset };
}

export function recordingLibrary(
  messages: readonly AgentConversationMessage[],
) {
  const library = new Map<string, AudioAsset>();
  for (const { audioAsset } of messages) {
    if (audioAsset && !library.has(audioAsset.sha256))
      library.set(audioAsset.sha256, audioAsset);
  }
  return library;
}

export function selectRecordings(
  library: ReadonlyMap<string, AudioAsset>,
  selected: ReadonlySet<string>,
  recording?: Recording,
): AudioSelection {
  const duplicate = recording && library.has(recording.asset.sha256);
  const mentions = [...library.values()].filter(
    (asset) =>
      selected.has(asset.sha256) || asset.sha256 === recording?.asset.sha256,
  );
  return {
    mentions,
    ...(recording && !duplicate ? { upload: recording } : {}),
  };
}

export function audioPrompt(
  text: string,
  { upload, mentions }: AudioSelection,
) {
  return [
    upload && `[Reference audio: ${upload.asset.name}]`,
    mentions.length > 0 &&
      'Earlier recordings (mentions only, not reattached):',
    ...mentions.map(
      (asset) => `@${JSON.stringify(asset.name)} (sha256:${asset.sha256})`,
    ),
    text.trim() ||
      (upload
        ? 'Analyze this recording without editing the project.'
        : mentions.length
          ? 'Summarize what you know about these recordings without editing the project.'
          : ''),
  ]
    .filter(Boolean)
    .join('\n');
}
