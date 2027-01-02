import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** `YYYY-MM`, `offset` months from this one. */
function monthFromNow(offset: number): string {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 7);
}

/**
 * The lowest price rule with a typed Final (iteration fix-refunds-credits-and-package-changes,
 * bug 185, must-not-break "the lowest price rule stays"): a line's net per unit — after its
 * discount, before GST — may not go below its offering's lowest price (B10), also when the discount
 * comes from a `final_amount`. A final below is a 400 `below_lowest_price` on `items/<n>` on create,
 * change and preview, and nothing is written; a final at or above is kept exactly. Medicines have no
 * lowest price: a medicine sale's final is bounded only by its full price.
 */
describe('Invoices — a typed Final keeps the lowest price rule (bug 185)', () => {
  const S = String(Date.now());
  const T = `l${S}`;
  const LINE = '.data.items[0]';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let contact = '';
  let peel = '';

  /** A bill body: one peel at `finalAmount`. */
  function peelAt(finalAmount: number): Record<string, unknown> {
    return {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: peel, quantity: 1, final_amount: finalAmount }],
    };
  }

  /** The number of the contact's bills. */
  async function billCount(): Promise<number> {
    await flow.expect(200, 'their bills', 'GET', `/app/invoices?contact_id=${contact}`);
    return Number(flow.last('.data | length'));
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Lata',
      last_name: T,
      phones: [{ phone: `+917${S.slice(-7)}63`, is_primary: true }],
    });
    contact = flow.last('.data.id');
    await flow.expect(200, 'their patient file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    await flow.expect(200, 'a peel at ₹3,500 + 18%, lowest ₹3,000', 'POST', '/app/offerings', {
      name: `Chemical peel ${T}`,
      category: 'treatment',
      price: 3500,
      min_price: 3000,
      gst_percent: 18,
      is_gst_inclusive: false,
    });
    peel = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a final below the lowest price (₹3,539 < ₹3,000 + 18%) is a 400 on the line; nothing is written', async () => {
    const before = await billCount();
    await flow.expect(400, 'create at ₹3,539', 'POST', '/app/invoices', peelAt(3539));
    flow.expectValue('why', '.error.reason', 'below_lowest_price');
    flow.expectValue('names the line', '.error.errors[0].field', 'items/0');
    await flow.expect(400, 'preview at ₹3,539', 'POST', '/app/invoices/preview', peelAt(3539));
    flow.expectValue('the preview refuses it too', '.error.reason', 'below_lowest_price');
    expect(await billCount(), 'no bill written').toBe(before);
  });

  it('a final at the lowest price and above is saved exactly: total = the typed final', async () => {
    for (const finalAmount of [3540, 3999, 4000]) {
      await flow.expect(
        200,
        `create at ${finalAmount}`,
        'POST',
        '/app/invoices',
        peelAt(finalAmount),
      );
      flow.expectValue('the total is the final', '.data.total', finalAmount);
      flow.expectValue('the line keeps it', `${LINE}.final_amount`, finalAmount);
      flow.expectValue('the line comes to it', `${LINE}.amount`, finalAmount);
    }
  });

  it('a change to a final below is a 400 and the bill stays; a change to one above is exact', async () => {
    await flow.expect(200, 'a bill at ₹4,000', 'POST', '/app/invoices', peelAt(4000));
    const bill = flow.last('.data.id');
    const line = flow.last(`${LINE}.id`);
    const updatedAt = flow.last('.data.updated_at');
    await flow.expect(400, 'change to ₹3,000', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, offering_id: peel, quantity: 1, final_amount: 3000 }],
      expected_updated_at: updatedAt,
    });
    flow.expectValue('why', '.error.reason', 'below_lowest_price');
    await flow.expect(400, 'the change preview agrees', 'POST', `/app/invoices/${bill}/preview`, {
      items: [{ id: line, offering_id: peel, quantity: 1, final_amount: 3000 }],
    });
    flow.expectValue('why', '.error.reason', 'below_lowest_price');
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${bill}`);
    flow.expectValue('unchanged', '.data.total', 4000);
    await flow.expect(200, 'change to ₹3,600', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, offering_id: peel, quantity: 1, final_amount: 3600 }],
      expected_updated_at: flow.last('.data.updated_at'),
    });
    flow.expectValue('exact', '.data.total', 3600);
  });

  it('a medicine sale has no lowest price: a final well under its MRP is kept exactly', async () => {
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    const maker = flow.last('.data.id');
    await flow.expect(200, 'a medicine at ₹100', 'POST', '/app/medicines', {
      name: `Cream ${T}`,
      manufacturer_id: maker,
      mrp: 100,
      gst_percent: 12,
      batches: [
        { batch_number: 'B1', expiry_month: monthFromNow(20), quantity: 5, purchase_rate: 60 },
      ],
    });
    const medicine = flow.last('.data.id');
    await flow.expect(
      200,
      'three packs for ₹150 (under their cost)',
      'POST',
      '/app/medical-sales',
      {
        branch_id: vesu,
        contact_id: contact,
        items: [{ medicine_id: medicine, quantity: 3, final_amount: 150 }],
      },
    );
    flow.expectValue('the line keeps it', `${LINE}.final_amount`, 150);
    flow.expectValue('the bill is the final', '.data.invoice.total', 150);
  });
});
