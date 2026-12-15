import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { FileAudioIcon } from '@phosphor-icons/react/dist/csr/FileAudio';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { FilePdfIcon } from '@phosphor-icons/react/dist/csr/FilePdf';
import { MusicNotesIcon } from '@phosphor-icons/react/dist/csr/MusicNotes';
import { LockKeyIcon } from '@phosphor-icons/react/dist/csr/LockKey';
import {
  exportCurrentFormatLabel,
  exportCurrentSuggestedName,
  getExportCurrentReadiness,
  type ExportCurrentFormat,
} from './export-current-model.js';

export type ExportDeliveryState =
  'preparing' | 'exporting' | 'completed' | 'failed' | 'cancelled';

interface ExportCurrentViewProps {
  readonly projectName: string;
  readonly currentRevision: string | null;
  readonly currentReady: boolean;
  readonly playbackInputReady: boolean;
  readonly selectedPaths: Readonly<
    Partial<Record<ExportCurrentFormat, string>>
  >;
  readonly exportStates?: Readonly<
    Partial<Record<ExportCurrentFormat, ExportDeliveryState>>
  >;
  readonly exportErrors?: Readonly<
    Partial<Record<ExportCurrentFormat, string>>
  >;
  readonly wavProgress?: number;
  readonly onCancelWav?: () => void;
  readonly onChoosePath: (format: ExportCurrentFormat) => void;
  readonly onStartExport?: (format: ExportCurrentFormat) => void;
}

const FORMATS: readonly {
  readonly format: ExportCurrentFormat;
  readonly title: string;
  readonly detail: string;
  readonly icon: typeof FileAudioIcon;
}[] = [
  {
    format: 'midi',
    title: 'Standard MIDI',
    detail: 'Six-track MIDI with tempo and meter preserved.',
    icon: FileTextIcon,
  },
  {
    format: 'wav',
    title: 'Full mix WAV',
    detail: 'A finished offline render with its tail intact.',
    icon: FileAudioIcon,
  },
  {
    format: 'pdf',
    title: 'Sheet music PDF',
    detail: 'Print the full six-part score on A4 pages.',
    icon: FilePdfIcon,
  },
  {
    format: 'musicxml',
    title: 'MusicXML score',
    detail: 'Edit all six parts in MuseScore or another notation app.',
    icon: MusicNotesIcon,
  },
];

export const ExportCurrentView = ({
  projectName,
  currentRevision,
  currentReady,
  playbackInputReady,
  selectedPaths,
  exportStates = {},
  exportErrors = {},
  wavProgress = 0,
  onCancelWav,
  onChoosePath,
  onStartExport,
}: ExportCurrentViewProps) => {
  const readiness = getExportCurrentReadiness({
    currentReady,
    playbackInputReady,
  });
  const sourceLabel = currentRevision
    ? `Current ${currentRevision.slice(0, 8)}`
    : 'Current unavailable';
  const inputDescription = !currentReady
    ? 'Open a saved Current to prepare export inputs.'
    : !playbackInputReady
      ? 'Current is saved, but its playback input is still preparing.'
      : 'Export is ready. Choose a destination to save your arrangement.';

  return (
    <section className="export-current" aria-labelledby="export-current-title">
      <div className="export-current__intro">
        <span className="utility-view__eyebrow">Delivery</span>
        <h1 id="export-current-title">Export Current</h1>
        <p>
          Choose a format for the saved arrangement. Candidate work is never
          included in a formal export.
        </p>
      </div>

      <div className="export-current__source" aria-label="Export source">
        <div>
          <span className="export-current__source-label">Source</span>
          <strong>{sourceLabel}</strong>
        </div>
        <span
          className="export-current__source-status"
          data-state={currentReady ? 'ready' : 'unavailable'}
        >
          <CheckCircleIcon size={15} weight="fill" aria-hidden="true" />
          {currentReady ? 'Current only' : 'Waiting for Current'}
        </span>
      </div>

      <div
        className="export-current__notice"
        data-state={readiness}
        role="status"
      >
        <LockKeyIcon size={17} weight="duotone" aria-hidden="true" />
        <div>
          <strong>
            {readiness === 'preparing'
              ? 'Ready to export saved Current'
              : 'Export is waiting for Current'}
          </strong>
          <p>{inputDescription}</p>
        </div>
      </div>

      <div className="export-current__formats">
        {FORMATS.map(({ format, title, detail, icon: Icon }) => {
          const selectedPath = selectedPaths[format];
          const canChoosePath = currentReady && playbackInputReady;
          const status = exportStates[format];
          const isBusy = status === 'preparing' || status === 'exporting';

          return (
            <article className="export-current__format" key={format}>
              <div className="export-current__format-icon" data-format={format}>
                <Icon size={21} weight="duotone" aria-hidden="true" />
              </div>
              <div className="export-current__format-copy">
                <span>{exportCurrentFormatLabel(format)}</span>
                <h2>{title}</h2>
                <p>{detail}</p>
                {status !== undefined && (
                  <p className={`export-status export-status--${status}`}>
                    Status: {status.charAt(0).toUpperCase() + status.slice(1)}
                    {format === 'wav' && isBusy && ` · ${String(wavProgress)}%`}
                    {status === 'failed' &&
                      exportErrors[format] &&
                      ` · ${exportErrors[format]}`}
                  </p>
                )}
              </div>
              <div className="export-current__actions">
                <button
                  type="button"
                  className="export-current__choose"
                  disabled={!canChoosePath || isBusy}
                  onClick={() => {
                    onChoosePath(format);
                  }}
                >
                  {selectedPath === undefined
                    ? 'Choose destination'
                    : 'Change destination'}
                  <ArrowRightIcon size={15} aria-hidden="true" />
                </button>
                {format === 'wav' && isBusy && onCancelWav ? (
                  <button
                    type="button"
                    className="export-current__choose"
                    onClick={onCancelWav}
                  >
                    Cancel export
                  </button>
                ) : (
                  selectedPath !== undefined &&
                  onStartExport !== undefined && (
                    <button
                      type="button"
                      className="primary-action"
                      disabled={isBusy}
                      onClick={() => {
                        onStartExport(format);
                      }}
                    >
                      Start Export
                    </button>
                  )
                )}
              </div>
              <small className="export-current__path" title={selectedPath}>
                {selectedPath ??
                  `Suggested: ${exportCurrentSuggestedName(projectName, format)}`}
              </small>
            </article>
          );
        })}
      </div>
    </section>
  );
};
