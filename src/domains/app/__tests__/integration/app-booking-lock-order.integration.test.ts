import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AppFlow,
  type AppFlowResponse,
  calendarDay,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/**
 * Iteration 21, S1d (lock order): a branch-team save holds its members, then its branch
 * (`FOR NO KEY UPDATE`). A booking holds the branch (`FOR SHARE`) and then writes the visit, whose
 * foreign key takes its doctor `FOR KEY SHARE`. The team save used to hold its members `FOR UPDATE`
 * — which conflicts with `FOR KEY SHARE` — so the two waited for each other in a circle (40P01), and
 * A-4 ("every way back to a coming visit, against a close") lost one side to the deadlock detector.
 * Members are now held `FOR NO KEY UPDATE`, which a foreign-key reference never waits for.
 */
describe('A booking against a branch-team save — lock order', () => {
  const S = String(Date.now());
  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let contact = '';
  let slots = 0;

  const as = (role: AppFixtureRole) => new AppFlow(app, fixture).as(role);

  /** A free half hour on a coming working day — never the same one twice. */
  function nextSlot(): { appointment_date: string; start_time: string } {
    const { timezone: timeZone } = fixture.organization;
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
    const days = Array.from({ length: 10 }, (_, index) => index + 2)
      .filter((offset) => weekday.format(new Date(Date.now() + offset * 86_400_000)) !== 'Sun')
      .map((offset) => calendarDay(fixture, offset));
    const index = slots;
    slots += 1;
    const minutes = 600 + (index % 14) * 30;
    return {
      appointment_date: days[Math.floor(index / 14)]!,
      start_time: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
    };
  }

  /** A new open branch with the doctor on its team; its public and internal ids. */
  async function openBranch(name: string): Promise<{ publicId: string; id: number }> {
    await owner.expect(200, `branch ${name}`, 'POST', '/app/branches', {
      name: `${name} ${S}`,
      address_line_one: '12 Ring Road',
      area: name,
      city: 'Surat',
      postal_code: '395007',
      phone: '+919876543210',
      email: 'branch@fixture.example',
      membership_ids: [fixture.members.doctor.membershipPublicId],
    });
    const publicId = owner.last('.data.id');
    const [row] = await operatorQuery<{ id: number }[]>`
      SELECT id::int AS id FROM app.branches WHERE public_id = ${publicId}`;
    return { publicId, id: Number(row?.id) };
  }

  /** A booking's body at a branch, with the doctor. */
  const booking = (branch: string) => ({
    contact_id: contact,
    branch_id: branch,
    doctor_membership_id: fixture.members.doctor.membershipPublicId,
    service_label: 'Consultation',
    ...nextSlot(),
  });

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = as('owner');
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Lock',
      last_name: S,
      phones: [{ phone: `+917${S.slice(-7)}01`, is_primary: true }],
    });
    contact = owner.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a team save that holds its members and waits for the branch never blocks a reference to them', async () => {
    const branch = await openBranch('Lock team');
    let saved: Promise<AppFlowResponse> | undefined;
    await withOperatorTransaction(async (booking) => {
      // The booking's first step: the branch, `FOR SHARE`.
      await booking`SELECT id FROM app.branches WHERE id = ${branch.id} FOR SHARE`;
      saved = as('owner').call('PATCH', `/app/branches/${branch.publicId}`, {
        membership_ids: [fixture.members.doctor.membershipPublicId],
      });
      await waitForLockWait({
        tableName: 'branches',
        failureMessage: 'the team save never waited for the branch',
      });
      // Its next step: the visit's foreign key on the doctor the save now holds. Held `FOR UPDATE`,
      // this waited for the save — a circle.
      await booking`SELECT id FROM tenancy.memberships WHERE id = ${fixture.members.doctor.membershipId} FOR KEY SHARE`;
    });
    const answer = await saved;
    expect(answer?.status, JSON.stringify(answer?.body)).toBe(200);
  });

  it.each(['create', 'copy'] as const)(
    'a %s while a team save holds the doctor finishes without waiting for the doctor; the save then takes the branch',
    async (way) => {
      const branch = await openBranch(`Lock ${way}`);
      let send: () => Promise<AppFlowResponse>;
      if (way === 'copy') {
        await owner.expect(200, 'a visit', 'POST', '/app/appointments', booking(branch.publicId));
        const visit = owner.last('.data.id');
        await owner.expect(200, 'cancel', 'POST', `/app/appointments/${visit}/cancel`, {
          cancel_reason: 'patient_asked',
        });
        const slot = nextSlot();
        send = () => as('owner').call('POST', `/app/appointments/${visit}/copy`, slot);
      } else {
        const body = booking(branch.publicId);
        send = () => as('owner').call('POST', '/app/appointments', body);
      }
      let booked: Promise<AppFlowResponse> | undefined;
      await withOperatorTransaction(async (save) => {
        // The team save's first step: its members, as it holds them.
        await save`SELECT id FROM tenancy.memberships WHERE id = ${fixture.members.doctor.membershipId} FOR NO KEY UPDATE`;
        const sent = send();
        booked = sent;
        // Nothing of the booking waits for the held doctor: it finishes while the doctor is held.
        // Held `FOR UPDATE`, the visit's foreign key queued on the doctor instead (S3d review: the
        // race alone passed either way).
        const first = await Promise.race([
          sent.then(() => 'finished' as const),
          waitForLockWait({
            tableName: 'membership',
            failureMessage: 'no wait on the doctor',
            timeoutMilliseconds: 30_000,
          }).then(() => 'waited for the held doctor' as const),
        ]);
        expect(first).toBe('finished');
        // The save's next step: the branch.
        await save`SELECT id FROM app.branches WHERE id = ${branch.id} FOR NO KEY UPDATE`;
      });
      const answer = await booked;
      // The save's branch lock queues behind nothing: the booking has committed.
      expect(answer?.status, JSON.stringify(answer?.body)).toBe(200);
    },
  );
});
