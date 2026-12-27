import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  DEFAULT_SOUND_CONFIG,
  EFFECTS,
  sameEffects,
  slotNumber,
  type EffectChain,
  TRACK_IDS,
  getSoundPreset,
  patchTrackSound,
  sameTrackSound,
  type CandidateId,
  type ProjectId,
  type SoundConfig,
  type SoundEdit,
  type SoundEditSource,
  type TrackId,
  type TrackSoundPatch,
} from '@agent-music/contracts';
import type {
  PlaybackSnapshotSource,
} from '../../shared/playback-bridge.js';
import type { PlaybackSnapshotResult } from '../../shared/shell-contracts.js';
import type {
  LiveCandidateAdapter,
  LiveCandidateState,
} from '../core-client/live-candidate-adapter.js';
import type {
  RuntimeSource,
  SourceAwarePlaybackAdapter,
} from '../opendaw-runtime/index.js';

export type ReadSoundPlaybackSnapshot = (
  projectId: ProjectId,
  source: PlaybackSnapshotSource,
) => Promise<PlaybackSnapshotResult>;

interface SoundRevision {
  readonly projectId: ProjectId;
  readonly source: SoundEditSource;
  readonly config: SoundConfig;
}

function useRevision(
  projectId: ProjectId | undefined,
  revision: string | undefined,
  candidateId: CandidateId | null,
  readSnapshot?: ReadSoundPlaybackSnapshot,
) {
  const [loaded, setLoaded] = useState<SoundRevision>();
  const [error, setError] = useState('');
  useEffect(() => {
    const reader =
      readSnapshot ??
      (window.agentMusic
        ? (id: ProjectId, source: PlaybackSnapshotSource) =>
            window.agentMusic!.readPlaybackSnapshot(id, source)
        : undefined);
    setError('');
    if (!reader || !projectId || !revision) {
      setLoaded(undefined);
      return;
    }
    let live = true;
    const source: RuntimeSource =
      candidateId === null
        ? { kind: 'current', revision }
        : { kind: 'candidate', candidateId, revision };
    void reader(projectId, source)
      .then((reply) => {
        if (!live) return;
        if (!reply.ok) {
          setError(reply.userMessage);
          return;
        }
        setLoaded({
          projectId,
          source: { revision, candidateId },
          config:
            reply.snapshot.compilation.soundConfig ?? DEFAULT_SOUND_CONFIG,
        });
      })
      .catch(() => {
        if (live) setError('Unable to read the track sound.');
      });
    return () => {
      live = false;
    };
  }, [projectId, revision, candidateId, readSnapshot]);
  const match =
    loaded &&
    loaded.projectId === projectId &&
    loaded.source.revision === revision &&
    loaded.source.candidateId === candidateId;
  return { value: match ? loaded : undefined, error };
}

export function changedSounds(
  before: SoundConfig,
  after: SoundConfig,
): SoundEdit[] {
  return TRACK_IDS.flatMap((trackId) => {
    const a = before.tracks[trackId],
      b = after.tracks[trackId];
    if (sameTrackSound(a, b)) return [];
    const patch: TrackSoundPatch = {
      ...(a.presetId === b.presetId ? {} : { presetId: b.presetId }),
      ...(a.volume === b.volume ? {} : { volume: b.volume }),
      ...(a.brightness === b.brightness ? {} : { brightness: b.brightness }),
      ...(a.pan === b.pan ? {} : { pan: b.pan }),
      ...(sameEffects(a.effects, b.effects)
        ? {}
        : { effects: b.effects ?? [] }),
    };
    return [{ trackId, patch }];
  });
}

function describeEffects(effects: EffectChain = []) {
  return (
    effects
      .map((e) => {
        const spec = EFFECTS[e.id];
        const values = spec.controls
          .filter((c) => c.initial !== (e.params?.[c.key] ?? c.initial))
          .map((c) => `${c.label} ${String(e.params?.[c.key])}`);
        if (e.bypass) values.unshift('off');
        return spec.label + (values.length ? ` (${values.join(', ')})` : '');
      })
      .join(' › ') || 'Clean'
  );
}
function describeChanges(before: SoundConfig, after: SoundConfig): string[] {
  return changedSounds(before, after).map(({ trackId, patch }) => {
    const from = before.tracks[trackId];
    const fields = [];
    if (patch.presetId)
      fields.push(
        `${getSoundPreset(from.presetId).label} → ${getSoundPreset(patch.presetId).label}`,
      );
    if (patch.effects)
      fields.push(
        `${describeEffects(from.effects)} → ${describeEffects(patch.effects)}`,
      );
    for (const field of ['volume', 'brightness', 'pan'] as const)
      if (patch[field] !== undefined)
        fields.push(
          `${field} ${String(from[field])} → ${String(patch[field])}`,
        );
    return `Track ${slotNumber(trackId)} · ${getSoundPreset(after.tracks[trackId].presetId).instrument}: ${fields.join(', ')}`;
  });
}

interface Draft {
  readonly base: SoundRevision;
  readonly sound: SoundConfig;
}
export function restoreSoundPreview(
  player: Pick<SourceAwarePlaybackAdapter, 'getSnapshot' | 'send'>,
  draft: Draft,
) {
  const source = player.getSnapshot()?.activeSource;
  if (
    source?.revision !== draft.base.source.revision ||
    (source.kind === 'candidate' ? source.candidateId : null) !==
      draft.base.source.candidateId
  )
    return;
  for (const { trackId } of changedSounds(draft.base.config, draft.sound)) {
    void player.send({
      type: 'previewSound',
      trackId,
      sound: draft.base.config.tracks[trackId],
    });
  }
}

export function useSoundReview({
  projectId,
  currentRevision,
  source,
  candidate,
  adapter,
  playback,
  busy,
  trackId,
  readSnapshot,
}: {
  projectId: ProjectId | undefined;
  currentRevision: string | undefined;
  source: RuntimeSource | null | undefined;
  candidate: LiveCandidateState | null;
  adapter: RefObject<LiveCandidateAdapter | null>;
  playback: RefObject<SourceAwarePlaybackAdapter | null>;
  busy: boolean;
  trackId: TrackId;
  readSnapshot?: ReadSoundPlaybackSnapshot | undefined;
}) {
  const ref = candidate?.candidatePlaybackSnapshot;
  const current = useRevision(projectId, currentRevision, null, readSnapshot);
  const staged = useRevision(
    projectId,
    ref?.revision,
    ref?.candidateId ?? null,
    readSnapshot,
  );
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const editingCandidate = source?.kind === 'candidate';
  const base = editingCandidate ? staged.value : current.value;
  const selected =
    base &&
    base.source.revision === source?.revision &&
    base.source.candidateId ===
      (source.kind === 'candidate' ? source.candidateId : null)
      ? base
      : undefined;
  const activeId = editingCandidate ? source.candidateId : null;
  const nextRevision = ref?.candidateId === activeId ? ref.revision : undefined;
  useEffect(() => {
    if (
      !activeId ||
      !nextRevision ||
      saving ||
      draft ||
      nextRevision === source?.revision
    )
      return;
    void playback.current
      ?.load({
        kind: 'candidate',
        candidateId: activeId,
        revision: nextRevision,
      })
      .then((result) => {
        if (result.status === 'failed') setError(result.failure.message);
      });
  }, [activeId, nextRevision, source?.revision, saving, draft, playback]);
  const stale =
    !!draft &&
    (draft.base.source.revision !== selected?.source.revision ||
      draft.base.source.candidateId !== selected.source.candidateId ||
      (!editingCandidate && !!ref));
  const locked =
    busy ||
    saving ||
    !selected ||
    !!candidate?.task ||
    candidate?.status === 'building' ||
    candidate?.status === 'failed' ||
    (!editingCandidate && !!ref) ||
    stale;
  const active = draft?.sound ?? selected?.config ?? DEFAULT_SOUND_CONFIG;
  const sound = active.tracks[trackId];
  useEffect(() => {
    setDraft(undefined);
    setError('');
  }, [projectId]);
  useEffect(() => {
    if (!draft && !saving) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    return () => {
      window.removeEventListener('beforeunload', guard);
    };
  }, [draft, saving]);

  const audition = useCallback(
    (
      type: 'previewSound' | 'auditionSound',
      id: TrackId,
      config: SoundConfig,
    ) => {
      void playback.current
        ?.send({ type, trackId: id, sound: config.tracks[id] })
        .then((outcome) => {
          if (outcome.status === 'failed') setError(outcome.failure.message);
        });
    },
    [playback],
  );
  const undo = useCallback(() => {
    if (!draft || savingRef.current) return;
    if (playback.current) restoreSoundPreview(playback.current, draft);
    setDraft(undefined);
    setError('');
  }, [draft, playback]);
  const confirmLeave = useCallback(() => {
    if (savingRef.current) return false;
    if (!draft) return true;
    if (
      !window.confirm(
        'Discard the unsaved sound draft? Save it as a candidate first to keep it.',
      )
    )
      return false;
    undo();
    return true;
  }, [draft, undo]);

  const change = (patch: TrackSoundPatch) => {
    if (locked) return;
    const next = patchTrackSound(active, trackId, patch);
    setError('');
    setDraft(
      changedSounds(selected.config, next).length
        ? { base: selected, sound: next }
        : undefined,
    );
    audition('previewSound', trackId, next);
  };
  const save = async () => {
    const owner = adapter.current;
    if (!owner || !draft || locked || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = await owner.saveSound(
        draft.base.source,
        changedSounds(draft.base.config, draft.sound),
      );
      if (adapter.current !== owner) return;
      // A failed Candidate load preserves the old source. Release its draft locks first.
      if (playback.current) restoreSoundPreview(playback.current, draft);
      setDraft(undefined);
      const result = await playback.current?.load({
        kind: 'candidate',
        ...saved,
      });
      if (result?.status === 'failed') setError(result.failure.message);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Could not save the sound draft.',
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return {
    confirmLeave,
    sounds: active,
    dirty: !!draft,
    saving,
    changes:
      current.value && staged.value
        ? describeChanges(current.value.config, staged.value.config)
        : [],
    notice:
      error ||
      (candidate?.error?.message ?? '') ||
      current.error ||
      staged.error ||
      (stale && !saving
        ? 'The source changed. Undo this draft and review the latest version.'
        : !editingCandidate && ref
          ? 'Select Candidate to edit its sound.'
          : ''),
    controls: {
      sound,
      disabled: locked,
      stale,
      editingCandidate,
      saving,
      dirty: !!draft,
      onChange: change,
      onResetDraft: undo,
      onAudition: () => {
        audition('auditionSound', trackId, active);
      },
      onSave: () => {
        void save();
      },
    },
  };
}
