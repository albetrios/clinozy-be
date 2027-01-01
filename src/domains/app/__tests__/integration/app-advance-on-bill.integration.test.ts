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

/**
 * Iteration fix-refunds-credits-and-package-changes, bug 151 (RC11): an advance — a receipt paid
 * before any bill — shows what is left of it (`advance_left` on the payment, `advance_total` on the
 * contact) and is used on a later bill in one request (`POST /app/payments/{payment_id}/use-on-bill`):
 * a credit from the advance used on the bill, so the advance's own day (closed or not) never
 * changes and the day's cash stays the same. Two people at once, a double click and retry, a stale
 * screen, another branch, roles, every undo, and advances taken before the change.
 */
describe('App — an advance is read and used on a bill (bug 151)', () => {
  const S = String(Date.now());
  const digits = `6${S.slice(-7)}`;
  const REASON = '.error.reason';
  const MONEY = '[.data.paid_amount, .data.due_amount] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let today = '';
  let yesterday = '';
  let yesterdayClose = '';
  let people = 0;
  let treatment = '';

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

  /** A contact with a patient file; the contact's id. */
  async function patient(firstName: string): Promise<string> {
    people += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `file ${firstName}`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    return contact;
  }

  /** A ₹14,160 bill (₹12,000 + 18% GST) at a branch; its id. */
  async function bill(contact: string, branch = vesu): Promise<string> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ quantity: 1, offering_id: treatment }],
    });
    return flow.last('.data.id');
  }

  /** A cash receipt with no bill — an advance; its id. */
  async function advance(contact: string, amount: number, branch = vesu): Promise<string> {
    await flow.expect(200, `an advance of ${amount}`, 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: branch,
      contact_id: contact,
      splits: [{ mode: 'cash', amount }],
    });
    return flow.last('.data.id');
  }

  /** The use-on-bill path of an advance. */
  function useOf(payment: string): string {
    return `/app/payments/${payment}/use-on-bill`;
  }

  /** A bill's paid and due amounts, as `paid,due`. */
  async function moneyOf(invoice: string): Promise<string> {
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${invoice}`);
    return flow.last(MONEY);
  }

  /** What is left of an advance. */
  async function leftOf(payment: string): Promise<string> {
    await flow.expect(200, 'the advance', 'GET', `/app/payments/${payment}`);
    return flow.last('.data.advance_left | tostring');
  }

  /** The contact's advances left, in total. */
  async function totalOf(contact: string): Promise<string> {
    await flow.expect(200, 'the contact', 'GET', `/app/contacts/${contact}`);
    return flow.last('.data.advance_total | tostring');
  }

  /** Today's expected cash at Vesu. */
  async function cashToday(): Promise<string> {
    await flow.expect(200, 'the day list', 'GET', `/app/day-closes?branch_id=${vesu}`);
    const id = flow.last(`[.data[] | select(.close_date == "${today}")][0].id`);
    await flow.expect(200, 'today', 'GET', `/app/day-closes/${id}`);
    return flow.last('.data.expected_cash | tostring');
  }

  /** Moves a payment to yesterday (test setup: a payment of a day that is now closed). */
  async function dateYesterday(payment: string): Promise<void> {
    await operatorQuery`
      UPDATE app.payments SET paid_at = ${`${yesterday}T06:00:00.000Z`}::timestamptz
      WHERE public_id = ${payment}`;
  }

  /** Closes yesterday at Vesu with what its drawer holds. */
  async function closeYesterday(): Promise<void> {
    if (yesterdayClose === '') {
      await flow.expect(200, 'open yesterday', 'POST', '/app/day-closes', {
        branch_id: vesu,
        close_date: yesterday,
      });
      yesterdayClose = flow.last('.data.id');
    }
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${yesterdayClose}`);
    await flow.expect(200, 'close it', 'POST', `/app/day-closes/${yesterdayClose}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
  }

  /** Reopens yesterday at Vesu. */
  async function reopenYesterday(): Promise<void> {
    await flow.expect(200, 'reopen it', 'POST', `/app/day-closes/${yesterdayClose}/reopen`, {
      reason: 'Recount',
    });
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;
    today = calendarDay(fixture, 0);
    yesterday = calendarDay(fixture, -1);
    await flow.expect(200, 'a treatment', 'POST', '/app/offerings', {
      name: `Laser ${S}`,
      category: 'treatment',
      price: 12000,
      gst_percent: 18,
    });
    treatment = flow.last('.data.id');
    await flow.expect(200, 'open today', 'POST', '/app/day-closes', {
      branch_id: vesu,
      close_date: today,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-5: the advance shows, is used on the bill in one step, the due drops, the cash does not move', async () => {
    const lata = await patient('Lata');
    const paid = await advance(lata, 5000);
    expect(await leftOf(paid), 'the advance left').toBe('5000');
    expect(await totalOf(lata), "the contact's advances").toBe('5000');
    await flow.expect(
      200,
      'her advances',
      'GET',
      `/app/payments?contact_id=${lata}&is_advance=true`,
    );
    flow.expectValue('listed', '[.data[].id] | join(",")', paid);

    const invoice = await bill(lata);
    expect(await moneyOf(invoice)).toBe('0,14160');
    const cash = await cashToday();
    await flow.expect(200, 'use it', 'POST', useOf(paid), { invoice_id: invoice, amount: 5000 });
    flow.expectValue('a receipt on the bill', '.data.invoice_id', invoice);
    flow.expectValue('paid by credit', '.data.splits[0].mode', 'credit');
    flow.expectValue('from the advance', '.data.advance_payment_id', paid);
    expect(await moneyOf(invoice), '₹9,160 left to pay').toBe('5000,9160');
    expect(await leftOf(paid), 'the advance is gone').toBe('0');
    expect(await totalOf(lata)).toBe('0');
    expect(await cashToday(), "the day's cash does not change").toBe(cash);
    await flow.expect(
      200,
      'her advances',
      'GET',
      `/app/payments?contact_id=${lata}&is_advance=true`,
    );
    flow.expectValue('none left', '.data | length', 0);

    await flow.expect(409, 'use it again', 'POST', useOf(paid), { invoice_id: invoice, amount: 1 });
    flow.expectValue('nothing left', REASON, 'more_than_left');
  });

  it('part of it; never more than the bill owes; never another person’s bill; only an advance', async () => {
    const ravi = await patient('Ravi');
    const mira = await patient('Mira');
    const paid = await advance(ravi, 20000);
    const invoice = await bill(ravi);
    await flow.expect(409, 'over the due', 'POST', useOf(paid), {
      invoice_id: invoice,
      amount: 15000,
    });
    flow.expectValue('more than the bill owes', REASON, 'more_than_due');
    const other = await bill(mira);
    await flow.expect(409, "Mira's bill", 'POST', useOf(paid), { invoice_id: other, amount: 100 });
    flow.expectValue('another person', REASON, 'other_contact');
    expect(await moneyOf(other), "Mira's bill unchanged").toBe('0,14160');
    await flow.expect(200, 'use 4,000', 'POST', useOf(paid), { invoice_id: invoice, amount: 4000 });
    const onBill = flow.last('.data.id');
    expect(await leftOf(paid)).toBe('16000');
    await flow.expect(409, 'a bill receipt is no advance', 'POST', useOf(onBill), {
      invoice_id: invoice,
      amount: 1,
    });
    flow.expectValue('not an advance', REASON, 'not_advance');
    await flow.expect(400, 'no amount', 'POST', useOf(paid), { invoice_id: invoice });
  });

  it("the advance's day already closed: still used, the closed day never changes", async () => {
    const usha = await patient('Usha');
    const paid = await advance(usha, 3000);
    await dateYesterday(paid);
    await closeYesterday();
    const invoice = await bill(usha);
    await flow.expect(409, 'the old way: move it onto the bill', 'PATCH', `/app/payments/${paid}`, {
      invoice_id: invoice,
    });
    flow.expectValue('its day is closed', REASON, 'day_closed');
    await flow.expect(200, 'use it', 'POST', useOf(paid), { invoice_id: invoice, amount: 3000 });
    expect(await moneyOf(invoice)).toBe('3000,11160');
    await flow.expect(409, 'reverse the used advance', 'POST', `/app/payments/${paid}/reverse`, {
      reason: 'x',
    });
    flow.expectValue('it is used', REASON, 'advance_used');
    await reopenYesterday();
  });

  it('two people use one advance at once on two bills — never more than it holds', async () => {
    const asha = await patient('Asha');
    const paid = await advance(asha, 5000);
    const first = await bill(asha);
    const second = await bill(asha);
    const answers = await Promise.all([
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', useOf(paid), { invoice_id: first, amount: 3000 }),
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', useOf(paid), { invoice_id: second, amount: 3000 }),
    ]);
    expect(outcomes(answers)).toEqual(['200', '409 more_than_left']);
    expect(await leftOf(paid)).toBe('2000');
    const paidOn = [await moneyOf(first), await moneyOf(second)].sort();
    expect(paidOn).toEqual(['0,14160', '3000,11160']);
  });

  it('double click and retry: the same key answers once; a fresh key on a stale screen is refused in words', async () => {
    const kiran = await patient('Kiran');
    const paid = await advance(kiran, 5000);
    const invoice = await bill(kiran);
    const key = `double-${S}`;
    const body = { invoice_id: invoice, amount: 5000 };
    const answers = await Promise.all([
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', useOf(paid), body, { idempotencyKey: key }),
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', useOf(paid), body, { idempotencyKey: key }),
    ]);
    expect(
      answers.some((answer) => answer.status === 200),
      'one saves',
    ).toBe(true);
    await flow.call('POST', useOf(paid), body, { idempotencyKey: key });
    expect(flow.lastBody(), 'a retry replays the first answer').toEqual(
      answers.find((answer) => answer.status === 200)?.body,
    );
    const rows = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.payments
      WHERE advance_payment_id = (SELECT id FROM app.payments WHERE public_id = ${paid})`;
    expect(rows[0]?.count, 'one use').toBe(1);
    expect(await moneyOf(invoice)).toBe('5000,9160');
    await flow.expect(409, 'a stale screen, a fresh key', 'POST', useOf(paid), body, {
      language: 'en',
    });
    flow.expectValue('refused', REASON, 'more_than_left');
    flow.expectValue('in words', '.error.detail | length > 0', true);
    await flow.expect(422, 'no key', 'POST', useOf(paid), body, { idempotencyKey: false });
  });

  it('an advance in another branch: the receipt lands at the bill’s branch; a Vesu-only member cannot reach it', async () => {
    const neha = await patient('Neha');
    const paid = await advance(neha, 2000, adajan);
    const invoice = await bill(neha);
    await new AppFlow(app, fixture)
      .as('front_desk')
      .expect(404, 'a Vesu member and an Adajan advance', 'POST', useOf(paid), {
        invoice_id: invoice,
        amount: 2000,
      });
    await flow.expect(200, 'the owner uses it', 'POST', useOf(paid), {
      invoice_id: invoice,
      amount: 2000,
    });
    flow.expectValue('at the bill’s branch', '.data.branch_id', vesu);
    expect(await moneyOf(invoice)).toBe('2000,12160');
    expect(await leftOf(paid)).toBe('0');
  });

  it('another role: without payment:create it is a 403, nothing moves', async () => {
    const gita = await patient('Gita');
    const paid = await advance(gita, 1000);
    const invoice = await bill(gita);
    await new AppFlow(app, fixture)
      .as('marketing')
      .expect(403, 'marketing', 'POST', useOf(paid), { invoice_id: invoice, amount: 1000 });
    expect(await leftOf(paid)).toBe('1000');
    expect(await moneyOf(invoice)).toBe('0,14160');
  });

  it('undo: delete and restore the use, reverse it and delete the reversal — the advance comes back and goes again', async () => {
    const sita = await patient('Sita');
    const paid = await advance(sita, 5000);
    const invoice = await bill(sita);
    await flow.expect(200, 'use it', 'POST', useOf(paid), { invoice_id: invoice, amount: 5000 });
    const used = flow.last('.data.id');
    const credit = flow.last('.data.pending_credit_id');

    await flow.expect(
      409,
      'delete the used advance',
      'DELETE',
      `/app/payments/${paid}?reason=mistake`,
    );
    flow.expectValue('it is used', REASON, 'advance_used');

    await flow.expect(204, 'delete the use', 'DELETE', `/app/payments/${used}?reason=mistake`);
    expect(await moneyOf(invoice), 'due again').toBe('0,14160');
    expect(await leftOf(paid), 'the advance is back').toBe('5000');
    await flow.expect(404, 'no credit left open', 'GET', `/app/pending-credits/${credit}`);

    await flow.expect(200, 'restore the use', 'POST', `/app/payments/${used}/restore`);
    expect(await moneyOf(invoice)).toBe('5000,9160');
    expect(await leftOf(paid), 'used again').toBe('0');

    await dateYesterday(used);
    await closeYesterday();
    await flow.expect(200, 'reverse the use', 'POST', `/app/payments/${used}/reverse`, {
      reason: 'x',
    });
    const reversal = flow.last('.data.id');
    expect(await moneyOf(invoice), 'reversed: due again').toBe('0,14160');
    expect(await leftOf(paid), 'reversed: the advance is back').toBe('5000');

    const other = await bill(sita);
    await flow.expect(200, 'use 3,000 elsewhere', 'POST', useOf(paid), {
      invoice_id: other,
      amount: 3000,
    });
    await flow.expect(
      409,
      'bring the old use back',
      'DELETE',
      `/app/payments/${reversal}?reason=mistake`,
    );
    flow.expectValue('not enough left', REASON, 'more_than_left');
    expect(await moneyOf(invoice), 'the old use stays undone').toBe('0,14160');
    expect(await leftOf(paid)).toBe('2000');
    await reopenYesterday();
  });

  it('advances taken before the change, and a hand-made credit from an advance, show the right left figure', async () => {
    const hema = await patient('Hema');
    const paid = await advance(hema, 4000);
    await operatorQuery`
      UPDATE app.payments SET created_at = now() - interval '30 days', paid_at = now() - interval '30 days'
      WHERE public_id = ${paid}`;
    expect(await leftOf(paid), 'an old advance').toBe('4000');
    await flow.expect(200, 'a credit from the advance', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 1500,
      reason: 'Advance not used',
      contact_id: hema,
      source_payment_id: paid,
    });
    expect(await leftOf(paid), 'the credit holds 1,500 of it').toBe('2500');
    expect(await totalOf(hema)).toBe('2500');
    await flow.expect(200, 'a bill receipt', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: hema,
      invoice_id: await bill(hema),
      splits: [{ mode: 'cash', amount: 100 }],
    });
    flow.expectValue('not an advance', '.data.advance_left', 'null');
  });
});
