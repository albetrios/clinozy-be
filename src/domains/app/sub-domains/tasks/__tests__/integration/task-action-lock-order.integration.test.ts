import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppFlow,
  type AppFlowResponse,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/**
 * Iteration 21, S3b review (lock order): a task action reads its task's owner and its lead's owner
 * before it locks anything. When both move to another member before its locks — whose leave then
 * starts — the action must not lock that member's lead or task out of the leave's order (member →
 * lead → task): no deadlock (40P01); the action answers a clean `409 record_changed` (or succeeds)
 * and the leave goes through.
 */
describe('Tasks — an action whose owners change before its locks', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;

  /** Waits until `count` statements of this database wait on a lock. */
  async function waitForWaiters(count: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const [row] = await operatorQuery<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if ((row?.waiting ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
  });

  afterAll(async () => {
    await app.close();
  });

  it('T and L move from X to Y before the reassign locks them, then Y leaves: no 40P01, a clean 409 or success', async () => {
    const [x, y] = [fixture.members.therapist, fixture.members.counsellor];
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Lead of X',
      phones: [{ phone: '+919812300701', is_primary: true }],
    });
    await owner.expect(200, 'a lead', 'POST', '/app/leads', {
      contact_id: owner.last('.data.id'),
      branch_id: fixture.branches.vesu,
      source: 'walk_in',
    });
    const lead = owner.last('.data.id');
    await operatorQuery`
      UPDATE app.leads SET owner_membership_id = ${x.membershipId},
        held_until = now() + interval '3 days' WHERE public_id = ${lead}`;
    await owner.expect(200, 'a task for X on the lead', 'POST', '/app/tasks', {
      title: 'Call the lead',
      due_at: new Date(Date.now() + 86_400_000).toISOString(),
      owner_membership_id: x.membershipPublicId,
      lead_id: lead,
    });
    const task = owner.last('.data.id');

    let reassigned: Promise<AppFlowResponse> | undefined;
    let left: Promise<AppFlowResponse> | undefined;
    // Outer: holds T a moment once it has moved. Inner: holds X `FOR NO KEY UPDATE`, as a team save
    // or a sweep does (S1d), so the reassign has read T's and L's owner (X) and waits before it
    // locks anything.
    await withOperatorTransaction(async (taskHolder) => {
      await withOperatorTransaction(async (memberHolder) => {
        await memberHolder`
          SELECT id FROM tenancy.memberships WHERE id = ${x.membershipId} FOR NO KEY UPDATE`;
        reassigned = owner.call('POST', `/app/tasks/${task}/reassign`, {
          owner_role: 'front_desk',
        });
        await waitForLockWait({
          tableName: 'memberships',
          failureMessage: 'the reassign never reached X',
        });
        // Another writer gives T and L to Y and commits.
        await operatorQuery`
          UPDATE app.tasks SET owner_membership_id = ${y.membershipId} WHERE public_id = ${task}`;
        await operatorQuery`
          UPDATE app.leads SET owner_membership_id = ${y.membershipId} WHERE public_id = ${lead}`;
        await taskHolder`SELECT id FROM app.tasks WHERE public_id = ${task} FOR UPDATE`;
      });
      // X is free: the reassign goes on and queues on T.
      await waitForLockWait({ tableName: 'tasks', failureMessage: 'the reassign never reached T' });
      left = new AppFlow(app, fixture)
        .as('owner')
        .call(
          'DELETE',
          `/tenancy/organization/memberships/${y.membershipPublicId}?reason=not_needed`,
        );
      // Y's leave queues too: on L (the reassign holds it) or on T (the old order).
      await waitForWaiters(2);
    });
    const answers = [await reassigned, await left];
    const bodies = JSON.stringify(answers.map((each) => each?.body));
    expect(answers[1]?.status, bodies).toBe(204);
    expect(bodies).not.toContain('40P01');
    const reassign = answers[0];
    expect([200, 409], bodies).toContain(reassign?.status);
    if (reassign?.status === 409) {
      expect((reassign.body as { error?: { reason?: string } }).error?.reason, bodies).toBe(
        'record_changed',
      );
    }
    // Y owns nothing after the leave.
    const [row] = await operatorQuery<{ task: number | null; lead: number | null }[]>`
      SELECT t.owner_membership_id AS task, l.owner_membership_id AS lead
      FROM app.tasks t JOIN app.leads l ON l.id = t.lead_id WHERE t.public_id = ${task}`;
    expect([row?.task, row?.lead]).not.toContain(y.membershipId);
  });
});
