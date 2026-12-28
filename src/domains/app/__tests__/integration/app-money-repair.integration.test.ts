import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

const REPAIRS = [
  '20261228133200_patient_offerings_validity_days.sql',
  '20261228133300_repair_undone_and_moved_money.sql',
];

/**
 * The records the lane-one bugs left wrong before their fix (iteration
 * fix-lane-one-edge-cases-2026-12-28-vyuz, LO30): each is damaged here as the old code damaged it,
 * the two repair migrations run, and the API reads it right — a re-run then changes nothing.
 */
describe('App — repair of records saved before the money fixes (fix-lane-one-edge-cases)', () => {
  const S = String(Date.now());
  const digits = `6${S.slice(-7)}`;
  const MONEY = '[.data.paid_amount, .data.due_amount] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let yesterday = '';
  let day = '';
  let people = 0;

  /** Runs both repairs, each in its own transaction, as the runner does. */
  async function repair(): Promise<void> {
    for (const file of REPAIRS) {
      const contents = await readFile(resolve(process.cwd(), 'migrations', file), 'utf8');
      const statements = contents
        .split(/\n--> statement-breakpoint\s*\n?/g)
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0);
      await withOperatorTransaction(async (transaction) => {
        // As a deploy runs them: a role row-level security applies to
        await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
        for (const statement of statements) await transaction.unsafe(statement);
      });
    }
  }

  /** An audit row of a change made through the API, as the drain worker files it. */
  async function audited(action: string, metadata: Record<string, unknown>): Promise<void> {
    await operatorQuery`
      INSERT INTO audit.logs (public_id, organization_id, action, resource_type, metadata, created_at)
      SELECT ${generatePublicId('auditLog')}, id, ${action}, 'test', ${JSON.stringify(metadata)}::text::jsonb, clock_timestamp()
      FROM tenancy.organizations WHERE public_id = ${fixture.organization.publicId}`;
  }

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

  async function offering(name: string, body: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category: 'treatment',
      price: 2000,
      gst_percent: 0,
      ...body,
    });
    return flow.last('.data.id');
  }

  async function bill(contact: string, offeringId: string, quantity = 1): Promise<string> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ offering_id: offeringId, quantity }],
    });
    return flow.last('.data.id');
  }

  async function pay(body: Record<string, unknown>, amount: number): Promise<string> {
    await flow.expect(200, `pay ${amount}`, 'POST', '/app/payments', {
      branch_id: branch,
      splits: [{ mode: 'cash', amount }],
      ...body,
    });
    return flow.last('.data.id');
  }

  /** Undoes a payment of yesterday: its day is closed for it, then open again. */
  async function undo(payment: string): Promise<string> {
    if (day === '') {
      await flow.expect(200, 'open yesterday', 'POST', '/app/day-closes', {
        branch_id: branch,
        close_date: yesterday,
      });
      day = flow.last('.data.id');
    }
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${day}`);
    await flow.expect(200, 'close it', 'POST', `/app/day-closes/${day}/close`, {
      counted_cash: Math.max(0, Number(flow.last('.data.expected_cash'))),
      difference_reason: 'Test',
    });
    await flow.expect(200, 'undo it', 'POST', `/app/payments/${payment}/reverse`, { reason: 'x' });
    const reversal = flow.last('.data.id');
    await flow.expect(200, 'reopen', 'POST', `/app/day-closes/${day}/reopen`, { reason: 'x' });
    return reversal;
  }

  async function expectMoney(label: string, invoice: string, want: string): Promise<void> {
    await flow.expect(200, label, 'GET', `/app/invoices/${invoice}`);
    flow.expectValue(label, MONEY, want);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    yesterday = calendarDay(fixture, -1);
  });

  afterAll(async () => {
    await app.close();
  });

  it('bug 1: a bill whose undone payment was deleted, or changed, is right again', async () => {
    const asha = await patient('Asha');
    const facial = await offering('Facial');
    const at = `${yesterday}T06:00:00.000Z`;
    const receiptOf = (invoice: string) => ({
      kind: 'receipt',
      contact_id: asha.contact,
      invoice_id: invoice,
    });
    const deletedOn = await bill(asha.contact, facial);
    const cash = await pay({ ...receiptOf(deletedOn), paid_at: at }, 1000);
    const orphan = await undo(cash);
    await pay(receiptOf(deletedOn), 1000);
    const changedOn = await bill(asha.contact, facial);
    const changed = await pay({ ...receiptOf(changedOn), paid_at: at }, 1000);
    await undo(changed);
    const rent = await pay(
      { kind: 'expense', expense_category: 'rent', payee_name: 'Landlord', paid_at: at },
      500,
    );
    const rentOrphan = await undo(rent);
    // As the old delete and change left them
    await operatorQuery`UPDATE app.payments SET deleted_at = now(), delete_reason = 'mistake' WHERE public_id IN (${cash}, ${rent})`;
    await operatorQuery`UPDATE app.invoices SET paid_amount = 0 WHERE public_id = ${deletedOn}`;
    await operatorQuery`UPDATE app.payments SET amount = 1500, cash_amount = 1500 WHERE public_id = ${changed}`;
    await operatorQuery`UPDATE app.invoices SET paid_amount = 500 WHERE public_id = ${changedOn}`;

    await repair();

    await expectMoney('Asha paid ₹1,000', deletedOn, '1000,1000');
    await expectMoney('the changed one was undone', changedOn, '0,2000');
    await flow.expect(
      404,
      'the undo entry went with its payment',
      'GET',
      `/app/payments/${orphan}`,
    );
    await flow.expect(404, 'no cash from nowhere', 'GET', `/app/payments/${rentOrphan}`);
  });

  it('bug 1: on a counted day the entries stay, and only the bill is corrected', async () => {
    const asha = await patient('Asha');
    const invoice = await bill(asha.contact, await offering('Counted'));
    const receipt = { kind: 'receipt', contact_id: asha.contact, invoice_id: invoice };
    const cash = await pay({ ...receipt, paid_at: `${yesterday}T06:00:00.000Z` }, 1000);
    const orphan = await undo(cash);
    await pay(receipt, 700);
    await operatorQuery`UPDATE app.payments SET deleted_at = now(), delete_reason = 'mistake' WHERE public_id = ${cash}`;
    await operatorQuery`UPDATE app.payments SET paid_at = ${`${yesterday}T07:00:00.000Z`} WHERE public_id = ${orphan}`;
    await operatorQuery`UPDATE app.invoices SET paid_amount = 0 WHERE public_id = ${invoice}`;
    await operatorQuery`UPDATE app.day_closes SET status = 'closed', closed_at = now(), expected_cash = 0, counted_cash = 0, close_kind = 'manual' WHERE public_id = ${day}`;

    await repair();

    await expectMoney('the bill is right', invoice, '700,1300');
    await flow.expect(200, 'the counted entry stays', 'GET', `/app/payments/${orphan}`);
    await flow.expect(200, 'reopen', 'POST', `/app/day-closes/${day}/reopen`, { reason: 'x' });
  });

  it('bug 10: another patient’s payment and plan row leave a moved bill; a refunded bill stays put', async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const facial = await offering('Moved');
    const suggestions = `/app/patients/${riya.file}/offering-suggestions`;
    await flow.expect(200, 'plan it', 'POST', suggestions, { offering_id: facial });
    const row = flow.last('.data.id');
    const moved = await bill(riya.contact, facial);
    const paid = await pay({ kind: 'receipt', contact_id: riya.contact, invoice_id: moved }, 2000);
    const refunded = await bill(riya.contact, facial, 2);
    await pay({ kind: 'receipt', contact_id: riya.contact, invoice_id: refunded }, 500);
    await flow.expect(200, 'refund it', 'POST', `/app/invoices/${refunded}/credit-notes`, {
      amount: 500,
      reason: 'Not done',
      splits: [{ mode: 'cash', amount: 500 }],
    });
    // As the old move left them
    await operatorQuery`UPDATE app.invoices SET contact_id = (SELECT id FROM app.contacts WHERE public_id = ${kiran.contact}) WHERE public_id IN (${moved}, ${refunded})`;
    await operatorQuery`UPDATE app.patient_offerings SET patient_id = (SELECT id FROM app.patients WHERE public_id = ${kiran.file}) WHERE patient_id = (SELECT id FROM app.patients WHERE public_id = ${riya.file})`;

    await repair();

    await flow.expect(200, 'the bill moved after a refund', 'GET', `/app/invoices/${refunded}`);
    flow.expectValue('stays with Kiran', '.data.contact.id', kiran.contact);
    await expectMoney('Kiran owes the moved bill', moved, '0,2000');
    flow.expectValue(
      "it names no row of Riya's",
      '.data.items[0].patient_offering_suggestion_id | tostring',
      'null',
    );
    await flow.expect(200, "Riya's plan row", 'GET', `${suggestions}/${row}`);
    flow.expectValue('open again', '.data.status', 'planned');
    await flow.expect(200, "Riya's payment", 'GET', `/app/payments/${paid}`);
    flow.expectValue('hers, on no bill', '.data.invoice_id | tostring', 'null');
  });

  it('bug 10: a payment by credit stays on a moved bill, and one whose undo is live too', async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const facial = await offering('By credit');
    await flow.expect(200, 'the clinic owes her 300', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 300,
      reason: 'Advance',
      contact_id: riya.contact,
    });
    const credit = flow.last('.data.id');
    const byCredit = await bill(riya.contact, facial);
    await flow.expect(200, 'used', 'POST', `/app/pending-credits/${credit}/settle`, {
      amount: 300,
      method: 'use_on_bill',
      invoice_id: byCredit,
    });
    const undoneOn = await bill(riya.contact, facial);
    const cash = await pay(
      {
        kind: 'receipt',
        contact_id: riya.contact,
        invoice_id: undoneOn,
        paid_at: `${yesterday}T06:00:00.000Z`,
      },
      1000,
    );
    await undo(cash);
    await operatorQuery`UPDATE app.payments SET deleted_at = now(), delete_reason = 'mistake' WHERE public_id = ${cash}`;
    await operatorQuery`UPDATE app.payments SET paid_at = ${`${yesterday}T07:00:00.000Z`} WHERE reverses_payment_id = (SELECT id FROM app.payments WHERE public_id = ${cash})`;
    await operatorQuery`UPDATE app.invoices SET contact_id = (SELECT id FROM app.contacts WHERE public_id = ${kiran.contact}) WHERE public_id IN (${byCredit}, ${undoneOn})`;

    await repair();

    await expectMoney('the credit still pays it', byCredit, '300,1700');
    await flow.expect(200, 'the credit', 'GET', `/app/pending-credits/${credit}`);
    flow.expectValue('used', '.data.status', 'used');
    await expectMoney("none of Riya's cash on Kiran's bill", undoneOn, '0,2000');
  });

  it('bug 10: a payment stays on a moved bill once part of it was refunded there', async () => {
    const riya = await patient('Riya');
    const kiran = await patient('Kiran');
    const moved = await bill(kiran.contact, await offering('Part refunded'));
    await pay({ kind: 'receipt', contact_id: kiran.contact, invoice_id: moved }, 1000);
    await flow.expect(200, 'part of it back', 'POST', `/app/invoices/${moved}/credit-notes`, {
      amount: 400,
      reason: 'Not done',
      splits: [{ mode: 'cash', amount: 400 }],
    });
    // The receipt is Riya's, restored by the old code after the bill moved to Kiran
    await operatorQuery`UPDATE app.payments SET contact_id = (SELECT id FROM app.contacts WHERE public_id = ${riya.contact}) WHERE kind = 'receipt' AND invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${moved})`;
    await flow.expect(200, 'before', 'GET', `/app/invoices/${moved}`);
    const before = flow.last(MONEY);
    await repair();
    await expectMoney('unchanged', moved, before);
    const [row] = await operatorQuery<{ linked: number }[]>`
      SELECT count(*)::int AS linked FROM app.payments p JOIN app.invoices i ON i.id = p.invoice_id
      WHERE i.public_id = ${moved} AND p.kind = 'receipt'`;
    expect(row?.linked).toBe(1);
  });

  it('bug 1: a payment moved to another bill after its undo counts on neither', async () => {
    const asha = await patient('Asha');
    const facial = await offering('Moved payment');
    const [first, second] = [await bill(asha.contact, facial), await bill(asha.contact, facial)];
    const cash = await pay(
      {
        kind: 'receipt',
        contact_id: asha.contact,
        invoice_id: first,
        paid_at: `${yesterday}T06:00:00.000Z`,
      },
      1000,
    );
    await undo(cash);
    await operatorQuery`UPDATE app.payments SET invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${second}) WHERE public_id = ${cash}`;
    await operatorQuery`UPDATE app.invoices SET paid_amount = 1000 WHERE public_id = ${second}`;
    await repair();
    await expectMoney('the first', first, '0,2000');
    await expectMoney('the second', second, '0,2000');
  });

  it('bugs 3 and 9: a lost package comes back, and a left-behind end date follows its bill', async () => {
    const nisha = await patient('Nisha');
    const pack = { category: 'package', sessions: 5, validity_days: 30 };
    const old = await offering('Old pack', pack);
    const lost = await bill(nisha.contact, old, 2);
    const never = await offering('Never a pack', pack);
    const without = await bill(nisha.contact, never);
    await operatorQuery`DELETE FROM app.patient_offerings WHERE invoice_item_id IN (SELECT i.id FROM app.invoice_items i JOIN app.invoices v ON v.id = i.invoice_id WHERE v.public_id IN (${lost}, ${without}))`;
    for (const gone of [old, never]) {
      await flow.expect(204, 'its service goes', 'DELETE', `/app/offerings/${gone}?reason=mistake`);
      await audited('app.offering.delete', { offering_public_id: gone });
    }
    const discount = { changed_fields: ['overall_discount'] };
    await audited('app.invoice.update', { invoice_public_id: lost, ...discount });

    const ends = async (name: string): Promise<{ bill: string; service: string; id: string }> => {
      const service = await offering(name, pack);
      const billed = await bill(nisha.contact, service);
      const [row] = await operatorQuery<{ id: string }[]>`
        UPDATE app.patient_offerings SET valid_until = current_date - 3, validity_days = NULL
        WHERE offering_id = (SELECT id FROM app.offerings WHERE public_id = ${service})
        RETURNING public_id AS id`;
      const moved = { changed_fields: ['invoice_date'] };
      await audited('app.invoice.update', { invoice_public_id: billed, ...moved });
      return { bill: billed, service, id: row!.id };
    };
    const left = await ends('Left behind');
    const byHand = await ends('By hand');
    const hand = { changed_fields: ['valid_until'] };
    await audited('app.patient_offering.update', {
      patient_offering_public_id: byHand.id,
      ...hand,
    });
    const changed = await ends('Changed service');
    const validity = { changed_fields: ['validity_days'] };
    await audited('app.offering.update', { offering_public_id: changed.service, ...validity });

    await repair();

    await flow.expect(200, 'her packages', 'GET', `/app/patients/${nisha.file}/offerings`);
    const read = (service: string, field: string) =>
      `[.data[] | select(.offering_id == "${service}") | .${field} | tostring] | join(",")`;
    flow.expectValue('ten sessions back', read(old, 'sessions_total'), '10');
    flow.expectValue('none used', read(old, 'sessions_used'), '0');
    flow.expectValue('no proof, no package', read(never, 'id'), '');
    flow.expectValue('its bill date + 30', read(left.service, 'status'), 'active');
    flow.expectValue('set by hand: stays', read(byHand.service, 'status'), 'expired');
    flow.expectValue('service changed: stays', read(changed.service, 'status'), 'expired');
  });

  it('bug 8: money the clinic got back reads "got back"', async () => {
    const asha = await patient('Asha');
    await flow.expect(200, 'she owes 500', 'POST', '/app/pending-credits', {
      direction: 'take',
      amount: 500,
      reason: 'Balance',
      contact_id: asha.contact,
    });
    const credit = `/app/pending-credits/${flow.last('.data.id')}`;
    await flow.expect(200, 'she pays', 'POST', `${credit}/settle`, {
      amount: 500,
      method: 'money',
      branch_id: branch,
      splits: [{ mode: 'cash', amount: 500 }],
    });
    await operatorQuery`UPDATE app.pending_credits SET status = 'given_back' WHERE public_id = ${credit.split('/').at(-1)!}`;
    await repair();
    await flow.expect(200, 'the credit', 'GET', credit);
    flow.expectValue('received', '.data.status', 'got_back');
  });

  it('bug 62: a deleted vendor who is owed money comes back, under another name when it is taken', async () => {
    const purchaseOf = async (name: string): Promise<{ vendor: string; purchase: string }> => {
      await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name });
      const vendor = flow.last('.data.id');
      await flow.expect(200, 'a purchase', 'POST', '/app/stock-purchases', {
        stock_vendor_id: vendor,
        items: [{ new_item: { name: `Item ${name}`, unit: 'roll' }, quantity: 1, rate: 250 }],
      });
      return { vendor, purchase: flow.last('.data.id') };
    };
    const mehta = await purchaseOf(`Mehta ${S}`);
    const shah = await purchaseOf(`Shah ${S}`);
    await operatorQuery`UPDATE app.stock_vendors SET deleted_at = now(), delete_reason = 'mistake' WHERE public_id IN (${mehta.vendor}, ${shah.vendor})`;
    await flow.expect(200, 'Shah added again', 'POST', '/app/stock-vendors', { name: `SHAH ${S}` });
    const again = flow.last('.data.id');

    await repair();

    await flow.expect(200, 'Mehta is back', 'GET', `/app/stock-vendors/${mehta.vendor}`);
    flow.expectValue('owed 250', '.data.payable', 250);
    await flow.expect(200, 'the new Shah', 'GET', `/app/stock-vendors/${again}`);
    flow.expectValue('owed nothing: maybe another company', '.data.payable', 0);
    await flow.expect(200, 'the old Shah', 'GET', `/app/stock-vendors/${shah.vendor}`);
    flow.expectValue('owed the old purchase', '.data.payable', 250);
    flow.expectValue(
      'told apart by name',
      '.data.name',
      `Shah ${S} (old ${shah.vendor.slice(-4).toUpperCase()})`,
    );
  });

  it('bug 27: a two-digit birth year gets its century', async () => {
    const [young, old] = [await patient('Young'), await patient('Old')];
    await operatorQuery`UPDATE app.contacts SET date_of_birth = '0012-05-10' WHERE public_id = ${young.contact}`;
    await operatorQuery`UPDATE app.contacts SET date_of_birth = '0085-05-10' WHERE public_id = ${old.contact}`;
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Dated ${S}` });
    await flow.expect(200, 'a purchase', 'POST', '/app/stock-purchases', {
      stock_vendor_id: flow.last('.data.id'),
      items: [{ new_item: { name: `Dated ${S}`, unit: 'roll' }, quantity: 1, rate: 10 }],
    });
    const purchase = `/app/stock-purchases/${flow.last('.data.id')}`;
    await operatorQuery`UPDATE app.stock_purchases SET purchase_date = '0026-02-03' WHERE public_id = ${purchase.split('/').at(-1)!}`;
    await repair();
    for (const [who, want] of [
      [young, '2012-05-10'],
      [old, '1985-05-10'],
    ] as const) {
      await flow.expect(200, want, 'GET', `/app/contacts/${who.contact}`);
      flow.expectValue(want, '.data.date_of_birth', want);
    }
    await flow.expect(200, 'the purchase', 'GET', purchase);
    flow.expectValue('this century', '.data.purchase_date', '2026-02-03');
    const [found] = await operatorQuery<{ phones: number }[]>`
      SELECT count(*)::int AS phones FROM app.contacts c JOIN app.contact_phones p ON p.contact_id = c.id
      WHERE c.public_id IN (${young.contact}, ${old.contact}) AND c.search_text LIKE '%' || right(p.phone, 10) || '%'`;
    expect(found?.phones, 'both still found by phone').toBe(2);
  });

  it('a re-run changes nothing', async () => {
    const stamps = async (): Promise<string> => {
      const rows = await operatorQuery<{ stamp: string }[]>`
        SELECT concat_ws('|',
          (SELECT max(updated_at) FROM app.payments), (SELECT max(updated_at) FROM app.invoices),
          (SELECT max(updated_at) FROM app.invoice_items), (SELECT max(updated_at) FROM app.contacts),
          (SELECT max(updated_at) FROM app.pending_credits), (SELECT max(updated_at) FROM app.stock_vendors),
          (SELECT max(updated_at) FROM app.stock_purchases), (SELECT max(updated_at) FROM app.suppliers),
          (SELECT max(updated_at) FROM app.patient_offerings), (SELECT count(*) FROM app.patient_offerings),
          (SELECT max(updated_at) FROM app.patient_offering_suggestions)) AS stamp`;
      return rows[0]!.stamp;
    };
    const before = await stamps();
    await repair();
    expect(await stamps()).toBe(before);
  });
});
