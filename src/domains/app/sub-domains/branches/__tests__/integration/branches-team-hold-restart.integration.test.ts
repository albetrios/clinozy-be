import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { BranchesRepository } from '@/domains/app/sub-domains/branches/branches.repository.js';
import { RESOURCE_QUOTA_LOCK_NAMESPACE } from '@/infrastructure/database/resource-quota-lock.util.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/**
 * Iteration 21, S3e: a branch-team save whose team grows between the member hold and the team read
 * starts its hold again (`holdMembersBeforeAccessChange`). The restart rolls the first attempt's
 * savepoint back — its team advisory lock and its branch row go with it — so the second attempt
 * takes every lock in order from nothing held; the save still succeeds and sees the member who
 * joined meanwhile.
 *
 * The team grows at a fixed point, not by timing: the test wraps the branches repository's own
 * `holdTeams` (the first of the locks after the members) and, on its first call, commits a new
 * `branch_members` row from another connection — after the members are held, before the team is
 * read again. On the second call it checks, from that other connection, that the first attempt's
 * team lock and branch row are free.
 */
describe('Branch team save — the hold restarts and releases its first locks (S3e)', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;

  const adajan = () => fixture.branchIds.adajan;

  /** Whether another connection can take the branch's team lock and its row at once. */
  async function teamLockAndRowAreFree(): Promise<{ teamLock: boolean; branchRow: boolean }> {
    return withOperatorTransaction(async (transaction) => {
      const [lock] = await transaction<{ taken: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(
          ${RESOURCE_QUOTA_LOCK_NAMESPACE.BRANCH_TEAM}::int,
          (hashtextextended(${adajan()}::text, 0) & 2147483647::bigint)::int
        ) AS taken`;
      const rows = await transaction<{ id: string }[]>`
        SELECT id FROM app.branches WHERE id = ${adajan()} FOR NO KEY UPDATE SKIP LOCKED`;
      return { teamLock: lock?.taken === true, branchRow: rows.length === 1 };
    });
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('a member added under the hold: the save starts again, frees its first locks, succeeds and sees them', async () => {
    const owner = new AppFlow(app, fixture).as('owner');
    const therapist = fixture.members.therapist;
    const frontDesk = fixture.members.front_desk;
    await owner.expect(
      200,
      'Adajan: the therapist alone',
      'PUT',
      `/app/branches/${fixture.branches.adajan}/members`,
      {
        membership_ids: [therapist.membershipPublicId],
      },
    );

    const holdTeams = BranchesRepository.prototype.holdTeams;
    const freeOnRestart: { teamLock: boolean; branchRow: boolean }[] = [];
    let calls = 0;
    vi.spyOn(BranchesRepository.prototype, 'holdTeams').mockImplementation(async function (
      this: BranchesRepository,
      branchIds,
    ) {
      calls += 1;
      if (calls === 1) {
        // The members are held; the front desk joins Adajan before the team is read again.
        await operatorQuery`
          INSERT INTO app.branch_members (branch_id, membership_id, organization_id)
          VALUES (${adajan()}, ${frontDesk.membershipId}, ${fixture.organization.id})`;
      } else if (calls === 2) {
        freeOnRestart.push(await teamLockAndRowAreFree());
      }
      return holdTeams.call(this, branchIds);
    });

    const answer = await owner.call('PATCH', `/app/branches/${fixture.branches.adajan}`, {
      membership_ids: [therapist.membershipPublicId],
    });

    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(calls, 'the hold ran twice: the first attempt saw the team grow').toBe(2);
    expect(freeOnRestart, 'the first attempt’s team lock and branch row were released').toEqual([
      { teamLock: true, branchRow: true },
    ]);
    const removed = (answer.body as { meta: { removed_members: { membership_id: string }[] } }).meta
      .removed_members;
    expect(
      removed.map((member) => member.membership_id),
      'the save read the team under its locks: the front desk who joined meanwhile',
    ).toEqual([frontDesk.membershipPublicId]);

    const [left] = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_locks
      WHERE locktype = 'advisory'
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    expect(left?.count, 'no advisory lock is left after the save commits').toBe(0);
    const team = await operatorQuery<{ membership_id: string }[]>`
      SELECT membership_id::text FROM app.branch_members WHERE branch_id = ${adajan()}`;
    expect(team.map((row) => Number(row.membership_id))).toEqual([therapist.membershipId]);
  });
});
