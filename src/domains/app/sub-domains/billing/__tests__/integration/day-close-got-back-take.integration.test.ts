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
 * A take got back in money is counted once in the day close (iteration
 * fix-refunds-credits-and-package-changes, bug 150, must-not-break "money is counted once in the
 * day close"): a take that names a bill now becomes a receipt on that bill, and that receipt is the
 * one cash entry of the day for it — never a receipt and a money-back both. A take naming no bill
 * stays one money-back entry, as before.
 */
describe('Day close — a got-back take is counted once (bug 150)', () => {
  const S = String(Date.now());
  const digits = `5${S.slice(-7)}`;
  const FIGURES =
    '[.data.cash_in, .data.cash_out, .data.net_by_mode.cash, .data.entry_count] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let today = '';
  let dayClose = '';
  let people = 0;
  let consult = '';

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

  /** Today's figures at Vesu: `cash_in,cash_out,cash net,entry_count`. */
  async function figures(): Promise<number[]> {
    await flow.expect(200, 'today', 'GET', `/app/day-closes/${dayClose}`);
    return flow.last(FIGURES).split(',').map(Number);
  }

  /** A take of `amount` with the contact, naming `invoice` (or none), got back in cash at Vesu. */
  async function takeGotBack(options: {
    contact: string;
    amount: number;
    invoice?: string;
  }): Promise<string[]> {
    await flow.expect(200, `take ${options.amount}`, 'POST', '/app/pending-credits', {
      direction: 'take',
      amount: options.amount,
      reason: 'Short payment',
      contact_id: options.contact,
      ...(options.invoice === undefined ? {} : { invoice_id: options.invoice }),
    });
    const take = flow.last('.data.id');
    await flow.expect(200, 'got it back', 'POST', `/app/pending-credits/${take}/settle`, {
      amount: options.amount,
      method: 'money',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount: options.amount }],
    });
    flow.expectValue('got back', '.data.status', 'got_back');
    return flow.last('.data.payment_ids | join(",")').split(',');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    today = calendarDay(fixture, 0);
    await flow.expect(200, 'a consult', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 0,
    });
    consult = flow.last('.data.id');
    await flow.expect(200, 'open today', 'POST', '/app/day-closes', {
      branch_id: vesu,
      close_date: today,
    });
    dayClose = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a take for a bill got back in cash: one receipt, ₹200 once in cash in, the close balances', async () => {
    const contact = await patient('Gita');
    await flow.expect(200, 'a ₹1,000 bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ quantity: 1, offering_id: consult }],
    });
    const bill = flow.last('.data.id');
    await flow.expect(200, '₹800 received', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      invoice_id: bill,
      splits: [{ mode: 'cash', amount: 800 }],
    });
    const [cashIn, cashOut, net, entries] = await figures();

    const payments = await takeGotBack({ contact, amount: 200, invoice: bill });
    expect(payments, 'one payment for the money got back').toHaveLength(1);
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${bill}`);
    flow.expectValue(
      'paid in full, once',
      '[.data.paid_amount, .data.due_amount] | map(tostring) | join(",")',
      '1000,0',
    );
    await flow.expect(200, "the bill's payments", 'GET', `/app/payments?invoice_id=${bill}`);
    flow.expectValue(
      'two receipts: ₹800 and the ₹200 got back',
      '[.data[].amount] | sort | map(tostring) | join(",")',
      '200,800',
    );

    expect(await figures(), 'the ₹200 counted once').toEqual([
      (cashIn ?? 0) + 200,
      cashOut,
      (net ?? 0) + 200,
      (entries ?? 0) + 1,
    ]);
  });

  it('a take naming no bill stays one money-back entry; closing the day balances to the rupee', async () => {
    const contact = await patient('Hema');
    const [cashIn, cashOut, net, entries] = await figures();
    const payments = await takeGotBack({ contact, amount: 300 });
    expect(payments, 'one payment').toHaveLength(1);
    expect(await figures(), 'the ₹300 counted once').toEqual([
      (cashIn ?? 0) + 300,
      cashOut,
      (net ?? 0) + 300,
      (entries ?? 0) + 1,
    ]);

    await flow.expect(200, 'today', 'GET', `/app/day-closes/${dayClose}`);
    const expected = Number(flow.last('.data.expected_cash'));
    const opening = Number(flow.last('.data.opening_cash'));
    const [inNow, outNow] = await figures();
    expect(expected, 'expected cash = opening + in − out').toBe(
      opening + (inNow ?? 0) - (outNow ?? 0),
    );
    await flow.expect(
      200,
      'close the day with what the drawer holds',
      'POST',
      `/app/day-closes/${dayClose}/close`,
      {
        counted_cash: expected,
      },
    );
    flow.expectValue('no difference', '.data.difference | tostring', '0');
    flow.expectValue('the closed day keeps the figures', '.data.cash_in | tostring', String(inNow));
  });
});
