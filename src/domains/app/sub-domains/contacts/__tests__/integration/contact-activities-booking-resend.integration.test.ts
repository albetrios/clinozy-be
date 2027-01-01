import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    days = workDays(3, 3);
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
});
