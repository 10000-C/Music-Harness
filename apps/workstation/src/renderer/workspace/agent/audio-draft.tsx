import { useEffect, useRef, useState, type DragEvent } from 'react';
import { PaperclipIcon } from '@phosphor-icons/react/Paperclip';
import { XIcon } from '@phosphor-icons/react/X';
import type { AudioDraft } from '../../core-client/listening.js';

const formats = '.wav,.mp3,.m4a,.ogg,.webm';
const allowed = formats.split(',');
interface Attachment {
  file: File;
  url: string;
}

export function useAudioDraft() {
  const picker = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<Attachment>();
  const [recent, setRecent] = useState<File>();
  const [ready, setReady] = useState(false);
  const [candidate, setCandidate] = useState(false);
  const [error, setError] = useState('');
  useEffect(
    () => () => {
      if (attachment) URL.revokeObjectURL(attachment.url);
    },
    [attachment],
  );
  function select(file?: File) {
    setAttachment(undefined);
    setReady(false);
    setError('');
    if (!file) return;
    if (
      !allowed.some((ext) => file.name.toLowerCase().endsWith(ext)) ||
      file.size === 0 ||
      file.size > 100 * 1024 * 1024
    ) {
      setError('Choose a WAV, MP3, M4A, OGG or WebM up to 100 MiB.');
      return;
    }
    setAttachment({ file, url: URL.createObjectURL(file) });
  }
  function drop(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer.files.length !== 1) {
      select();
      setError('Attach one recording at a time.');
      return;
    }
    select(event.dataTransfer.files[0]);
  }
  const draft: AudioDraft = {
    candidate,
    ...(attachment ? { reference: attachment.file } : {}),
  };
  return {
    draft,
    drop,
    blocked: Boolean(error) || (!!attachment && !ready),
    queued: () => {
      if (attachment) {
        setRecent(attachment.file);
        select();
      }
      setCandidate(false);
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
          {!attachment && recent && (
            <button
              type="button"
              title={recent.name}
              onClick={() => {
                select(recent);
              }}
            >
              Reuse
            </button>
          )}
          <label title="Allow the model to request a mix of the ready Candidate this turn">
            <input
              type="checkbox"
              checked={candidate}
              onChange={(event) => {
                setCandidate(event.target.checked);
              }}
            />{' '}
            Hear Candidate
          </label>
        </div>
        {attachment && (
          <div className="audio-draft__preview">
            <span title={attachment.file.name}>{attachment.file.name}</span>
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
              key={attachment.url}
              aria-label="Preview reference audio"
              src={attachment.url}
              controls
              preload="metadata"
              onLoadedMetadata={(event) => {
                const seconds = event.currentTarget.duration;
                if (seconds >= 0.025 && seconds <= 1200) setReady(true);
                else
                  setError('Choose a recording between 25 ms and 20 minutes.');
              }}
              onError={() => {
                setError('Cannot play this recording. Try WAV or MP3.');
              }}
            />
          </div>
        )}
        {error ? (
          <div role="alert">
            {error}{' '}
            <button
              type="button"
              onClick={() => {
                select();
              }}
            >
              Dismiss
            </button>
          </div>
        ) : (
          (attachment !== undefined || candidate) && (
            <small>
              Selected audio can be sent to your model provider and retained in
              chat history.
            </small>
          )
        )}
      </div>
    ),
  };
}
