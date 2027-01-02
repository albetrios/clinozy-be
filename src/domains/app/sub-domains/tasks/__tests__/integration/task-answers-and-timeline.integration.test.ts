import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  AppFlow,
  moveOrganizationToLocalHour,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { TASK_DONE_BY_CLINOZY } from '@/domains/app/sub-domains/tasks/tasks.constants.js';

/**
 * Iteration 21 (QA #137, #143, S1b): a person's answer whose record step wrote first
 * (`record_saved`) against the rules' own close — "Retry send", "Checked in", "Confirmed on call",
 * "No show" keep the answer, its note and who gave it; a follow-up date set from a `next_visit` task
 * leaves the rule quiet; a task a person closes writes one line on the person's timeline, which a
 * member without `task:read` never sees; a restored task whose owner can no longer own it tells the
 * clinic's owner.
 */
describe('Tasks — answers after their record, and the timeline line', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let people = 0;
  let visits = 0;

  async function runRules(): Promise<void> {
    const organizationPublicId = fixture.organization.publicId;
    await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** A new patient; their contact's and file's public ids. */
  async function person(): Promise<{ contact: string; file: string }> {
    people += 1;
    flow.as('owner');
    await flow.expect(200, 'a patient', 'POST', '/app/patients', {
      home_branch_id: fixture.branches.vesu,
      contact: {
        first_name: `Tara ${people}`,
        phones: [{ phone: `+9198240${String(people).padStart(5, '0')}`, is_primary: true }],
      },
    });
    const made = { contact: flow.last('.data.contact_id'), file: flow.last('.data.id') };
    flow.as('front_desk');
    return made;
  }

  /**
   * A booking of the person at Vesu, `days` from the organization's today, at `time` (local) —
   * its public id.
   */
  async function booking(options: {
    contact: string;
    days: number;
    time: string;
    status: string;
    completedDaysAgo?: number;
  }): Promise<string> {
    visits += 1;
    const id = generatePublicId('appointment');
    const completed = options.completedDaysAgo ?? null;
    await operatorQuery`
      INSERT INTO app.appointments (public_id, organization_id, contact_id, branch_id, service_label,
        doctor_membership_id, appointment_date, start_time, duration_minutes, status, checked_in_at,
        completed_at)
      SELECT ${id}, contact.organization_id, contact.id, ${fixture.branchIds.vesu}, 'Peel',
        ${fixture.members.doctor.membershipId},
        (now() AT TIME ZONE organization.timezone)::date + ${options.days}::int,
        ${options.time}::time + make_interval(mins => 6 * ${visits}::int), 5, ${options.status},
        CASE WHEN ${completed}::int IS NULL THEN NULL
          ELSE now() - make_interval(days => ${completed}::int) END,
        CASE WHEN ${completed}::int IS NULL THEN NULL
          ELSE now() - make_interval(days => ${completed}::int) END
      FROM app.contacts AS contact
      JOIN tenancy.organizations AS organization ON organization.id = contact.organization_id
      WHERE contact.public_id = ${options.contact}`;
    return id;
  }

  /** The person's tasks of a rule, oldest first: status, words, note, automatic, answered by somebody. */
  const tasksOf = async (contact: string, rule: string) =>
    operatorQuery<{ id: string; state: string }[]>`
      SELECT task.public_id AS id, concat_ws(' | ', task.status, task.result_text, task.note,
        task.is_resolved_automatically, task.resolved_by_membership_id IS NOT NULL) AS state
      FROM app.tasks AS task JOIN app.contacts AS contact ON contact.id = task.contact_id
      WHERE contact.public_id = ${contact} AND task.rule_key = ${rule} AND task.deleted_at IS NULL
      ORDER BY task.id`;

  /** The timeline lines linked to a task. */
  const linesOf = async (task: string) =>
    operatorQuery<{ type: string; body: string }[]>`
      SELECT activity.type, activity.body FROM app.contact_activities AS activity
      JOIN app.tasks AS task ON task.id = activity.task_id
      WHERE task.public_id = ${task}
      ORDER BY activity.id`;

  /** How many messages were sent to the person. */
  const sentMessages = async (contact: string) => {
    const [row] = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.contact_activities AS activity
      JOIN app.contacts AS contact ON contact.id = activity.contact_id
      WHERE contact.public_id = ${contact} AND activity.direction = 'sent'`;
    return row?.count ?? 0;
  };

  const answer = (id: string, words: string, expected = 200) =>
    flow.expect(expected, words, 'POST', `/app/tasks/${id}/resolve`, {
      outcome: 'done',
      result_text: words,
      note: 'Asked for a female doctor',
      record_saved: true,
    });

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    // Visits "today at 00:00 and on" must have started 15 minutes ago for "arrive": at the
    // clinic's noon they have, whatever the real clock reads (no failures just after midnight).
    await moveOrganizationToLocalHour(fixture, 12);
    flow = new AppFlow(app, fixture);
    flow.as('front_desk');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('#137 the answer whose record step wrote first', () => {
    /**
     * The person's kept answer, never a system close — a person's close: these rules' records
     * (`failed_message`, `confirm`, `arrive`) do not end a condition that asks again (S3b review).
     */
    const kept = (words: string) => `done | ${words} | Asked for a female doctor | f | t` as const;

    it('"Retry send": the rules close first, the answer and the note stay, the message goes once, a retry adds nothing', async () => {
      const { contact } = await person();
      await flow.expect(
        200,
        'a message',
        'POST',
        `/app/contacts/${contact}/activities/send-message`,
        {
          type: 'whatsapp',
          body: 'Your report is ready',
        },
      );
      const message = flow.last('.data.id');
      await operatorQuery`
        UPDATE app.contact_activities SET delivery_status = 'failed',
          failure_reason = 'Number not on WhatsApp', failed_at = now()
        WHERE public_id = ${message}`;
      await runRules();
      const [task] = await tasksOf(contact, 'failed_message');
      expect(task?.state).toBe('open | f | f');

      await flow.expect(
        200,
        'retry send',
        'POST',
        `/app/contacts/${contact}/activities/${message}/resend`,
      );
      await runRules();
      const closed = await tasksOf(contact, 'failed_message');
      expect(closed[0]?.state).toBe(`done | ${TASK_DONE_BY_CLINOZY} | t | f`);

      await answer(task!.id, 'Retry send');
      await answer(task!.id, 'Retry send', 409);
      await runRules();
      expect((await tasksOf(contact, 'failed_message')).map((each) => each.state)).toEqual([
        kept('Retry send'),
      ]);
      expect(await sentMessages(contact)).toBe(1);
      expect(await linesOf(task!.id)).toHaveLength(1);
    });

    it.each([
      ['Checked in', 'arrive', 'check-in', 0, '00:00'],
      ['No show', 'arrive', 'no-show', 0, '00:00'],
      ['Confirmed on call', 'confirm', 'confirm', 1, '10:00'],
    ] as const)(
      '"%s": the rules close first, the person’s answer stays',
      async (words, rule, step, days, time) => {
        const { contact } = await person();
        const visit = await booking({ contact, days, time, status: 'scheduled' });
        await runRules();
        const [task] = await tasksOf(contact, rule);
        expect(task?.state).toBe('open | f | f');

        await flow.expect(200, step, 'POST', `/app/appointments/${visit}/${step}`, {});
        await runRules();
        await answer(task!.id, words);
        await runRules();
        const states = (await tasksOf(contact, rule)).map((each) => each.state);
        expect(states[0]).toBe(kept(words));
        expect(states.join()).not.toContain(TASK_DONE_BY_CLINOZY);
        // The Done list: the answer and the person.
        await flow.expect(200, 'the done list', 'GET', '/app/tasks?tab=done&scope=everyone');
        expect(
          flow.last(
            `.data[] | select(.id == "${task!.id}") | [.result_text, .resolved_by_membership_id] | join(",")`,
          ),
        ).toBe(`${words},${fixture.members.front_desk.membershipPublicId}`);
      },
    );

    it('"Set follow-up date" on a next-visit task keeps the answer and leaves the rule quiet, whichever comes first', async () => {
      for (const rulesFirst of [true, false]) {
        const { contact, file } = await person();
        await booking({
          contact,
          days: -3,
          time: '10:00',
          status: 'completed',
          completedDaysAgo: 3,
        });
        await runRules();
        const [task] = await tasksOf(contact, 'next_visit');
        expect(task?.state).toBe('open | f | f');

        // The one who sets the date answers: the answer's record is theirs (S3b review).
        flow.as('owner');
        await flow.expect(200, 'a follow-up date', 'PATCH', `/app/patients/${file}`, {
          follow_up_at: '2030-01-02T10:00:00+05:30',
        });
        if (rulesFirst) await runRules();
        await answer(task!.id, 'Set follow-up date');
        expect((await tasksOf(contact, 'next_visit')).map((each) => each.state)).toEqual([
          'done | Set follow-up date | Asked for a female doctor | f | t',
        ]);

        // The date cleared later: the person's close keeps the rule quiet, no second task.
        await flow.expect(200, 'the date cleared', 'PATCH', `/app/patients/${file}`, {
          follow_up_at: null,
        });
        flow.as('front_desk');
        await runRules();
        expect(await tasksOf(contact, 'next_visit')).toHaveLength(1);
      }
    });

    it('"Booked" on a next-visit task leaves the rule awake: the visit cancelled, it asks again', async () => {
      const { contact } = await person();
      await booking({ contact, days: -3, time: '11:00', status: 'completed', completedDaysAgo: 3 });
      await runRules();
      const [task] = await tasksOf(contact, 'next_visit');
      const booked = await booking({ contact, days: 5, time: '11:00', status: 'scheduled' });
      await answer(task!.id, 'Booked');
      expect((await tasksOf(contact, 'next_visit'))[0]?.state).toBe(
        'done | Booked | Asked for a female doctor | t | t',
      );
      await operatorQuery`
        UPDATE app.appointments SET status = 'cancelled', cancel_reason = 'patient_asked', updated_at = now()
        WHERE public_id = ${booked}`;
      await runRules();
      expect((await tasksOf(contact, 'next_visit')).map((each) => each.state)).toEqual([
        'done | Booked | Asked for a female doctor | t | t',
        'open | f | f',
      ]);
    });
  });

  describe('#143 a task a person closes writes one line on the person’s timeline', () => {
    /** A task by hand for the front desk about the person — its public id. */
    async function handTask(contact: string | null, title: string): Promise<string> {
      await flow.expect(200, 'a task', 'POST', '/app/tasks', {
        title,
        due_at: new Date(Date.now() + 86_400_000).toISOString(),
        owner_membership_id: fixture.members.front_desk.membershipPublicId,
        ...(contact === null ? {} : { contact_id: contact }),
      });
      return flow.last('.data.id');
    }

    it('done by a person: one system line, linked to the task; a retry writes no second', async () => {
      const { contact } = await person();
      const task = await handTask(contact, 'Call about the results');
      expect(await linesOf(task)).toEqual([]);
      await flow.expect(200, 'done', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
        result_text: 'Called',
      });
      await flow.expect(409, 'the same again', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
        result_text: 'Called',
      });
      expect(await linesOf(task)).toEqual([
        { type: 'system', body: 'Task done: Call about the results · Called' },
      ]);

      // The owner reads it in the tasks group; the accountant, without task:read, never does.
      flow.as('owner');
      await flow.expect(
        200,
        'the tasks group',
        'GET',
        `/app/contacts/${contact}/activities?group=tasks`,
      );
      expect(flow.last('.data | length')).toBe('1');
      flow.as('accountant');
      const seen = await flow.call('GET', `/app/contacts/${contact}/activities`);
      const bodies = seen.status === 200 ? JSON.stringify(seen.body) : '';
      expect([200, 403]).toContain(seen.status);
      expect(bodies).not.toContain('Task done');
      flow.as('front_desk');
    });

    it('no line for "No answer", for the rules’ own close, nor for a task about nobody', async () => {
      const { contact } = await person();
      const snoozed = await handTask(contact, 'Call them');
      await flow.expect(200, 'no answer', 'POST', `/app/tasks/${snoozed}/resolve`, {
        outcome: 'no_answer',
      });
      expect(await linesOf(snoozed)).toEqual([]);

      const visit = await booking({ contact, days: 1, time: '12:00', status: 'scheduled' });
      await runRules();
      const [confirm] = await tasksOf(contact, 'confirm');
      await flow.expect(200, 'confirmed', 'POST', `/app/appointments/${visit}/confirm`, {});
      await runRules();
      expect((await tasksOf(contact, 'confirm'))[0]?.state).toContain(TASK_DONE_BY_CLINOZY);
      expect(await linesOf(confirm!.id)).toEqual([]);

      const nobody = await handTask(null, 'Order gloves');
      await flow.expect(200, 'done', 'POST', `/app/tasks/${nobody}/resolve`, { outcome: 'done' });
      expect(await linesOf(nobody)).toEqual([]);
    });
  });

  describe('S1b: a restored task whose owner can no longer own it tells the owner', () => {
    it('restore after the owner was paused: the task goes to a queue and the owner gets one notice', async () => {
      const pharmacist = fixture.members.pharmacist;
      flow.as('owner');
      await flow.expect(200, 'a task', 'POST', '/app/tasks', {
        title: 'Count the stock',
        due_at: new Date(Date.now() + 86_400_000).toISOString(),
        owner_membership_id: pharmacist.membershipPublicId,
      });
      const task = flow.last('.data.id');
      await flow.expect(204, 'delete it', 'DELETE', `/app/tasks/${task}?reason=not_needed`);
      const notices = async () => {
        const [row] = await operatorQuery<{ count: number }[]>`
          SELECT count(*)::int AS count FROM notify.notifications
          WHERE user_id = ${fixture.members.owner.userId} AND type = 'task.released'`;
        return row?.count ?? 0;
      };
      const before = await notices();
      await operatorQuery`
        UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${pharmacist.membershipId}`;
      try {
        await flow.expect(200, 'restore it', 'POST', `/app/tasks/${task}/restore`);
        expect(flow.last('.data.owner_membership_id')).toBe('null');
        expect(await notices()).toBe(before + 1);
      } finally {
        await operatorQuery`
          UPDATE tenancy.memberships SET status = 'active' WHERE id = ${pharmacist.membershipId}`;
        flow.as('front_desk');
      }
    });
  });
});
