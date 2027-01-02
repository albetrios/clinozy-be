import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { TASK_DONE_BY_CLINOZY } from '@/domains/app/sub-domains/tasks/tasks.constants.js';

/**
 * Iteration 21, S3 (review of LT17): a claim task given to oneself is the lead's own claim — a
 * colleague's running hold is a 409 `lead_held`; given to another member it stays a manager's
 * override. The claim task of a lead that was removed or closed is closed by the rules run.
 */
describe('Tasks — the claim task and its lead', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let people = 0;

  async function runRules(): Promise<void> {
    const organizationPublicId = fixture.organization.publicId;
    await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** A Vesu lead the counsellor held until a minute ago, with its open claim task — both ids. */
  async function leadWithClaimTask(): Promise<{ lead: string; task: string }> {
    people += 1;
    flow.as('owner');
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: `Riya ${people}`,
      phones: [{ phone: `+9198250${String(people).padStart(5, '0')}`, is_primary: true }],
    });
    await flow.expect(200, 'a lead', 'POST', '/app/leads', {
      contact_id: flow.last('.data.id'),
      branch_id: fixture.branches.vesu,
      source: 'walk_in',
    });
    const lead = flow.last('.data.id');
    flow.as('counsellor');
    await flow.expect(200, 'the counsellor claims', 'POST', `/app/leads/${lead}/claim`);
    await operatorQuery`
      UPDATE app.leads SET held_until = now() - interval '1 minute' WHERE public_id = ${lead}`;
    await runRules();
    const [task] = await operatorQuery<{ id: string }[]>`
      SELECT task.public_id AS id FROM app.tasks AS task JOIN app.leads AS lead ON lead.id = task.lead_id
      WHERE lead.public_id = ${lead} AND task.rule_key = 'claim' AND task.status = 'open'`;
    expect(task?.id).toBeDefined();
    return { lead, task: task!.id };
  }

  const taskState = async (task: string) => {
    const [row] = await operatorQuery<{ state: string }[]>`
      SELECT concat_ws(' | ', status, result_text) AS state FROM app.tasks WHERE public_id = ${task}`;
    return row?.state ?? '';
  };

  const leadOwner = async (lead: string) => {
    const [row] = await operatorQuery<{ owner: string | null }[]>`
      SELECT m.public_id AS owner FROM app.leads AS lead
      LEFT JOIN tenancy.memberships AS m ON m.id = lead.owner_membership_id
      WHERE lead.public_id = ${lead}`;
    return row?.owner ?? null;
  };

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
  });

  afterAll(async () => {
    await app.close();
  });

  it('L-a: a claim task given to oneself while a colleague holds the lead is a 409 lead_held', async () => {
    const { lead, task } = await leadWithClaimTask();
    // The counsellor claims again on the Leads page: a running hold.
    flow.as('counsellor');
    await flow.expect(200, 'claimed again', 'POST', `/app/leads/${lead}/claim`);
    flow.as('front_desk');
    await flow.expect(409, 'to myself', 'POST', `/app/tasks/${task}/reassign`, {
      owner_membership_id: fixture.members.front_desk.membershipPublicId,
    });
    flow.expectValue('the reason', '.error.reason', 'lead_held');
    expect(await leadOwner(lead)).toBe(fixture.members.counsellor.membershipPublicId);
    expect(await taskState(task)).toBe('open');
  });

  it('a claim task given to oneself on a free lead claims it; given to another, the owner moves (an override)', async () => {
    const mine = await leadWithClaimTask();
    flow.as('front_desk');
    await flow.expect(200, 'to myself', 'POST', `/app/tasks/${mine.task}/reassign`, {
      owner_membership_id: fixture.members.front_desk.membershipPublicId,
    });
    expect(await leadOwner(mine.lead)).toBe(fixture.members.front_desk.membershipPublicId);

    const theirs = await leadWithClaimTask();
    flow.as('counsellor');
    await flow.expect(200, 'claimed again', 'POST', `/app/leads/${theirs.lead}/claim`);
    flow.as('owner');
    await flow.expect(200, 'to the front desk', 'POST', `/app/tasks/${theirs.task}/reassign`, {
      owner_membership_id: fixture.members.front_desk.membershipPublicId,
    });
    expect(await leadOwner(theirs.lead)).toBe(fixture.members.front_desk.membershipPublicId);
  });

  it.each([
    [
      'removed',
      (lead: string) =>
        flow.expect(204, 'remove it', 'DELETE', `/app/leads/${lead}?reason=duplicate`),
    ],
    [
      'lost',
      (lead: string) =>
        operatorQuery`UPDATE app.leads SET status = 'lost', updated_at = now() WHERE public_id = ${lead}`,
    ],
  ] as const)('the claim task of a lead %s is closed by the rules run', async (_name, close) => {
    const { lead, task } = await leadWithClaimTask();
    flow.as('owner');
    await close(lead);
    await runRules();
    expect(await taskState(task)).toBe(`done | ${TASK_DONE_BY_CLINOZY}`);
  });
});
