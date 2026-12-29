import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Receiving and returning medicine stock (iteration fix-medicine-stock-returns-2026-12-29-kqul,
 * A-1 – A-16): a return is priced as the form shows it, a buying rate holds what a pack cost with
 * GST, goods not ordered take their order's GST, an order changed meanwhile is refused as changed,
 * and a credit knows its units per pack — with two saves at once, old records and the previous
 * release's writes.
 */
describe('Medical store — receiving and returning stock (fix-medicine-stock-returns)', () => {
  const S = String(Date.now());
  const T = `r${S}`;
  const REASON = '.error.reason';
  const FIELDS = '[.error.errors[].field] | join(",")';
  const ORDERS = '/app/medical-purchase-orders';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let manufacturer = '';
  let soon = '';
  let names = 0;

  async function supplier(): Promise<string> {
    names += 1;
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Om ${names} ${T}` });
    return flow.last('.data.id');
  }

  async function medicine(body: Record<string, unknown> = {}): Promise<string> {
    names += 1;
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Medicine ${names} ${T}`,
      manufacturer_id: manufacturer,
      mrp: 200,
      gst_percent: 18,
      ...body,
    });
    return flow.last('.data.id');
  }

  /** A medicine with one batch of `quantity`, and what its suppliers charge. */
  async function stocked(options: {
    quantity: number;
    rate?: number | null | undefined;
    prices?: Record<string, number>;
    more?: Record<string, unknown>;
  }): Promise<{ id: string; batch: string }> {
    const id = await medicine({
      batches: [
        {
          batch_number: 'B1',
          expiry_month: soon,
          quantity: options.quantity,
          ...(options.rate === undefined ? {} : { purchase_rate: options.rate }),
        },
      ],
      supplier_prices: Object.entries(options.prices ?? {}).map(([supplier_id, rate]) => ({
        supplier_id,
        rate,
      })),
      ...options.more,
    });
    return { id, batch: flow.last('.data.batches[0].id') };
  }

  async function order(
    supplierId: string,
    items: Record<string, unknown>[],
  ): Promise<{ id: string; lines: string[]; updatedAt: string }> {
    await flow.expect(200, 'an order', 'POST', ORDERS, { supplier_id: supplierId, items });
    return {
      id: flow.last('.data.id'),
      lines: flow.last('[.data.items[].id] | join(",")').split(','),
      updatedAt: flow.last('.data.updated_at'),
    };
  }

  const onTop = (medicineId: string, rate = 100, quantity = 10) => ({
    medicine_id: medicineId,
    quantity,
    rate,
    gst_percent: 18,
    is_gst_inclusive: false,
  });

  async function receive(id: string, body: Record<string, unknown> = {}): Promise<void> {
    await flow.expect(200, 'receive', 'POST', `${ORDERS}/${id}/receive`, body);
  }

  /** A medicine's `batch rate,best rate,margin`. */
  async function costs(medicineId: string): Promise<string> {
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${medicineId}`);
    return flow.last(
      '[.data.batches[0].purchase_rate, .data.best_rate.rate, .data.margin_percent] | map(tostring) | join(",")',
    );
  }

  async function stock(medicineId: string): Promise<string> {
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${medicineId}`);
    return flow.last('.data.quantity');
  }

  async function due(orderId: string): Promise<string> {
    await flow.expect(200, 'the order', 'GET', `${ORDERS}/${orderId}`);
    return flow.last('.data.due_amount');
  }

  /** Sends the calls at once, each as its member; answers each one's status and reason. */
  async function atOnce(
    calls: { as: AppFixtureRole; path: string; body: unknown }[],
  ): Promise<string[]> {
    const answers = await Promise.all(
      calls.map((call) => new AppFlow(app, fixture).as(call.as).call('POST', call.path, call.body)),
    );
    return answers
      .map((answer) =>
        answer.status === 200 ? '200' : `${answer.status} ${jsonQuery(answer.body, REASON)}`,
      )
      .sort();
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    manufacturer = flow.last('.data.id');
    soon = calendarDay(fixture, 40).slice(0, 7);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('the price of a return (bug 6)', () => {
    it('A-1: a batch without a rate is credited at the chosen supplier’s price', async () => {
      const [om, mehta] = [await supplier(), await supplier()];
      for (const rate of [undefined, null, 0]) {
        const { batch } = await stocked({ quantity: 5, rate, prices: { [om]: 200, [mehta]: 150 } });
        await flow.expect(200, 'return all', 'POST', `/app/suppliers/${om}/credits`, {
          medicine_batch_id: batch,
          quantity: 5,
          expected_amount: 1000,
        });
        flow.expectValue(
          `rate ${rate}: owed`,
          '[.data.rate, .data.amount, .data.status] | map(tostring) | join(",")',
          '200,1000,open',
        );
      }
      const { batch } = await stocked({ quantity: 5, prices: { [om]: 200, [mehta]: 150 } });
      await flow.expect(200, 'to the other one', 'POST', `/app/suppliers/${mehta}/credits`, {
        medicine_batch_id: batch,
        quantity: 5,
      });
      flow.expectValue('at its own price', '.data.amount', 750);
    });

    it('A-2: the batch’s rate wins; a loose unit has its own; a void puts everything back', async () => {
      const om = await supplier();
      const credits = `/app/suppliers/${om}/credits`;
      const rated = await stocked({ quantity: 5, rate: 200, prices: { [om]: 170 } });
      await flow.expect(200, 'return all', 'POST', credits, {
        medicine_batch_id: rated.batch,
        quantity: 5,
        pack_rate: 5,
      });
      flow.expectValue('at the batch’s 200', '.data.amount', 1000);
      const credit = flow.last('.data.id');
      expect(await stock(rated.id)).toBe('0');
      await flow.expect(204, 'void it', 'DELETE', `${credits}/${credit}?reason=mistake`);
      expect(await stock(rated.id), 'the packs are back').toBe('5');

      const loose = await stocked({
        quantity: 60,
        prices: { [om]: 100 },
        more: { units_per_pack: 10 },
      });
      await flow.expect(200, 'return tablets', 'POST', credits, {
        medicine_batch_id: loose.batch,
        quantity: 25,
        expected_amount: 250,
      });
      flow.expectValue(
        'one tablet’s rate, ten to a pack (A-15)',
        '[.data.rate, .data.amount, .data.quantity, .data.units_per_pack] | map(tostring) | join(",")',
        '10,250,25,10',
      );
    });

    it('A-3: a credit that is not the amount shown is refused, and nothing moves', async () => {
      const om = await supplier();
      const { id, batch } = await stocked({ quantity: 5, prices: { [om]: 200 } });
      await flow.expect(200, 'the price goes up', 'PATCH', `/app/medicines/${id}`, {
        supplier_prices: [{ supplier_id: om, rate: 250 }],
      });
      const body = { medicine_batch_id: batch, quantity: 5 };
      const credits = `/app/suppliers/${om}/credits`;
      await flow.expect(409, 'the old form', 'POST', credits, { ...body, expected_amount: 1000 });
      flow.expectValue('why', REASON, 'record_changed');
      expect(await stock(id), 'nothing left the stock').toBe('5');
      await flow.expect(200, 'after Reload', 'POST', credits, { ...body, expected_amount: 1250 });
      flow.expectValue('the amount shown', '.data.amount', 1250);
    });

    it('A-4: no price anywhere is refused until one is sent', async () => {
      const om = await supplier();
      const { id, batch } = await stocked({ quantity: 3 });
      const credits = `/app/suppliers/${om}/credits`;
      const body = { medicine_batch_id: batch, quantity: 3 };
      await flow.expect(400, 'no price', 'POST', credits, body);
      flow.expectValue('asks for it', FIELDS, 'pack_rate');
      await flow.expect(400, 'nor zero', 'POST', credits, { ...body, pack_rate: 0 });
      expect(await stock(id)).toBe('3');
      await flow.expect(200, 'with a price', 'POST', credits, { ...body, pack_rate: 80.5 });
      flow.expectValue('credited', '.data.amount', 241.5);
    });

    it('two people return the same batch at once: never more than it holds', async () => {
      const om = await supplier();
      const { id, batch } = await stocked({ quantity: 5, prices: { [om]: 200 } });
      const path = `/app/suppliers/${om}/credits`;
      const body = { medicine_batch_id: batch, quantity: 5, expected_amount: 1000 };
      expect(
        await atOnce([
          { as: 'owner', path, body },
          { as: 'pharmacist', path, body },
        ]),
      ).toEqual(['200', '409 not_enough_stock']);
      expect(await stock(id)).toBe('0');
      await flow.expect(200, 'its credits', 'GET', path);
      flow.expectValue('one credit', '[.data[].amount] | map(tostring) | join(",")', '1000');
    });

    it('a member who may not change medicines returns nothing', async () => {
      const om = await supplier();
      const { batch } = await stocked({ quantity: 5, prices: { [om]: 200 } });
      flow.as('therapist');
      await flow.expect(403, 'a therapist', 'POST', `/app/suppliers/${om}/credits`, {
        medicine_batch_id: batch,
        quantity: 1,
      });
      flow.as('owner');
    });
  });

  describe('what a pack cost (bug 7)', () => {
    it('A-5, A-7: GST on top is part of the cost — all back is all credited, nothing due', async () => {
      const om = await supplier();
      const cream = await medicine();
      const { id, lines } = await order(om, [onTop(cream)]);
      await receive(id, { items: [{ id: lines[0], batch_number: 'L1', expiry_month: soon }] });
      flow.expectValue(
        'the order keeps the rate as typed (A-8)',
        '[.data.total, .data.items[0].rate, .data.items[0].is_gst_inclusive] | map(tostring) | join(",")',
        '1180,100,false',
      );
      expect(await costs(cream), 'batch, best rate, margin').toBe('118,118,41');
      const batch = flow.last('.data.batches[0].id');
      await flow.expect(200, 'all ten back', 'POST', `/app/suppliers/${om}/credits`, {
        medicine_batch_id: batch,
        quantity: 10,
        expected_amount: 1180,
      });
      flow.expectValue(
        'credited and set off',
        '[.data.amount, .data.applied_amount] | map(tostring) | join(",")',
        '1180,1180',
      );
      expect(await due(id)).toBe('0');
    });

    it('A-7: ₹110 with GST inside is cheaper than ₹100 with 18 % on top', async () => {
      const [om, mehta] = [await supplier(), await supplier()];
      const cream = await medicine();
      await receive((await order(om, [onTop(cream)])).id);
      await receive((await order(mehta, [{ medicine_id: cream, quantity: 10, rate: 110 }])).id);
      await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${cream}`);
      flow.expectValue(
        'the best rate',
        '[.data.best_rate.rate, .data.best_rate.supplier_id] | map(tostring) | join(",")',
        `110,${mehta}`,
      );
    });

    it('A-8: an order with GST inside, or without GST, costs what was typed', async () => {
      const om = await supplier();
      const [inside, none] = [await medicine(), await medicine({ gst_percent: 0 })];
      await receive(
        (
          await order(om, [
            { medicine_id: inside, quantity: 10, rate: 118 },
            { medicine_id: none, quantity: 10, rate: 90, is_gst_inclusive: false },
          ])
        ).id,
      );
      expect(await costs(inside)).toBe('118,118,41');
      expect(await costs(none)).toBe('90,90,55');
    });

    it('a medicine typed on an order gets its price with the GST', async () => {
      const om = await supplier();
      await order(om, [
        { new_medicine_name: `Typed ${T}`, quantity: 1, rate: 100, is_gst_inclusive: false },
      ]);
      await flow.expect(200, 'find it', 'GET', `/app/medicines?q=Typed%20${T}`);
      flow.expectValue('12 %, the rate a typed one gets', '.data[0].best_rate.rate', 112);
    });

    it('two orders of one medicine received at once: each batch has its own full cost', async () => {
      const om = await supplier();
      const cream = await medicine();
      const orders = [await order(om, [onTop(cream, 100)]), await order(om, [onTop(cream, 200)])];
      const answers = await atOnce(
        orders.map(({ id, lines }, index) => ({
          as: index === 0 ? ('owner' as const) : ('pharmacist' as const),
          path: `${ORDERS}/${id}/receive`,
          body: { items: [{ id: lines[0], batch_number: `P${index}`, expiry_month: soon }] },
        })),
      );
      expect(answers).toEqual(['200', '200']);
      await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${cream}`);
      const rates = flow.last('[.data.batches[].purchase_rate] | map(tostring) | join(",")');
      expect(rates.split(',').sort(), 'both batches').toEqual(['118', '236']);
      expect(['118', '236']).toContain(flow.last('.data.best_rate.rate'));
    });
  });

  describe('goods not ordered (bug 8)', () => {
    /** The last answer's `total,gst` and each line's `rate%,inclusive`. */
    const bill = () =>
      [
        flow.last('[.data.total, .data.gst_total] | map(tostring) | join(",")'),
        flow.last(
          '[.data.items[] | [.gst_percent, .is_gst_inclusive] | map(tostring) | join("/")] | join(" ")',
        ),
      ].join(' ');

    it('A-10: the extra takes the order’s GST on top, also from a page that sends none', async () => {
      const om = await supplier();
      const shampoo = await medicine({ gst_percent: 12 });
      const { id } = await order(om, [onTop(shampoo, 200)]);
      const summary = `${ORDERS}/gst-summary?month=${calendarDay(fixture, 0).slice(0, 7)}`;
      await flow.expect(200, 'the month before', 'GET', summary);
      const summaryBefore = Number(flow.last('.data.totals.gst_amount'));
      await receive(id, { items: [{ medicine_id: shampoo, quantity: 5, rate: 200 }] });
      expect(bill(), 'the ordered line’s 18 %, not the medicine’s 12').toBe(
        '3540,540 18/false 18/false',
      );
      await flow.expect(200, 'the month', 'GET', summary);
      flow.expectValue('its GST in the month', '.data.totals.gst_amount', summaryBefore + 540);
    });

    it('A-11: GST inside stays inside; another medicine keeps its own percent; a sent choice wins', async () => {
      const om = await supplier();
      const [shampoo, soap] = [await medicine(), await medicine({ gst_percent: 5 })];
      const inside = await order(om, [{ medicine_id: shampoo, quantity: 10, rate: 236 }]);
      await receive(inside.id, { items: [{ medicine_id: shampoo, quantity: 5, rate: 236 }] });
      expect(bill()).toBe('3540,540 18/true 18/true');

      const outside = await order(om, [onTop(shampoo, 200)]);
      await receive(outside.id, {
        items: [
          { medicine_id: soap, quantity: 1, rate: 100 },
          { medicine_id: soap, quantity: 1, rate: 100, gst_percent: 28, is_gst_inclusive: true },
        ],
      });
      expect(bill()).toBe('2565,386.87 18/false 5/false 28/true');
      expect(await costs(soap), 'its batch and price: the last line’s').toBe('100,100,50');
    });
  });

  describe('an order changed meanwhile (bug 9)', () => {
    const line = (id: string | undefined) => ({
      items: [{ id, batch_number: 'R1', expiry_month: soon }],
    });

    it('A-12: changed lines, supplier or note — refused in plain words, without a code', async () => {
      const [om, mehta] = [await supplier(), await supplier()];
      const [gel, cream] = [await medicine(), await medicine()];
      const items = [{ medicine_id: gel, quantity: 10, rate: 100 }];
      for (const change of [
        { items: [...items, { medicine_id: cream, quantity: 3, rate: 50 }] },
        { supplier_id: mehta },
        { note: '30 DAYS DUE' },
      ]) {
        const { id, lines, updatedAt } = await order(om, items);
        await flow.expect(200, 'a colleague', 'PATCH', `${ORDERS}/${id}`, change);
        await flow.expect(409, 'the open form', 'POST', `${ORDERS}/${id}/receive`, {
          ...line(lines[0]),
          expected_updated_at: updatedAt,
        });
        flow.expectValue('why', REASON, 'record_changed');
        expect(flow.last('.error.detail')).not.toMatch(/mpoi_/);
        expect(await stock(gel), 'nothing was received').toBe('0');
      }
      const { id, lines } = await order(om, items);
      await flow.expect(200, 'the lines are saved again', 'PATCH', `${ORDERS}/${id}`, { items });
      await flow.expect(409, 'an old page', 'POST', `${ORDERS}/${id}/receive`, line(lines[0]));
      flow.expectValue('why', REASON, 'record_changed');
      expect(flow.last('.error.detail')).toMatch(/reload and try again/);
      expect(flow.last('.error.detail')).not.toMatch(/_[a-z0-9]{21}/);
    });

    it('A-14: an order nobody changed is received; two at once receive it once', async () => {
      const om = await supplier();
      const gel = await medicine();
      const { id, lines, updatedAt } = await order(om, [
        { medicine_id: gel, quantity: 10, rate: 100 },
      ]);
      const body = { ...line(lines[0]), expected_updated_at: updatedAt };
      const path = `${ORDERS}/${id}/receive`;
      expect(
        await atOnce([
          { as: 'owner', path, body },
          { as: 'pharmacist', path, body },
        ]),
      ).toEqual(['200', '409 transition_not_allowed']);
      expect(await stock(gel)).toBe('10');
      expect(await due(id)).toBe('1000');

      const cancelled = await order(om, [{ medicine_id: gel, quantity: 1, rate: 1 }]);
      await flow.expect(204, 'cancel', 'DELETE', `${ORDERS}/${cancelled.id}?reason=mistake`);
      await flow.expect(404, 'cancelled', 'POST', `${ORDERS}/${cancelled.id}/receive`, {
        ...line(cancelled.lines[0]),
        expected_updated_at: cancelled.updatedAt,
      });
    });

    it('a change and a receive at once: one of the two is told', async () => {
      const om = await supplier();
      const gel = await medicine();
      const items = [{ medicine_id: gel, quantity: 10, rate: 100 }];
      const { id, lines, updatedAt } = await order(om, items);
      const [changed, received] = await Promise.all([
        new AppFlow(app, fixture).as('owner').call('PATCH', `${ORDERS}/${id}`, {
          items: [{ ...items[0], quantity: 4 }],
          expected_updated_at: updatedAt,
        }),
        new AppFlow(app, fixture).as('pharmacist').call('POST', `${ORDERS}/${id}/receive`, {
          ...line(lines[0]),
          expected_updated_at: updatedAt,
        }),
      ]);
      expect([changed.status, received.status].sort()).toEqual([200, 409]);
      expect(await stock(gel)).toBe(received.status === 200 ? '10' : '0');
    });
  });
});
