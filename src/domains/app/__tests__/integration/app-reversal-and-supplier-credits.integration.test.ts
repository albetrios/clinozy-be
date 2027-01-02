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
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** `YYYY-MM`, `offset` months from this one. */
function monthFromNow(offset: number): string {
  const month = new Date();
  month.setUTCDate(1);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 7);
}

/**
 * Iteration fix-refunds-credits-and-package-changes: a payment is reversed again once its
 * reversal was deleted (bug 155, RC12), and a medical bill that is due again takes its supplier's
 * open credit at once (bug 153, RC18) — with two saves at once and the Undo after each.
 */
describe('App — reverse again and supplier credits on a bill due again (bugs 155, 153)', () => {
  const S = String(Date.now());
  const T = `v${S}`;
  const REASON = '.error.reason';
  const ORDER =
    '[.data.paid_amount, .data.credited_amount, .data.due_amount] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let yesterday = '';
  let maker = '';

  /** Status and reason of each answer, sorted. */
  function outcomes(answers: { status: number; body: unknown }[]): string[] {
    return answers
      .map((answer) =>
        answer.status === 200 || answer.status === 204
          ? String(answer.status)
          : `${answer.status} ${jsonQuery(answer.body as never, REASON)}`,
      )
      .sort();
  }

  /** Opens and closes a day of a branch with what its drawer should hold; the close's id. */
  async function closeDay(branch: string, day: string): Promise<string> {
    await flow.expect(200, `open ${day}`, 'POST', '/app/day-closes', {
      branch_id: branch,
      close_date: day,
      opening_source: 'recounted',
      opening_cash: 100000,
    });
    const close = flow.last('.data.id');
    await flow.expect(200, 'the day', 'GET', `/app/day-closes/${close}`);
    await flow.expect(200, 'close it', 'POST', `/app/day-closes/${close}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
    return close;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;
    yesterday = calendarDay(fixture, -1);
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    maker = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('bug 155 — reverse again after the reversal was deleted', () => {
    let rent = '';
    let other = '';
    let todayClose = '';

    async function expense(amount: number): Promise<string> {
      await flow.expect(200, 'rent', 'POST', '/app/payments', {
        kind: 'expense',
        branch_id: vesu,
        payee_name: `Landlord ${T}`,
        expense_category: 'rent',
        splits: [{ mode: 'cash', amount }],
        paid_at: `${yesterday}T06:00:00.000Z`,
      });
      return flow.last('.data.id');
    }

    async function todayCash(): Promise<number> {
      await flow.expect(200, 'today', 'GET', `/app/day-closes/${todayClose}`);
      return Number(flow.last('.data.expected_cash'));
    }

    beforeAll(async () => {
      rent = await expense(5000);
      other = await expense(700);
      await closeDay(vesu, yesterday);
      await flow.expect(200, 'open today', 'POST', '/app/day-closes', {
        branch_id: vesu,
        close_date: calendarDay(fixture, 0),
      });
      todayClose = flow.last('.data.id');
    });

    it('reverse, delete the reversal, reverse again: one live reversal, the cash right', async () => {
      const before = await todayCash();
      await flow.expect(200, 'reverse', 'POST', `/app/payments/${rent}/reverse`, { reason: 'x' });
      const first = flow.last('.data.id');
      await flow.expect(
        204,
        'delete the reversal',
        'DELETE',
        `/app/payments/${first}?reason=mistake`,
      );
      await flow.expect(200, 'the payment', 'GET', `/app/payments/${rent}`);
      flow.expectValue('not reversed', '.data.reversed_by_payment_id', 'null');

      await flow.expect(200, 'reverse again', 'POST', `/app/payments/${rent}/reverse`, {
        reason: 'y',
      });
      const second = flow.last('.data.id');
      await flow.expect(200, 'the payment', 'GET', `/app/payments/${rent}`);
      flow.expectValue('says reversed, by the new one', '.data.reversed_by_payment_id', second);
      const live = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.payments
        WHERE reverses_payment_id = (SELECT id FROM app.payments WHERE public_id = ${rent})
          AND deleted_at IS NULL`;
      expect(live[0]?.count, 'one live reversal').toBe(1);
      expect(await todayCash(), 'the rent comes back into today once').toBe(before + 5000);

      await flow.expect(409, 'a third', 'POST', `/app/payments/${rent}/reverse`, { reason: 'z' });
      flow.expectValue('third: why', REASON, 'already_reversed');
      await flow.expect(
        409,
        'the old reversal while the new one is live',
        'POST',
        `/app/payments/${first}/restore`,
      );
      flow.expectValue('restore old: why', REASON, 'already_reversed');
      expect(await todayCash(), 'unchanged').toBe(before + 5000);
    });

    it('Undo right after deleting a reversal still works', async () => {
      await flow.expect(200, 'reverse', 'POST', `/app/payments/${other}/reverse`, { reason: 'x' });
      const reversal = flow.last('.data.id');
      await flow.expect(204, 'delete it', 'DELETE', `/app/payments/${reversal}?reason=mistake`);
      await flow.expect(200, 'undo', 'POST', `/app/payments/${reversal}/restore`);
      await flow.expect(200, 'the payment', 'GET', `/app/payments/${other}`);
      flow.expectValue('reversed again', '.data.reversed_by_payment_id', reversal);
    });

    it('two Reverse at once: exactly one reversal', async () => {
      const payment = await (async () => {
        // A payment on a closed day of the other branch
        await flow.expect(200, 'rent', 'POST', '/app/payments', {
          kind: 'expense',
          branch_id: adajan,
          payee_name: `Landlord ${T}`,
          expense_category: 'rent',
          splits: [{ mode: 'cash', amount: 900 }],
          paid_at: `${calendarDay(fixture, -2)}T06:00:00.000Z`,
        });
        return flow.last('.data.id');
      })();
      await closeDay(adajan, calendarDay(fixture, -2));
      for (let round = 0; round < 2; round += 1) {
        const answers = await Promise.all(
          ['owner', 'owner'].map(() =>
            new AppFlow(app, fixture)
              .as('owner')
              .call('POST', `/app/payments/${payment}/reverse`, { reason: 'x' }),
          ),
        );
        expect(outcomes(answers)).toEqual(['200', '409 already_reversed']);
        const rows = await operatorQuery<{ id: string }[]>`
          SELECT public_id AS id FROM app.payments
          WHERE reverses_payment_id = (SELECT id FROM app.payments WHERE public_id = ${payment})
            AND deleted_at IS NULL`;
        expect(rows.length, 'one live reversal').toBe(1);
        await flow.expect(
          204,
          'delete it',
          'DELETE',
          `/app/payments/${rows[0]?.id}?reason=mistake`,
        );
      }
    });
  });

  describe('bug 155 — restoring an old reversal while a new Reverse runs', () => {
    it('one wins; the other is a 409 already_reversed — never a restore conflict', async () => {
      const day = calendarDay(fixture, -4);
      await flow.expect(200, 'rent', 'POST', '/app/payments', {
        kind: 'expense',
        branch_id: adajan,
        payee_name: `Landlord ${T}`,
        expense_category: 'rent',
        splits: [{ mode: 'cash', amount: 400 }],
        paid_at: `${day}T06:00:00.000Z`,
      });
      const payment = flow.last('.data.id');
      await closeDay(adajan, day);
      await flow.expect(200, 'reverse', 'POST', `/app/payments/${payment}/reverse`, {
        reason: 'x',
      });
      const old = flow.last('.data.id');
      await flow.expect(204, 'delete it', 'DELETE', `/app/payments/${old}?reason=mistake`);
      for (let round = 0; round < 6; round += 1) {
        const answers = await Promise.all([
          new AppFlow(app, fixture).as('owner').call('POST', `/app/payments/${old}/restore`),
          new AppFlow(app, fixture)
            .as('owner')
            .call('POST', `/app/payments/${payment}/reverse`, { reason: 'again' }),
        ]);
        expect(outcomes(answers), `round ${round}`).toEqual(['200', '409 already_reversed']);
        const rows = await operatorQuery<{ id: string }[]>`
          SELECT public_id AS id FROM app.payments
          WHERE reverses_payment_id = (SELECT id FROM app.payments WHERE public_id = ${payment})
            AND deleted_at IS NULL`;
        expect(rows.length, 'one live reversal').toBe(1);
        await flow.expect(
          204,
          'delete the live one',
          'DELETE',
          `/app/payments/${rows[0]?.id}?reason=mistake`,
        );
      }
    });
  });

  describe('bug 153 — a bill due again takes the supplier’s open credit', () => {
    let names = 0;

    /** A supplier with one received order of ₹1,000 paid in full, and a ₹300 credit. */
    async function paidOrderWithCredit(orders = 1): Promise<{
      supplier: string;
      orders: string[];
      payments: string[];
      credit: string;
    }> {
      names += 1;
      await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', {
        name: `Shree ${names} ${T}`,
      });
      const supplier = flow.last('.data.id');
      await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
        name: `Cream ${names} ${T}`,
        manufacturer_id: maker,
        mrp: 200,
        gst_percent: 0,
        batches: [
          { batch_number: 'OWN', expiry_month: monthFromNow(20), quantity: 10, purchase_rate: 100 },
        ],
      });
      const medicine = flow.last('.data.id');
      const batch = flow.last('.data.batches[0].id');
      const ids: string[] = [];
      const payments: string[] = [];
      for (let index = 0; index < orders; index += 1) {
        await flow.expect(200, 'an order', 'POST', '/app/medical-purchase-orders', {
          supplier_id: supplier,
          items: [
            {
              medicine_id: medicine,
              quantity: 10,
              rate: 100,
              gst_percent: 0,
              is_gst_inclusive: false,
            },
          ],
        });
        const order = flow.last('.data.id');
        await flow.expect(
          200,
          'receive',
          'POST',
          `/app/medical-purchase-orders/${order}/receive`,
          {},
        );
        await flow.expect(200, 'pay', 'POST', `/app/suppliers/${supplier}/payments`, {
          branch_id: vesu,
          splits: [{ mode: 'cash', amount: 1000 }],
        });
        await flow.expect(
          200,
          'its bill',
          'GET',
          `/app/payments?medical_purchase_order_id=${order}`,
        );
        ids.push(order);
        payments.push(flow.last('.data[0].id'));
      }
      await flow.expect(200, 'a credit of 3 packs', 'POST', `/app/suppliers/${supplier}/credits`, {
        medicine_batch_id: batch,
        quantity: 3,
      });
      flow.expectValue(
        '₹300, open',
        '[.data.amount, .data.status] | map(tostring) | join(",")',
        '300,open',
      );
      return { supplier, orders: ids, payments, credit: flow.last('.data.id') };
    }

    async function order(id: string): Promise<string> {
      await flow.expect(200, 'the order', 'GET', `/app/medical-purchase-orders/${id}`);
      return flow.last(ORDER);
    }

    async function credit(supplier: string, id: string): Promise<string> {
      await flow.expect(200, 'the credit', 'GET', `/app/suppliers/${supplier}/credits/${id}`);
      return flow.last('[.data.applied_amount, .data.status] | map(tostring) | join(",")');
    }

    /** Every order of the supplier: total = paid + credited + due; no credit over its amount. */
    async function expectBalanced(supplier: string): Promise<void> {
      const orders = await operatorQuery<{ bad: number }[]>`
        SELECT count(*)::int AS bad FROM app.medical_purchase_orders o
        WHERE o.supplier_id = (SELECT id FROM app.suppliers WHERE public_id = ${supplier})
          AND o.total <> o.paid_amount + o.credited_amount + o.due_amount`;
      expect(orders[0]?.bad, 'every bill = paid + credits used + due').toBe(0);
      const sums = await operatorQuery<{ credited: string; applied: string; over: number }[]>`
        SELECT
          (SELECT coalesce(sum(credited_amount), 0)::text FROM app.medical_purchase_orders
            WHERE supplier_id = s.id) AS credited,
          (SELECT coalesce(sum(applied_amount), 0)::text FROM app.supplier_credits
            WHERE supplier_id = s.id) AS applied,
          (SELECT count(*)::int FROM app.supplier_credits
            WHERE supplier_id = s.id AND applied_amount > amount) AS over
        FROM app.suppliers s WHERE s.public_id = ${supplier}`;
      expect(Number(sums[0]?.credited), 'credits used = credits applied').toBe(
        Number(sums[0]?.applied),
      );
      expect(sums[0]?.over, 'no credit used over its amount').toBe(0);
    }

    it('delete: ₹700 due, the credit adjusted; Undo brings the payment back', async () => {
      const { supplier, orders, payments, credit: creditId } = await paidOrderWithCredit();
      const [orderId, payment] = [orders[0]!, payments[0]!];
      expect(await order(orderId)).toBe('1000,0,0');
      await flow.expect(
        204,
        'delete the payment',
        'DELETE',
        `/app/payments/${payment}?reason=mistake`,
      );
      expect(await order(orderId), 'the credit is used at once').toBe('0,300,700');
      expect(await credit(supplier, creditId)).toBe('300,adjusted');
      await flow.expect(200, 'the supplier', 'GET', `/app/suppliers/${supplier}`);
      flow.expectValue('₹700 to pay', '.data.payable', 700);
      await expectBalanced(supplier);

      await flow.expect(
        409,
        'a new ₹1,000 payment is more than due',
        'POST',
        `/app/suppliers/${supplier}/payments`,
        { branch_id: vesu, splits: [{ mode: 'cash', amount: 1000 }] },
      );
      flow.expectValue('new over due: why', REASON, 'more_than_due');

      await flow.expect(200, 'undo the delete', 'POST', `/app/payments/${payment}/restore`);
      expect(await order(orderId), 'paid again, the credit taken back').toBe('1000,0,0');
      expect(await credit(supplier, creditId)).toBe('0,open');
      await expectBalanced(supplier);
    });

    it('a smaller edit, then raising it back', async () => {
      const { supplier, orders, payments, credit: creditId } = await paidOrderWithCredit();
      const [orderId, payment] = [orders[0]!, payments[0]!];
      await flow.expect(200, 'lower to 500', 'PATCH', `/app/payments/${payment}`, {
        splits: [{ mode: 'cash', amount: 500 }],
      });
      expect(await order(orderId)).toBe('500,300,200');
      expect(await credit(supplier, creditId)).toBe('300,adjusted');
      await expectBalanced(supplier);
      await flow.expect(200, 'raise back to 1000', 'PATCH', `/app/payments/${payment}`, {
        splits: [{ mode: 'cash', amount: 1000 }],
      });
      expect(await order(orderId)).toBe('1000,0,0');
      expect(await credit(supplier, creditId)).toBe('0,open');
      await expectBalanced(supplier);
    });

    it('a reversal on a closed day, and deleting it', async () => {
      const { supplier, orders, payments, credit: creditId } = await paidOrderWithCredit();
      const [orderId, payment] = [orders[0]!, payments[0]!];
      const day = calendarDay(fixture, -3);
      await operatorQuery`
        UPDATE app.payments SET paid_at = ${`${day}T06:00:00.000Z`}::timestamptz
        WHERE public_id = ${payment}`;
      await closeDay(vesu, day);
      await flow.expect(200, 'reverse', 'POST', `/app/payments/${payment}/reverse`, {
        reason: 'x',
      });
      const reversal = flow.last('.data.id');
      expect(await order(orderId)).toBe('0,300,700');
      expect(await credit(supplier, creditId)).toBe('300,adjusted');
      await expectBalanced(supplier);
      await flow.expect(
        204,
        'delete the reversal',
        'DELETE',
        `/app/payments/${reversal}?reason=mistake`,
      );
      expect(await order(orderId)).toBe('1000,0,0');
      expect(await credit(supplier, creditId)).toBe('0,open');
      await expectBalanced(supplier);
    });

    it('a clinic stock bill without credits works as before', async () => {
      await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Vendor ${T}` });
      await flow.expect(200, 'a purchase paid in full', 'POST', '/app/stock-purchases', {
        stock_vendor_id: flow.last('.data.id'),
        items: [{ new_item: { name: `Gauze ${T}` }, quantity: 2, rate: 50 }],
        payment: { branch_id: vesu, splits: [{ mode: 'cash', amount: 100 }] },
      });
      const purchase = flow.last('.data.id');
      await flow.expect(200, 'its bill', 'GET', `/app/payments?stock_purchase_id=${purchase}`);
      const payment = flow.last('.data[0].id');
      await flow.expect(204, 'delete it', 'DELETE', `/app/payments/${payment}?reason=mistake`);
      await flow.expect(200, 'the purchase', 'GET', `/app/stock-purchases/${purchase}`);
      flow.expectValue(
        'due again',
        '[.data.paid_amount, .data.due_amount] | map(tostring) | join(",")',
        '0,100',
      );
      await flow.expect(200, 'undo', 'POST', `/app/payments/${payment}/restore`);
      await flow.expect(200, 'the purchase', 'GET', `/app/stock-purchases/${purchase}`);
      flow.expectValue(
        'paid again',
        '[.data.paid_amount, .data.due_amount] | map(tostring) | join(",")',
        '100,0',
      );
    });

    it('the newer bill due first, then the older: the credit ends on the oldest', async () => {
      const { supplier, orders, payments, credit: creditId } = await paidOrderWithCredit(2);
      await flow.expect(
        204,
        'the newer bill',
        'DELETE',
        `/app/payments/${payments[1]}?reason=mistake`,
      );
      expect(await order(orders[1]!), 'the only bill due takes it').toBe('0,300,700');
      await flow.expect(
        204,
        'the older bill',
        'DELETE',
        `/app/payments/${payments[0]}?reason=mistake`,
      );
      const dues = [await order(orders[0]!), await order(orders[1]!)];
      expect(dues, 'laid again from the oldest').toEqual(['0,300,700', '0,0,1000']);
      expect(await credit(supplier, creditId)).toBe('300,adjusted');
      await expectBalanced(supplier);
      await flow.expect(200, 'undo the older', 'POST', `/app/payments/${payments[0]}/restore`);
      const after = [await order(orders[0]!), await order(orders[1]!)];
      expect(after, 'the credit moves to the bill still due').toEqual(['1000,0,0', '0,300,700']);
      await expectBalanced(supplier);
    });

    it('two payments of one supplier deleted at once stay consistent', async () => {
      const { supplier, orders, payments, credit: creditId } = await paidOrderWithCredit(2);
      const answers = await Promise.all(
        payments.map((payment) =>
          new AppFlow(app, fixture)
            .as('owner')
            .call('DELETE', `/app/payments/${payment}?reason=mistake`),
        ),
      );
      expect(outcomes(answers)).toEqual(['204', '204']);
      const dues = [await order(orders[0]!), await order(orders[1]!)];
      expect(dues, 'the credit on the oldest bill').toEqual(['0,300,700', '0,0,1000']);
      expect(await credit(supplier, creditId)).toBe('300,adjusted');
      await expectBalanced(supplier);
    });
  });
});
