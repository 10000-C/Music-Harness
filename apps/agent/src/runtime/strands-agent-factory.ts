import {
  Agent,
  AfterToolCallEvent,
  BeforeToolCallEvent,
  type AgentResult,
  type AgentStreamEvent,
  type McpClient,
} from '@strands-agents/sdk';
import type {
  AgentSessionId,
  McpRuntimeDescriptor,
  ProjectId,
} from '@agent-music/contracts';

import {
  noopAgentDiagnostics,
  type AgentDiagnostics,
  type DiagnosticExecution,
} from '../diagnostics/index.js';
import { createStrandsMcpClient } from '../mcp/index.js';
import {
  DynamicOpenAiChatModel,
  type DynamicModelDiagnosticOptions,
} from '../model/index.js';
import { createStrandsSession } from '../session/index.js';
import type { AgentModelConfig } from '../settings/index.js';
import { AGENT_SYSTEM_PROMPT } from './agent-system-prompt.js';
import {
  createMusicStyleReferenceTool,
  createMusicStyleSkillsPlugin,
} from './music-style-skills.js';

export interface ActiveModelSettingsPort {
  getActiveModelConfig(): Promise<AgentModelConfig>;
}

export interface RuntimeDescriptorPort {
  read(): Promise<McpRuntimeDescriptor>;
}

interface StrandsAgentRuntimeFactoryDependencies {
  readonly settings: ActiveModelSettingsPort;
  readonly descriptors: RuntimeDescriptorPort;
  readonly storageRoot: string;
  readonly diagnostics?: AgentDiagnostics;
}

export interface StrandsAgentRuntimeOptions {
  readonly repairMode?: boolean;
  readonly instructions?: string;
  readonly diagnosticContext?: DiagnosticExecution;
}

const toolInput = (input: unknown): unknown =>
  typeof input === 'string' ? input : (input ?? null);

const diagnosticsPlugin = (
  diagnostics: AgentDiagnostics,
  context: DiagnosticExecution,
): {
  readonly name: string;
  initAgent(agent: Agent): void;
} => ({
  name: 'agent-eval-diagnostics',
  initAgent: (agent) => {
    agent.addHook(BeforeToolCallEvent, (event) => {
      diagnostics.record({
        type: 'tool.call.started',
        context,
        toolUseId: event.toolUse.toolUseId,
        toolName: event.toolUse.name,
        input: toolInput(event.toolUse.input),
      });
    });
    agent.addHook(AfterToolCallEvent, (event) => {
      diagnostics.record({
        type: 'tool.call.ended',
        context,
        toolUseId: event.toolUse.toolUseId,
        toolName: event.toolUse.name,
        status: event.result.status,
        result: toolInput(event.result.content),
        ...(event.error === undefined ? {} : { error: event.error.message }),
      });
    });
  },
});

export interface StrandsAgentRuntime {
  readonly agent: Agent;
  readonly mcpClient: McpClient;
  stream(
    text: string | undefined,
    signal: AbortSignal,
  ): AsyncGenerator<AgentStreamEvent, AgentResult, undefined>;
  dispose(): Promise<void>;
}

export class StrandsAgentRuntimeFactory {
  public constructor(
    private readonly dependencies: StrandsAgentRuntimeFactoryDependencies,
  ) {}

  public async create(
    projectId: ProjectId,
    sessionId: AgentSessionId,
    options: StrandsAgentRuntimeOptions = {},
  ): Promise<StrandsAgentRuntime> {
    const [modelConfig, descriptor] = await Promise.all([
      this.dependencies.settings.getActiveModelConfig(),
      this.dependencies.descriptors.read(),
    ]);
    const session = createStrandsSession(
      sessionId,
      this.dependencies.storageRoot,
    );
    const mcpClient = createStrandsMcpClient(descriptor, options);
    const musicStyleSkills = createMusicStyleSkillsPlugin();
    const musicStyleReference = createMusicStyleReferenceTool();
    const diagnostics = this.dependencies.diagnostics ?? noopAgentDiagnostics;
    const diagnosticOptions: DynamicModelDiagnosticOptions | undefined =
      options.diagnosticContext === undefined
        ? undefined
        : {
            diagnostics,
            context: options.diagnosticContext,
          };
    const agent = new Agent({
      model: new DynamicOpenAiChatModel(
        modelConfig,
        this.dependencies.settings,
        diagnosticOptions,
      ),
      tools: [mcpClient, musicStyleReference],
      plugins: [
        musicStyleSkills,
        ...(diagnosticOptions === undefined
          ? []
          : [diagnosticsPlugin(diagnostics, diagnosticOptions.context)]),
      ],
      systemPrompt:
        options.instructions === undefined
          ? AGENT_SYSTEM_PROMPT
          : `${AGENT_SYSTEM_PROMPT}\n${options.instructions}`,
      sessionManager: session.sessionManager,
      storage: session.storage,
      contextManager: 'auto',
      toolExecutor: 'sequential',
      printer: false,
    });

    return {
      agent,
      mcpClient,
      stream: (text, signal) =>
        agent.stream(text ?? [], { cancelSignal: signal }),
      dispose: async () => {
        await mcpClient.disconnect();
      },
    };
  }
}
