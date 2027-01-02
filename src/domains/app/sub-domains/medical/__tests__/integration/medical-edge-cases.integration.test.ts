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

/** `YYYY-MM`, `offset` months from this one. */
function monthFromNow(offset: number): string {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 7);
}

/** The month `days` from now falls in — it ends that many days from now or up to a month later. */
function monthAfterDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

const EXPIRED = monthFromNow(-2);
const NEAR = monthFromNow(1);
const FRESH = monthFromNow(20);

/**
 * The medicine store's edge cases (iteration fix-lane-five-edge-cases-2026-12-29-yrxc): the
 * near-expiry discount follows the pack, a stock level counts what can be sold, stock that comes
 * back or arrives brings its deleted medicine back, and a deleted maker or supplier never blocks a
 * medicine.
 */
describe('Medical store — edge cases (fix-lane-five-edge-cases)', () => {
  const S = String(Date.now());
  const T = `e${S}`;
  const REASON = '.error.reason';
  const LINES =
    '[.data.items[] | [.batch_number, (.quantity | tostring), (.discount_percent | tostring)] | join(":")] | join(",")';

  let app: FastifyInstance;
  let flow: AppFlow;
  let branch = '';
  let maker = '';
  let supplier = '';
  let buyer = '';

  interface Batch {
    batch_number: string;
    expiry_month: string;
    quantity: number;
    supplier_id?: string;
  }

  /** A medicine at ₹500 of the run's maker. */
  async function medicine(
    name: string,
    batches: Batch[],
    more: Record<string, unknown> = {},
  ): Promise<string> {
    await flow.expect(200, `medicine ${name}`, 'POST', '/app/medicines', {
      name: `${name} ${T}`,
      manufacturer_id: maker,
      mrp: 500,
      min_stock: 2,
      batches: batches.map((batch) => ({ purchase_rate: 60, ...batch })),
      ...more,
    });
    return flow.last('.data.id');
  }

  const saleOf = (id: string, quantity: number, more: Record<string, unknown> = {}) => ({
    branch_id: branch,
    contact_id: buyer,
    items: [{ medicine_id: id, quantity }],
    ...more,
  });

  const remove = (id: string) =>
    flow.expect(204, 'delete the medicine', 'DELETE', `/app/medicines/${id}?reason=mistake`);

  /** The medicine's stock as the list shows it — '' when it is not in the list. */
  async function listedStock(name: string): Promise<string> {
    await flow.expect(200, `find ${name}`, 'GET', `/app/medicines?q=${name}%20${T}`);
    return flow.last('[.data[].quantity | tostring] | join(",")');
  }

  /** The records whose write brought the medicine back, as the audit log names them. */
  async function broughtBackBy(id: string, field: string): Promise<unknown[]> {
    const rows = await operatorQuery<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit.outbox WHERE action = 'app.medicine.restore'
        AND metadata ->> 'medicine_public_id' = ${id}`;
    return rows.map((row) => row.metadata[field]);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    const fixture: AppFixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    maker = flow.last('.data.id');
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Agency ${T}` });
    supplier = flow.last('.data.id');
    await flow.expect(200, 'a buyer', 'POST', '/app/contacts', {
      first_name: 'Riya',
      last_name: T,
      phones: [{ phone: `+918${S.slice(-7)}21`, is_primary: true }],
    });
    buyer = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-1: the near-expiry discount follows the pack; a sent one applies to every pack', async () => {
    const id = await medicine(
      'Sunscreen',
      [
        { batch_number: 'NEW', expiry_month: FRESH, quantity: 10 },
        { batch_number: 'OLD', expiry_month: NEAR, quantity: 4 },
      ],
      { near_expiry_discount_percent: 20 },
    );
    await flow.expect(200, 'a sent discount', 'POST', '/app/medical-sales', {
      ...saleOf(id, 1),
      items: [{ medicine_id: id, quantity: 1, discount_percent: 0 }],
    });
    flow.expectValue('nothing off when 0 is sent', LINES, 'OLD:1:0');
    await flow.expect(200, 'old and fresh packs', 'POST', '/app/medical-sales', saleOf(id, 5));
    flow.expectValue('each pack by its batch', LINES, 'OLD:3:20,NEW:2:0');
    flow.expectValue('3 × 400 + 2 × 500', '.data.invoice.total', 2200);
    const sale = flow.last('.data.id');
    await flow.expect(200, 'a fresh pack', 'POST', '/app/medical-sales', saleOf(id, 1));
    flow.expectValue('full price', '.data.invoice.total', 500);
    await flow.expect(204, 'void', 'DELETE', `/app/medical-sales/${sale}?reason=wrong_items`);
    await flow.expect(200, 'the old packs are back', 'POST', '/app/medical-sales', saleOf(id, 1));
    flow.expectValue('and so is their discount', LINES, 'OLD:1:20');
  });

  it('A-3: a bulk remove clears the window and the leftovers, and no other discount', async () => {
    const off = { near_expiry_discount_percent: 20 };
    const near = await medicine(
      'Window',
      [{ batch_number: 'A', expiry_month: monthFromNow(0), quantity: 1 }],
      off,
    );
    const later = await medicine(
      'Later',
      [{ batch_number: 'A', expiry_month: monthAfterDays(33), quantity: 1 }],
      off,
    );
    const leftover = await medicine(
      'Leftover',
      [{ batch_number: 'A', expiry_month: FRESH, quantity: 1 }],
      off,
    );
    const percentOf = async (id: string) => {
      await flow.expect(200, 'read', 'GET', `/app/medicines/${id}`);
      return flow.last('.data.near_expiry_discount_percent | tostring');
    };
    await flow.expect(200, 'set on 30 days', 'POST', '/app/medicines/near-expiry-discount', {
      expiring_within_days: 30,
      discount_percent: 25,
    });
    expect(await percentOf(leftover), 'a set never reaches a fresh one').toBe('20');
    await flow.expect(200, 'remove on 30 days', 'POST', '/app/medicines/near-expiry-discount', {
      expiring_within_days: 30,
      discount_percent: null,
    });
    expect(await percentOf(near)).toBe('null');
    expect(await percentOf(leftover)).toBe('null');
    expect(await percentOf(later), 'still in use outside the window').toBe('20');
  });

  it('A-4: a medicine undone after its maker was deleted has no maker, and the list works', async () => {
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Zydus ${T}` });
    const gone = flow.last('.data.id');
    const id = await medicine('Zole', [], { manufacturer_id: gone });
    await remove(id);
    await flow.expect(204, 'maker', 'DELETE', `/app/manufacturers/${gone}?reason=mistake`);
    await flow.expect(200, 'undo', 'POST', `/app/medicines/${id}/restore`);
    flow.expectValue('no maker', '.data.manufacturer | tostring', 'null');
    await flow.expect(
      200,
      'sorted by maker',
      'GET',
      `/app/medicines?q=${T}&sort=manufacturer_name&order=asc`,
    );
    flow.expectValue('it sorts last, with those without one', '.data[-1].id', id);
    await flow.expect(200, 'maker back', 'POST', `/app/manufacturers/${gone}/restore`);
    await flow.expect(200, 'read', 'GET', `/app/medicines/${id}`);
    flow.expectValue('the maker again', '.data.manufacturer.id', gone);
  });

  it('A-5: a stock level counts unexpired packs, in the answer and the filter', async () => {
    const expired = { batch_number: 'X', expiry_month: EXPIRED, quantity: 10 };
    const out = await medicine('Betnovate', [expired]);
    const low = await medicine('Mixed', [
      expired,
      { batch_number: 'Y', expiry_month: FRESH, quantity: 2 },
    ]);
    const levels: Record<string, string> = { [out]: 'out', [low]: 'low' };
    for (const [id, level] of Object.entries(levels)) {
      await flow.expect(200, 'read', 'GET', `/app/medicines/${id}`);
      flow.expectValue(level, '.data.stock_level', level);
      for (const filter of ['ok', 'low', 'out']) {
        await flow.expect(
          200,
          `filter ${filter}`,
          'GET',
          `/app/medicines?q=${T}&stock_level=${filter}&limit=100`,
        );
        const listed = flow.last('[.data[].id] | join(",")').split(',').includes(id);
        expect(listed, `${level} in ${filter}`).toBe(filter === level);
      }
    }
    await flow.expect(200, 'read', 'GET', `/app/medicines/${out}`);
    flow.expectValue('every pack is still counted (MD4)', '.data.quantity', 10);
    const ordered = async (order: string, extra = '') => {
      const query = `q=${T}&sort=sellable_quantity&order=${order}&limit=100${extra}`;
      await flow.expect(200, `sorted ${order}`, 'GET', `/app/medicines?${query}`);
      return flow.last('[.data[].id] | join(",")').split(',');
    };
    const up = await ordered('asc');
    expect(up.indexOf(out), 'ten expired packs sort as none').toBeLessThan(up.indexOf(low));
    const down = await ordered('desc');
    expect(down.indexOf(low)).toBeLessThan(down.indexOf(out));
  });

  it('A-7: a return, a void and a voided supplier credit bring the medicine back', async () => {
    const one = (batch: string): Batch[] => [
      { batch_number: batch, expiry_month: FRESH, quantity: 1, supplier_id: supplier },
    ];
    const returned = await medicine('Cleanser', one('C'));
    await flow.expect(
      200,
      'sell',
      'POST',
      '/app/medical-sales',
      saleOf(returned, 1, { payment: { splits: [{ mode: 'cash', amount: 500 }] } }),
    );
    const sale = flow.last('.data.id');
    const line = flow.last('.data.items[0].invoice_item_id');
    await remove(returned);
    const giveBack = (reason: string) =>
      flow.expect(200, `return ${reason}`, 'POST', `/app/medical-sales/${sale}/returns`, {
        items: [{ invoice_item_id: line, quantity: 1 }],
        reason,
        refund_mode: 'cash',
      });
    await giveBack('unused');
    expect(await listedStock('Cleanser')).toBe('1');
    expect(await broughtBackBy(returned, 'medical_sale_public_id')).toEqual([sale]);

    const voided = await medicine('Lotion', one('L'));
    await flow.expect(200, 'sell', 'POST', '/app/medical-sales', saleOf(voided, 1));
    const other = flow.last('.data.id');
    await remove(voided);
    await flow.expect(204, 'void', 'DELETE', `/app/medical-sales/${other}?reason=wrong_items`);
    expect(await listedStock('Lotion')).toBe('1');
    expect(await broughtBackBy(voided, 'medical_sale_public_id')).toEqual([other]);

    const credited = await medicine('Serum', one('S'));
    await flow.expect(200, 'read', 'GET', `/app/medicines/${credited}`);
    const batch = flow.last('.data.batches[0].id');
    await flow.expect(200, 'return to supplier', 'POST', `/app/suppliers/${supplier}/credits`, {
      medicine_batch_id: batch,
      quantity: 1,
    });
    const credit = flow.last('.data.id');
    await remove(credited);
    expect(await listedStock('Serum')).toBe('');
    await flow.expect(
      204,
      'void the credit',
      'DELETE',
      `/app/suppliers/${supplier}/credits/${credit}?reason=mistake`,
    );
    expect(await listedStock('Serum')).toBe('1');
    expect(await broughtBackBy(credited, 'supplier_credit_public_id')).toEqual([credit]);
  });

  it('A-7: a pack written off leaves the medicine deleted', async () => {
    const id = await medicine('Damaged', [{ batch_number: 'D', expiry_month: FRESH, quantity: 1 }]);
    await flow.expect(
      200,
      'sell',
      'POST',
      '/app/medical-sales',
      saleOf(id, 1, { payment: { splits: [{ mode: 'cash', amount: 500 }] } }),
    );
    const sale = flow.last('.data.id');
    const line = flow.last('.data.items[0].invoice_item_id');
    await remove(id);
    await flow.expect(200, 'return damaged', 'POST', `/app/medical-sales/${sale}/returns`, {
      items: [{ invoice_item_id: line, quantity: 1 }],
      reason: 'damaged',
      refund_mode: 'cash',
    });
    expect(await listedStock('Damaged')).toBe('');
  });

  it('A-8: with its name taken the write is refused and nothing moves', async () => {
    const batches = [{ batch_number: 'K', expiry_month: FRESH, quantity: 1 }];
    const id = await medicine('Kojic', batches);
    await flow.expect(200, 'sell', 'POST', '/app/medical-sales', saleOf(id, 1));
    const sale = flow.last('.data.id');
    await remove(id);
    const namesake = await medicine('Kojic', []);
    const voidSale = `/app/medical-sales/${sale}?reason=wrong_items`;
    await flow.expect(409, 'void', 'DELETE', voidSale);
    flow.expectValue('why', REASON, 'record_restore_conflict');
    await flow.expect(200, 'the sale stays', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue('unpaid', '.data.status', 'unpaid');
    await flow.expect(200, 'rename the other', 'PATCH', `/app/medicines/${namesake}`, {
      name: `Kojic Two ${T}`,
    });
    await flow.expect(204, 'void again', 'DELETE', voidSale);
    await flow.expect(200, 'back', 'GET', `/app/medicines/${id}`);
    flow.expectValue('with its pack', '.data.quantity', 1);
  });

  it('A-9: goods received for a deleted medicine sold loose count units', async () => {
    const id = await medicine('Paracetamol', [], { units_per_pack: 10 });
    await flow.expect(200, 'order', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [{ medicine_id: id, quantity: 3, free_quantity: 1, rate: 20 }],
    });
    const order = flow.last('.data.id');
    await remove(id);
    await flow.expect(200, 'receive', 'POST', `/app/medical-purchase-orders/${order}/receive`, {});
    expect(await listedStock('Paracetamol')).toBe('40');
    expect(await broughtBackBy(id, 'medical_purchase_order_public_id')).toEqual([order]);
  });

  it('A-10: an order keeps a medicine deleted since and a new line needs a live one; a kit turns it outside', async () => {
    const kept = await medicine('Kept', [], { gst_percent: 18 });
    const other = await medicine('Other', []);
    const gone = await medicine('Gone', []);
    const items = (medicineId: string, quantity: number) => [
      { medicine_id: medicineId, quantity, rate: 100 },
    ];
    await flow.expect(200, 'order', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [...items(kept, 1), ...items(other, 1)],
    });
    const order = `/app/medical-purchase-orders/${flow.last('.data.id')}`;
    await flow.expect(200, 'kit', 'POST', '/app/prescription-kits', {
      name: `Kit ${T}`,
      items: [{ medicine_name: 'Kept', medicine_id: kept, quantity: 1 }],
    });
    const kit = `/app/prescription-kits/${flow.last('.data.id')}`;
    await remove(kept);
    await remove(gone);

    await flow.expect(200, 'change the other line', 'PATCH', order, {
      items: [...items(kept, 1), ...items(other, 5)],
    });
    flow.expectValue(
      "both lines, the deleted one at its medicine's GST",
      '[.data.items[] | [.quantity, .gst_percent] | map(tostring) | join(":")] | join(",")',
      '1:18,5:12',
    );
    await flow.expect(400, 'a new line of a deleted one', 'PATCH', order, {
      items: [...items(kept, 1), ...items(gone, 1)],
    });
    await flow.expect(400, 'one more line of the kept one is new', 'PATCH', order, {
      items: [...items(kept, 1), ...items(kept, 2)],
    });
    // A kit's line of a medicine deleted since is kept as an outside line with its name (bug 97).
    await flow.expect(200, 'change the kit', 'PATCH', kit, {
      items: [{ medicine_name: 'Kept', medicine_id: kept, quantity: 2 }],
    });
    await flow.expect(200, 'one more line of the kept one', 'PATCH', kit, {
      items: [
        { medicine_name: 'Kept', medicine_id: kept, quantity: 2 },
        { medicine_name: 'Kept', medicine_id: kept, quantity: 1 },
      ],
    });
    flow.expectValue(
      'both outside, names kept',
      '[.data.items[] | [.medicine_name, (.medicine_id | tostring)] | join("|")] | join(",")',
      'Kept|null,Kept|null',
    );
    await flow.expect(200, 'a new line of a deleted one', 'PATCH', kit, {
      items: [{ medicine_name: 'Gone', medicine_id: gone, quantity: 1 }],
    });
    flow.expectValue(
      'outside, name kept',
      '.data.items[0] | [.medicine_name, (.medicine_id | tostring)] | join("|")',
      'Gone|null',
    );
  });

  it('A-10: a kept batch keeps its deleted supplier; anything new needs a live one', async () => {
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Old Agency ${T}` });
    const gone = flow.last('.data.id');
    const id = await medicine('Doxy', [
      { batch_number: 'D1', expiry_month: FRESH, quantity: 5, supplier_id: gone },
      { batch_number: 'D2', expiry_month: FRESH, quantity: 5, supplier_id: supplier },
    ]);
    await flow.expect(200, 'read', 'GET', `/app/medicines/${id}`);
    const first = flow.last('.data.batches[0].id');
    const second = flow.last('.data.batches[1].id');
    await flow.expect(204, 'supplier', 'DELETE', `/app/suppliers/${gone}?reason=mistake`);
    const path = `/app/medicines/${id}`;
    const batch = (batch_number: string, quantity: number, more: Record<string, unknown>) => ({
      batch_number,
      expiry_month: FRESH,
      quantity,
      ...more,
    });
    const kept = batch('D1', 4, { id: first, supplier_id: gone });
    const other = batch('D2', 5, { id: second, supplier_id: supplier });
    await flow.expect(200, 'five to four', 'PATCH', path, { batches: [kept, other] });
    flow.expectValue('nine left', '.data.quantity', 9);
    flow.expectValue('it keeps its supplier', '.data.batches[0].supplier_id', gone);
    await flow.expect(400, 'a batch changed to it', 'PATCH', path, {
      batches: [kept, { ...other, supplier_id: gone }],
    });
    await flow.expect(400, 'a new batch from it', 'PATCH', path, {
      batches: [kept, other, batch('D3', 1, { supplier_id: gone })],
    });
    await flow.expect(400, 'a price of it', 'PATCH', path, {
      supplier_prices: [{ supplier_id: gone, rate: 10 }],
    });
    await flow.expect(200, 'four to none', 'PATCH', path, { batches: [other] });
    flow.expectValue('five left', '.data.quantity', 5);
  });
});
