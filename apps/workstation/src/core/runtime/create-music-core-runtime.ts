import { randomUUID } from 'node:crypto';

import { CompositionPipeline } from '../composition/index.js';
import {
  CandidateCleanupManager,
  CandidateGitRepository,
  CandidatePlaybackReader,
  CandidateTransaction,
} from '../candidate/index.js';
import {
  MusicCoreMcpHttpServer,
  type MusicCoreControlPort,
} from '../mcp/music-core-mcp-server.js';
import {
  MusicCoreToolHost,
  type GenerationPlanConfirmationPort,
  type ScopeExtensionConfirmationPort,
} from '../mcp/music-core-tool-host.js';
import { CurrentPlaybackReader } from '../project/current-playback-reader.js';
import { ProjectFoundation } from '../project/project-foundation.js';

export interface MusicCoreRuntimeOptions {
  readonly runtimeDirectory: string;
  readonly generationPlanConfirmation: GenerationPlanConfirmationPort;
  readonly scopeExtensionConfirmation: ScopeExtensionConfirmationPort;
  readonly createToken?: () => string;
}

/**
 * Host-side assembly of the Music Core domain. Every entry point (desktop Core,
 * the development MCP CLI, and the eval worker) constructs the same domain
 * objects here; only process wiring differs.
 */
export class MusicCoreRuntime {
  public readonly project = new ProjectFoundation();
  public readonly composition = new CompositionPipeline();
  public readonly candidates: CandidateTransaction;
  public readonly toolHost: MusicCoreToolHost;
  public readonly mcpServer: MusicCoreMcpHttpServer;
  public readonly currentPlayback: CurrentPlaybackReader;
  public readonly candidatePlayback: CandidatePlaybackReader;

  private started = false;
  private closed = false;

  public constructor(private readonly options: MusicCoreRuntimeOptions) {
    const repository = new CandidateGitRepository();
    this.candidates = new CandidateTransaction({
      project: this.project,
      composition: this.composition,
      repository,
      cleanup: new CandidateCleanupManager(repository),
      createId: () => randomUUID(),
      now: () => new Date().toISOString(),
    });
    this.currentPlayback = new CurrentPlaybackReader(this.project);
    this.candidatePlayback = new CandidatePlaybackReader(this.candidates);
    this.toolHost = new MusicCoreToolHost({
      agent: this.candidates,
      control: this.candidates,
      generationPlanConfirmation: options.generationPlanConfirmation,
      scopeExtensionConfirmation: options.scopeExtensionConfirmation,
    });
    this.mcpServer = new MusicCoreMcpHttpServer({
      resolveProjectId: () => this.project.getProjectId(),
      runtimeDirectory: options.runtimeDirectory,
      toolHost: this.toolHost,
      control: this.candidates,
      ...(options.createToken === undefined
        ? {}
        : { createToken: options.createToken }),
    });
  }

  public async start(): Promise<
    Awaited<ReturnType<MusicCoreMcpHttpServer['start']>>
  > {
    if (this.started) {
      throw new Error('Music Core runtime is already started');
    }
    this.started = true;
    return this.mcpServer.start();
  }

  public get controls(): MusicCoreControlPort {
    return this.candidates;
  }

  /**
   * Stops the transport and releases the Project lock. A still-active Task is
   * deliberately left untouched: the caller decides whether rollback happened,
   * so a silent cancel here cannot hide an unfinished Agent run.
   */
  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const errors: unknown[] = [];
    try {
      await this.mcpServer.stop();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.project.closeProject();
    } catch (error) {
      errors.push(error);
    }
    this.started = false;
    if (errors.length === 1) {
      throw errors[0] instanceof Error
        ? errors[0]
        : new Error('Music Core runtime cleanup failed', {
            cause: errors[0],
          });
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, 'Music Core runtime cleanup failed');
    }
  }
}
