import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorPool, operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Taking someone off a branch (fix-booking-branches-and-doctors #202): the save says, per member it
 * removed, how many visits they still have coming there — scheduled or confirmed, from the
 * clinic's today on (a past or cancelled one does not count) — and changes no visit: the desk of
 * the branch still reads them.
 */
describe('Branch members — removed members and their coming visits (#202)', () => {
  const S = String(Date.now());
  const digits = `1${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let vesu = '';
  let doctor = '';
  const workDays: string[] = [];

  /** The public ids of Vesu's members right now. */
  async function vesuMembers(): Promise<string[]> {
    await owner.expect(200, 'Vesu members', 'GET', `/app/branches/${vesu}/members`);
    return JSON.parse(owner.last('[.data[].membership_id]')) as string[];
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    doctor = fixture.members.doctor.membershipPublicId;
    const timeZone = fixture.organization.timezone;
    for (let offset = 3; workDays.length < 2 && offset < 14; offset += 1) {
      const at = new Date(Date.now() + offset * 86_400_000);
      if (new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at) !== 'Sun') {
        workDays.push(new Intl.DateTimeFormat('en-CA', { timeZone }).format(at));
      }
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('nothing removed: the list of removed members is empty', async () => {
    const members = await vesuMembers();
    await owner.expect(200, 'same members', 'PUT', `/app/branches/${vesu}/members`, {
      membership_ids: members,
    });
    owner.expectValue('no one removed', '.meta.removed_members', '[]');
  });

  it('a doctor taken off Vesu: 2 coming visits counted, visits unchanged and readable by the desk', async () => {
    await owner.expect(200, 'contact', 'POST', '/app/contacts', {
      first_name: 'Dev',
      last_name: `r${S}`,
      phones: [{ phone: `+91${digits}11`, is_primary: true }],
    });
    const contact = owner.last('.data.id');
    const book = async (date: string, start: string): Promise<string> => {
      await owner.expect(200, `booking ${date} ${start}`, 'POST', '/app/appointments', {
        contact_id: contact,
        branch_id: vesu,
        doctor_membership_id: doctor,
        appointment_date: date,
        start_time: start,
        service_label: 'Consultation',
      });
      return owner.last('.data.id');
    };
    const [firstDay = '', secondDay = ''] = workDays;
    const coming = [await book(firstDay, '10:00'), await book(secondDay, '11:00')];
    const cancelled = await book(firstDay, '12:00');
    await owner.expect(200, 'cancel', 'POST', `/app/appointments/${cancelled}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    const past = await book(secondDay, '13:00');
    await operatorQuery`UPDATE app.appointments SET appointment_date = appointment_date - 30 WHERE public_id = ${past}`;

    const members = await vesuMembers();
    expect(members).toContain(doctor);
    await owner.expect(200, 'doctor off Vesu', 'PUT', `/app/branches/${vesu}/members`, {
      membership_ids: members.filter((member) => member !== doctor),
    });
    owner.expectValue('one member removed', '.meta.removed_members | length', 1);
    owner.expectValue('the doctor', '.meta.removed_members[0].membership_id', doctor);
    owner.expectValue(
      'their coming visits at Vesu',
      '.meta.removed_members[0].upcoming_appointments',
      2,
    );
    owner.expectValue(
      'the list no longer has them',
      `[.data[] | select(.membership_id == "${doctor}")] | length`,
      0,
    );

    // A retry of the same save (after a reload) removes no one and says so.
    await owner.expect(200, 'the same save again', 'PUT', `/app/branches/${vesu}/members`, {
      membership_ids: members.filter((member) => member !== doctor),
    });
    owner.expectValue('retry: no one removed', '.meta.removed_members', '[]');

    const desk = new AppFlow(app, fixture).as('front_desk');
    for (const visit of [...coming, past, cancelled]) {
      await desk.expect(200, `desk reads ${visit}`, 'GET', `/app/appointments/${visit}`);
      desk.expectValue('still the doctor', '.data.doctor_membership_id', doctor);
    }
    for (const visit of coming) {
      await desk.expect(200, 'still booked', 'GET', `/app/appointments/${visit}`);
      desk.expectValue('status unchanged', '.data.status', 'scheduled');
    }
  });

  it('two saves at once take turns: each reports exactly the members it removed', async () => {
    const start = await vesuMembers();
    const therapist = fixture.members.therapist.membershipPublicId;
    const counsellor = fixture.members.counsellor.membershipPublicId;
    expect(start).toEqual(expect.arrayContaining([therapist, counsellor]));
    const put = (membershipIds: string[]) =>
      new AppFlow(app, fixture)
        .as('owner')
        .expect(200, 'a save', 'PUT', `/app/branches/${vesu}/members`, {
          membership_ids: membershipIds,
        });
    const removed = (body: unknown) =>
      (body as { meta: { removed_members: { membership_id: string }[] } }).meta.removed_members.map(
        (row) => row.membership_id,
      );

    // The same member taken off by two saves at once (a double click, or two screens): reported by
    // one of them only — five rounds, so a race that only loses sometimes still shows.
    const withoutTherapist = start.filter((member) => member !== therapist);
    for (let round = 0; round < 5; round += 1) {
      await put(start);
      const same = await Promise.all([put(withoutTherapist), put(withoutTherapist)]);
      expect([...removed(same[0]), ...removed(same[1])], `round ${round}`).toEqual([therapist]);
    }

    // Two saves at once from two screens: A takes the counsellor off, B takes the counsellor off and
    // puts the therapist back. Each reports exactly what it removed from what it found, whichever
    // went first — never a member twice, none missed.
    const withoutCounsellor = withoutTherapist.filter((member) => member !== counsellor);
    const withTherapistBack = [
      ...withoutTherapist.filter((member) => member !== counsellor),
      therapist,
    ];
    const both = await Promise.all([put(withoutCounsellor), put(withTherapistBack)]);
    const finalMembers = await vesuMembers();
    expect(finalMembers).not.toContain(counsellor);
    const [reportOfA, reportOfB] = both.map(removed);
    if (finalMembers.includes(therapist)) {
      // A ran first and took the counsellor off; B then found them gone and put the therapist back.
      expect([reportOfA, reportOfB]).toEqual([[counsellor], []]);
    } else {
      // B ran first (counsellor off, therapist back); A then took the therapist off again.
      expect([reportOfA, reportOfB]).toEqual([[therapist], [counsellor]]);
    }
  });

  it('a member edit that takes a doctor off Vesu tells their coming visits there', async () => {
    const counsellor = fixture.members.counsellor.membershipPublicId;
    await owner.expect(200, 'contact', 'POST', '/app/contacts', {
      first_name: 'Ira',
      last_name: `r${S}`,
      phones: [{ phone: `+91${digits}12`, is_primary: true }],
    });
    const contact = owner.last('.data.id');
    const therapist = fixture.members.therapist.membershipPublicId;
    // Back at Vesu for this case.
    const members = await vesuMembers();
    await owner.expect(200, 'therapist at Vesu', 'PUT', `/app/branches/${vesu}/members`, {
      membership_ids: [...new Set([...members, therapist, counsellor])],
    });
    const [firstDay = ''] = workDays;
    await owner.expect(200, 'a booking with the therapist', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: therapist,
      appointment_date: firstDay,
      start_time: '15:00',
      service_label: 'Consultation',
    });
    const visit = owner.last('.data.id');
    const path = `/tenancy/organization/memberships/${therapist}`;
    await owner.expect(200, 'move to Adajan', 'PATCH', path, {
      branch_ids: [fixture.branches.adajan],
    });
    owner.expectValue('one branch left', '.meta.removed_branches | length', 1);
    owner.expectValue('Vesu', '.meta.removed_branches[0].branch_id', vesu);
    owner.expectValue('its coming visits', '.meta.removed_branches[0].upcoming_appointments', 1);
    await owner.expect(200, 'the same edit again', 'PATCH', path, {
      branch_ids: [fixture.branches.adajan],
    });
    owner.expectValue('retry: nothing left', '.meta.removed_branches', '[]');
    await owner.expect(200, 'an edit without branches', 'PATCH', path, { phone: '+919876500000' });
    owner.expectValue('no branch change', '.meta.removed_branches', '[]');
    const desk = new AppFlow(app, fixture).as('front_desk');
    await desk.expect(200, 'desk still reads it', 'GET', `/app/appointments/${visit}`);
    desk.expectValue('unchanged', '.data.status', 'scheduled');
  });

  it('a booking and a team save taking its default doctor off meet without a deadlock', async () => {
    const frontDesk = fixture.members.front_desk.membershipPublicId;
    const [firstDay = ''] = workDays;
    await owner.expect(200, 'contact', 'POST', '/app/contacts', {
      first_name: 'Om',
      last_name: `r${S}`,
      phones: [{ phone: `+91${digits}13`, is_primary: true }],
    });
    const contact = owner.last('.data.id');
    const saves: Record<string, (branch: string) => Promise<{ status: number }>> = {
      'the branch team save': (branch) =>
        new AppFlow(app, fixture)
          .as('owner')
          .call('PUT', `/app/branches/${branch}/members`, { membership_ids: [frontDesk] }),
      'the branch save with its team': (branch) =>
        new AppFlow(app, fixture)
          .as('owner')
          .call('PATCH', `/app/branches/${branch}`, { membership_ids: [frontDesk] }),
      'the member edit': () =>
        new AppFlow(app, fixture)
          .as('owner')
          .call('PATCH', `/tenancy/organization/memberships/${doctor}`, { branch_ids: [vesu] }),
    };
    let round = 0;
    for (const [label, save] of Object.entries(saves)) {
      round += 1;
      await owner.expect(
        200,
        'doctor back at Vesu',
        'PATCH',
        `/tenancy/organization/memberships/${doctor}`,
        {
          branch_ids: [vesu],
        },
      );
      await owner.expect(200, `branch ${label}`, 'POST', '/app/branches', {
        name: `Held ${round} ${S}`,
        address_line_one: '12 Ring Road',
        area: 'Held',
        city: 'Surat',
        postal_code: '395007',
        phone: '+919876543210',
        email: 'held@fixture.example',
        membership_ids: [doctor, frontDesk],
        default_doctor_membership_id: doctor,
      });
      const branch = owner.last('.data.id');
      // Hold the doctor's row at the branch, send the save (it waits there), then the booking —
      // so on release the save takes the row first, while the booking may already hold the branch.
      const holder = await getOperatorPool().connect();
      let answers: { status: number }[];
      try {
        await holder.query('BEGIN');
        await holder.query(
          `SELECT 1 FROM app.branch_members
             WHERE branch_id = (SELECT id FROM app.branches WHERE public_id = $1)
               AND membership_id = $2
           FOR UPDATE`,
          [branch, fixture.members.doctor.membershipId],
        );
        const sent = [save(branch)];
        await new Promise((resolve) => setTimeout(resolve, 300));
        sent.push(
          new AppFlow(app, fixture).as('owner').call('POST', '/app/appointments', {
            contact_id: contact,
            branch_id: branch,
            doctor_membership_id: doctor,
            appointment_date: firstDay,
            start_time: `1${round}:00`,
            service_label: 'Consultation',
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        await holder.query('COMMIT');
        answers = await Promise.all(sent);
      } finally {
        holder.release();
      }
      const [saved, booking] = answers.map((answer) => answer.status);
      expect(saved, `${label}: the save`).toBe(200);
      // The booking came second: it is refused with the plain reason (400), never a 409 from a
      // deadlock; a 200 would mean it went first, which the held order rules out.
      expect(booking, `${label}: the booking`).toBe(400);
    }
  });

  it('a branch save with its team (PATCH) tells the same: removed members and their coming visits', async () => {
    const frontDesk = fixture.members.front_desk.membershipPublicId;
    const pharmacist = fixture.members.pharmacist.membershipPublicId;
    const [firstDay = '', secondDay = ''] = workDays;
    await owner.expect(200, 'branch', 'POST', '/app/branches', {
      name: `Patched ${S}`,
      address_line_one: '12 Ring Road',
      area: 'Patched',
      city: 'Surat',
      postal_code: '395007',
      phone: '+919876543210',
      email: 'patched@fixture.example',
      membership_ids: [doctor, frontDesk, pharmacist],
    });
    const branch = owner.last('.data.id');
    const path = `/app/branches/${branch}`;
    await owner.expect(200, 'contact', 'POST', '/app/contacts', {
      first_name: 'Pia',
      last_name: `r${S}`,
      phones: [{ phone: `+91${digits}14`, is_primary: true }],
    });
    const contact = owner.last('.data.id');
    for (const [date, start] of [
      [firstDay, '16:00'],
      [secondDay, '16:00'],
    ] as const) {
      await owner.expect(200, `booking ${date}`, 'POST', '/app/appointments', {
        contact_id: contact,
        branch_id: branch,
        doctor_membership_id: doctor,
        appointment_date: date,
        start_time: start,
        service_label: 'Consultation',
      });
    }

    await owner.expect(200, 'no team sent', 'PATCH', path, { area: 'Patched again' });
    owner.expectValue('no team: nobody removed', '.meta.removed_members', '[]');

    await owner.expect(200, 'doctor off', 'PATCH', path, {
      membership_ids: [frontDesk, pharmacist],
    });
    owner.expectValue('one removed', '.meta.removed_members | length', 1);
    owner.expectValue('the doctor', '.meta.removed_members[0].membership_id', doctor);
    owner.expectValue('two coming', '.meta.removed_members[0].upcoming_appointments', 2);
    owner.expectValue('the branch is still the data', '.data.id', branch);

    await owner.expect(200, 'retry', 'PATCH', path, { membership_ids: [frontDesk, pharmacist] });
    owner.expectValue('retry: nobody removed', '.meta.removed_members', '[]');

    // Two saves at once, both taking the pharmacist off: reported by one of them only.
    const both = await Promise.all(
      [0, 1].map(() =>
        new AppFlow(app, fixture)
          .as('owner')
          .expect(200, 'a save', 'PATCH', path, { membership_ids: [frontDesk] }),
      ),
    );
    const reported = both.flatMap(
      (body) =>
        (body as { meta: { removed_members: { membership_id: string }[] } }).meta.removed_members,
    );
    expect(reported.map((row) => row.membership_id)).toEqual([pharmacist]);
  });

  it('a removed therapist counts the coming visits that name them too — each person for each visit', async () => {
    const therapist = fixture.members.therapist.membershipPublicId;
    const frontDesk = fixture.members.front_desk.membershipPublicId;
    const [firstDay = '', secondDay = ''] = workDays;
    await owner.expect(200, 'branch', 'POST', '/app/branches', {
      name: `Therapy ${S}`,
      address_line_one: '12 Ring Road',
      area: 'Therapy',
      city: 'Surat',
      postal_code: '395007',
      phone: '+919876543210',
      email: 'therapy@fixture.example',
      membership_ids: [doctor, therapist, frontDesk],
    });
    const branch = owner.last('.data.id');
    await owner.expect(200, 'contact', 'POST', '/app/contacts', {
      first_name: 'Tara',
      last_name: `r${S}`,
      phones: [{ phone: `+91${digits}15`, is_primary: true }],
    });
    const contact = owner.last('.data.id');
    const book = (date: string, start: string, withTherapist: boolean) =>
      owner.expect(200, `booking ${date} ${start}`, 'POST', '/app/appointments', {
        contact_id: contact,
        branch_id: branch,
        doctor_membership_id: doctor,
        ...(withTherapist ? { therapist_membership_id: therapist } : {}),
        appointment_date: date,
        start_time: start,
        service_label: 'Consultation',
      });
    await book(firstDay, '17:00', true);
    await book(secondDay, '17:00', true);
    await book(secondDay, '18:00', false);

    await owner.expect(200, 'doctor and therapist off', 'PUT', `/app/branches/${branch}/members`, {
      membership_ids: [frontDesk],
    });
    const { removed_members: removedMembers } = (
      owner.lastBody() as {
        meta: { removed_members: { membership_id: string; upcoming_appointments: number }[] };
      }
    ).meta;
    const counts = Object.fromEntries(
      removedMembers.map((row) => [row.membership_id, row.upcoming_appointments]),
    );
    expect(counts).toEqual({ [doctor]: 3, [therapist]: 2 });
  });
});
