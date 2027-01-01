import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Packages refunded before the change (iteration fix-refunds-credits-and-package-changes, bug 145,
 * RC5 — past records are left, not repaired): before `cancel_sessions`, a refund wrote a credit
 * note that named no package and staff lowered the package's sessions by hand (PK6). Such a
 * package — `sessions_cancelled` 0, no credit note pointing at it — reads, filters and edits as
 * before, a session on nothing left is refused as before, and taking its old refund back or
 * bringing it back again never touches its sessions and never fails.
 */
describe('Patient packages — a package refunded before the change reads and edits as before (bug 145)', () => {
  const S = String(Date.now());
  const digits = `8${S.slice(-7)}`;
  /** A package as `total/used/left/cancelled/status`. */
  const PACKAGE =
    '[.sessions_total, .sessions_used, .sessions_left, .sessions_cancelled, .status] | map(tostring) | join("/")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let pack = '';
  let file = '';
  let bought = '';
  let refund = '';
  let people = 0;

  /** The package from the single read, the list and the Packages tab, which must agree. */
  async function packageOf(): Promise<string> {
    await flow.expect(200, 'the read', 'GET', `/app/patients/${file}/offerings/${bought}`);
    const single = flow.last(`.data | ${PACKAGE}`);
    await flow.expect(200, 'the list', 'GET', `/app/patients/${file}/offerings`);
    const listed = flow.last(`.data[] | select(.id == "${bought}") | ${PACKAGE}`);
    await flow.expect(200, 'packages', 'GET', `/app/patients/${file}/offerings?is_package=true`);
    const tab = flow.last(`.data[] | select(.id == "${bought}") | ${PACKAGE}`);
    expect([listed, tab], 'the list and the Packages tab agree with the read').toEqual([
      single,
      single,
    ]);
    return single;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'a 4-pack', 'POST', '/app/offerings', {
      name: `Peel pack ${S}`,
      category: 'package',
      price: 4000,
      sessions: 4,
      gst_percent: 0,
    });
    pack = flow.last('.data.id');

    // A 4-pack sold and paid, one session used, then refunded the way it was done before
    people += 1;
    await flow.expect(200, 'contact', 'POST', '/app/contacts', {
      first_name: 'Rupa',
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, 'file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    file = flow.last('.data.id');
    await flow.expect(200, 'a 4-pack bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: pack, quantity: 1 }],
    });
    const invoice = flow.last('.data.id');
    await flow.expect(200, 'paid in full', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      invoice_id: invoice,
      splits: [{ mode: 'cash', amount: 4000 }],
    });
    await flow.expect(200, 'the package', 'GET', `/app/patients/${file}/offerings`);
    bought = flow.last('.data[0].id');
    await flow.expect(200, 'one session', 'POST', `/app/patients/${file}/treatments`, {
      name: 'Peel',
      patient_offering_id: bought,
    });
    await flow.expect(
      200,
      'the old refund: no cancel_sessions',
      'POST',
      `/app/invoices/${invoice}/credit-notes`,
      {
        amount: 3000,
        reason: 'Package cancelled',
        splits: [{ mode: 'cash', amount: 3000 }],
      },
    );
    refund = flow.last('.data.payment_id');
    await flow.expect(
      200,
      'staff lowered it by hand (PK6)',
      'PATCH',
      `/app/patients/${file}/offerings/${bought}`,
      {
        sessions_total: 1,
      },
    );
    // The rows exactly as the previous release left them: no count, no link
    await operatorQuery`
      UPDATE app.patient_offerings SET sessions_cancelled = 0 WHERE public_id = ${bought}`;
    await operatorQuery`
      UPDATE app.invoice_credit_notes SET patient_offering_id = NULL, sessions_cancelled = 0
      WHERE invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${invoice})`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('reads as before: 1 sold left, 1 used, nothing left, used up, 0 cancelled', async () => {
    expect(await packageOf()).toBe('1/1/0/0/used_up');
    const session = await new AppFlow(app, fixture)
      .as('owner')
      .call('POST', `/app/patients/${file}/treatments`, {
        name: 'Peel',
        patient_offering_id: bought,
      });
    expect(
      `${session.status} ${jsonQuery(session.body as never, '.error.reason')}`,
      'a session on nothing left is refused as before',
    ).toBe('409 offering_used_up');
  });

  it('edits as before: its expiry, raising and lowering its sessions', async () => {
    await flow.expect(200, 'the read', 'GET', `/app/patients/${file}/offerings/${bought}`);
    await flow.expect(200, 'a new expiry', 'PATCH', `/app/patients/${file}/offerings/${bought}`, {
      valid_until: '2099-12-31',
      expected_updated_at: flow.last('.data.updated_at'),
    });
    flow.expectValue('the expiry', '.data.valid_until', '2099-12-31');
    flow.expectValue('the sessions untouched', `.data | ${PACKAGE}`, '1/1/0/0/used_up');
    await flow.expect(200, 'raise to 3', 'PATCH', `/app/patients/${file}/offerings/${bought}`, {
      sessions_total: 3,
    });
    expect(await packageOf()).toBe('3/1/2/0/active');
    await flow.expect(200, 'back to 1', 'PATCH', `/app/patients/${file}/offerings/${bought}`, {
      sessions_total: 1,
    });
    expect(await packageOf()).toBe('1/1/0/0/used_up');
    await flow.expect(
      400,
      'below what is used',
      'PATCH',
      `/app/patients/${file}/offerings/${bought}`,
      {
        sessions_total: 0,
      },
    );
  });

  it('its old refund taken back and brought back again never touches the sessions', async () => {
    await flow.expect(
      204,
      'delete the old refund',
      'DELETE',
      `/app/payments/${refund}?reason=mistake`,
    );
    expect(await packageOf(), 'no link: the sessions stay').toBe('1/1/0/0/used_up');
    await flow.expect(200, 'restore it', 'POST', `/app/payments/${refund}/restore`);
    expect(await packageOf(), 'and stay again').toBe('1/1/0/0/used_up');
  });
});
