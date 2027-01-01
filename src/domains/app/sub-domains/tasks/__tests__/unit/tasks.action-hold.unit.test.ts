import { describe, expect, it, vi } from 'vitest';
import type {
  TaskActionTarget,
  TasksRepository,
} from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import { createTasksRules } from '@/domains/app/sub-domains/tasks/tasks.rules.js';

vi.mock('@/domains/app/base-record.repository.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/domains/app/base-record.repository.js')>()),
  // The caller's membership, and the new owner's — one read each.
  findMembershipIdOfUser: vi.fn(async () => 5),
  resolveRecordIds: vi.fn(async () => new Map([['mem_new', 9]])),
}));

const READ: TaskActionTarget = {
  taskId: 40,
  ownerMembershipId: 7,
  leadId: 30,
  leadOwnerMembershipId: 3,
};

/** A repository that records every query the hold makes; the task's owners after the lock as told. */
function fakeRepository(afterLock: Partial<TaskActionTarget> = {}) {
  const calls: string[] = [];
  const held: number[][] = [];
  const repository = {
    findActionTarget: async () => {
      calls.push('read the task and its lead');
      return READ;
    },
    lockMembershipsForShare: async ({ membershipIds }: { membershipIds: number[] }) => {
      calls.push('hold the members');
      held.push([...membershipIds].sort((first, second) => first - second));
      return membershipIds;
    },
    holdAppointmentOf: async () => {
      calls.push('hold the visit');
    },
    lockActionTarget: async () => {
      calls.push('lock the lead, then the task');
      return { ...READ, ...afterLock };
    },
  } as unknown as TasksRepository;
  return { repository, calls, held };
}

const hold = (repository: TasksRepository) =>
  createTasksRules(repository).holdBeforeAction?.({
    organizationId: 1,
    publicId: 'task_aaaaaaaaaaaaaaaaaaaaa',
    action: 'reassign',
    body: { owner_membership_id: 'mem_new' },
    userId: 11,
  });

/**
 * S3b review: a task action holds its members in one statement, then the visit, the lead and the
 * task — a fixed number of queries whatever the members — and refuses, retryably, when an owner
 * changed to someone it does not hold.
 */
describe('tasks rules — the hold before an action', () => {
  it('reads the task once, holds every member in one statement, then the visit, the lead and the task', async () => {
    const { repository, calls, held } = fakeRepository();
    await hold(repository);
    expect(calls).toEqual([
      'read the task and its lead',
      'hold the members',
      'hold the visit',
      'lock the lead, then the task',
    ]);
    // The caller, the new owner, the task's owner and the lead's owner.
    expect(held).toEqual([[3, 5, 7, 9]]);
  });

  it.each([
    ['the task', { ownerMembershipId: 8 }],
    ['the lead', { leadOwnerMembershipId: 8 }],
  ])(
    '%s given to a member it does not hold: a retryable 409 record_changed',
    async (_name, moved) => {
      const { repository } = fakeRepository(moved);
      await expect(hold(repository)).rejects.toMatchObject({ reason: 'record_changed' });
    },
  );

  it('an owner it holds, or none, passes', async () => {
    const { repository } = fakeRepository({ ownerMembershipId: null, leadOwnerMembershipId: 9 });
    await expect(hold(repository)).resolves.toBeUndefined();
  });
});
