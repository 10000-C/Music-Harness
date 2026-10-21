import type {
  ConfirmationDecision,
  GenerationPlanConfirmationPort,
  ScopeExtensionConfirmationPort,
} from '@agent-music/workstation/core-runtime';

export interface ConfirmationRule {
  readonly kind: 'generationPlan' | 'scopeExtension';
  readonly decision: ConfirmationDecision;
  readonly times: number;
}

export interface ConfirmationObservation {
  readonly kind: 'generationPlan' | 'scopeExtension';
  readonly operationId: string;
  readonly decision: ConfirmationDecision;
}

/**
 * Deterministic user behind the real Core confirmation ports. Rules are
 * consumed per request; an unmatched request is rejected and recorded so a
 * script cannot silently approve more than it declared.
 */
export class ScriptedUser {
  private readonly remaining: number[];
  private readonly observations: ConfirmationObservation[] = [];
  readonly generationPlan: GenerationPlanConfirmationPort = {
    request: (input) =>
      Promise.resolve(this.decide('generationPlan', String(input.operationId))),
  };
  readonly scopeExtension: ScopeExtensionConfirmationPort = {
    request: (input) =>
      Promise.resolve(this.decide('scopeExtension', String(input.operationId))),
  };

  public constructor(private readonly rules: readonly ConfirmationRule[]) {
    this.remaining = rules.map((rule) => rule.times);
  }

  public getObservations(): readonly ConfirmationObservation[] {
    return this.observations;
  }

  private decide(
    kind: 'generationPlan' | 'scopeExtension',
    operationId: string,
  ): ConfirmationDecision {
    for (let index = 0; index < this.rules.length; index += 1) {
      const rule = this.rules[index];
      if (rule?.kind !== kind || (this.remaining[index] ?? 0) <= 0) {
        continue;
      }
      this.remaining[index] = (this.remaining[index] ?? 0) - 1;
      this.observations.push({ kind, operationId, decision: rule.decision });
      return rule.decision;
    }
    this.observations.push({ kind, operationId, decision: 'rejected' });
    return 'rejected';
  }
}
