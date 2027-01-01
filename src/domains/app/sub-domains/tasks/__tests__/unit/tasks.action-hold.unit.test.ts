import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  TaskActionTarget,
  TasksRepository,
} from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import { createTasksRules } from '@/domains/app/sub-domains/tasks/tasks.rules.js';
import { LeadsRepository } from '@/domains/app/sub-domains/leads/leads.repository.js';
import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';

vi.mock('@/domains/app/base-record.repository.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/domains/app/base-record.repository.js')>()),
  // The caller's membership, and the new owner's — one read each.
  findMembershipIdOfUser: vi.fn(async () => 5),
  resolveRecordIds: vi.fn(async () => new Map([['mem_new', 9]])),
}));

const READ: TaskActionTarget = {
  taskId: 40,
  ruleKey: null,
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

const hold = (
  repository: TasksRepository,
  action: { action: string; body: unknown } = {
    action: 'reassign',
    body: { owner_membership_id: 'mem_new' },
  },
) =>
  createTasksRules(repository).holdBeforeAction?.({
    organizationId: 1,
    publicId: 'task_aaaaaaaaaaaaaaaaaaaaa',
    userId: 11,
    ...action,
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

  describe("bug 168 — only the lead's owner changed, and the action is the caller's claim", () => {
    const CLAIM_IT = { action: 'resolve', body: { outcome: 'done' } };
    const inAnHour = () => new Date(Date.now() + 3_600_000);
    const leadNow = (fields: Record<string, unknown>) => {
      vi.spyOn(LeadsRepository.prototype, 'findById').mockResolvedValue({
        id: 30,
        public_id: 'lead_aaaaaaaaaaaaaaaaaaaaa',
        organization_id: 1,
        status: 'follow_up',
        owner_membership_id: 8,
        held_until: inAnHour(),
        ...fields,
      } as unknown as BaseRecordRow);
      vi.spyOn(LeadsRepository.prototype, 'findMemberSummary').mockResolvedValue({
        public_id: 'mem_holder',
        display_name: 'Dev Shah',
      } as never);
    };
    const claimTaskMovedTo = (afterLock: Partial<TaskActionTarget>) =>
      fakeRepository({ ruleKey: 'claim', leadOwnerMembershipId: 8, ...afterLock }).repository;

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['"Claim it" on a lead a colleague now holds', {}, CLAIM_IT],
      ['"Claim it" on a lead closed meanwhile', { status: 'lost' }, CLAIM_IT],
      // The claim, after the action's own checks, answers record_changed (refuseOnly): the hold
      // reads nothing, so its first answer says nothing about the lead (S3d review, finding 1).
      ['"Claim it" after the new owner\'s hold ran out', { held_until: new Date(0) }, CLAIM_IT],
      [
        'a claim task given to oneself, the lead now held by a colleague',
        {},
        { action: 'reassign', body: { owner_membership_id: 'mem_caller' } },
      ],
    ])(
      '%s: the hold tells nothing and lets the action refuse after its own checks (S3d review)',
      async (_name, lead, action) => {
        leadNow(lead);
        const { resolveRecordIds } = await import('@/domains/app/base-record.repository.js');
        vi.mocked(resolveRecordIds).mockResolvedValueOnce(new Map([['mem_caller', 5]]));
        await expect(hold(claimTaskMovedTo({}), action)).resolves.toBeUndefined();
        // The holder's name is never read before the action's visibility and permission checks.
        expect(LeadsRepository.prototype.findMemberSummary).not.toHaveBeenCalled();
        expect(LeadsRepository.prototype.findById).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['the task changed owner too', {}, { ownerMembershipId: 8 }],
      ['a task of another rule', {}, { ruleKey: 'call_back' }],
    ])('%s: still the retryable 409 record_changed', async (_name, lead, afterLock) => {
      leadNow(lead);
      await expect(hold(claimTaskMovedTo(afterLock), CLAIM_IT)).rejects.toMatchObject({
        reason: 'record_changed',
      });
    });

    it('a manager giving the claim task to someone else: record_changed, never lead_held', async () => {
      leadNow({});
      await expect(hold(claimTaskMovedTo({}))).rejects.toMatchObject({ reason: 'record_changed' });
    });
  });
});
