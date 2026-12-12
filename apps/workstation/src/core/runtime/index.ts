export { MusicCoreRuntime } from './create-music-core-runtime.js';
export type { MusicCoreRuntimeOptions } from './create-music-core-runtime.js';
export { analyzeCanonicalComposition } from './composition-analysis.js';
export type {
  ConfirmationDecision,
  GenerationPlanConfirmationPort,
  ScopeExtensionConfirmationPort,
} from '../mcp/music-core-tool-host.js';
export { CandidateError } from '../candidate/candidate-error.js';
export type {
  CandidateAgentPort,
  CandidateControlPort,
} from '../candidate/candidate-transaction.js';
export type { ScopedComposition } from '../composition/scope-mapping.js';
export type { CompositionCompilation } from '../composition/composition-pipeline.js';
