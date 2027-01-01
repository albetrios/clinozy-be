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
 * Iteration fix-refunds-credits-and-package-changes: a pending credit that names a bill moves that
 * bill. A `give` credit for bill A used on bill B gives A's money back on A (a credit note on A —
 * bug 147, RC8); a `take` for a bill settled with money pays that bill (a receipt on it — bug 150,
 * RC10). Two people at once, a double click, a stale screen, another branch and every undo.
 */
describe('App — a credit that names a bill moves that bill (bugs 147, 150)', () => {
  const S = String(Date.now());
  const digits = `7${S.slice(-7)}`;
  const REASON = '.error.reason';
  const MONEY =
    '[.data.paid_amount, .data.refunded_amount, .data.due_amount] | map(tostring) | join(",")';
  const CREDIT = '[.data.left_amount, .data.status] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let yesterday = '';
  let yesterdayClose = '';
  let people = 0;
  let consult = '';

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

  /** A ₹1,000 bill at a branch; its id. */
  async function bill(contact: string, branch = vesu): Promise<string> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ quantity: 1, offering_id: consult }],
    });
    return flow.last('.data.id');
  }

  /** A cash receipt on a bill; its id. */
  async function receipt(options: {
    contact: string;
    invoice: string;
    amount: number;
    branch?: string;
  }): Promise<string> {
    await flow.expect(200, `a receipt of ${options.amount}`, 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: options.branch ?? vesu,
      contact_id: options.contact,
      invoice_id: options.invoice,
      splits: [{ mode: 'cash', amount: options.amount }],
    });
    return flow.last('.data.id');
  }

  /** A pending credit with the contact, naming a bill (or none); its id. */
  async function credit(options: {
    direction: 'give' | 'take';
    contact: string;
    amount: number;
    invoice?: string;
  }): Promise<string> {
    await flow.expect(
      200,
      `${options.direction} ${options.amount}`,
      'POST',
      '/app/pending-credits',
      {
        direction: options.direction,
        amount: options.amount,
        reason: 'Adjustment',
        contact_id: options.contact,
        ...(options.invoice === undefined ? {} : { invoice_id: options.invoice }),
      },
    );
    return flow.last('.data.id');
  }

  /** The settle body: the credit used on a bill. */
  function useOn(invoice: string, amount: number): Record<string, unknown> {
    return { amount, method: 'use_on_bill', invoice_id: invoice };
  }

  /** The settle body: money, in cash at Vesu. */
  function money(amount: number, paidAt?: string): Record<string, unknown> {
    return {
      amount,
      method: 'money',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount }],
      ...(paidAt === undefined ? {} : { paid_at: paidAt }),
    };
  }

  /** A bill's paid, refunded and due amounts, as `paid,refunded,due`. */
  async function moneyOf(invoice: string): Promise<string> {
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${invoice}`);
    return flow.last(MONEY);
  }

  /** A credit's left amount and status, as `left,status`. */
  async function creditState(id: string): Promise<string> {
    await flow.expect(200, 'the credit', 'GET', `/app/pending-credits/${id}`);
    return flow.last(CREDIT);
  }

  /** Moves a payment to yesterday (test setup: a settlement of a day that is now closed). */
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
    yesterday = calendarDay(fixture, -1);
    await flow.expect(200, 'a consult', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 0,
    });
    consult = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('bug 147 — a credit for bill A used on bill B', () => {
    it('A gives its money back, B is paid, the file is paid once, A is not given back twice', async () => {
      const meera = await patient('Meera');
      const a = await bill(meera);
      await receipt({ contact: meera, invoice: a, amount: 1000 });
      const b = await bill(meera);
      const give = await credit({ direction: 'give', contact: meera, amount: 1000, invoice: a });
      await flow.expect(
        200,
        'use it on B',
        'POST',
        `/app/pending-credits/${give}/settle`,
        useOn(b, 1000),
      );
      flow.expectValue('used', '.data.status', 'used');
      const used = flow.last('.data.payment_ids[0]');
      expect(await moneyOf(a), 'A: money given back').toBe('0,1000,0');
      expect(await moneyOf(b), 'B: paid by the credit').toBe('1000,0,0');
      await flow.expect(200, 'her bills', 'GET', `/app/invoices?contact_id=${meera}`);
      flow.expectValue('paid once', '.meta.paid_total', 1000);
      await flow.expect(200, 'the receipt', 'GET', `/app/payments/${used}`);
      flow.expectValue(
        'names the credit note on A',
        '.data.invoice_credit_note_id | type',
        'string',
      );
      await flow.expect(200, "A's credit notes", 'GET', `/app/invoices/${a}/credit-notes`);
      flow.expectValue('the note points at the receipt', '.data[0].payment_id', used);

      const again = await credit({ direction: 'give', contact: meera, amount: 1000, invoice: a });
      await flow.expect(
        409,
        'give A back again',
        'POST',
        `/app/pending-credits/${again}/settle`,
        money(1000),
      );
      flow.expectValue('nothing left on A', REASON, 'more_than_paid');
      expect(await moneyOf(a), 'A unchanged').toBe('0,1000,0');
    });

    it('part: ₹400 used leaves ₹600 to give back on A, not a rupee more', async () => {
      const lata = await patient('Lata');
      const a = await bill(lata);
      await receipt({ contact: lata, invoice: a, amount: 1000 });
      const b = await bill(lata);
      const give = await credit({ direction: 'give', contact: lata, amount: 1000, invoice: a });
      await flow.expect(
        200,
        'use 400 on B',
        'POST',
        `/app/pending-credits/${give}/settle`,
        useOn(b, 400),
      );
      expect(await moneyOf(a)).toBe('600,400,0');
      expect(await moneyOf(b)).toBe('400,0,600');
      await flow.expect(
        200,
        'give 600 back',
        'POST',
        `/app/pending-credits/${give}/settle`,
        money(600),
      );
      flow.expectValue('closed', '.data.status', 'given_back');
      expect(await moneyOf(a)).toBe('0,1000,0');
      const more = await credit({ direction: 'give', contact: lata, amount: 1, invoice: a });
      await flow.expect(
        409,
        'one rupee more',
        'POST',
        `/app/pending-credits/${more}/settle`,
        useOn(b, 1),
      );
      flow.expectValue('refused', REASON, 'more_than_paid');
    });

    it('RC8: a credit used on its own bill is refused (409 credit_own_invoice)', async () => {
      const usha = await patient('Usha');
      const a = await bill(usha);
      await receipt({ contact: usha, invoice: a, amount: 500 });
      const give = await credit({ direction: 'give', contact: usha, amount: 300, invoice: a });
      await flow.expect(
        409,
        'use it on A',
        'POST',
        `/app/pending-credits/${give}/settle`,
        useOn(a, 300),
      );
      flow.expectValue('its own bill', REASON, 'credit_own_invoice');
      expect(await moneyOf(a)).toBe('500,0,500');
      expect(await creditState(give)).toBe('300,open');
    });

    it('a credit naming no bill is used as before (no credit note)', async () => {
      const ravi = await patient('Ravi');
      const b = await bill(ravi);
      const give = await credit({ direction: 'give', contact: ravi, amount: 300 });
      await flow.expect(
        200,
        'use it',
        'POST',
        `/app/pending-credits/${give}/settle`,
        useOn(b, 300),
      );
      await flow.expect(
        200,
        'the receipt',
        'GET',
        `/app/payments/${flow.last('.data.payment_ids[0]')}`,
      );
      flow.expectValue('no note', '.data.invoice_credit_note_id', 'null');
      expect(await moneyOf(b)).toBe('300,0,700');
    });

    it('two people at once: a give-back on A and the use on B — one wins, A never below 0', async () => {
      const asha = await patient('Asha');
      const a = await bill(asha);
      await receipt({ contact: asha, invoice: a, amount: 1000 });
      const b = await bill(asha);
      const use = await credit({ direction: 'give', contact: asha, amount: 1000, invoice: a });
      const back = await credit({ direction: 'give', contact: asha, amount: 1000, invoice: a });
      const answers = await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', `/app/pending-credits/${use}/settle`, useOn(b, 1000)),
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', `/app/pending-credits/${back}/settle`, money(1000)),
      ]);
      expect(outcomes(answers)).toEqual(['200', '409 more_than_paid']);
      expect(await moneyOf(a), 'given back once').toBe('0,1000,0');
      await flow.expect(200, 'her bills', 'GET', `/app/invoices?contact_id=${asha}`);
      const paid = Number(flow.last('.meta.paid_total'));
      expect([0, 1000], 'paid once at most').toContain(paid);
    });

    it('double click and retry: the same key answers once; a fresh key finds nothing left', async () => {
      const kiran = await patient('Kiran');
      const a = await bill(kiran);
      await receipt({ contact: kiran, invoice: a, amount: 1000 });
      const b = await bill(kiran);
      const give = await credit({ direction: 'give', contact: kiran, amount: 1000, invoice: a });
      const path = `/app/pending-credits/${give}/settle`;
      const key = `double-${S}`;
      const answers = await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', path, useOn(b, 1000), { idempotencyKey: key }),
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', path, useOn(b, 1000), { idempotencyKey: key }),
      ]);
      expect(answers.filter((answer) => answer.status === 200).length, 'one saves').toBeGreaterThan(
        0,
      );
      await flow.call('POST', path, useOn(b, 1000), { idempotencyKey: key });
      expect(flow.lastBody(), 'a retry replays the first answer').toEqual(
        answers.find((answer) => answer.status === 200)?.body,
      );
      const rows = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.payments
        WHERE pending_credit_id = (SELECT id FROM app.pending_credits WHERE public_id = ${give})`;
      expect(rows[0]?.count, 'one payment').toBe(1);
      expect(await moneyOf(a)).toBe('0,1000,0');
      await flow.expect(409, 'a stale drawer, a fresh key', 'POST', path, useOn(b, 1000));
      flow.expectValue('the credit is closed', REASON, 'credit_closed');
    });

    it('bill A in another branch: the note lands on A there, for one who works at Vesu only', async () => {
      const neha = await patient('Neha');
      const a = await bill(neha, adajan);
      await receipt({ contact: neha, invoice: a, amount: 1000, branch: adajan });
      const b = await bill(neha);
      const give = await credit({ direction: 'give', contact: neha, amount: 700, invoice: a });
      await new AppFlow(app, fixture)
        .as('accountant')
        .expect(
          200,
          'the accountant uses it on B',
          'POST',
          `/app/pending-credits/${give}/settle`,
          useOn(b, 700),
        );
      expect(await moneyOf(a)).toBe('300,700,0');
      expect(await moneyOf(b)).toBe('700,0,300');
    });

    it('undo: delete, restore, and reverse on a closed day move both bills', async () => {
      const mira = await patient('Mira');
      const a = await bill(mira);
      await receipt({ contact: mira, invoice: a, amount: 1000 });
      const b = await bill(mira);
      const give = await credit({ direction: 'give', contact: mira, amount: 1000, invoice: a });
      await flow.expect(
        200,
        'use it on B',
        'POST',
        `/app/pending-credits/${give}/settle`,
        useOn(b, 1000),
      );
      const used = flow.last('.data.payment_ids[0]');

      await flow.expect(204, 'delete the use', 'DELETE', `/app/payments/${used}?reason=mistake`);
      expect(await moneyOf(a), 'A paid again').toBe('1000,0,0');
      expect(await moneyOf(b), 'B due again').toBe('0,0,1000');
      expect(await creditState(give)).toBe('1000,open');
      await flow.expect(200, "A's credit notes", 'GET', `/app/invoices/${a}/credit-notes`);
      flow.expectValue('the note went with it', '.data | length', 0);

      await flow.expect(200, 'restore the use', 'POST', `/app/payments/${used}/restore`);
      expect(await moneyOf(a), 'A given back again').toBe('0,1000,0');
      expect(await moneyOf(b)).toBe('1000,0,0');
      expect(await creditState(give)).toBe('0,used');

      await dateYesterday(used);
      await closeYesterday();
      await flow.expect(200, 'reverse the use', 'POST', `/app/payments/${used}/reverse`, {
        reason: 'x',
      });
      const reversal = flow.last('.data.id');
      expect(await moneyOf(a), 'reversed: A paid again').toBe('1000,0,0');
      expect(await moneyOf(b), 'reversed: B due again').toBe('0,0,1000');
      expect(await creditState(give)).toBe('1000,open');
      await flow.expect(
        204,
        'delete the reversal',
        'DELETE',
        `/app/payments/${reversal}?reason=mistake`,
      );
      expect(await moneyOf(a), 'the use counts again').toBe('0,1000,0');
      expect(await moneyOf(b)).toBe('1000,0,0');
      expect(await creditState(give)).toBe('0,used');
      await reopenYesterday();
    });
  });

  describe('bug 150 — a take for a bill, got back in money', () => {
    /** A ₹1,000 bill with ₹800 received, and a take of ₹200 for it. */
    async function shortBill(
      name: string,
    ): Promise<{ contact: string; bill: string; take: string }> {
      const contact = await patient(name);
      const id = await bill(contact);
      await receipt({ contact, invoice: id, amount: 800 });
      const take = await credit({ direction: 'take', contact, amount: 200, invoice: id });
      return { contact, bill: id, take };
    }

    it('got it back pays the bill: a receipt on it, the credit got back', async () => {
      const { bill: id, take } = await shortBill('Gita');
      await flow.expect(
        200,
        'got it back',
        'POST',
        `/app/pending-credits/${take}/settle`,
        money(200),
      );
      flow.expectValue('got back', '.data.status', 'got_back');
      const paid = flow.last('.data.payment_ids[0]');
      expect(await moneyOf(id), 'the bill is paid').toBe('1000,0,0');
      await flow.expect(200, 'the payment', 'GET', `/app/payments/${paid}`);
      flow.expectValue('a receipt', '.data.kind', 'receipt');
      flow.expectValue('on the bill', '.data.invoice_id', id);
      flow.expectValue('the bill number shows', '.data.invoice | type', 'object');
    });

    it('part: ₹100 leaves ₹100 due and ₹100 open', async () => {
      const { bill: id, take } = await shortBill('Hema');
      await flow.expect(
        200,
        'got 100 back',
        'POST',
        `/app/pending-credits/${take}/settle`,
        money(100),
      );
      expect(await moneyOf(id)).toBe('900,0,100');
      expect(await creditState(take)).toBe('100,open');
    });

    it('the bill paid meanwhile (old screen): 409 invoice_paid, nothing taken, the credit open', async () => {
      const { contact, bill: id, take } = await shortBill('Isha');
      await receipt({ contact, invoice: id, amount: 200 });
      await flow.expect(
        409,
        'got it back, stale',
        'POST',
        `/app/pending-credits/${take}/settle`,
        money(200),
      );
      flow.expectValue('already paid', REASON, 'invoice_paid');
      expect(await moneyOf(id)).toBe('1000,0,0');
      expect(await creditState(take)).toBe('200,open');
    });

    it('more than the due: 409 more_than_due', async () => {
      const { contact, bill: id } = await shortBill('Jaya');
      const big = await credit({ direction: 'take', contact, amount: 300, invoice: id });
      await flow.expect(
        409,
        'got 300 back',
        'POST',
        `/app/pending-credits/${big}/settle`,
        money(300),
      );
      flow.expectValue('over the due', REASON, 'more_than_due');
      expect(await moneyOf(id)).toBe('800,0,200');
    });

    it('a take naming no bill, and a supplier take, stay money back', async () => {
      const kavya = await patient('Kavya');
      const loose = await credit({ direction: 'take', contact: kavya, amount: 150 });
      await flow.expect(
        200,
        'got it back',
        'POST',
        `/app/pending-credits/${loose}/settle`,
        money(150),
      );
      await flow.expect(
        200,
        'the payment',
        'GET',
        `/app/payments/${flow.last('.data.payment_ids[0]')}`,
      );
      flow.expectValue('money back', '.data.kind', 'money_back');
      await flow.expect(200, 'a supplier owes us', 'POST', '/app/pending-credits', {
        direction: 'take',
        amount: 400,
        reason: 'Overcharged',
        party_name: `Supplier ${S}`,
      });
      const supplier = flow.last('.data.id');
      await flow.expect(
        200,
        'got it back',
        'POST',
        `/app/pending-credits/${supplier}/settle`,
        money(400),
      );
      flow.expectValue('got back', '.data.status', 'got_back');
      await flow.expect(
        200,
        'the payment',
        'GET',
        `/app/payments/${flow.last('.data.payment_ids[0]')}`,
      );
      flow.expectValue('money back', '.data.kind', 'money_back');
    });

    it('two people: Receive on the bill and Got it back at once — the money is taken once', async () => {
      const { contact, bill: id, take } = await shortBill('Lina');
      const answers = await Promise.all([
        new AppFlow(app, fixture).as('owner').call('POST', '/app/payments', {
          kind: 'receipt',
          branch_id: vesu,
          contact_id: contact,
          invoice_id: id,
          splits: [{ mode: 'cash', amount: 200 }],
        }),
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', `/app/pending-credits/${take}/settle`, money(200)),
      ]);
      const refused = outcomes(answers).filter((outcome) => outcome !== '200');
      expect(refused.length, 'one refused').toBe(1);
      expect(['409 more_than_due', '409 invoice_paid']).toContain(refused[0]);
      expect(await moneyOf(id)).toBe('1000,0,0');
    });

    it('double click: the same key answers once', async () => {
      const { bill: id, take } = await shortBill('Maya');
      const path = `/app/pending-credits/${take}/settle`;
      const key = `take-${S}`;
      await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', path, money(200), { idempotencyKey: key }),
        new AppFlow(app, fixture)
          .as('owner')
          .call('POST', path, money(200), { idempotencyKey: key }),
      ]);
      const rows = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.payments
        WHERE pending_credit_id = (SELECT id FROM app.pending_credits WHERE public_id = ${take})`;
      expect(rows[0]?.count, 'one payment').toBe(1);
      expect(await moneyOf(id)).toBe('1000,0,0');
    });

    it('undo: delete, restore, reverse on a closed day, delete the reversal', async () => {
      const { bill: id, take } = await shortBill('Nila');
      await flow.expect(
        200,
        'got it back',
        'POST',
        `/app/pending-credits/${take}/settle`,
        money(200),
      );
      const paid = flow.last('.data.payment_ids[0]');
      await flow.expect(204, 'delete it', 'DELETE', `/app/payments/${paid}?reason=mistake`);
      expect(await moneyOf(id)).toBe('800,0,200');
      expect(await creditState(take)).toBe('200,open');
      await flow.expect(200, 'restore it', 'POST', `/app/payments/${paid}/restore`);
      expect(await moneyOf(id)).toBe('1000,0,0');
      expect(await creditState(take)).toBe('0,got_back');

      await dateYesterday(paid);
      await closeYesterday();
      await flow.expect(200, 'reverse it', 'POST', `/app/payments/${paid}/reverse`, {
        reason: 'x',
      });
      const reversal = flow.last('.data.id');
      expect(await moneyOf(id)).toBe('800,0,200');
      expect(await creditState(take)).toBe('200,open');
      await flow.expect(
        204,
        'delete the reversal',
        'DELETE',
        `/app/payments/${reversal}?reason=mistake`,
      );
      expect(await moneyOf(id)).toBe('1000,0,0');
      expect(await creditState(take)).toBe('0,got_back');
      await reopenYesterday();
    });
  });

  describe('review follow-ups (bugs 147, 150)', () => {
    it('A: a typed party’s take for a patient’s bill, got back in money, pays that bill', async () => {
      const tara = await patient('Tara');
      const id = await bill(tara);
      await receipt({ contact: tara, invoice: id, amount: 800 });
      const insurer = `Insurer ${S}`;
      await flow.expect(200, 'the insurer owes the rest', 'POST', '/app/pending-credits', {
        direction: 'take',
        amount: 200,
        reason: 'Claim',
        party_name: insurer,
        invoice_id: id,
      });
      const take = flow.last('.data.id');
      await flow.expect(
        200,
        'got it back',
        'POST',
        `/app/pending-credits/${take}/settle`,
        money(200),
      );
      flow.expectValue('got back', '.data.status', 'got_back');
      const paid = flow.last('.data.payment_ids[0]');
      expect(await moneyOf(id), 'the bill is paid').toBe('1000,0,0');
      await flow.expect(200, 'the payment', 'GET', `/app/payments/${paid}`);
      flow.expectValue(
        'a receipt on the bill, the bill’s patient, the insurer named',
        '[.data.kind, .data.invoice_id, .data.contact.id, .data.payee_name] | map(tostring) | join(",")',
        `receipt,${id},${tara},${insurer}`,
      );

      await flow.expect(200, 'a second claim, too big', 'POST', '/app/pending-credits', {
        direction: 'take',
        amount: 300,
        reason: 'Claim',
        party_name: insurer,
        invoice_id: await bill(tara),
      });
      const big = flow.last('.data.id');
      await flow.expect(200, 'part paid by the patient', 'GET', `/app/pending-credits/${big}`);
      const second = flow.last('.data.invoice_id');
      await receipt({ contact: tara, invoice: second, amount: 800 });
      await flow.expect(
        409,
        'got 300 back',
        'POST',
        `/app/pending-credits/${big}/settle`,
        money(300),
      );
      flow.expectValue('over the due', REASON, 'more_than_due');
      await receipt({ contact: tara, invoice: second, amount: 200 });
      await flow.expect(
        409,
        'bill paid meanwhile',
        'POST',
        `/app/pending-credits/${big}/settle`,
        money(200),
      );
      flow.expectValue('already paid', REASON, 'invoice_paid');
      expect(await creditState(big)).toBe('300,open');
    });

    it('B: settle on B2 while the settlement on B1 is deleted — never a deadlock (30 rounds)', async () => {
      const dev = await patient('Dev');
      /** A bill of `packs` consults (₹1,000 each): room for every round. */
      async function bigBill(packs: number): Promise<string> {
        await flow.expect(200, 'a big bill', 'POST', '/app/invoices', {
          branch_id: vesu,
          contact_id: dev,
          items: [{ quantity: packs, offering_id: consult }],
        });
        return flow.last('.data.id');
      }
      const a = await bigBill(30);
      await receipt({ contact: dev, invoice: a, amount: 30000 });
      const [first, second] = [await bigBill(30), await bigBill(30)];
      const tally: Record<string, number> = {};
      for (let round = 0; round < 30; round += 1) {
        const give = await credit({ direction: 'give', contact: dev, amount: 1000, invoice: a });
        await flow.expect(
          200,
          'use on B1',
          'POST',
          `/app/pending-credits/${give}/settle`,
          useOn(first!, 400),
        );
        const used = flow.last('.data.payment_ids[0]');
        const answers = await Promise.all([
          new AppFlow(app, fixture)
            .as('owner')
            .call('DELETE', `/app/payments/${used}?reason=mistake`),
          new AppFlow(app, fixture)
            .as('owner')
            .call('POST', `/app/pending-credits/${give}/settle`, useOn(second!, 400)),
        ]);
        for (const outcome of outcomes(answers)) tally[outcome] = (tally[outcome] ?? 0) + 1;
        expect(outcomes(answers), `round ${round}`).toEqual(['200', '204']);
        const given = 400 * (round + 1);
        expect(await moneyOf(a), `round ${round}: A`).toBe(`${30000 - given},${given},0`);
        expect(await creditState(give), `round ${round}: the credit`).toBe('600,open');
      }
      expect(tally).toEqual({ '200': 30, '204': 30 });
    });

    it('C: a reversed use or refund takes its credit note with it; deleting the reversal brings it back', async () => {
      const ria = await patient('Ria');
      const a = await bill(ria);
      await receipt({ contact: ria, invoice: a, amount: 1000 });
      const b = await bill(ria);
      const give = await credit({ direction: 'give', contact: ria, amount: 1000, invoice: a });
      await flow.expect(
        200,
        'use on B',
        'POST',
        `/app/pending-credits/${give}/settle`,
        useOn(b, 1000),
      );
      const used = flow.last('.data.payment_ids[0]');
      // A plain refund on another bill: the same rule
      const c = await bill(ria);
      const paidC = await receipt({ contact: ria, invoice: c, amount: 1000 });
      await flow.expect(200, 'a refund', 'POST', `/app/invoices/${c}/credit-notes`, {
        amount: 300,
        reason: 'Goodwill',
        splits: [{ mode: 'cash', amount: 300 }],
      });
      await flow.expect(200, 'the refund', 'GET', `/app/payments?invoice_id=${c}&kind=refund`);
      const refund = flow.last('.data[0].id');
      for (const payment of [used, paidC, refund]) await dateYesterday(payment);
      await closeYesterday();

      await flow.expect(200, 'reverse the use', 'POST', `/app/payments/${used}/reverse`, {
        reason: 'x',
      });
      const reversal = flow.last('.data.id');
      await flow.expect(200, "A's notes", 'GET', `/app/invoices/${a}/credit-notes`);
      flow.expectValue('reversed: no live note on A', '.data | length', 0);
      await flow.expect(
        204,
        'delete the reversal',
        'DELETE',
        `/app/payments/${reversal}?reason=mistake`,
      );
      await flow.expect(200, "A's notes", 'GET', `/app/invoices/${a}/credit-notes`);
      flow.expectValue('the use counts again: its note is back', '.data | length', 1);
      await flow.expect(200, 'reverse it again', 'POST', `/app/payments/${used}/reverse`, {
        reason: 'y',
      });
      await flow.expect(
        200,
        'give it back in money',
        'POST',
        `/app/pending-credits/${give}/settle`,
        money(1000),
      );
      await flow.expect(200, "A's notes", 'GET', `/app/invoices/${a}/credit-notes`);
      flow.expectValue(
        'one live note, the give-back',
        '[.data[] | .amount] | map(tostring) | join(",")',
        '1000',
      );
      expect(await moneyOf(a)).toBe('0,1000,0');

      await flow.expect(200, 'reverse the refund', 'POST', `/app/payments/${refund}/reverse`, {
        reason: 'x',
      });
      const undo = flow.last('.data.id');
      await flow.expect(200, "C's notes", 'GET', `/app/invoices/${c}/credit-notes`);
      flow.expectValue('reversed refund: no live note', '.data | length', 0);
      expect(await moneyOf(c)).toBe('1000,0,0');
      await flow.expect(
        204,
        'delete that reversal',
        'DELETE',
        `/app/payments/${undo}?reason=mistake`,
      );
      await flow.expect(200, "C's notes", 'GET', `/app/invoices/${c}/credit-notes`);
      flow.expectValue('the refund counts again: its note is back', '.data | length', 1);
      expect(await moneyOf(c)).toBe('700,300,0');
      await reopenYesterday();
    });
  });
});
