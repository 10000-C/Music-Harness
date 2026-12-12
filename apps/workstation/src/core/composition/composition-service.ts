import type { SoundConfig, TaskScope } from '@agent-music/contracts';

import {
  canonicalizeExternalAbc,
  createInitialCanonicalAbc,
} from './canonical-abc.js';
import {
  compileComposition,
  type CompositionCompilation,
} from './composition-pipeline.js';
import {
  resizeComposition,
  type CompositionResizeResult,
} from './composition-resize.js';
import type { ValidationReport } from './composition-types.js';
import { CompositionValidationError } from './composition-validation-error.js';
import {
  updateMusicalProperties,
  type MusicalPropertiesUpdate,
  type MusicalPropertiesUpdateResult,
} from './musical-properties.js';
import { validateFinalMeterConsistency } from './meter-consistency.js';
import {
  getScopedComposition,
  type ScopedComposition,
} from './scope-mapping.js';
import {
  replaceScopedMusic,
  type ScopedReplacementResult,
  type TrackReplacement,
} from './scoped-replacement.js';

export interface CanonicalizationResult {
  readonly canonicalAbc: string;
  readonly changed: boolean;
}

export class CompositionPipeline {
  public createInitialComposition(): string {
    return createInitialCanonicalAbc();
  }

  public canonicalizeExternalInput(source: string): CanonicalizationResult {
    const canonicalAbc = canonicalizeExternalAbc(source);
    return { canonicalAbc, changed: source !== canonicalAbc };
  }

  public compileCanonical(
    source: string,
    soundConfig?: SoundConfig,
  ): CompositionCompilation {
    return compileComposition(source, soundConfig);
  }

  public compileFinalCanonical(
    source: string,
    soundConfig?: SoundConfig,
  ): CompositionCompilation {
    const compilation = this.compileCanonical(source, soundConfig);
    const validation = this.validateFinalMeterConsistency(source);
    const issue = validation.issues[0];
    if (!validation.valid && issue !== undefined) {
      throw new CompositionValidationError(issue);
    }
    return compilation;
  }

  public validateCanonical(source: string): ValidationReport {
    try {
      return this.compileCanonical(source).validationReport;
    } catch (error) {
      if (error instanceof CompositionValidationError) {
        return error.report;
      }
      throw error;
    }
  }

  public validateFinalMeterConsistency(source: string): ValidationReport {
    return validateFinalMeterConsistency(source);
  }

  public getScopedComposition(
    compilation: CompositionCompilation,
    scope: TaskScope,
  ): ScopedComposition {
    return getScopedComposition(compilation, scope);
  }

  public replaceScopedMusic(
    compilation: CompositionCompilation,
    scope: TaskScope,
    replacements: readonly TrackReplacement[],
  ): ScopedReplacementResult {
    return replaceScopedMusic(compilation, scope, replacements);
  }

  public resizeComposition(
    compilation: CompositionCompilation,
    scope: TaskScope,
    targetMeasureCount: number,
  ): CompositionResizeResult {
    return resizeComposition(compilation, scope, targetMeasureCount);
  }

  public updateMusicalProperties(
    compilation: CompositionCompilation,
    scope: TaskScope,
    update: MusicalPropertiesUpdate,
  ): MusicalPropertiesUpdateResult {
    return updateMusicalProperties(compilation, scope, update);
  }
}
