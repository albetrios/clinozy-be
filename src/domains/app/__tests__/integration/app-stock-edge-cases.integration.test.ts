import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  getOperatorPool,
  operatorQuery,
  waitForLockWait,
} from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Purchases, returns and stock that match the shelf and the bill (iteration
 * fix-lane-eight-edge-cases-2026-12-29-hljl, A-1 – A-5, A-7, A-8): the last pack's refund, free
 * packs, big batches, the undo of a purchase, amounts in grams, the same new name saved twice.
 */
describe('App — stock edge cases (fix-lane-eight-edge-cases)', () => {
  const S = String(Date.now());
  const REASON = '.error.reason';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let buyer = '';
  let supplier = '';
  let manufacturer = '';

  /** A medicine with one batch in stock; its id. */
  async function medicine(name: string, body: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, `medicine ${name}`, 'POST', '/app/medicines', {
      name: `${name} ${S}`,
      manufacturer_id: manufacturer,
      mrp: 100,
      gst_percent: 0,
      ...body,
    });
    return flow.last('.data.id');
  }

  /** What a medicine holds in all. */
  async function expectPacks(label: string, id: string, want: number): Promise<void> {
    await flow.expect(200, label, 'GET', `/app/medicines/${id}`);
    flow.expectValue(label, '.data.quantity', want);
  }

  /** A sale paid in full; its path and its lines' ids. */
  async function paidSale(
    items: Record<string, unknown>[],
    total: number,
  ): Promise<{ path: string; lines: string[] }> {
    await flow.expect(200, 'a paid sale', 'POST', '/app/medical-sales', {
      branch_id: branch,
      contact_id: buyer,
      items,
      ...(total === 0 ? {} : { payment: { splits: [{ mode: 'cash', amount: total }] } }),
    });
    flow.expectValue('its total', '.data.invoice.total', total);
    return {
      path: `/app/medical-sales/${flow.last('.data.id')}`,
      lines: flow.last('[.data.items[].invoice_item_id] | join(" ")').split(' '),
    };
  }

  /** Returns `quantity` of one line, unused, for cash; the return's amount. */
  async function giveBack(sale: { path: string }, line: string, quantity: number): Promise<string> {
    await flow.expect(200, `return ${quantity}`, 'POST', `${sale.path}/returns`, {
      items: [{ invoice_item_id: line, quantity }],
      reason: 'unused',
      refund_mode: 'cash',
    });
    return flow.last('.data.returns[-1].amount');
  }

  /** An order of one line; its path and the line's id. */
  async function order(item: Record<string, unknown>): Promise<{ path: string; line: string }> {
    await flow.expect(200, 'an order', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [{ rate: 120, ...item }],
    });
    return {
      path: `/app/medical-purchase-orders/${flow.last('.data.id')}`,
      line: flow.last('.data.items[0].id'),
    };
  }

  /** A stock item; its path. */
  async function stockItem(name: string, body: Record<string, unknown>): Promise<string> {
    await flow.expect(200, `item ${name}`, 'POST', '/app/stock-items', {
      name: `${name} ${S}`,
      ...body,
    });
    return `/app/stock-items/${flow.last('.data.id')}`;
  }

  /** An item's quantity and level, as `quantity,level`. */
  async function expectStock(label: string, item: string, want: string): Promise<void> {
    await flow.expect(200, label, 'GET', item);
    flow.expectValue(
      label,
      '[.data.quantity, .data.stock_level] | map(tostring) | join(",")',
      want,
    );
  }

  /** Uses an amount of an item — in its measure, or its units; the movement's id. */
  async function use(item: string, amount: Record<string, number>): Promise<string> {
    await flow.expect(200, `use ${JSON.stringify(amount)}`, 'POST', `${item}/movements`, {
      type: 'used',
      ...amount,
    });
    return flow.last('.data.id');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    await flow.expect(200, 'the buyer', 'POST', '/app/contacts', {
      first_name: 'Riya',
      phones: [{ phone: `+916${S.slice(-9)}`, is_primary: true }],
    });
    buyer = flow.last('.data.id');
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Sun ${S}` });
    manufacturer = flow.last('.data.id');
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Mehta ${S}` });
    supplier = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-1: returns one pack at a time give back exactly what the line cost', async () => {
    const cream = await medicine('Moisturiser', {
      mrp: 33.35,
      batches: [{ batch_number: 'M1', expiry_month: '2030-01', quantity: 20 }],
    });
    const line = (quantity: number) => ({ medicine_id: cream, quantity, discount_percent: 10 });

    const two = await paidSale([line(2)], 60.03);
    expect(await giveBack(two, two.lines[0]!, 1)).toBe('30.02');
    expect(await giveBack(two, two.lines[0]!, 1)).toBe('30.01');

    const three = await paidSale([line(3)], 90.04);
    const refunds = [];
    for (let pack = 0; pack < 3; pack += 1) {
      refunds.push(Number(await giveBack(three, three.lines[0]!, 1)));
    }
    expect(Math.round(refunds.reduce((sum, amount) => sum + amount * 100, 0))).toBe(9004);
    await expectPacks('every pack is back', cream, 20);
  });

  it('A-1: a paisa an older return gave too much comes off the next one', async () => {
    const batches = [{ batch_number: 'O1', expiry_month: '2030-01', quantity: 5 }];
    const old = await medicine('Old rounding', { mrp: 33.35, batches });
    const other = await medicine('Other line', { batches });
    const sale = await paidSale(
      [
        { medicine_id: old, quantity: 2, discount_percent: 10 },
        { medicine_id: other, quantity: 1 },
      ],
      160.03,
    );
    await giveBack(sale, sale.lines[0]!, 1);
    await giveBack(sale, sale.lines[0]!, 1);
    // As the old code left it: ₹30.02 twice for a line of ₹60.03
    const saleId = sale.path.split('/').at(-1)!;
    await operatorQuery`
      UPDATE app.medical_sale_return_items SET amount = 30.02
      WHERE amount = 30.01 AND medical_sale_return_id IN (
        SELECT entry.id FROM app.medical_sale_returns AS entry
        JOIN app.medical_sales AS sale ON sale.id = entry.medical_sale_id WHERE sale.public_id = ${saleId})`;
    await operatorQuery`
      UPDATE app.invoices SET paid_amount = paid_amount - 0.01, refunded_amount = refunded_amount + 0.01
      WHERE id = (SELECT invoice_id FROM app.medical_sales WHERE public_id = ${saleId})`;
    expect(await giveBack(sale, sale.lines[1]!, 1)).toBe('99.99');

    // With a pack of that line still out, the paisa is settled when it comes back — not twice
    const three = await paidSale(
      [
        { medicine_id: old, quantity: 3, discount_percent: 10 },
        { medicine_id: other, quantity: 1 },
      ],
      190.04,
    );
    expect(await giveBack(three, three.lines[0]!, 1)).toBe('30.01');
    await operatorQuery`
      UPDATE app.medical_sale_return_items SET amount = 30.02
      WHERE medical_sale_return_id IN (
        SELECT entry.id FROM app.medical_sale_returns AS entry
        JOIN app.medical_sales AS sale ON sale.id = entry.medical_sale_id
        WHERE sale.public_id = ${three.path.split('/').at(-1)!})`;
    expect(await giveBack(three, three.lines[1]!, 1)).toBe('100');
    expect(await giveBack(three, three.lines[0]!, 2)).toBe('60.02');
  });

  it('A-2: a delivery of only free packs is received; nothing at all is not', async () => {
    const wash = await medicine('Face wash');
    const { path, line } = await order({ medicine_id: wash, quantity: 10, free_quantity: 2 });
    const received = (paid: number, free: number) => ({
      items: [
        {
          id: line,
          received_quantity: paid,
          received_free_quantity: free,
          batch_number: 'F1',
          expiry_month: '2030-01',
        },
      ],
    });
    await flow.expect(400, 'nothing came', 'POST', `${path}/receive`, received(0, 0));
    await flow.expect(200, 'the free packs came', 'POST', `${path}/receive`, received(0, 2));
    flow.expectValue(
      'received, nothing owed',
      '[.data.stage, .data.total, .data.due_amount, .data.payment_status] | map(tostring) | join(",")',
      'received,0,0,paid',
    );
    await expectPacks('two packs in stock', wash, 2);
  });

  it('A-3: a big order is received in one batch, sold from, and its medicine changed', async () => {
    const vitamin = await medicine('Vitamin', { units_per_pack: 100, mrp: 200 });
    const big = await order({ medicine_id: vitamin, quantity: 100 });
    await flow.expect(200, 'the bottles came', 'POST', `${big.path}/receive`, {
      items: [{ id: big.line, batch_number: 'T1', expiry_month: '2030-01' }],
    });
    await expectPacks('10,000 tablets', vitamin, 10_000);
    const batch = flow.last('.data.batches[0].id');
    await flow.expect(200, 'the medicine is saved again', 'PATCH', `/app/medicines/${vitamin}`, {
      batches: [{ id: batch, batch_number: 'T1', expiry_month: '2030-01', quantity: 10_000 }],
      min_stock: 5,
    });
    await paidSale([{ medicine_id: vitamin, quantity: 10 }], 20);
    await expectPacks('ten sold', vitamin, 9990);

    const full = await order({ medicine_id: vitamin, quantity: 9999 });
    await flow.expect(409, 'more than a batch holds', 'POST', `${full.path}/receive`, {
      items: [{ id: full.line, batch_number: 'T1', expiry_month: '2030-01' }],
    });
    flow.expectValue('why', REASON, 'batch_full');
    flow.expectValue('in packs', '.error.detail', 'Batch T1 would hold more than 9999 packs');
    await flow.expect(200, 'a batch of its own', 'POST', `${full.path}/receive`, {
      items: [{ id: full.line, batch_number: 'T2', expiry_month: '2030-01' }],
    });

    await flow.expect(400, 'too many with the free ones', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [{ medicine_id: vitamin, quantity: 9999, free_quantity: 1, rate: 1 }],
    });
  });

  it('A-3: a big batch goes back to its supplier; batches swap numbers; an order fits a batch', async () => {
    const tablets = await medicine('Tablets', { units_per_pack: 100, mrp: 200 });
    const { path, line } = await order({ medicine_id: tablets, quantity: 100 });
    await flow.expect(200, 'received', 'POST', `${path}/receive`, {
      items: [{ id: line, batch_number: 'S1', expiry_month: '2030-01' }],
    });
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${tablets}`);
    await flow.expect(200, 'all of it goes back', 'POST', `/app/suppliers/${supplier}/credits`, {
      medicine_batch_id: flow.last('.data.batches[0].id'),
      quantity: 10_000,
    });
    await expectPacks('none left', tablets, 0);

    const pair = await medicine('Pair', {
      batches: [
        { batch_number: 'P1', expiry_month: '2030-01', quantity: 1 },
        { batch_number: 'P2', expiry_month: '2030-02', quantity: 2 },
      ],
    });
    const [first, second] = flow.last('[.data.batches[].id] | join(" ")').split(' ');
    await flow.expect(200, 'swapped, and one more', 'PATCH', `/app/medicines/${pair}`, {
      batches: [
        { batch_number: 'P3', expiry_month: '2030-03', quantity: 3 },
        { id: first, batch_number: 'P2', expiry_month: '2030-01', quantity: 1 },
        { id: second, batch_number: 'P1', expiry_month: '2030-02', quantity: 2 },
      ],
    });
    flow.expectValue('by expiry', '[.data.batches[].batch_number] | join(",")', 'P2,P1,P3');

    // Somebody's own number may look like an id
    const rows = await operatorQuery<{ id: string }[]>`
      SELECT id FROM app.medicine_batches WHERE public_id = ${first}`;
    const lookalike = `#${rows[0]!.id}`;
    const [, , third] = flow.last('[.data.batches[].id] | join(" ")').split(' ');
    const renamed = (numbers: string[]) => ({
      batches: [
        { id: first, batch_number: numbers[0], expiry_month: '2030-01', quantity: 1 },
        { id: second, batch_number: numbers[1], expiry_month: '2030-02', quantity: 2 },
        { id: third, batch_number: numbers[2], expiry_month: '2030-03', quantity: 3 },
      ],
    });
    const change = ['PATCH', `/app/medicines/${pair}`] as const;
    await flow.expect(200, 'a number like an id', ...change, renamed(['P2', 'P1', lookalike]));
    await flow.expect(200, 'swapped beside it', ...change, renamed(['P1', 'P2', lookalike]));

    await flow.expect(400, 'two lines, one batch', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [
        { medicine_id: pair, quantity: 6000, rate: 1 },
        { medicine_id: pair, quantity: 6000, rate: 1 },
      ],
    });
    flow.expectValue('on the lines', '.error.errors[0].field', 'items');
  });

  it('A-4: the undo of a deleted purchase gives back only what the delete took', async () => {
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Vendor ${S}` });
    const vendor = flow.last('.data.id');
    const mask = await stockItem('Face mask', {});
    const gauze = await stockItem('Gauze', {});
    await flow.expect(200, 'a purchase of both', 'POST', '/app/stock-purchases', {
      stock_vendor_id: vendor,
      items: [
        { stock_item_id: mask.split('/').at(-1), quantity: 10, rate: 5 },
        { stock_item_id: gauze.split('/').at(-1), quantity: 4, rate: 5 },
      ],
    });
    const purchase = `/app/stock-purchases/${flow.last('.data.id')}`;
    await flow.expect(200, 'the masks', 'GET', `${mask}/movements`);
    await flow.expect(
      200,
      'the masks never came',
      'POST',
      `${mask}/movements/${flow.last('.data[0].id')}/revert`,
      { reason: 'mistake' },
    );
    for (const round of ['first', 'second']) {
      await flow.expect(204, `${round} delete`, 'DELETE', `${purchase}?reason=mistake`);
      await expectStock('no gauze', gauze, '0,out');
      await flow.expect(200, `${round} undo`, 'POST', `${purchase}/restore`);
      await expectStock('no masks, as before', mask, '0,out');
      await expectStock('the gauze is back', gauze, '4,ok');
    }
  });

  it('A-4: an undo waits for a stock item that was deleted', async () => {
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Gone ${S}` });
    await flow.expect(200, 'a purchase', 'POST', '/app/stock-purchases', {
      stock_vendor_id: flow.last('.data.id'),
      items: [{ new_item: { name: `Gone item ${S}` }, quantity: 1, rate: 1 }],
    });
    const purchase = `/app/stock-purchases/${flow.last('.data.id')}`;
    const item = `/app/stock-items/${flow.last('.data.items[0].stock_item_id')}`;
    await flow.expect(204, 'the purchase goes', 'DELETE', `${purchase}?reason=mistake`);
    await flow.expect(204, 'and its item', 'DELETE', `${item}?reason=mistake`);
    await flow.expect(409, 'not without it', 'POST', `${purchase}/restore`);
    flow.expectValue('why', REASON, 'record_restore_conflict');
    await flow.expect(200, 'the item is back', 'POST', `${item}/restore`);
    await flow.expect(200, 'so is the purchase', 'POST', `${purchase}/restore`);
    await expectStock('and its stock', item, '1,low');
  });

  it('A-5: an item used in grams or ml ends at zero', async () => {
    const tube = await stockItem('Numbing cream', {
      unit: 'tube',
      size_per_unit: 30,
      measure_unit: 'g',
      opening_quantity: 1,
    });
    const uses = [];
    for (let time = 0; time < 3; time += 1) uses.push(await use(tube, { measure_quantity: 10 }));
    await expectStock('the tube is empty', tube, '0,out');
    for (const movement of uses) {
      await flow.expect(200, 'taken back', 'POST', `${tube}/movements/${movement}/revert`, {
        reason: 'mistake',
      });
    }
    await expectStock('a whole tube again', tube, '1,low');

    const kit = await stockItem('PRP kit', {
      unit: 'kit',
      size_per_unit: 6,
      measure_unit: 'ml',
      opening_quantity: 1,
    });
    for (let time = 0; time < 6; time += 1) await use(kit, { measure_quantity: 1 });
    await expectStock('the kit is empty', kit, '0,out');
    await flow.expect(409, 'a seventh', 'POST', `${kit}/movements`, {
      type: 'used',
      measure_quantity: 1,
    });
    flow.expectValue('why', REASON, 'not_enough_stock');
  });

  it('A-5: amounts in units and in the measure mix, and a count takes the shown figure', async () => {
    const tube = await stockItem('Peel', {
      unit: 'tube',
      size_per_unit: 30,
      measure_unit: 'g',
      opening_quantity: 2,
    });
    await use(tube, { measure_quantity: 10 });
    await use(tube, { quantity: 1 });
    await flow.expect(200, 'two thirds left', 'GET', tube);
    expect(Math.round(Number(flow.last('.data.quantity')) * 30 * 1000)).toBe(20_000);
    await flow.expect(400, 'a count of what is shown', 'POST', '/app/stock-counts', {
      lines: [{ stock_item_id: tube.split('/').at(-1), counted_quantity: 0.667 }],
    });
    await flow.expect(200, '15 g counted', 'POST', `${tube}/movements`, {
      type: 'adjust',
      measure_quantity: 15,
    });
    await expectStock('half a tube', tube, '0.5,low');
    await use(tube, { measure_quantity: 5 });
    await use(tube, { quantity: 0.333 });
    await expectStock('all that was shown', tube, '0,out');

    for (const [label, body] of [
      ['both amounts', { quantity: 1, measure_quantity: 1 }],
      ['no amount', {}],
      ['nothing', { measure_quantity: 0 }],
    ] as const) {
      await flow.expect(400, label, 'POST', `${tube}/movements`, { type: 'received', ...body });
    }
    const roll = await stockItem('Roll', { unit: 'roll', opening_quantity: 1 });
    await flow.expect(400, 'an item without a measure', 'POST', `${roll}/movements`, {
      type: 'used',
      measure_quantity: 1,
    });
    flow.expectValue('on the amount', '.error.errors[0].field', 'measure_quantity');
  });

  it('A-5: a trace too small to show can be counted away, and a half rounds one way', async () => {
    const bottle = await stockItem('Bottle', {
      unit: 'bottle',
      size_per_unit: 1000,
      measure_unit: 'ml',
      opening_quantity: 1,
    });
    await use(bottle, { measure_quantity: 999.6 });
    const count = (item: string, counted: number) => ({
      lines: [{ stock_item_id: item.split('/').at(-1), counted_quantity: counted }],
    });
    await flow.expect(200, 'counted as none', 'POST', '/app/stock-counts', count(bottle, 0));
    await expectStock('none', bottle, '0,out');
    await flow.expect(204, 'and it can go', 'DELETE', `${bottle}?reason=mistake`);

    const jar = await stockItem('Jar', {
      unit: 'jar',
      size_per_unit: 400,
      measure_unit: 'g',
      opening_quantity: 1,
    });
    await use(jar, { measure_quantity: 199 });
    await flow.expect(400, 'as shown', 'POST', '/app/stock-counts', count(jar, 0.503));
    await flow.expect(200, 'one less', 'POST', '/app/stock-counts', count(jar, 0.502));
    await expectStock('as counted', jar, '0.502,low');
  });

  it('A-7: the same new medicine or item typed by several people at once is one', async () => {
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Rush ${S}` });
    const vendor = flow.last('.data.id');
    for (let round = 0; round < 3; round += 1) {
      const orders = await Promise.all(
        ['Kojic gel', 'KOJIC GEL', 'Kojic gel', 'kojic gel'].map((name, index) => {
          const items = [
            { new_medicine_name: `${name} ${round} ${S}`, quantity: 1, rate: 10 },
            { new_medicine_name: `Azelaic ${round} ${S}`, quantity: 1, rate: 10 },
          ];
          return flow.call('POST', '/app/medical-purchase-orders', {
            supplier_id: supplier,
            items: index % 2 === 0 ? items : [...items].reverse(),
          });
        }),
      );
      expect(orders.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
      const medicines = orders.flatMap((answer) =>
        (answer.body as { data: { items: { medicine_id: string }[] } }).data.items.map(
          (item) => item.medicine_id,
        ),
      );
      expect(new Set(medicines).size).toBe(2);

      const purchases = await Promise.all(
        [0, 1, 2, 3].map(() =>
          flow.call('POST', '/app/stock-purchases', {
            stock_vendor_id: vendor,
            items: [{ new_item: { name: `Swab ${round} ${S}` }, quantity: 1, rate: 1 }],
          }),
        ),
      );
      expect(purchases.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
      await flow.expect(200, 'one swab', 'GET', `/app/stock-items?q=Swab%20${round}%20${S}`);
      flow.expectValue('with all four', '[.data[].quantity] | map(tostring) | join(",")', '4');
    }
  });

  it('A-7: two deliveries of one medicine into the same new batch are both received', async () => {
    const shared = await medicine('Shared');
    const orders = [];
    for (let index = 0; index < 4; index += 1) {
      orders.push(await order({ medicine_id: shared, quantity: 1 }));
    }
    const answers = await Promise.all(
      orders.map(({ path, line }) =>
        flow.call('POST', `${path}/receive`, {
          items: [{ id: line, batch_number: 'SAME', expiry_month: '2030-01' }],
        }),
      ),
    );
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
    await expectPacks('four packs', shared, 4);
  });

  it('A-7: a delivery that waited while its batch was made does not block the next one', async () => {
    const shared = await medicine('Taken in turn');
    const [first, second] = [
      await order({ medicine_id: shared, quantity: 1 }),
      await order({ medicine_id: shared, quantity: 1 }),
    ];
    const receive = ({ path, line }: { path: string; line: string }) =>
      flow.call('POST', `${path}/receive`, {
        items: [{ id: line, batch_number: 'TURN', expiry_month: '2030-01' }],
      });
    // Holds the medicine as a delivery under way does, and lets its new batch be written beside it.
    const holder = await getOperatorPool().connect();
    const answers = [];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM app.medicines WHERE public_id = $1 FOR NO KEY UPDATE', [
        shared,
      ]);
      // The first finds no batch and waits; the second starts once there is one.
      answers.push(receive(first));
      await waitForLockWait({
        tableName: 'medicines',
        failureMessage: 'the first delivery never waited for the medicine',
      });
      await operatorQuery`
        INSERT INTO app.medicine_batches (public_id, organization_id, medicine_id, batch_number, expiry_month)
        SELECT ${generatePublicId('medicineBatch')}, organization_id, id, 'TURN', '2030-01-01'
        FROM app.medicines WHERE public_id = ${shared}`;
      answers.push(receive(second));
      await new Promise((done) => setTimeout(done, 400));
      await holder.query('COMMIT');
    } finally {
      holder.release();
    }
    expect((await Promise.all(answers)).map((answer) => answer.status)).toEqual([200, 200]);
    await expectPacks('both packs', shared, 2);
  });

  it('A-8: a pack given free is returned alone, and no money moves', async () => {
    const batches = [{ batch_number: 'B1', expiry_month: '2030-01', quantity: 10 }];
    const free = await medicine('Free wash', { batches });
    const paid = await medicine('Paid cream', { batches });
    const sale = await paidSale(
      [
        { medicine_id: free, quantity: 1, discount_percent: 100 },
        { medicine_id: paid, quantity: 1 },
      ],
      100,
    );
    expect(await giveBack(sale, sale.lines[0]!, 1)).toBe('0');
    flow.expectValue(
      'no credit note, the bill still paid',
      '[.data.status, .data.returns[0].invoice_credit_note_id, .data.invoice.paid_amount] | map(tostring) | join(",")',
      'returned,null,100',
    );
    await expectPacks('the free pack is back', free, 10);
    expect(await giveBack(sale, sale.lines[1]!, 1)).toBe('100');

    const gift = await paidSale([{ medicine_id: free, quantity: 2, discount_percent: 100 }], 0);
    expect(await giveBack(gift, gift.lines[0]!, 2)).toBe('0');
    await expectPacks('a whole free sale is back', free, 10);
  });
});
