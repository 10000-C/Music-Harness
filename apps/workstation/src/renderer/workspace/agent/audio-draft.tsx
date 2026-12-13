import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { PaperclipIcon } from '@phosphor-icons/react/Paperclip';
import { XIcon } from '@phosphor-icons/react/X';
import type { AgentConversationMessage } from '@agent-music/contracts';
import {
  identifyRecording,
  recordingLibrary,
  selectRecordings,
  type Recording,
} from '../../core-client/audio-assets.js';

const formats = '.wav,.mp3,.m4a,.ogg,.webm';
const allowed = formats.split(',');
type Attachment =
  | { kind: 'checking'; file: File }
  | { kind: 'preview'; recording: Recording; url: string }
  | { kind: 'error'; message: string };

export function useAudioDraft(messages: readonly AgentConversationMessage[]) {
  const picker = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<Attachment>();
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const library = useMemo(() => recordingLibrary(messages), [messages]);
  const preview = attachment?.kind === 'preview' ? attachment : undefined;
  const selection = selectRecordings(library, selected, preview?.recording);
  const duplicate = preview && library.get(preview.recording.asset.sha256);

  useEffect(() => {
    if (attachment?.kind !== 'checking') return;
    let active = true;
    void identifyRecording(attachment.file)
      .then((recording) => {
        if (active)
          setAttachment({
            kind: 'preview',
            recording,
            url: URL.createObjectURL(recording.file),
          });
      })
      .catch(() => {
        if (active)
          setAttachment({
            kind: 'error',
            message: 'Cannot read the recording. Check the file and try again.',
          });
      });
    return () => {
      active = false;
    };
  }, [attachment]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );

  function select(file?: File) {
    setReady(false);
    if (!file) {
      setAttachment(undefined);
      return;
    }
    if (
      !allowed.some((ext) => file.name.toLowerCase().endsWith(ext)) ||
      file.size === 0 ||
      file.size > 100 * 1024 * 1024
    ) {
      setAttachment({
        kind: 'error',
        message: 'Choose a WAV, MP3, M4A, OGG or WebM up to 100 MiB.',
      });
      return;
    }
    setAttachment({ kind: 'checking', file });
  }
  function drop(event: DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    if (event.dataTransfer.files.length !== 1) {
      setAttachment({
        kind: 'error',
        message: 'Attach one recording at a time.',
      });
      return;
    }
    select(event.dataTransfer.files[0]);
  }
  function toggle(hash: string, checked: boolean) {
    if (!checked && duplicate?.sha256 === hash) select();
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(hash);
      else next.delete(hash);
      return next;
    });
  }
  return {
    selection,
    drop,
    blocked:
      attachment !== undefined &&
      (attachment.kind !== 'preview' || (!duplicate && !ready)),
    queued: () => {
      select();
      setSelected(new Set());
      setExpanded(false);
    },
    controls: (
      <div className="audio-draft">
        <input
          ref={picker}
          hidden
          type="file"
          accept={formats}
          aria-label="Reference audio file"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) select(file);
            event.currentTarget.value = '';
          }}
        />
        <div className="audio-draft__tools">
          <button
            type="button"
            onClick={() => picker.current?.click()}
            title="Attach or drop an audio recording"
            aria-label="Attach reference audio"
          >
            <PaperclipIcon size={15} /> Audio
          </button>
          <button
            type="button"
            className="audio-library-toggle"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded(!expanded);
            }}
          >
            {' '}
            @ Recordings · {library.size}
          </button>
        </div>
        {expanded && (
          <div
            className="audio-library"
            role="group"
            aria-label="Recordings in this chat"
          >
            <small>
              {library.size === 0
                ? 'Recordings appear here after the agent listens and replies.'
                : 'Mention earlier recordings without uploading them again.'}
            </small>
            {[...library.values()].map((asset) => (
              <label
                key={asset.sha256}
                title={`${asset.name} · SHA-256: ${asset.sha256}`}
              >
                <input
                  type="checkbox"
                  checked={
                    selected.has(asset.sha256) ||
                    duplicate?.sha256 === asset.sha256
                  }
                  onChange={(event) => {
                    toggle(asset.sha256, event.target.checked);
                  }}
                />
                <span>{asset.name}</span>
                <code>{asset.sha256.slice(0, 8)}</code>
              </label>
            ))}
          </div>
        )}
        {selection.mentions.length > 0 && (
          <div className="audio-mentions">
            {selection.mentions.map((asset) => (
              <button
                type="button"
                key={asset.sha256}
                title={asset.sha256}
                aria-label={`Remove mention ${asset.name} ${asset.sha256.slice(0, 8)}`}
                onClick={() => {
                  toggle(asset.sha256, false);
                }}
              >
                <span>@{asset.name}</span>
                <code>{asset.sha256.slice(0, 8)}</code>
                <XIcon size={12} />
              </button>
            ))}
          </div>
        )}
        {duplicate && (
          <small role="status">
            Already in this chat. Only the original name and hash will be added.
          </small>
        )}
        {attachment?.kind === 'checking' && (
          <div className="audio-draft__tools" role="status">
            Checking recording…{' '}
            <button
              type="button"
              onClick={() => {
                select();
              }}
            >
              Cancel
            </button>
          </div>
        )}
        {attachment?.kind === 'error' && (
          <div role="alert">
            {attachment.message}{' '}
            <button
              type="button"
              onClick={() => {
                select();
              }}
            >
              Dismiss
            </button>
          </div>
        )}
        {preview && !duplicate && (
          <>
            <div className="audio-draft__preview">
              <span title={preview.recording.asset.name}>
                {preview.recording.asset.name}
              </span>
              <button
                type="button"
                aria-label="Remove reference audio"
                onClick={() => {
                  select();
                }}
              >
                <XIcon size={14} />
              </button>
              <audio
                key={preview.url}
                aria-label="Preview reference audio"
                src={preview.url}
                controls
                preload="metadata"
                onLoadedMetadata={(event) => {
                  const seconds = event.currentTarget.duration;
                  if (seconds >= 0.025 && seconds <= 1200) setReady(true);
                  else
                    setAttachment({
                      kind: 'error',
                      message:
                        'Choose a recording between 25 ms and 20 minutes.',
                    });
                }}
                onError={() => {
                  setAttachment({
                    kind: 'error',
                    message: 'Cannot play this recording. Try WAV or MP3.',
                  });
                }}
              />
            </div>
            <small>
              Selected audio can be sent to your model provider and retained in
              chat history.
            </small>
          </>
        )}
      </div>
    ),
  };
}
