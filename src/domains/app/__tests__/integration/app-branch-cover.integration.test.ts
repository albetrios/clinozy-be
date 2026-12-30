import { afterAll, beforeAll, describe, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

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
      doctor_membership_id: fixture.members.doctor.membershipPublicId,
      appointment_date: calendarDay(fixture, 3),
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
