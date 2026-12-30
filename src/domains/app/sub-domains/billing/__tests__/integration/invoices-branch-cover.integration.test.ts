import { afterAll, beforeAll, describe, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * `meta.covers_every_branch` of `GET /app/invoices` (iteration
 * fix-patient-file-edge-cases-2026-12-30-dkxv, bug 72, PF15, PF16): whether the totals are over every
 * branch of the clinic, so a zero reads "nothing due" only where it is one. The fixture's members work
 * at Vesu only; the Owner and Admin hold `branch:read`.
 */
describe('Invoices — whether the totals cover every branch (bug 72)', () => {
  const S = String(Date.now());
  const COVER =
    '[.meta.due_total, .meta.covers_every_branch, (.data | length)] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let vesu = '';
  let adajan = '';
  let farhan = '';

  /** A flow acting as one fixture member. */
  const as = (role: AppFixtureRole) => new AppFlow(app, fixture).as(role);

  /** Farhan's bills as `role` reads them: what is due, whether that covers every branch, how many. */
  async function expectCover(role: AppFixtureRole, want: string, query = ''): Promise<void> {
    const member = as(role);
    const path = `/app/invoices?contact_id=${farhan}${query}`;
    await member.expect(200, `${role}${query}`, 'GET', path);
    member.expectValue(`${role}${query}`, COVER, want);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = as('owner');
    ({ vesu, adajan } = fixture.branches);
    await owner.expect(200, 'Farhan', 'POST', '/app/contacts', {
      first_name: 'Farhan',
      phones: [{ phone: `+914${S.slice(-7)}01`, is_primary: true }],
    });
    farhan = owner.last('.data.id');
    await owner.expect(200, "Farhan's file", 'POST', '/app/patients', {
      contact_id: farhan,
      home_branch_id: vesu,
    });
    await owner.expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      price: 500,
      gst_percent: 0,
    });
    await owner.expect(200, 'an unpaid bill at Adajan', 'POST', '/app/invoices', {
      branch_id: adajan,
      contact_id: farhan,
      items: [{ offering_id: owner.last('.data.id'), quantity: 1 }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('the Owner and Admin: every branch; with a branch picked, only when all are', async () => {
    for (const role of ['owner', 'admin'] as const) {
      await expectCover(role, '500,true,1');
      await expectCover(role, '0,false,0', `&branch_id=${vesu}`);
      await expectCover(role, '500,false,1', `&branch_id=${adajan}`);
      await expectCover(role, '500,true,1', `&branch_id=${vesu},${adajan}`);
    }
  });

  it("staff of one branch: not every branch, and nothing of the other's bill", async () => {
    for (const role of ['counsellor', 'front_desk', 'accountant'] as const) {
      await expectCover(role, '0,false,0');
      await expectCover(role, '0,false,0', `&branch_id=${vesu},${adajan}`);
    }
  });

  it('staff of all branches without branch:read, and a branch closed since', async () => {
    await grantTestBranchMember({
      branchId: fixture.branchIds.adajan,
      membershipId: fixture.members.counsellor.membershipId,
      organizationId: fixture.organization.id,
    });
    await expectCover('counsellor', '500,true,1');
    await expectCover('counsellor', '0,false,0', `&branch_id=${vesu}`);

    await owner.expect(200, 'Adajan closes', 'PATCH', `/app/branches/${adajan}`, {
      is_active: false,
    });
    await expectCover('owner', '500,true,1');
    await expectCover('counsellor', '500,true,1');
    // Works at every open branch — and still does not see the bill at the closed one
    await expectCover('front_desk', '0,false,0');
  });
});

/** A clinic with one branch: whoever works there sees every bill of the clinic. */
describe('Invoices — a clinic with one branch (bug 72)', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('reads as before for everyone', async () => {
    await operatorQuery`DELETE FROM app.branches WHERE id = ${fixture.branchIds.adajan}`;
    for (const role of ['owner', 'counsellor', 'front_desk', 'accountant'] as const) {
      const member = new AppFlow(app, fixture).as(role);
      await member.expect(200, role, 'GET', '/app/invoices');
      member.expectValue(role, '.meta.covers_every_branch', 'true');
    }
  });
});
