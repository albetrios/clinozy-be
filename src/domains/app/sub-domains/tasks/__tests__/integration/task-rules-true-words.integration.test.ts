import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorPool, operatorQuery } from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import {
  runTaskRulesJob,
  type TaskRulesRunCounts,
} from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { TASK_DONE_BY_CLINOZY } from '@/domains/app/sub-domains/tasks/tasks.constants.js';

/** The fifteen rules, in the Rules popover's order. */
const RULES = [
  'reply',
  'failed_message',
  'follow_up',
  'claim',
  'confirm',
  'arrive',
  'rebook',
  'feedback',
  'aftercare',
  'call_back',
  'next_visit',
  'gone_quiet',
  'payment_due',
  'settle_by',
  'medical_rep_visit',
] as const;

/** A task as the checks read it. */
interface TaskWords {
  public_id: string;
  status: string;
  title: string;
  why: string | null;
  snoozed_until: string | null;
  owner_role: string | null;
  due_at: string;
  result_text: string | null;
}

/**
 * Iteration 16 of the bug list (fix-tasks-and-reminders): the task rules say what is true.
 * Bug 125 — an open payment or credit task takes the amount still owed at each run; bug 134 — one
 * `payment_due` task and reminder per debt of a bill, whatever is paid or edited meanwhile (two
 * payments at the same moment and a retried run included); bug 132 — only a follow-up date still
 * to come keeps "Book the next visit" away; bug 133 — only a booking from today on keeps a lapsed
 * patient off re-targeting.
 */
describe('Task rules — true words, one reminder per bill, the right patients (bugs 125, 132, 133, 134)', () => {
  const S = String(Date.now());
  const T = `w${S}`;
  const digits = `7${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let consult = '';
  let contactSuffix = 10;
  let visitCount = 0;

  /** One run of the task rules for the fixture organization, now. */
  async function runTaskRules(): Promise<TaskRulesRunCounts> {
    const organizationPublicId = fixture.organization.publicId;
    return runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** Every rule on; `automatic` ones set to "Let the app handle". */
  async function setRules(automatic: readonly string[] = []): Promise<void> {
    flow.as('owner');
    await flow.expect(200, 'the rules', 'PUT', '/app/task-rule-settings', {
      rules: RULES.map((rule_key) => ({
        rule_key,
        is_on: true,
        is_automatic: automatic.includes(rule_key),
      })),
    });
  }

  /** A contact of this run with a patient file at Vesu; answers the contact id. */
  async function patient(firstName: string, extra: Record<string, unknown> = {}): Promise<string> {
    contactSuffix += 1;
    flow.as('owner');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: T,
      phones: [{ phone: `+91${digits}${contactSuffix}`, is_primary: true }],
      ...extra,
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `${firstName}'s file`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    return contact;
  }

  /** An unpaid bill of `quantity` consults (₹500 each) for the contact, dated two days ago. */
  async function unpaidBill(contact: string, quantity = 1): Promise<string> {
    flow.as('owner');
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      invoice_date: calendarDay(fixture, -2),
      items: [{ offering_id: consult, quantity }],
    });
    return flow.last('.data.id');
  }

  /** A receipt of `amount` in cash on the bill. */
  function payment(contact: string, invoice: string, amount: number) {
    return {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      invoice_id: invoice,
      splits: [{ mode: 'cash', amount }],
    };
  }

  /** The rule's tasks of a record (`column` = its link: invoice, pending credit or contact), oldest first. */
  async function tasksOf(rule: string, column: string, publicId: string): Promise<TaskWords[]> {
    return operatorQuery<TaskWords[]>`
      SELECT task.public_id, task.status, task.title, task.why, task.owner_role,
        task.snoozed_until::text AS snoozed_until, task.due_at::text AS due_at, task.result_text
      FROM app.tasks task
      WHERE task.rule_key = ${rule} AND task.deleted_at IS NULL
        AND CASE ${column}
          WHEN 'invoice_id' THEN task.invoice_id = (SELECT id FROM app.invoices WHERE public_id = ${publicId})
          WHEN 'pending_credit_id' THEN task.pending_credit_id = (SELECT id FROM app.pending_credits WHERE public_id = ${publicId})
          ELSE task.contact_id = (SELECT id FROM app.contacts WHERE public_id = ${publicId}) END
      ORDER BY task.id
    `;
  }

  /** How many payment reminders the person's stream holds. */
  async function reminders(contact: string): Promise<number> {
    const [row] = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.contact_activities activity
      JOIN app.contacts contact ON contact.id = activity.contact_id
      WHERE contact.public_id = ${contact} AND activity.body LIKE '%is still due%'
    `;
    return row?.count ?? 0;
  }

  /** A completed visit `daysAgo` days back (written directly — nothing books the past). */
  async function visitDaysAgo(
    contact: string,
    daysAgo: number,
    status = 'completed',
  ): Promise<void> {
    const date = calendarDay(fixture, -daysAgo);
    const done = status === 'completed';
    visitCount += 1;
    const start = `${String(7 + Math.floor(visitCount / 2)).padStart(2, '0')}:${visitCount % 2 === 0 ? '00' : '30'}`;
    await operatorQuery`
      INSERT INTO app.appointments (public_id, organization_id, contact_id, branch_id,
        doctor_membership_id, appointment_date, start_time, duration_minutes, service_label, status,
        checked_in_at, completed_at)
      SELECT ${generatePublicId('appointment')}, contact.organization_id, contact.id, ${fixture.branchIds.vesu},
        ${fixture.members.doctor.membershipId}, ${date}::date, ${start}::time, 30,
        'Consultation', ${status},
        CASE WHEN ${done} THEN now() - make_interval(days => ${daysAgo}) END,
        CASE WHEN ${done} THEN now() - make_interval(days => ${daysAgo}) END
      FROM app.contacts contact WHERE contact.public_id = ${contact}
    `;
  }

  /** Sets the patient's follow-up date `days` from now (negative: in the past; null: none). */
  async function followUp(contact: string, days: number | null): Promise<void> {
    await operatorQuery`
      UPDATE app.patients SET follow_up_at =
        now() + make_interval(secs => ${days === null ? null : days * 86_400}::float8)
      WHERE contact_id = (SELECT id FROM app.contacts WHERE public_id = ${contact})
    `;
  }

  /** The person's re-target leads. */
  async function retargetLeads(contact: string): Promise<number> {
    const [row] = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.leads lead
      JOIN app.contacts contact ON contact.id = lead.contact_id
      WHERE contact.public_id = ${contact} AND lead.kind = 'retarget'
    `;
    return row?.count ?? 0;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    await flow.expect(200, 'offering Consult', 'POST', '/app/offerings', {
      name: `Words consult ${T}`,
      category: 'consultation',
      price: 500,
    });
    consult = flow.last('.data.id');
  });

  beforeEach(async () => {
    await setRules();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('bug 125 — the open task says what is still owed', () => {
    it('a part payment rewrites the open task; the rest closes it and it keeps its words', async () => {
      const meera = await patient('Meera');
      const bill = await unpaidBill(meera, 2);
      await runTaskRules();
      const [opened] = await tasksOf('payment_due', 'invoice_id', bill);
      expect(opened?.why).toBe('₹1000.00 due from Meera');

      flow.as('owner');
      await flow.expect(200, 'Meera pays 700', 'POST', '/app/payments', payment(meera, bill, 700));
      await runTaskRules();
      const afterPart = await tasksOf('payment_due', 'invoice_id', bill);
      expect(afterPart, 'still one task, the same one').toHaveLength(1);
      expect(afterPart[0]).toMatchObject({
        public_id: opened?.public_id,
        status: 'open',
        why: '₹300.00 due from Meera',
        due_at: opened?.due_at,
      });
      await flow.expect(200, 'the bill', 'GET', `/app/invoices/${bill}`);
      flow.expectValue('the bill says the same amount', '.data.due_amount', 300);

      await runTaskRules();
      expect(
        (await tasksOf('payment_due', 'invoice_id', bill))[0]?.why,
        'a second run: the same',
      ).toBe('₹300.00 due from Meera');

      await flow.expect(
        200,
        'Meera pays the rest',
        'POST',
        '/app/payments',
        payment(meera, bill, 300),
      );
      await runTaskRules();
      const closed = await tasksOf('payment_due', 'invoice_id', bill);
      expect(closed).toHaveLength(1);
      expect(closed[0]).toMatchObject({
        status: 'done',
        result_text: TASK_DONE_BY_CLINOZY,
        why: '₹300.00 due from Meera',
      });
    });

    it('a snoozed task keeps its snooze and owner queue while its words follow the bill', async () => {
      const anu = await patient('Anu');
      const bill = await unpaidBill(anu, 2);
      await runTaskRules();
      const [opened] = await tasksOf('payment_due', 'invoice_id', bill);
      const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
      flow.as('owner');
      await flow.expect(200, 'snooze it', 'POST', `/app/tasks/${opened?.public_id}/snooze`, {
        snoozed_until: until,
        snooze_label: 'Later',
      });
      const [snoozed] = await tasksOf('payment_due', 'invoice_id', bill);
      await flow.expect(200, 'Anu pays 400', 'POST', '/app/payments', payment(anu, bill, 400));
      await runTaskRules();
      const [after] = await tasksOf('payment_due', 'invoice_id', bill);
      expect(after).toMatchObject({
        public_id: opened?.public_id,
        status: 'snoozed',
        snoozed_until: snoozed?.snoozed_until,
        owner_role: snoozed?.owner_role,
        why: '₹600.00 due from Anu',
      });
    });

    it('an open task written before the fix (old words) is corrected by the next run', async () => {
      const ravi = await patient('Ravi');
      const bill = await unpaidBill(ravi, 2);
      await runTaskRules();
      const [opened] = await tasksOf('payment_due', 'invoice_id', bill);
      await operatorQuery`UPDATE app.tasks SET why = '₹4130.00 due from Ravi' WHERE public_id = ${opened?.public_id}`;
      await runTaskRules();
      expect((await tasksOf('payment_due', 'invoice_id', bill))[0]?.why).toBe(
        '₹1000.00 due from Ravi',
      );
    });

    it('a credit settled in part: the settle-by task says what is left', async () => {
      const kavya = await patient('Kavya');
      flow.as('owner');
      await flow.expect(200, 'Kavya owes 1000 back', 'POST', '/app/pending-credits', {
        direction: 'take',
        amount: 1000,
        reason: 'Advance lent',
        contact_id: kavya,
        settle_by: calendarDay(fixture, -1),
      });
      const credit = flow.last('.data.id');
      await runTaskRules();
      const [opened] = await tasksOf('settle_by', 'pending_credit_id', credit);
      expect(opened?.title).toBe('Get back ₹1000.00 from Kavya');
      await flow.expect(
        200,
        'Kavya gives 400 back',
        'POST',
        `/app/pending-credits/${credit}/settle`,
        {
          amount: 400,
          method: 'money',
          branch_id: vesu,
          splits: [{ mode: 'cash', amount: 400 }],
        },
      );
      await runTaskRules();
      const after = await tasksOf('settle_by', 'pending_credit_id', credit);
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        public_id: opened?.public_id,
        status: 'open',
        title: 'Get back ₹600.00 from Kavya',
      });
    });
  });

  describe('bug 134 — one reminder per bill', () => {
    it('a part payment and a remark edit send no new reminder; a second bill gets its own', async () => {
      await setRules(['payment_due']);
      const dev = await patient('Dev');
      const bill = await unpaidBill(dev, 2);
      await runTaskRules();
      expect(await reminders(dev), 'the first reminder').toBe(1);

      flow.as('owner');
      await flow.expect(200, 'Dev pays 300', 'POST', '/app/payments', payment(dev, bill, 300));
      await runTaskRules();
      expect(await reminders(dev), 'a part payment: no new reminder').toBe(1);

      await flow.expect(200, 'a remark', 'PATCH', `/app/invoices/${bill}`, {
        remark: 'Called him',
      });
      await runTaskRules();
      expect(await reminders(dev), 'an edit: no new reminder').toBe(1);
      expect(
        await tasksOf('payment_due', 'invoice_id', bill),
        'one task for the bill',
      ).toHaveLength(1);

      const second = await unpaidBill(dev, 1);
      await runTaskRules();
      expect(await reminders(dev), 'a second bill: its own reminder').toBe(2);
      expect(await tasksOf('payment_due', 'invoice_id', second)).toHaveLength(1);
    });

    it('two part payments saved at the same moment, then a run and a retried run: one task, one reminder', async () => {
      await setRules(['payment_due']);
      const isha = await patient('Isha');
      const bill = await unpaidBill(isha, 4);
      await runTaskRules();
      expect(await reminders(isha)).toBe(1);

      flow.as('owner');
      const saved = await Promise.all([
        flow.call('POST', '/app/payments', payment(isha, bill, 300)),
        flow.call('POST', '/app/payments', payment(isha, bill, 200)),
      ]);
      expect(
        saved.map((response) => response.status),
        'both saved',
      ).toEqual([200, 200]);
      await flow.expect(200, 'the bill', 'GET', `/app/invoices/${bill}`);
      flow.expectValue('both counted', '.data.due_amount', 1500);

      const runs = await Promise.all([runTaskRules(), runTaskRules()]);
      await runTaskRules();
      expect(runs.map((counts) => counts.handledCount)).toEqual([0, 0]);
      expect(await tasksOf('payment_due', 'invoice_id', bill), 'one task').toHaveLength(1);
      expect(await reminders(isha), 'one reminder').toBe(1);
    });

    it('a bill paid in full while its task was open, then due again, opens a fresh task', async () => {
      const lata = await patient('Lata');
      const bill = await unpaidBill(lata, 1);
      await runTaskRules();
      flow.as('owner');
      await flow.expect(200, 'Lata pays all', 'POST', '/app/payments', payment(lata, bill, 500));
      const paid = flow.last('.data.id');
      await runTaskRules();
      expect((await tasksOf('payment_due', 'invoice_id', bill))[0]?.status).toBe('done');
      await flow.expect(
        204,
        'the payment was a mistake',
        'DELETE',
        `/app/payments/${paid}?reason=mistake`,
      );
      await runTaskRules();
      const all = await tasksOf('payment_due', 'invoice_id', bill);
      expect(
        all.map((task) => task.status),
        'a fresh task for the new debt',
      ).toEqual(['done', 'open']);
    });
    it('the app handles it: paid in full, then the payment deleted — a fresh task and one more reminder', async () => {
      await setRules(['payment_due']);
      const ravi = await patient('Ravi');
      const bill = await unpaidBill(ravi, 1);
      await runTaskRules();
      expect(await reminders(ravi), 'the first reminder').toBe(1);
      flow.as('owner');
      await flow.expect(200, 'Ravi pays all', 'POST', '/app/payments', payment(ravi, bill, 500));
      const paid = flow.last('.data.id');
      await runTaskRules();
      expect(await reminders(ravi), 'paid: nothing sent').toBe(1);
      await flow.expect(
        204,
        'the payment was a mistake',
        'DELETE',
        `/app/payments/${paid}?reason=mistake`,
      );
      await runTaskRules();
      await runTaskRules();
      expect(await reminders(ravi), 'the new debt: one more reminder').toBe(2);
      expect(await tasksOf('payment_due', 'invoice_id', bill), 'a task per debt').toHaveLength(2);
    });

    it('a task a person closed, the bill paid in full, then due again — a fresh task', async () => {
      const sara = await patient('Sara');
      const bill = await unpaidBill(sara, 1);
      await runTaskRules();
      const [opened] = await tasksOf('payment_due', 'invoice_id', bill);
      flow.as('owner');
      await flow.expect(
        200,
        'closed by a person',
        'POST',
        `/app/tasks/${opened?.public_id}/resolve`,
        {
          outcome: 'done',
          result_text: 'Called, will pay',
        },
      );
      await flow.expect(200, 'Sara pays all', 'POST', '/app/payments', payment(sara, bill, 500));
      const paid = flow.last('.data.id');
      await runTaskRules();
      await flow.expect(
        204,
        'the payment was a mistake',
        'DELETE',
        `/app/payments/${paid}?reason=mistake`,
      );
      await runTaskRules();
      expect(
        (await tasksOf('payment_due', 'invoice_id', bill)).map((task) => task.status),
        'a fresh task for the new debt',
      ).toEqual(['done', 'open']);
    });

    it('the bill keeps the moment it was paid in full: a part payment leaves it empty, a full one sets it, a free bill starts paid', async () => {
      const paidInFullAt = async (bill: string) => {
        const [row] = await operatorQuery<{ paid_in_full_at: string | null }[]>`
          SELECT paid_in_full_at::text FROM app.invoices WHERE public_id = ${bill}
        `;
        return row?.paid_in_full_at ?? null;
      };
      const uma = await patient('Uma');
      const bill = await unpaidBill(uma, 2);
      expect(await paidInFullAt(bill), 'unpaid').toBeNull();
      flow.as('owner');
      await flow.expect(200, 'Uma pays 300', 'POST', '/app/payments', payment(uma, bill, 300));
      expect(await paidInFullAt(bill), 'a part payment').toBeNull();
      await flow.expect(200, 'Uma pays the rest', 'POST', '/app/payments', payment(uma, bill, 700));
      const first = await paidInFullAt(bill);
      expect(first, 'paid in full').not.toBeNull();
      await flow.expect(200, 'a remark', 'PATCH', `/app/invoices/${bill}`, { remark: 'Thanks' });
      expect(await paidInFullAt(bill), 'an edit of a paid bill keeps the moment').toBe(first);

      await flow.expect(200, 'offering Free check', 'POST', '/app/offerings', {
        name: `Free check ${T}`,
        category: 'consultation',
        price: 0,
      });
      const free = flow.last('.data.id');
      await flow.expect(200, 'a free bill', 'POST', '/app/invoices', {
        branch_id: vesu,
        contact_id: uma,
        invoice_date: calendarDay(fixture, -2),
        items: [{ offering_id: free, quantity: 1 }],
      });
      expect(await paidInFullAt(flow.last('.data.id')), 'nothing to pay').not.toBeNull();
    });

    it('the moment is when the payment is written, not when its transaction began (a run in between still counts as before)', async () => {
      const yara = await patient('Yara');
      const bill = await unpaidBill(yara);
      const client = await getOperatorPool().connect();
      try {
        await client.query('BEGIN');
        const began = await client.query<{ at: string }>('SELECT now()::text AS at');
        await client.query('SELECT pg_sleep(0.3)');
        const written = await client.query<{ later: boolean }>(
          `UPDATE app.invoices SET paid_amount = total WHERE public_id = $1
           RETURNING paid_in_full_at > $2::timestamptz + interval '0.2 seconds' AS later`,
          [bill, began.rows[0]?.at],
        );
        await client.query('ROLLBACK');
        expect(written.rows[0]?.later, 'stamped at the write, after the transaction began').toBe(
          true,
        );
      } finally {
        client.release();
      }
    });

    it('bills written before the column: the migration fill gives a paid bill its last update, an unpaid or deleted one nothing', async () => {
      const migration = readFileSync(
        resolve(process.cwd(), 'migrations/20270101164140_invoices_paid_in_full_at.sql'),
        'utf8',
      );
      const fill = migration.match(/UPDATE app\.invoices[\s\S]*?;/)?.[0];
      expect(fill, 'the migration keeps one fill statement').toBeDefined();
      const vera = await patient('Vera');
      const paidBill = await unpaidBill(vera);
      const unpaid = await unpaidBill(vera);
      const deleted = await unpaidBill(vera);
      flow.as('owner');
      await flow.expect(
        200,
        'Vera pays all',
        'POST',
        '/app/payments',
        payment(vera, paidBill, 500),
      );
      // As the bills were before the column existed: empty, last changed at creation; the third one
      // paid in full and then deleted (the fill skips deleted bills)
      await operatorQuery`
        UPDATE app.invoices SET paid_amount = total, deleted_at = now(), delete_reason = 'mistake'
        WHERE public_id = ${deleted}
      `;
      // A write of the new column alone fires no trigger
      await operatorQuery`
        UPDATE app.invoices SET paid_in_full_at = null, updated_at = created_at
        WHERE public_id IN (${paidBill}, ${unpaid}, ${deleted})
      `;
      await operatorQuery.unsafe(fill ?? '');
      const rows = await operatorQuery<{ public_id: string; filled: boolean | null }[]>`
        SELECT public_id, paid_in_full_at = updated_at AS filled
        FROM app.invoices WHERE public_id IN (${paidBill}, ${unpaid}, ${deleted})
      `;
      const filled = Object.fromEntries(rows.map((row) => [row.public_id, row.filled]));
      expect(filled[paidBill], 'paid in full: its last update').toBe(true);
      expect(filled[unpaid], 'still due: nothing').toBeNull();
      expect(filled[deleted], 'deleted: nothing').toBeNull();
    });
  });

  describe('bug 132 — an old follow-up date no longer stops "Book the next visit"', () => {
    it.each([
      ['an old date, a new visit, nothing booked', -46, 1],
      ['a date next week', 7, 0],
      ['no date', null, 1],
      ['a date today', 0.01, 0],
    ] as const)('%s', async (label, days, expected) => {
      const person = await patient(`Nina${String(days).replace(/\W/g, '')}`);
      await visitDaysAgo(person, 2);
      await followUp(person, days);
      await runTaskRules();
      expect(await tasksOf('next_visit', 'contact_id', person), label).toHaveLength(expected);
    });

    it('after "Set follow-up date" the task stays away until that date, and comes back once it has passed', async () => {
      const omar = await patient('Omar');
      await visitDaysAgo(omar, 5);
      await runTaskRules();
      const [opened] = await tasksOf('next_visit', 'contact_id', omar);
      expect(opened?.status).toBe('open');
      // The task opened the day after the visit, as the sweep would have opened it
      await operatorQuery`
        UPDATE app.tasks SET created_at = now() - interval '4 days'
        WHERE public_id = ${opened?.public_id ?? ''}
      `;
      flow.as('owner');
      await flow.expect(
        200,
        'closed: a follow-up date',
        'POST',
        `/app/tasks/${opened?.public_id}/resolve`,
        {
          outcome: 'done',
          result_text: 'Set follow-up date',
        },
      );
      await followUp(omar, 10);
      await runTaskRules();
      await runTaskRules();
      expect(
        (await tasksOf('next_visit', 'contact_id', omar)).map((task) => task.status),
        'a date still to come keeps the task away',
      ).toEqual(['done']);

      await followUp(omar, -1);
      await runTaskRules();
      await runTaskRules();
      expect(
        (await tasksOf('next_visit', 'contact_id', omar)).map((task) => task.status),
        'the date passed with no visit: the task is back, once',
      ).toEqual(['done', 'open']);
    });

    it('a follow-up date early today (00:10 clinic time, yesterday in UTC) keeps the task away today', async () => {
      const zara = await patient('Zara');
      await visitDaysAgo(zara, 2);
      const timeZone = fixture.organization.timezone;
      await operatorQuery`
        UPDATE app.patients
        SET follow_up_at = ((now() AT TIME ZONE ${timeZone})::date + time '00:10') AT TIME ZONE ${timeZone}
        WHERE contact_id = (SELECT id FROM app.contacts WHERE public_id = ${zara})
      `;
      await runTaskRules();
      expect(await tasksOf('next_visit', 'contact_id', zara)).toHaveLength(0);
    });

    it('a follow-up date early yesterday, closed later that day: once the day has ended the task is back', async () => {
      const ivan = await patient('Ivan');
      await visitDaysAgo(ivan, 5);
      await runTaskRules();
      const [opened] = await tasksOf('next_visit', 'contact_id', ivan);
      expect(opened?.status).toBe('open');
      const timeZone = fixture.organization.timezone;
      // Yesterday 15:00 clinic time the task was opened, and closed with a follow-up date of that
      // same day, 00:10 — the stored instant sits before the task, the day's end after it
      await operatorQuery`
        UPDATE app.tasks
        SET created_at = ((now() AT TIME ZONE ${timeZone})::date - 1 + time '15:00') AT TIME ZONE ${timeZone}
        WHERE public_id = ${opened?.public_id ?? ''}
      `;
      flow.as('owner');
      await flow.expect(
        200,
        'closed: a follow-up date',
        'POST',
        `/app/tasks/${opened?.public_id}/resolve`,
        { outcome: 'done', result_text: 'Set follow-up date' },
      );
      await operatorQuery`
        UPDATE app.patients
        SET follow_up_at = ((now() AT TIME ZONE ${timeZone})::date - 1 + time '00:10') AT TIME ZONE ${timeZone}
        WHERE contact_id = (SELECT id FROM app.contacts WHERE public_id = ${ivan})
      `;
      await runTaskRules();
      await runTaskRules();
      expect(
        (await tasksOf('next_visit', 'contact_id', ivan)).map((task) => task.status),
        'the follow-up day is over with no visit: the task is back, once',
      ).toEqual(['done', 'open']);
    });
  });

  describe('bug 133 — "Retarget after" counts only bookings from today on', () => {
    // The default "Retarget after" is 90 days; the visits are 100 days back.
    it('an old booking left Scheduled no longer blocks; one for tomorrow does; a second run adds none', async () => {
      const consent = { has_marketing_consent: true };
      const stale = await patient('Pooja', consent);
      const tomorrow = await patient('Rahul', consent);
      const plain = await patient('Sita', consent);
      const saidNo = await patient('Tara');
      for (const person of [stale, tomorrow, plain, saidNo]) await visitDaysAgo(person, 100);
      await visitDaysAgo(saidNo, 17, 'scheduled');
      await visitDaysAgo(stale, 17, 'scheduled');
      await visitDaysAgo(tomorrow, -1, 'scheduled');

      await runTaskRules();
      expect(await retargetLeads(stale), 'old missed booking: offered back').toBe(1);
      expect(await retargetLeads(tomorrow), 'booked tomorrow: not offered back').toBe(0);
      expect(await retargetLeads(plain), 'nothing else: offered back as now').toBe(1);
      expect(await retargetLeads(saidNo), 'no consent to be contacted: nothing').toBe(0);

      await Promise.all([runTaskRules(), runTaskRules()]);
      expect(await retargetLeads(stale), 'no second lead').toBe(1);
      expect(await retargetLeads(plain)).toBe(1);
    });
  });
});
