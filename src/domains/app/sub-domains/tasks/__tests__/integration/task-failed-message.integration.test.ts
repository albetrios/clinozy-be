import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  PRINCIPAL_SCOPE,
  withAppDatabaseContext,
} from '@/infrastructure/database/contexts/database-context.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import { TasksRepository } from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Bug 104: a `failed_message` task names the message its Retry resends (`failed_message_id`) — the
 * contact's latest sent message as the rule reads it. A client that picked it from the contact's
 * activity list, which leaves out a payment receipt for a member without `payment:read` (the
 * Therapist here), would resend an older message to the patient. The id is null once the latest
 * message is no failed one, read once for a page, and never another organization's; the resend of a
 * message the member may not read is refused, never swapped for another.
 */
describe('Task — the failed message a Retry resends (bug 104)', () => {
  const S = String(Date.now());
  const lastName = `f${S}`;
  const digits = `8${S.slice(-7)}`;
  /** A `failed_message` task's message as the page answers it. */
  const MESSAGE = '.data[0].failed_message_id | tostring';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let contactSuffix = 10;

  /** The person whose latest message is a failed payment receipt, over an older failed message. */
  let tara = '';
  let taraOlder = '';
  let taraReceipt = '';
  let taraTask = '';

  /** One run of the task rules for the fixture organization, now. */
  function runTaskRules() {
    const organizationPublicId = fixture.organization.publicId;
    return runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** A contact of this run with its own number. */
  async function person(firstName: string): Promise<string> {
    contactSuffix += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: lastName,
      phones: [{ phone: `+91${digits}${contactSuffix}`, is_primary: true }],
    });
    return flow.last('.data.id');
  }

  /** A message sent to the person `minutesAgo`, then left as the messaging service would leave it. */
  async function message(options: {
    contact: string;
    minutesAgo: number;
    status: 'failed' | 'delivered';
    reason?: string;
  }): Promise<string> {
    await flow.expect(
      200,
      'send a message',
      'POST',
      `/app/contacts/${options.contact}/activities/send-message`,
      { type: 'whatsapp', body: 'Hi <first>, the price list is attached' },
    );
    const id = flow.last('.data.id');
    const reason =
      options.status === 'failed' ? (options.reason ?? 'Number not on WhatsApp') : null;
    await operatorQuery`
      UPDATE app.contact_activities SET delivery_status = ${options.status},
        failure_reason = ${reason},
        failed_at = CASE WHEN ${reason}::text IS NULL THEN NULL ELSE now() END,
        occurred_at = now() - ${options.minutesAgo} * interval '1 minute'
      WHERE public_id = ${id}
    `;
    return id;
  }

  /** The person's open `failed_message` task, read as a list page. */
  async function failedMessageTasks(contact: string): Promise<void> {
    await flow.expect(
      200,
      'the failed-message task',
      'GET',
      `/app/tasks?scope=everyone&rule_key=failed_message&contact_id=${contact}`,
    );
  }

  /** A person with one failed message and the task the rules opened for it. */
  async function personWithFailedMessage(
    firstName: string,
  ): Promise<{ contact: string; message: string; task: string }> {
    flow.as('front_desk');
    const contact = await person(firstName);
    const failed = await message({ contact, minutesAgo: 60, status: 'failed' });
    await runTaskRules();
    await failedMessageTasks(contact);
    flow.expectValue('one open task', '.data | length', 1);
    return { contact, message: failed, task: flow.last('.data[0].id') };
  }

  /** Each message's delivery status, in the order asked. */
  async function deliveryStatuses(messages: string[]): Promise<string[]> {
    const rows = await operatorQuery<{ public_id: string; delivery_status: string }[]>`
      SELECT public_id, delivery_status FROM app.contact_activities
      WHERE public_id = ANY(${messages})
    `;
    return messages.map(
      (id) => rows.find((row) => row.public_id === id)?.delivery_status ?? 'missing',
    );
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    const { vesu } = fixture.branches;
    await flow.expect(200, 'offering Consult', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      category: 'consultation',
      price: 500,
    });
    const consult = flow.last('.data.id');
    tara = await person('Tara');
    await flow.expect(200, "Tara's file", 'POST', '/app/patients', {
      contact_id: tara,
      home_branch_id: vesu,
    });
    taraOlder = await message({ contact: tara, minutesAgo: 120, status: 'failed' });
    await flow.expect(200, 'a ₹500 bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: tara,
      invoice_date: calendarDay(fixture, 0),
      items: [{ offering_id: consult, quantity: 1 }],
    });
    await flow.expect(200, 'Tara pays', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      splits: [{ mode: 'cash', amount: 500 }],
      contact_id: tara,
      invoice_id: flow.last('.data.id'),
    });
    // The run queues the receipt (WC-9); it fails, and the task of the older message stays open.
    await runTaskRules();
    const receipts = await operatorQuery<{ public_id: string }[]>`
      UPDATE app.contact_activities SET delivery_status = 'failed',
        failure_reason = 'Number not on WhatsApp', failed_at = now()
      WHERE automation_kind = 'payment_receipt' AND payment_id IS NOT NULL
      RETURNING public_id
    `;
    expect(receipts).toHaveLength(1);
    taraReceipt = receipts[0]?.public_id ?? '';
    await runTaskRules();
    await failedMessageTasks(tara);
    taraTask = flow.last('.data[0].id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('names the latest failed message, on every route that answers a task', async () => {
    const { contact, message: failed, task } = await personWithFailedMessage('Asha');
    flow.expectValue('list', MESSAGE, failed);
    const newer = await message({ contact, minutesAgo: 30, status: 'failed' });
    await flow.expect(200, 'get', 'GET', `/app/tasks/${task}`);
    flow.expectValue('the newest failed one', '.data.failed_message_id', newer);
    await flow.expect(200, 'snooze', 'POST', `/app/tasks/${task}/snooze`, {
      snoozed_until: new Date(Date.now() + 3_600_000).toISOString(),
    });
    flow.expectValue('snooze', '.data.failed_message_id', newer);
    await flow.expect(200, 'reassign', 'POST', `/app/tasks/${task}/reassign`, {
      owner_role: 'front_desk',
    });
    flow.expectValue('reassign', '.data.failed_message_id', newer);
    await flow.expect(200, 'resolve', 'POST', `/app/tasks/${task}/resolve`, { outcome: 'done' });
    const named =
      '[(.data | has("failed_message_id")), .data.failed_message_id] | map(tostring) | join(",")';
    flow.expectValue('resolve: a done task names none', named, 'true,null');
    await message({ contact, minutesAgo: 1, status: 'failed' });
    await flow.expect(200, 'get the done task', 'GET', `/app/tasks/${task}`);
    flow.expectValue('a later failure is not what it was about', named, 'true,null');

    const { contact: exported, message: kept } = await personWithFailedMessage('Ayesha');
    flow.as('owner');
    await flow.expect(
      200,
      'export',
      'GET',
      `/app/tasks/exports?scope=everyone&rule_key=failed_message&contact_id=${exported}`,
    );
    const [header = '', row = ''] = flow.last('.data.content').split('\r\n');
    expect(header).toContain(',next_task_id,failed_message_id,created_at');
    expect(row).toContain(`,${kept},`);
  });

  it('names a payment receipt to a member without payment:read, whose list shows only an older message', async () => {
    flow.as('therapist');
    await flow.expect(
      200,
      'the messages the therapist may read, newest first',
      'GET',
      `/app/contacts/${tara}/activities?type=whatsapp,instagram&direction=sent&order=desc`,
    );
    flow.expectValue(
      'the older failed one only — resendable',
      '[.data[] | [.id, (.can_resend | tostring)] | join(",")] | join(";")',
      `${taraOlder},true`,
    );
    await failedMessageTasks(tara);
    flow.expectValue('list: the receipt', MESSAGE, taraReceipt);
    await flow.expect(200, 'the drawer', 'GET', `/app/tasks/${taraTask}`);
    flow.expectValue('get: the receipt', '.data.failed_message_id', taraReceipt);
  });

  it('refuses the resend of a message the member may not read, and queues no other one', async () => {
    flow.as('therapist');
    await flow.expect(
      404,
      'the therapist resends the receipt',
      'POST',
      `/app/contacts/${tara}/activities/${taraReceipt}/resend`,
    );
    expect(await deliveryStatuses([taraOlder, taraReceipt])).toEqual(['failed', 'failed']);

    flow.as('front_desk');
    await flow.expect(
      200,
      'the front desk may (payment:read)',
      'POST',
      `/app/contacts/${tara}/activities/${taraReceipt}/resend`,
    );
    expect(await deliveryStatuses([taraOlder, taraReceipt])).toEqual(['failed', 'queued']);
    await flow.expect(200, 'the task', 'GET', `/app/tasks/${taraTask}`);
    flow.expectValue(
      'queued again: no message to resend',
      '[(.data | has("failed_message_id")), .data.failed_message_id] | map(tostring) | join(",")',
      'true,null',
    );
  });

  it('names an Instagram message as it does a WhatsApp one', async () => {
    const { contact } = await personWithFailedMessage('Anu');
    const onInstagram = await message({ contact, minutesAgo: 10, status: 'failed' });
    await operatorQuery`
      UPDATE app.contact_activities SET type = 'instagram' WHERE public_id = ${onInstagram}
    `;
    await failedMessageTasks(contact);
    flow.expectValue('the Instagram one, the latest', MESSAGE, onInstagram);
  });

  it('is null once a newer message was delivered', async () => {
    const { contact } = await personWithFailedMessage('Bela');
    await message({ contact, minutesAgo: 5, status: 'delivered' });
    await failedMessageTasks(contact);
    flow.expectValue(
      'the task is there, its message is not',
      '[(.data | length), (.data[0] | has("failed_message_id")), .data[0].failed_message_id] | map(tostring) | join(",")',
      '1,true,null',
    );
  });

  it('is null when the latest message is a reminder the app stopped', async () => {
    const { contact } = await personWithFailedMessage('Chitra');
    await message({ contact, minutesAgo: 5, status: 'failed', reason: 'reminder_stopped' });
    await failedMessageTasks(contact);
    flow.expectValue(
      'the task is there, its message is not',
      '[(.data | length), (.data[0] | has("failed_message_id")), .data[0].failed_message_id] | map(tostring) | join(",")',
      '1,true,null',
    );
  });

  it('is null on every other task of a person whose message failed', async () => {
    const { contact } = await personWithFailedMessage('Dev');
    const due = new Date(Date.now() + 3_600_000).toISOString();
    await flow.expect(200, 'a task by hand', 'POST', '/app/tasks', {
      title: 'Call Dev',
      due_at: due,
      owner_role: 'front_desk',
      contact_id: contact,
    });
    const has =
      '[(.data | has("failed_message_id")), .data.failed_message_id] | map(tostring) | join(",")';
    flow.expectValue('create', has, 'true,null');
    const byHand = flow.last('.data.id');
    await flow.expect(200, 'change it', 'PATCH', `/app/tasks/${byHand}`, { title: 'Call Dev now' });
    flow.expectValue('update', has, 'true,null');
    await flow.expect(200, "Dev's lead, its follow-up due", 'POST', '/app/leads', {
      contact_id: contact,
      branch_id: fixture.branches.vesu,
      follow_up_at: new Date(Date.now() - 24 * 3_600_000).toISOString(),
    });
    await runTaskRules();
    await flow.expect(
      200,
      "Dev's tasks",
      'GET',
      `/app/tasks?scope=everyone&contact_id=${contact}&rule_key=follow_up&kind=manual`,
    );
    flow.expectValue(
      'neither names a message',
      '[.data[] | [(.rule_key | tostring), (.failed_message_id | tostring)] | join(":")] | sort | join(",")',
      'follow_up:null,null:null',
    );
    flow.as('owner');
    await flow.expect(204, 'delete it', 'DELETE', `/app/tasks/${byHand}?reason=not_needed`);
    await flow.expect(200, 'and undo that', 'POST', `/app/tasks/${byHand}/restore`);
    flow.expectValue('restore', has, 'true,null');
  });

  it('a page reads the messages once, however many tasks it holds', async () => {
    await personWithFailedMessage('Esha');
    await personWithFailedMessage('Farah');
    const { contact } = await personWithFailedMessage('Gita');
    await flow.expect(200, 'a task by hand', 'POST', '/app/tasks', {
      title: 'Call Gita',
      due_at: new Date(Date.now() + 3_600_000).toISOString(),
      owner_role: 'front_desk',
      contact_id: contact,
    });
    const query = vi.spyOn(pg.Client.prototype, 'query');
    /** The reads of `app.contact_activities` a list of `limit` tasks of one filter makes. */
    const messageReads = async (
      limit: number,
      filter = 'rule_key=failed_message',
    ): Promise<number> => {
      query.mockClear();
      await flow.expect(
        200,
        `a page of ${limit}`,
        'GET',
        `/app/tasks?scope=everyone&${filter}&limit=${limit}`,
      );
      flow.expectValue('full', '.data | length', limit);
      return query.mock.calls.filter(([config]: unknown[]) => {
        const text = typeof config === 'string' ? config : (config as { text?: string }).text;
        return text?.includes('contact_activities') === true;
      }).length;
    };
    try {
      expect([await messageReads(1), await messageReads(3)]).toEqual([1, 1]);
      expect(await messageReads(1, 'kind=manual'), 'a page without such a task').toBe(0);
    } finally {
      query.mockRestore();
    }
  });

  it("never answers another organization's message", async () => {
    const other = await createAppFixture(app);
    const { message: failed, task } = await personWithFailedMessage('Hema');
    const otherFlow = new AppFlow(app, other).as('owner');
    await otherFlow.expect(404, 'the task by id', 'GET', `/app/tasks/${task}`);
    await otherFlow.expect(
      200,
      'their own list',
      'GET',
      '/app/tasks?scope=everyone&rule_key=failed_message',
    );
    otherFlow.expectValue('empty', '.data | length', 0);

    const rows = await operatorQuery<{ id: number }[]>`
      SELECT id FROM app.tasks WHERE public_id = ${task}
    `;
    const taskId = Number(rows[0]?.id);
    /** What the page's read answers for the task inside one organization. */
    const readAs = (organization: AppFixture['organization']) =>
      withAppDatabaseContext({
        scope: PRINCIPAL_SCOPE.REQUEST({ organizationPublicId: organization.publicId }),
        callback: () =>
          new TasksRepository().findFailedMessageIds({
            organizationId: organization.id,
            taskIds: [taskId],
          }),
      });
    expect([...(await readAs(fixture.organization)).values()]).toEqual([failed]);
    expect((await readAs(other.organization)).size).toBe(0);
  });
});
