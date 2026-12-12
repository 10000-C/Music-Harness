import {
  canonicalizeExternalAbc,
  compileComposition,
} from '../composition/index.js';
import type { CompositionCompilation } from '../composition/index.js';

/**
 * Offline analysis for trusted hosts (evaluation graders). It reuses Core's
 * canonicalization and compilation but performs no I/O and touches no Project.
 */
export const analyzeCanonicalComposition = (
  source: string,
): CompositionCompilation =>
  compileComposition(canonicalizeExternalAbc(source));
