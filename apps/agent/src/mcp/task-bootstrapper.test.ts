import type { OperationId, ProjectId, TaskId } from '@agent-music/contracts';
import { describe, expect, it } from 'vitest';

import { TaskBootstrapper } from './task-bootstrapper.js';

const projectId = '11111111-1111-4111-8111-111111111111' as ProjectId;
const taskId = '22222222-2222-4222-8222-222222222222' as TaskId;
const operationId = '33333333-3333-4333-8333-333333333333' as OperationId;

describe('TaskBootstrapper cancellation', () => {
  it('rejects an aborted bootstrap before reading the runtime descriptor', async () => {
    const reason = new Error('Invocation cancelled');
    const bootstrapper = new TaskBootstrapper({
      read: () => Promise.reject(new Error('Unexpected descriptor read')),
    });

    await expect(
      bootstrapper.getTaskContext(projectId, taskId, AbortSignal.abort(reason)),
    ).rejects.toBe(reason);
  });

  it('does not start a business cancellation if aborted during discovery', async () => {
    const controller = new AbortController();
    const reason = new Error('Discovery cancelled');
    const bootstrapper = new TaskBootstrapper({
      read: () => {
        controller.abort(reason);
        return Promise.resolve({
          endpoint: 'not-a-url',
          instanceToken: 'test-instance-token',
          pid: 1234,
        });
      },
    });

    await expect(
      bootstrapper.cancelOperation(projectId, operationId, controller.signal),
    ).rejects.toBe(reason);
  });
});
