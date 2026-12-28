import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Money that stays right after an undo, a move, a delete or a wrong date (iteration
 * fix-lane-one-edge-cases-2026-12-28-vyuz, A-1 – A-11): undone payments, moved bills, kept bill
 * lines, package end dates, a credit's state, far-away dates, deleted linked records.
 */
describe('App — money edge cases (fix-lane-one-edge-cases)', () => {
  const S = String(Date.now());
  const digits = `6${S.slice(-7)}`;
  const REASON = '.error.reason';
  const FIELDS = '[.error.errors[].field] | join(",")';
  const MONEY = '[.data.paid_amount, .data.due_amount] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let today = '';
  let yesterday = '';
  /** Another day of today's financial year — a bill's date never leaves it (B11). */
  let otherDay = '';
  let yesterdayClose = '';
  let people = 0;

  /** A contact with a patient file; both ids. */
  async function patient(firstName: string): Promise<{ contact: string; file: string }> {
    people += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `file ${firstName}`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: branch,
    });
    return { contact, file: flow.last('.data.id') };
  }

  /** An offering at a round price without GST; its id. */
  async function offering(name: string, body: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 0,
      ...body,
    });
    return flow.last('.data.id');
  }

  /** A bill of one line; its id and its line's. */
  async function bill(
    contact: string,
    line: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ): Promise<{ id: string; line: string }> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ quantity: 1, ...line }],
      ...extra,
    });
    return { id: flow.last('.data.id'), line: flow.last('.data.items[0].id') };
  }

  /** A receipt on a bill; its id. */
  async function receipt(options: {
    contact: string;
    invoice: string;
    amount: number;
    mode?: string;
    paidAt?: string;
  }): Promise<string> {
    await flow.expect(200, `a receipt of ${options.amount}`, 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: branch,
      contact_id: options.contact,
      invoice_id: options.invoice,
      splits: [{ mode: options.mode ?? 'cash', amount: options.amount }],
      ...(options.paidAt === undefined ? {} : { paid_at: options.paidAt }),
    });
    return flow.last('.data.id');
  }

  /** The bill's paid and due amounts, as `paid,due`. */
  async function expectMoney(label: string, invoice: string, want: string): Promise<void> {
    await flow.expect(200, label, 'GET', `/app/invoices/${invoice}`);
    flow.expectValue(label, MONEY, want);
  }

  /** Closes yesterday with what the drawer should hold. */
  async function closeYesterday(): Promise<void> {
    if (yesterdayClose === '') {
      await flow.expect(200, 'open yesterday', 'POST', '/app/day-closes', {
        branch_id: branch,
        close_date: yesterday,
      });
      yesterdayClose = flow.last('.data.id');
    }
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${yesterdayClose}`);
    await flow.expect(200, 'close it', 'POST', `/app/day-closes/${yesterdayClose}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
  }

  /** Reopens yesterday, so its payments can be changed again. */
  async function reopenYesterday(): Promise<void> {
    await flow.expect(200, 'reopen it', 'POST', `/app/day-closes/${yesterdayClose}/reopen`, {
      reason: 'Recount',
    });
  }

  /** The patient's one package: its sessions and end date, as `total,valid_until`. */
  async function expectPackage(label: string, file: string, want: string): Promise<void> {
    await flow.expect(200, label, 'GET', `/app/patients/${file}/offerings`);
    flow.expectValue(
      label,
      '[.data[] | [.sessions_total, .valid_until] | map(tostring) | join(",")] | join(" ")',
      want,
    );
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    today = calendarDay(fixture, 0);
    yesterday = calendarDay(fixture, -1);
    otherDay = today.endsWith('-03-31') ? yesterday : calendarDay(fixture, 1);
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-1, A-2: an undone payment is locked until its undo entry is deleted', async () => {
    const asha = await patient('Asha');
    const facial = await offering('Facial', { price: 2000 });
    const { id: invoice } = await bill(asha.contact, { offering_id: facial });
    const cash = await receipt({
      contact: asha.contact,
      invoice,
      amount: 1000,
      paidAt: `${yesterday}T06:00:00.000Z`,
    });
    await closeYesterday();
    await flow.expect(200, 'undo it', 'POST', `/app/payments/${cash}/reverse`, {
      reason: 'Mistake',
    });
    const undo = flow.last('.data.id');
    await receipt({ contact: asha.contact, invoice, amount: 1000, mode: 'upi' });
    await reopenYesterday();

    await flow.expect(409, 'delete it', 'DELETE', `/app/payments/${cash}?reason=mistake`);
    flow.expectValue('delete: why', REASON, 'already_reversed');
    await flow.expect(409, 'change it', 'PATCH', `/app/payments/${cash}`, {
      splits: [{ mode: 'cash', amount: 2000 }],
    });
    flow.expectValue('change: why', REASON, 'already_reversed');
    await flow.expect(409, 'even its note', 'PATCH', `/app/payments/${cash}`, { note: 'late' });
    await expectMoney('the bill did not move', invoice, '1000,1000');

    await flow.expect(
      204,
      'delete the undo entry',
      'DELETE',
      `/app/payments/${undo}?reason=mistake`,
    );
    await expectMoney('both count', invoice, '2000,0');
    await flow.expect(200, 'the undo entry comes back', 'POST', `/app/payments/${undo}/restore`);
    await expectMoney('undone again', invoice, '1000,1000');

    await flow.expect(204, 'delete it again', 'DELETE', `/app/payments/${undo}?reason=mistake`);
    await flow.expect(200, 'now it changes', 'PATCH', `/app/payments/${cash}`, {
      splits: [{ mode: 'cash', amount: 400 }],
    });
    await flow.expect(
      409,
      'an undo of another amount stays deleted',
      'POST',
      `/app/payments/${undo}/restore`,
    );
    flow.expectValue('other amount: why', REASON, 'record_restore_conflict');
    await flow.expect(204, 'now it is deleted', 'DELETE', `/app/payments/${cash}?reason=mistake`);
    await flow.expect(
      409,
      'an undo of a deleted payment stays deleted',
      'POST',
      `/app/payments/${undo}/restore`,
    );
    flow.expectValue('deleted: why', REASON, 'record_restore_conflict');
    await expectMoney('only the UPI counts', invoice, '1000,1000');
  });

  it('A-3, A-4: a moved bill leaves the first patient’s payment and plan row behind', async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const facial = await offering('Moved facial');
    await flow.expect(200, 'plan it', 'POST', `/app/patients/${riya.file}/offering-suggestions`, {
      offering_id: facial,
    });
    const row = flow.last('.data.id');
    const rowUrl = `/app/patients/${riya.file}/offering-suggestions/${row}`;
    const { id: invoice } = await bill(riya.contact, { offering_id: facial });
    flow.expectValue('bills the plan row', '.data.items[0].patient_offering_suggestion_id', row);
    const paid = await receipt({ contact: riya.contact, invoice, amount: 1000 });
    await flow.expect(204, 'delete the receipt', 'DELETE', `/app/payments/${paid}?reason=mistake`);

    await flow.expect(200, 'move the bill', 'PATCH', `/app/invoices/${invoice}`, {
      contact_id: kiran.contact,
    });
    flow.expectValue(
      "no longer names Riya's plan row",
      '.data.items[0].patient_offering_suggestion_id | tostring',
      'null',
    );
    await flow.expect(200, "Riya's plan row", 'GET', rowUrl);
    flow.expectValue('open again', '.data.status', 'planned');

    await flow.expect(409, "Riya's receipt stays out", 'POST', `/app/payments/${paid}/restore`);
    flow.expectValue('receipt: why', REASON, 'record_restore_conflict');
    await expectMoney('Kiran owes it all', invoice, '0,1000');

    await bill(riya.contact, { offering_id: facial });
    flow.expectValue('billed again', '.data.items[0].patient_offering_suggestion_id', row);
  });

  it('A-3: nor does deleting an undo entry pay a moved bill', async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const { id: invoice } = await bill(riya.contact, { offering_id: await offering('Undone') });
    const paid = await receipt({
      contact: riya.contact,
      invoice,
      amount: 1000,
      paidAt: `${yesterday}T06:00:00.000Z`,
    });
    await closeYesterday();
    await flow.expect(200, 'undo it', 'POST', `/app/payments/${paid}/reverse`, { reason: 'x' });
    const undo = flow.last('.data.id');
    await reopenYesterday();
    await flow.expect(200, 'move the bill', 'PATCH', `/app/invoices/${invoice}`, {
      contact_id: kiran.contact,
    });
    await flow.expect(409, 'delete the undo', 'DELETE', `/app/payments/${undo}?reason=mistake`);
    flow.expectValue('undo: why', REASON, 'record_restore_conflict');
    await expectMoney('Kiran owes it all', invoice, '0,1000');
  });

  it('A-3: a refunded bill keeps its contact, and a line left out in a move is released', async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const facial = await offering('Refunded facial');
    const peel = await offering('Kept peel');
    const { id: refunded } = await bill(riya.contact, { offering_id: facial });
    await receipt({ contact: riya.contact, invoice: refunded, amount: 1000 });
    await flow.expect(200, 'refund it', 'POST', `/app/invoices/${refunded}/credit-notes`, {
      amount: 1000,
      reason: 'Not done',
      splits: [{ mode: 'cash', amount: 1000 }],
    });
    await flow.expect(400, 'it stays hers', 'PATCH', `/app/invoices/${refunded}`, {
      contact_id: kiran.contact,
    });
    flow.expectValue('stays hers: field', FIELDS, 'contact_id');

    const rows = `/app/patients/${riya.file}/offering-suggestions`;
    await flow.expect(200, 'plan it', 'POST', rows, { offering_id: peel });
    const row = flow.last('.data.id');
    const { id: moved } = await bill(riya.contact, { offering_id: peel });
    await flow.expect(200, 'move it, another line instead', 'PATCH', `/app/invoices/${moved}`, {
      contact_id: kiran.contact,
      items: [{ offering_id: facial, quantity: 1 }],
    });
    await flow.expect(200, "Riya's plan row", 'GET', `${rows}/${row}`);
    flow.expectValue('open again', '.data.status', 'planned');
  });

  it("A-3: a credit's refund follows its own contact, and a typed party's comes back", async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const facial = await offering('Credited facial');
    const settle = async (credit: string): Promise<string> => {
      await flow.expect(200, 'give it back', 'POST', `/app/pending-credits/${credit}/settle`, {
        amount: 300,
        method: 'money',
        branch_id: branch,
        splits: [{ mode: 'cash', amount: 300 }],
      });
      return flow.last('.data.payment_ids[0]');
    };
    const { id: moved } = await bill(riya.contact, { offering_id: facial });
    await flow.expect(200, 'owe Riya 300 for her bill', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 300,
      reason: 'Goodwill',
      contact_id: riya.contact,
      invoice_id: moved,
    });
    const credit = flow.last('.data.id');
    await flow.expect(200, 'the bill moves', 'PATCH', `/app/invoices/${moved}`, {
      contact_id: kiran.contact,
    });
    await receipt({ contact: kiran.contact, invoice: moved, amount: 1000 });
    await settle(credit);
    await expectMoney("Kiran's money stays on it", moved, '1000,0');

    const { id: typed } = await bill(kiran.contact, { offering_id: facial });
    await receipt({ contact: kiran.contact, invoice: typed, amount: 1000 });
    await flow.expect(200, 'owe his father 300', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 300,
      reason: 'Goodwill',
      party_name: 'Mr Joshi',
      invoice_id: typed,
    });
    const refund = await settle(flow.last('.data.id'));
    await flow.expect(204, 'delete the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    await expectMoney('taken back', typed, '1000,0');
    await flow.expect(200, 'and undo that', 'POST', `/app/payments/${refund}/restore`);
    await expectMoney('refunded again', typed, '700,0');
  });

  it("A-3: a typed party's credit leaves a bill that moves", async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const { id: invoice } = await bill(riya.contact, { offering_id: await offering('Typed') });
    const owe = async (): Promise<string> => {
      await flow.expect(200, 'owe her father 300', 'POST', '/app/pending-credits', {
        direction: 'give',
        amount: 300,
        reason: 'Goodwill',
        party_name: 'Mr Shah',
        invoice_id: invoice,
      });
      return `/app/pending-credits/${flow.last('.data.id')}`;
    };
    const money = {
      amount: 300,
      method: 'money',
      branch_id: branch,
      splits: [{ mode: 'cash', amount: 300 }],
    };
    const [refunded, open] = [await owe(), await owe()];
    const paid = await receipt({ contact: riya.contact, invoice, amount: 1000 });
    await flow.expect(200, 'refund the first', 'POST', `${refunded}/settle`, money);
    const refund = flow.last('.data.payment_ids[0]');
    await flow.expect(204, 'delete the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    await flow.expect(204, 'and the receipt', 'DELETE', `/app/payments/${paid}?reason=mistake`);

    await flow.expect(200, 'the bill moves', 'PATCH', `/app/invoices/${invoice}`, {
      contact_id: kiran.contact,
    });
    await receipt({ contact: kiran.contact, invoice, amount: 1000 });
    await flow.expect(409, 'the refund stays out', 'POST', `/app/payments/${refund}/restore`);
    flow.expectValue('refund: why', REASON, 'record_restore_conflict');
    await flow.expect(200, 'its credit still changes', 'PATCH', open, { note: 'call first' });
    flow.expectValue('names no bill', '.data.invoice_id | tostring', 'null');
    await flow.expect(200, 'refund the second', 'POST', `${open}/settle`, money);
    await expectMoney("Kiran's money stays on it", invoice, '1000,0');
  });

  it('A-5: sessions taken off a package stay off when the bill changes', async () => {
    const nisha = await patient('Nisha');
    const pack = await offering('Laser pack', { category: 'package', sessions: 5 });
    const { id: invoice, line } = await bill(nisha.contact, { offering_id: pack, quantity: 2 });
    await flow.expect(200, 'her package', 'GET', `/app/patients/${nisha.file}/offerings`);
    const bought = flow.last('.data[0].id');
    await flow.expect(
      200,
      'lower it to 9',
      'PATCH',
      `/app/patients/${nisha.file}/offerings/${bought}`,
      { sessions_total: 9 },
    );
    await flow.expect(200, '₹500 off', 'PATCH', `/app/invoices/${invoice}`, {
      overall_discount: 500,
    });
    await expectPackage('still 9', nisha.file, '9,null');
    await flow.expect(200, 'a third package', 'PATCH', `/app/invoices/${invoice}`, {
      items: [{ id: line, offering_id: pack, quantity: 3 }],
    });
    await expectPackage('five more', nisha.file, '14,null');

    const om = await patient('Om');
    const single = await offering('Single session');
    const { id: other } = await bill(om.contact, { offering_id: single, quantity: 3 });
    await flow.expect(200, 'his sessions', 'GET', `/app/patients/${om.file}/offerings`);
    await flow.expect(
      200,
      'lower 3 to 1',
      'PATCH',
      `/app/patients/${om.file}/offerings/${flow.last('.data[0].id')}`,
      { sessions_total: 1 },
    );
    await flow.expect(200, '₹100 off', 'PATCH', `/app/invoices/${other}`, {
      overall_discount: 100,
    });
    await expectPackage('still 1', om.file, '1,null');
  });

  it('A-6: an open bill keeps a service deleted since', async () => {
    const nisha = await patient('Nisha');
    const old = await offering('Old pack', {
      category: 'package',
      price: 800,
      min_price: 700,
      sessions: 4,
    });
    const peel = await offering('Peel');
    const { id: invoice, line } = await bill(nisha.contact, { offering_id: old });
    await flow.expect(204, 'delete the service', 'DELETE', `/app/offerings/${old}?reason=mistake`);

    const kept = { id: line, offering_id: old, quantity: 2 };
    await flow.expect(200, 'preview two', 'POST', `/app/invoices/${invoice}/preview`, {
      items: [kept],
    });
    flow.expectValue('preview at its old price', '.data.total', 1600);
    await flow.expect(200, 'two, and another service', 'PATCH', `/app/invoices/${invoice}`, {
      items: [kept, { offering_id: peel, quantity: 1 }],
    });
    flow.expectValue('billed at its old price', '.data.total', 2600);
    await flow.expect(200, 'a discount', 'PATCH', `/app/invoices/${invoice}`, {
      overall_discount: 100,
    });
    await flow.expect(200, 'her packages', 'GET', `/app/patients/${nisha.file}/offerings`);
    flow.expectValue(
      'the package is still hers',
      `[.data[] | select(.offering_id == "${old}") | .sessions_total] | map(tostring) | join(",")`,
      '8',
    );
    await flow.expect(400, 'its lowest price holds', 'PATCH', `/app/invoices/${invoice}`, {
      items: [{ ...kept, discount_percent: 50 }],
    });
    flow.expectValue('lowest price: why', REASON, 'below_lowest_price');
    await flow.expect(400, 'never on a new line', 'PATCH', `/app/invoices/${invoice}`, {
      items: [kept, { offering_id: old, quantity: 1 }],
    });
    flow.expectValue(
      'new line: which, and what to do',
      '[.error.errors[] | [.field, .message] | join(": ")] | join(",")',
      'items: Line 2: this service was deleted or switched off. Pick another one.',
    );
  });

  it("A-7: a package's end date follows its bill's date unless set by hand", async () => {
    const riya = await patient('Riya');
    const month = await offering('Month pack', { category: 'package', validity_days: 30 });
    const year = await offering('Year pack', { category: 'package', validity_days: 365 });
    const plusDays = (date: string, days: number): string =>
      new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    const { id: invoice, line } = await bill(riya.contact, { offering_id: month });
    await expectPackage('30 days from today', riya.file, `1,${plusDays(today, 30)}`);
    await flow.expect(200, 'move the date', 'PATCH', `/app/invoices/${invoice}`, {
      invoice_date: otherDay,
    });
    await expectPackage('30 days from it', riya.file, `1,${plusDays(otherDay, 30)}`);
    await flow.expect(
      200,
      'a longer package, the first date',
      'PATCH',
      `/app/invoices/${invoice}`,
      {
        invoice_date: today,
        items: [{ id: line, offering_id: year, quantity: 1 }],
      },
    );
    await expectPackage('a year from today', riya.file, `1,${plusDays(today, 365)}`);

    await flow.expect(200, 'her package', 'GET', `/app/patients/${riya.file}/offerings`);
    const byHand = plusDays(today, 90);
    await flow.expect(
      200,
      'set by hand',
      'PATCH',
      `/app/patients/${riya.file}/offerings/${flow.last('.data[0].id')}`,
      { valid_until: byHand },
    );
    await flow.expect(200, 'move the date again', 'PATCH', `/app/invoices/${invoice}`, {
      invoice_date: otherDay,
    });
    await expectPackage('stays as set', riya.file, `1,${byHand}`);
  });

  it('A-7: a package keeps the days it was sold with when its service changes', async () => {
    const riya = await patient('Riya');
    const month = await offering('Changing pack', { category: 'package', validity_days: 30 });
    const { id: invoice } = await bill(riya.contact, { offering_id: month });
    await flow.expect(200, 'the service now lasts 90 days', 'PATCH', `/app/offerings/${month}`, {
      validity_days: 90,
    });
    await flow.expect(200, 'move the date', 'PATCH', `/app/invoices/${invoice}`, {
      invoice_date: otherDay,
    });
    const end = new Date(Date.parse(`${otherDay}T00:00:00Z`) + 30 * 86_400_000);
    await expectPackage('still 30 days', riya.file, `1,${end.toISOString().slice(0, 10)}`);
  });

  it('A-8: a date with a wrong year is a 400 on its field', async () => {
    const meera = await patient('Meera');
    const pack = await offering('Dated pack', { category: 'package', validity_days: 30 });
    const file = `/app/patients/${meera.file}`;
    const cases: [string, 'POST' | 'PATCH', string, string, Record<string, unknown>][] = [
      [
        'a bill in 9999',
        'POST',
        '/app/invoices',
        'body.invoice_date',
        {
          branch_id: branch,
          contact_id: meera.contact,
          invoice_date: '9999-12-31',
          items: [{ offering_id: pack, quantity: 1 }],
        },
      ],
      [
        'born in 0000',
        'PATCH',
        `/app/contacts/${meera.contact}`,
        'body.date_of_birth',
        { date_of_birth: '0000-05-10' },
      ],
      [
        'born in 0026',
        'PATCH',
        `/app/contacts/${meera.contact}`,
        'body.date_of_birth',
        { date_of_birth: '0026-05-10' },
      ],
      [
        'treated in 0026',
        'POST',
        `${file}/treatments`,
        'body.performed_at',
        { performed_at: '0026-12-28T10:00:00Z' },
      ],
      [
        'a report of 0000',
        'POST',
        `${file}/reports`,
        'body.report_date',
        { name: 'Blood', report_date: '0000-12-01' },
      ],
      [
        'a review of 0000',
        'POST',
        `${file}/reviews`,
        'body.review_date',
        { source: 'google', review_date: '0000-12-01' },
      ],
    ];
    for (const [label, method, path, field, body] of cases) {
      await flow.expect(400, label, method, path, body);
      flow.expectValue(
        `${label}: the field says why`,
        `[.error.errors[] | select(.field == "${field}") | .message] | join(",")`,
        'This date is too far away — use a year from 1900 to 2199',
      );
    }
    await flow.expect(
      400,
      'a list filter too',
      'GET',
      '/app/contacts?created_from=0000-01-01T00:00:00Z',
    );
  });

  it('A-9: deleting an undo entry gives the credit its state back', async () => {
    const asha = await patient('Asha');
    await flow.expect(200, 'she owes 500', 'POST', '/app/pending-credits', {
      direction: 'take',
      amount: 500,
      reason: 'Balance',
      contact_id: asha.contact,
    });
    const credit = `/app/pending-credits/${flow.last('.data.id')}`;
    await flow.expect(200, 'she pays it', 'POST', `${credit}/settle`, {
      amount: 500,
      method: 'money',
      branch_id: branch,
      paid_at: `${yesterday}T06:00:00.000Z`,
      splits: [{ mode: 'cash', amount: 500 }],
    });
    const paid = flow.last('.data.payment_ids[0]');
    await closeYesterday();
    await flow.expect(200, 'undo it', 'POST', `/app/payments/${paid}/reverse`, { reason: 'x' });
    const undo = flow.last('.data.id');
    await reopenYesterday();
    await flow.expect(200, 'owed again', 'GET', credit);
    flow.expectValue('open', '.data.status', 'open');
    await flow.expect(204, 'delete the undo', 'DELETE', `/app/payments/${undo}?reason=mistake`);
    await flow.expect(200, 'the credit', 'GET', credit);
    flow.expectValue('received, not returned', '.data.status', 'got_back');
  });

  it('A-10: a deleted linked record is named in plain words', async () => {
    const ravi = await patient('Ravi');
    await flow.expect(204, 'his file goes', 'DELETE', `/app/patients/${ravi.file}?reason=mistake`);
    await flow.expect(204, 'then he', 'DELETE', `/app/contacts/${ravi.contact}?reason=mistake`);
    await flow.expect(400, 'take money from him', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: branch,
      contact_id: ravi.contact,
      splits: [{ mode: 'cash', amount: 500 }],
    });
    flow.expectValue(
      'the field',
      '[.error.errors[] | [.field, .message] | join(": ")] | join(",")',
      'contact_id: This contact was not found — it may have been deleted. Pick another one.',
    );
    const spanish = await flow.call(
      'POST',
      '/app/payments',
      {
        kind: 'receipt',
        branch_id: branch,
        contact_id: ravi.contact,
        splits: [{ mode: 'cash', amount: 500 }],
      },
      { language: 'es' },
    );
    expect(JSON.stringify(spanish.body)).toContain('No se encontró este registro (contact)');
    expect(JSON.stringify(spanish.body)).not.toContain('{{');
    flow.as('front_desk');
    await flow.expect(400, "at a branch not the caller's", 'POST', '/app/payments', {
      kind: 'money_back',
      branch_id: fixture.branches.adajan,
      splits: [{ mode: 'cash', amount: 500 }],
    });
    flow.expectValue(
      'the branch',
      '[.error.errors[] | [.field, .message] | join(": ")] | join(",")',
      'branch_id: This is not one of your branches. Pick another one.',
    );
    flow.as('owner');
  });

  it('A-11: a purchase comes back only while its supplier or vendor is there', async () => {
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Sun ${S}` });
    const manufacturer = flow.last('.data.id');
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Telma ${S}`,
      manufacturer_id: manufacturer,
      mrp: 150,
      gst_percent: 12,
    });
    const medicine = flow.last('.data.id');
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Mehta ${S}` });
    const supplier = `/app/suppliers/${flow.last('.data.id')}`;
    await flow.expect(200, 'an order', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier.split('/').at(-1),
      items: [{ medicine_id: medicine, quantity: 1, rate: 250 }],
    });
    const order = `/app/medical-purchase-orders/${flow.last('.data.id')}`;

    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Vendor ${S}` });
    const vendor = `/app/stock-vendors/${flow.last('.data.id')}`;
    await flow.expect(200, 'a stock purchase', 'POST', '/app/stock-purchases', {
      stock_vendor_id: vendor.split('/').at(-1),
      items: [{ new_item: { name: `Gauze ${S}`, unit: 'roll' }, quantity: 2, rate: 100 }],
    });
    const purchase = `/app/stock-purchases/${flow.last('.data.id')}`;

    for (const [record, owner, label] of [
      [order, supplier, 'supplier'],
      [purchase, vendor, 'stock vendor'],
    ] as const) {
      await flow.expect(204, `${label}: undone`, 'DELETE', `${record}?reason=mistake`);
      await flow.expect(204, `${label}: deleted`, 'DELETE', `${owner}?reason=mistake`);
      await flow.expect(409, `${label}: undo is refused`, 'POST', `${record}/restore`);
      flow.expectValue(`${label}: why`, REASON, 'record_restore_conflict');
      flow.expectValue(
        `${label}: named`,
        '.error.detail',
        `This record cannot be restored — its ${label} was deleted`,
      );
      await flow.expect(200, `${label}: back`, 'POST', `${owner}/restore`);
      await flow.expect(200, `${label}: undo works`, 'POST', `${record}/restore`);
    }
  });

  it('A-11: money owed again brings its deleted vendor back', async () => {
    const paidPurchase = async (name: string) => {
      await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name });
      const vendor = flow.last('.data.id');
      await flow.expect(200, 'a purchase', 'POST', '/app/stock-purchases', {
        stock_vendor_id: vendor,
        items: [{ new_item: { name: `Item ${name}`, unit: 'roll' }, quantity: 1, rate: 250 }],
      });
      const purchase = flow.last('.data.id');
      await flow.expect(200, 'paid in full', 'POST', '/app/payments', {
        kind: 'supplier_bill',
        branch_id: branch,
        payee_name: name,
        stock_purchase_id: purchase,
        splits: [{ mode: 'cash', amount: 250 }],
      });
      const payment = flow.last('.data.id');
      await flow.expect(204, 'so it goes', 'DELETE', `/app/stock-vendors/${vendor}?reason=mistake`);
      return { vendor, purchase, payment };
    };
    const undone = await paidPurchase(`Undone ${S}`);
    await flow.expect(
      204,
      'the payment goes',
      'DELETE',
      `/app/payments/${undone.payment}?reason=mistake`,
    );
    await flow.expect(200, 'its vendor is back', 'GET', `/app/stock-vendors/${undone.vendor}`);
    flow.expectValue('owed 250', '.data.payable', 250);

    const raised = await paidPurchase(`Raised ${S}`);
    await flow.expect(200, 'a higher bill', 'PATCH', `/app/stock-purchases/${raised.purchase}`, {
      bill_amount: 300,
    });
    await flow.expect(200, 'its vendor is back', 'GET', `/app/stock-vendors/${raised.vendor}`);
    flow.expectValue('owed 50', '.data.payable', 50);

    const taken = await paidPurchase(`Taken ${S}`);
    await flow.expect(200, 'the name is used again', 'POST', '/app/stock-vendors', {
      name: `Taken ${S}`,
    });
    await flow.expect(
      409,
      'told to rename it',
      'DELETE',
      `/app/payments/${taken.payment}?reason=mistake`,
    );
    flow.expectValue('name taken: why', REASON, 'record_restore_conflict');
  });

  it('A-11: a medical order owed again brings its supplier back, with an audit row', async () => {
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Cipla ${S}` });
    const manufacturer = flow.last('.data.id');
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Dolo ${S}`,
      manufacturer_id: manufacturer,
      mrp: 150,
      gst_percent: 0,
    });
    const medicine = flow.last('.data.id');
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Shah ${S}` });
    const supplier = flow.last('.data.id');
    await flow.expect(200, 'an order', 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [{ medicine_id: medicine, quantity: 1, rate: 250 }],
    });
    const order = flow.last('.data.id');
    const line = flow.last('.data.items[0].id');
    await flow.expect(200, 'received', 'POST', `/app/medical-purchase-orders/${order}/receive`, {
      items: [{ id: line, received_quantity: 1, batch_number: 'B-ONE', expiry_month: '2030-01' }],
    });
    const due = Number(flow.last('.data.due_amount'));
    await flow.expect(200, 'paid', 'POST', '/app/payments', {
      kind: 'supplier_bill',
      branch_id: branch,
      payee_name: 'Shah',
      medical_purchase_order_id: order,
      splits: [{ mode: 'cash', amount: due }],
    });
    const payment = flow.last('.data.id');
    const gone = `/app/suppliers/${supplier}?reason=mistake`;
    await flow.expect(204, 'the supplier goes', 'DELETE', gone);
    await flow.expect(200, 'the payment was lower', 'PATCH', `/app/payments/${payment}`, {
      splits: [{ mode: 'cash', amount: due - 50 }],
    });
    await flow.expect(200, 'the supplier is back', 'GET', `/app/suppliers/${supplier}`);
    flow.expectValue('owed 50', '.data.payable', 50);
    const rows = await operatorQuery<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit.outbox WHERE action = 'app.supplier.restore'
        AND metadata ->> 'supplier_public_id' = ${supplier}`;
    expect(rows.map((row) => row.metadata.payment_public_id)).toEqual([payment]);
  });
});
