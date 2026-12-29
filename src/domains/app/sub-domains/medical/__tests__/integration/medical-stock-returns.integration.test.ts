import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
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
  const ORDERS = '/app/medical-purchase-orders';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let manufacturer = '';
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

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    manufacturer = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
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
});
