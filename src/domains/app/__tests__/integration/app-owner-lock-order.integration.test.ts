import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppFlow,
  type AppFlowResponse,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  type AppFixtureMember,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/**
 * Iteration 21, S1 review (lock order): an ownership transfer writes two memberships — the new
 * owner's and the former owner's. The rules run holds the organization's members `FOR SHARE` in id
 * order and a branch-team save holds its members `FOR NO KEY UPDATE` in id order (S1d — never
 * `FOR UPDATE`, which an insert pointing at a member would wait for); the transfer takes the two
 * the same way, lowest id first, so the two never wait for each other in a circle (40P01).
 * A second connection plays the other side: it holds the lower member, lets the transfer queue
 * behind it, then takes the higher one — as the run and the team save do.
 */
describe('An ownership transfer against a rules run or a team save — lock order', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;

  const member = (role: AppFixtureRole) => fixture.members[role];
  const stepUpFlow = async (role: AppFixtureRole) =>
    new AppFlow(app, fixture).withToken(
      await generateTestToken({
        userId: member(role).userPublicId,
        organizationPublicId: fixture.organization.publicId,
        stepUp: true,
      }),
    );
  const transfer = async (from: AppFixtureRole, to: AppFixtureRole, formerOwnerRole: string) =>
    (await stepUpFlow(from)).call('POST', '/tenancy/organization/transfer-ownership', {
      new_owner_user_id: member(to).userPublicId,
      former_owner_role_id: formerOwnerRole,
    });

  /** A member's main role, as the database holds it. */
  async function mainRole(role: AppFixtureRole): Promise<string> {
    const [row] = await operatorQuery<{ role: string }[]>`
      SELECT r.public_id AS role FROM tenancy.memberships m JOIN tenancy.roles r ON r.id = m.role_id
      WHERE m.id = ${member(role).membershipId}`;
    return row?.role ?? '';
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['a rules run (FOR SHARE)', 'SHARE'],
    ['a branch-team save (FOR NO KEY UPDATE)', 'NO KEY UPDATE'],
  ])(
    'a transfer while %s holds the members in id order: no deadlock, both finish',
    async (_name, mode) => {
      // The owner joined first, so the new owner (the admin) has the higher id — the one the
      // transfer used to write first.
      const [lower, higher] = [member('owner').membershipId, member('admin').membershipId];
      expect(lower).toBeLessThan(higher);
      let transferred: Promise<AppFlowResponse> | undefined;
      try {
        await withOperatorTransaction(async (transaction) => {
          await transaction.unsafe(`SELECT id FROM tenancy.memberships WHERE id = $1 FOR ${mode}`, [
            lower,
          ]);
          transferred = transfer('owner', 'admin', fixture.roles.accountant);
          await waitForLockWait({
            tableName: 'memberships',
            failureMessage: 'the transfer never waited for the lower member',
          });
          // The other side goes on in id order: held in the old order, this closes a circle.
          await transaction.unsafe(`SELECT id FROM tenancy.memberships WHERE id = $1 FOR ${mode}`, [
            higher,
          ]);
        });
        const answer = await transferred;
        expect(answer?.status, JSON.stringify(answer?.body)).toBe(200);
        expect(JSON.stringify(answer?.body ?? '')).not.toContain('40P01');
        // The transfer itself is whole: the admin owns the clinic, the former owner is an accountant.
        expect(await mainRole('owner')).toBe(fixture.roles.accountant);
        const [organization] = await operatorQuery<{ owner: string }[]>`
        SELECT u.public_id AS owner FROM tenancy.organizations o JOIN auth.users u ON u.id = o.owner_user_id
        WHERE o.public_id = ${fixture.organization.publicId}`;
        expect(organization?.owner).toBe(member('admin').userPublicId);
      } finally {
        // Hand the clinic back only when it moved, so a failed transfer shows its own error.
        if ((await transferred?.catch(() => undefined))?.status === 200) {
          const back = await transfer('admin', 'owner', fixture.roles.admin);
          expect(back.status, JSON.stringify(back.body)).toBe(200);
        }
      }
    },
  );

  /** Waits until some statement waits for a lock the backend `pid` holds. */
  async function waitUntilBlockedBy(pid: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const [row] = await operatorQuery<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
      if (Number(row?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`nothing waited for backend ${pid}`);
  }

  it('a team save whose team grows under its hold starts the hold again in id order: no deadlock', async () => {
    // doctor < therapist < front desk: the therapist joins the team while the save holds the
    // front desk — a lower id than one it holds.
    const [doctor, therapist, frontDesk] = (['doctor', 'therapist', 'front_desk'] as const).map(
      (role) => member(role),
    ) as [AppFixtureMember, AppFixtureMember, AppFixtureMember];
    expect(doctor.membershipId < therapist.membershipId).toBe(true);
    expect(therapist.membershipId < frontDesk.membershipId).toBe(true);
    const save = () =>
      new AppFlow(app, fixture)
        .as('owner')
        .call('PUT', `/app/branches/${fixture.branches.adajan}/members`, {
          membership_ids: [doctor.membershipPublicId, frontDesk.membershipPublicId],
        });
    const first = await save();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    let saved: Promise<AppFlowResponse> | undefined;
    // Another writer holds the therapist (as their own edit would) and then wants the front desk.
    await withOperatorTransaction(async (other) => {
      const [backend] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await other`SELECT id FROM tenancy.memberships WHERE id = ${therapist.membershipId} FOR NO KEY UPDATE`;
      // A third writer holds the front desk while it adds the therapist to the team.
      await withOperatorTransaction(async (adding) => {
        await adding`SELECT id FROM tenancy.memberships WHERE id = ${frontDesk.membershipId} FOR NO KEY UPDATE`;
        await adding`
          INSERT INTO app.branch_members (branch_id, membership_id, organization_id)
          VALUES (${fixture.branchIds.adajan}, ${therapist.membershipId}, ${fixture.organization.id})`;
        saved = save();
        await waitForLockWait({
          tableName: 'memberships',
          failureMessage: 'the team save never waited for the front desk',
        });
      });
      // The save saw the therapist join and now waits for them.
      await waitUntilBlockedBy(Number(backend?.pid));
      // Held out of order (front desk, then therapist), this closes a circle.
      await other`SELECT id FROM tenancy.memberships WHERE id = ${frontDesk.membershipId} FOR NO KEY UPDATE`;
    });
    const answer = await saved;
    expect(answer?.status, JSON.stringify(answer?.body)).toBe(200);
    expect(JSON.stringify(answer?.body ?? '')).not.toContain('40P01');
    const team = await operatorQuery<{ id: number }[]>`
      SELECT membership_id::int AS id FROM app.branch_members
      WHERE branch_id = ${fixture.branchIds.adajan} ORDER BY membership_id`;
    expect(team.map((row) => row.id)).toEqual([doctor.membershipId, frontDesk.membershipId]);
  });
});
