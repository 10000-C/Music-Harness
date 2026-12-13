import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MusicCoreRuntime } from '../runtime/create-music-core-runtime.js';
import { createAutoApproveConfirmation } from './auto-approve-confirmation.js';
import { connectMcpTestClient } from './mcp-sdk-test-client.js';

it('reads skills over authenticated MCP without a project, task or file access tool', async () => {
  const runtimeDirectory = await mkdtemp(join(tmpdir(), 'skill-mcp-'));
  const confirmation = createAutoApproveConfirmation();
  const core = new MusicCoreRuntime({
    runtimeDirectory,
    generationPlanConfirmation: confirmation.generationPlan,
    scopeExtensionConfirmation: confirmation.scopeExtension,
  });
  try {
    const { endpoint, instanceToken } = await core.start();
    const client = await connectMcpTestClient(endpoint, instanceToken);
    try {
      const { tools } = await client.listTools();
      for (const name of ['searchSkills', 'getSkill', 'getSkillReference'])
        expect(
          tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint,
        ).toBe(true);
      const search = await client.callTool({
        name: 'searchSkills',
        arguments: { query: '后摇' },
      });
      const results = search.content[0]?.text ?? '';
      expect(results).toContain('style.post-rock');
      expect(results).not.toContain('## Workflow');
      expect(results).not.toContain('# Post-Rock Style Guide');
      const skillId = 'style.post-rock';
      const workflow = await client.callTool({
        name: 'getSkill',
        arguments: { skillId },
      });
      expect(workflow.content[0]?.text).toContain('## Workflow');
      expect(workflow.content[0]?.text).toContain(
        '"referenceId":"style-guide"',
      );
      expect(workflow.content[0]?.text).not.toContain(
        '# Post-Rock Style Guide',
      );
      for (const args of [
        { name: 'searchSkills', arguments: { query: 'a'.repeat(257) } },
        { name: 'getSkill', arguments: { skillId, path: 'other.md' } },
        { name: 'getSkill', arguments: { skillId: '../../private' } },
        {
          name: 'getSkillReference',
          arguments: { skillId, referenceId: '../SKILL.md' },
        },
        {
          name: 'getSkillReference',
          arguments: { skillId: 'style.unknown', referenceId: 'style-guide' },
        },
      ]) {
        const result = await client.callTool(args);
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).not.toMatch(
          /ENOENT|music-style-skills|CANDIDATE_TRANSACTION_FAILED/,
        );
      }
      const guide = await client.callTool({
        name: 'getSkillReference',
        arguments: { skillId, referenceId: 'style-guide' },
      });
      expect(guide.content[0]?.text).toContain('# Post-Rock Style Guide');
      expect(core.candidates.readState()).toEqual({
        candidate: undefined,
        task: undefined,
      });
    } finally {
      await client.close();
    }
  } finally {
    await core.close();
    await rm(runtimeDirectory, { recursive: true, force: true, maxRetries: 5 });
  }
});
