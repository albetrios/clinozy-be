import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppFlow,
  type AppFlowResponse,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/**
 * Iteration 21, S1 review (lock order): a reassign — and a resolve's "What's next" — holds the new
 * owner's membership `FOR SHARE` before the task row, the order a sweep takes them in (memberships,
 * then tasks). A reassign X (A → B) against a branch-team replace that drops A: no deadlock, no 500,
 * and the task ends with someone who may open it — never left with A.
 */
describe('A reassign against a branch-team change — lock order', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let adajanLead = '';

  const member = (role: AppFixtureRole) => fixture.members[role];
  const [from, to] = ['therapist', 'front_desk'] as const;
  const team = (roles: readonly AppFixtureRole[]) =>
    new AppFlow(app, fixture)
      .as('owner')
      .call('PUT', `/app/branches/${fixture.branches.adajan}/members`, {
        membership_ids: roles.map((role) => member(role).membershipPublicId),
      });
  const reassign = (task: string) =>
    new AppFlow(app, fixture).as('owner').call('POST', `/app/tasks/${task}/reassign`, {
      owner_membership_id: member(to).membershipPublicId,
    });

  /** An open task's owner and queue. */
  async function taskOwner(task: string): Promise<string> {
    const [row] = await operatorQuery<{ state: string }[]>`
      SELECT coalesce(m.public_id, '-') || ',' || coalesce(t.owner_role, '-') AS state
      FROM app.tasks t LEFT JOIN tenancy.memberships m ON m.id = t.owner_membership_id
      WHERE t.public_id = ${task}`;
    return row?.state ?? '';
  }

  /** A task on the Adajan lead for the therapist — its public id. */
  async function adajanTask(): Promise<string> {
    await owner.expect(200, 'a task', 'POST', '/app/tasks', {
      title: 'Call the lead',
      due_at: new Date(Date.now() + 86_400_000).toISOString(),
      owner_membership_id: member(from).membershipPublicId,
      lead_id: adajanLead,
    });
    return owner.last('.data.id');
  }

  /** No answer is a server error, a deadlock or a lock timeout. */
  function expectNoServerError(answers: readonly (AppFlowResponse | undefined)[]): void {
    for (const answer of answers) {
      expect(answer?.status, JSON.stringify(answer?.body)).toBeLessThan(500);
      expect(JSON.stringify(answer?.body ?? '')).not.toContain('40P01');
    }
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Lead adajan',
      phones: [{ phone: '+919812300501', is_primary: true }],
    });
    await owner.expect(200, 'an adajan lead', 'POST', '/app/leads', {
      contact_id: owner.last('.data.id'),
      branch_id: fixture.branches.adajan,
      source: 'walk_in',
    });
    adajanLead = owner.last('.data.id');
  });

  beforeEach(async () => {
    const answer = await team([from, to]);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  });

  afterAll(async () => {
    await app.close();
  });

  it('X (A → B) at once with a team PUT dropping A, B staying: both succeed, X is B’s, ten times', async () => {
    for (let round = 0; round < 10; round += 1) {
      const answer = await team([from, to]);
      expect(answer.status).toBe(200);
      const task = await adajanTask();
      const answers = await Promise.all([reassign(task), team([to])]);
      expectNoServerError(answers);
      expect(
        answers.map((each) => each.status),
        JSON.stringify(answers.map((each) => each.body)),
      ).toEqual([200, 200]);
      expect(await taskOwner(task)).toBe(`${member(to).membershipPublicId},-`);
    }
  });

  it('the reassign holds B before X: a team PUT dropping A and B waits for it, then sweeps X — never left with A', async () => {
    const task = await adajanTask();
    let reassigned: Promise<AppFlowResponse> | undefined;
    let dropped: Promise<AppFlowResponse> | undefined;
    // Another writer holds X a moment, so the reassign is on its way when the team changes.
    await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.tasks WHERE public_id = ${task} FOR UPDATE`;
      reassigned = reassign(task);
      await waitForLockWait({ tableName: 'tasks', failureMessage: 'the reassign never reached X' });
      dropped = team(['doctor']);
      // The team change waits on B, whom the reassign holds — or, held in the old order, runs to
      // its end at once, skipping X.
      await Promise.race([
        dropped,
        waitForLockWait({
          tableName: 'memberships',
          failureMessage: 'no wait',
          timeoutMilliseconds: 2_000,
        }).catch(() => undefined),
      ]);
    });
    const answers = [await reassigned, await dropped];
    expectNoServerError(answers);
    expect(answers.map((each) => each?.status)).toEqual([200, 200]);
    // B lost Adajan after the reassign: the sweep gave X to B's role's list, with nobody on it.
    expect(await taskOwner(task)).toBe('-,front_desk');
  });

  // Last: it removes the counsellor from the fixture.
  it('L-b: "Claim it" by C on C’s own expired lead against C’s removal: no deadlock, no 500', async () => {
    const counsellor = new AppFlow(app, fixture).as('counsellor');
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Lead of C',
      phones: [{ phone: '+919812300502', is_primary: true }],
    });
    await owner.expect(200, 'a vesu lead', 'POST', '/app/leads', {
      contact_id: owner.last('.data.id'),
      branch_id: fixture.branches.vesu,
      source: 'walk_in',
    });
    const lead = owner.last('.data.id');
    await counsellor.expect(200, 'C claims it', 'POST', `/app/leads/${lead}/claim`);
    const task = generatePublicId('task');
    await operatorQuery`
      UPDATE app.leads SET held_until = now() - interval '1 minute' WHERE public_id = ${lead}`;
    await operatorQuery`
      INSERT INTO app.tasks (public_id, organization_id, kind, rule_key, title, owner_role,
        contact_id, lead_id, branch_id, due_at)
      SELECT ${task}, l.organization_id, 'rule', 'claim', 'Claim the lead', 'counsellor',
        l.contact_id, l.id, l.branch_id, now()
      FROM app.leads l WHERE l.public_id = ${lead}`;
    let claimed: Promise<AppFlowResponse> | undefined;
    let removed: Promise<AppFlowResponse> | undefined;
    // Another writer holds the lead a moment, so both are on their way when it lets go.
    await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.leads WHERE public_id = ${lead} FOR UPDATE`;
      claimed = counsellor.call('POST', `/app/tasks/${task}/resolve`, { outcome: 'done' });
      await waitForLockWait({
        tableName: 'leads',
        failureMessage: 'the claim never reached the lead',
      });
      removed = new AppFlow(app, fixture)
        .as('owner')
        .call(
          'DELETE',
          `/tenancy/organization/memberships/${member('counsellor').membershipPublicId}?reason=not_needed`,
        );
      await waitForLockWait({
        tableName: 'memberships',
        failureMessage: 'no wait',
        timeoutMilliseconds: 2_000,
      }).catch(() => undefined);
    });
    const answers = [await claimed, await removed];
    expectNoServerError(answers);
    expect(JSON.stringify(answers.map((each) => each?.body))).not.toContain('busy');
    expect(answers[1]?.status, JSON.stringify(answers[1]?.body)).toBe(204);
    // The removed member owns nothing: the leave released the lead the claim gave them.
    const [row] = await operatorQuery<{ owner: number | null }[]>`
      SELECT owner_membership_id AS owner FROM app.leads WHERE public_id = ${lead}`;
    expect(row?.owner ?? null).not.toBe(member('counsellor').membershipId);
  });
});
