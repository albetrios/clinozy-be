import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { injectRoute } from '@/tests/helpers/test-http-inject.helper.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, workingCalendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * `meta.covers_every_branch` of `GET /app/payments` and `GET /app/appointments` (iteration
 * fix-patient-file-edge-cases-2026-12-30-dkxv, bug 72, PF20) — as on the bills
 * (`invoices-branch-cover.integration.test.ts`): whether the list is over every branch, so an empty
 * one reads "none" only where it is. The fixture's members work at Vesu only.
 */
describe('Payments and appointments — whether the list covers every branch (bug 72)', () => {
  const S = String(Date.now());
  const COVER = '[.meta.covers_every_branch, (.data | length)] | map(tostring) | join(",")';
  const LISTS = ['/app/payments', '/app/appointments'];

  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let vesu = '';
  let adajan = '';
  let farhan = '';

  /** Farhan's rows on both lists as `role` reads them: whether they cover every branch, how many. */
  async function expectCover(role: AppFixtureRole, want: string, query = ''): Promise<void> {
    const member = new AppFlow(app, fixture).as(role);
    for (const list of LISTS) {
      const label = `${role} ${list}${query}`;
      await member.expect(200, label, 'GET', `${list}?contact_id=${farhan}${query}`);
      member.expectValue(label, COVER, want);
    }
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    ({ vesu, adajan } = fixture.branches);
    await owner.expect(200, 'Farhan', 'POST', '/app/contacts', {
      first_name: 'Farhan',
      phones: [{ phone: `+913${S.slice(-7)}01`, is_primary: true }],
    });
    farhan = owner.last('.data.id');
    await owner.expect(200, 'a receipt at Adajan', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: adajan,
      contact_id: farhan,
      splits: [{ mode: 'cash', amount: 100 }],
    });
    await owner.expect(200, 'a visit at Adajan, cancelled', 'POST', '/app/appointments', {
      contact_id: farhan,
      branch_id: adajan,
      // Any doctor who works at Adajan: the admin reads every branch (bug 202)
      doctor_membership_id: fixture.members.admin.membershipPublicId,
      appointment_date: workingCalendarDay(fixture, 3),
      start_time: '11:00',
      service_label: 'Consultation',
    });
    // A branch with a coming visit does not close
    const visit = owner.last('.data.id');
    await owner.expect(200, 'cancel it', 'POST', `/app/appointments/${visit}/cancel`, {
      cancel_reason: 'patient_asked',
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('the Owner: every branch — and not once one branch is picked', async () => {
    await expectCover('owner', 'true,1');
    await expectCover('owner', 'false,0', `&branch_id=${vesu}`);
    await expectCover('owner', 'false,1', `&branch_id=${adajan}`);
  });

  it('staff of one branch: not every branch, and nothing of the other', async () => {
    await expectCover('front_desk', 'false,0');
    await expectCover('front_desk', 'false,0', `&branch_id=${adajan}`);
  });

  it('appointments: several branches in `branch_ids` cover every one only when all are picked', async () => {
    const pick = (ids: string[]) =>
      `/app/appointments?contact_id=${farhan}&branch_ids=${ids.join(',')}`;
    await owner.expect(200, 'both', 'GET', pick([vesu, adajan]));
    owner.expectValue('the Owner, both branches', COVER, 'true,1');
    await owner.expect(200, 'Vesu', 'GET', pick([vesu]));
    owner.expectValue('the Owner, one of them', COVER, 'false,0');
    const member = new AppFlow(app, fixture).as('front_desk');
    await member.expect(200, 'both', 'GET', pick([vesu, adajan]));
    member.expectValue('staff of one branch, both picked', COVER, 'false,0');
  });

  it('a filter that names no record here answers false, an unknown branch like an unseen one', async () => {
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Removed',
      phones: [{ phone: `+913${S.slice(-7)}02`, is_primary: true }],
    });
    const removed = owner.last('.data.id');
    await owner.expect(204, 'removed', 'DELETE', `/app/contacts/${removed}?reason=mistake`);
    for (const role of ['owner', 'front_desk'] as const) {
      const member = new AppFlow(app, fixture).as(role);
      for (const list of ['/app/invoices', ...LISTS]) {
        await member.expect(200, `${role} ${list}`, 'GET', `${list}?contact_id=${removed}`);
        member.expectValue(`${role} ${list}: a removed contact`, COVER, 'false,0');
      }
    }

    const unknown = `${adajan.slice(0, -4)}zzzz`;
    const member = new AppFlow(app, fixture).as('front_desk');
    const answers: unknown[] = [];
    for (const branch of [unknown, adajan]) {
      await member.expect(200, 'a branch', 'GET', `/app/appointments?branch_id=${branch}`);
      member.expectValue('not covered', COVER, 'false,0');
      const { meta } = member.lastBody() as { meta: Record<string, unknown> };
      answers.push({ ...meta, request_id: null });
    }
    expect(answers[0], 'nothing tells the two apart').toEqual(answers[1]);
  });

  it('an API key: every branch only with branch:read', async () => {
    const steppedUp = new AppFlow(app, fixture).withToken(
      await generateTestToken({
        userId: fixture.members.owner.userPublicId,
        organizationPublicId: fixture.organization.publicId,
        stepUp: true,
      }),
    );
    const keyWith = async (scopes: string[]) => {
      await steppedUp.expect(200, 'a key', 'POST', '/tenancy/organization/api-keys', {
        name: `Key ${scopes.length}`,
        scopes,
      });
      return steppedUp.last('.data.raw_key');
    };
    const reads = ['payment:read', 'appointment:read'];
    for (const { key, want } of [
      { key: await keyWith(reads), want: { covers: false, rows: 0 } },
      { key: await keyWith([...reads, 'branch:read']), want: { covers: true, rows: 1 } },
    ]) {
      for (const list of ['/app/invoices', ...LISTS]) {
        const response = await injectRoute(app, {
          method: 'GET',
          url: testApiPath(`${list}?contact_id=${farhan}`),
          headers: { 'x-api-key': key },
        });
        expect(response.statusCode, response.body).toBe(200);
        const body = response.json() as { data: unknown[]; meta: Record<string, unknown> };
        // Farhan has no bill
        const rows = list === '/app/invoices' ? 0 : want.rows;
        expect([body.meta.covers_every_branch, body.data.length], list).toEqual([
          want.covers,
          rows,
        ]);
      }
    }
  });

  it("the store's payments answer it as the ledger does", async () => {
    for (const [role, want] of [
      ['owner', 'true'],
      ['pharmacist', 'false'],
    ] as const) {
      const member = new AppFlow(app, fixture).as(role);
      await member.expect(200, role, 'GET', '/app/medical-payments');
      member.expectValue(role, '.meta.covers_every_branch', want);
    }
  });

  it('a closed branch counts: covered by who works there too, not by who does not', async () => {
    await grantTestBranchMember({
      branchId: fixture.branchIds.adajan,
      membershipId: fixture.members.counsellor.membershipId,
      organizationId: fixture.organization.id,
    });
    await owner.expect(200, 'Adajan closes', 'PATCH', `/app/branches/${adajan}`, {
      is_active: false,
    });
    await expectCover('owner', 'true,1');
    await expectCover('counsellor', 'true,1');
    await expectCover('counsellor', 'false,0', `&branch_id=${vesu}`);
    await expectCover('front_desk', 'false,0');
  });
});
