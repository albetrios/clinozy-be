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
 * A medicine return's refund goes only with its return (iteration
 * fix-refunds-credits-and-package-changes, bug 148, RC9): the refund alone is never deleted,
 * reversed or restored — a 409 `refund_of_return`; "Undo return" takes back the refund (a delete on
 * an open day, a reversal on a closed one, or the store credit), the stock and the sale's returned
 * mark together; its mode can still change.
 */
describe('Medical store — undo a return (bug 148)', () => {
  const S = String(Date.now());
  const T = `u${S}`;
  const REASON = '.error.reason';
  const SALE =
    '[.data.status, .data.returned_amount, .data.items[0].returned_quantity, .data.invoice.paid_amount, .data.invoice.due_amount] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let maker = '';
  let buyer = '';
  let names = 0;

  /** A medicine at ₹100 a pack, no GST, one batch of `quantity`. */
  async function medicine(quantity: number): Promise<string> {
    names += 1;
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Tablet ${names} ${T}`,
      manufacturer_id: maker,
      mrp: 100,
      gst_percent: 0,
      batches: [
        { batch_number: 'B1', expiry_month: monthFromNow(20), quantity, purchase_rate: 60 },
      ],
    });
    return flow.last('.data.id');
  }

  async function stock(id: string): Promise<string> {
    await flow.expect(200, 'the medicine', 'GET', `/app/medicines/${id}`);
    return flow.last('.data.quantity');
  }

  /** A sale of `quantity` packs paid in full in cash; its id, line and invoice. */
  async function paidSale(
    id: string,
    quantity: number,
  ): Promise<{ sale: string; line: string; invoice: string }> {
    await flow.expect(200, 'sell', 'POST', '/app/medical-sales', {
      branch_id: branch,
      contact_id: buyer,
      items: [{ medicine_id: id, quantity }],
      payment: { splits: [{ mode: 'cash', amount: quantity * 100 }] },
    });
    return {
      sale: flow.last('.data.id'),
      line: flow.last('.data.items[0].invoice_item_id'),
      invoice: flow.last('.data.invoice.id'),
    };
  }

  /** Returns `quantity` unused packs; the return's id, and its refund payment's (none for credit). */
  async function giveBack(options: {
    sale: string;
    line: string;
    quantity: number;
    mode?: string;
    reason?: string;
  }): Promise<{ returned: string; refund: string; credit: string }> {
    await flow.expect(200, 'return', 'POST', `/app/medical-sales/${options.sale}/returns`, {
      items: [{ invoice_item_id: options.line, quantity: options.quantity }],
      reason: options.reason ?? 'unused',
      refund_mode: options.mode ?? 'cash',
    });
    const returned = flow.last('.data.returns[-1].id');
    const credit = flow.last('.data.returns[-1].pending_credit_id');
    const invoice = flow.last('.data.invoice.id');
    await flow.expect(200, 'the refunds', 'GET', `/app/payments?invoice_id=${invoice}&kind=refund`);
    return { returned, refund: flow.last('.data[0].id'), credit };
  }

  const undoPath = (sale: string, returned: string) =>
    `/app/medical-sales/${sale}/returns/${returned}/undo`;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    maker = flow.last('.data.id');
    await flow.expect(200, 'a buyer', 'POST', '/app/contacts', {
      first_name: 'Riya',
      last_name: T,
      phones: [{ phone: `+917${S.slice(-7)}31`, is_primary: true }],
    });
    buyer = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it("the refund alone can't be deleted or reversed; its mode still changes", async () => {
    const id = await medicine(20);
    const { sale, line } = await paidSale(id, 5);
    const { refund } = await giveBack({ sale, line, quantity: 2 });
    expect(await stock(id)).toBe('17');

    await flow.expect(409, 'delete the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    flow.expectValue('delete: why', REASON, 'refund_of_return');
    flow.expectValue(
      'delete: says what to do',
      '.error.detail',
      'This refund belongs to a medicine return — undo the return from the sale (its mode can still be changed)',
    );
    await flow.expect(409, 'reverse the refund', 'POST', `/app/payments/${refund}/reverse`, {
      reason: 'Mistake',
    });
    flow.expectValue('reverse: why', REASON, 'refund_of_return');

    await flow.expect(200, 'cash → UPI', 'PATCH', `/app/payments/${refund}`, {
      splits: [{ mode: 'upi', amount: 200 }],
    });
    flow.expectValue(
      'same amount, the new mode',
      '[.data.amount, .data.splits[0].mode, .data.splits[0].amount, (.data.splits | length)] | map(tostring) | join(",")',
      '200,upi,200,1',
    );
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue('the sale did not move', SALE, 'returned,200,2,300,0');
    flow.expectValue(
      'the return shows the new mode (bug 148)',
      '[.data.returns[0].refund_mode, (.data.returns[0].refund_splits | length), .data.returns[0].refund_splits[0].mode, .data.returns[0].refund_splits[0].amount, .data.returns[0].refund_splits[1].mode, .data.returns[0].refund_splits[1].amount] | map(tostring) | join(",")',
      'upi,1,upi,200,null,null',
    );
    expect(await stock(id)).toBe('17');

    await flow.expect(200, 'split it: ₹50 cash, ₹150 UPI', 'PATCH', `/app/payments/${refund}`, {
      splits: [
        { mode: 'cash', amount: 50 },
        { mode: 'upi', amount: 150 },
      ],
    });
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue(
      'split: its largest mode, and both splits',
      '[.data.returns[0].refund_mode, (.data.returns[0].refund_splits | length), .data.returns[0].refund_splits[0].mode, .data.returns[0].refund_splits[0].amount, .data.returns[0].refund_splits[1].mode, .data.returns[0].refund_splits[1].amount] | map(tostring) | join(",")',
      'upi,2,cash,50,upi,150',
    );
  });

  it('undo return: stock back, the sale paid, returnable again; twice is a 409', async () => {
    const id = await medicine(20);
    const { sale, line } = await paidSale(id, 5);
    const { returned, refund } = await giveBack({ sale, line, quantity: 2 });
    const key = `undo-${T}`;
    await flow.expect(
      200,
      'undo the return',
      'POST',
      undoPath(sale, returned),
      { reason: 'mistake' },
      { idempotencyKey: key },
    );
    flow.expectValue('paid, nothing returned', SALE, 'paid,0,0,500,0');
    flow.expectValue(
      'the return is kept, undone',
      '[(.data.returns | length), (.data.returns[0].undone_at != null), .data.returns[0].undo_reason] | map(tostring) | join(",")',
      '1,true,mistake',
    );
    expect(await stock(id), 'the packs left the shelf again').toBe('15');
    await flow.expect(404, 'the refund is gone', 'GET', `/app/payments/${refund}`);
    await flow.expect(
      409,
      'its refund never comes back alone',
      'POST',
      `/app/payments/${refund}/restore`,
    );
    flow.expectValue('restore: why', REASON, 'refund_of_return');

    await flow.expect(
      200,
      'a retry with the same key replays',
      'POST',
      undoPath(sale, returned),
      { reason: 'mistake' },
      { idempotencyKey: key },
    );
    expect(await stock(id), 'the replay moved nothing').toBe('15');
    await flow.expect(409, 'undo twice', 'POST', undoPath(sale, returned), { reason: 'mistake' });
    flow.expectValue('twice: why', REASON, 'return_undone');

    await flow.expect(
      200,
      'all five can come back now',
      'POST',
      `/app/medical-sales/${sale}/returns`,
      {
        items: [{ invoice_item_id: line, quantity: 5 }],
        reason: 'unused',
        refund_mode: 'cash',
      },
    );
    flow.expectValue('the whole sale returned', SALE, 'returned,500,5,0,0');
    expect(await stock(id)).toBe('20');
  });

  it('undo return needs a reason; a note for other', async () => {
    const id = await medicine(5);
    const { sale, line } = await paidSale(id, 2);
    const { returned } = await giveBack({ sale, line, quantity: 1 });
    await flow.expect(400, 'no reason', 'POST', undoPath(sale, returned), {});
    await flow.expect(400, 'other without a note', 'POST', undoPath(sale, returned), {
      reason: 'other',
    });
    await flow.expect(
      404,
      'another sale’s return',
      'POST',
      undoPath((await paidSale(id, 1)).sale, returned),
      {
        reason: 'mistake',
      },
    );
  });

  it('packs sold since: not enough stock to undo', async () => {
    const id = await medicine(5);
    const { sale, line } = await paidSale(id, 5);
    const { returned } = await giveBack({ sale, line, quantity: 2 });
    await paidSale(id, 2);
    await flow.expect(409, 'undo', 'POST', undoPath(sale, returned), { reason: 'mistake' });
    flow.expectValue('why', REASON, 'not_enough_stock');
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue('nothing moved', SALE, 'returned,200,2,300,0');
  });

  it('a store-credit return: undo takes the credit back; a used credit refuses', async () => {
    const id = await medicine(20);
    const { sale, line } = await paidSale(id, 5);
    const { returned, credit } = await giveBack({ sale, line, quantity: 2, mode: 'credit' });
    expect(await stock(id)).toBe('17');
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue(
      'store credit: mode credit, no refund splits',
      '[.data.returns[0].refund_mode, (.data.returns[0].refund_splits | length)] | map(tostring) | join(",")',
      'credit,0',
    );
    await flow.expect(200, 'undo it', 'POST', undoPath(sale, returned), { reason: 'wrong_mode' });
    flow.expectValue('paid, nothing returned', SALE, 'paid,0,0,500,0');
    expect(await stock(id)).toBe('15');
    await flow.expect(404, 'the credit is gone', 'GET', `/app/pending-credits/${credit}`);
    await flow.expect(
      409,
      'the credit never comes back alone',
      'POST',
      `/app/pending-credits/${credit}/restore`,
    );
    flow.expectValue('restore credit: why', REASON, 'return_undone');
    flow.expectValue(
      'restore credit: says it is the undone return’s credit',
      '.error.detail',
      "This store credit belongs to a return that was undone — it can't come back",
    );

    const used = await giveBack({ sale, line, quantity: 1, mode: 'credit' });
    await flow.expect(
      200,
      'give some of it back',
      'POST',
      `/app/pending-credits/${used.credit}/settle`,
      {
        amount: 50,
        method: 'money',
        branch_id: branch,
        splits: [{ mode: 'cash', amount: 50 }],
      },
    );
    await flow.expect(409, 'undo', 'POST', undoPath(sale, used.returned), { reason: 'mistake' });
    flow.expectValue('used: why', REASON, 'credit_settled');
    expect(await stock(id), 'nothing moved').toBe('16');
  });

  it('a refund that is not from a return is still deleted on its day and restored', async () => {
    const id = await medicine(5);
    const { invoice } = await paidSale(id, 2);
    await flow.expect(200, 'a plain refund', 'POST', `/app/invoices/${invoice}/credit-notes`, {
      amount: 50,
      reason: 'Goodwill',
      splits: [{ mode: 'cash', amount: 50 }],
    });
    await flow.expect(200, 'the refunds', 'GET', `/app/payments?invoice_id=${invoice}&kind=refund`);
    const refund = flow.last('.data[0].id');
    flow.expectValue(
      'a plain refund names no sale or return',
      '[.data[0].medical_sale_id, .data[0].medical_sale_return_id] | map(tostring) | join(",")',
      'null,null',
    );
    await flow.expect(204, 'delete it', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    await flow.expect(200, 'restore it', 'POST', `/app/payments/${refund}/restore`);
  });

  it('a deleted refund restored after a store-credit return: never more than paid less held', async () => {
    const id = await medicine(10);
    const { sale, line, invoice } = await paidSale(id, 5);
    await flow.expect(200, 'a plain refund', 'POST', `/app/invoices/${invoice}/credit-notes`, {
      amount: 300,
      reason: 'Goodwill',
      splits: [{ mode: 'cash', amount: 300 }],
    });
    await flow.expect(200, 'the refunds', 'GET', `/app/payments?invoice_id=${invoice}&kind=refund`);
    const refund = flow.last('.data[0].id');
    await flow.expect(204, 'delete it', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    await giveBack({ sale, line, quantity: 3, mode: 'credit' });
    await flow.expect(409, 'restore the refund', 'POST', `/app/payments/${refund}/restore`);
    flow.expectValue('restore: why', REASON, 'more_than_paid');
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue('paid stays 500', '.data.invoice.paid_amount', 500);
  });

  it('two undos at once: one 200, one 409; an undo and a new return at once stay right', async () => {
    const id = await medicine(20);
    const { sale, line } = await paidSale(id, 5);
    const { returned } = await giveBack({ sale, line, quantity: 2 });
    const answers = await Promise.all(
      ['first tab', 'second tab'].map(() =>
        new AppFlow(app, fixture).call('POST', undoPath(sale, returned), { reason: 'mistake' }),
      ),
    );
    expect(
      answers
        .map((answer) =>
          answer.status === 200 ? '200' : `${answer.status} ${jsonQuery(answer.body, REASON)}`,
        )
        .sort(),
    ).toEqual(['200', '409 return_undone']);
    expect(await stock(id)).toBe('15');

    const second = await giveBack({ sale, line, quantity: 1 });
    const both = await Promise.all([
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', undoPath(sale, second.returned), { reason: 'mistake' }),
      new AppFlow(app, fixture).as('owner').call('POST', `/app/medical-sales/${sale}/returns`, {
        items: [{ invoice_item_id: line, quantity: 4 }],
        reason: 'unused',
        refund_mode: 'cash',
      }),
    ]);
    const statuses = both.map((answer) => answer.status);
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    const returnedQuantity = Number(flow.last('.data.items[0].returned_quantity'));
    const returnedAmount = Number(flow.last('.data.returned_amount'));
    const shelf = Number(await stock(id));
    expect(shelf, 'what is on the shelf matches what came back').toBe(15 + returnedQuantity);
    expect(returnedAmount, 'the money matches what came back').toBe(returnedQuantity * 100);
    expect(statuses[0]).toBe(200);
  });

  it('an undo and a mode change of its refund at once, many rounds: never a deadlock', async () => {
    // Lock order (payment row, then pending credit, then bills): the undo holds the refund before
    // the bill, as the mode change does — else the two wait in a circle and Postgres kills one
    // (a 409 `resource_busy`).
    const rounds = 8;
    const seen: string[] = [];
    const id = await medicine(rounds * 2);
    for (let round = 0; round < rounds; round += 1) {
      const { sale, line } = await paidSale(id, 2);
      const { returned, refund } = await giveBack({ sale, line, quantity: 1 });
      const [undo, change] = await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', undoPath(sale, returned), { reason: 'mistake' }),
        new AppFlow(app, fixture)
          .as('owner')
          .call('PATCH', `/app/payments/${refund}`, { splits: [{ mode: 'upi', amount: 100 }] }),
      ]);
      const label = `round ${round}: undo ${undo.status} ${JSON.stringify(undo.body)}; change ${change.status} ${JSON.stringify(change.body)}`;
      expect(undo.status, label).toBe(200);
      expect([200, 404, 409], label).toContain(change.status);
      if (change.status === 409) {
        expect(jsonQuery(change.body as never, REASON), label).not.toBe('resource_busy');
      }
      await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
      flow.expectValue(`${label}: undone, paid in full`, SALE, 'paid,0,0,200,0');
      seen.push(change.status === 200 ? 'change first' : 'undo first');
    }
    expect(seen).toHaveLength(rounds);
    expect(await stock(id), 'every undo took its pack back off the shelf').toBe('0');
  }, 120_000);

  it('a refund on a closed day: undo writes a reversal today; the closed day never changes', async () => {
    const id = await medicine(20);
    const { sale, line, invoice } = await paidSale(id, 5);
    const { returned, refund } = await giveBack({ sale, line, quantity: 2 });
    const yesterday = calendarDay(fixture, -1);
    // The refund (and the sale's receipt) as if made yesterday
    await operatorQuery`
      UPDATE app.payments SET paid_at = paid_at - interval '1 day'
      WHERE invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${invoice})`;
    await flow.expect(200, 'open yesterday', 'POST', '/app/day-closes', {
      branch_id: branch,
      close_date: yesterday,
      opening_source: 'recounted',
      opening_cash: 10000,
    });
    const close = flow.last('.data.id');
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${close}`);
    const expected = flow.last('.data.expected_cash');
    await flow.expect(200, 'close it', 'POST', `/app/day-closes/${close}/close`, {
      counted_cash: Number(expected),
    });

    await flow.expect(409, 'delete the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    flow.expectValue('closed day: the right reason', REASON, 'refund_of_return');
    await flow.expect(409, 'reverse the refund', 'POST', `/app/payments/${refund}/reverse`, {
      reason: 'x',
    });
    flow.expectValue('reverse: why', REASON, 'refund_of_return');

    await flow.expect(200, 'undo the return', 'POST', undoPath(sale, returned), {
      reason: 'wrong_items',
    });
    flow.expectValue('paid again', SALE, 'paid,0,0,500,0');
    expect(await stock(id)).toBe('15');
    await flow.expect(200, 'the refund stays', 'GET', `/app/payments/${refund}`);
    flow.expectValue(
      'reversed, on its closed day',
      '[.data.is_settled, (.data.reversed_by_payment_id != null)] | map(tostring) | join(",")',
      'true,true',
    );
    const reversal = flow.last('.data.reversed_by_payment_id');
    flow.expectValue(
      'the refund names its sale and return',
      '[.data.medical_sale_id, .data.medical_sale_return_id] | join(",")',
      `${sale},${returned}`,
    );
    await flow.expect(200, 'the ledger of the bill', 'GET', `/app/payments?invoice_id=${invoice}`);
    flow.expectValue(
      'on the list: the refund and its reversal name them, the receipt does not',
      '[.data[] | [.kind, .medical_sale_id, .medical_sale_return_id] | map(tostring) | join(":")] | sort | join(",")',
      [`receipt:null:null`, `refund:${sale}:${returned}`, `reversal:${sale}:${returned}`]
        .sort()
        .join(','),
    );
    await flow.expect(200, 'the reversal', 'GET', `/app/payments/${reversal}`);
    flow.expectValue(
      'the reversal Undo wrote names the sale and the return too',
      '[.data.medical_sale_id, .data.medical_sale_return_id] | join(",")',
      `${sale},${returned}`,
    );
    flow.expectValue(
      'today, money back in',
      '[.data.kind, .data.amount, (.data.paid_at | startswith("' +
        calendarDay(fixture, 0).slice(0, 4) +
        '"))] | map(tostring) | join(",")',
      'reversal,200,true',
    );
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${close}`);
    flow.expectValue(
      'yesterday unchanged',
      '[.data.status, .data.expected_cash] | map(tostring) | join(",")',
      `closed,${expected}`,
    );
    await flow.expect(
      409,
      'the reversal never goes alone',
      'DELETE',
      `/app/payments/${reversal}?reason=mistake`,
    );
    flow.expectValue('delete reversal: why', REASON, 'refund_of_return');

    // The undone return's credit note no longer counts: not listed, and the sale can be voided
    await flow.expect(200, 'its credit notes', 'GET', `/app/invoices/${invoice}/credit-notes`);
    flow.expectValue('no live credit note', '.data | length', 0);
    await flow.expect(
      200,
      'the receipt',
      'GET',
      `/app/payments?invoice_id=${invoice}&kind=receipt`,
    );
    await flow.expect(
      200,
      'reverse the sale’s receipt',
      'POST',
      `/app/payments/${flow.last('.data[0].id')}/reverse`,
      {
        reason: 'Billed by mistake',
      },
    );
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue('nothing paid', SALE, 'unpaid,0,0,0,500');
    await flow.expect(
      204,
      'void the sale',
      'DELETE',
      `/app/medical-sales/${sale}?reason=billed_by_mistake`,
    );
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${close}`);
    flow.expectValue(
      'yesterday still unchanged',
      '[.data.status, .data.expected_cash] | map(tostring) | join(",")',
      `closed,${expected}`,
    );
  });

  it('another organization’s member: undo is a 404 and nothing moves', async () => {
    const id = await medicine(10);
    const { sale, line } = await paidSale(id, 4);
    const { returned, refund } = await giveBack({ sale, line, quantity: 2 });
    const stranger = await createAppFixture(app);
    const answer = await new AppFlow(app, stranger)
      .as('owner')
      .call('POST', undoPath(sale, returned), { reason: 'mistake' });
    expect(answer.status, 'another clinic’s sale is not found').toBe(404);
    expect(await stock(id), 'no pack moved').toBe('8');
    await flow.expect(200, 'the sale', 'GET', `/app/medical-sales/${sale}`);
    flow.expectValue('still returned', SALE, 'returned,200,2,200,0');
    flow.expectValue('the return is live', '.data.returns[0].undone_at', 'null');
    await flow.expect(200, 'the refund stays', 'GET', `/app/payments/${refund}`);
  });
});
