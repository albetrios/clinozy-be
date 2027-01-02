import { describe, expect, it, vi } from 'vitest';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import {
  FAILED_LAST_MESSAGE,
  taskRuleSources,
} from '@/domains/app/sub-domains/tasks/task-rule-conditions.repository.js';
import type { TasksRepository } from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import { createTasksRules } from '@/domains/app/sub-domains/tasks/tasks.rules.js';

const ORGANIZATION_ID = 3;
const TASK_IDS = new Map([
  ['task_failed', 11],
  ['task_sent', 12],
  ['task_confirm', 13],
]);

vi.mock('@/domains/app/base-record.repository.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveRecordIds: vi.fn(async () => TASK_IDS),
}));

vi.mock('@/domains/app/sub-domains/contacts/contacts.repository.js', () => ({
  ContactsRepository: class {
    findSummaries = async () => [];
  },
}));

/** A page of tasks through the rules' `decorate`; answers the repository it read. */
async function decorated(outputs: Record<string, unknown>[]) {
  const findFailedMessageIds = vi.fn(async () => new Map([[11, 'act_latest']]));
  const repository = { findOwnerChanges: async () => new Map(), findFailedMessageIds };
  await createTasksRules(repository as unknown as TasksRepository).decorate?.(outputs, {
    organizationId: ORGANIZATION_ID,
  } as unknown as BaseRecordWriteContext);
  return { findFailedMessageIds };
}

/**
 * Bug 104: the server names the message a `failed_message` task is about — one read for a page, the
 * failed-message tasks only, and by the very SQL the rule opens and closes the task with.
 */
describe('tasks — failed_message_id', () => {
  it('one read for the page: the message, or null when none qualifies and on another rule', async () => {
    const outputs = [
      { id: 'task_failed', rule_key: 'failed_message', why: null, contact: null },
      { id: 'task_sent', rule_key: 'failed_message', why: null, contact: null },
      { id: 'task_confirm', rule_key: 'confirm', why: null, contact: null },
    ];
    const { findFailedMessageIds } = await decorated(outputs);
    expect(outputs.map((output) => (output as Record<string, unknown>).failed_message_id)).toEqual([
      'act_latest',
      null,
      null,
    ]);
    expect(findFailedMessageIds.mock.calls).toEqual([
      [{ organizationId: ORGANIZATION_ID, taskIds: [11, 12] }],
    ]);
  });

  it('the rule and the id share one definition', () => {
    const source = taskRuleSources({ organizationId: ORGANIZATION_ID, timeZone: 'Etc/UTC' }).find(
      (candidate) => candidate.rule === 'failed_message',
    );
    expect(source?.from).toBe(FAILED_LAST_MESSAGE.from);
    expect(source?.qualifies).toBe(FAILED_LAST_MESSAGE.qualifies);
  });
});
