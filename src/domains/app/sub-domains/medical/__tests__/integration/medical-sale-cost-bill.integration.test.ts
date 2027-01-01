import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  PREVIOUS_RELEASE_TRIGGER,
  withPreviousReleaseTriggers,
} from '@/domains/app/__tests__/factories/app-repair.factory.js';

/** The migration's batched fill of old medicine lines, as the deploy runs it (RC16). */
const BACKFILL = /^DO \$\$[\s\S]*?^\$\$;/m.exec(
  readFileSync('migrations/20270101171741_invoice_items_cost_snapshot_fill.sql', 'utf8'),
)?.[0];

/** `YYYY-MM`, `offset` months from this one. */
function monthFromNow(offset: number): string {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 7);
}

/**
 * A sale's bill and due never depend on its cost (iteration fix-refunds-credits-and-package-changes,
 * bug 207, must-not-break "bills and dues stay as they are"): the cost a line keeps
 * (`purchase_rate`, `units_per_pack`) feeds the margin only. Two sales alike but for the batch's
 * rate bill the same; a sale's bill, its stored lines and the dues list are the same with the cost
 * set, emptied (a line of the previous release), filled by the migration, and after the batch's rate
 * and the medicine's units per pack change. A medicine line the previous release writes without its
 * cost takes it from the trigger (`trg_invoice_items_cost_for_previous_release`); a line written with
 * its cost keeps it as written.
 */
describe('Medical store — a sale’s bill and due never move with its cost (bug 207)', () => {
  const S = String(Date.now());
  const T = `c${S}`;
  const BILL =
    '[.data.subtotal, .data.discount_total, .data.taxable_total, .data.gst_total, .data.total, .data.paid_amount, .data.due_amount] | map(tostring) | join(",")';
  const expiry = monthFromNow(20);

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let maker = '';
  let buyer = '';
  let names = 0;

  /** A medicine at ₹112 a pack, 12% GST inside, one batch `B1` of 10 bought at `rate`. */
  async function medicine(rate: number): Promise<string> {
    names += 1;
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Syrup ${names} ${T}`,
      manufacturer_id: maker,
      mrp: 112,
      gst_percent: 12,
      batches: [{ batch_number: 'B1', expiry_month: expiry, quantity: 10, purchase_rate: rate }],
    });
    return flow.last('.data.id');
  }

  /** A sale of 3 packs with ₹100 paid; the sale's and its invoice's ids. */
  async function partPaidSale(id: string): Promise<{ sale: string; invoice: string }> {
    await flow.expect(200, 'sell 3, ₹100 paid', 'POST', '/app/medical-sales', {
      branch_id: branch,
      contact_id: buyer,
      items: [{ medicine_id: id, quantity: 3 }],
      payment: { splits: [{ mode: 'cash', amount: 100 }] },
    });
    return { sale: flow.last('.data.id'), invoice: flow.last('.data.invoice.id') };
  }

  /** What the bill reads, its stored lines' money and the buyer's row in the dues list. */
  async function billOf(sale: { sale: string; invoice: string }): Promise<string> {
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${sale.invoice}`);
    const bill = flow.last(BILL);
    const lines = await operatorQuery<{ row: string }[]>`
      SELECT concat_ws(',', item.rate, item.discount_amount, item.taxable_amount, item.gst_amount, item.amount) AS row
      FROM app.invoice_items AS item
      JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
      WHERE invoice.public_id = ${sale.invoice}
      ORDER BY item.line_number`;
    await flow.expect(200, 'the dues', 'GET', `/app/medical-sales/dues?q=Asha%20${T}`);
    const due = flow.last(
      `[.data[] | select(.contact.id == "${buyer}") | .sales[] | select(.id == "${sale.sale}") | .due_amount] | map(tostring) | join(",")`,
    );
    return `${bill} | ${lines.map((line) => line.row).join(' / ')} | due ${due}`;
  }

  /** The frozen cost of the sale's lines, as `rate,units`. */
  async function costOf(invoice: string): Promise<string> {
    const lines = await operatorQuery<{ row: string }[]>`
      SELECT concat_ws(',', coalesce(item.purchase_rate::text, 'null'), coalesce(item.units_per_pack::text, 'null')) AS row
      FROM app.invoice_items AS item
      JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
      WHERE invoice.public_id = ${invoice}`;
    return lines.map((line) => line.row).join(' / ');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    maker = flow.last('.data.id');
    await flow.expect(200, 'a buyer', 'POST', '/app/contacts', {
      first_name: 'Asha',
      last_name: T,
      phones: [{ phone: `+917${S.slice(-7)}41`, is_primary: true }],
    });
    buyer = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * Runs `work` with the previous release's cost trigger off: it fills a medicine line written
   * without its cost, so while it is on a sale passes even when this release's own freeze is gone.
   */
  const withoutPreviousReleaseTrigger = (work: () => Promise<void>) =>
    withPreviousReleaseTriggers({
      triggers: [PREVIOUS_RELEASE_TRIGGER.invoiceItemsCost],
      enabled: false,
      work,
    });

  /**
   * Writes a copy of the sale's line as a new line of its bill, as the previous release inserts one —
   * without `purchase_rate` and `units_per_pack` unless `cost` is given; the new line's cost.
   */
  async function insertedLine(options: {
    invoice: string;
    lineNumber: number;
    cost?: { rate: string; units: number };
  }): Promise<string> {
    const publicId = generatePublicId('invoiceItem');
    await operatorQuery`
      INSERT INTO app.invoice_items (
        public_id, organization_id, invoice_id, line_number, medicine_id, medicine_batch_id, name,
        quantity, rate, gst_percent, is_gst_inclusive, taxable_amount, gst_amount, amount,
        purchase_rate, units_per_pack
      )
      SELECT ${publicId}, item.organization_id, item.invoice_id, ${options.lineNumber},
        item.medicine_id, item.medicine_batch_id, item.name, item.quantity, item.rate,
        item.gst_percent, item.is_gst_inclusive, item.taxable_amount, item.gst_amount, item.amount,
        ${options.cost?.rate ?? null}::numeric, ${options.cost?.units ?? null}::smallint
      FROM app.invoice_items AS item
      JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
      WHERE invoice.public_id = ${options.invoice}
      ORDER BY item.line_number
      LIMIT 1`;
    const [row] = await operatorQuery<{ row: string }[]>`
      SELECT concat_ws(',', coalesce(purchase_rate::text, 'null'), coalesce(units_per_pack::text, 'null')) AS row
      FROM app.invoice_items WHERE public_id = ${publicId}`;
    return row?.row ?? '';
  }

  it('two sales alike but for the batch rate bill the same: ₹336, ₹100 paid, ₹236 due', async () => {
    let cheap = { sale: '', invoice: '' };
    let dear = { sale: '', invoice: '' };
    // This release's sale keeps the cost itself — the previous release's trigger is off.
    await withoutPreviousReleaseTrigger(async () => {
      cheap = await partPaidSale(await medicine(60));
      dear = await partPaidSale(await medicine(95));
    });
    expect(await costOf(cheap.invoice), 'the cost is kept').toBe('60.00,1');
    expect(await costOf(dear.invoice)).toBe('95.00,1');
    const cheapBill = await billOf(cheap);
    expect(cheapBill.split(' | ')[0], 'the bill: GST inside the MRP').toBe(
      '336,0,300,36,336,100,236',
    );
    expect(cheapBill.split(' | ')[2], 'the dues list').toBe('due 236');
    expect((await billOf(dear)).replace(dear.sale, cheap.sale), 'the rate moves nothing').toBe(
      cheapBill,
    );
  });

  it('emptied, filled by the migration, rate and units changed: the bill, lines and due never move', async () => {
    expect(BACKFILL, 'the fill in the migration').toBeDefined();
    const id = await medicine(60);
    const sale = await partPaidSale(id);
    const sold = await billOf(sale);

    await operatorQuery`
      UPDATE app.invoice_items SET purchase_rate = NULL, units_per_pack = NULL
      WHERE invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${sale.invoice})`;
    expect(await costOf(sale.invoice)).toBe('null,null');
    expect(await billOf(sale), 'a line as the previous release wrote it').toBe(sold);

    await operatorQuery.unsafe(BACKFILL ?? '');
    expect(await costOf(sale.invoice), 'filled at today’s values').toBe('60.00,1');
    expect(await billOf(sale), 'the deploy').toBe(sold);

    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${id}`);
    const batch = flow.last('.data.batches[0].id');
    await flow.expect(200, 'rate 60 → 95, the rest written off', 'PATCH', `/app/medicines/${id}`, {
      batches: [
        { id: batch, batch_number: 'B1', expiry_month: expiry, quantity: 0, purchase_rate: 95 },
      ],
      expected_updated_at: flow.last('.data.updated_at'),
    });
    // The units change only on a medicine with no stock left (the existing rule)
    await flow.expect(200, 'units 1 → 10', 'PATCH', `/app/medicines/${id}`, {
      units_per_pack: 10,
      expected_updated_at: flow.last('.data.updated_at'),
    });
    expect(await billOf(sale), 'after the rate and the units changed').toBe(sold);
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale.sale}`);
    flow.expectValue('the sale reads the same total', '.data.invoice.total', 336);
  });

  it('a medicine line the previous release writes takes its cost from the trigger; a written cost stays', async () => {
    const sale = await partPaidSale(await medicine(70));
    expect(
      await insertedLine({ invoice: sale.invoice, lineNumber: 2 }),
      'filled from the batch and the medicine',
    ).toBe('70.00,1');
    expect(
      await insertedLine({
        invoice: sale.invoice,
        lineNumber: 3,
        cost: { rate: '12.50', units: 4 },
      }),
      'a line written with its cost: the trigger never fires',
    ).toBe('12.50,4');
  });
});
