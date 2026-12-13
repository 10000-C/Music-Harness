interface BuildingStageProps {
  readonly actionLabel: string | null;
  readonly hasLiveDraft: boolean;
  readonly viewingLiveDraft: boolean;
  readonly onViewCurrent: () => void;
  readonly onViewLiveDraft: () => void;
}

export const BuildingStage = ({
  actionLabel,
  hasLiveDraft,
  viewingLiveDraft,
  onViewCurrent,
  onViewLiveDraft,
}: BuildingStageProps) => (
  <section
    className="candidate-stage building-stage"
    aria-labelledby="building-stage-title"
  >
    <span className="candidate-stage__glow" aria-hidden="true" />
    <div className="candidate-stage__summary">
      <small className="building-stage__eyebrow">
        <span className="building-stage__pulse" aria-hidden="true" />
        Building variation · live progress
      </small>
      <h2 id="building-stage-title">
        {actionLabel ?? 'Preparing arrangement edits…'}
      </h2>
      <p>
        {hasLiveDraft
          ? 'Previewing incoming MIDI edits live. Audio stays on Current until validation completes.'
          : 'MUSE Agent is working on your arrangement. Tracks will update live as each section is written.'}
      </p>
    </div>
    {hasLiveDraft && (
      <div
        className="candidate-stage__listen tactile-toggle"
        role="group"
        aria-label="Live draft preview"
      >
        <div
          className="tactile-toggle__indicator"
          data-active={viewingLiveDraft ? 'candidate' : 'current'}
          aria-hidden="true"
        />
        <button
          type="button"
          aria-pressed={!viewingLiveDraft}
          onClick={onViewCurrent}
        >
          Current
        </button>
        <button
          type="button"
          aria-pressed={viewingLiveDraft}
          onClick={onViewLiveDraft}
        >
          Live Draft
        </button>
      </div>
    )}
  </section>
);
