import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * `is_openable=true` (#170): the one search lists only the people the caller can open — a live
 * patient file (`patient:read`) or an open lead in one of the caller's branches (`lead:read`) —
 * worked out on the server from the caller's permissions and branches, best match first, paged.
 * Eight leads "Priya A…" and one patient "Priya Zaveri": a role without leads finds the patient
 * on the first page of 8, a role with leads finds both and is told there are more.
 */
describe('Contacts — is_openable, the people the caller can open (#170)', () => {
  const S = String(Date.now());
  const digits = `7${S.slice(-7)}`;
  const LAST_NAMES = '[.data[].last_name] | join(",")';
  const LEAD_LAST_NAMES = ['Agarwal', 'Bhatt', 'Chopra', 'Desai', 'Gupta', 'Iyer', 'Jain', 'Joshi'];
  const EIGHT_LEADS = LEAD_LAST_NAMES.join(',');

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let phoneEnding = 10;

  /** A contact body named Priya `lastName`, with a number of its own. */
  function priya(lastName: string) {
    phoneEnding += 1;
    return {
      first_name: 'Priya',
      last_name: lastName,
      phones: [{ phone: `+91${digits}${phoneEnding}`, is_primary: true }],
    };
  }

  /** Every page's last names of `path` for the current caller, `limit` at a time, joined. */
  async function everyPage(path: string, limit: number): Promise<string> {
    const names: string[] = [];
    let after = '';
    for (;;) {
      await flow.expect(
        200,
        `page of ${path}`,
        'GET',
        `${path}&limit=${limit}${after ? `&after=${after}` : ''}`,
      );
      names.push(flow.last(LAST_NAMES));
      after = flow.last('.meta.pagination.next // empty');
      if (!after) break;
    }
    return names.filter(Boolean).join(',');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);

    flow.as('owner');
    for (const lastName of LEAD_LAST_NAMES) {
      await flow.expect(200, `lead Priya ${lastName}`, 'POST', '/app/leads', {
        contact: priya(lastName),
        branch_id: fixture.branches.vesu,
      });
    }
    await flow.expect(200, 'contact Priya Zaveri', 'POST', '/app/contacts', priya('Zaveri'));
    await flow.expect(200, "Priya Zaveri's patient file", 'POST', '/app/patients', {
      contact_id: flow.last('.data.id'),
      home_branch_id: fixture.branches.vesu,
    });
    await flow.expect(200, 'plain contact Priya Kapoor', 'POST', '/app/contacts', priya('Kapoor'));
    await flow.expect(200, 'closed lead Priya Khanna', 'POST', '/app/leads', {
      contact: priya('Khanna'),
      branch_id: fixture.branches.vesu,
      status: 'lost',
    });
    await flow.expect(200, 'open lead Priya Mehta in Adajan', 'POST', '/app/leads', {
      contact: priya('Mehta'),
      branch_id: fixture.branches.adajan,
    });
    await flow.expect(200, 'contact Priya Nair', 'POST', '/app/contacts', priya('Nair'));
    await flow.expect(200, "Priya Nair's patient file", 'POST', '/app/patients', {
      contact_id: flow.last('.data.id'),
      home_branch_id: fixture.branches.vesu,
    });
    const nairFile = flow.last('.data.id');
    await flow.expect(
      204,
      "Priya Nair's file removed",
      'DELETE',
      `/app/patients/${nairFile}?reason=mistake`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('without is_openable the list is unchanged: every Priya, best match first', async () => {
    flow.as('therapist');
    await flow.expect(200, 'therapist: q=Priya', 'GET', '/app/contacts?q=Priya&limit=20');
    flow.expectValue('every Priya', LAST_NAMES, `${EIGHT_LEADS},Kapoor,Khanna,Mehta,Nair,Zaveri`);
  });

  for (const role of [
    'therapist',
    'pharmacist',
    'accountant',
  ] as const satisfies readonly AppFixtureRole[]) {
    it(`${role} (no lead:read): the patient on the first page of 8, never a lead`, async () => {
      flow.as(role);
      await flow.expect(
        200,
        `${role}: is_openable=true&limit=8`,
        'GET',
        '/app/contacts?q=Priya&is_openable=true&limit=8',
      );
      flow.expectValue(`${role}: only the patient`, LAST_NAMES, 'Zaveri');
      flow.expectValue(`${role}: no more`, '.meta.pagination.has_more', false);
    });
  }

  it('doctor: the patient among the people they can open; the prescribe finder reads it first', async () => {
    flow.as('doctor');
    await flow.expect(
      200,
      'doctor: is_openable=true&limit=8',
      'GET',
      '/app/contacts?q=Priya&is_openable=true&limit=8',
    );
    flow.expectValue('doctor: first page, the best matches', LAST_NAMES, EIGHT_LEADS);
    flow.expectValue('doctor: there are more', '.meta.pagination.has_more', true);
    expect(
      await everyPage('/app/contacts?q=Priya&is_openable=true', 8),
      'doctor: leads and the patient on the next page, nothing else',
    ).toBe(`${EIGHT_LEADS},Zaveri`);
    await flow.expect(
      200,
      'doctor: is_openable=true&is_patient=true&limit=8',
      'GET',
      '/app/contacts?q=Priya&is_openable=true&is_patient=true&limit=8',
    );
    flow.expectValue('doctor: the patient', LAST_NAMES, 'Zaveri');
  });

  for (const role of ['front_desk', 'owner'] as const satisfies readonly AppFixtureRole[]) {
    it(`${role}: the leads and the patient in one list, with has_more past 8`, async () => {
      flow.as(role);
      await flow.expect(
        200,
        `${role}: is_openable=true&limit=8`,
        'GET',
        '/app/contacts?q=Priya&is_openable=true&limit=8',
      );
      flow.expectValue(`${role}: first page, the best matches`, LAST_NAMES, EIGHT_LEADS);
      flow.expectValue(`${role}: there are more`, '.meta.pagination.has_more', true);
      // The owner reads every branch (branch:read); the front desk only Vesu — Mehta's lead is Adajan's
      const everyOpenable =
        role === 'owner' ? `${EIGHT_LEADS},Mehta,Zaveri` : `${EIGHT_LEADS},Zaveri`;
      await flow.expect(
        200,
        `${role}: is_openable=true&limit=20`,
        'GET',
        '/app/contacts?q=Priya&is_openable=true&limit=20',
      );
      flow.expectValue(
        `${role}: no plain contact, closed lead or removed file`,
        LAST_NAMES,
        everyOpenable,
      );
      flow.expectValue(`${role}: all of them`, '.meta.pagination.has_more', false);
    });
  }

  it('is_openable=false lists the rest, and a bad value is a 400', async () => {
    flow.as('front_desk');
    await flow.expect(
      200,
      'front desk: is_openable=false',
      'GET',
      '/app/contacts?q=Priya&is_openable=false&limit=20',
    );
    flow.expectValue('front desk: nothing to open', LAST_NAMES, 'Kapoor,Khanna,Mehta,Nair');
    await flow.expect(400, 'is_openable=yes', 'GET', '/app/contacts?q=Priya&is_openable=yes');
    flow.expectValue('the field', '[.error.errors[].field] | join(",")', 'querystring.is_openable');
  });
});
