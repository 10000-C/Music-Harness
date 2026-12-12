# Production-interface Agent evaluation

The runner launches the normal Electron build with an isolated home. Commands and observable results go through `window.agentMusic`, preload, Main, the production supervisor, the Agent child process and the Core utility process. Agent tool calls still use production HTTP MCP. The runner does not construct AgentService/Core or replace production approvals.

This covers the production interface, not React controls, text rendering, focus, accessibility or audio playback. The application currently auto-approves generation plans and scope extensions. There is no eval-specific approval policy.

## Run

From the repository root:

```sh
pnpm --filter @agent-music/workstation build
pnpm --filter @agent-music/eval eval run --suite suites/smoke --runs .runs --experiment desktop-smoke-01 --variant variants/scripted.json
```

Every trial opens a desktop window, uses an isolated project and session, and closes the application afterwards. Use a new experiment ID for every run. Existing experiments are not overwritten. Runs are local and ignored by Git.

The scripted variant supplies a local streaming Responses API endpoint behind the pinned Codex CLI. It tests transport and lifecycle behavior, not model intelligence or musical quality. Production Agent/Core processes, MCP and preload/IPC are real.

For an actual model, create a variant without a key:

```json
{
  "id": "my-model-baseline",
  "endpoint": "https://your-provider.example/v1",
  "model": "your-model-id",
  "apiKeyEnv": "MUSIC_EVAL_API_KEY",
  "maxRepairAttempts": 2
}
```

Set the named environment variable in the invoking process. Never commit a key or put `apiKey` in the variant. The runner configures the model using the production settings API. That API currently fixes repair attempts at 2; other values are rejected rather than silently ignored. Actual provider runs send task text and tool context to that provider and incur its charges.

Add `--case generation-one-bar` to select a case, or `--trials 3` for independent repetitions. Each trial has its own desktop instance. A multi-turn case retains one production session and Candidate within that trial.

## Evidence and scoring

Each trial stores a v2 manifest, production Agent diagnostic records, events received through preload, per-turn before/after music facts and Candidate MIDI. The manifest includes desktop/Core/Agent process IDs and selected built-file hashes. A terminal event alone is insufficient; the runner also checks the production execution-state endpoint for idle settlement.

Graders inspect production snapshots rather than rebuilding a second execution environment. They check Ready outcomes, Current integrity, scope preservation, required music changes, protected tracks, tempo/meter, rollback and Candidate event propagation. Missing IPC evidence is unknown or failure, never success. Cancelled model requests can omit usage; task success and cost completeness are separate.

The CLI reports turns rather than individual model requests. `maxCodexTurns` (formerly `maxModelCalls`) and `maxToolCalls` are observed cancellation thresholds, not hard provider request limits. Wall time includes all conversation turns after session setup. In-flight calls can overshoot thresholds. Shutdown errors are recorded separately; forced cleanup is not called a normal exit.

The experiment report uses `tokensPerSuccess`, not monetary cost. It is null when usage is incomplete. Prices, statistical confidence intervals, subjective music judging and adaptive simulated users are not implemented.

## Tests

```sh
pnpm --filter @agent-music/eval test
pnpm --filter @agent-music/eval test:desktop
```

The second command builds and opens real Electron windows. It exercises project/settings IPC, generation, cancellation, tool errors, budget cancellation, and session continuity. No external model credentials are required.

## Langfuse boundary

Langfuse can be an optional trace and evaluation backend. It does not replace this production-interface driver or the music-specific outcome checks. The intended mapping is production session to Langfuse session, execution to trace, model/tool call to observation, and grader output to score. Do not execute a second Agent inside a Langfuse experiment task; call this same production driver.

Langfuse observability and score export are the next implementation phase, before expanding the real-model baseline and long-conversation evaluations. The [evaluation development plan](../../docs/architecture/agent-evaluation-design.md) defines the implementation units and acceptance tests.

No Langfuse export is implemented or enabled yet. This phase verifies the locked TypeScript SDK, establishes session and execution identities, adds an opt-in production exporter, and attaches local grader scores. Export is disabled by default. Content upload requires explicit permission. Local evaluation must continue when Langfuse is unavailable.

Current diagnostics are local JSONL rather than complete distributed OpenTelemetry spans. Agent traces and production bridge evidence must be linked without inventing cross-process parent spans. Full distributed tracing, dataset migration, prompt management, audio uploads, and LLM judges are not prerequisites for the initial integration. Use `codex.turn.started` and `codex.turn.ended` for thread identity and reported turn usage.
