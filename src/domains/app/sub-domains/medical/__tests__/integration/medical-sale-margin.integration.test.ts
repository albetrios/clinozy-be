import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** The migration's fill of old medicine lines, as the deploy runs it (RC16). */
const BACKFILL = /UPDATE app\.invoice_items AS item[\s\S]*?;/.exec(
  readFileSync('migrations/20270101171738_invoice_items_cost_snapshot.sql', 'utf8'),
)?.[0];

/** `YYYY-MM`, `offset` months from this one. */
function monthFromNow(offset: number): string {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 7);
}

/**
 * A sale's margin (iteration fix-refunds-credits-and-package-changes, bug 207, RC16, RC17): it is
 * the cost the sale had when it was made — buying the batch again at another rate, editing its rate
 * by hand or changing the medicine's units per pack never moves an old sale — and a live return takes
 * its share out (the money given back; the cost only of packs that went back on the shelf), while an
 * undone return no longer does.
 */
describe('Medical store — a sale keeps its margin (bug 207)', () => {
  const S = String(Date.now());
  const T = `m${S}`;
  const MARGIN = '[.data.margin_amount, .data.margin_percent] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let maker = '';
  let supplier = '';
  let buyer = '';
  let names = 0;
  const expiry = monthFromNow(20);

  /** A medicine at ₹100 a pack, no GST, one batch `B1` of `quantity` bought at ₹60. */
  async function medicine(quantity: number): Promise<string> {
    names += 1;
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Cream ${names} ${T}`,
      manufacturer_id: maker,
      mrp: 100,
      gst_percent: 0,
      batches: [{ batch_number: 'B1', expiry_month: expiry, quantity, purchase_rate: 60 }],
    });
    return flow.last('.data.id');
  }

  /** A sale of `quantity` packs paid in full in cash; its id and line. */
  async function paidSale(id: string, quantity: number): Promise<{ sale: string; line: string }> {
    await flow.expect(200, 'sell', 'POST', '/app/medical-sales', {
      branch_id: branch,
      contact_id: buyer,
      items: [{ medicine_id: id, quantity }],
      payment: { splits: [{ mode: 'cash', amount: quantity * 100 }] },
    });
    return { sale: flow.last('.data.id'), line: flow.last('.data.items[0].invoice_item_id') };
  }

  /** The sale's margin as `amount,percent`. */
  async function margin(sale: string): Promise<string> {
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    return flow.last(MARGIN);
  }

  /** Returns `quantity` packs of the sale's line for `reason`, in cash; the return's id. */
  async function giveBack(options: {
    sale: string;
    line: string;
    quantity: number;
    reason: string;
  }): Promise<string> {
    await flow.expect(200, 'return', 'POST', `/app/medical-sales/${options.sale}/returns`, {
      items: [{ invoice_item_id: options.line, quantity: options.quantity }],
      reason: options.reason,
      refund_mode: 'cash',
    });
    return flow.last('.data.returns[-1].id');
  }

  /** Sets the one batch of medicine `id` to `rate`, keeping its `quantity`. */
  async function editRate(options: { id: string; quantity: number; rate: number }): Promise<void> {
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${options.id}`);
    const batch = flow.last('.data.batches[0].id');
    await flow.expect(200, 'edit the rate', 'PATCH', `/app/medicines/${options.id}`, {
      batches: [
        {
          id: batch,
          batch_number: 'B1',
          expiry_month: expiry,
          quantity: options.quantity,
          purchase_rate: options.rate,
        },
      ],
      expected_updated_at: flow.last('.data.updated_at'),
    });
  }

  /** Empties the sale's frozen cost — a line as the previous release (or an old sale) left it. */
  async function forgetCost(sale: string): Promise<void> {
    await operatorQuery`
      UPDATE app.invoice_items SET purchase_rate = NULL, units_per_pack = NULL
      WHERE invoice_id = (SELECT invoice_id FROM app.medical_sales WHERE public_id = ${sale})`;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    maker = flow.last('.data.id');
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', {
      name: `Shree ${T}`,
      manufacturer_ids: [maker],
    });
    supplier = flow.last('.data.id');
    await flow.expect(200, 'a buyer', 'POST', '/app/contacts', {
      first_name: 'Asha',
      last_name: T,
      phones: [{ phone: `+917${S.slice(-7)}32`, is_primary: true }],
    });
    buyer = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('the batch bought again at another rate: the old sale keeps its margin, a new one uses the new rate', async () => {
    const id = await medicine(5);
    const { sale } = await paidSale(id, 2);
    expect(await margin(sale), 'at sale: 200 − 2 × 60').toBe('80,40');

    await flow.expect(200, 'an order at ₹90', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [{ medicine_id: id, quantity: 5, rate: 90 }],
    });
    const order = flow.last('.data.id');
    const orderLine = flow.last('.data.items[0].id');
    await flow.expect(
      200,
      'receive into B1',
      'POST',
      `/app/medical-purchase-orders/${order}/receive`,
      {
        items: [{ id: orderLine, batch_number: 'B1', expiry_month: expiry }],
      },
    );
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${id}`);
    flow.expectValue(
      'one batch B1, now at ₹90',
      '[.data.batches[] | "\\(.batch_number):\\(.purchase_rate)"] | join(",")',
      'B1:90',
    );

    expect(await margin(sale), 'the old sale did not move').toBe('80,40');
    const later = await paidSale(id, 2);
    expect(await margin(later.sale), 'a new sale: 200 − 2 × 90').toBe('20,10');
  });

  it("the medicine's units per pack changed: the old sale keeps its margin and its units", async () => {
    const id = await medicine(2);
    const { sale } = await paidSale(id, 2);
    expect(await margin(sale)).toBe('80,40');
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${id}`);
    await flow.expect(200, 'units 1 → 10', 'PATCH', `/app/medicines/${id}`, {
      units_per_pack: 10,
      expected_updated_at: flow.last('.data.updated_at'),
    });
    expect(await margin(sale), 'not 200 − 2 × 6').toBe('80,40');
    flow.expectValue('the line still counts whole packs', '.data.items[0].units_per_pack', 1);
  });

  it("the batch's rate edited by hand: the old sale keeps its margin", async () => {
    const id = await medicine(5);
    const { sale } = await paidSale(id, 2);
    expect(await margin(sale)).toBe('80,40');
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${id}`);
    const batch = flow.last('.data.batches[0].id');
    await flow.expect(200, 'rate 60 → 95', 'PATCH', `/app/medicines/${id}`, {
      batches: [
        { id: batch, batch_number: 'B1', expiry_month: expiry, quantity: 3, purchase_rate: 95 },
      ],
      expected_updated_at: flow.last('.data.updated_at'),
    });
    expect(await margin(sale), 'not 200 − 2 × 95').toBe('80,40');
  });

  it('a return takes its share out; an undone return no longer does', async () => {
    const id = await medicine(10);
    const { sale, line } = await paidSale(id, 5);
    expect(await margin(sale), '500 − 5 × 60').toBe('200,40');

    const returned = await giveBack({ sale, line, quantity: 2, reason: 'unused' });
    expect(await margin(sale), 'back on the shelf: (500 − 200) − 3 × 60').toBe('120,40');

    await flow.expect(200, 'undo', 'POST', `/app/medical-sales/${sale}/returns/${returned}/undo`, {
      reason: 'mistake',
    });
    expect(await margin(sale), 'undone: as sold').toBe('200,40');
  });

  it('a written-off return: the money goes back, the cost of the packs stays', async () => {
    const id = await medicine(10);
    const { sale, line } = await paidSale(id, 5);
    await giveBack({ sale, line, quantity: 1, reason: 'damaged' });
    expect(await margin(sale), '(500 − 100) − 5 × 60').toBe('100,25');
  });

  it("a line the previous release wrote (no frozen cost) reads today's rate and pack size", async () => {
    const id = await medicine(5);
    const { sale } = await paidSale(id, 2);
    await forgetCost(sale);
    expect(await margin(sale), 'the same as before the fix').toBe('80,40');
    await editRate({ id, quantity: 3, rate: 90 });
    expect(await margin(sale), "falls back to today's rate: 200 − 2 × 90").toBe('20,10');
  });

  it('old sales are frozen by the migration at what they show today', async () => {
    expect(BACKFILL, 'the fill in the migration').toBeDefined();
    const id = await medicine(5);
    const { sale } = await paidSale(id, 2);
    await forgetCost(sale);
    await editRate({ id, quantity: 3, rate: 70 });
    expect(await margin(sale), 'before the deploy: 200 − 2 × 70').toBe('60,30');

    await operatorQuery.unsafe(BACKFILL ?? '');
    expect(await margin(sale), 'the deploy moves nothing shown').toBe('60,30');
    const [line] = await operatorQuery<{ purchase_rate: string; units_per_pack: number }[]>`
      SELECT purchase_rate, units_per_pack FROM app.invoice_items
      WHERE invoice_id = (SELECT invoice_id FROM app.medical_sales WHERE public_id = ${sale})`;
    expect(line, 'frozen at today’s values').toEqual({ purchase_rate: '70.00', units_per_pack: 1 });

    await editRate({ id, quantity: 3, rate: 95 });
    expect(await margin(sale), 'and never moves again').toBe('60,30');
    await operatorQuery.unsafe(BACKFILL ?? '');
    expect(await margin(sale), 'a second run changes nothing').toBe('60,30');
  });
});
