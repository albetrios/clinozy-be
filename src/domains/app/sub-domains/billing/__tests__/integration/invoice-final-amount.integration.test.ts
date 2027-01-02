import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** The sum of rupee amounts, in whole paise. */
function paiseSum(amounts: readonly number[]): number {
  return amounts.reduce((total, amount) => total + Math.round(amount * 100), 0);
}

/** `YYYY-MM`, `offset` months from this one. */
function monthFromNow(offset: number): string {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 7);
}

/**
 * A line's agreed final amount (iteration fix-refunds-credits-and-package-changes, bug 185, RC14,
 * RC15, A-10): a Final typed on a bill or a medicine sale line is sent as `final_amount` and kept to
 * the paisa — the bill, its GST and what paying it in full means agree with it — while a line sent
 * with a percent, and every line saved before, is priced as it always was.
 */
describe('Invoices — a line keeps its agreed final amount (bug 185)', () => {
  const S = String(Date.now());
  const T = `f${S}`;
  const LINE = '.data.items[0]';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let contact = '';
  let peel = '';
  let pack = '';

  /** A one-line peel bill (₹3,500 + 18%) with the given line fields; its id. */
  async function peelBill(label: string, fields: Record<string, unknown>): Promise<string> {
    await flow.expect(200, label, 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: peel, quantity: 1, ...fields }],
    });
    return flow.last('.data.id');
  }

  /** The stored line of a bill, as the previous release reads it: `percent,final,amount`. */
  async function storedLine(invoice: string): Promise<string> {
    const rows = await operatorQuery<{ row: string }[]>`
      SELECT concat_ws(',', item.discount_percent, coalesce(item.final_amount::text, 'null'), item.amount) AS row
      FROM app.invoice_items AS item
      JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
      WHERE invoice.public_id = ${invoice}
      ORDER BY item.line_number`;
    return rows.map((row) => row.row).join(' | ');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Padma',
      last_name: T,
      phones: [{ phone: `+917${S.slice(-7)}85`, is_primary: true }],
    });
    contact = flow.last('.data.id');
    await flow.expect(200, 'their patient file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    await flow.expect(200, 'a chemical peel at ₹3,500 + 18%', 'POST', '/app/offerings', {
      name: `Chemical peel ${T}`,
      category: 'treatment',
      price: 3500,
      gst_percent: 18,
      is_gst_inclusive: false,
    });
    peel = flow.last('.data.id');
    await flow.expect(200, 'a peel pack at ₹12,000 + 18%', 'POST', '/app/offerings', {
      name: `Peel pack ${T}`,
      category: 'treatment',
      price: 12_000,
      gst_percent: 18,
      is_gst_inclusive: false,
    });
    pack = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a typed Final of ₹4,000 is a ₹4,000.00 bill; ₹4,000 paid makes it fully paid (A-10)', async () => {
    await flow.expect(200, 'bill at Final 4000, paid 4000', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: peel, quantity: 1, final_amount: 4000 }],
      payment: { splits: [{ mode: 'cash', amount: 4000 }] },
    });
    const bill = flow.last('.data.id');
    flow.expectValue('the total', '.data.total', 4000);
    flow.expectValue('fully paid', '.data.payment_status', 'paid');
    flow.expectValue('the line keeps its final', `${LINE}.final_amount`, 4000);
    flow.expectValue('the line comes to it', `${LINE}.amount`, 4000);
    flow.expectValue('the percent shown is derived', `${LINE}.discount_percent`, 3.15);
    expect(
      paiseSum([
        Number(flow.last(`${LINE}.taxable_amount`)),
        Number(flow.last(`${LINE}.gst_amount`)),
      ]),
      'taxable + GST is the final',
    ).toBe(400_000);
    await flow.expect(200, 'read back', 'GET', `/app/invoices/${bill}`);
    flow.expectValue(
      'the read agrees',
      `[.data.total, ${LINE}.final_amount] | join(",")`,
      '4000,4000',
    );
    // The previous release reads the percent column during the deploy: it holds the derived 3.15
    expect(await storedLine(bill)).toBe('3.15,4000.00,4000.00');
  });

  it('₹12,500 and ₹13,000 on ₹12,000 + 18% stay exact; the preview agrees', async () => {
    for (const finalAmount of [12_500, 13_000]) {
      await flow.expect(200, `preview ${finalAmount}`, 'POST', '/app/invoices/preview', {
        branch_id: vesu,
        contact_id: contact,
        items: [{ offering_id: pack, quantity: 1, final_amount: finalAmount }],
      });
      flow.expectValue('the preview total', '.data.total', finalAmount);
      flow.expectValue('the preview line', `${LINE}.final_amount`, finalAmount);
      await flow.expect(200, `bill ${finalAmount}`, 'POST', '/app/invoices', {
        branch_id: vesu,
        contact_id: contact,
        items: [{ offering_id: pack, quantity: 1, final_amount: finalAmount }],
      });
      flow.expectValue('the bill total', '.data.total', finalAmount);
    }
  });

  it('refuses a final with a percent, above the full price, or negative (400)', async () => {
    for (const [label, fields] of [
      ['with a percent', { final_amount: 4000, discount_percent: 3.15 }],
      ['above ₹4,130', { final_amount: 4130.01 }],
      ['negative', { final_amount: -1 }],
    ] as const) {
      await flow.expect(400, label, 'POST', '/app/invoices', {
        branch_id: vesu,
        contact_id: contact,
        items: [{ offering_id: peel, quantity: 1, ...fields }],
      });
    }
    await flow.expect(400, 'above the full price', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: peel, quantity: 1, final_amount: 4130.01 }],
    });
    flow.expectValue('names the line', '.error.errors[0].field', 'items/0');
    flow.expectValue(
      'shows the full price as money',
      '.error.errors[0].message',
      `Chemical peel ${T}: the final is more than its full price of ₹4,130.00`,
    );
    await peelBill('the full price itself is fine', { final_amount: 4130 });
    flow.expectValue('no discount', `${LINE}.discount_amount`, 0);
  });

  it('a bill sent with a percent, and one saved before the change, read and edit as before', async () => {
    const byPercent = await peelBill('by percent', { discount_percent: 3.15 });
    flow.expectValue('the percent path is unchanged', '.data.total', 3999.91);
    flow.expectValue('no final', `${LINE}.final_amount`, 'null');
    // A line the previous release wrote: the column is simply not set
    await operatorQuery`
      UPDATE app.invoice_items SET final_amount = NULL
      WHERE invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${byPercent})`;
    await flow.expect(200, 'read', 'GET', `/app/invoices/${byPercent}`);
    flow.expectValue(
      'reads as before',
      `[.data.total, ${LINE}.final_amount] | join(",")`,
      '3999.91,',
    );
    await flow.expect(200, 'an unrelated change', 'PATCH', `/app/invoices/${byPercent}`, {
      remark: 'called back',
      expected_updated_at: flow.last('.data.updated_at'),
    });
    flow.expectValue('its total never moves', '.data.total', 3999.91);
    expect(await storedLine(byPercent)).toBe('3.15,null,3999.91');
  });

  it('an edit keeps the final, replaces it, or a percent sent later clears it', async () => {
    const bill = await peelBill('Final 4000', { final_amount: 4000 });
    const line = flow.last(`${LINE}.id`);
    const stamp = () => flow.last('.data.updated_at');

    await flow.expect(200, 'an unrelated change', 'PATCH', `/app/invoices/${bill}`, {
      remark: 'kept',
      expected_updated_at: stamp(),
    });
    flow.expectValue(
      'kept without items',
      `[.data.total, ${LINE}.final_amount] | join(",")`,
      '4000,4000',
    );
    await flow.expect(200, 'the line sent as it is', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 1 }],
      expected_updated_at: stamp(),
    });
    flow.expectValue(
      'kept with the line',
      `[.data.total, ${LINE}.final_amount] | join(",")`,
      '4000,4000',
    );
    await flow.expect(200, 'a new final', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 1, final_amount: 3800 }],
      expected_updated_at: stamp(),
    });
    flow.expectValue('replaced', `[.data.total, ${LINE}.final_amount] | join(",")`, '3800,3800');
    await flow.expect(200, 'two of them now', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 2 }],
      expected_updated_at: stamp(),
    });
    flow.expectValue(
      'another quantity drops to the derived percent',
      `[${LINE}.final_amount, ${LINE}.discount_percent] | map(tostring) | join(",")`,
      'null,7.99',
    );
    await flow.expect(200, 'back to one, at a final', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 1, final_amount: 4000 }],
      expected_updated_at: stamp(),
    });
    await flow.expect(200, 'a percent typed later', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 1, discount_percent: 10 }],
      expected_updated_at: stamp(),
    });
    flow.expectValue(
      'the percent clears the final',
      `[.data.total, ${LINE}.final_amount] | map(tostring) | join(",")`,
      '3717,null',
    );
    expect(await storedLine(bill)).toBe('10.00,null,3717.00');
  });

  it('an older tab that sends back the stored percent keeps the final; another percent clears it', async () => {
    // The previous release (and an older website tab) sends every kept line with its discount_percent
    await flow.expect(200, 'Final 4000, paid 4000', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: peel, quantity: 1, final_amount: 4000 }],
      payment: { splits: [{ mode: 'cash', amount: 4000 }] },
    });
    const paid = flow.last('.data.id');
    await flow.expect(200, 'the paid bill sent back at 3.15%', 'PATCH', `/app/invoices/${paid}`, {
      items: [{ id: flow.last(`${LINE}.id`), quantity: 1, discount_percent: 3.15 }],
      expected_updated_at: flow.last('.data.updated_at'),
    });
    flow.expectValue(
      'the paid bill keeps its final',
      `[.data.total, ${LINE}.final_amount] | join(",")`,
      '4000,4000',
    );
    expect(await storedLine(paid)).toBe('3.15,4000.00,4000.00');

    const bill = await peelBill('Final 4000', { final_amount: 4000 });
    const line = flow.last(`${LINE}.id`);
    await flow.expect(200, 'sent back at its stored 3.15%', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 1, discount_percent: 3.15 }],
      expected_updated_at: flow.last('.data.updated_at'),
    });
    flow.expectValue(
      'the final is kept',
      `[.data.total, ${LINE}.final_amount] | join(",")`,
      '4000,4000',
    );
    await flow.expect(200, 'sent at 10%', 'PATCH', `/app/invoices/${bill}`, {
      items: [{ id: line, quantity: 1, discount_percent: 10 }],
      expected_updated_at: flow.last('.data.updated_at'),
    });
    flow.expectValue(
      'another percent clears the final',
      `[.data.total, ${LINE}.final_amount] | map(tostring) | join(",")`,
      '3717,null',
    );
  });

  it('a retry with the same idempotency key stores the bill once', async () => {
    const body = {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: peel, quantity: 1, final_amount: 4000 }],
      remark: `retry ${T}`,
    };
    const key = `final-${S}`;
    const first = await flow.call('POST', '/app/invoices', body, { idempotencyKey: key });
    const again = await flow.call('POST', '/app/invoices', body, { idempotencyKey: key });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(jsonQuery(again.body, '.data.id')).toBe(jsonQuery(first.body, '.data.id'));
    const rows = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.invoices WHERE remark = ${`retry ${T}`}`;
    expect(rows[0]?.count).toBe(1);
  });

  it('two people edit the same bill at once: one lands, the other is refused as stale', async () => {
    const bill = await peelBill('Final 4000', { final_amount: 4000 });
    const line = flow.last(`${LINE}.id`);
    const stamp = flow.last('.data.updated_at');
    const answers = await Promise.all(
      [3800, 3900].map((finalAmount) =>
        flow.call('PATCH', `/app/invoices/${bill}`, {
          items: [{ id: line, quantity: 1, final_amount: finalAmount }],
          expected_updated_at: stamp,
        }),
      ),
    );
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const landed = answers.find((answer) => answer.status === 200)!;
    await flow.expect(200, 'read', 'GET', `/app/invoices/${bill}`);
    flow.expectValue('the winner is stored', '.data.total', jsonQuery(landed.body, '.data.total'));
  });

  it('a medicine sale line keeps its final across the batches it draws (RC15)', async () => {
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    const maker = flow.last('.data.id');
    const expiry = monthFromNow(20);
    await flow.expect(200, 'a medicine in two batches at two MRPs', 'POST', '/app/medicines', {
      name: `Cream ${T}`,
      manufacturer_id: maker,
      mrp: 120,
      gst_percent: 12,
      batches: [
        { batch_number: 'A1', expiry_month: expiry, quantity: 1, purchase_rate: 60, mrp: 100 },
        { batch_number: 'A2', expiry_month: monthFromNow(22), quantity: 5, purchase_rate: 60 },
      ],
    });
    const medicine = flow.last('.data.id');
    await flow.expect(400, 'a final with a percent', 'POST', '/app/medical-sales', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ medicine_id: medicine, quantity: 3, final_amount: 300, discount_percent: 5 }],
    });
    await flow.expect(400, 'a final above ₹340', 'POST', '/app/medical-sales', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ medicine_id: medicine, quantity: 3, final_amount: 340.01 }],
    });
    await flow.expect(200, 'three packs for ₹300, paid ₹300', 'POST', '/app/medical-sales', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ medicine_id: medicine, quantity: 3, final_amount: 300 }],
      payment: { splits: [{ mode: 'cash', amount: 300 }] },
    });
    flow.expectValue('two lines, one per batch', '.data.items | length', 2);
    const sold = (field: string) =>
      paiseSum(
        flow.last(`[.data.items[].${field}] | map(tostring) | join(",")`).split(',').map(Number),
      );
    expect(sold('amount'), 'they come to ₹300').toBe(30_000);
    expect(sold('final_amount'), 'each keeps its share of the final').toBe(30_000);
    flow.expectValue('paid in full', '.data.status', 'paid');
  });
});
