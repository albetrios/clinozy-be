import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Bugs 147, 150 follow-up (lock order): a pending credit is always locked before any invoice. A
 * `take` settled with money holds the credit, then the bill it names; a bill's contact change must
 * take the credits naming the bill before the bill — else the two wait in a circle and Postgres
 * kills one (a 409 `resourceBusy`). Two people at once, many rounds, against the real database.
 */
describe('App — a bill contact change and a take settled with money at once', () => {
  const S = String(Date.now());
  const digits = `6${S.slice(-7)}`;
  const ROUNDS = 14;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let consult = '';
  let people = 0;

  /** A contact with a patient file; the contact's id. */
  async function patient(firstName: string): Promise<string> {
    people += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `file ${firstName}`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    return contact;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'a consult', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 0,
    });
    consult = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it(`${ROUNDS} rounds: never a 409 resourceBusy, and each round ends one way or the other`, async () => {
    const seen: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const first = await patient(`Old${round}`);
      const second = await patient(`New${round}`);
      await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
        branch_id: vesu,
        contact_id: first,
        items: [{ quantity: 1, offering_id: consult }],
      });
      const bill = flow.last('.data.id');
      await flow.expect(200, 'a take for it', 'POST', '/app/pending-credits', {
        direction: 'take',
        amount: 200,
        reason: 'Adjustment',
        contact_id: first,
        invoice_id: bill,
      });
      const take = flow.last('.data.id');
      const [change, settle] = await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call('PATCH', `/app/invoices/${bill}`, { contact_id: second }),
        new AppFlow(app, fixture).as('owner').call('POST', `/app/pending-credits/${take}/settle`, {
          amount: 200,
          method: 'money',
          branch_id: vesu,
          splits: [{ mode: 'cash', amount: 200 }],
        }),
      ]);
      const label = `round ${round}: change ${change.status} ${JSON.stringify(change.body)}; settle ${settle.status} ${JSON.stringify(settle.body)}`;
      expect(settle.status, label).toBe(200);
      expect([200, 400], label).toContain(change.status);

      await flow.expect(200, 'the bill', 'GET', `/app/invoices/${bill}`);
      const billed = flow.last('.data.contact.id');
      const paid = flow.last('.data.paid_amount | tostring');
      await flow.expect(200, 'the credit', 'GET', `/app/pending-credits/${take}`);
      const named = flow.last('.data.invoice_id');
      const status = flow.last('.data.status');
      const payment = jsonQuery(settle.body as never, '.data.payment_ids[0]');
      await flow.expect(200, 'the payment', 'GET', `/app/payments/${payment}`);
      const kind = flow.last('.data.kind');
      expect(status, label).toBe('got_back');
      if (change.status === 200) {
        // The change ran first: the bill is the new contact's, the credit names it no longer,
        // its money is money back — the bill untouched.
        expect([billed, named, kind, paid], label).toEqual([second, 'null', 'money_back', '0']);
        seen.push('change first');
      } else {
        // The settle ran first: a receipt paid the bill, whose contact then could not change.
        expect(jsonQuery(change.body as never, '.error.reason'), label).not.toBe('resource_busy');
        expect([billed, named, kind, paid], label).toEqual([first, bill, 'receipt', '200']);
        seen.push('settle first');
      }
    }
    expect(seen).toHaveLength(ROUNDS);
  }, 120_000);
});
