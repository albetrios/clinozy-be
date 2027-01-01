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
 * Iteration 21, S3b review of QA #137: an answer that completes the rules' close leaves the rule as
 * the same answer before the close would; a `next_visit` answer reads "a visit ahead" as the rule
 * reads "booked" (a visit checked in today counts); and `record_saved` counts only when the caller
 * wrote the record — a stale page whose record another member wrote keeps the system's close.
 */
describe('Tasks — an answer after its record, reviewed', () => {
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

  /** A new patient, made by the owner; their contact's public id. */
  async function person(): Promise<string> {
    people += 1;
    const owner = new AppFlow(app, fixture).as('owner');
    await owner.expect(200, 'a patient', 'POST', '/app/patients', {
      home_branch_id: fixture.branches.vesu,
      contact: {
        first_name: `Ira ${people}`,
        phones: [{ phone: `+9198260${String(people).padStart(5, '0')}`, is_primary: true }],
      },
    });
    return owner.last('.data.contact_id');
  }

  /** A visit of the person `days` from the organization's today; its public id. */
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

  /** The person's tasks of a rule, oldest first: status, words, automatic, answered by somebody. */
  const tasksOf = async (contact: string, rule: string) =>
    operatorQuery<{ id: string; state: string }[]>`
      SELECT task.public_id AS id, concat_ws(' | ', task.status, task.result_text,
        task.is_resolved_automatically, task.resolved_by_membership_id IS NOT NULL) AS state
      FROM app.tasks AS task JOIN app.contacts AS contact ON contact.id = task.contact_id
      WHERE contact.public_id = ${contact} AND task.rule_key = ${rule} AND task.deleted_at IS NULL
      ORDER BY task.id`;

  const answer = (id: string, words: string, expected = 200) =>
    flow.expect(expected, words, 'POST', `/app/tasks/${id}/resolve`, {
      outcome: 'done',
      result_text: words,
      record_saved: true,
    });

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    // Visits "today at 00:00 and on" must have started 15 minutes ago for "arrive": at the
    // clinic's noon they have, whatever the real clock reads (no failures just after midnight).
    await moveOrganizationToLocalHour(fixture, 12);
    flow = new AppFlow(app, fixture).as('front_desk');
  });

  afterAll(async () => {
    await app.close();
  });

  it('"Confirmed on call" leaves the rule as quiet when it completes the rules’ close as when it comes first', async () => {
    const states: string[] = [];
    for (const rulesFirst of [true, false]) {
      const contact = await person();
      const visit = await booking({ contact, days: 1, time: '10:00', status: 'scheduled' });
      await runRules();
      const [task] = await tasksOf(contact, 'confirm');
      expect(task?.state).toBe('open | f | f');
      await flow.expect(200, 'confirm', 'POST', `/app/appointments/${visit}/confirm`, {});
      if (rulesFirst) await runRules();
      await answer(task!.id, 'Confirmed on call');
      states.push((await tasksOf(contact, 'confirm'))[0]!.state);
    }
    expect(states).toEqual([
      'done | Confirmed on call | f | t',
      'done | Confirmed on call | f | t',
    ]);
  });

  it('"Booked" on a next-visit task, with a visit checked in today: the rule stays awake', async () => {
    const contact = await person();
    await booking({ contact, days: -3, time: '11:00', status: 'completed', completedDaysAgo: 3 });
    await runRules();
    const [task] = await tasksOf(contact, 'next_visit');
    expect(task?.state).toBe('open | f | f');
    const today = await booking({ contact, days: 0, time: '00:00', status: 'scheduled' });
    await flow.expect(200, 'checked in today', 'POST', `/app/appointments/${today}/check-in`, {});
    await answer(task!.id, 'Booked');
    expect((await tasksOf(contact, 'next_visit'))[0]?.state).toBe('done | Booked | t | t');
  });

  describe('a stale page whose record another member wrote', () => {
    it('"Retry send" the owner did: the system’s close stays, the answer is refused', async () => {
      const contact = await person();
      const owner = new AppFlow(app, fixture).as('owner');
      await owner.expect(
        200,
        'a message',
        'POST',
        `/app/contacts/${contact}/activities/send-message`,
        { type: 'whatsapp', body: 'Your report is ready' },
      );
      const message = owner.last('.data.id');
      await operatorQuery`
        UPDATE app.contact_activities SET delivery_status = 'failed',
          failure_reason = 'Number not on WhatsApp', failed_at = now()
        WHERE public_id = ${message}`;
      await runRules();
      const [task] = await tasksOf(contact, 'failed_message');
      await owner.expect(
        200,
        'the owner resends',
        'POST',
        `/app/contacts/${contact}/activities/${message}/resend`,
      );
      await runRules();
      await answer(task!.id, 'Retry send', 409);
      expect(flow.last('.error.reason')).toBe('transition_not_allowed');
      expect((await tasksOf(contact, 'failed_message'))[0]?.state).toBe(
        `done | ${TASK_DONE_BY_CLINOZY} | t | f`,
      );
    });

    it('"Checked in" the owner did: the system’s close stays; the one who checked in may answer', async () => {
      const contact = await person();
      const visit = await booking({ contact, days: 0, time: '00:00', status: 'scheduled' });
      await runRules();
      const [task] = await tasksOf(contact, 'arrive');
      const owner = new AppFlow(app, fixture).as('owner');
      await owner.expect(200, 'check-in', 'POST', `/app/appointments/${visit}/check-in`, {});
      await runRules();
      await answer(task!.id, 'Checked in', 409);
      expect((await tasksOf(contact, 'arrive'))[0]?.state).toBe(
        `done | ${TASK_DONE_BY_CLINOZY} | t | f`,
      );
      await owner.expect(200, 'the owner answers', 'POST', `/app/tasks/${task!.id}/resolve`, {
        outcome: 'done',
        result_text: 'Checked in',
        record_saved: true,
      });
      expect((await tasksOf(contact, 'arrive'))[0]?.state).toBe('done | Checked in | f | t');
    });
  });
});
