import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { listVisibleBranchIds } from '@/domains/app/base-record.repository.js';

// Counts the reads of the caller's branches, so a test can see the access is read once per request
vi.mock('@/domains/app/base-record.repository.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/domains/app/base-record.repository.js')>();
  return { ...original, listVisibleBranchIds: vi.fn(original.listVisibleBranchIds) };
});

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
  let patientRaoId = '';

  /** A contact body named Priya `lastName`, with a number of its own. */
  function priya(lastName: string) {
    phoneEnding += 1;
    return {
      first_name: 'Priya',
      last_name: lastName,
      phones: [{ phone: `+91${digits}${phoneEnding}`, is_primary: true }],
    };
  }

  /** A contact body named Rohan `lastName`, with a number of its own. */
  function rohan(lastName: string) {
    return { ...priya(lastName), first_name: 'Rohan' };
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

    // Two people named Rohan Rao: one a patient, one an open lead in Adajan (not the front desk's)
    await flow.expect(200, 'contact Rohan Rao', 'POST', '/app/contacts', rohan('Rao'));
    await flow.expect(200, "Rohan Rao's patient file", 'POST', '/app/patients', {
      contact_id: flow.last('.data.id'),
      home_branch_id: fixture.branches.vesu,
    });
    patientRaoId = flow.last('.data.id');
    await flow.expect(200, 'open lead Rohan Rao in Adajan', 'POST', '/app/leads', {
      contact: rohan('Rao'),
      branch_id: fixture.branches.adajan,
    });
    // An open lead of no branch — every branch's (D9: a nullable branch column keeps its rows of none)
    await flow.expect(200, 'open lead Rohan Sethi of no branch', 'POST', '/app/leads', {
      contact: rohan('Sethi'),
    });
    flow.expectValue('Rohan Sethi: no branch', '.data.branch_id', 'null');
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

  it('a removed patient file opens nothing: Nair is not openable for patient:read', async () => {
    flow.as('therapist');
    await flow.expect(
      200,
      'therapist: is_openable=true, q=Priya Nair',
      'GET',
      '/app/contacts?q=Priya%20Nair&is_openable=true',
    );
    flow.expectValue('therapist: Nair not openable', LAST_NAMES, '');
    await flow.expect(
      200,
      'therapist: is_openable=false, q=Priya Nair',
      'GET',
      '/app/contacts?q=Priya%20Nair&is_openable=false',
    );
    flow.expectValue('therapist: Nair among the rest', LAST_NAMES, 'Nair');
  });

  it('front desk (patient:read + lead:read, no branch:read): of two Rohan Raos only the patient, not the Adajan lead', async () => {
    flow.as('front_desk');
    await flow.expect(
      200,
      'front desk: is_openable=true, q=Rohan Rao',
      'GET',
      '/app/contacts?q=Rohan%20Rao&is_openable=true',
    );
    flow.expectValue('front desk: one Rao', '.data | length', 1);
    flow.expectValue('front desk: the patient', '.data[0].patient_id', patientRaoId);
    flow.expectValue('front desk: no lead shown', '.data[0].open_lead_id', 'null');
    flow.as('owner');
    await flow.expect(
      200,
      'owner: is_openable=true, q=Rohan Rao',
      'GET',
      '/app/contacts?q=Rohan%20Rao&is_openable=true',
    );
    flow.expectValue('owner (branch:read): both Raos', '.data | length', 2);
  });

  it("a lead of no branch is every branch's (D9): openable for the front desk, listed as an open lead", async () => {
    flow.as('front_desk');
    await flow.expect(
      200,
      'front desk: is_openable=true, q=Rohan Sethi',
      'GET',
      '/app/contacts?q=Rohan%20Sethi&is_openable=true',
    );
    flow.expectValue('front desk: Sethi openable', LAST_NAMES, 'Sethi');
    flow.expectValue('front desk: its lead shown', '.data[0].open_lead_id | type', 'string');
    await flow.expect(
      200,
      'front desk: has_open_lead=true, q=Rohan Sethi',
      'GET',
      '/app/contacts?q=Rohan%20Sethi&has_open_lead=true',
    );
    flow.expectValue('front desk: Sethi has an open lead', LAST_NAMES, 'Sethi');
  });

  it("has_open_lead follows the caller's branches: the front desk is not told of an Adajan lead", async () => {
    flow.as('front_desk');
    await flow.expect(
      200,
      'front desk: has_open_lead=true',
      'GET',
      '/app/contacts?q=Priya&has_open_lead=true&limit=20',
    );
    flow.expectValue('front desk: the Vesu leads only', LAST_NAMES, EIGHT_LEADS);
    await flow.expect(
      200,
      'front desk: has_open_lead=false',
      'GET',
      '/app/contacts?q=Priya&has_open_lead=false&limit=20',
    );
    flow.expectValue(
      'front desk: Mehta among the rest',
      LAST_NAMES,
      'Kapoor,Khanna,Mehta,Nair,Zaveri',
    );
    flow.as('owner');
    await flow.expect(
      200,
      'owner: has_open_lead=true',
      'GET',
      '/app/contacts?q=Priya&has_open_lead=true&limit=20',
    );
    flow.expectValue('owner (branch:read): every open lead', LAST_NAMES, `${EIGHT_LEADS},Mehta`);
  });

  it("one request reads the caller's access once — for the filter and for the rows alike", async () => {
    flow.as('front_desk');
    for (const filter of ['is_openable=true', 'has_open_lead=true']) {
      vi.mocked(listVisibleBranchIds).mockClear();
      await flow.expect(200, `front desk: ${filter}`, 'GET', `/app/contacts?q=Priya&${filter}`);
      expect(
        vi.mocked(listVisibleBranchIds),
        `${filter}: one read of the branches`,
      ).toHaveBeenCalledTimes(1);
    }
  });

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
