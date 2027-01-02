import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { injectAuthenticated } from '@/tests/helpers/test-http-inject.helper.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Iteration 21, S2c: the add-one and remove-one team routes write their audit row only when the
 * team really changed — a repeat add (a fresh key) or a repeat remove writes none — both rows name
 * the member (`membership_id`), and a replayed add (the same key and body) answers the first
 * answer without touching the team or the audit log.
 */
describe('Leads — the team routes audit a real change only (iteration 21 S2c)', () => {
  const S = String(Date.now());
  const TEAM = '[.data.involved_membership_ids[]] | sort | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let people = 0;

  /** A lead in Vesu for a new person; answers its id. */
  async function newLead(firstName: string): Promise<string> {
    people += 1;
    flow.as('owner');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: `a${S}`,
      phones: [{ phone: `+917${S.slice(-7)}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    await flow.expect(200, `${firstName}'s lead`, 'POST', '/app/leads', {
      contact_id: flow.last('.data.id'),
      branch_id: fixture.branches.vesu,
    });
    return flow.last('.data.id');
  }

  /** The metadata of a lead's audit rows for one verb, oldest first. */
  async function auditRows(lead: string, verb: string): Promise<Record<string, unknown>[]> {
    const rows = await operatorQuery<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit.outbox WHERE action = ${`app.lead.${verb}`}
        AND metadata ->> 'lead_public_id' = ${lead} ORDER BY id`;
    return rows.map((row) => row.metadata);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a repeat add (a fresh key) writes no second audit row; the row names the member', async () => {
    const lead = await newLead('Asha');
    const doctor = fixture.members.doctor.membershipPublicId;
    const members = `/app/leads/${lead}/involved-members`;
    flow.as('owner');
    await flow.expect(200, 'add the doctor', 'POST', members, { membership_id: doctor });
    await flow.expect(200, 'add the doctor again', 'POST', members, { membership_id: doctor });
    flow.expectValue('the doctor once', TEAM, doctor);
    const rows = await auditRows(lead, 'add_involved_member');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lead_public_id: lead, membership_id: doctor });
  });

  it('a repeat remove writes no second audit row; the row names the member', async () => {
    const lead = await newLead('Bela');
    const doctor = fixture.members.doctor.membershipPublicId;
    const members = `/app/leads/${lead}/involved-members`;
    flow.as('owner');
    await flow.expect(200, 'add the doctor', 'POST', members, { membership_id: doctor });
    await flow.expect(204, 'remove the doctor', 'DELETE', `${members}/${doctor}`);
    await flow.expect(204, 'remove the doctor again', 'DELETE', `${members}/${doctor}`);
    const rows = await auditRows(lead, 'remove_involved_member');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lead_public_id: lead, membership_id: doctor });
  });

  it('a replayed add (the same key and body) answers the first answer and changes nothing', async () => {
    const lead = await newLead('Chitra');
    const doctor = fixture.members.doctor.membershipPublicId;
    const add = () =>
      injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath(`/app/leads/${lead}/involved-members`),
        token: fixture.members.owner.token,
        headers: { 'x-idempotency-key': `team-audit-${S}-replay` },
        payload: { membership_id: doctor },
      });
    const first = await add();
    expect(first.statusCode).toBe(200);
    expect(first.headers['x-idempotency-replay']).toBeUndefined();
    const replay = await add();
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['x-idempotency-replay']).toBe('true');
    const team = (answer: typeof first) =>
      (answer.json() as { data: { involved_membership_ids: string[] } }).data
        .involved_membership_ids;
    expect(team(replay)).toEqual(team(first));
    expect(team(first)).toEqual([doctor]);
    flow.as('owner');
    await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
    flow.expectValue('the doctor once', TEAM, doctor);
    expect(await auditRows(lead, 'add_involved_member')).toHaveLength(1);
  });
});
