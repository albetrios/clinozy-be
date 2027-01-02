import { describe, expect, it } from 'vitest';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import type { TasksRepository } from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import { createTasksRules } from '@/domains/app/sub-domains/tasks/tasks.rules.js';

/** A repository that records the owner check's calls and answers as told. */
function fakeRepository(answers: { canOwn: boolean; canWork: boolean }) {
  const calls: string[] = [];
  const repository = {
    memberCanOwnTask: async (options: { forShare?: boolean }) => {
      calls.push(options.forShare === true ? 'lock and check' : 'check');
      return answers.canOwn;
    },
    membershipHolds: async () => {
      calls.push('holds task:read');
      return answers.canWork;
    },
  } as unknown as TasksRepository;
  return { repository, calls };
}

const context = { organizationId: 1, userId: 1 } as unknown as BaseRecordWriteContext;

/** The message a create with an owner is refused with, or `accepted`. */
async function createWith(repository: TasksRepository): Promise<string> {
  try {
    await createTasksRules(repository).prepareCreate?.(
      { owner_membership_id: 7, branch_id: 3 },
      context,
      {},
    );
    return 'accepted';
  } catch (error) {
    return JSON.stringify(error);
  }
}

/**
 * The one owner check (S1 review): the member's row is held `FOR SHARE` before anything about them
 * is read, so a pause or a role change that lands at that moment is read as it is — a member paused
 * then is refused as one who cannot work tasks, not as one who cannot see the branch.
 */
describe('tasks rules — the owner check takes its lock first', () => {
  it('holds the member’s row before it reads whether they hold task:read', async () => {
    const { repository, calls } = fakeRepository({ canOwn: true, canWork: true });
    expect(await createWith(repository)).toBe('accepted');
    expect(calls[0]).toBe('lock and check');
    expect(calls).not.toContain('holds task:read');
  });

  it('a member who can no longer work tasks is refused with taskOwnerCannotWork', async () => {
    const { repository, calls } = fakeRepository({ canOwn: false, canWork: false });
    const refusal = await createWith(repository);
    expect(calls).toEqual(['lock and check', 'holds task:read']);
    expect(refusal).toContain('taskOwnerCannotWork');
    expect(refusal).not.toContain('taskOwnerCannotSeeBranch');
  });

  it('a member who works tasks but not in the branch is refused with taskOwnerCannotSeeBranch', async () => {
    const { repository } = fakeRepository({ canOwn: false, canWork: true });
    expect(await createWith(repository)).toContain('taskOwnerCannotSeeBranch');
  });
});
