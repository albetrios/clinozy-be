import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * WC-9 against a credit used on a bill (iteration 18, bug #210): a pending credit used on a bill is
 * saved as a `receipt` paid by the credit — no money moved, so its message says the credit was
 * used, never "we have received". Money paid on the same bill keeps its receipt. One message per
 * payment over repeated and overlapping runs, none for a reversed one, and a message already
 * queued stays as it was.
 */
describe('Task rules — the receipt of a credit used on a bill (WC-9, #210)', () => {
  const S = String(Date.now());
  const lastName = `c${S}`;
  const digits = `5${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let consult = '';
  let contactSuffix = 10;

  let tara = '';
  let invoiceNumber = '';
  let cashReceipt = '';
  let creditReceipt = '';

  /** One run of the task rules for the fixture organization, now. */
  function runTaskRules() {
    const organizationPublicId = fixture.organization.publicId;
    return runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** A contact of this run with a patient file at Vesu (a clinic bill needs one). */
  async function patient(firstName: string): Promise<string> {
    contactSuffix += 1;
    flow.as('owner');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: lastName,
      phones: [{ phone: `+91${digits}${contactSuffix}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `${firstName}'s file`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    return contact;
  }

  /** A ₹1,000 bill for the contact; answers its id and number. */
  async function bill(contact: string): Promise<{ id: string; number: string }> {
    flow.as('owner');
    await flow.expect(200, 'a ₹1,000 bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      invoice_date: calendarDay(fixture, 0),
      items: [{ offering_id: consult, quantity: 2 }],
    });
    flow.expectValue('₹1,000 due', '.data.due_amount', 1000);
    return { id: flow.last('.data.id'), number: flow.last('.data.invoice_number') };
  }

  /** A ₹500 credit given to the contact, used on the bill; answers the credit's receipt. */
  async function useCredit(contact: string, invoice: string): Promise<string> {
    flow.as('owner');
    await flow.expect(200, 'owe the patient ₹500', 'POST', '/app/pending-credits', {
      direction: 'give',
      amount: 500,
      reason: 'Advance to return',
      contact_id: contact,
    });
    const credit = flow.last('.data.id');
    await flow.expect(
      200,
      'use it on the next bill',
      'POST',
      `/app/pending-credits/${credit}/settle`,
      { amount: 500, method: 'use_on_bill', invoice_id: invoice },
    );
    flow.expectValue('used up', '.data.status', 'used');
    return flow.last('.data.payment_ids[0]');
  }

  /** The app's receipt messages (WC-9) of a payment, oldest first. */
  function receiptMessages(payment: string) {
    return operatorQuery<{ body: string; delivery_status: string }[]>`
      SELECT activity.body, activity.delivery_status FROM app.contact_activities activity
      JOIN app.payments payment ON payment.id = activity.payment_id
      WHERE payment.public_id = ${payment} AND activity.automation_kind = 'payment_receipt'
      ORDER BY activity.id
    `;
  }

  /** The payment's `system` entry on the person's Activity (B7). */
  function activityLines(payment: string) {
    return operatorQuery<{ body: string }[]>`
      SELECT activity.body FROM app.contact_activities activity
      JOIN app.payments payment ON payment.id = activity.payment_id
      WHERE payment.public_id = ${payment} AND activity.type = 'system'
      ORDER BY activity.id
    `;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'offering Consult', 'POST', '/app/offerings', {
      name: `Receipt consult ${S}`,
      category: 'consultation',
      price: 500,
    });
    consult = flow.last('.data.id');

    tara = await patient('Tara');
    const taraBill = await bill(tara);
    invoiceNumber = taraBill.number;
    await flow.expect(200, 'Tara pays ₹500 in cash', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount: 500 }],
      contact_id: tara,
      invoice_id: taraBill.id,
    });
    cashReceipt = flow.last('.data.id');
    creditReceipt = await useCredit(tara, taraBill.id);
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${taraBill.id}`);
    flow.expectValue('paid in full', '.data.due_amount', 0);
  });

  afterAll(async () => {
    await app.close();
  });

  it('cash ₹500 + credit ₹500 on one bill: one receipt for the money, one "credit used" for the credit', async () => {
    const runs = await Promise.all([runTaskRules(), runTaskRules()]);
    expect(
      runs.map((counts) => counts.messageCount).sort(),
      'two runs at once: one queued both, the other found them queued',
    ).toEqual([0, 2]);

    const cash = await receiptMessages(cashReceipt);
    expect(cash.map((message) => message.body)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Hi Tara, we have received ₹500\\.00 for invoice ${invoiceNumber.replaceAll('/', '\\/')} on .+\\. Thank you!$`,
        ),
      ),
    ]);
    const credit = await receiptMessages(creditReceipt);
    expect(credit).toHaveLength(1);
    expect(credit[0]?.body).toMatch(
      /^Hi Tara, your credit of ₹500\.00 was used for invoice .+ on .+\. Thank you!$/,
    );
    expect(credit[0]?.body).toContain(`invoice ${invoiceNumber} on `);
    expect(credit[0]?.body, 'no money was received').not.toContain('we have received');
    expect(credit[0]?.delivery_status).toBe('queued');
  });

  it('the Activity line of the used credit says so — not "Payment received"', async () => {
    expect((await activityLines(creditReceipt)).map((line) => line.body)).toEqual([
      'Credit used: ₹500.00',
    ]);
    expect((await activityLines(cashReceipt)).map((line) => line.body)).toEqual([
      'Payment received: ₹500.00',
    ]);
  });

  it('a retry queues nothing again, and nothing rewrites a message already queued', async () => {
    const before = 'Hi Tara, we have received ₹500.00 for an old invoice on 1 Oct. Thank you!';
    await operatorQuery`
      UPDATE app.contact_activities activity SET body = ${before}
      FROM app.payments payment
      WHERE payment.id = activity.payment_id AND payment.public_id = ${creditReceipt}
        AND activity.automation_kind = 'payment_receipt'
    `;
    const counts = await runTaskRules();
    expect(counts.messageCount, 'the retry queues nothing').toBe(0);
    expect((await receiptMessages(creditReceipt)).map((message) => message.body)).toEqual([before]);
    expect(await receiptMessages(cashReceipt)).toHaveLength(1);
  });

  it('a reversed credit use gets no message', async () => {
    const uma = await patient('Uma');
    const umaBill = await bill(uma);
    const umaCredit = await useCredit(uma, umaBill.id);
    // Its day closed (a payment is reversed only on a closed day, B21): yesterday, at Vesu.
    const yesterday = calendarDay(fixture, -1);
    await operatorQuery`
      UPDATE app.payments SET paid_at = paid_at - interval '1 day' WHERE public_id = ${umaCredit}
    `;
    flow.as('owner');
    await flow.expect(200, 'open yesterday', 'POST', '/app/day-closes', {
      branch_id: vesu,
      close_date: yesterday,
    });
    const day = flow.last('.data.id');
    await flow.expect(200, "yesterday's figures", 'GET', `/app/day-closes/${day}`);
    const expectedCash = Number(flow.last('.data.expected_cash'));
    await flow.expect(200, 'close yesterday', 'POST', `/app/day-closes/${day}/close`, {
      counted_cash: expectedCash,
    });
    await flow.expect(200, 'reverse the credit use', 'POST', `/app/payments/${umaCredit}/reverse`, {
      reason: 'Wrong bill',
    });

    await runTaskRules();
    expect(await receiptMessages(umaCredit)).toHaveLength(0);
    const umaMessages = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.contact_activities activity
      JOIN app.contacts contact ON contact.id = activity.contact_id
      WHERE contact.public_id = ${uma} AND activity.automation_kind = 'payment_receipt'
    `;
    expect(umaMessages[0]?.count, 'nor does its reversal').toBe(0);
  });
});
