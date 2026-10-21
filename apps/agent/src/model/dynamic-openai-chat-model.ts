import {
  Model,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
} from '@strands-agents/sdk';
import type {
  OpenAIModel,
  OpenAIModelConfig,
} from '@strands-agents/sdk/models/openai';

import type { AgentModelConfig } from '../settings/index.js';
import {
  noopAgentDiagnostics,
  type AgentDiagnostics,
  type DiagnosticExecution,
  type ReportedUsage,
} from '../diagnostics/index.js';
import { createOpenAiChatModel } from './openai-chat-model.js';

export interface DynamicModelSettingsPort {
  getActiveModelConfig(): Promise<AgentModelConfig>;
}

export interface DynamicModelDiagnosticOptions {
  readonly diagnostics?: AgentDiagnostics;
  readonly context: DiagnosticExecution;
  readonly now?: () => number;
  readonly createCallId?: () => string;
}

let modelCallCounter = 0;

export class DynamicOpenAiChatModel extends Model<OpenAIModelConfig> {
  private delegate: OpenAIModel;
  private configurationId: string;
  private readonly diagnostics: AgentDiagnostics;
  private readonly now: () => number;
  private readonly createCallId: () => string;

  public constructor(
    initialConfig: AgentModelConfig,
    private readonly settings: DynamicModelSettingsPort,
    private readonly diagnosticOptions?: DynamicModelDiagnosticOptions,
  ) {
    super();
    this.delegate = createOpenAiChatModel(initialConfig);
    this.configurationId = initialConfig.id;
    this.diagnostics = diagnosticOptions?.diagnostics ?? noopAgentDiagnostics;
    this.now = diagnosticOptions?.now ?? (() => Date.now());
    this.createCallId =
      diagnosticOptions?.createCallId ??
      (() => {
        modelCallCounter += 1;
        return `model-call-${String(modelCallCounter)}`;
      });
  }

  public get activeConfigurationId(): string {
    return this.configurationId;
  }

  public updateConfig(modelConfig: OpenAIModelConfig): void {
    this.delegate.updateConfig(modelConfig);
  }

  public getConfig(): OpenAIModelConfig {
    return this.delegate.getConfig();
  }

  public async *stream(
    messages: Message[],
    options?: StreamOptions,
  ): AsyncIterable<ModelStreamEvent> {
    const config = await this.settings.getActiveModelConfig();
    this.delegate = createOpenAiChatModel(config);
    this.configurationId = config.id;

    const context = this.diagnosticOptions?.context;
    if (context === undefined) {
      yield* this.delegate.stream(messages, options);
      return;
    }

    const callId = this.createCallId();
    const startedAt = this.now();
    let usage: ReportedUsage | undefined;
    let status: 'success' | 'error' | 'aborted' = 'success';
    let failure: string | undefined;
    this.diagnostics.record({
      type: 'model.call.started',
      context,
      callId,
      configurationId: config.id,
      model: config.model,
    });
    try {
      for await (const event of this.delegate.stream(messages, options)) {
        if (event.type === 'modelMetadataEvent' && event.usage !== undefined) {
          usage = toReportedUsage(event.usage);
        }
        yield event;
      }
      if (options?.cancelSignal?.aborted === true) {
        status = 'aborted';
      }
    } catch (error) {
      status = options?.cancelSignal?.aborted === true ? 'aborted' : 'error';
      failure = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.diagnostics.record({
        type: 'model.call.ended',
        context,
        callId,
        status,
        latencyMs: this.now() - startedAt,
        ...(usage === undefined ? {} : { usage }),
        ...(failure === undefined ? {} : { error: failure }),
      });
    }
  }
}

const toReportedUsage = (usage: {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
}): ReportedUsage => ({
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  totalTokens: usage.totalTokens,
  ...(usage.cacheReadInputTokens === undefined
    ? {}
    : { cacheReadInputTokens: usage.cacheReadInputTokens }),
  ...(usage.cacheWriteInputTokens === undefined
    ? {}
    : { cacheWriteInputTokens: usage.cacheWriteInputTokens }),
});
