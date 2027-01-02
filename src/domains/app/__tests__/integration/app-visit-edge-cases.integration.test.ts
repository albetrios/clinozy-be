import { readFile } from 'node:fs/promises';
import { invalidateOrganizationPermissions } from '@/domains/tenancy/sub-domains/permission/permission-cache.service.js';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  AppFlow,
  calendarDay,
  workingCalendarDays,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';

const REPAIR = '20261229102220_repair_moved_walk_ins.sql';
const TREATMENT = 'Chemical peel for acne scars';
const STATUS = '.data.status';
const COUNT = '.data | length';

/**
 * Seven edge cases of the appointments and tasks (iteration fix-lane-six-edge-cases): what a task
 * says to whom, when the app closes and opens one, and the booking rules — each through the routes
 * and the task rules' own run, as the roles that meet it.
 */
describe('App — visit and task edge cases (fix-lane-six-edge-cases)', () => {
  const S = String(Date.now());
  const digits = `7${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let doctor = '';
  let people = 0;
  let day = '';
  let laterDay = '';

  async function contact(firstName: string): Promise<string> {
    people += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    return flow.last('.data.id');
  }

  async function patient(firstName: string): Promise<{ contact: string; file: string }> {
    const id = await contact(firstName);
    await flow.expect(200, `file ${firstName}`, 'POST', '/app/patients', {
      contact_id: id,
      home_branch_id: branch,
    });
    return { contact: id, file: flow.last('.data.id') };
  }

  const booking = (contactId: string, date: string, start: string, extra = {}) => ({
    contact_id: contactId,
    branch_id: branch,
    doctor_membership_id: doctor,
    appointment_date: date,
    start_time: start,
    service_label: 'Consultation',
    ...extra,
  });

  async function book(contactId: string, date: string, start: string, extra = {}): Promise<string> {
    await flow.expect(
      200,
      'a booking',
      'POST',
      '/app/appointments',
      booking(contactId, date, start, extra),
    );
    return flow.last('.data.id');
  }

  async function walkIn(contactId: string): Promise<string> {
    await flow.expect(200, 'a walk-in', 'POST', '/app/appointments', {
      contact_id: contactId,
      branch_id: branch,
      doctor_membership_id: doctor,
      service_label: 'Consultation',
      is_walk_in: true,
    });
    return flow.last('.data.id');
  }

  /** Puts a booking early today (`start`), or 26 hours from now — states a test cannot wait for. */
  async function place(
    appointment: string,
    when: 'today' | 'soon',
    start = '00:00',
  ): Promise<void> {
    if (when === 'today') {
      await operatorQuery`
        UPDATE app.appointments SET appointment_date = ${calendarDay(fixture, 0)}, start_time = ${start}
        WHERE public_id = ${appointment}`;
      return;
    }
    await operatorQuery`
      UPDATE app.appointments SET
        appointment_date = (now() at time zone ${fixture.organization.timezone} + interval '26 hours')::date,
        start_time = date_trunc('hour', now() at time zone ${fixture.organization.timezone} + interval '26 hours')::time
      WHERE public_id = ${appointment}`;
  }

  /** Waits until the clinic's clock is at least `minutes` into its day (never longer than that). */
  async function clinicMinutePassed(minutes: number): Promise<void> {
    const [row] = await operatorQuery<{ into: number }[]>`
      SELECT extract(epoch from (now() at time zone ${fixture.organization.timezone})::time)::int AS into`;
    const waitSeconds = minutes * 60 - Number(row?.into ?? minutes * 60);
    if (waitSeconds > 0) await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000));
  }

  async function move(appointment: string, action: string, body: unknown = {}): Promise<void> {
    await flow.expect(200, action, 'POST', `/app/appointments/${appointment}/${action}`, body);
  }

  async function runTaskRules(): Promise<void> {
    const organizationPublicId = fixture.organization.publicId;
    await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** The rule's open tasks of a person or a booking, everyone's. */
  async function openTasks(rule: string, filter: string): Promise<void> {
    await flow.expect(
      200,
      `the open ${rule} tasks`,
      'GET',
      `/app/tasks?scope=everyone&tab=open&rule_key=${rule}&${filter}`,
    );
  }

  async function finishTask(rule: string, filter: string, outcome = 'done'): Promise<string> {
    await openTasks(rule, filter);
    flow.expectValue(`one open ${rule} task`, COUNT, 1);
    const task = flow.last('.data[0].id');
    await flow.expect(200, `finish the ${rule} task`, 'POST', `/app/tasks/${task}/resolve`, {
      outcome,
      result_text: 'Coming, spoke on phone',
    });
    return task;
  }

  const reviews = (file: string) => `/app/patients/${file}/reviews`;

  async function checkIn(file: string, body: Record<string, unknown>): Promise<string> {
    await flow.expect(200, 'a check-in', 'POST', `/app/patients/${file}/check-ins`, body);
    return flow.last('.data.id');
  }

  async function review(file: string, rating: number): Promise<string> {
    await flow.expect(200, 'a review', 'POST', `/app/patients/${file}/reviews`, {
      source: 'google',
      rating,
    });
    return flow.last('.data.id');
  }

  async function setMemberStatus(role: 'doctor' | 'therapist', status: string): Promise<void> {
    await flow
      .as('owner')
      .expect(
        200,
        `${role} ${status}`,
        'PATCH',
        `/tenancy/organization/memberships/${fixture.members[role].membershipPublicId}`,
        { status },
      );
  }

  async function repair(): Promise<void> {
    const contents = await readFile(resolve(process.cwd(), 'migrations', REPAIR), 'utf8');
    await withOperatorTransaction(async (transaction) => {
      // As a deploy runs it: a role row-level security applies to
      await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
      for (const statement of contents.split(/\n--> statement-breakpoint\s*\n?/g)) {
        if (statement.trim().length > 0) await transaction.unsafe(statement);
      }
    });
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    doctor = fixture.members.doctor.membershipPublicId;
    // Two working days in a row: the second skips a closed day between them
    [day, laterDay] = workingCalendarDays(fixture, { from: 3, count: 2 }) as [string, string];
    // A clinic may give Marketing the CSV — before anyone reads the role's permissions
    await operatorQuery`
      INSERT INTO tenancy.role_permissions (role_id, permission_code)
      SELECT id, 'task:export' FROM tenancy.roles WHERE public_id = ${fixture.roles.marketing}
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-1 (bug 12): a task keeps the treatment name from the roles the check-in hides it from', async () => {
    flow.as('owner');
    const riya = await patient('Riya');
    await flow.expect(200, 'a session', 'POST', `/app/patients/${riya.file}/treatments`, {
      name: TREATMENT,
      aftercare_call: 'next_day',
    });
    const session = flow.last('.data.id');
    await runTaskRules();
    await openTasks('aftercare', `contact_id=${riya.contact}`);
    flow.expectValue('one aftercare call', COUNT, 1);
    const aftercare = flow.last('.data[0].id');
    await checkIn(riya.file, { feel: 'worse', score: 2, patient_treatment_id: session });

    for (const role of ['owner', 'doctor', 'therapist', 'front_desk'] as const) {
      flow.as(role);
      await openTasks('call_back', `contact_id=${riya.contact}`);
      flow.expectValue(`${role} reads why`, '.data[0].why', `After ${TREATMENT}`);
    }
    await openTasks('call_back', `contact_id=${riya.contact}`);
    const callBack = flow.last('.data[0].id');
    for (const role of ['marketing'] as const) {
      flow.as(role);
      for (const [rule, task] of [
        ['call_back', callBack],
        ['aftercare', aftercare],
      ]) {
        await openTasks(rule!, `contact_id=${riya.contact}`);
        flow.expectValue(`${role} still sees the ${rule} task`, COUNT, 1);
        flow.expectValue(`${role}: no reason`, '.data[0].why', 'null');
        await flow.expect(200, `${role} opens it`, 'GET', `/app/tasks/${task}`);
        flow.expectValue(`${role}: hidden, and said so`, '.data.is_why_hidden', true);
        expect.soft(JSON.stringify(flow.lastBody())).not.toContain('peel');
      }
      await flow.expect(
        200,
        `${role} searches the treatment`,
        'GET',
        '/app/tasks?scope=everyone&q=Chemical',
      );
      flow.expectValue(`${role}: the search does not tell either`, COUNT, 0);
    }
    flow.as('owner');
    await flow.expect(200, 'the owner searches it', 'GET', '/app/tasks?scope=everyone&q=Chemical');
    flow.expectValue('the owner finds both', COUNT, 2);
    // The CSV: Marketing's own copy of the list, for a role given the export
    flow.as('marketing');
    await flow.expect(200, 'the CSV', 'GET', '/app/tasks/exports?scope=everyone');
    flow.expectValue('with both tasks', '.data.row_count >= 2', true);
    expect.soft(flow.last('.data.content')).not.toContain('peel');
    flow.as('owner');
    // A task by hand on the session: what a person typed next to it is as clinical (iteration 16 TR21, supersedes lane-six LS5)
    await flow.expect(200, 'a task by hand', 'POST', '/app/tasks', {
      title: 'Send the leaflet',
      why: 'She asked for it',
      owner_membership_id: fixture.members.marketing.membershipPublicId,
      due_at: `${day}T05:00:00Z`,
      patient_treatment_id: session,
    });
    const byHand = flow.last('.data.id');
    flow.as('marketing');
    await flow.expect(200, 'marketing reads its own task', 'GET', `/app/tasks/${byHand}`);
    flow.expectValue('by hand on a session: hidden too', '.data.why', 'null');
    flow.expectValue('by hand: said so', '.data.is_why_hidden', true);
  });

  it('A-1b (iteration 16 TR18, bug 138): the note a session task was closed with stays with those who may read the session', async () => {
    const NOTE = 'Redness on the left cheek, no blisters';
    // A clinic may let its Accountant see tasks — they still may not read a session
    await operatorQuery`
      INSERT INTO tenancy.role_permissions (role_id, permission_code)
      SELECT id, 'task:read' FROM tenancy.roles WHERE public_id = ${fixture.roles.accountant}
      ON CONFLICT DO NOTHING`;
    flow.as('owner');
    const meera = await patient('Meera');
    await flow.expect(200, 'a session', 'POST', `/app/patients/${meera.file}/treatments`, {
      name: TREATMENT,
      aftercare_call: 'next_day',
    });
    await runTaskRules();
    await openTasks('aftercare', `contact_id=${meera.contact}`);
    flow.expectValue('one aftercare call', COUNT, 1);
    const aftercare = flow.last('.data[0].id');
    await flow.expect(200, 'closed with a note', 'POST', `/app/tasks/${aftercare}/resolve`, {
      outcome: 'doing_well',
      note: NOTE,
    });
    // A task with no clinical record: what was written on it is for everyone who sees tasks
    await flow.expect(200, 'a task by hand', 'POST', '/app/tasks', {
      title: 'Post the leaflet',
      owner_membership_id: fixture.members.owner.membershipPublicId,
      due_at: `${day}T05:00:00Z`,
      contact_id: meera.contact,
    });
    const plain = flow.last('.data.id');
    await flow.expect(200, 'closed with a note', 'POST', `/app/tasks/${plain}/resolve`, {
      outcome: 'done',
      note: 'Posted on Monday',
    });
    const done = `/app/tasks?scope=everyone&tab=done&contact_id=${meera.contact}&rule_key=aftercare`;

    for (const role of ['owner', 'doctor'] as const) {
      flow.as(role);
      await flow.expect(200, `${role} opens it`, 'GET', `/app/tasks/${aftercare}`);
      flow.expectValue(`${role} reads the note`, '.data.note', NOTE);
      await flow.expect(200, `${role} lists it`, 'GET', done);
      flow.expectValue(`${role}: the note in the list`, '.data[0].note', NOTE);
    }
    for (const role of ['accountant', 'marketing'] as const) {
      flow.as(role);
      await flow.expect(200, `${role} opens it`, 'GET', `/app/tasks/${aftercare}`);
      flow.expectValue(`${role}: no note`, '.data.note', 'null');
      flow.expectValue(`${role}: hidden, and said so`, '.data.is_why_hidden', true);
      expect.soft(JSON.stringify(flow.lastBody())).not.toContain('cheek');
      await flow.expect(200, `${role} lists it`, 'GET', done);
      flow.expectValue(`${role} still sees the task`, COUNT, 1);
      flow.expectValue(`${role}: no note in the list`, '.data[0].note', 'null');
      expect.soft(JSON.stringify(flow.lastBody())).not.toContain('cheek');
      await flow.expect(200, `${role} opens the plain task`, 'GET', `/app/tasks/${plain}`);
      flow.expectValue(`${role}: its note shows`, '.data.note', 'Posted on Monday');
    }
  });

  it('A-1c (iteration 16 TR21, bug 138): a follow-up or a task by hand on a session keeps its words, outcome and note from those who may not read the session', async () => {
    const NOTE = 'Peeling on the chin, asked her to skip retinol';
    const NEXT = 'Call again on Friday about the peeling chin';
    // A clinic may let its Accountant see tasks — they still may not read a session
    await operatorQuery`
      INSERT INTO tenancy.role_permissions (role_id, permission_code)
      SELECT id, 'task:read' FROM tenancy.roles WHERE public_id = ${fixture.roles.accountant}
      ON CONFLICT DO NOTHING`;
    flow.as('owner');
    const tara = await patient('Tara');
    await flow.expect(200, 'a session', 'POST', `/app/patients/${tara.file}/treatments`, {
      name: TREATMENT,
      aftercare_call: 'next_day',
    });
    await runTaskRules();
    await openTasks('aftercare', `contact_id=${tara.contact}`);
    const aftercare = flow.last('.data[0].id');
    // "What's next": the follow-up takes the session link, and the closer's words as its reason
    await flow.expect(200, 'closed with a follow-up', 'POST', `/app/tasks/${aftercare}/resolve`, {
      outcome: 'doing_well',
      next: {
        title: 'Check on Tara',
        note: NEXT,
        owner_membership_id: fixture.members.owner.membershipPublicId,
        due_at: `${laterDay}T05:00:00Z`,
      },
    });
    const followUps = `/app/tasks?scope=everyone&tab=done&contact_id=${tara.contact}&kind=follow_up`;
    await flow.expect(
      200,
      'the follow-up',
      'GET',
      `/app/tasks?scope=everyone&contact_id=${tara.contact}&kind=follow_up`,
    );
    flow.expectValue('one follow-up', COUNT, 1);
    const followUp = flow.last('.data[0].id');
    await flow.expect(200, 'the follow-up closed', 'POST', `/app/tasks/${followUp}/resolve`, {
      outcome: 'done',
      result_text: 'Skin settling after the chin peel',
      note: NOTE,
    });
    // By hand, with no clinical record: what was written on it is for everyone who sees tasks
    await flow.expect(200, 'a plain task by hand', 'POST', '/app/tasks', {
      title: 'Print the price list',
      why: 'For the front desk',
      owner_membership_id: fixture.members.owner.membershipPublicId,
      due_at: `${day}T05:00:00Z`,
      contact_id: tara.contact,
    });
    const plain = flow.last('.data.id');
    await flow.expect(200, 'closed with a note', 'POST', `/app/tasks/${plain}/resolve`, {
      outcome: 'done',
      result_text: 'Printed',
      note: 'Printed ten copies',
    });

    // The person's timeline is one line for every reader (TR29): the title alone on the session's
    // task, the words too on the plain one
    const lines = await operatorQuery<{ body: string }[]>`
      SELECT a.body FROM app.contact_activities a JOIN app.tasks t ON t.id = a.task_id
      WHERE t.public_id IN (${aftercare}, ${followUp}, ${plain}) ORDER BY a.id`;
    expect(lines.map((line) => line.body)).toEqual([
      'Task done: Aftercare call: Tara',
      'Task done: Check on Tara',
      'Task done: Print the price list · Printed',
    ]);

    for (const role of ['owner', 'doctor'] as const) {
      flow.as(role);
      await flow.expect(200, `${role} opens the follow-up`, 'GET', `/app/tasks/${followUp}`);
      flow.expectValue(`${role} reads its reason`, '.data.why', NEXT);
      flow.expectValue(`${role} reads its note`, '.data.note', NOTE);
      flow.expectValue(`${role} reads its outcome`, '.data.outcome', 'done');
      flow.expectValue(
        `${role} reads its words`,
        '.data.result_text',
        'Skin settling after the chin peel',
      );
      flow.expectValue(`${role}: nothing hidden`, '.data.is_why_hidden', false);
      await flow.expect(
        200,
        `${role} searches the reason`,
        'GET',
        `/app/tasks?scope=everyone&tab=done&q=Friday&contact_id=${tara.contact}`,
      );
      flow.expectValue(`${role}: the search finds the follow-up`, COUNT, 1);
    }
    for (const role of ['accountant', 'marketing'] as const) {
      flow.as(role);
      await flow.expect(200, `${role} opens the follow-up`, 'GET', `/app/tasks/${followUp}`);
      flow.expectValue(`${role}: no reason`, '.data.why', 'null');
      flow.expectValue(`${role}: no note`, '.data.note', 'null');
      flow.expectValue(`${role}: no outcome`, '.data.outcome', 'null');
      flow.expectValue(`${role}: no outcome words`, '.data.result_text', 'null');
      flow.expectValue(`${role}: hidden, and said so`, '.data.is_why_hidden', true);
      expect.soft(JSON.stringify(flow.lastBody())).not.toContain('chin');
      await flow.expect(200, `${role} lists it`, 'GET', followUps);
      flow.expectValue(`${role} still sees the task`, COUNT, 1);
      expect.soft(JSON.stringify(flow.lastBody())).not.toContain('chin');
      await flow.expect(
        200,
        `${role} searches the reason`,
        'GET',
        `/app/tasks?scope=everyone&tab=done&q=Friday&contact_id=${tara.contact}`,
      );
      flow.expectValue(`${role}: the search does not tell`, COUNT, 0);
      await flow.expect(200, `${role} opens the plain task`, 'GET', `/app/tasks/${plain}`);
      flow.expectValue(`${role}: its reason shows`, '.data.why', 'For the front desk');
      flow.expectValue(`${role}: its note shows`, '.data.note', 'Printed ten copies');
      flow.expectValue(`${role}: its outcome shows`, '.data.outcome', 'done');
      flow.expectValue(`${role}: nothing hidden`, '.data.is_why_hidden', false);
    }
    // The CSV: Marketing's copy of the done list carries none of the follow-up's words
    flow.as('marketing');
    await flow.expect(
      200,
      'the CSV',
      'GET',
      `/app/tasks/exports?scope=everyone&tab=done&contact_id=${tara.contact}`,
    );
    flow.expectValue('with the follow-up', '.data.row_count >= 1', true);
    expect.soft(flow.last('.data.content')).not.toContain('chin');
    expect.soft(flow.last('.data.content')).not.toContain('Friday');
  });

  it("A-1d (iteration 16 TR23, bug 138): those who may not read a task's words may not change them, and nothing is said hidden when nothing was", async () => {
    const WHY = 'She reacted to the glycolic peel';
    const ATTEMPT = 'Left a voicemail about the peel';
    flow.as('owner');
    const neha = await patient('Neha');
    await flow.expect(200, 'a session', 'POST', `/app/patients/${neha.file}/treatments`, {
      name: TREATMENT,
    });
    const session = flow.last('.data.id');
    const handTask = async (title: string, why?: string) => {
      flow.as('owner');
      await flow.expect(200, title, 'POST', '/app/tasks', {
        title,
        ...(why ? { why } : {}),
        owner_membership_id: fixture.members.marketing.membershipPublicId,
        due_at: `${day}T05:00:00Z`,
        patient_treatment_id: session,
      });
      return flow.last('.data.id');
    };
    // A `why` they cannot read: refused, whether overwritten or cleared; the title stays theirs
    const worded = await handTask('Call Neha', WHY);
    flow.as('marketing');
    for (const why of ['Called her', null]) {
      await flow.expect(403, `marketing sends why ${why}`, 'PATCH', `/app/tasks/${worded}`, {
        why,
      });
      flow.expectValue(
        'refused: the field needs a permission',
        '.error.reason',
        'field_permission_required',
      );
    }
    await flow.expect(200, 'marketing renames it', 'PATCH', `/app/tasks/${worded}`, {
      title: 'Call Neha back',
    });
    flow.as('owner');
    await flow.expect(200, 'the owner opens it', 'GET', `/app/tasks/${worded}`);
    flow.expectValue('the reason is untouched', '.data.why', WHY);
    flow.expectValue('the new title', '.data.title', 'Call Neha back');
    // An earlier attempt's words stay when Marketing closes it without words of its own
    await flow.expect(200, 'no answer, with a note', 'POST', `/app/tasks/${worded}/resolve`, {
      outcome: 'no_answer',
      note: ATTEMPT,
    });
    flow.as('marketing');
    await flow.expect(200, 'marketing closes it', 'POST', `/app/tasks/${worded}/resolve`, {
      outcome: 'done',
    });
    flow.as('owner');
    await flow.expect(200, 'the owner opens it', 'GET', `/app/tasks/${worded}`);
    // TR25: the note kept may be an earlier attempt's, beside Marketing's close
    flow.expectValue('the earlier attempt note kept', '.data.note', ATTEMPT);
    flow.expectValue('closed', '.data.status', 'done');
    // No words at all: the outcome is kept from Marketing, but nothing was withheld
    const bare = await handTask('Send Neha the map');
    flow.as('marketing');
    await flow.expect(200, 'marketing closes it', 'POST', `/app/tasks/${bare}/resolve`, {
      outcome: 'done',
    });
    await flow.expect(200, 'marketing opens it', 'GET', `/app/tasks/${bare}`);
    flow.expectValue('no outcome shown', '.data.outcome', 'null');
    flow.expectValue('nothing said hidden', '.data.is_why_hidden', false);
    flow.as('owner');
    await flow.expect(200, 'the owner opens it', 'GET', `/app/tasks/${bare}`);
    flow.expectValue('the owner reads the outcome', '.data.outcome', 'done');
  });

  it('A-1e (iteration 16 TR25, bug 138): a close by someone who may not read the earlier note adds to it, never replaces it', async () => {
    const CLINICAL = 'Rash on the chin after the glycolic peel';
    // A clinic may let its Accountant work tasks — they still may not read a session or check-in
    await operatorQuery`
      INSERT INTO tenancy.role_permissions (role_id, permission_code)
      SELECT id, code FROM tenancy.roles, unnest(ARRAY['task:read', 'task:update']) AS code
      WHERE public_id = ${fixture.roles.accountant}
      ON CONFLICT DO NOTHING`;
    await invalidateOrganizationPermissions(fixture.organization.publicId);
    flow.as('owner');
    const mira = await patient('Mira');
    await flow.expect(200, 'a session', 'POST', `/app/patients/${mira.file}/treatments`, {
      name: TREATMENT,
    });
    const session = flow.last('.data.id');
    const checkInId = await checkIn(mira.file, { feel: 'worse', score: 3 });
    const handTask = async (title: string, link: Record<string, string>, why?: string) => {
      flow.as('owner');
      await flow.expect(200, title, 'POST', '/app/tasks', {
        title,
        ...(why ? { why } : {}),
        owner_membership_id: fixture.members.marketing.membershipPublicId,
        due_at: `${day}T05:00:00Z`,
        ...link,
      });
      return flow.last('.data.id');
    };
    const owner = async (id: string) => {
      flow.as('owner');
      await flow.expect(200, 'the owner opens it', 'GET', `/app/tasks/${id}`);
    };

    // The owner's clinical note on a no-answer, then Marketing closes with its own words
    const call = await handTask('Call Mira', { patient_treatment_id: session });
    await flow.expect(200, 'no answer', 'POST', `/app/tasks/${call}/resolve`, {
      outcome: 'no_answer',
      note: CLINICAL,
    });
    flow.as('marketing');
    await flow.expect(200, 'marketing closes it', 'POST', `/app/tasks/${call}/resolve`, {
      outcome: 'done',
      note: 'Called',
    });
    await flow.expect(200, 'marketing opens it', 'GET', `/app/tasks/${call}`);
    flow.expectValue('marketing reads no note', '.data.note', 'null');
    await owner(call);
    flow.expectValue(
      'the owner reads both',
      '.data.note',
      `${CLINICAL}\n— later attempt —\nCalled`,
    );

    // A restricted no-answer over an earlier no-answer note keeps it too
    const retry = await handTask('Call Mira again', { patient_treatment_id: session });
    await flow.expect(200, 'no answer', 'POST', `/app/tasks/${retry}/resolve`, {
      outcome: 'no_answer',
      note: CLINICAL,
    });
    flow.as('accountant');
    await flow.expect(200, 'no answer again', 'POST', `/app/tasks/${retry}/resolve`, {
      outcome: 'no_answer',
      note: 'Rang twice',
    });
    await owner(retry);
    flow.expectValue(
      'both attempts kept',
      '.data.note',
      `${CLINICAL}\n— later attempt —\nRang twice`,
    );
    // No room left beside the earlier words: refused with a fixed message that tells nothing of
    // the hidden note's length (TR26), nothing cut
    flow.as('marketing');
    await flow.expect(400, 'a note too long to fit', 'POST', `/app/tasks/${retry}/resolve`, {
      outcome: 'done',
      note: 'x'.repeat(250),
    });
    const refusal = JSON.stringify(flow.lastBody());
    expect(refusal).toContain('"field":"note"');
    expect(refusal).not.toMatch(/"max"|\bat most \d/);
    await owner(retry);
    flow.expectValue(
      'the words untouched',
      '.data.note',
      `${CLINICAL}\n— later attempt —\nRang twice`,
    );
    // The owner's own close replaces, as before
    await flow.expect(200, 'the owner closes it', 'POST', `/app/tasks/${retry}/resolve`, {
      outcome: 'done',
      note: 'Spoke to her',
    });
    flow.expectValue('the owner writes over', '.data.note', 'Spoke to her');

    // A `why` is refused only over stored words: a linked task with none takes one
    for (const [label, link] of [
      ['session', { patient_treatment_id: session }],
      ['check-in', { patient_check_in_id: checkInId }],
    ] as const) {
      const bare = await handTask(`Send Mira the map (${label})`, link);
      const worded = await handTask(`Ask Mira (${label})`, link, CLINICAL);
      for (const role of ['accountant', 'marketing'] as const) {
        flow.as(role);
        await flow.expect(403, `${role}: why over words`, 'PATCH', `/app/tasks/${worded}`, {
          why: 'Called',
        });
        flow.expectValue('refused', '.error.reason', 'field_permission_required');
      }
      flow.as('accountant');
      await flow.expect(200, 'accountant adds a why', 'PATCH', `/app/tasks/${bare}`, {
        why: 'Bring the parking pass',
      });
      await owner(bare);
      flow.expectValue('the why taken', '.data.why', 'Bring the parking pass');
      await owner(worded);
      flow.expectValue('the words untouched', '.data.why', CLINICAL);
    }
  });

  it('A-2 (bug 28): a call-back closes with the review or check-in it is about', async () => {
    flow.as('owner');
    const kavya = await patient('Kavya');
    const rohan = await patient('Rohan');
    const isha = await patient('Isha');
    const deleted = await review(kavya.file, 1);
    const corrected = await review(rohan.file, 1);
    const better = await checkIn(isha.file, { feel: 'worse', score: 2 });
    await runTaskRules();
    for (const person of [kavya, rohan, isha]) {
      await openTasks('call_back', `contact_id=${person.contact}`);
      flow.expectValue('a call-back while it is low', COUNT, 1);
    }

    await flow.expect(200, 'still low', 'PATCH', `${reviews(rohan.file)}/${corrected}`, {
      rating: 2,
    });
    await openTasks('call_back', `contact_id=${rohan.contact}`);
    flow.expectValue('says the rating it has now', '.data[0].why', 'Google review, 2/5');

    await flow.expect(204, 'delete', 'DELETE', `${reviews(kavya.file)}/${deleted}?reason=mistake`);
    await flow.expect(200, '5 stars', 'PATCH', `${reviews(rohan.file)}/${corrected}`, {
      rating: 5,
    });
    await flow.expect(200, 'better', 'PATCH', `/app/patients/${isha.file}/check-ins/${better}`, {
      feel: 'better',
      score: 9,
    });
    await runTaskRules();
    for (const person of [kavya, rohan, isha]) {
      await openTasks('call_back', `contact_id=${person.contact}`);
      flow.expectValue('no call-back left', COUNT, 0);
    }

    await flow.expect(200, 'undo it', 'POST', `${reviews(kavya.file)}/${deleted}/restore`);
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('the undo brings the call-back back', COUNT, 1);
    await runTaskRules();
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('and it stays', COUNT, 1);

    await flow.expect(
      204,
      'delete the file',
      'DELETE',
      `/app/patients/${kavya.file}?reason=mistake`,
    );
    await runTaskRules();
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('a deleted patient is not called back', COUNT, 0);
    await flow.expect(200, 'undo that', 'POST', `/app/patients/${kavya.file}/restore`);
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('the file back, its call-back back', COUNT, 1);

    // The undo landed while a run was closing it: the next run opens it again
    await operatorQuery`
      UPDATE app.tasks SET status = 'done', outcome = 'done', resolved_at = now(),
        is_resolved_automatically = true
      WHERE rule_key = 'call_back' AND status = 'open'
        AND contact_id = (SELECT id FROM app.contacts WHERE public_id = ${kavya.contact})`;
    await runTaskRules();
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('the next run opens it again', COUNT, 1);

    await finishTask('call_back', `contact_id=${kavya.contact}`);
    await flow.expect(
      204,
      'delete again',
      'DELETE',
      `${reviews(kavya.file)}/${deleted}?reason=mistake`,
    );
    await flow.expect(200, 'undo again', 'POST', `${reviews(kavya.file)}/${deleted}/restore`);
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('a call that was made is not asked for again', COUNT, 0);

    // A second low rating after the first call: its own call-back comes back with the undo
    const again = `${reviews(kavya.file)}/${deleted}`;
    await flow.expect(200, 'good', 'PATCH', again, { rating: 5 });
    await flow.expect(200, 'low again', 'PATCH', again, { rating: 2 });
    await flow.expect(204, 'delete', 'DELETE', `${again}?reason=mistake`);
    await runTaskRules();
    await flow.expect(200, 'undo', 'POST', `${again}/restore`);
    await openTasks('call_back', `contact_id=${kavya.contact}`);
    flow.expectValue('the second call-back is back', COUNT, 1);
  });

  it(
    'A-3 (bug 50): a finished visit task stays finished until the visit gets a new time',
    async () => {
      flow.as('owner');
      const kavya = await contact('Kavya');
      const visit = await book(kavya, day, '11:00');
      const filter = `appointment_id=${visit}`;
      await place(visit, 'soon');
      await runTaskRules();
      await finishTask('confirm', filter);
      await flow.expect(200, 'a note', 'PATCH', `/app/appointments/${visit}`, {
        notes: 'Bring old reports',
      });
      await runTaskRules();
      await openTasks('confirm', filter);
      flow.expectValue('a note does not ask again', COUNT, 0);

      await flow.expect(200, 'moved', 'PATCH', `/app/appointments/${visit}`, {
        appointment_date: laterDay,
        start_time: '12:00',
      });
      await place(visit, 'soon');
      await runTaskRules();
      await finishTask('confirm', filter);

      await move(visit, 'cancel', { cancel_reason: 'patient_asked' });
      await operatorQuery`UPDATE app.appointments SET appointment_date = ${day}, start_time = '12:30' WHERE public_id = ${visit}`;
      await move(visit, 'reinstate');
      await place(visit, 'soon');
      await runTaskRules();
      await openTasks('confirm', filter);
      flow.expectValue('booked again, asked again', COUNT, 1);

      // Moved within the day: the due moment stays, the task still says the new time
      const same = await book(await contact('Sam'), day, '14:00', {
        doctor_membership_id: fixture.members.admin.membershipPublicId,
      });
      await place(same, 'soon');
      await runTaskRules();
      await openTasks('confirm', `appointment_id=${same}`);
      const old = flow.last('.data[0].id');
      await operatorQuery`
      UPDATE app.appointments SET slot_set_at = now(), start_time = start_time + interval '15 minutes'
      WHERE public_id = ${same}`;
      await runTaskRules();
      await openTasks('confirm', `appointment_id=${same}`);
      flow.expectValue(
        'one task, a fresh one',
        `[(.data | length), (.data[0].id != "${old}")] | map(tostring) | join(",")`,
        '1,true',
      );

      // Moved to another branch at the same time: the task goes along, and is finished once
      const fresh = flow.last('.data[0].id');
      await operatorQuery`UPDATE app.appointments SET slot_set_at = now() WHERE public_id = ${same}`;
      await runTaskRules();
      await openTasks('confirm', `appointment_id=${same}`);
      flow.expectValue('the same task', '.data[0].id', fresh);
      await finishTask('confirm', `appointment_id=${same}`);
      await runTaskRules();
      await openTasks('confirm', `appointment_id=${same}`);
      flow.expectValue('it stays finished', COUNT, 0);

      // The other two tasks of a visit. A visit at 00:00 today is late only from 00:15 clinic time,
      // so a run in the day's first minutes waits for that moment instead of failing
      await clinicMinutePassed(16);
      const late = await book(await contact('Late'), day, '12:00');
      await place(late, 'today');
      await runTaskRules();
      await finishTask('arrive', `appointment_id=${late}`);
      await flow.expect(200, 'a note', 'PATCH', `/app/appointments/${late}`, {
        notes: 'In traffic',
      });
      await runTaskRules();
      await openTasks('arrive', `appointment_id=${late}`);
      flow.expectValue('arrive stays finished', COUNT, 0);
      await move(late, 'check-in');
      await move(late, 'undo-check-in');
      await runTaskRules();
      await finishTask('arrive', `appointment_id=${late}`); // checked in by mistake: awaited again
      await move(late, 'no-show');
      await runTaskRules();
      await finishTask('rebook', `appointment_id=${late}`);
      await flow.expect(200, 'a note', 'PATCH', `/app/appointments/${late}`, {
        notes: 'Will call',
      });
      await runTaskRules();
      await openTasks('rebook', `appointment_id=${late}`);
      flow.expectValue('rebook stays finished', COUNT, 0);
    },
    20 * 60_000,
  ); // up to 16 minutes in the first quarter hour after clinic midnight

  it('A-3 (bug 50): an aftercare call made is not asked for again by an edit of the session', async () => {
    flow.as('owner');
    const om = await patient('Om');
    await flow.expect(200, 'a session', 'POST', `/app/patients/${om.file}/treatments`, {
      name: 'Laser',
      aftercare_call: 'next_day',
    });
    const session = flow.last('.data.id');
    await runTaskRules();
    await finishTask('aftercare', `contact_id=${om.contact}`, 'log_check_in');
    await flow.expect(200, 'a remark', 'PATCH', `/app/patients/${om.file}/treatments/${session}`, {
      remark: 'Slight redness',
    });
    await runTaskRules();
    await openTasks('aftercare', `contact_id=${om.contact}`);
    flow.expectValue('stays finished', COUNT, 0);
    await flow.expect(
      200,
      'a later call',
      'PATCH',
      `/app/patients/${om.file}/treatments/${session}`,
      {
        aftercare_call: 'in_two_days',
      },
    );
    await runTaskRules();
    await openTasks('aftercare', `contact_id=${om.contact}`);
    flow.expectValue('another day is another call', COUNT, 1);
  });

  it('A-5 (bug 34): the undo of a check-in puts the status back', async () => {
    flow.as('front_desk');
    const unconfirmed = await book(await contact('Una'), day, '13:00');
    const confirmed = await book(await contact('Connie'), day, '13:30');
    await move(confirmed, 'confirm');
    await place(unconfirmed, 'today', '00:30');
    await place(confirmed, 'today', '01:00');
    for (const [visit, status] of [
      [unconfirmed, 'scheduled'],
      [confirmed, 'confirmed'],
      [unconfirmed, 'scheduled'],
    ]) {
      await move(visit!, 'check-in');
      await move(visit!, 'undo-check-in');
      flow.expectValue(`back to ${status}`, STATUS, status!);
    }
    const inClinic = await walkIn(await contact('Wendy'));
    await move(inClinic, 'undo-check-in');
    flow.expectValue('a walk-in came in person', STATUS, 'confirmed');
    // Checked in by the release before this one: nothing says it was confirmed
    await move(unconfirmed, 'check-in');
    await operatorQuery`UPDATE app.appointments SET status_before_check_in = NULL WHERE public_id = ${unconfirmed}`;
    await move(unconfirmed, 'undo-check-in');
    flow.expectValue('unknown is not confirmed', STATUS, 'scheduled');
    const olderWalkIn = await walkIn(await contact('Wilma'));
    await operatorQuery`UPDATE app.appointments SET status_before_check_in = NULL WHERE public_id = ${olderWalkIn}`;
    await move(olderWalkIn, 'undo-check-in');
    flow.expectValue('but a walk-in came', STATUS, 'confirmed');
  });

  it('A-6 (bug 37): a walk-in moved to another day holds its time', async () => {
    flow.as('owner');
    const rohan = await walkIn(await contact('Rohan'));
    await move(rohan, 'undo-check-in');
    await flow.expect(200, 'moved', 'PATCH', `/app/appointments/${rohan}`, {
      appointment_date: day,
      start_time: '16:00',
    });
    flow.expectValue('a planned booking now', '.data.is_walk_in', false);
    await flow.expect(
      200,
      'the free times',
      'GET',
      `/app/appointments/slots?branch_id=${branch}&doctor_membership_id=${doctor}&appointment_date=${day}&duration_minutes=30`,
    );
    flow.expectValue(
      '16:00 is not free',
      '[.data.slots[].start_time] | index("16:00") == null',
      true,
    );
    await flow.expect(
      409,
      'the same time for Riya',
      'POST',
      '/app/appointments',
      booking(await contact('Riya'), day, '16:00'),
    );
    flow.expectValue('taken', '.error.reason', 'slot_taken');

    const second = await walkIn(await contact('Sana'));
    await move(second, 'undo-check-in');
    await flow.expect(409, 'nor onto a taken time', 'PATCH', `/app/appointments/${second}`, {
      appointment_date: day,
      start_time: '16:00',
    });
    flow.expectValue('taken', '.error.reason', 'slot_taken');
  });

  it('A-9 (bug 37): walk-ins moved before the fix hold their time, unless another booking has it', async () => {
    flow.as('owner');
    const free = await book(await contact('Freya'), laterDay, '14:00');
    const clashing = await book(await contact('Clara'), laterDay, '15:00');
    const untouched = await walkIn(await contact('Uma'));
    // As the previous release left them
    await operatorQuery`
      UPDATE app.appointments SET is_walk_in = true, move_count = 1
      WHERE public_id IN (${free}, ${clashing})`;
    await book(await contact('Holder'), laterDay, '15:00');

    const states = async () =>
      (
        await operatorQuery<{ state: string }[]>`
          SELECT is_walk_in || ' ' || updated_at AS state FROM app.appointments
          WHERE public_id IN (${free}, ${clashing}, ${untouched})
          ORDER BY array_position(ARRAY[${free}, ${clashing}, ${untouched}]::text[], public_id::text)`
      ).map((row) => row.state);
    const before = await states();
    await repair();
    const after = await states();
    expect(after[0]).toMatch(/^false /);
    expect(after.slice(1), 'the clash and a walk-in never moved stay').toEqual(before.slice(1));
    await repair();
    expect(await states(), 'a second run changes nothing').toEqual(after);
    await flow.expect(
      409,
      'its time is held now',
      'POST',
      '/app/appointments',
      booking(await contact('Late'), laterDay, '14:00'),
    );
  });

  it('A-7 (bug 38): a far-away date is a clear 400, never a server error', async () => {
    flow.as('owner');
    for (const path of [
      '/app/appointments?appointment_date_from=9999-12-31&appointment_date_to=9999-12-31',
      '/app/appointments/daily-counts?date_from=9999-12-31&date_to=9999-12-31',
      `/app/appointments/slots?branch_id=${branch}&doctor_membership_id=${doctor}&appointment_date=9999-12-31&duration_minutes=30`,
    ]) {
      await flow.expect(400, 'year 9999', 'GET', path);
    }
    for (const path of [
      '/app/appointments?appointment_date_from=2199-12-31&appointment_date_to=2199-12-31',
      '/app/appointments/daily-counts?date_from=2199-12-31&date_to=2199-12-31',
    ]) {
      await flow.expect(200, 'the last day there is', 'GET', path);
    }
  });

  it('A-4 (bug 33): nobody is booked with a doctor who is not active', async () => {
    flow.as('owner');
    const rohan = await contact('Rohan');
    const visit = await book(rohan, day, '10:30');
    const cancelled = await book(await contact('Cara'), day, '17:00');
    await move(cancelled, 'cancel', { cancel_reason: 'patient_asked' });
    const slots = `/app/appointments/slots?branch_id=${branch}&doctor_membership_id=${doctor}&appointment_date=${laterDay}&duration_minutes=30`;
    await setMemberStatus('doctor', 'suspended');

    const refused = async (label: string, method: 'POST' | 'PATCH', path: string, body = {}) => {
      await flow.expect(400, label, method, path, body);
      flow.expectValue(
        `${label}: the doctor is named`,
        '.error.errors[0].field',
        'doctor_membership_id',
      );
    };
    await refused(
      'a new booking',
      'POST',
      '/app/appointments',
      booking(await contact('New'), laterDay, '11:30'),
    );
    await refused('a move', 'PATCH', `/app/appointments/${visit}`, {
      appointment_date: laterDay,
      start_time: '11:30',
    });
    await refused('a copy', 'POST', `/app/appointments/${visit}/copy`, {
      appointment_date: laterDay,
      start_time: '11:30',
    });
    await refused('bringing back a cancel', 'POST', `/app/appointments/${cancelled}/reinstate`);
    await flow.expect(200, 'the free times', 'GET', slots);
    flow.expectValue(
      'none, and why',
      '[.data.is_open, .data.closed_reason, (.data.slots | length)] | map(tostring) | join(",")',
      'false,doctor_inactive,0',
    );
    await flow.expect(200, 'a note still saves', 'PATCH', `/app/appointments/${visit}`, {
      notes: 'Doctor away',
    });
    await flow.expect(200, 'with another doctor', 'PATCH', `/app/appointments/${visit}`, {
      appointment_date: laterDay,
      start_time: '11:30',
      doctor_membership_id: fixture.members.admin.membershipPublicId,
    });

    await setMemberStatus('doctor', 'active');
    await flow.expect(200, 'back at work', 'GET', slots);
    flow.expectValue('free times again', '.data.is_open', true);
    await move(cancelled, 'reinstate');

    await setMemberStatus('therapist', 'suspended');
    const therapist = fixture.members.therapist.membershipPublicId;
    await flow.expect(400, 'nor a therapist', 'PATCH', `/app/appointments/${cancelled}`, {
      therapist_membership_id: therapist,
    });
    flow.expectValue('named', '.error.errors[0].field', 'therapist_membership_id');
    await setMemberStatus('therapist', 'active');
    await flow.expect(200, 'a therapist on it', 'PATCH', `/app/appointments/${cancelled}`, {
      therapist_membership_id: therapist,
    });
    await setMemberStatus('therapist', 'suspended');
    await flow.expect(200, 'the copy', 'POST', `/app/appointments/${cancelled}/copy`, {
      appointment_date: laterDay,
      start_time: '12:30',
    });
    flow.expectValue('leaves out a therapist who is away', '.data.therapist_membership_id', 'null');
    await setMemberStatus('therapist', 'active');

    // One who has left: the booking still names them
    await flow.expect(
      204,
      'the therapist leaves',
      'DELETE',
      `/tenancy/organization/memberships/${therapist}?reason=not_needed`,
    );
    await flow.expect(
      200,
      'their free times',
      'GET',
      `/app/appointments/slots?branch_id=${branch}&doctor_membership_id=${therapist}&appointment_date=${laterDay}&duration_minutes=30`,
    );
    flow.expectValue('none, and why', '.data.closed_reason', 'doctor_inactive');
  });
});
