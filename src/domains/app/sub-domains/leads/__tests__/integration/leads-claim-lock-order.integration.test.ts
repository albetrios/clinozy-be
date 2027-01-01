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
 * Iteration 21, S2b review (lock order): a lead claim holds the caller's membership `FOR SHARE`
 * before the lead row, the order a membership leave takes them in (the membership, then the leads
 * it owns, then tasks). A member's claim of their own lead against their removal: no deadlock, no
 * 500, and the lead never stays with the member who left.
 */
describe('A lead claim against the claimer leaving — lock order', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;

  /** No answer is a server error or a deadlock. */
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
  });

  afterAll(async () => {
    await app.close();
  });

  it('the Leads claim of the counsellor’s own lead, queued on the lead, and the counsellor’s removal: no 40P01', async () => {
    const counsellor = fixture.members.counsellor.membershipPublicId;
    const owner = new AppFlow(app, fixture).as('owner');
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Lock order',
      phones: [{ phone: '+919812300777', is_primary: true }],
    });
    await owner.expect(200, 'the counsellor’s lead', 'POST', '/app/leads', {
      contact_id: owner.last('.data.id'),
      branch_id: fixture.branches.vesu,
      owner_membership_id: counsellor,
    });
    const lead = owner.last('.data.id');

    let claimed: Promise<AppFlowResponse> | undefined;
    let removed: Promise<AppFlowResponse> | undefined;
    // Another writer holds the lead a moment, so the claim is on its way when the member leaves.
    await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.leads WHERE public_id = ${lead} FOR UPDATE`;
      claimed = new AppFlow(app, fixture).as('counsellor').call('POST', `/app/leads/${lead}/claim`);
      await waitForLockWait({
        tableName: 'leads',
        failureMessage: 'the claim never reached the lead',
      });
      removed = new AppFlow(app, fixture)
        .as('owner')
        .call('DELETE', `/tenancy/organization/memberships/${counsellor}?reason=mistake`);
      // The removal waits on the membership the claim holds — or, in the old order, takes it and
      // waits on the lead, which the claim then also waits for: a deadlock.
      await Promise.race([
        removed,
        waitForLockWait({
          tableName: 'memberships',
          failureMessage: 'no wait',
          timeoutMilliseconds: 2_000,
        }).catch(() => undefined),
        waitForLockWait({
          tableName: 'leads',
          statementPatterns: ['update%'],
          failureMessage: 'no wait',
          timeoutMilliseconds: 2_000,
        }).catch(() => undefined),
      ]);
    });
    const answers = [await claimed, await removed];
    expectNoServerError(answers);
    expect(answers.map((answer) => answer?.status)).toEqual([200, 204]);
    const [row] = await operatorQuery<{ owner: string | null }[]>`
      SELECT owner_membership_id AS owner FROM app.leads WHERE public_id = ${lead}`;
    expect(row?.owner).toBeNull();
  });
});
