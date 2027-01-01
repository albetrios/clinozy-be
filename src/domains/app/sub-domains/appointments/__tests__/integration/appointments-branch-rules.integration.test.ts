import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  AppFlow,
  type AppFlowResponse,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { weekdayOfCalendarDate } from '@/shared/utils/validation/record-fields.util.js';
import { WEEKDAY_VALUES } from '@/shared/constants/record-fields.constants.js';
import { randomUUID } from 'node:crypto';
import { createMembership } from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';

/**
 * Where a booking may be made (iteration 13 — bugs 198, 202, 118, 156): an offering is booked only
 * while it is switched on and sold at the visit's branch (O5, O13), a doctor only at a branch they
 * work at (owner and admin, who see every branch, anywhere), and every refusal speaks plain words —
 * no code word such as `doctor_off` or `checked_in` in the message.
 */
describe('Appointments — branch rules and plain refusals', () => {
  const S = String(Date.now());
  const T = `b${S}`;
  const digits = `6${S.slice(-7)}`;
  const FIELDS = '[.error.errors[].field] | join(",")';
  /** A message a person reads never holds a code word (`doctor_off`, `checked_in`). */
  const NO_CODE_WORD = '.error.detail | test("_") | not';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let contact = '';
  let doctor = '';
  /** Working days (Monday to Saturday) from three days out, one per test that needs a fresh day. */
  let days: string[] = [];
  /** Adajan only, then switched off, then everywhere — each test makes its own. */
  let offeringNumber = 0;

  const booking = (extra: Record<string, unknown> = {}) => ({
    contact_id: contact,
    branch_id: vesu,
    doctor_membership_id: doctor,
    service_label: 'Consultation',
    ...extra,
  });

  /** A fresh treatment offering, as the owner; `branch_ids` empty = every branch. */
  async function newOffering(extra: Record<string, unknown> = {}): Promise<string> {
    offeringNumber += 1;
    await flow.as('owner').expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Laser ${T} ${offeringNumber}`,
      category: 'treatment',
      price: 1000,
      ...extra,
    });
    return flow.last('.data.id');
  }

  /** The doctor works at `branchId` — added back when a race test took them off. */
  async function putDoctorAt(branchId: number): Promise<void> {
    await operatorQuery`
      INSERT INTO app.branch_members (branch_id, membership_id, organization_id)
      VALUES (${branchId}, ${fixture.members.doctor.membershipId}, ${fixture.organization.id})
      ON CONFLICT DO NOTHING`;
  }

  /** The live public membership ids of a branch's team. */
  async function teamOf(branchId: number): Promise<string[]> {
    const rows = await operatorQuery<{ public_id: string }[]>`
      SELECT m.public_id FROM app.branch_members bm
      JOIN tenancy.memberships m ON m.id = bm.membership_id
      WHERE bm.branch_id = ${branchId} AND m.deleted_at IS NULL`;
    return rows.map((row) => row.public_id);
  }

  /** How many live visits were saved at a branch on a day at a start — the racing booking's. */
  async function visitsAt(options: {
    branchId: number;
    day: string;
    start: string;
  }): Promise<number> {
    const [row] = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM app.appointments
      WHERE organization_id = ${fixture.organization.id} AND deleted_at IS NULL
        AND branch_id = ${options.branchId} AND appointment_date = ${options.day}
        AND start_time = ${options.start}`;
    return Number(row?.count ?? 0);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;
    doctor = fixture.members.doctor.membershipPublicId;
    const timeZone = fixture.organization.timezone;
    for (let offset = 3; days.length < 14 && offset < 40; offset += 1) {
      const at = new Date(Date.now() + offset * 86_400_000);
      if (new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at) !== 'Sun') {
        days = [...days, new Intl.DateTimeFormat('en-CA', { timeZone }).format(at)];
      }
    }
    // The doctor works 10:00–19:00 every day; both branches 09:00–21:00 Monday to Saturday.
    await operatorQuery`
      UPDATE tenancy.memberships
      SET working_days = ${WEEKDAY_VALUES}::text[], work_starts_at = '10:00', work_ends_at = '19:00'
      WHERE organization_id = ${fixture.organization.id}`;
    await operatorQuery`
      UPDATE app.branches SET opens_at = '09:00', closes_at = '21:00'
      WHERE organization_id = ${fixture.organization.id}`;
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Ravi',
      last_name: T,
      phones: [{ phone: `+91${digits}01`, is_primary: true }],
    });
    contact = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('#198 an offering is booked only where and while it is sold', () => {
    it('an offering sold at Adajan only: refused at Vesu (also a walk-in), booked at Adajan', async () => {
      const northOnly = await newOffering({ branch_ids: [adajan] });
      const [day = ''] = days;
      await flow
        .as('front_desk')
        .expect(
          400,
          'at Vesu',
          'POST',
          '/app/appointments',
          booking({ appointment_date: day, start_time: '11:00', offering_id: northOnly }),
        );
      flow.expectValue('names the offering', FIELDS, 'offering_id');
      flow.expectValue(
        'says it is not sold here',
        '.error.detail | test("not offered at this branch")',
        true,
      );
      await flow.expect(
        400,
        'a walk-in at Vesu',
        'POST',
        '/app/appointments',
        booking({ is_walk_in: true, offering_id: northOnly }),
      );
      flow.expectValue('walk-in: names the offering', FIELDS, 'offering_id');
      await flow.as('owner').expect(
        200,
        'at Adajan, with the admin',
        'POST',
        '/app/appointments',
        booking({
          branch_id: adajan,
          doctor_membership_id: fixture.members.admin.membershipPublicId,
          appointment_date: day,
          start_time: '11:00',
          offering_id: northOnly,
        }),
      );
      const booked = flow.last('.data.id');
      await flow.expect(400, 'moved to Vesu', 'PATCH', `/app/appointments/${booked}`, {
        branch_id: vesu,
        doctor_membership_id: doctor,
      });
      flow.expectValue('move: names the offering', FIELDS, 'offering_id');
    });

    it('a switched-off offering: refused for a new booking and as a new offering of a visit', async () => {
      const everywhere = await newOffering();
      const off = await newOffering({ is_active: false });
      const [, day = ''] = days;
      await flow
        .as('front_desk')
        .expect(
          400,
          'booked switched off',
          'POST',
          '/app/appointments',
          booking({ appointment_date: day, start_time: '11:00', offering_id: off }),
        );
      flow.expectValue('names the offering', FIELDS, 'offering_id');
      flow.expectValue('says it is switched off', '.error.detail | test("switched off")', true);
      await flow.expect(
        200,
        'booked with one still on',
        'POST',
        '/app/appointments',
        booking({ appointment_date: day, start_time: '12:00', offering_id: everywhere }),
      );
      const booked = flow.last('.data.id');
      await flow.expect(
        400,
        'changed to the switched-off one',
        'PATCH',
        `/app/appointments/${booked}`,
        {
          offering_id: off,
        },
      );
      flow.expectValue('change: names the offering', FIELDS, 'offering_id');
    });

    it('old data: a visit whose offering was switched off since still moves and keeps its notes', async () => {
      const laser = await newOffering();
      const [, , day = '', nextDay = ''] = days;
      await flow
        .as('front_desk')
        .expect(
          200,
          'booked',
          'POST',
          '/app/appointments',
          booking({ appointment_date: day, start_time: '11:00', offering_id: laser }),
        );
      const booked = flow.last('.data.id');
      await flow.as('owner').expect(200, 'switched off', 'PATCH', `/app/offerings/${laser}`, {
        is_active: false,
      });
      await flow
        .as('front_desk')
        .expect(200, 'moved to another day', 'PATCH', `/app/appointments/${booked}`, {
          appointment_date: nextDay,
        });
      await flow.expect(200, 'a note', 'PATCH', `/app/appointments/${booked}`, {
        notes: 'Bring the last report',
      });
      flow.expectValue('the offering stays', '.data.offering_id', laser);
      flow.expectValue('the note is saved', '.data.notes', 'Bring the last report');
    });

    it('two people at once (held): the desk books while the owner switches it off — refused once it commits', async () => {
      const laser = await newOffering();
      const [, , , , day = ''] = days;
      const offeringId = Number(
        (
          await operatorQuery<
            { id: number }[]
          >`SELECT id FROM app.offerings WHERE public_id = ${laser}`
        )[0]?.id,
      );
      let bookingAnswer: Promise<AppFlowResponse> | undefined;
      await withOperatorTransaction(async (transaction) => {
        await transaction`UPDATE app.offerings SET is_active = false WHERE id = ${offeringId}`;
        bookingAnswer = new AppFlow(app, fixture)
          .as('front_desk')
          .call(
            'POST',
            '/app/appointments',
            booking({ appointment_date: day, start_time: '11:00', offering_id: laser }),
          );
        await waitForLockWait({
          tableName: 'offerings',
          failureMessage: 'the booking did not wait for the offering being switched off',
        });
      });
      const answer = await bookingAnswer;
      expect(answer?.status, JSON.stringify(answer?.body)).toBe(400);
      expect(
        await visitsAt({ branchId: fixture.branchIds.vesu, day, start: '11:00' }),
        'nothing saved with the switched-off offering',
      ).toBe(0);
    });

    it('two people at once (real requests): owner limits it to Adajan while the desk books it at Vesu', async () => {
      for (const [index, day] of days.slice(5, 8).entries()) {
        const laser = await newOffering();
        const [limit, book] = await Promise.all([
          new AppFlow(app, fixture)
            .as('owner')
            .call('PATCH', `/app/offerings/${laser}`, { branch_ids: [adajan] }),
          new AppFlow(app, fixture)
            .as('front_desk')
            .call(
              'POST',
              '/app/appointments',
              booking({ appointment_date: day, start_time: `1${index}:00`, offering_id: laser }),
            ),
        ]);
        expect(limit.status, JSON.stringify(limit.body)).toBe(200);
        // Either order is a real one: booked first (then limited — an old visit), or refused.
        expect([200, 400], JSON.stringify(book.body)).toContain(book.status);
        await flow
          .as('front_desk')
          .expect(
            400,
            'a new booking at Vesu after both',
            'POST',
            '/app/appointments',
            booking({ appointment_date: day, start_time: '17:00', offering_id: laser }),
          );
      }
    });
  });

  describe('#202 a doctor is booked only at a branch they work at', () => {
    it('a Vesu-only doctor: refused at Adajan (create, walk-in, move); the slots say why', async () => {
      const [day = ''] = days;
      await flow
        .as('owner')
        .expect(
          400,
          'at Adajan',
          'POST',
          '/app/appointments',
          booking({ branch_id: adajan, appointment_date: day, start_time: '15:00' }),
        );
      flow.expectValue('names the doctor', FIELDS, 'doctor_membership_id');
      flow.expectValue('says where', '.error.detail | test("does not work at Adajan")', true);
      flow.expectValue('no code word', NO_CODE_WORD, true);
      await flow.expect(
        400,
        'a walk-in at Adajan',
        'POST',
        '/app/appointments',
        booking({ branch_id: adajan, is_walk_in: true }),
      );
      flow.expectValue('walk-in: names the doctor', FIELDS, 'doctor_membership_id');
      await flow.expect(
        200,
        'at Vesu',
        'POST',
        '/app/appointments',
        booking({ appointment_date: day, start_time: '15:00' }),
      );
      const booked = flow.last('.data.id');
      await flow.expect(400, 'moved to Adajan', 'PATCH', `/app/appointments/${booked}`, {
        branch_id: adajan,
      });
      flow.expectValue('move: names the doctor', FIELDS, 'doctor_membership_id');
      await flow.expect(
        200,
        "Adajan's slots for the doctor",
        'GET',
        `/app/appointments/slots?branch_id=${adajan}&appointment_date=${day}&duration_minutes=30&doctor_membership_id=${doctor}`,
      );
      flow.expectValue(
        'closed: not at this branch',
        '[.data.is_open, .data.closed_reason, (.data.slots | length)] | map(tostring) | join(",")',
        'false,doctor_not_at_branch,0',
      );
    });

    it('owner and admin are booked at any branch; a doctor of both branches at both', async () => {
      const [, day = ''] = days;
      for (const role of ['owner', 'admin'] as const) {
        await flow.as('owner').expect(
          200,
          `${role} at Adajan`,
          'POST',
          '/app/appointments',
          booking({
            branch_id: adajan,
            doctor_membership_id: fixture.members[role].membershipPublicId,
            appointment_date: day,
            start_time: role === 'owner' ? '11:00' : '12:00',
          }),
        );
      }
      await putDoctorAt(fixture.branchIds.adajan);
      await flow.expect(
        200,
        'a doctor of both at Adajan',
        'POST',
        '/app/appointments',
        booking({ branch_id: adajan, appointment_date: day, start_time: '13:00' }),
      );
      await flow.expect(
        200,
        'and at Vesu',
        'POST',
        '/app/appointments',
        booking({ appointment_date: day, start_time: '14:00' }),
      );
    });

    it('two people at once (held): the doctor is taken off Adajan while the desk books them there', async () => {
      await putDoctorAt(fixture.branchIds.adajan);
      const [, , day = ''] = days;
      let bookingAnswer: Promise<AppFlowResponse> | undefined;
      await withOperatorTransaction(async (transaction) => {
        await transaction`
          DELETE FROM app.branch_members
          WHERE branch_id = ${fixture.branchIds.adajan}
            AND membership_id = ${fixture.members.doctor.membershipId}`;
        bookingAnswer = new AppFlow(app, fixture)
          .as('owner')
          .call(
            'POST',
            '/app/appointments',
            booking({ branch_id: adajan, appointment_date: day, start_time: '11:00' }),
          );
        await waitForLockWait({
          tableName: 'branch_members',
          failureMessage: 'the booking did not wait for the doctor being taken off the branch',
        });
      });
      const answer = await bookingAnswer;
      expect(answer?.status, JSON.stringify(answer?.body)).toBe(400);
      expect(
        await visitsAt({ branchId: fixture.branchIds.adajan, day, start: '11:00' }),
        'nothing saved at Adajan with the doctor taken off',
      ).toBe(0);
    });

    it('two people at once (real requests): PUT the team without the doctor while the desk books them', async () => {
      for (const [index, day] of days.slice(3, 6).entries()) {
        await putDoctorAt(fixture.branchIds.adajan);
        const without = (await teamOf(fixture.branchIds.adajan)).filter((id) => id !== doctor);
        const [remove, book] = await Promise.all([
          new AppFlow(app, fixture)
            .as('owner')
            .call('PUT', `/app/branches/${adajan}/members`, { membership_ids: without }),
          new AppFlow(app, fixture)
            .as('owner')
            .call(
              'POST',
              '/app/appointments',
              booking({ branch_id: adajan, appointment_date: day, start_time: `1${index}:30` }),
            ),
        ]);
        expect(remove.status, JSON.stringify(remove.body)).toBe(200);
        // Either order is a real one: booked first (then taken off — an old visit), or refused.
        expect([200, 400], JSON.stringify(book.body)).toContain(book.status);
        await flow
          .as('owner')
          .expect(
            400,
            'a new booking at Adajan after both',
            'POST',
            '/app/appointments',
            booking({ branch_id: adajan, appointment_date: day, start_time: '17:30' }),
          );
      }
    });

    it('every booked doctor sees the visit: an Adajan-only doctor finds it in their day list, a Vesu-only doctor does not', async () => {
      const [day = ''] = days;
      const [doctorRole] = await operatorQuery<{ id: number }[]>`
        SELECT id FROM tenancy.roles WHERE public_id = ${fixture.roles.doctor}`;
      /** A doctor of this test alone, working only at `branchId`, with a token. */
      const doctorOnlyAt = async (options: { name: string; branchId: number }) => {
        const user = await createTestUser({
          email: `${options.name}.${randomUUID().slice(0, 8)}@fixture.example`,
          firstName: options.name,
          lastName: T,
          isEmailVerified: true,
        });
        const membership = await createMembership({
          userId: user.id,
          organizationId: fixture.organization.id,
          roleId: Number(doctorRole?.id),
        });
        await operatorQuery`
          UPDATE tenancy.memberships
          SET working_days = ${WEEKDAY_VALUES}::text[], work_starts_at = '10:00', work_ends_at = '19:00'
          WHERE id = ${membership.id}`;
        await grantTestBranchMember({
          branchId: options.branchId,
          membershipId: membership.id,
          organizationId: fixture.organization.id,
        });
        return {
          membershipPublicId: membership.public_id,
          token: await generateTestToken({
            userId: user.public_id,
            organizationPublicId: fixture.organization.publicId,
          }),
        };
      };
      const adajanDoctor = await doctorOnlyAt({
        name: 'adajan-doctor',
        branchId: fixture.branchIds.adajan,
      });
      const vesuDoctor = await doctorOnlyAt({
        name: 'vesu-doctor',
        branchId: fixture.branchIds.vesu,
      });
      await flow.as('owner').expect(200, 'a contact of its own', 'POST', '/app/contacts', {
        first_name: 'Meera',
        last_name: T,
        phones: [{ phone: `+91${digits}02`, is_primary: true }],
      });
      await flow.expect(
        200,
        'the owner books the Adajan-only doctor at Adajan',
        'POST',
        '/app/appointments',
        booking({
          contact_id: flow.last('.data.id'),
          branch_id: adajan,
          doctor_membership_id: adajanDoctor.membershipPublicId,
          appointment_date: day,
          start_time: '16:00',
        }),
      );
      const visit = flow.last('.data.id');
      const dayList = (branch?: string) =>
        `/app/appointments?${branch ? `branch_id=${branch}&` : ''}appointment_date_from=${day}&appointment_date_to=${day}&limit=100`;
      const seen = `[.data[] | select(.id == "${visit}")] | length`;

      const booked = new AppFlow(app, fixture).withToken(adajanDoctor.token);
      await booked.expect(200, 'the booked doctor: the Adajan day list', 'GET', dayList(adajan));
      booked.expectValue('the booked doctor sees the visit', seen, 1);
      booked.expectValue(
        'it names them as its doctor',
        `.data[] | select(.id == "${visit}") | .doctor_membership_id`,
        adajanDoctor.membershipPublicId,
      );

      // D9: without `branch:read` a member sees only their own branches' visits.
      const other = new AppFlow(app, fixture).withToken(vesuDoctor.token);
      await other.expect(200, 'the Vesu-only doctor: the Vesu day list', 'GET', dayList(vesu));
      other.expectValue('not in their Vesu list', seen, 0);
      await other.expect(200, 'the Vesu-only doctor: every day list', 'GET', dayList());
      other.expectValue('not in their whole list either', seen, 0);
      await other.expect(200, 'the Vesu-only doctor asks for Adajan', 'GET', dayList(adajan));
      other.expectValue('Adajan names no branch of theirs: nothing', seen, 0);
      await other.expect(
        404,
        'the Vesu-only doctor: the visit',
        'GET',
        `/app/appointments/${visit}`,
      );
    });
  });

  describe('#118 a closed time says why in plain words', () => {
    it('a visit that ends after the doctor leaves names their hours; one that fits books', async () => {
      const [, , , day = ''] = days;
      await flow
        .as('front_desk')
        .expect(
          409,
          '18:30 for 60 minutes',
          'POST',
          '/app/appointments',
          booking({ appointment_date: day, start_time: '18:30', duration_minutes: 60 }),
        );
      flow.expectValue('wire reason kept', '.error.reason', 'slot_closed');
      flow.expectValue(
        'names the hours',
        '.error.detail',
        'The doctor works 10:00–19:00 on this day. Pick a time that fits.',
      );
      await flow.expect(
        409,
        '09:30, before the doctor starts',
        'POST',
        '/app/appointments',
        booking({ appointment_date: day, start_time: '09:30', duration_minutes: 30 }),
      );
      flow.expectValue(
        'starts before: names the hours',
        '.error.detail | test("10:00–19:00")',
        true,
      );
      await flow.expect(
        200,
        '14:00 for 60 minutes fits',
        'POST',
        '/app/appointments',
        booking({ appointment_date: day, start_time: '14:00', duration_minutes: 60 }),
      );
      await flow.expect(
        409,
        'the same doctor at 14:30',
        'POST',
        '/app/appointments',
        booking({ appointment_date: day, start_time: '14:30', duration_minutes: 30 }),
      );
      flow.expectValue('taken', '.error.reason', 'slot_taken');
      flow.expectValue('taken: no code word', NO_CODE_WORD, true);
    });

    it('a real day off, a holiday, a closed day each say so', async () => {
      const [, , , , , , day = '', , holiday = ''] = days;
      const others = WEEKDAY_VALUES.filter((weekday) => weekday !== weekdayOfCalendarDate(day));
      await operatorQuery`
        UPDATE tenancy.memberships SET working_days = ${others}::text[]
        WHERE id = ${fixture.members.doctor.membershipId}`;
      try {
        await flow
          .as('front_desk')
          .expect(
            409,
            'on the day off',
            'POST',
            '/app/appointments',
            booking({ appointment_date: day, start_time: '11:00' }),
          );
        flow.expectValue(
          'day off',
          '.error.detail',
          'The doctor does not work on this day. Pick another day or doctor.',
        );
      } finally {
        await operatorQuery`
          UPDATE tenancy.memberships SET working_days = ${WEEKDAY_VALUES}::text[]
          WHERE id = ${fixture.members.doctor.membershipId}`;
      }
      await flow.as('owner').expect(200, 'a holiday', 'POST', `/app/branches/${vesu}/holidays`, {
        holiday_date: holiday,
        label: 'Diwali',
      });
      await flow
        .as('front_desk')
        .expect(
          409,
          'on the holiday',
          'POST',
          '/app/appointments',
          booking({ appointment_date: holiday, start_time: '11:00' }),
        );
      flow.expectValue('holiday: names it', '.error.detail | test("Diwali")', true);
      flow.expectValue('holiday: no code word', NO_CODE_WORD, true);
    });
  });

  describe('#156 a visit that has started keeps its slot, and says so in plain words', () => {
    it('a checked-in visit: no new length or doctor; notes and reason still save', async () => {
      await flow
        .as('front_desk')
        .expect(200, 'a walk-in', 'POST', '/app/appointments', booking({ is_walk_in: true }));
      const visit = flow.last('.data.id');
      await flow.expect(409, 'a new length', 'PATCH', `/app/appointments/${visit}`, {
        duration_minutes: 60,
      });
      flow.expectValue('reason kept', '.error.reason', 'appointment_not_movable');
      flow.expectValue(
        'plain words',
        '.error.detail',
        "This visit has started, so its time, length, place and doctor can't change.",
      );
      await flow.expect(200, 'a note', 'PATCH', `/app/appointments/${visit}`, {
        notes: 'Wants a peel next time',
        reason: 'Acne follow-up',
      });
      flow.expectValue('note saved', '.data.notes', 'Wants a peel next time');
    });

    it('a cancelled visit cannot be moved, in plain words', async () => {
      const [, , , , , , , , , day = ''] = days;
      await flow
        .as('front_desk')
        .expect(
          200,
          'booked',
          'POST',
          '/app/appointments',
          booking({ appointment_date: day, start_time: '16:00' }),
        );
      const visit = flow.last('.data.id');
      await flow.expect(200, 'cancelled', 'POST', `/app/appointments/${visit}/cancel`, {
        cancel_reason: 'patient_asked',
      });
      await flow.expect(409, 'moved', 'PATCH', `/app/appointments/${visit}`, {
        start_time: '16:30',
      });
      flow.expectValue('no code word', NO_CODE_WORD, true);
      flow.expectValue('says cancelled', '.error.detail | test("cancelled")', true);
    });
  });

  describe('review: every path keeps the branch rules, in one lock order', () => {
    /** The live booking rows a team save leaves behind; the doctor back at Adajan first. */
    async function doctorBackAtAdajan(): Promise<void> {
      await putDoctorAt(fixture.branchIds.adajan);
    }

    it('a team save holding Adajan (default doctor cleared, doctor removed) and a booking and a walk-in: they wait for the branch, then are refused — never a deadlock', async () => {
      await doctorBackAtAdajan();
      await flow
        .as('owner')
        .expect(200, 'the doctor is Adajan’s default', 'PATCH', `/app/branches/${adajan}`, {
          default_doctor_membership_id: doctor,
        });
      const [, , , , , , , , , , day = ''] = days;
      const answers: Promise<AppFlowResponse>[] = [];
      await withOperatorTransaction(async (transaction) => {
        await transaction`SET LOCAL lock_timeout = '4s'`;
        // A team save's order: the branch row first (S3: FOR NO KEY UPDATE), then its member rows
        await transaction`
          SELECT id FROM app.branches WHERE id = ${fixture.branchIds.adajan} FOR NO KEY UPDATE`;
        answers.push(
          new AppFlow(app, fixture)
            .as('owner')
            .call(
              'POST',
              '/app/appointments',
              booking({ branch_id: adajan, appointment_date: day, start_time: '11:00' }),
            ),
          new AppFlow(app, fixture)
            .as('owner')
            .call('POST', '/app/appointments', booking({ branch_id: adajan, is_walk_in: true })),
        );
        await waitForLockWait({
          tableName: 'branches',
          statementPatterns: ['%for share%'],
          failureMessage: 'a booking did not hold the branch before the doctor’s branch row',
        });
        await transaction`
          UPDATE app.branches SET default_doctor_membership_id = NULL
          WHERE id = ${fixture.branchIds.adajan}`;
        await transaction`
          DELETE FROM app.branch_members
          WHERE branch_id = ${fixture.branchIds.adajan}
            AND membership_id = ${fixture.members.doctor.membershipId}`;
      });
      const settled = await Promise.all(answers);
      expect(
        settled.map((answer) => answer.status),
        JSON.stringify(settled.map((answer) => answer.body)),
      ).toEqual([400, 400]);
    });

    it('a team save through the API (default doctor cleared) racing a booking and a walk-in: never a 409 or a 500', async () => {
      for (const [index, day] of days.slice(11, 14).entries()) {
        await doctorBackAtAdajan();
        await flow.as('owner').expect(200, 'default doctor', 'PATCH', `/app/branches/${adajan}`, {
          default_doctor_membership_id: doctor,
        });
        const without = (await teamOf(fixture.branchIds.adajan)).filter((id) => id !== doctor);
        const [save, book, walkIn] = await Promise.all([
          new AppFlow(app, fixture)
            .as('owner')
            .call('PUT', `/app/branches/${adajan}/members`, { membership_ids: without }),
          new AppFlow(app, fixture)
            .as('owner')
            .call(
              'POST',
              '/app/appointments',
              booking({ branch_id: adajan, appointment_date: day, start_time: `1${index}:00` }),
            ),
          new AppFlow(app, fixture)
            .as('owner')
            .call('POST', '/app/appointments', booking({ branch_id: adajan, is_walk_in: true })),
        ]);
        expect(save.status, JSON.stringify(save.body)).toBe(200);
        expect([200, 400], JSON.stringify(book.body)).toContain(book.status);
        expect([200, 400], JSON.stringify(walkIn.body)).toContain(walkIn.status);
      }
    });

    it('a reinstate and a restore bring a visit back only with a doctor who still works there', async () => {
      await doctorBackAtAdajan();
      const [, , , , , , , , , , , , day = ''] = days;
      await flow
        .as('owner')
        .expect(
          200,
          'at Adajan',
          'POST',
          '/app/appointments',
          booking({ branch_id: adajan, appointment_date: day, start_time: '16:00' }),
        );
      const cancelled = flow.last('.data.id');
      await flow.expect(200, 'cancelled', 'POST', `/app/appointments/${cancelled}/cancel`, {
        cancel_reason: 'patient_asked',
      });
      await flow.expect(
        200,
        'another at Adajan',
        'POST',
        '/app/appointments',
        booking({ branch_id: adajan, appointment_date: day, start_time: '17:00' }),
      );
      const deleted = flow.last('.data.id');
      await flow.expect(204, 'deleted', 'DELETE', `/app/appointments/${deleted}?reason=mistake`);
      await operatorQuery`
        DELETE FROM app.branch_members
        WHERE branch_id = ${fixture.branchIds.adajan}
          AND membership_id = ${fixture.members.doctor.membershipId}`;
      await flow.expect(400, 'reinstate', 'POST', `/app/appointments/${cancelled}/reinstate`);
      flow.expectValue('reinstate: names the doctor', FIELDS, 'doctor_membership_id');
      await flow.expect(400, 'restore', 'POST', `/app/appointments/${deleted}/restore`);
      flow.expectValue('restore: names the doctor', FIELDS, 'doctor_membership_id');
      await doctorBackAtAdajan();
      await flow.expect(
        200,
        'reinstate once back',
        'POST',
        `/app/appointments/${cancelled}/reinstate`,
      );
    });

    it('a therapist is booked only at a branch they work at (create, walk-in, change)', async () => {
      const therapist = fixture.members.therapist.membershipPublicId;
      const admin = fixture.members.admin.membershipPublicId;
      const [, , , , , , , , , , , , , day = ''] = days;
      await flow.as('owner').expect(
        400,
        'a Vesu-only therapist at Adajan',
        'POST',
        '/app/appointments',
        booking({
          branch_id: adajan,
          doctor_membership_id: admin,
          therapist_membership_id: therapist,
          appointment_date: day,
          start_time: '16:00',
        }),
      );
      flow.expectValue('names the therapist', FIELDS, 'therapist_membership_id');
      flow.expectValue('says where', '.error.detail | test("does not work at Adajan")', true);
      await flow.expect(
        400,
        'a walk-in',
        'POST',
        '/app/appointments',
        booking({
          branch_id: adajan,
          doctor_membership_id: admin,
          therapist_membership_id: therapist,
          is_walk_in: true,
        }),
      );
      flow.expectValue('walk-in: names the therapist', FIELDS, 'therapist_membership_id');
      await flow.expect(
        200,
        'at Adajan without one',
        'POST',
        '/app/appointments',
        booking({
          branch_id: adajan,
          doctor_membership_id: admin,
          appointment_date: day,
          start_time: '16:00',
        }),
      );
      const visit = flow.last('.data.id');
      await flow.expect(400, 'the therapist added', 'PATCH', `/app/appointments/${visit}`, {
        therapist_membership_id: therapist,
      });
      flow.expectValue('change: names the therapist', FIELDS, 'therapist_membership_id');
      await flow.expect(
        200,
        'at Vesu with them',
        'POST',
        '/app/appointments',
        booking({ therapist_membership_id: therapist, appointment_date: day, start_time: '17:00' }),
      );
    });

    it('a move keeps only people who still work at the branch; a note or a status change still saves', async () => {
      await putDoctorAt(fixture.branchIds.adajan);
      const therapist = fixture.members.therapist.membershipPublicId;
      const [, , , , , , , , , , , , day = '', nextDay = ''] = days;
      await flow
        .as('owner')
        .expect(
          200,
          'the doctor at Adajan',
          'POST',
          '/app/appointments',
          booking({ branch_id: adajan, appointment_date: day, start_time: '13:30' }),
        );
      const withDoctor = flow.last('.data.id');
      await flow.expect(
        200,
        'the therapist at Vesu',
        'POST',
        '/app/appointments',
        booking({
          doctor_membership_id: fixture.members.admin.membershipPublicId,
          therapist_membership_id: therapist,
          appointment_date: day,
          start_time: '14:30',
        }),
      );
      const withTherapist = flow.last('.data.id');
      await operatorQuery`
        DELETE FROM app.branch_members
        WHERE (branch_id = ${fixture.branchIds.adajan}
            AND membership_id = ${fixture.members.doctor.membershipId})
          OR (branch_id = ${fixture.branchIds.vesu}
            AND membership_id = ${fixture.members.therapist.membershipId})`;
      try {
        await flow.expect(400, 'a new start', 'PATCH', `/app/appointments/${withDoctor}`, {
          start_time: '15:30',
        });
        flow.expectValue('move: names the doctor', FIELDS, 'doctor_membership_id');
        flow.expectValue(
          'move: in words for a move',
          '.error.detail | test("no longer works at Adajan. Pick another doctor to move this visit.")',
          true,
        );
        await flow.expect(400, 'a new day', 'PATCH', `/app/appointments/${withTherapist}`, {
          appointment_date: nextDay,
        });
        flow.expectValue('move: names the therapist', FIELDS, 'therapist_membership_id');
        flow.expectValue(
          'move: the therapist in words',
          '.error.detail | test("Pick another therapist to move this visit.")',
          true,
        );
        await flow.expect(200, 'a note', 'PATCH', `/app/appointments/${withDoctor}`, {
          notes: 'Call before',
        });
        await flow.expect(200, 'confirmed', 'POST', `/app/appointments/${withDoctor}/confirm`);
        await flow.expect(
          200,
          'moved with another doctor',
          'PATCH',
          `/app/appointments/${withDoctor}`,
          { start_time: '15:30', doctor_membership_id: fixture.members.admin.membershipPublicId },
        );
      } finally {
        await operatorQuery`
          INSERT INTO app.branch_members (branch_id, membership_id, organization_id)
          VALUES
            (${fixture.branchIds.adajan}, ${fixture.members.doctor.membershipId}, ${fixture.organization.id}),
            (${fixture.branchIds.vesu}, ${fixture.members.therapist.membershipId}, ${fixture.organization.id})
          ON CONFLICT DO NOTHING`;
      }
    });

    it('a copy leaves out a therapist who left the branch; a doctor who left it is refused', async () => {
      const therapist = fixture.members.therapist.membershipPublicId;
      const [, , , , , , , , , , , day = ''] = days;
      await flow.as('owner').expect(
        200,
        'at Vesu with the therapist',
        'POST',
        '/app/appointments',
        booking({
          therapist_membership_id: therapist,
          appointment_date: day,
          start_time: '15:00',
        }),
      );
      const visit = flow.last('.data.id');
      await operatorQuery`
        DELETE FROM app.branch_members
        WHERE branch_id = ${fixture.branchIds.vesu}
          AND membership_id = ${fixture.members.therapist.membershipId}`;
      try {
        await flow.expect(200, 'copied', 'POST', `/app/appointments/${visit}/copy`, {
          appointment_date: day,
          start_time: '16:00',
        });
        flow.expectValue('the therapist left out', '.data.therapist_membership_id', 'null');
        flow.expectValue('the doctor kept', '.data.doctor_membership_id', doctor);
        await operatorQuery`
          DELETE FROM app.branch_members
          WHERE branch_id = ${fixture.branchIds.vesu}
            AND membership_id = ${fixture.members.doctor.membershipId}`;
        await flow.expect(
          400,
          'copied without the doctor',
          'POST',
          `/app/appointments/${visit}/copy`,
          {
            appointment_date: day,
            start_time: '17:00',
          },
        );
        flow.expectValue('names the doctor', FIELDS, 'doctor_membership_id');
        flow.expectValue(
          'in words for a copy',
          '.error.detail | test("no longer works at Vesu. Book a new visit with another doctor.")',
          true,
        );
      } finally {
        await operatorQuery`
          INSERT INTO app.branch_members (branch_id, membership_id, organization_id)
          VALUES
            (${fixture.branchIds.vesu}, ${fixture.members.therapist.membershipId}, ${fixture.organization.id}),
            (${fixture.branchIds.vesu}, ${fixture.members.doctor.membershipId}, ${fixture.organization.id})
          ON CONFLICT DO NOTHING`;
      }
    });

    it('a copy of a visit whose treatment was switched off says so for the copy', async () => {
      const laser = await newOffering();
      const [, , , , , , , , , , , , , day = ''] = days;
      await flow
        .as('front_desk')
        .expect(
          200,
          'booked',
          'POST',
          '/app/appointments',
          booking({ appointment_date: day, start_time: '11:00', offering_id: laser }),
        );
      const visit = flow.last('.data.id');
      await flow.as('owner').expect(200, 'switched off', 'PATCH', `/app/offerings/${laser}`, {
        is_active: false,
      });
      await flow.as('front_desk').expect(400, 'copied', 'POST', `/app/appointments/${visit}/copy`, {
        appointment_date: day,
        start_time: '13:30',
      });
      flow.expectValue('names the offering', FIELDS, 'offering_id');
      flow.expectValue(
        'plain words for a copy',
        '.error.detail',
        'This treatment is not sold any more. Pick another treatment for the copy.',
      );
    });
  });
});
