import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';

/**
 * Undo a give-back (iteration fix-day-close-and-bill-form-2026-12-30-xgbp, bug 79, DC11): money given
 * back from Pending is a refund with its credit note; deleting that refund on an open day is the undo —
 * the credit note goes, the credit is open again with all of it left, and the bill shows its money paid
 * again, so its receipt can be deleted. Only `payment:delete` holders (Owner, Admin, Accountant) undo;
 * two people at once or a double click undo it once; a closed day keeps it. No server change: this
 * proves the path the page's "Undo give-back" calls.
 */
describe('Undo a give-back from Pending (bug 79)', () => {
  const S = String(Date.now());

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let contact = '';
  let offering = '';

  /** A 1,000 bill paid in cash, owed back as a credit and given back in cash: its ids. */
  async function givenBack(): Promise<{
    bill: string;
    receipt: string;
    credit: string;
    refund: string;
  }> {
    flow.as('owner');
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    const bill = flow.last('.data.id');
    await flow.expect(200, 'paid in cash', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      invoice_id: bill,
      splits: [{ mode: 'cash', amount: 1000 }],
    });
    const receipt = flow.last('.data.id');
    await flow.expect(200, 'owed back', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 1000,
      reason: 'Treatment not done',
      contact_id: contact,
      invoice_id: bill,
      settle_by: calendarDay(fixture, 30),
    });
    const credit = flow.last('.data.id');
    await flow.expect(200, 'given back in cash', 'POST', `/app/pending-credits/${credit}/settle`, {
      amount: 1000,
      method: 'money',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount: 1000 }],
    });
    flow.expectValue('given back', '.data.status', 'given_back');
    await flow.expect(200, 'its refund', 'GET', `/app/payments?invoice_id=${bill}&kind=refund`);
    return { bill, receipt, credit, refund: flow.last('.data[0].id') };
  }

  /** ₹400 of a ₹1,000 credit given back as money, the other ₹600 used on a second bill. */
  async function givenBackInPart(): Promise<{ credit: string; refund: string }> {
    flow.as('owner');
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    const bill = flow.last('.data.id');
    await flow.expect(200, 'paid in cash', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      invoice_id: bill,
      splits: [{ mode: 'cash', amount: 1000 }],
    });
    await flow.expect(200, 'owed back', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 1000,
      reason: 'Treatment not done',
      contact_id: contact,
      invoice_id: bill,
      settle_by: calendarDay(fixture, 30),
    });
    const credit = flow.last('.data.id');
    await flow.expect(200, '₹400 given back', 'POST', `/app/pending-credits/${credit}/settle`, {
      amount: 400,
      method: 'money',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount: 400 }],
    });
    await flow.expect(200, 'its refund', 'GET', `/app/payments?invoice_id=${bill}&kind=refund`);
    const refund = flow.last('.data[0].id');
    await flow.expect(200, 'a second bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    const second = flow.last('.data.id');
    await flow.expect(200, 'the rest used on it', 'POST', `/app/pending-credits/${credit}/settle`, {
      amount: 600,
      method: 'use_on_bill',
      invoice_id: second,
    });
    return { credit, refund };
  }

  /** The bill's paid and refunded amounts and the credit's status and left amount. */
  async function state(ids: { bill: string; credit: string }): Promise<string> {
    flow.as('owner');
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${ids.bill}`);
    const bill = flow.last(
      '[.data.paid_amount, .data.refunded_amount] | map(tostring) | join(",")',
    );
    await flow.expect(200, 'the credit', 'GET', `/app/pending-credits/${ids.credit}`);
    return `${bill}|${flow.last('[.data.status, .data.left_amount] | map(tostring) | join(",")')}`;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Uma',
      last_name: `u${S}`,
      phones: [{ phone: `+917${S.slice(-7)}79`, is_primary: true }],
    });
    contact = flow.last('.data.id');
    await flow.expect(200, "Uma's file", 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    await flow.expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 0,
    });
    offering = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('the bug: the receipt cannot go while its money is given back; the undo opens the credit again', async () => {
    const ids = await givenBack();
    expect(await state(ids), 'given back: the bill refunded, the credit closed').toBe(
      '0,1000|given_back,0',
    );
    await flow.expect(
      409,
      'the receipt first',
      'DELETE',
      `/app/payments/${ids.receipt}?reason=mistake`,
    );

    await flow.expect(
      204,
      'undo the give-back',
      'DELETE',
      `/app/payments/${ids.refund}?reason=mistake`,
    );
    expect(await state(ids), 'paid again, the credit open with all of it left').toBe(
      '1000,0|open,1000',
    );
    await flow.expect(200, 'credit notes', 'GET', `/app/invoices/${ids.bill}/credit-notes`);
    flow.expectValue('its credit note went with it', '.data | length', 0);
    await flow.expect(
      204,
      'now the receipt goes',
      'DELETE',
      `/app/payments/${ids.receipt}?reason=mistake`,
    );
  });

  it('only Owner, Admin and Accountant undo — and each reads what its own delete would do (DC26)', async () => {
    const ids = await givenBack();
    for (const [role, expected] of [
      ['owner', '1000:1000'],
      ['accountant', '1000:1000'],
      ['front_desk', '1000:0'],
    ] as Array<[AppFixtureRole, string]>) {
      await flow
        .as(role)
        .expect(200, `${role} reads it`, 'GET', `/app/pending-credits/${ids.credit}`);
      expect
        .soft(
          flow.last('"\\(.data.given_back_amount):\\(.data.undoable_given_back_amount)"'),
          `${role}: given back : what they can undo`,
        )
        .toBe(expected);
    }
    for (const role of ['front_desk', 'doctor', 'therapist', 'counsellor', 'pharmacist'] as const) {
      const answer = await flow
        .as(role)
        .call('DELETE', `/app/payments/${ids.refund}?reason=mistake`);
      expect.soft(answer.status, `${role} cannot undo`).toBe(403);
    }
    expect(await state(ids), 'nothing moved').toBe('0,1000|given_back,0');
    await flow
      .as('accountant')
      .expect(204, 'accountant undoes', 'DELETE', `/app/payments/${ids.refund}?reason=mistake`);
    expect(await state(ids)).toBe('1000,0|open,1000');
  });

  it('two people at once, and a double click, undo it once', async () => {
    for (const [first, second] of [
      ['owner', 'admin'],
      ['owner', 'owner'],
    ] as Array<[AppFixtureRole, AppFixtureRole]>) {
      const ids = await givenBack();
      const path = `/app/payments/${ids.refund}?reason=mistake`;
      const statuses = await Promise.all([
        new AppFlow(app, fixture).as(first).call('DELETE', path),
        new AppFlow(app, fixture).as(second).call('DELETE', path),
      ]).then((answers) => answers.map((answer) => answer.status).sort());
      expect
        .soft(statuses, `${first} and ${second}: one undo, the other finds it gone`)
        .toEqual([204, 404]);
      expect
        .soft(await state(ids), `${first} and ${second}: the credit open once`)
        .toBe('1000,0|open,1000');
    }
  });

  it('each credit read says what was given back, and what of it can be undone — after a bill took the rest, an undo, a closed day, a reversal', async () => {
    flow.as('owner');
    const at = (date: string) => `${date}T10:00:00+05:30`;
    // status : given back : the part on a day still open (DC25)
    const givenBackOf = async (credit: string) => {
      await flow.expect(200, 'the credit', 'GET', `/app/pending-credits/${credit}`);
      return flow.last(
        '"\\(.data.status):\\(.data.given_back_amount):\\(.data.undoable_given_back_amount)"',
      );
    };
    // Given back in part, then the rest used on a bill: `used`, and the refund still stands.
    const part = await givenBackInPart();
    expect
      .soft(await givenBackOf(part.credit), 'part given back today, the rest on a bill')
      .toBe('used:400:400');
    await flow.expect(
      200,
      'the list says it too',
      'GET',
      `/app/pending-credits?contact_id=${contact}&limit=100`,
    );
    flow.expectValue(
      'listed',
      `[.data[] | select(.id == "${part.credit}") | "\\(.given_back_amount):\\(.undoable_given_back_amount)"] | join(",")`,
      '400:400',
    );
    await flow.expect(
      204,
      'undo the give-back',
      'DELETE',
      `/app/payments/${part.refund}?reason=mistake`,
    );
    expect.soft(await givenBackOf(part.credit), 'undone: nothing given back').toBe('open:0:0');

    // Given back on a day since closed, then reversed: the reversal undoes it.
    const adajan = fixture.branches.adajan;
    const yesterday = calendarDay(fixture, -1);
    await flow.expect(200, 'a bill at Adajan', 'POST', '/app/invoices', {
      branch_id: adajan,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    const bill = flow.last('.data.id');
    await flow.expect(200, 'paid yesterday', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: adajan,
      contact_id: contact,
      invoice_id: bill,
      paid_at: at(yesterday),
      splits: [{ mode: 'cash', amount: 1000 }],
    });
    await flow.expect(200, 'owed back', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 1000,
      reason: 'Treatment not done',
      contact_id: contact,
      invoice_id: bill,
      settle_by: calendarDay(fixture, 30),
    });
    const credit = flow.last('.data.id');
    await flow.expect(
      200,
      'given back yesterday',
      'POST',
      `/app/pending-credits/${credit}/settle`,
      {
        amount: 1000,
        method: 'money',
        branch_id: adajan,
        paid_at: at(yesterday),
        splits: [{ mode: 'cash', amount: 1000 }],
      },
    );
    await flow.expect(200, 'its refund', 'GET', `/app/payments?invoice_id=${bill}&kind=refund`);
    const refund = flow.last('.data[0].id');
    expect
      .soft(await givenBackOf(credit), 'given back on a day still open')
      .toBe('given_back:1000:1000');
    await flow.expect(200, 'open yesterday', 'POST', '/app/day-closes', {
      branch_id: adajan,
      close_date: yesterday,
    });
    const day = flow.last('.data.id');
    await flow.expect(200, 'close yesterday', 'POST', `/app/day-closes/${day}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
    expect
      .soft(await givenBackOf(credit), 'its day closed: still given back, nothing to undo')
      .toBe('given_back:1000:0');
    await flow.expect(
      200,
      'the list says it too',
      'GET',
      `/app/pending-credits?contact_id=${contact}&limit=100`,
    );
    flow.expectValue(
      'listed, day closed',
      `[.data[] | select(.id == "${credit}") | "\\(.given_back_amount):\\(.undoable_given_back_amount)"] | join(",")`,
      '1000:0',
    );
    await flow.expect(200, 'reopen yesterday', 'POST', `/app/day-closes/${day}/reopen`, {
      reason: 'Counted again',
    });
    expect
      .soft(await givenBackOf(credit), 'reopened: it can be undone again')
      .toBe('given_back:1000:1000');
    await flow.expect(200, 'its expected cash', 'GET', `/app/day-closes/${day}`);
    await flow.expect(200, 'close it again', 'POST', `/app/day-closes/${day}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
    expect.soft(await givenBackOf(credit), 'closed again').toBe('given_back:1000:0');
    await flow.expect(200, 'reverse the give-back', 'POST', `/app/payments/${refund}/reverse`, {
      reason: 'Given back by mistake',
    });
    expect.soft(await givenBackOf(credit), 'reversed: nothing given back').toBe('open:0:0');
  });

  it('a give-back split over a closed day and an open one; another branch reads none of it (DC26)', async () => {
    flow.as('owner');
    const adajan = fixture.branches.adajan;
    const earlier = calendarDay(fixture, -2);
    const at = `${earlier}T10:00:00+05:30`;
    await flow.expect(200, 'a bill at Adajan', 'POST', '/app/invoices', {
      branch_id: adajan,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    const bill = flow.last('.data.id');
    await flow.expect(200, 'paid two days ago', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: adajan,
      contact_id: contact,
      invoice_id: bill,
      paid_at: at,
      splits: [{ mode: 'cash', amount: 1000 }],
    });
    await flow.expect(200, 'owed back', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 1000,
      reason: 'Treatment not done',
      contact_id: contact,
      invoice_id: bill,
      settle_by: calendarDay(fixture, 30),
    });
    const credit = flow.last('.data.id');
    await flow.expect(
      200,
      '₹400 given back then',
      'POST',
      `/app/pending-credits/${credit}/settle`,
      {
        amount: 400,
        method: 'money',
        branch_id: adajan,
        paid_at: at,
        splits: [{ mode: 'cash', amount: 400 }],
      },
    );
    await flow.expect(
      200,
      '₹600 given back today',
      'POST',
      `/app/pending-credits/${credit}/settle`,
      {
        amount: 600,
        method: 'money',
        branch_id: adajan,
        splits: [{ mode: 'cash', amount: 600 }],
      },
    );
    await flow.expect(200, 'open that day', 'POST', '/app/day-closes', {
      branch_id: adajan,
      close_date: earlier,
    });
    const day = flow.last('.data.id');
    await flow.expect(200, 'close that day', 'POST', `/app/day-closes/${day}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
    const read = async (role: AppFixtureRole) => {
      await flow.as(role).expect(200, `${role} reads it`, 'GET', `/app/pending-credits/${credit}`);
      return flow.last(
        '"\\(.data.status):\\(.data.given_back_amount):\\(.data.undoable_given_back_amount)"',
      );
    };
    expect.soft(await read('owner'), "only today's ₹600 can be undone").toBe('given_back:1000:600');
    expect
      .soft(await read('accountant'), 'the Accountant works at Vesu: none of it is theirs to undo')
      .toBe('given_back:1000:0');
    flow.as('owner');
    await flow.expect(200, 'its refunds', 'GET', `/app/payments?invoice_id=${bill}&kind=refund`);
    const today = flow.last('.data[0].id');
    const answer = await flow
      .as('accountant')
      .call('DELETE', `/app/payments/${today}?reason=mistake`);
    expect.soft(answer.status, 'and their delete cannot even find it').toBe(404);

    // Works at Adajan too: theirs to undo, until Adajan closes — still theirs to read, not to undo
    await grantTestBranchMember({
      branchId: fixture.branchIds.adajan,
      membershipId: fixture.members.accountant.membershipId,
      organizationId: fixture.organization.id,
    });
    expect
      .soft(await read('accountant'), "now working at Adajan: today's ₹600 is theirs to undo")
      .toBe('given_back:1000:600');
    await flow.as('owner').expect(200, 'Adajan closes', 'PATCH', `/app/branches/${adajan}`, {
      is_active: false,
    });
    expect
      .soft(await read('accountant'), 'Adajan closed: they read it, none of it to undo')
      .toBe('given_back:1000:0');
    await flow
      .as('accountant')
      .expect(400, 'their delete is refused', 'DELETE', `/app/payments/${today}?reason=mistake`);
    flow.expectValue('on the branch', '.error.errors[0].field', 'branch_id');
    expect.soft(await read('owner'), 'the Owner still can').toBe('given_back:1000:600');

    // The Owner's own deletes agree with 1000:600: the closed day's refund stays, today's goes
    flow.as('owner');
    await flow.expect(200, 'its refunds', 'GET', `/app/payments?invoice_id=${bill}&kind=refund`);
    const then = flow.last('.data[1].id');
    await flow.expect(
      409,
      'the closed day keeps its refund',
      'DELETE',
      `/app/payments/${then}?reason=mistake`,
    );
    flow.expectValue('why', '.error.reason', 'day_closed');
    await flow.expect(
      204,
      "today's refund goes",
      'DELETE',
      `/app/payments/${today}?reason=mistake`,
    );
    expect
      .soft(await read('owner'), '₹400 still given back, none of it undoable')
      .toBe('open:400:0');
  });

  it('a closed day keeps the give-back', async () => {
    const ids = await givenBack();
    const today = calendarDay(fixture, 0);
    flow.as('owner');
    await flow.call('POST', '/app/day-closes', { branch_id: vesu, close_date: today });
    await flow.expect(200, "today's day", 'GET', `/app/day-closes?branch_id=${vesu}&limit=100`);
    const day = flow.last(`[.data[] | select(.close_date == "${today}") | .id] | join(",")`);
    await flow.expect(200, 'its expected cash', 'GET', `/app/day-closes/${day}`);
    await flow.expect(200, 'close today', 'POST', `/app/day-closes/${day}/close`, {
      counted_cash: Number(flow.last('.data.expected_cash')),
    });
    await flow.expect(
      409,
      'no undo on a closed day',
      'DELETE',
      `/app/payments/${ids.refund}?reason=mistake`,
    );
    flow.expectValue('the reason', '.error.reason', 'day_closed');
    expect(await state(ids), 'kept').toBe('0,1000|given_back,0');
  });
});
