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
import {
  AppFlow,
  type AppFlowResponse,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Counts against the stock the person saw, and purchases that keep their names (iteration
 * fix-stock-checks-and-typed-numbers-2026-12-30-tmic, A-1 – A-4, A-7, A-13): a stock check, an
 * adjust and an item's change are refused when the stock moved since it was read — also by a save
 * at the same moment — a deleted item is named, and a bill says its vendor and items for good.
 */
describe('Stock — counts as seen and names that stay (fix-stock-checks-and-typed-numbers)', () => {
  const S = String(Date.now());
  const FIELDS = '[.error.errors[].field] | join(",")';
  const REASON = '.error.reason';
  const DETAIL = '.error.detail';
  const COUNTS = '/app/stock-counts';
  const NOWHERE_ITEM = 'sitm_000000000000000000000';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let names = 0;

  /** A stock item holding `quantity`; its name is unique in the run. */
  async function stocked(quantity: number, more: Record<string, unknown> = {}) {
    names += 1;
    const name = `Roller ${names} ${S}`;
    await flow.expect(200, name, 'POST', '/app/stock-items', {
      name,
      opening_quantity: quantity,
      ...more,
    });
    return { id: flow.last('.data.id'), name };
  }

  const movements = (id: string) => `/app/stock-items/${id}/movements`;

  async function use(id: string, quantity: number): Promise<void> {
    await flow.expect(200, 'a use', 'POST', movements(id), { type: 'used', quantity });
  }

  /** The item's stock, and every movement's `type change`, newest first. */
  async function ledger(id: string): Promise<string> {
    await flow.expect(200, 'the item', 'GET', `/app/stock-items/${id}`);
    const quantity = flow.last('.data.quantity');
    await flow.expect(200, 'its movements', 'GET', movements(id));
    return `${quantity}: ${flow.last('[.data[] | "\\(.type) \\(.quantity_change)"] | join(", ")')}`;
  }

  /**
   * A stock check of these lines: `[item, counted, seen]` — the item's `quantity_version` when it was
   * counted: 0 for an item never moved, 1 once its opening quantity is in, one more for each movement.
   */
  const check = (...lines: [string, number, number?][]) => ({
    lines: lines.map(([id, counted, seen]) => ({
      stock_item_id: id,
      counted_quantity: counted,
      ...(seen === undefined ? {} : { expected_quantity_version: seen }),
    })),
  });

  const read = (response: AppFlowResponse, expression: string) =>
    jsonQuery(response.body, expression);

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    flow.as('owner');
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses a stock check over a use logged since, and saves it counted again (A-1)', async () => {
    const roller = await stocked(10);
    const gauze = await stocked(5);
    await use(roller.id, 3);
    await flow.expect(
      409,
      'the count was typed against 10',
      'POST',
      COUNTS,
      check([roller.id, 9, 1], [gauze.id, 4, 1]),
    );
    flow.expectValue('its reason', REASON, 'stock_changed');
    expect(flow.last(DETAIL)).toContain(roller.name);
    expect(flow.last(DETAIL)).not.toContain(gauze.name);
    expect(await ledger(roller.id)).toBe('7: used -3, opening 10');
    expect(await ledger(gauze.id)).toBe('5: opening 5');

    await flow.expect(
      200,
      'counted again',
      'POST',
      COUNTS,
      check([roller.id, 6, 2], [gauze.id, 4, 1]),
    );
    expect(await ledger(roller.id)).toBe('6: adjust -1, used -3, opening 10');
    expect(await ledger(gauze.id)).toBe('4: adjust -1, opening 5');
  });

  it('refuses a count that matched what was seen but not what is there', async () => {
    const cotton = await stocked(10);
    await use(cotton.id, 2);
    await flow.expect(
      409,
      'ten counted, ten seen, eight there',
      'POST',
      COUNTS,
      check([cotton.id, 10, 1]),
    );
    flow.expectValue('its reason', REASON, 'stock_changed');
    await flow.expect(200, 'against the eight', 'POST', COUNTS, check([cotton.id, 10, 2]));
    expect(await ledger(cotton.id)).toBe('10: adjust 2, used -2, opening 10');
  });

  it('keeps a check without the seen figure as before — an old website tab', async () => {
    const roller = await stocked(10);
    await use(roller.id, 3);
    await flow.expect(200, 'no figure sent', 'POST', COUNTS, check([roller.id, 9]));
    expect(await ledger(roller.id)).toBe('9: adjust 2, used -3, opening 10');
  });

  it('refuses a count when a use and a receipt since cancel out', async () => {
    const roller = await stocked(10);
    await use(roller.id, 3);
    await flow.expect(200, 'a receipt', 'POST', movements(roller.id), {
      type: 'received',
      quantity: 3,
    });
    // Seven on the shelf when counted; ten again now, as on the screen
    await flow.expect(409, 'the same figure', 'POST', COUNTS, check([roller.id, 7, 1]));
    flow.expectValue('its reason', REASON, 'stock_changed');
    await flow.expect(200, 'counted again', 'POST', COUNTS, check([roller.id, 9, 3]));
  });

  it('notices a move by a writer that knows nothing of the version', async () => {
    const roller = await stocked(10);
    // What the previous release still does during a deploy, and a repair in SQL
    await operatorQuery`update app.stock_items set quantity = quantity - 3 where public_id = ${roller.id}`;
    await flow.expect(409, 'counted before it', 'POST', COUNTS, check([roller.id, 9, 1]));
    flow.expectValue('its reason', REASON, 'stock_changed');
  });

  it('never locks out a purchase that receives the same items the other way round', async () => {
    const items = [];
    for (let index = 0; index < 30; index += 1) items.push(await stocked(10));
    names += 1;
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `V ${names} ${S}` });
    const vendor = flow.last('.data.id');
    const bill = {
      stock_vendor_id: vendor,
      items: [...items].reverse().map(({ id }) => ({ stock_item_id: id, quantity: 1, rate: 1 })),
    };
    // The order that keeps them apart: received by item, though the bill lists them the other way
    await flow.expect(200, 'the bill', 'POST', '/app/stock-purchases', bill);
    flow.expectValue('its own first line', '.data.items[0].stock_item_id', items.at(-1)!.id);
    await flow.expect(
      200,
      'newest first',
      'GET',
      '/app/stock-item-movements?type=received&limit=30',
    );
    flow.expectValue(
      'moved in item order',
      '[.data[].stock_item_id] | join(",")',
      items
        .map(({ id }) => id)
        .reverse()
        .join(','),
    );
    for (let round = 0; round < 6; round += 1) {
      await flow.expect(200, 'the items', 'GET', `/app/stock-items/${items[0]!.id}`);
      const version = Number(flow.last('.data.quantity_version'));
      const [purchase, count] = await Promise.all([
        new AppFlow(app, fixture).as('owner').call('POST', '/app/stock-purchases', bill),
        new AppFlow(app, fixture)
          .as('pharmacist')
          .call(
            'POST',
            COUNTS,
            check(
              ...items.map(({ id }): [string, number, number] => [id, 500 + 100 * round, version]),
            ),
          ),
      ]);
      expect(purchase.status).toBe(200);
      // First, or refused because the purchase was: never "busy"
      expect(
        count.status === 200 || read(count, REASON) === 'stock_changed',
        JSON.stringify(count.body).slice(0, 300),
      ).toBe(true);
    }
  });

  it('lets one of two checks of an item at the same moment win (A-4)', async () => {
    const [first, second] = [await stocked(10), await stocked(10)];
    const answers = await Promise.all([
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', COUNTS, check([first.id, 8, 1], [second.id, 8, 1])),
      new AppFlow(app, fixture)
        .as('pharmacist')
        .call('POST', COUNTS, check([second.id, 7, 1], [first.id, 7, 1])),
    ]);
    expect(answers.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
    const refused = answers.find(({ status }) => status === 409)!;
    expect(read(refused, REASON)).toBe('stock_changed');
    const counted =
      answers[0]!.status === 200 ? '8: adjust -2, opening 10' : '7: adjust -3, opening 10';
    expect(await ledger(first.id)).toBe(counted);
    expect(await ledger(second.id)).toBe(counted);
  });

  it('never counts twice: a double click, and a retry after the answer was lost', async () => {
    const roller = await stocked(10);
    const body = check([roller.id, 9, 1]);
    const idempotencyKey = `count-${S}`;
    const twice = await Promise.all(
      ['a', 'b'].map(() =>
        new AppFlow(app, fixture).as('owner').call('POST', COUNTS, body, { idempotencyKey }),
      ),
    );
    expect(twice.some(({ status }) => status === 200)).toBe(true);
    await flow.expect(200, 'the same request again', 'POST', COUNTS, body, { idempotencyKey });
    // The drawer closed and opened again: another request, the same old figure
    await flow.expect(409, 'a new request', 'POST', COUNTS, body);
    expect(await ledger(roller.id)).toBe('9: adjust -1, opening 10');
  });

  it('repeats an adjust and an item change safely: replayed, or refused, never counted twice', async () => {
    const adjust = { type: 'adjust', quantity: 9, expected_quantity_version: 1 };
    const change = { min_quantity: 2, counted_quantity: 9, expected_quantity_version: 1 };
    for (const [method, body] of [
      ['POST', adjust],
      ['PATCH', change],
    ] as const) {
      const roller = await stocked(10);
      const item = `/app/stock-items/${roller.id}`;
      const path = method === 'POST' ? movements(roller.id) : item;
      const idempotencyKey = `repeat-${method}-${S}`;
      await flow.expect(200, `${method} once`, method, path, body, { idempotencyKey });
      if (method === 'POST') {
        await flow.expect(200, 'its answer again', method, path, body, { idempotencyKey });
      }
      // A colleague's use, then the same count from a page that never saw the answer
      await use(roller.id, 3);
      await flow.expect(409, `${method} as a new request`, method, path, body);
      flow.expectValue('its reason', REASON, 'stock_changed');
      expect(await ledger(roller.id)).toBe('6: used -3, adjust -1, opening 10');
    }
  });

  it('names the deleted items of a check, never an id, and saves the rest next (A-13)', async () => {
    const [lamp, comb, shield] = [await stocked(0), await stocked(0), await stocked(10)];
    for (const { id } of [lamp, comb]) {
      await flow.expect(204, 'deleted', 'DELETE', `/app/stock-items/${id}?reason=mistake`);
    }
    await flow.expect(
      400,
      'two deleted items counted',
      'POST',
      COUNTS,
      check([lamp.id, 1, 0], [comb.id, 2, 0], [shield.id, 9, 1]),
    );
    const message = flow.last('.error.errors[0].message');
    expect(message).toContain(lamp.name);
    expect(message).toContain(comb.name);
    expect(message).not.toContain('sitm_');
    expect(await ledger(shield.id)).toBe('10: opening 10');
    await flow.expect(200, 'the rest', 'POST', COUNTS, check([shield.id, 9, 1]));

    const elsewhere = await createAppFixture(app);
    const other = new AppFlow(app, elsewhere).as('owner');
    await other.expect(200, 'their item', 'POST', '/app/stock-items', { name: 'Their lamp' });
    const theirs = other.last('.data.id');
    await other.expect(
      204,
      'they delete it',
      'DELETE',
      `/app/stock-items/${theirs}?reason=mistake`,
    );
    await flow.expect(400, 'their item here', 'POST', COUNTS, check([theirs, 1, 0]));
    expect(flow.last('.error.errors[0].message')).not.toContain('Their lamp');
    await flow.expect(400, 'no item of this clinic', 'POST', COUNTS, check([NOWHERE_ITEM, 1, 0]));
    expect(flow.last('.error.errors[0].message')).not.toContain('sitm_');
  });

  it('refuses an adjust over a use logged since, in units and in the measure (A-2)', async () => {
    const cap = await stocked(20);
    await use(cap.id, 5);
    const adjust = { type: 'adjust', quantity: 18 };
    await flow.expect(409, 'typed against 20', 'POST', movements(cap.id), {
      ...adjust,
      expected_quantity_version: 1,
    });
    flow.expectValue('its reason', REASON, 'stock_changed');
    expect(await ledger(cap.id)).toBe('15: used -5, opening 20');
    await flow.expect(200, 'against 15', 'POST', movements(cap.id), {
      ...adjust,
      expected_quantity_version: 2,
    });

    const tube = await stocked(3, { unit: 'tube', size_per_unit: 30, measure_unit: 'g' });
    await use(tube.id, 1);
    const inGrams = { type: 'adjust', measure_quantity: 45 };
    await flow.expect(409, 'in grams, typed against 3 tubes', 'POST', movements(tube.id), {
      ...inGrams,
      expected_quantity_version: 1,
    });
    await flow.expect(200, 'against 2 tubes', 'POST', movements(tube.id), {
      ...inGrams,
      expected_quantity_version: 2,
    });
    await flow.expect(400, 'only a count is seen', 'POST', movements(tube.id), {
      type: 'used',
      quantity: 1,
      expected_quantity_version: 3,
    });
  });

  it('takes a count and a delete, or a count and a change, of one item one after the other', async () => {
    const lamp = await stocked(0);
    const as = (role: 'owner' | 'pharmacist') => new AppFlow(app, fixture).as(role);
    const [count, removal] = await Promise.all([
      as('pharmacist').call('POST', COUNTS, check([lamp.id, 1, 0])),
      as('owner').call('DELETE', `/app/stock-items/${lamp.id}?reason=mistake`),
    ]);
    expect([count.status, removal.status]).toEqual(count.status === 200 ? [200, 409] : [400, 204]);

    const cap = await stocked(20);
    const answers = await Promise.all([
      as('pharmacist').call('POST', COUNTS, check([cap.id, 18, 1])),
      as('owner').call('PATCH', `/app/stock-items/${cap.id}`, {
        min_quantity: 2,
        counted_quantity: 17,
        expected_quantity_version: 1,
      }),
    ]);
    expect(answers.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(await ledger(cap.id)).toBe(
      answers[0]!.status === 200 ? '18: adjust -2, opening 20' : '17: adjust -3, opening 20',
    );
  });

  it('changes an item and its count together, or neither (A-2)', async () => {
    const roller = await stocked(15);
    await use(roller.id, 3);
    const path = `/app/stock-items/${roller.id}`;
    await flow.expect(409, 'a new minimum, counted against 15', 'PATCH', path, {
      min_quantity: 4,
      counted_quantity: 14,
      expected_quantity_version: 1,
    });
    flow.expectValue('its reason', REASON, 'stock_changed');
    await flow.expect(200, 'the item', 'GET', path);
    flow.expectValue('nothing half saved', '.data.min_quantity', 1);

    await flow.expect(200, 'against 12', 'PATCH', path, {
      min_quantity: 4,
      counted_quantity: 11,
      expected_quantity_version: 2,
    });
    flow.expectValue(
      'both, in the answer',
      '[.data.min_quantity, .data.quantity] | map(tostring) | join(",")',
      '4,11',
    );
    expect(await ledger(roller.id)).toBe('11: adjust -1, used -3, opening 15');

    await flow.expect(200, 'the item', 'GET', path);
    flow.expectValue('its version', '.data.quantity_version', 3);
    const savedAt = flow.last('.data.updated_at');
    await flow.expect(200, 'a count alone', 'PATCH', path, {
      counted_quantity: 11,
      expected_quantity_version: 3,
    });
    flow.expectValue('is no change of the item itself (D43)', '.data.updated_at', savedAt);

    await flow.expect(200, 'a count that is the stock', 'PATCH', path, {
      min_quantity: 5,
      counted_quantity: 11,
      expected_quantity_version: 3,
    });
    expect(await ledger(roller.id)).toBe('11: adjust -1, used -3, opening 15');
    await flow.expect(400, 'a count without its version', 'PATCH', path, { counted_quantity: 9 });
    flow.expectValue('named', FIELDS, 'body.expected_quantity_version');
    await flow.expect(400, 'a version without a count', 'PATCH', path, {
      expected_quantity_version: 3,
    });
    await flow.expect(200, 'counted to none', 'PATCH', path, {
      counted_quantity: 0,
      expected_quantity_version: 3,
    });
    flow.expectValue('none left', '.data.quantity', 0);
  });

  it('keeps the vendor and item names of a purchase, deleted or renamed (A-7)', async () => {
    names += 1;
    const vendorName = `Shree Surgicals ${names} ${S}`;
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: vendorName });
    const vendor = flow.last('.data.id');
    const [pad, mask] = [await stocked(0), await stocked(0)];
    await flow.expect(200, 'a paid bill', 'POST', '/app/stock-purchases', {
      stock_vendor_id: vendor,
      items: [
        { stock_item_id: pad.id, quantity: 4, rate: 100 },
        { stock_item_id: mask.id, quantity: 2, rate: 50 },
      ],
      payment: {
        branch_id: fixture.branches.vesu,
        splits: [{ mode: 'cash', amount: 500 }],
      },
    });
    const NAMES = '[.stock_vendor_name, (.items[] | .stock_item_name)] | join(" / ")';
    const bill = flow.last('.data.id');
    const number = flow.last('.data.stock_purchase_number');
    flow.expectValue(
      'in the answer',
      `.data | ${NAMES}`,
      [vendorName, pad.name, mask.name].join(' / '),
    );

    const renamed = `${vendorName} & Sons`;
    await flow.expect(200, 'the vendor is renamed', 'PATCH', `/app/stock-vendors/${vendor}`, {
      name: renamed,
    });
    await flow.expect(200, 'the bill', 'GET', `/app/stock-purchases/${bill}`);
    flow.expectValue('says the new name', '.data.stock_vendor_name', renamed);

    await use(pad.id, 4);
    await flow.expect(204, 'the item goes', 'DELETE', `/app/stock-items/${pad.id}?reason=mistake`);
    await flow.expect(
      204,
      'the vendor goes',
      'DELETE',
      `/app/stock-vendors/${vendor}?reason=mistake`,
    );
    await flow.expect(200, 'the other is renamed', 'PATCH', `/app/stock-items/${mask.id}`, {
      name: `${mask.name} N`,
    });
    const kept = [renamed, pad.name, `${mask.name} N`].join(' / ');
    await flow.expect(200, 'the bill', 'GET', `/app/stock-purchases/${bill}`);
    flow.expectValue('its names', `.data | ${NAMES}`, kept);
    await flow.expect(200, 'the list', 'GET', '/app/stock-purchases');
    flow.expectValue('the same names', `.data[] | select(.id == "${bill}") | ${NAMES}`, kept);
    // Its number, typed in Hindi digits
    const typed = [...number].map((digit) => String.fromCodePoint(0x0966 + Number(digit))).join('');
    const found = `/app/stock-purchases?q=${encodeURIComponent(`#${typed}`)}`;
    await flow.expect(200, 'by its number', 'GET', found);
    flow.expectValue('found', '[.data[].id] | join(",")', bill);
    await flow.expect(200, 'the file', 'GET', '/app/stock-purchases/exports');
    expect(flow.last('.data.content')).toContain(renamed);
    expect(flow.last('.data.content')).toContain(pad.name);

    await flow.expect(400, 'not offered again', 'POST', '/app/stock-purchases', {
      stock_vendor_id: vendor,
      items: [{ stock_item_id: mask.id, quantity: 1, rate: 1 }],
    });
  });
});
