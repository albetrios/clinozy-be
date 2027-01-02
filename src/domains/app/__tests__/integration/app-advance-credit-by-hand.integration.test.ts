import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Iteration fix-refunds-credits-and-package-changes, bug 151 follow-up: a pending credit that names
 * an advance (`source_payment_id`) — made by hand, changed, or brought back — takes from the
 * advance what a use on a bill takes: a live advance of the credit's own contact, and never more
 * than is left of it (409 `not_advance`, `other_contact`, `more_than_left`). An advance's use
 * credit comes back only with its use (409 `advance_use_credit`) — never paid out twice.
 */
describe('App — a credit from an advance takes only what is left of it (bug 151)', () => {
  const S = String(Date.now());
  const digits = `5${S.slice(-7)}`;
  const REASON = '.error.reason';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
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
  async function person(firstName: string): Promise<string> {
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

  /** A ₹12,000 bill; its id. */
  async function bill(contact: string): Promise<string> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ quantity: 1, offering_id: treatment }],
    });
    return flow.last('.data.id');
  }

  /** A cash receipt with no bill — an advance; its id. */
  async function advance(contact: string, amount: number): Promise<string> {
    await flow.expect(200, `an advance of ${amount}`, 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      splits: [{ mode: 'cash', amount }],
    });
    return flow.last('.data.id');
  }

  /** A hand-made `give` credit body from an advance. */
  function creditBody(options: { contact: string; amount: number; source: string }): unknown {
    return {
      direction: 'give',
      amount: options.amount,
      reason: 'Advance not used',
      contact_id: options.contact,
      source_payment_id: options.source,
    };
  }

  /** What is left of an advance. */
  async function leftOf(payment: string): Promise<string> {
    await flow.expect(200, 'the advance', 'GET', `/app/payments/${payment}`);
    return flow.last('.data.advance_left | tostring');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'a treatment', 'POST', '/app/offerings', {
      name: `Peel ${S}`,
      category: 'treatment',
      price: 12000,
    });
    treatment = flow.last('.data.id');
    await flow.expect(200, 'open today', 'POST', '/app/day-closes', {
      branch_id: vesu,
      close_date: calendarDay(fixture, 0),
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('by hand: only an advance, only its own person, never more than is left', async () => {
    const asha = await person('Asha');
    const bina = await person('Bina');
    const paid = await advance(asha, 4000);
    await flow.expect(200, 'a bill receipt', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: asha,
      invoice_id: await bill(asha),
      splits: [{ mode: 'cash', amount: 100 }],
    });
    const billReceipt = flow.last('.data.id');
    const credits = '/app/pending-credits';

    await flow.expect(409, 'from a bill receipt', 'POST', credits, {
      ...(creditBody({ contact: asha, amount: 50, source: billReceipt }) as object),
    });
    flow.expectValue('not an advance', REASON, 'not_advance');
    await flow.expect(409, 'for another person', 'POST', credits, {
      ...(creditBody({ contact: bina, amount: 50, source: paid }) as object),
    });
    flow.expectValue('another person', REASON, 'other_contact');
    await flow.expect(409, 'a typed party', 'POST', credits, {
      direction: 'give',
      amount: 50,
      reason: 'Advance not used',
      party_name: 'Walk-in',
      source_payment_id: paid,
    });
    flow.expectValue('a typed party', REASON, 'other_contact');
    await flow.expect(409, 'more than the advance', 'POST', credits, {
      ...(creditBody({ contact: asha, amount: 4000.01, source: paid }) as object),
    });
    flow.expectValue('more than left', REASON, 'more_than_left');
    expect(await leftOf(paid), 'nothing held').toBe('4000');

    await flow.expect(200, 'the whole advance', 'POST', credits, {
      ...(creditBody({ contact: asha, amount: 4000, source: paid }) as object),
    });
    expect(await leftOf(paid)).toBe('0');
    await flow.expect(409, 'a second credit', 'POST', credits, {
      ...(creditBody({ contact: asha, amount: 1, source: paid }) as object),
    });
    flow.expectValue('nothing left', REASON, 'more_than_left');
  });

  it('a change: its own hold counts back; more, another source or person is checked', async () => {
    const chitra = await person('Chitra');
    const dev = await person('Dev');
    const paid = await advance(chitra, 4000);
    const other = await advance(dev, 4000);
    await flow.expect(200, 'a credit of 1,000', 'POST', '/app/pending-credits', {
      ...(creditBody({ contact: chitra, amount: 1000, source: paid }) as object),
    });
    const credit = `/app/pending-credits/${flow.last('.data.id')}`;
    await flow.expect(200, 'up to the whole advance', 'PATCH', credit, { amount: 4000 });
    expect(await leftOf(paid)).toBe('0');
    await flow.expect(409, 'past it', 'PATCH', credit, { amount: 4001 });
    flow.expectValue('more than left', REASON, 'more_than_left');
    await flow.expect(409, "another person's advance", 'PATCH', credit, {
      source_payment_id: other,
    });
    flow.expectValue('other contact', REASON, 'other_contact');
    await flow.expect(409, 'another person', 'PATCH', credit, { contact_id: dev });
    flow.expectValue('other contact', REASON, 'other_contact');
    await flow.expect(200, 'back down', 'PATCH', credit, { amount: 1500 });
    expect(await leftOf(paid)).toBe('2500');
  });

  it('a deleted hand-made credit comes back only while the advance still holds it', async () => {
    const esha = await person('Esha');
    const paid = await advance(esha, 3000);
    await flow.expect(200, 'a credit of 2,000', 'POST', '/app/pending-credits', {
      ...(creditBody({ contact: esha, amount: 2000, source: paid }) as object),
    });
    const credit = `/app/pending-credits/${flow.last('.data.id')}`;
    await flow.expect(204, 'delete it', 'DELETE', `${credit}?reason=mistake`);
    await flow.expect(200, 'use 2,000 on a bill', 'POST', `/app/payments/${paid}/use-on-bill`, {
      invoice_id: await bill(esha),
      amount: 2000,
    });
    await flow.expect(409, 'restore it', 'POST', `${credit}/restore`);
    flow.expectValue('more than left', REASON, 'more_than_left');
    expect(await leftOf(paid)).toBe('1000');
  });

  it('QA: a used-then-undone advance use credit is never restored and paid out twice', async () => {
    const farah = await person('Farah');
    const paid = await advance(farah, 5000);
    const billA = await bill(farah);
    await flow.expect(200, 'use on bill A', 'POST', `/app/payments/${paid}/use-on-bill`, {
      invoice_id: billA,
      amount: 5000,
    });
    const use = flow.last('.data.id');
    const creditId = flow.last('.data.pending_credit_id');
    await flow.expect(204, 'delete that use', 'DELETE', `/app/payments/${use}?reason=mistake`);
    await flow.expect(200, 'use on bill B', 'POST', `/app/payments/${paid}/use-on-bill`, {
      invoice_id: await bill(farah),
      amount: 5000,
    });
    await flow.expect(
      409,
      'restore the old use credit',
      'POST',
      `/app/pending-credits/${creditId}/restore`,
    );
    flow.expectValue('its use owns it', REASON, 'advance_use_credit');
    await flow.expect(
      404,
      'so it cannot be paid out',
      'POST',
      `/app/pending-credits/${creditId}/settle`,
      {
        amount: 5000,
        method: 'money',
        branch_id: vesu,
        splits: [{ mode: 'cash', amount: 5000 }],
      },
    );
    expect(await leftOf(paid)).toBe('0');
  });

  it('B5c: a take credit names no advance — source_payment_id is a 400 on create and change', async () => {
    const hari = await person('Hari');
    const paid = await advance(hari, 2000);
    const take = { ...(creditBody({ contact: hari, amount: 500, source: paid }) as object) };
    await flow.expect(400, 'a take from an advance', 'POST', '/app/pending-credits', {
      ...take,
      direction: 'take',
    });
    flow.expectValue('on the field', '.error.errors[0].field', 'source_payment_id');
    await flow.expect(200, 'a plain take', 'POST', '/app/pending-credits', {
      direction: 'take',
      amount: 500,
      reason: 'Owed for a visit',
      contact_id: hari,
    });
    const credit = `/app/pending-credits/${flow.last('.data.id')}`;
    await flow.expect(400, 'name an advance on it', 'PATCH', credit, { source_payment_id: paid });
    flow.expectValue('on the field', '.error.errors[0].field', 'source_payment_id');
    await flow.expect(200, 'a give from the advance', 'POST', '/app/pending-credits', take);
    const give = `/app/pending-credits/${flow.last('.data.id')}`;
    await flow.expect(400, 'turn it into a take', 'PATCH', give, { direction: 'take' });
    flow.expectValue('on the field', '.error.errors[0].field', 'source_payment_id');
    await flow.expect(200, 'a take once the advance is cleared', 'PATCH', give, {
      direction: 'take',
      source_payment_id: null,
    });
    expect(await leftOf(paid), 'a take holds nothing').toBe('2000');
  });

  it("B5c: a hand-made credit with the use credit's reason text is still a hand-made one — it comes back", async () => {
    const isha = await person('Isha');
    const paid = await advance(isha, 3000);
    await flow.expect(200, 'a credit that reads like a use', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 1000,
      reason: 'Advance used on a bill',
      contact_id: isha,
      source_payment_id: paid,
    });
    const credit = `/app/pending-credits/${flow.last('.data.id')}`;
    expect(await leftOf(paid)).toBe('2000');
    await flow.expect(204, 'delete it', 'DELETE', `${credit}?reason=mistake`);
    expect(await leftOf(paid)).toBe('3000');
    await flow.expect(200, 'restore it — it fits', 'POST', `${credit}/restore`);
    expect(await leftOf(paid), 'it holds again').toBe('2000');
  });

  it('two people at once: a hand-made credit and a use on a bill of one advance — never more than it holds', async () => {
    const gita = await person('Gita');
    const paid = await advance(gita, 5000);
    const invoice = await bill(gita);
    const answers = await Promise.all([
      new AppFlow(app, fixture)
        .as('owner')
        .call(
          'POST',
          '/app/pending-credits',
          creditBody({ contact: gita, amount: 3000, source: paid }),
        ),
      new AppFlow(app, fixture)
        .as('owner')
        .call('POST', `/app/payments/${paid}/use-on-bill`, { invoice_id: invoice, amount: 3000 }),
    ]);
    expect(outcomes(answers)).toEqual(['200', '409 more_than_left']);
    expect(await leftOf(paid)).toBe('2000');
  });
});
