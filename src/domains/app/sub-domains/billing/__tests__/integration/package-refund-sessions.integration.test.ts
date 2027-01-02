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
 * Iteration fix-refunds-credits-and-package-changes, bug 145 (RC6, RC7): money given back for a
 * package can cancel the sessions that go with it — `cancel_sessions` on a credit note and on a
 * pending credit's give-back. The package's `sessions_total` goes down by that number and its
 * `sessions_cancelled` up; a session on what is gone is refused; taking the refund back (delete,
 * restore, reverse, delete the reversal) gives the sessions back or takes them again. Two people at
 * once, a double click, a stale screen, another branch and the packages sold before.
 */
describe('Billing — a refunded package loses the sessions it gave back (bug 145, A-1)', () => {
  const S = String(Date.now());
  const digits = `6${S.slice(-7)}`;
  const REASON = '.error.reason';
  const MONEY =
    '[.data.paid_amount, .data.refunded_amount, .data.due_amount] | map(tostring) | join(",")';
  /** A package as `total/used/left/cancelled/status`. */
  const PACKAGE =
    '[.data.sessions_total, .data.sessions_used, .data.sessions_left, .data.sessions_cancelled, .data.status] | map(tostring) | join("/")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let yesterday = '';
  let yesterdayClose = '';
  let people = 0;
  let pack = '';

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

  /** A patient with a paid 4-pack bill: the contact, the file, the bill and the package. */
  async function soldPack(
    firstName: string,
    branch = vesu,
  ): Promise<{ contact: string; file: string; invoice: string; bought: string; paid: string }> {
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
    const file = flow.last('.data.id');
    await flow.expect(200, 'a 4-pack bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ offering_id: pack, quantity: 1 }],
    });
    const invoice = flow.last('.data.id');
    await flow.expect(200, 'paid in full', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: branch,
      contact_id: contact,
      invoice_id: invoice,
      splits: [{ mode: 'cash', amount: 4000 }],
    });
    const paid = flow.last('.data.id');
    await flow.expect(200, 'the package', 'GET', `/app/patients/${file}/offerings`);
    return { contact, file, invoice, bought: flow.last('.data[0].id'), paid };
  }

  /** A package's `total/used/left/cancelled/status` (the read). */
  async function packageOf(file: string, bought: string): Promise<string> {
    await flow.expect(200, 'the package', 'GET', `/app/patients/${file}/offerings/${bought}`);
    return flow.last(PACKAGE);
  }

  /** A credit note of `amount` in cash at Vesu, cancelling `sessions` of the package if given. */
  function creditNote(amount: number, cancel?: { bought: string; sessions: number }) {
    return {
      amount,
      reason: 'Package cancelled',
      splits: [{ mode: 'cash', amount }],
      ...(cancel === undefined
        ? {}
        : { cancel_sessions: { patient_offering_id: cancel.bought, sessions: cancel.sessions } }),
    };
  }

  /** A session of the package, recorded by `role`. */
  function useSession(file: string, bought: string, role: 'owner' | 'therapist' = 'owner') {
    return new AppFlow(app, fixture).as(role).call('POST', `/app/patients/${file}/treatments`, {
      name: 'Peel',
      patient_offering_id: bought,
    });
  }

  /** A `give` pending credit for the bill; its id. */
  async function giveCredit(contact: string, invoice: string | null, amount = 4000) {
    await flow.expect(200, 'a give credit', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount,
      reason: 'Package cancelled',
      contact_id: contact,
      ...(invoice === null ? {} : { invoice_id: invoice }),
    });
    return flow.last('.data.id');
  }

  /** The settle body: money in cash at Vesu, cancelling sessions if given. */
  function money(amount: number, cancel?: { bought: string; sessions: number }) {
    return {
      amount,
      method: 'money',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount }],
      ...(cancel === undefined
        ? {}
        : { cancel_sessions: { patient_offering_id: cancel.bought, sessions: cancel.sessions } }),
    };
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

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;
    yesterday = calendarDay(fixture, -1);
    await flow.expect(200, 'a 4-pack', 'POST', '/app/offerings', {
      name: `Peel pack ${S}`,
      category: 'package',
      price: 4000,
      sessions: 4,
      gst_percent: 0,
    });
    pack = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-1: a full credit note cancels all 4 — nothing left, a session refused, the money unchanged', async () => {
    const asha = await soldPack('Asha');
    expect(await packageOf(asha.file, asha.bought), 'old data: 0 cancelled').toBe('4/0/4/0/active');
    await flow.expect(
      200,
      'give it all back',
      'POST',
      `/app/invoices/${asha.invoice}/credit-notes`,
      creditNote(4000, { bought: asha.bought, sessions: 4 }),
    );
    flow.expectValue(
      'the note keeps what it cancelled',
      '[.data.patient_offering_id, .data.sessions_cancelled] | map(tostring) | join(",")',
      `${asha.bought},4`,
    );
    expect(await packageOf(asha.file, asha.bought)).toBe('0/0/0/4/used_up');
    flow.expectValue('still a package', '.data.is_package', true);
    const used = await useSession(asha.file, asha.bought);
    expect(outcomes([used]), 'a session on it is refused').toEqual(['409 offering_used_up']);
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${asha.invoice}`);
    flow.expectValue('the money moved as before', MONEY, '0,4000,0');
    await flow.expect(
      200,
      'the packages tab',
      'GET',
      `/app/patients/${asha.file}/offerings?is_package=true`,
    );
    flow.expectValue('still listed', '.data | length', 1);
  });

  it('1 of 4 used keeps that one; more than what is left is a 409 (a stale screen)', async () => {
    const bina = await soldPack('Bina');
    await flow.expect(200, 'one session', 'POST', `/app/patients/${bina.file}/treatments`, {
      name: 'Peel',
      patient_offering_id: bina.bought,
    });
    await flow.expect(
      409,
      'cancel 4 of the 3 left',
      'POST',
      `/app/invoices/${bina.invoice}/credit-notes`,
      creditNote(4000, { bought: bina.bought, sessions: 4 }),
    );
    flow.expectValue('sessions in use', REASON, 'sessions_in_use');
    flow.expectValue(
      'one session, singular',
      '.error.detail',
      '1 session is already used — only 3 can be cancelled',
    );
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${bina.invoice}`);
    flow.expectValue('nothing was given back', MONEY, '4000,0,0');
    await flow.expect(
      200,
      'cancel the 3 left',
      'POST',
      `/app/invoices/${bina.invoice}/credit-notes`,
      creditNote(3000, { bought: bina.bought, sessions: 3 }),
    );
    expect(await packageOf(bina.file, bina.bought)).toBe('1/1/0/3/used_up');
  });

  it('a refund without cancel_sessions keeps the sessions; a wrong package is refused', async () => {
    const chitra = await soldPack('Chitra');
    const other = await soldPack('Other');
    await flow.expect(
      400,
      "another bill's package",
      'POST',
      `/app/invoices/${chitra.invoice}/credit-notes`,
      creditNote(1000, { bought: other.bought, sessions: 1 }),
    );
    flow.expectValue(
      'on the field',
      '.error.errors[0].field',
      'cancel_sessions.patient_offering_id',
    );
    await flow.expect(
      200,
      'part of the money back',
      'POST',
      `/app/invoices/${chitra.invoice}/credit-notes`,
      creditNote(1000),
    );
    flow.expectValue('the note cancels none', '.data.sessions_cancelled', 0);
    expect(await packageOf(chitra.file, chitra.bought)).toBe('4/0/4/0/active');
  });

  it('a pending credit given back as money cancels the sessions; take or no bill is refused', async () => {
    const devi = await soldPack('Devi');
    const loose = await giveCredit(devi.contact, null, 100);
    await flow.expect(
      400,
      'no bill named',
      'POST',
      `/app/pending-credits/${loose}/settle`,
      money(100, { bought: devi.bought, sessions: 1 }),
    );
    flow.expectValue('on the field', '.error.errors[0].field', 'cancel_sessions');
    const give = await giveCredit(devi.contact, devi.invoice);
    await flow.expect(
      200,
      'give it back',
      'POST',
      `/app/pending-credits/${give}/settle`,
      money(4000, { bought: devi.bought, sessions: 4 }),
    );
    flow.expectValue('given back', '.data.status', 'given_back');
    expect(await packageOf(devi.file, devi.bought)).toBe('0/0/0/4/used_up');
  });

  it('a credit for the package bill used on another bill cancels too', async () => {
    const esha = await soldPack('Esha');
    await flow.expect(200, 'a second bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: esha.contact,
      items: [{ offering_id: pack, quantity: 1 }],
    });
    const second = flow.last('.data.id');
    const give = await giveCredit(esha.contact, esha.invoice);
    await flow.expect(
      200,
      'use it on the second bill',
      'POST',
      `/app/pending-credits/${give}/settle`,
      {
        amount: 4000,
        method: 'use_on_bill',
        invoice_id: second,
        cancel_sessions: { patient_offering_id: esha.bought, sessions: 4 },
      },
    );
    expect(await packageOf(esha.file, esha.bought)).toBe('0/0/0/4/used_up');
  });

  it('undo: delete and restore the refund, reverse it on a closed day, delete the reversal', async () => {
    const farah = await soldPack('Farah');
    await flow.expect(
      200,
      'give it all back',
      'POST',
      `/app/invoices/${farah.invoice}/credit-notes`,
      creditNote(4000, { bought: farah.bought, sessions: 4 }),
    );
    const refund = flow.last('.data.payment_id');
    await flow.expect(204, 'delete the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    expect(await packageOf(farah.file, farah.bought), 'sessions back').toBe('4/0/4/0/active');
    await flow.expect(200, 'restore the refund', 'POST', `/app/payments/${refund}/restore`);
    expect(await packageOf(farah.file, farah.bought), 'taken again').toBe('0/0/0/4/used_up');

    await flow.expect(204, 'delete it again', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    await flow.expect(
      200,
      'a session meanwhile',
      'POST',
      `/app/patients/${farah.file}/treatments`,
      {
        name: 'Peel',
        patient_offering_id: farah.bought,
      },
    );
    await flow.expect(409, 'restore it now', 'POST', `/app/payments/${refund}/restore`);
    flow.expectValue('sessions in use', REASON, 'sessions_in_use');
    expect(await packageOf(farah.file, farah.bought), 'nothing moved').toBe('4/1/3/0/active');
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${farah.invoice}`);
    flow.expectValue('the money did not come back either', MONEY, '4000,0,0');

    await flow.expect(
      200,
      'give the 3 left back',
      'POST',
      `/app/invoices/${farah.invoice}/credit-notes`,
      creditNote(3000, { bought: farah.bought, sessions: 3 }),
    );
    const second = flow.last('.data.payment_id');
    // Test setup: the sale and this refund were yesterday, a day now closed
    await operatorQuery`
      UPDATE app.payments SET paid_at = ${`${yesterday}T06:00:00.000Z`}::timestamptz
      WHERE public_id IN (${second}, ${farah.paid})`;
    await closeYesterday();
    await flow.expect(200, 'reverse it', 'POST', `/app/payments/${second}/reverse`, {
      reason: 'wrong refund',
    });
    const reversal = flow.last('.data.id');
    expect(await packageOf(farah.file, farah.bought), 'reversed: back').toBe('4/1/3/0/active');
    await flow.expect(
      204,
      'delete the reversal',
      'DELETE',
      `/app/payments/${reversal}?reason=mistake`,
    );
    expect(await packageOf(farah.file, farah.bought), 'the refund counts again').toBe(
      '1/1/0/3/used_up',
    );
  });

  it('two people at once: a refund cancelling all and a session — one wins, never negative', async () => {
    for (const name of ['Gita', 'Hema', 'Isha']) {
      const sold = await soldPack(name);
      const answers = await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call(
            'POST',
            `/app/invoices/${sold.invoice}/credit-notes`,
            creditNote(4000, { bought: sold.bought, sessions: 4 }),
          ),
        useSession(sold.file, sold.bought),
      ]);
      const [refund, session] = answers;
      const state = await packageOf(sold.file, sold.bought);
      if (refund?.status === 200) {
        expect(outcomes([session!]), `${name}: the session lost`).toEqual(['409 offering_used_up']);
        expect(state).toBe('0/0/0/4/used_up');
      } else {
        expect(outcomes([refund!]), `${name}: the refund lost`).toEqual(['409 sessions_in_use']);
        expect(session?.status).toBe(200);
        expect(state).toBe('4/1/3/0/active');
      }
    }
  });

  it('two refunds at once cancel at most what is left', async () => {
    const jaya = await soldPack('Jaya');
    const answers = await Promise.all(
      [0, 1].map(() =>
        new AppFlow(app, fixture)
          .as('owner')
          .call(
            'POST',
            `/app/invoices/${jaya.invoice}/credit-notes`,
            creditNote(1000, { bought: jaya.bought, sessions: 3 }),
          ),
      ),
    );
    expect(outcomes(answers)).toEqual(['200', '409 sessions_in_use']);
    expect(await packageOf(jaya.file, jaya.bought)).toBe('1/0/1/3/active');
  });

  it('a double click and a retry with the same key cancel once', async () => {
    const kavya = await soldPack('Kavya');
    const give = await giveCredit(kavya.contact, kavya.invoice);
    const path = `/app/pending-credits/${give}/settle`;
    const key = `b5-${S}-kavya`;
    const body = money(4000, { bought: kavya.bought, sessions: 4 });
    const clicks = await Promise.all(
      [0, 1].map(() =>
        new AppFlow(app, fixture).as('owner').call('POST', path, body, { idempotencyKey: key }),
      ),
    );
    expect(
      clicks.some((click) => click.status === 200),
      'one click saved',
    ).toBe(true);
    await flow.call('POST', path, body, { idempotencyKey: key });
    expect(await packageOf(kavya.file, kavya.bought), 'cancelled once').toBe('0/0/0/4/used_up');
    await flow.expect(200, 'the notes', 'GET', `/app/invoices/${kavya.invoice}/credit-notes`);
    flow.expectValue('one note', '.data | length', 1);
  });

  it('another branch: sold at Adajan, used at Vesu, given back at Vesu — only what is left', async () => {
    const lata = await soldPack('Lata', adajan);
    const session = await useSession(lata.file, lata.bought, 'therapist');
    expect(session.status, 'a Vesu therapist used one').toBe(200);
    const give = await giveCredit(lata.contact, lata.invoice);
    await flow.expect(
      409,
      'cancel all 4',
      'POST',
      `/app/pending-credits/${give}/settle`,
      money(4000, { bought: lata.bought, sessions: 4 }),
    );
    flow.expectValue('sessions in use', REASON, 'sessions_in_use');
    await flow.expect(
      200,
      'cancel the 3 left',
      'POST',
      `/app/pending-credits/${give}/settle`,
      money(3000, { bought: lata.bought, sessions: 3 }),
    );
    expect(await packageOf(lata.file, lata.bought)).toBe('1/1/0/3/used_up');
  });

  it('PK6: staff may lower an unused package to 0 sessions', async () => {
    const mala = await soldPack('Mala');
    await flow.expect(
      200,
      'lower to 0',
      'PATCH',
      `/app/patients/${mala.file}/offerings/${mala.bought}`,
      {
        sessions_total: 0,
      },
    );
    flow.expectValue('0 left', PACKAGE, '0/0/0/0/used_up');
  });

  /** Bug 145 follow-up (B5b): the bill's line id and a second 6-pack offering priced the same. */
  async function lineAndSixPack(invoice: string): Promise<{ line: string; six: string }> {
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${invoice}`);
    const line = flow.last('.data.items[0].id');
    await flow.expect(200, 'a 6-pack', 'POST', '/app/offerings', {
      name: `Peel six ${S}-${people}`,
      category: 'package',
      price: 4000,
      sessions: 6,
      gst_percent: 0,
    });
    return { line, six: flow.last('.data.id') };
  }

  it('B5b: a bill edit that changes the item of a package with cancelled sessions is a 409 — they are not revived', async () => {
    const nina = await soldPack('Nina');
    await flow.expect(
      200,
      'give 2 back',
      'POST',
      `/app/invoices/${nina.invoice}/credit-notes`,
      creditNote(2000, { bought: nina.bought, sessions: 2 }),
    );
    const refund = flow.last('.data.payment_id');
    const { line, six } = await lineAndSixPack(nina.invoice);
    await flow.expect(409, 'change the item', 'PATCH', `/app/invoices/${nina.invoice}`, {
      items: [{ id: line, offering_id: six, quantity: 1 }],
    });
    flow.expectValue('the reason', REASON, 'package_sessions_cancelled');
    flow.expectValue(
      'names the honest way out',
      '.error.detail',
      'A refund cancelled 2 sessions of this package — undo that refund before changing or removing its line, or add the right offering as a new line',
    );
    expect(await packageOf(nina.file, nina.bought), 'nothing revived').toBe('2/0/2/2/active');
    await flow.expect(204, 'undo the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    expect(await packageOf(nina.file, nina.bought), 'sessions back').toBe('4/0/4/0/active');
    await flow.expect(200, 'now the item changes', 'PATCH', `/app/invoices/${nina.invoice}`, {
      items: [{ id: line, offering_id: six, quantity: 1 }],
    });
    expect(await packageOf(nina.file, nina.bought)).toBe('6/0/6/0/active');
  });

  it('B5b: removing the line of a package with cancelled sessions is a 409 — the note keeps its package', async () => {
    const opal = await soldPack('Opal');
    await flow.expect(
      200,
      'give 1 back',
      'POST',
      `/app/invoices/${opal.invoice}/credit-notes`,
      creditNote(1000, { bought: opal.bought, sessions: 1 }),
    );
    const note = flow.last('.data.id');
    const refund = flow.last('.data.payment_id');
    const { six } = await lineAndSixPack(opal.invoice);
    await flow.expect(409, 'replace the line', 'PATCH', `/app/invoices/${opal.invoice}`, {
      items: [{ offering_id: six, quantity: 1 }],
    });
    flow.expectValue('the reason', REASON, 'package_sessions_cancelled');
    flow.expectValue(
      'one session, said once',
      '.error.detail',
      'A refund cancelled 1 session of this package — undo that refund before changing or removing its line, or add the right offering as a new line',
    );
    expect(await packageOf(opal.file, opal.bought), 'the package stays').toBe('3/0/3/1/active');
    await flow.expect(200, 'the notes', 'GET', `/app/invoices/${opal.invoice}/credit-notes`);
    flow.expectValue(
      'the note still names it',
      `.data[] | select(.id == "${note}") | [.patient_offering_id, .sessions_cancelled] | map(tostring) | join(",")`,
      `${opal.bought},1`,
    );
    await flow.expect(204, 'undo the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    expect(await packageOf(opal.file, opal.bought), 'the undo gives it back').toBe(
      '4/0/4/0/active',
    );
  });

  it('B5b: a quantity change on a kept package line keeps what was cancelled', async () => {
    const pari = await soldPack('Pari');
    await flow.expect(
      200,
      'give 1 back',
      'POST',
      `/app/invoices/${pari.invoice}/credit-notes`,
      creditNote(1000, { bought: pari.bought, sessions: 1 }),
    );
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${pari.invoice}`);
    const line = flow.last('.data.items[0].id');
    await flow.expect(200, 'two units', 'PATCH', `/app/invoices/${pari.invoice}`, {
      items: [{ id: line, quantity: 2 }],
    });
    expect(await packageOf(pari.file, pari.bought)).toBe('7/0/7/1/active');
  });

  it('B5b: a package keeps sessions_total + sessions_cancelled within 999, so a refund can always be undone', async () => {
    const rani = await soldPack('Rani');
    await flow.expect(
      200,
      'give 2 back',
      'POST',
      `/app/invoices/${rani.invoice}/credit-notes`,
      creditNote(2000, { bought: rani.bought, sessions: 2 }),
    );
    const refund = flow.last('.data.payment_id');
    const path = `/app/patients/${rani.file}/offerings/${rani.bought}`;
    await flow.expect(400, 'raise to 999', 'PATCH', path, { sessions_total: 999 });
    flow.expectValue('on the field', '.error.errors[0].field', 'sessions_total');
    flow.expectValue(
      'says the most it can be',
      '.error.errors[0].message',
      '2 sessions were cancelled by a refund — the total can be at most 997',
    );
    await flow.expect(200, 'raise to 997', 'PATCH', path, { sessions_total: 997 });
    await flow.expect(204, 'undo the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    expect(await packageOf(rani.file, rani.bought), 'all back').toBe('999/0/999/0/active');
  });

  it('B5b: a bill quantity that would pass 999 with the cancelled sessions is a 400', async () => {
    const sara = await soldPack('Sara');
    await flow.expect(
      200,
      'give 2 back',
      'POST',
      `/app/invoices/${sara.invoice}/credit-notes`,
      creditNote(2000, { bought: sara.bought, sessions: 2 }),
    );
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${sara.invoice}`);
    const line = flow.last('.data.items[0].id');
    await flow.expect(400, '250 units', 'PATCH', `/app/invoices/${sara.invoice}`, {
      items: [{ id: line, quantity: 250 }],
    });
    flow.expectValue('on the line', '.error.errors[0].field', 'items/0');
    expect(await packageOf(sara.file, sara.bought), 'unchanged').toBe('2/0/2/2/active');
  });

  it('B5c: the change preview refuses the same quantity as the save — a 400 on the line, not a 200', async () => {
    const usha = await soldPack('Usha');
    await flow.expect(
      200,
      'give 2 back',
      'POST',
      `/app/invoices/${usha.invoice}/credit-notes`,
      creditNote(2000, { bought: usha.bought, sessions: 2 }),
    );
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${usha.invoice}`);
    const line = flow.last('.data.items[0].id');
    const change = { items: [{ id: line, quantity: 250 }] };
    await flow.expect(
      400,
      'preview 250 units',
      'POST',
      `/app/invoices/${usha.invoice}/preview`,
      change,
    );
    flow.expectValue('on the line', '.error.errors[0].field', 'items/0');
    await flow.expect(400, 'save 250 units', 'PATCH', `/app/invoices/${usha.invoice}`, change);
    flow.expectValue('the same line', '.error.errors[0].field', 'items/0');
    await flow.expect(200, 'preview 249 units', 'POST', `/app/invoices/${usha.invoice}/preview`, {
      items: [{ id: line, quantity: 249 }],
    });
    expect(await packageOf(usha.file, usha.bought), 'unchanged').toBe('2/0/2/2/active');
  });

  it('B5b: a give-back past 999 (data from before) is its own 409, not "already used"', async () => {
    const tara = await soldPack('Tara');
    await flow.expect(
      200,
      'give 2 back',
      'POST',
      `/app/invoices/${tara.invoice}/credit-notes`,
      creditNote(2000, { bought: tara.bought, sessions: 2 }),
    );
    const refund = flow.last('.data.payment_id');
    // Test setup: a package raised to the cap before the rule existed
    await operatorQuery`
      UPDATE app.patient_offerings SET sessions_total = 999 WHERE public_id = ${tara.bought}`;
    await flow.expect(409, 'undo the refund', 'DELETE', `/app/payments/${refund}?reason=mistake`);
    flow.expectValue('its own reason', REASON, 'sessions_over_limit');
    flow.expectValue(
      'its own message',
      '.error.detail',
      'Giving back 2 sessions would take this package past 999 — lower its total to 997 first',
    );
  });

  it('B5b: two people at once — a raise to 999 and a refund cancelling 2 — the undo still works', async () => {
    for (const name of ['Uma', 'Veda']) {
      const sold = await soldPack(name);
      const answers = await Promise.all([
        new AppFlow(app, fixture)
          .as('owner')
          .call('PATCH', `/app/patients/${sold.file}/offerings/${sold.bought}`, {
            sessions_total: 999,
          }),
        new AppFlow(app, fixture)
          .as('owner')
          .call(
            'POST',
            `/app/invoices/${sold.invoice}/credit-notes`,
            creditNote(2000, { bought: sold.bought, sessions: 2 }),
          ),
      ]);
      const [raise, refund] = answers;
      expect(refund?.status, `${name}: the refund saved`).toBe(200);
      expect([200, 400], `${name}: the raise`).toContain(raise?.status);
      const [total, , , cancelled] = (await packageOf(sold.file, sold.bought)).split('/');
      expect(Number(total) + Number(cancelled), `${name}: within 999`).toBeLessThanOrEqual(999);
      const payment = jsonQuery(refund?.body as never, '.data.payment_id');
      await flow.expect(204, 'undo', 'DELETE', `/app/payments/${payment}?reason=mistake`);
    }
  });
});
