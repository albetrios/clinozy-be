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
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * An answer whose form was saved first ("Rebooked" and its booking), against the rules that close
 * the task because of that very booking (iteration 4, bug 18): whichever comes first, the task keeps
 * the answer, and nobody is forgotten when the new visit is cancelled.
 */
describe('Tasks — an answer after its own record', () => {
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

  async function person(): Promise<string> {
    people += 1;
    await flow.expect(200, 'a patient', 'POST', '/app/patients', {
      home_branch_id: fixture.branches.vesu,
      contact: {
        first_name: `Meera ${people}`,
        phones: [{ phone: `+9198230${String(people).padStart(5, '0')}`, is_primary: true }],
      },
    });
    return flow.last('.data.contact_id');
  }

  /** A visit some days from today, each at its own half hour, booked by the front desk; its public id. */
  async function visit(contact: string, offset: number, status: string): Promise<string> {
    visits += 1;
    const id = generatePublicId('appointment');
    await operatorQuery`
      INSERT INTO app.appointments (public_id, organization_id, contact_id, branch_id, service_label,
        doctor_membership_id, appointment_date, start_time, status, created_by_user_id)
      SELECT ${id}, contact.organization_id, contact.id, ${fixture.branchIds.vesu}, 'Peel',
        ${fixture.members.doctor.membershipId},
        (now() AT TIME ZONE organization.timezone)::date + ${offset}::int,
        '00:00'::time + make_interval(mins => 30 * ${visits}::int), ${status},
        ${fixture.members.front_desk.userId}
      FROM app.contacts AS contact
      JOIN tenancy.organizations AS organization ON organization.id = contact.organization_id
      WHERE contact.public_id = ${contact}`;
    return id;
  }

  /** The person's tasks of a rule, oldest first: status, words, automatic, answered by somebody. */
  const tasksOf = async (contact: string, rule: string) =>
    operatorQuery<{ id: string; state: string }[]>`
      SELECT task.public_id AS id, concat_ws(' ', task.status, task.result_text, task.note,
        task.is_resolved_automatically, task.resolved_by_membership_id IS NOT NULL) AS state
      FROM app.tasks AS task JOIN app.contacts AS contact ON contact.id = task.contact_id
      WHERE contact.public_id = ${contact} AND task.rule_key = ${rule} AND task.deleted_at IS NULL
      ORDER BY task.id`;

  const answer = (id: string, words: string) =>
    flow.expect(200, words, 'POST', `/app/tasks/${id}/resolve`, {
      outcome: 'done',
      result_text: words,
      note: 'Prefers mornings',
      record_saved: true,
    });

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    flow.as('front_desk');
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['the rules close it first', true],
    ['the answer comes first', false],
  ])(
    '%s: the answer stays, and a cancelled visit brings the task back',
    async (_name, rulesFirst) => {
      const contact = await person();
      await visit(contact, -2, 'no_show');
      await runRules();
      const [task] = await tasksOf(contact, 'rebook');
      expect(task?.state).toBe('open f f');

      const booked = await visit(contact, 3, 'scheduled');
      if (rulesFirst) await runRules();
      await answer(task!.id, 'Rebooked');
      await runRules();
      const kept = await tasksOf(contact, 'rebook');
      expect(kept.map((each) => each.state)).toEqual(['done Rebooked Prefers mornings t t']);

      await operatorQuery`
      UPDATE app.appointments SET status = 'cancelled', cancel_reason = 'patient_asked', updated_at = now()
      WHERE public_id = ${booked}`;
      await runRules();
      const after = await tasksOf(contact, 'rebook');
      expect(after.map((each) => each.state)).toEqual([
        'done Rebooked Prefers mornings t t',
        'open f f',
      ]);
    },
  );

  it('a reply answered with a booking is not asked again while their message still waits', async () => {
    const contact = await person();
    await operatorQuery`
      UPDATE app.contacts SET last_received_at = now() - interval '1 hour' WHERE public_id = ${contact}`;
    await operatorQuery`
      INSERT INTO app.leads (public_id, organization_id, contact_id, branch_id, status, source)
      SELECT ${generatePublicId('lead')}, organization_id, id, ${fixture.branchIds.vesu}, 'appointment_scheduled', 'instagram'
      FROM app.contacts WHERE public_id = ${contact}`;
    await runRules();
    const [task] = await tasksOf(contact, 'reply');
    expect(task?.state).toBe('open f f');
    await visit(contact, 4, 'scheduled');
    await answer(task!.id, 'Booked a visit');
    await runRules();
    expect((await tasksOf(contact, 'reply')).map((each) => each.state)).toEqual([
      'done Booked a visit Prefers mornings f t',
    ]);
  });

  it('a call-back answered after its review went is a call made: the undo does not ask again', async () => {
    const contact = await person();
    const [file] = await operatorQuery<{ id: string }[]>`
      SELECT patient.public_id AS id FROM app.patients AS patient
      JOIN app.contacts AS contact ON contact.id = patient.contact_id
      WHERE contact.public_id = ${contact}`;
    flow.as('owner');
    const reviews = `/app/patients/${file!.id}/reviews`;
    await flow.expect(200, 'a low review', 'POST', reviews, { source: 'google', rating: 1 });
    const review = `${reviews}/${flow.last('.data.id')}`;
    const [task] = await tasksOf(contact, 'call_back');
    await flow.expect(204, 'delete it', 'DELETE', `${review}?reason=mistake`);
    await runRules();
    await answer(task!.id, 'Called');
    await flow.expect(200, 'undo it', 'POST', `${review}/restore`);
    await runRules();
    expect((await tasksOf(contact, 'call_back')).map((each) => each.state)).toEqual([
      'done Called Prefers mornings f t',
    ]);
    flow.as('front_desk');
  });
});
