import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import { queueBookingMessages } from '@/domains/app/sub-domains/tasks/workers/task-rules-messages.processor.js';
import { createWorkerTaskRulesRepository } from '@/domains/app/sub-domains/tasks/task-rules.repository.js';
import { createWorkerTaskRuleMessagesRepository } from '@/domains/app/sub-domains/tasks/task-rule-messages.repository.js';

/** The reason a stopped booking message's resend is refused with. */
const STOPPED_REASON = 'message_stopped';

/**
 * Bug 104 (iteration 23): a booking message the app stopped (WC-7 — the visit was cancelled,
 * missed, moved or removed) is never put back in the queue by `POST …/resend`; a message whose
 * visit is still as booked that truly failed still is — also when a cancel and a resend are saved
 * at the same moment, and on a double click.
 */
describe('Contact activity — resend of a booking message (bug 104)', () => {
  const S = String(Date.now());
  const digits = `7${S.slice(-7)}`;
  const lastName = `r${S}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let organizationPublicId = '';
  let vesu = '';
  let doctor = '';
  let days: string[] = [];
  let contactCount = 0;

  /** `count` working dates (Monday–Saturday) from today + `from`, in the fixture's time zone. */
  function workDays(from: number, count: number): string[] {
    const timeZone = fixture.organization.timezone;
    const found: string[] = [];
    for (let offset = from; found.length < count && offset < from + 30; offset += 1) {
      const at = new Date(Date.now() + offset * 86_400_000);
      if (new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at) !== 'Sun') {
        found.push(new Intl.DateTimeFormat('en-CA', { timeZone }).format(at));
      }
    }
    return found;
  }

  /** A contact of this run with its own number. */
  async function person(firstName: string): Promise<string> {
    contactCount += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: lastName,
      phones: [{ phone: `+91${digits}${String(contactCount).padStart(2, '0')}`, is_primary: true }],
    });
    return flow.last('.data.id');
  }

  /** The organization's rules run (TK4), as the worker runs it — it writes the confirm request. */
  function runRules() {
    return runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (handle) => runTaskRulesJob({ databaseHandle: handle, organizationPublicId }),
    });
  }

  /** Books a new contact at Vesu with the doctor and waits for its confirm request. */
  async function bookWithMessage(
    firstName: string,
    date: string,
    start: string,
  ): Promise<{ contact: string; booking: string; message: string }> {
    flow.as('owner');
    const contact = await person(firstName);
    await flow.expect(200, `book ${firstName}`, 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: doctor,
      appointment_date: date,
      start_time: start,
      service_label: 'Consultation',
    });
    const booking = flow.last('.data.id');
    await runRules();
    const rows = await messageRows(booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:queued',
    ]);
    return { contact, booking, message: rows[0]?.public_id ?? '' };
  }

  /** The app's messages about a booking, oldest first. */
  function messageRows(booking: string) {
    return operatorQuery<
      {
        public_id: string;
        automation_kind: string;
        delivery_status: string;
        failure_reason: string | null;
      }[]
    >`
      SELECT activity.public_id, activity.automation_kind, activity.delivery_status,
        activity.failure_reason
      FROM app.contact_activities activity
      JOIN app.appointments visit ON visit.id = activity.appointment_id
      WHERE visit.public_id = ${booking} AND activity.automation_kind IS NOT NULL
      ORDER BY activity.id
    `;
  }

  /** One message's delivery status and failure reason, as `status,reason`. */
  async function messageState(message: string): Promise<string> {
    const rows = await operatorQuery<{ state: string }[]>`
      SELECT delivery_status || ',' || coalesce(failure_reason, 'none') AS state
      FROM app.contact_activities WHERE public_id = ${message}
    `;
    return rows[0]?.state ?? 'missing';
  }

  /** The provider's own failure (the messaging service marks it) — not the app's stop. */
  async function failForReal(message: string): Promise<void> {
    await operatorQuery`
      UPDATE app.contact_activities SET delivery_status = 'failed',
        failure_reason = 'Number not on WhatsApp', failed_at = now()
      WHERE public_id = ${message}
    `;
  }

  /** `POST …/resend` as the flow's member; asserts the status. */
  async function resend(
    target: { contact: string; message: string },
    status: number,
    label: string,
  ): Promise<void> {
    await flow.expect(
      status,
      label,
      'POST',
      `/app/contacts/${target.contact}/activities/${target.message}/resend`,
    );
  }

  /** A refused resend: 409 with the stopped reason, the message still stopped. */
  async function expectStoppedRefusal(
    target: { contact: string; message: string },
    label: string,
  ): Promise<void> {
    await resend(target, 409, label);
    flow.expectValue(`${label}: reason`, '.error.reason', STOPPED_REASON);
    expect(await messageState(target.message)).toMatch(/^failed,/);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    organizationPublicId = fixture.organization.publicId;
    vesu = fixture.branches.vesu;
    doctor = fixture.members.doctor.membershipPublicId;
    days = workDays(3, 7);
    // The day-before reminder is due from midnight, so a booking made "tomorrow" gets it at once.
    await flow.expect(200, 'reminder hour 0', 'PATCH', '/tenancy/organization/settings', {
      reminder_hour: 0,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('a cancel stops the confirm request — its resend is a 409 message_stopped, it stays stopped', async () => {
    const target = await bookWithMessage('Meera', days[0] ?? '', '10:00');
    await flow.expect(200, 'cancel', 'POST', `/app/appointments/${target.booking}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    expect(await messageState(target.message)).toBe('failed,reminder_stopped');
    flow.as('front_desk');
    await expectStoppedRefusal(target, 'resend after a cancel');
    expect(await messageState(target.message)).toBe('failed,reminder_stopped');
    // A Retry from a tab opened before the cancel, a second time: still refused.
    await expectStoppedRefusal(target, 'resend again after a cancel');
  });

  it('a cancelled visit refuses a resend of its message that truly failed before the cancel', async () => {
    const target = await bookWithMessage('Nisha', days[0] ?? '', '10:30');
    await failForReal(target.message);
    await flow.expect(200, 'cancel', 'POST', `/app/appointments/${target.booking}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    expect(await messageState(target.message)).toBe('failed,Number not on WhatsApp');
    await expectStoppedRefusal(target, 'resend a real failure of a cancelled visit');
  });

  it('a no-show stops the message — its resend is refused', async () => {
    const target = await bookWithMessage('Omana', days[0] ?? '', '11:00');
    // The visit's start has passed (a no-show waits for it): the day before yesterday.
    await operatorQuery`
      UPDATE app.appointments SET appointment_date = (now() AT TIME ZONE 'UTC')::date - 2
      WHERE public_id = ${target.booking}
    `;
    await flow.expect(200, 'no-show', 'POST', `/app/appointments/${target.booking}/no-show`);
    expect(await messageState(target.message)).toBe('failed,reminder_stopped');
    await expectStoppedRefusal(target, 'resend after a no-show');
  });

  it('a move stops the old message — its resend is refused; the new message truly failing resends', async () => {
    const target = await bookWithMessage('Pooja', days[0] ?? '', '11:30');
    await flow.expect(200, 'move to 12:30', 'PATCH', `/app/appointments/${target.booking}`, {
      start_time: '12:30',
    });
    expect(await messageState(target.message)).toBe('failed,reminder_stopped');
    await expectStoppedRefusal(target, 'resend the message of the old time');

    // A real failure of the old message (made before the move) is refused too.
    await failForReal(target.message);
    await expectStoppedRefusal(target, 'resend a real failure from before the move');

    await runRules();
    const rows = await messageRows(target.booking);
    expect(rows).toHaveLength(2);
    // The new time's message replaced it: the old one stays refused, now as replaced.
    await resend(target, 409, 'resend the old time’s message after the new one is written');
    flow.expectValue('old time after the new message: reason', '.error.reason', 'message_replaced');
    const fresh = { contact: target.contact, message: rows[1]?.public_id ?? '' };
    await failForReal(fresh.message);
    await resend(fresh, 200, 'resend the new time’s message that truly failed');
    expect(await messageState(fresh.message)).toBe('queued,none');
  });

  it('a deleted visit refuses the resend of its message', async () => {
    const target = await bookWithMessage('Qamar', days[0] ?? '', '13:00');
    await failForReal(target.message);
    await flow.expect(
      204,
      'delete the visit',
      'DELETE',
      `/app/appointments/${target.booking}?reason=mistake`,
    );
    await expectStoppedRefusal(target, 'resend after a delete');
  });

  it('old data: a message stopped before the fix (failed, reminder_stopped) is refused', async () => {
    const target = await bookWithMessage('Rekha', days[1] ?? '', '10:00');
    // Written by the stop of an older server: the visit itself is still booked.
    await operatorQuery`
      UPDATE app.contact_activities SET delivery_status = 'failed',
        failure_reason = 'reminder_stopped', failed_at = now()
      WHERE public_id = ${target.message}
    `;
    await expectStoppedRefusal(target, 'resend an old stopped message');
    expect(await messageState(target.message)).toBe('failed,reminder_stopped');
  });

  it('a real failure of a visit still as booked resends (200)', async () => {
    const target = await bookWithMessage('Sara', days[1] ?? '', '10:30');
    await failForReal(target.message);
    await resend(target, 200, 'resend a real failure');
    flow.expectValue(
      'resent: queued, failure cleared',
      '[.data.delivery_status, (.data.failure_reason // "none")] | join(",")',
      'queued,none',
    );
  });

  it('double click: two resends at once — one 200, the other 409 transition_not_allowed', async () => {
    const target = await bookWithMessage('Tara', days[1] ?? '', '11:00');
    await failForReal(target.message);
    const first = new AppFlow(app, fixture).as('owner');
    const second = new AppFlow(app, fixture).as('front_desk');
    const path = `/app/contacts/${target.contact}/activities/${target.message}/resend`;
    const answers = await Promise.all([first.call('POST', path), second.call('POST', path)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const refused = answers.find((answer) => answer.status === 409);
    expect((refused?.body as { error?: { reason?: string } } | undefined)?.error?.reason).toBe(
      'transition_not_allowed',
    );
    expect(await messageState(target.message)).toBe('queued,none');
    expect(await messageRows(target.booking)).toHaveLength(1);
  });

  it('two people at once: a cancel and a resend saved at the same moment never leave the message queued for a cancelled visit', async () => {
    const starts = ['12:00', '12:30', '13:00', '13:30', '14:00', '14:30'];
    for (const [index, start] of starts.entries()) {
      const target = await bookWithMessage(`Usha${index}`, days[2] ?? '', start);
      await failForReal(target.message);
      const desk = new AppFlow(app, fixture).as('front_desk');
      const owner = new AppFlow(app, fixture).as('owner');
      const cancel = desk.call('POST', `/app/appointments/${target.booking}/cancel`, {
        cancel_reason: 'patient_asked',
      });
      const retry = owner.call(
        'POST',
        `/app/contacts/${target.contact}/activities/${target.message}/resend`,
      );
      const [cancelled, resent] = await Promise.all([cancel, retry]);
      expect(cancelled.status).toBe(200);
      expect([200, 409]).toContain(resent.status);
      const state = await messageState(target.message);
      // Resend first: the cancel then stops it; cancel first: the resend is refused.
      expect(state).not.toMatch(/^queued/);
      if (resent.status === 409) {
        expect((resent.body as { error?: { reason?: string } } | undefined)?.error?.reason).toBe(
          STOPPED_REASON,
        );
      } else {
        expect(state).toBe('failed,reminder_stopped');
      }
    }
  });

  /**
   * Runs the organization's rules job in a transaction that begins BEFORE `write` saves, then lets
   * it finish — its messages carry a `created_at` earlier than the write.
   */
  async function runRulesAround(write: () => Promise<void>): Promise<void> {
    let started: () => void = () => {};
    const jobStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release: () => void = () => {};
    const writeSaved = new Promise<void>((resolve) => {
      release = resolve;
    });
    const job = runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: async (handle) => {
        await handle.execute(sql`select now()`);
        started();
        await writeSaved;
        return runTaskRulesJob({ databaseHandle: handle, organizationPublicId });
      },
    });
    await jobStarted;
    try {
      await write();
    } finally {
      release();
    }
    await job;
  }

  it('a deleted visit restored starts its messages over — a new confirm, the old one still refused', async () => {
    const target = await bookWithMessage('Vani', days[3] ?? '', '10:00');
    await flow.expect(
      204,
      'delete',
      'DELETE',
      `/app/appointments/${target.booking}?reason=mistake`,
    );
    expect(await messageState(target.message)).toBe('failed,reminder_stopped');
    await flow.expect(200, 'restore', 'POST', `/app/appointments/${target.booking}/restore`);
    flow.expectValue(
      'restored: messages start over',
      '[.data.status, .data.reminder_status, .data.is_confirmed_by_reply] | map(tostring) | join(",")',
      'scheduled,not_sent,false',
    );
    await runRules();
    const rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:failed',
      'booking_confirm:queued',
    ]);
    await expectStoppedRefusal(target, 'resend the message from before the delete');
  });

  it('a booking saved while a rules run was already open — its confirm truly fails and resends', async () => {
    flow.as('owner');
    const contact = await person('Wafa');
    let booking = '';
    await runRulesAround(async () => {
      const desk = new AppFlow(app, fixture).as('owner');
      await desk.expect(200, 'book', 'POST', '/app/appointments', {
        contact_id: contact,
        branch_id: vesu,
        doctor_membership_id: doctor,
        appointment_date: days[3] ?? '',
        start_time: '13:00',
        service_label: 'Consultation',
      });
      booking = desk.last('.data.id');
    });
    const rows = await messageRows(booking);
    expect(rows).toHaveLength(1);
    const target = { contact, message: rows[0]?.public_id ?? '' };
    await failForReal(target.message);
    await resend(target, 200, 'resend a confirm written by a run that began before the booking');
  });

  it('a move saved while a rules run was already open — the new time’s confirm truly fails and resends', async () => {
    flow.as('owner');
    const contact = await person('Xena');
    await flow.expect(200, 'book', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: doctor,
      appointment_date: days[3] ?? '',
      start_time: '10:30',
      service_label: 'Consultation',
    });
    const booking = flow.last('.data.id');
    await runRulesAround(async () => {
      await new AppFlow(app, fixture)
        .as('owner')
        .expect(200, 'move', 'PATCH', `/app/appointments/${booking}`, { start_time: '12:30' });
    });
    const rows = await messageRows(booking);
    expect(rows).toHaveLength(1);
    const target = { contact, message: rows[0]?.public_id ?? '' };
    await failForReal(target.message);
    await resend(target, 200, 'resend the new time’s confirm that truly failed');
  });

  it('a cancel then a reinstate — the old message stays refused, the new one truly failing resends', async () => {
    const target = await bookWithMessage('Yamini', days[3] ?? '', '11:00');
    await flow.expect(200, 'cancel', 'POST', `/app/appointments/${target.booking}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    await flow.expect(200, 'reinstate', 'POST', `/app/appointments/${target.booking}/reinstate`);
    await expectStoppedRefusal(target, 'resend the old message after a reinstate');
    await runRules();
    const rows = await messageRows(target.booking);
    expect(rows).toHaveLength(2);
    const fresh = { contact: target.contact, message: rows[1]?.public_id ?? '' };
    await failForReal(fresh.message);
    await resend(fresh, 200, 'resend the new message after a reinstate');
    await expectStoppedRefusal(target, 'the old message still refused');
  });

  it('a confirmed visit — its confirm that truly failed resends', async () => {
    const target = await bookWithMessage('Zoya', days[3] ?? '', '11:30');
    await flow.expect(200, 'confirm', 'POST', `/app/appointments/${target.booking}/confirm`);
    await failForReal(target.message);
    await resend(target, 200, 'resend a confirmed visit’s real failure');
  });

  it('a move saved while a run that already read the old time is writing — no old-time message queued, the next run writes the new time', async () => {
    flow.as('owner');
    const contact = await person('Ananya');
    await flow.expect(200, 'book', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: doctor,
      appointment_date: days[3] ?? '',
      start_time: '14:00',
      service_label: 'Consultation',
    });
    const booking = flow.last('.data.id');
    const [visit] = await operatorQuery<{ id: string }[]>`
      SELECT id::text AS id FROM app.appointments WHERE public_id = ${booking}
    `;
    let read: () => void = () => {};
    const oldTimeRead = new Promise<void>((resolve) => {
      read = resolve;
    });
    let release: () => void = () => {};
    const moveSaved = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The run reads its confirm candidates (the visit at 14:00), then the desk moves it, then the
    // run writes what it read.
    const job = runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: async (handle) => {
        const candidates = await createWorkerTaskRuleMessagesRepository(
          handle,
        ).findConfirmRequestCandidates({
          organizationId: fixture.organization.id,
          timeZone: fixture.organization.timezone,
        });
        const plans = candidates
          .filter((booking) => booking.appointmentId === Number(visit?.id))
          .map((booking) => ({ booking, reminder: false }));
        expect(plans.map((plan) => plan.booking.visitTime)).toEqual(['14:00']);
        read();
        await moveSaved;
        return queueBookingMessages({
          repository: createWorkerTaskRulesRepository(handle),
          organizationId: fixture.organization.id,
          plans,
        });
      },
    });
    await oldTimeRead;
    try {
      await new AppFlow(app, fixture)
        .as('owner')
        .expect(200, 'move to 14:30', 'PATCH', `/app/appointments/${booking}`, {
          start_time: '14:30',
        });
    } finally {
      release();
    }
    expect(await job).toBe(0);
    const queuedOldTime = await operatorQuery<{ body: string }[]>`
      SELECT activity.body FROM app.contact_activities activity
      JOIN app.appointments visit ON visit.id = activity.appointment_id
      WHERE visit.public_id = ${booking} AND activity.delivery_status = 'queued'
    `;
    expect(queuedOldTime).toEqual([]);
    await flow.expect(200, 'read the visit', 'GET', `/app/appointments/${booking}`);
    flow.expectValue('the move’s reset stands', '.data.reminder_status', 'not_sent');
    await runRules();
    const rows = await operatorQuery<{ body: string; delivery_status: string }[]>`
      SELECT activity.body, activity.delivery_status FROM app.contact_activities activity
      JOIN app.appointments visit ON visit.id = activity.appointment_id
      WHERE visit.public_id = ${booking} AND activity.automation_kind IS NOT NULL
      ORDER BY activity.id
    `;
    expect(rows.map((row) => row.delivery_status)).toEqual(['queued']);
    expect(rows[0]?.body).toContain('at 14:30');
  });

  /** Puts a booking on tomorrow, booked days ago — its day-before reminder is due now. */
  async function makeTomorrow(booking: string): Promise<void> {
    await operatorQuery`
      UPDATE app.appointments
      SET appointment_date = ((now() AT TIME ZONE ${fixture.organization.timezone})::date + 1),
        created_at = now() - interval '3 days',
        updated_at = greatest(updated_at, now() - interval '3 days')
      WHERE public_id = ${booking}
    `;
  }

  /** The messaging service delivered it. */
  async function markSent(message: string): Promise<void> {
    await operatorQuery`
      UPDATE app.contact_activities SET delivery_status = 'sent' WHERE public_id = ${message}
    `;
  }

  /** A visit's `deleted,`-prefixed status, reminder status and "Replied Yes". */
  async function visitState(booking: string): Promise<string> {
    const rows = await operatorQuery<{ state: string }[]>`
      SELECT CASE WHEN deleted_at IS NOT NULL THEN 'deleted,' ELSE '' END || status || ','
        || reminder_status || ',' || is_confirmed_by_reply::text AS state
      FROM app.appointments WHERE public_id = ${booking}
    `;
    return rows[0]?.state ?? 'missing';
  }

  /** `can_resend` of one entry, as the single read and the stream list answer it. */
  async function canResend(target: { contact: string; message: string }): Promise<boolean> {
    await flow.expect(
      200,
      `read ${target.message}`,
      'GET',
      `/app/contacts/${target.contact}/activities/${target.message}`,
    );
    const single = flow.last('.data.can_resend');
    await flow.expect(200, 'read the stream', 'GET', `/app/contacts/${target.contact}/activities`);
    const listed = (flow.lastBody() as { data: { id: string; can_resend: boolean }[] }).data.find(
      (entry) => entry.id === target.message,
    )?.can_resend;
    expect(String(listed)).toBe(single);
    return single === 'true';
  }

  it('the reminder truly fails while the confirm went out — its resend is allowed', async () => {
    const target = await bookWithMessage('Bhavna', days[4] ?? '', '10:00');
    await markSent(target.message);
    await makeTomorrow(target.booking);
    await runRules();
    const rows = await messageRows(target.booking);
    expect(rows.map((row) => row.automation_kind)).toEqual(['booking_confirm', 'booking_reminder']);
    const reminder = { contact: target.contact, message: rows[1]?.public_id ?? '' };
    await failForReal(reminder.message);
    expect(await canResend(reminder)).toBe(true);
    await resend(reminder, 200, 'resend the reminder that truly failed');
  });

  it('a confirm that truly failed and was replaced by the day-before reminder — 409 message_replaced', async () => {
    const target = await bookWithMessage('Chitra', days[4] ?? '', '10:30');
    await failForReal(target.message);
    await makeTomorrow(target.booking);
    await runRules();
    const rows = await messageRows(target.booking);
    expect(rows.map((row) => row.automation_kind)).toEqual(['booking_confirm', 'booking_reminder']);
    expect(await canResend(target)).toBe(false);
    await resend(target, 409, 'resend the replaced confirm');
    flow.expectValue('replaced: reason', '.error.reason', 'message_replaced');
    expect(await messageState(target.message)).toBe('failed,Number not on WhatsApp');
  });

  it('a visit whose time has passed while still scheduled — its failed confirm is refused (message_stopped)', async () => {
    const target = await bookWithMessage('Deepa', days[5] ?? '', '10:00');
    await failForReal(target.message);
    expect(await canResend(target)).toBe(true);
    await operatorQuery`
      UPDATE app.appointments SET appointment_date = (now() AT TIME ZONE 'UTC')::date - 3
      WHERE public_id = ${target.booking}
    `;
    expect(await canResend(target)).toBe(false);
    await expectStoppedRefusal(target, 'resend the confirm of a visit already past');
  });

  it('a confirmed visit deleted then restored keeps its confirmation — no new confirm, its reminder follows', async () => {
    const target = await bookWithMessage('Esha', days[6] ?? '', '12:30');
    await flow.expect(200, 'confirm', 'POST', `/app/appointments/${target.booking}/confirm`);
    const confirmed = await visitState(target.booking);
    expect(confirmed).toMatch(/^confirmed,/);
    await flow.expect(
      204,
      'delete',
      'DELETE',
      `/app/appointments/${target.booking}?reason=mistake`,
    );
    await flow.expect(200, 'restore', 'POST', `/app/appointments/${target.booking}/restore`);
    expect(await visitState(target.booking)).toBe(confirmed);
    await runRules();
    expect(await messageRows(target.booking)).toHaveLength(1);
    await makeTomorrow(target.booking);
    await runRules();
    const rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:failed',
      'booking_reminder:queued',
    ]);
  });

  it('a confirmed visit whose queued day-before reminder its delete stopped gets a new reminder after the restore (review R3)', async () => {
    const target = await bookWithMessage('Zara', days[6] ?? '', '13:30');
    await markSent(target.message);
    await flow.expect(200, 'confirm', 'POST', `/app/appointments/${target.booking}/confirm`);
    await makeTomorrow(target.booking);
    await runRules();
    let rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:sent',
      'booking_reminder:queued',
    ]);
    expect(await visitState(target.booking)).toBe('confirmed,reminder_queued,false');
    await flow.expect(
      204,
      'delete',
      'DELETE',
      `/app/appointments/${target.booking}?reason=mistake`,
    );
    await flow.expect(200, 'restore', 'POST', `/app/appointments/${target.booking}/restore`);
    flow.expectValue('restored: still confirmed', '.data.status', 'confirmed');
    flow.expectValue('restored: the reminder owed again', '.data.reminder_status', 'not_sent');
    await runRules();
    rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:sent',
      'booking_reminder:failed',
      'booking_reminder:queued',
    ]);
    expect(await visitState(target.booking)).toBe('confirmed,reminder_queued,false');
    const stopped = { contact: target.contact, message: rows[1]?.public_id ?? '' };
    await expectStoppedRefusal(stopped, 'resend the reminder the delete stopped');
  });

  it('a confirmed visit whose day-before reminder already went is not reminded twice after a delete and restore (review R3)', async () => {
    const target = await bookWithMessage('Yamini', days[6] ?? '', '14:00');
    await markSent(target.message);
    await flow.expect(200, 'confirm', 'POST', `/app/appointments/${target.booking}/confirm`);
    await makeTomorrow(target.booking);
    await runRules();
    let rows = await messageRows(target.booking);
    await markSent(rows[1]?.public_id ?? '');
    await flow.expect(
      204,
      'delete',
      'DELETE',
      `/app/appointments/${target.booking}?reason=mistake`,
    );
    await flow.expect(200, 'restore', 'POST', `/app/appointments/${target.booking}/restore`);
    flow.expectValue('restored: the reminder kept', '.data.reminder_status', 'reminder_queued');
    await runRules();
    rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:sent',
      'booking_reminder:sent',
    ]);
  });

  it('a moved visit whose new slot reminder its delete stopped gets a new reminder after the restore — the old slot reminder that went does not count', async () => {
    const target = await bookWithMessage('Kavya', days[5] ?? '', '15:00');
    await markSent(target.message);
    await flow.expect(200, 'confirm', 'POST', `/app/appointments/${target.booking}/confirm`);
    await makeTomorrow(target.booking);
    await runRules();
    let rows = await messageRows(target.booking);
    await markSent(rows[1]?.public_id ?? '');
    // Reminded, the person asks for another day: the move starts the messages over.
    await flow.expect(200, 'move', 'PATCH', `/app/appointments/${target.booking}`, {
      appointment_date: days[6],
      start_time: '16:00',
    });
    await flow.expect(200, 'confirm again', 'POST', `/app/appointments/${target.booking}/confirm`);
    await makeTomorrow(target.booking);
    await runRules();
    rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:sent',
      'booking_reminder:sent',
      'booking_reminder:queued',
    ]);
    expect(await visitState(target.booking)).toBe('confirmed,reminder_queued,false');
    await flow.expect(
      204,
      'delete',
      'DELETE',
      `/app/appointments/${target.booking}?reason=mistake`,
    );
    await flow.expect(200, 'restore', 'POST', `/app/appointments/${target.booking}/restore`);
    flow.expectValue('restored: still confirmed', '.data.status', 'confirmed');
    flow.expectValue('restored: the new slot reminder owed', '.data.reminder_status', 'not_sent');
    await runRules();
    rows = await messageRows(target.booking);
    expect(rows.map((row) => `${row.automation_kind}:${row.delivery_status}`)).toEqual([
      'booking_confirm:sent',
      'booking_reminder:sent',
      'booking_reminder:failed',
      'booking_reminder:queued',
    ]);
    expect(await visitState(target.booking)).toBe('confirmed,reminder_queued,false');
  });

  it('a write that fails after the claim rolls the claim back with the run', async () => {
    flow.as('owner');
    const contact = await person('Farah');
    await flow.expect(200, 'book', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: doctor,
      appointment_date: days[5] ?? '',
      start_time: '11:00',
      service_label: 'Consultation',
    });
    const booking = flow.last('.data.id');
    const [visit] = await operatorQuery<{ id: string }[]>`
      SELECT id::text AS id FROM app.appointments WHERE public_id = ${booking}
    `;
    await expect(
      runOrganizationScopedWorkerJob({
        job: { organizationPublicId },
        processor: async (handle) => {
          const candidates = await createWorkerTaskRuleMessagesRepository(
            handle,
          ).findConfirmRequestCandidates({
            organizationId: fixture.organization.id,
            timeZone: fixture.organization.timezone,
          });
          const plans = candidates
            .filter((candidate) => candidate.appointmentId === Number(visit?.id))
            .map((candidate) => ({ booking: candidate, reminder: false }));
          const repository = createWorkerTaskRulesRepository(handle);
          repository.queueClinozyMessage = async () => {
            throw new Error('the write failed');
          };
          return queueBookingMessages({
            repository,
            organizationId: fixture.organization.id,
            plans,
          });
        },
      }),
    ).rejects.toThrow('the write failed');
    expect(await visitState(booking)).toBe('scheduled,not_sent,false');
    await runRules();
    expect(await messageRows(booking)).toHaveLength(1);
  });

  it('can_resend: true only when a resend would pass — a real failure of a live future visit or of a plain message', async () => {
    const live = await bookWithMessage('Gita', days[6] ?? '', '11:00');
    expect(await canResend(live)).toBe(false); // queued, not failed
    await failForReal(live.message);
    expect(await canResend(live)).toBe(true);

    const stopped = await bookWithMessage('Hema', days[6] ?? '', '11:30');
    await operatorQuery`
      UPDATE app.contact_activities SET delivery_status = 'failed',
        failure_reason = 'reminder_stopped', failed_at = now()
      WHERE public_id = ${stopped.message}
    `;
    expect(await canResend(stopped)).toBe(false);

    const cancelled = await bookWithMessage('Indu', days[6] ?? '', '12:00');
    await failForReal(cancelled.message);
    await flow.expect(200, 'cancel', 'POST', `/app/appointments/${cancelled.booking}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    expect(await canResend(cancelled)).toBe(false);

    flow.as('owner');
    const plain = await person('Jaya');
    await flow.expect(200, 'send', 'POST', `/app/contacts/${plain}/activities/send-message`, {
      type: 'whatsapp',
      body: 'Hello',
    });
    const message = { contact: plain, message: flow.last('.data.id') };
    expect(await canResend(message)).toBe(false);
    await failForReal(message.message);
    expect(await canResend(message)).toBe(true);
    await resend(message, 200, 'resend a plain message that truly failed');
    expect(await canResend(message)).toBe(false);
  });
});
