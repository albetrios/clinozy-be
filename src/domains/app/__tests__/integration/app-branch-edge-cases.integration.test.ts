import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorPool, operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Closing or changing a branch never hides a booked patient, empties a list or saves half of a
 * change (iteration fix-lane-seven-edge-cases-2026-12-29-pqqe, A-2 – A-6): the saved branch filter,
 * a close with coming visits, a close and a booking at once, a closed branch's records, and a
 * branch saved with its team. Every test opens a branch of its own.
 */
describe('App — branch edge cases (fix-lane-seven-edge-cases)', () => {
  const S = String(Date.now());
  const digits = `7${S.slice(-7)}`;
  const REASON = '.error.reason';
  const FIELDS = '[.error.errors[].field] | join(",")';
  const PREFERENCES = '/app/memberships/me/preferences';
  const COMING = 'branch_has_coming_visits';
  const DEFAULTS =
    '[.data.default_doctor_membership_id, .data.default_front_desk_membership_id] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let doctor = '';
  let frontDesk = '';
  let accountant = '';
  let workDays: string[] = [];
  let contact = '';
  let slots = 0;
  let people = 0;

  /** A flow acting as one fixture member. */
  const as = (role: AppFixtureRole) => new AppFlow(app, fixture).as(role);

  /** A new open branch and its team; its id. */
  async function openBranch(
    name: string,
    team: string[] = [doctor, frontDesk],
    extra: Record<string, unknown> = {},
  ): Promise<string> {
    await owner.expect(200, `branch ${name}`, 'POST', '/app/branches', {
      name: `${name} ${S}`,
      address_line_one: '12 Ring Road',
      area: name,
      city: 'Surat',
      postal_code: '395007',
      phone: '+919876543210',
      email: 'branch@fixture.example',
      membership_ids: team,
      ...extra,
    });
    return owner.last('.data.id');
  }

  /** A free half hour of the doctor's on a coming working day — never the same one twice. */
  function nextSlot(): { appointment_date: string; start_time: string } {
    const index = slots;
    slots += 1;
    const minutes = 600 + (index % 14) * 30;
    const hour = String(Math.floor(minutes / 60)).padStart(2, '0');
    return {
      appointment_date: workDays[Math.floor(index / 14)]!,
      start_time: `${hour}:${String(minutes % 60).padStart(2, '0')}`,
    };
  }

  /** A booking's body at a branch. */
  const booking = (branch: string) => ({
    contact_id: contact,
    branch_id: branch,
    doctor_membership_id: doctor,
    service_label: 'Consultation',
    ...nextSlot(),
  });

  /** Books a visit at a branch as the owner; its id. */
  async function book(branch: string): Promise<string> {
    await owner.expect(200, 'a visit', 'POST', '/app/appointments', booking(branch));
    return owner.last('.data.id');
  }

  /** Moves a visit to another day behind the app's back (a day that has come, or gone by). */
  async function putOnDay(visit: string, offset: number): Promise<void> {
    await operatorQuery`
      UPDATE app.appointments SET appointment_date = ${calendarDay(fixture, offset)}::date
      WHERE public_id = ${visit}
    `;
  }

  /** Closes a branch the way one closed before this fix was: its visits left where they were. */
  async function closeBehind(branch: string): Promise<void> {
    await operatorQuery`UPDATE app.branches SET is_active = false WHERE public_id = ${branch}`;
  }

  /** Closes a branch through the app; refused with `reason`, or saved. */
  async function close(branch: string, reason?: string): Promise<void> {
    await owner.expect(reason ? 409 : 200, 'the close', 'PATCH', `/app/branches/${branch}`, {
      is_active: false,
    });
    if (reason) owner.expectValue('why', REASON, reason);
  }

  /** Everything a branch save may write: the branch as read, and its team. */
  async function stateOf(branch: string): Promise<string> {
    await owner.expect(200, 'the branch', 'GET', `/app/branches/${branch}`);
    const fields = owner.last('.data | tostring');
    await owner.expect(200, 'its team', 'GET', `/app/branches/${branch}/members`);
    return `${fields} ${owner.last('.data | tostring')}`;
  }

  /** The branch's team, by membership id. */
  async function teamOf(branch: string): Promise<string[]> {
    await owner.expect(200, 'the team', 'GET', `/app/branches/${branch}/members`);
    return owner.last('[.data[].membership_id] | sort | join(",")').split(',').filter(Boolean);
  }

  /** How many visits are still to come at closed branches of the organization. */
  async function comingAtClosed(branch: string): Promise<number> {
    const [row] = await operatorQuery<{ count: string }[]>`
      SELECT count(*)::text AS count FROM app.appointments a
        JOIN app.branches b ON b.id = a.branch_id
      WHERE b.public_id = ${branch} AND NOT b.is_active AND a.deleted_at IS NULL
        AND a.status IN ('scheduled', 'confirmed')
        AND a.appointment_date >= ${calendarDay(fixture, 0)}::date
    `;
    return Number(row?.count);
  }

  /**
   * Sends calls that all need one row, one after the other, while the row is held — then lets them
   * through: they meet in this order every time.
   */
  async function inOrder<Answer>(options: {
    hold: { table: 'branches' | 'appointments'; id: string };
    calls: readonly (() => Promise<Answer>)[];
  }): Promise<Answer[]> {
    const holder = await getOperatorPool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT 1 FROM app.${options.hold.table} WHERE public_id = $1 FOR NO KEY UPDATE`,
        [options.hold.id],
      );
      const sent: Promise<Answer>[] = [];
      for (const send of options.calls) {
        sent.push(send());
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await holder.query('COMMIT');
      return await Promise.all(sent);
    } finally {
      holder.release();
    }
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = as('owner');
    doctor = fixture.members.doctor.membershipPublicId;
    frontDesk = fixture.members.front_desk.membershipPublicId;
    accountant = fixture.members.accountant.membershipPublicId;
    const { timezone: timeZone } = fixture.organization;
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
    workDays = Array.from({ length: 16 }, (_, index) => index + 2)
      .filter((offset) => weekday.format(new Date(Date.now() + offset * 86_400_000)) !== 'Sun')
      .map((offset) => calendarDay(fixture, offset));
    contact = await person('Asha');
    await owner.expect(200, 'a patient file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: fixture.branches.vesu,
    });
  });

  /** A contact of this run; its id. */
  async function person(firstName: string): Promise<string> {
    people += 1;
    await owner.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: S,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    return owner.last('.data.id');
  }

  afterAll(async () => {
    await app.close();
  });

  it.each(['owner', 'front_desk'] as const)(
    'A-2: a closed branch leaves the saved filter and stays out after a reopen (%s)',
    async (role) => {
      const [open, closing] = [await openBranch(`Kept ${role}`), await openBranch(`Shut ${role}`)];
      const member = as(role);
      const saved = '.data.branch_ids | sort | join(",")';
      await member.expect(200, 'choose two', 'PATCH', PREFERENCES, { branch_ids: [open, closing] });
      member.expectValue('both saved', saved, [open, closing].sort().join(','));

      await close(closing);
      await member.expect(200, 'after the close', 'GET', PREFERENCES);
      member.expectValue('the open one stays', saved, open);

      // A `branch:read` holder may still send a closed id: it is not answered back, now or later.
      const closedId = { branch_ids: [open, closing] };
      if (role === 'owner') {
        await member.expect(200, 'send it anyway', 'PATCH', PREFERENCES, closedId);
        member.expectValue('not answered back', saved, open);
      } else {
        await member.expect(400, 'not one to pick', 'PATCH', PREFERENCES, closedId);
        member.expectValue('field', FIELDS, 'branch_ids');
      }
      await owner.expect(200, 'reopen it', 'PATCH', `/app/branches/${closing}`, {
        is_active: true,
      });
      await member.expect(200, 'after the reopen', 'GET', PREFERENCES);
      member.expectValue('it does not come back by itself', saved, open);
    },
  );

  it('A-2: a save that does not open or close the branch keeps it in every filter', async () => {
    const branch = await openBranch('Renamed');
    await owner.expect(200, 'choose it', 'PATCH', PREFERENCES, { branch_ids: [branch] });
    await owner.expect(200, 'rename it', 'PATCH', `/app/branches/${branch}`, {
      name: `Renamed twice ${S}`,
      is_active: true,
    });
    await owner.expect(200, 'the filter', 'GET', PREFERENCES);
    owner.expectValue('still chosen', '.data.branch_ids | join(",")', branch);
  });

  it('A-3: a branch with coming visits is not closed — the number, in the reader’s language', async () => {
    const branch = await openBranch('Adajan');
    const visits = [await book(branch), await book(branch)];
    const before = await stateOf(branch);
    const patch = { is_active: false, area: 'Elsewhere', membership_ids: [accountant] };
    await owner.expect(409, 'two to come', 'PATCH', `/app/branches/${branch}`, patch);
    owner.expectValue('why', REASON, COMING);
    owner.expectValue(
      'the message',
      '.error.detail',
      `Adajan ${S} has 2 coming visits. Move or cancel them first.`,
    );
    expect(await stateOf(branch), 'nothing changed').toBe(before);
    await owner.expect(409, 'in Spanish', 'PATCH', `/app/branches/${branch}`, patch, {
      language: 'es',
    });
    owner.expectValue(
      'el mensaje',
      '.error.detail',
      `Adajan ${S} tiene 2 citas próximas. Muévelas o cancélalas primero.`,
    );

    await owner.expect(200, 'cancel one', 'POST', `/app/appointments/${visits[0]}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    await owner.expect(409, 'one to come', 'PATCH', `/app/branches/${branch}`, patch);
    owner.expectValue(
      'one, not many',
      '.error.detail',
      `Adajan ${S} has 1 coming visit. Move or cancel it first.`,
    );
    await owner.expect(200, 'move the other', 'PATCH', `/app/appointments/${visits[1]}`, {
      branch_id: fixture.branches.vesu,
    });
    await close(branch);
    owner.expectValue('closed', '.data.is_active', false);
  });

  it('A-3: today counts; past, cancelled, checked-in, no-show and deleted visits do not', async () => {
    const branch = await openBranch('Counted');
    const visit = await book(branch);
    await putOnDay(visit, 0);
    await close(branch, COMING);
    await owner.expect(200, 'they arrived', 'POST', `/app/appointments/${visit}/check-in`);
    const gone = await book(branch);
    await putOnDay(gone, -1);
    const missed = await book(branch);
    await putOnDay(missed, -2);
    await owner.expect(200, 'did not come', 'POST', `/app/appointments/${missed}/no-show`);
    const removed = await book(branch);
    await owner.expect(204, 'remove', 'DELETE', `/app/appointments/${removed}?reason=mistake`);
    await close(branch);

    // What would leave a coming visit at the closed branch is refused; a visit gone by is not one.
    await owner.expect(409, 'undo today’s', 'POST', `/app/appointments/${visit}/undo-check-in`);
    owner.expectValue('undo: why', REASON, 'slot_closed');
    await owner.expect(409, 'restore the coming', 'POST', `/app/appointments/${removed}/restore`);
    owner.expectValue('restore: why', REASON, 'slot_closed');
    await owner.expect(204, 'remove', 'DELETE', `/app/appointments/${gone}?reason=mistake`);
    await owner.expect(200, 'restore the past', 'POST', `/app/appointments/${gone}/restore`);
    expect(await comingAtClosed(branch)).toBe(0);

    // A closed branch with a coming visit from before the fix still saves, and closes no second time.
    await operatorQuery`
      UPDATE app.appointments SET deleted_at = NULL, delete_reason = NULL WHERE public_id = ${removed}
    `;
    await owner.expect(200, 'sent closed again', 'PATCH', `/app/branches/${branch}`, {
      is_active: false,
      area: 'Old town',
    });
  });

  it('A-4: a booking and a close at once — whoever holds the branch first wins, the other is refused', async () => {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 250));
    for (const first of ['booking', 'close'] as const) {
      const branch = await openBranch(`Race ${first}`);
      const body = booking(branch);
      const send = {
        booking: () => as('front_desk').call('POST', '/app/appointments', body),
        close: () => as('owner').call('PATCH', `/app/branches/${branch}`, { is_active: false }),
      };
      const second = first === 'booking' ? 'close' : 'booking';
      // Hold the branch so both queue behind it, in this order.
      const holder = await getOperatorPool().connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM app.branches WHERE public_id = $1 FOR UPDATE', [branch]);
        const winner = send[first]();
        await pause();
        const loser = send[second]();
        await pause();
        await holder.query('COMMIT');
        expect((await winner).status, `${first} first`).toBe(200);
        const refused = await loser;
        expect(refused.status, `${second} second`).toBe(409);
        expect(refused.body).toMatchObject({
          error: { reason: first === 'booking' ? COMING : 'slot_closed' },
        });
      } finally {
        holder.release();
      }
      expect(await comingAtClosed(branch)).toBe(0);
    }
  });

  it('A-4: every way back to a coming visit, against a close, sent at once — never both, never stuck', async () => {
    for (const way of ['create', 'move', 'reinstate', 'restore', 'copy'] as const) {
      const branch = await openBranch(`At once ${way}`);
      const visit = await book(way === 'move' ? fixture.branches.vesu : branch);
      const path = `/app/appointments/${visit}`;
      if (way === 'reinstate' || way === 'copy') {
        await owner.expect(200, 'cancel', 'POST', `${path}/cancel`, {
          cancel_reason: 'patient_asked',
        });
      }
      if (way === 'restore') await owner.expect(204, 'remove', 'DELETE', `${path}?reason=mistake`);
      const slot = nextSlot();
      const calls = {
        create: () => as('owner').call('POST', '/app/appointments', booking(branch)),
        move: () => as('owner').call('PATCH', path, { branch_id: branch }),
        reinstate: () => as('owner').call('POST', `${path}/reinstate`),
        restore: () => as('owner').call('POST', `${path}/restore`),
        copy: () => as('owner').call('POST', `${path}/copy`, slot),
      };
      const [back, closed] = await Promise.all([
        calls[way](),
        as('owner').call('PATCH', `/app/branches/${branch}`, {
          is_active: false,
          membership_ids: [doctor],
        }),
      ]);
      expect([back.status, closed.status].sort(), way).toEqual([200, 409]);
      expect(await comingAtClosed(branch), way).toBe(0);
    }
  });

  it('A-4: a filter saved while its branch closes never keeps it, whichever comes first', async () => {
    for (const first of ['save', 'close'] as const) {
      const branch = await openBranch(`Filtered ${first}`);
      const send = {
        save: () => as('front_desk').call('PATCH', PREFERENCES, { branch_ids: [branch] }),
        close: () => as('owner').call('PATCH', `/app/branches/${branch}`, { is_active: false }),
      };
      const [answer] = await inOrder({
        hold: { table: 'branches', id: branch },
        calls: [send[first], send[first === 'save' ? 'close' : 'save']],
      });
      expect(answer?.status, first).toBe(200);
      // Read behind the app: a reopen would clear the choice by itself.
      const [row] = await operatorQuery<{ count: string }[]>`
        SELECT count(*)::text AS count FROM app.membership_preference_branches p
          JOIN app.branches b ON b.id = p.branch_id
        WHERE b.public_id = ${branch}
      `;
      expect(Number(row?.count), first).toBe(0);
    }
  });

  it('A-6: two saves of one team at once leave one of them, never both together', async () => {
    const branch = await openBranch('Two teams', [frontDesk]);
    const path = `/app/branches/${branch}`;
    const answers = await inOrder({
      hold: { table: 'branches', id: branch },
      calls: [
        () => as('owner').call('PATCH', path, { membership_ids: [doctor] }),
        () => as('owner').call('PATCH', path, { membership_ids: [accountant] }),
      ],
    });
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await teamOf(branch)).toEqual([accountant]);
  });

  it('A-5: who works at a closed branch sees its records and moves or cancels its visits', async () => {
    const branch = await openBranch('Closed', [doctor, frontDesk, accountant]);
    const elsewhere = await openBranch('Closed elsewhere', [doctor]);
    const [moving, cancelled, unseen] = [
      await book(branch),
      await book(branch),
      await book(elsewhere),
    ];
    const lead = async (at: string) => ({
      contact_id: await person('Lead'),
      source: 'walk_in',
      branch_id: at,
    });
    await owner.expect(200, 'a lead', 'POST', '/app/leads', await lead(branch));
    const leadId = owner.last('.data.id');
    await owner.expect(200, 'a task', 'POST', '/app/tasks', {
      title: 'Call about the visit',
      owner_membership_id: frontDesk,
      appointment_id: moving,
      due_at: `${calendarDay(fixture, 1)}T05:00:00.000Z`,
    });
    const task = owner.last('.data.id');
    await owner.expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Peel ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 0,
    });
    const offering = owner.last('.data.id');
    const bill = (at: string) => ({
      branch_id: at,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    await owner.expect(200, 'a bill', 'POST', '/app/invoices', bill(branch));
    const invoice = owner.last('.data.id');
    const receipt = (at: string) => ({
      kind: 'receipt',
      branch_id: at,
      contact_id: contact,
      invoice_id: invoice,
      splits: [{ mode: 'cash', amount: 100 }],
    });
    await owner.expect(200, 'a receipt', 'POST', '/app/payments', receipt(branch));
    const payment = owner.last('.data.id');
    await closeBehind(branch);
    await closeBehind(elsewhere);

    const desk = as('front_desk');
    for (const [list, id, filter] of [
      ['appointments', moving, 'branch_ids'],
      ['leads', leadId, 'branch_ids'],
      ['tasks', task, 'branch_id'],
      ['invoices', invoice, 'branch_id'],
      ['payments', payment, 'branch_id'],
    ] as const) {
      await desk.expect(200, `read ${list}`, 'GET', `/app/${list}/${id}`);
      await desk.expect(200, `list ${list}`, 'GET', `/app/${list}?limit=100&${filter}=${branch}`);
      desk.expectValue(`${list} lists it`, `[.data[] | select(.id == "${id}")] | length`, 1);
    }
    const doctorFlow = as('doctor');
    await doctorFlow.expect(200, 'the doctor', 'GET', `/app/appointments/${moving}`);
    await doctorFlow.expect(
      200,
      'the export',
      'GET',
      `/app/appointments/exports?branch_ids=${branch}`,
    );
    expect(JSON.stringify(doctorFlow.lastBody())).toContain('Consultation');
    const counts = `/app/appointments/daily-counts?date_from=${workDays[0]}&date_to=${workDays.at(-1)}&branch_ids=${branch}`;
    await desk.expect(200, 'the counts', 'GET', counts);
    const days = (desk.lastBody() as { data: { total: number }[] }).data;
    expect(
      days.reduce((sum, day) => sum + day.total, 0),
      'both visits',
    ).toBe(2);
    await desk.expect(404, 'a branch not theirs', 'GET', `/app/appointments/${unseen}`);
    await desk.expect(200, 'the picker', 'GET', '/app/branches/my');
    desk.expectValue('open ones only', `[.data[] | select(.id == "${branch}")] | length`, 0);

    // What is there already is worked: kept, moved out, cancelled.
    await desk.expect(200, 'keeps its branch', 'PATCH', `/app/leads/${leadId}`, {
      branch_id: branch,
      source: 'referral',
    });
    await desk.expect(409, 'move within', 'PATCH', `/app/appointments/${moving}`, nextSlot());
    desk.expectValue('within: why', REASON, 'slot_closed');
    await desk.expect(200, 'move out', 'PATCH', `/app/appointments/${moving}`, {
      branch_id: fixture.branches.vesu,
    });
    await desk.expect(200, 'cancel', 'POST', `/app/appointments/${cancelled}/cancel`, {
      cancel_reason: 'patient_asked',
    });

    // Nothing new, and no money, goes there.
    await desk.expect(400, 'move back in', 'PATCH', `/app/appointments/${moving}`, {
      branch_id: branch,
    });
    desk.expectValue('move in: field', FIELDS, 'branch_id');
    for (const [path, body] of [
      ['/app/appointments', booking(branch)],
      ['/app/leads', await lead(branch)],
      ['/app/invoices', bill(branch)],
      ['/app/invoices/preview', bill(branch)],
      ['/app/payments', receipt(branch)],
    ] as const) {
      await desk.expect(400, `new: ${path}`, 'POST', path, body);
      desk.expectValue(`${path}: field`, FIELDS, 'branch_id');
    }
    const refund = { amount: 50, reason: 'Goodwill', splits: [{ mode: 'cash', amount: 50 }] };
    const creditNotes = `/app/invoices/${invoice}/credit-notes`;
    const books = as('accountant');
    await books.expect(400, 'a refund', 'POST', creditNotes, refund);
    books.expectValue('refund: field', FIELDS, 'branch_id');
    await books.expect(200, 'no note either', 'GET', creditNotes);
    books.expectValue('none', '.data | length', 0);
    // Nor does the money already there change, leave or come back (LS20).
    const paid = `/app/payments/${payment}`;
    const more = { splits: [{ mode: 'cash', amount: 700 }] };
    const refusals = [
      [desk, 'more on a receipt', 'PATCH', paid, more],
      [desk, 'more on a bill', 'PATCH', `/app/invoices/${invoice}`, { items: bill(branch).items }],
      [books, 'a receipt taken out', 'DELETE', `${paid}?reason=mistake`, undefined],
    ] as const;
    for (const [who, label, method, path, body] of refusals) {
      await who.expect(400, label, method, path, body);
      who.expectValue(`${label}: field`, FIELDS, 'branch_id');
    }
    await owner.expect(200, 'every branch’s reader corrects it', 'PATCH', paid, {
      splits: [{ mode: 'cash', amount: 150 }],
    });
    await owner.expect(204, 'and takes it out', 'DELETE', `${paid}?reason=mistake`);
    await books.expect(400, 'a receipt put back', 'POST', `${paid}/restore`);
    books.expectValue('put back: field', FIELDS, 'branch_id');
    await owner.expect(200, 'the owner puts it back', 'POST', `${paid}/restore`);
    await owner.expect(200, 'every branch’s reader may', 'POST', creditNotes, refund);
  });

  it('A-6: a branch saved with its team while a member’s own branches change — neither waits forever', async () => {
    const branch = await openBranch('Both ways', undefined, {
      default_doctor_membership_id: doctor,
      default_front_desk_membership_id: frontDesk,
    });
    const path = `/app/branches/${branch}`;
    const member = `/tenancy/organization/memberships/${frontDesk}`;
    for (const team of [[doctor], [doctor, frontDesk], [frontDesk], [doctor, frontDesk]]) {
      const answers = await Promise.all([
        as('owner').call('PATCH', path, { membership_ids: team, area: 'Both ways' }),
        as('owner').call('PATCH', member, { branch_ids: [fixture.branches.vesu] }),
        as('owner').call('PUT', `${path}/members`, { membership_ids: team }),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    }
  });

  it('A-3, LS17: a visit moved to another branch at the same hour is a move; another doctor’s is not', async () => {
    const [from, to] = [await openBranch('From'), await openBranch('To')];
    const place = async (branch: string, kind: 'rooms' | 'machines') => {
      await owner.expect(200, kind, 'POST', `/app/branches/${branch}/${kind}`, { name: 'One' });
      return owner.last('.data.id');
    };
    const [room, machine] = [await place(from, 'rooms'), await place(from, 'machines')];
    const newRoom = await place(to, 'rooms');
    const visit = await book(from);
    const path = `/app/appointments/${visit}`;
    const STATE =
      '[.data.status, .data.move_count, (.data.rescheduled_from != null), .data.reminder_status, .data.is_confirmed_by_reply] | map(tostring) | join(",")';
    await owner.expect(200, 'its places', 'PATCH', path, {
      branch_room_id: room,
      branch_machine_id: machine,
    });
    await owner.expect(200, 'confirm', 'POST', `${path}/confirm`);
    await operatorQuery`
      UPDATE app.appointments SET reminder_status = 'confirm_requested', is_confirmed_by_reply = true
      WHERE public_id = ${visit}
    `;
    const kept = 'confirmed,0,false,confirm_requested,true';
    await owner.expect(200, 'another doctor', 'PATCH', path, {
      doctor_membership_id: fixture.members.admin.membershipPublicId,
    });
    owner.expectValue('no move', STATE, kept);
    await owner.expect(200, 'its own branch again', 'PATCH', path, { branch_id: from });
    owner.expectValue('still no move', STATE, kept);

    for (const [field, places] of [
      ['branch_room_id', {}],
      ['branch_room_id', { branch_machine_id: null }],
      ['branch_machine_id', { branch_room_id: newRoom }],
    ] as const) {
      await owner.expect(400, `old ${field}`, 'PATCH', path, { branch_id: to, ...places });
      owner.expectValue('field', FIELDS, field);
    }
    await owner.expect(200, 'untouched', 'GET', path);
    owner.expectValue('nothing changed', STATE, kept);
    const task = async (label: string) => {
      await owner.expect(200, label, 'POST', '/app/tasks', {
        title: `${label} ${Date.now()}`,
        due_at: '2030-01-01T10:00:00Z',
        owner_role: 'front_desk',
        appointment_id: visit,
      });
      return owner.last('.data.id');
    };
    const [openTask, doneTask] = [await task('Call before the visit'), await task('Done call')];
    await owner.expect(200, 'one is done', 'POST', `/app/tasks/${doneTask}/resolve`, {
      outcome: 'done',
    });
    await owner.expect(200, 'the branch alone', 'PATCH', path, {
      branch_id: to,
      branch_room_id: null,
      branch_machine_id: null,
    });
    // It left no slot: `rescheduled_from` is a day and an hour.
    owner.expectValue('a move', STATE, 'scheduled,1,false,not_sent,false');
    owner.expectValue('there', '.data.branch_id', to);
    await owner.expect(200, 'its open task', 'GET', `/app/tasks/${openTask}`);
    owner.expectValue('went along', '.data.branch_id', to);
    await owner.expect(200, 'its done task', 'GET', `/app/tasks/${doneTask}`);
    owner.expectValue('stays where it was done', '.data.branch_id', from);
    await close(from);
  });

  it('LS18: a moved visit’s task leaves an owner who does not work there, and a restored one follows', async () => {
    const [from, to] = [await openBranch('Task from'), await openBranch('Task to', [doctor])];
    const visit = await book(from);
    const task = async (label: string, member: string) => {
      await owner.expect(200, label, 'POST', '/app/tasks', {
        title: label,
        due_at: `${calendarDay(fixture, 1)}T05:00:00.000Z`,
        owner_membership_id: member,
        appointment_id: visit,
      });
      return owner.last('.data.id');
    };
    const [desk, kept, removed, removedDesk] = [
      await task('The desk’s', frontDesk),
      await task('The doctor’s', doctor),
      await task('Taken back', doctor),
      await task('The desk’s, taken back', frontDesk),
    ];
    await owner.expect(204, 'remove one', 'DELETE', `/app/tasks/${removed}?reason=mistake`);
    await owner.expect(204, 'and one', 'DELETE', `/app/tasks/${removedDesk}?reason=mistake`);
    await owner.expect(200, 'the move', 'PATCH', `/app/appointments/${visit}`, { branch_id: to });
    const OWNER =
      '[.data.branch_id, .data.owner_membership_id, .data.owner_role] | map(tostring) | join(",")';
    await owner.expect(200, 'put it back', 'POST', `/app/tasks/${removed}/restore`);
    await owner.expect(200, 'and the other', 'POST', `/app/tasks/${removedDesk}/restore`);
    owner.expectValue('its answer says so', OWNER, `${to},null,front_desk`);

    for (const [id, holder] of [
      [desk, 'null,front_desk'],
      [kept, `${doctor},null`],
      [removed, `${doctor},null`],
      [removedDesk, 'null,front_desk'],
    ] as const) {
      await owner.expect(200, 'the task', 'GET', `/app/tasks/${id}`);
      owner.expectValue('where, and whose', OWNER, `${to},${holder}`);
    }
  });

  it('LS18: a visit moved while its task is resolved — neither is refused', async () => {
    const [from, to] = [await openBranch('Busy from'), await openBranch('Busy to')];
    const visit = await book(from);
    const due_at = `${calendarDay(fixture, 1)}T05:00:00.000Z`;
    await owner.expect(200, 'a task', 'POST', '/app/tasks', {
      title: 'Call first',
      due_at,
      owner_role: 'front_desk',
      appointment_id: visit,
    });
    const path = `/app/tasks/${owner.last('.data.id')}/resolve`;
    const answers = await inOrder({
      hold: { table: 'appointments', id: visit },
      calls: [
        () => as('owner').call('PATCH', `/app/appointments/${visit}`, { branch_id: to }),
        () =>
          as('owner').call('POST', path, {
            outcome: 'done',
            next: { title: 'Again', due_at, owner_role: 'front_desk' },
          }),
      ],
    });
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
  });

  it('A-6: a refused save leaves the team, the defaults and every field as they were', async () => {
    const branch = await openBranch('Whole', undefined, {
      default_doctor_membership_id: doctor,
      default_front_desk_membership_id: frontDesk,
    });
    const visit = await book(branch);
    const before = await stateOf(branch);
    const patch = { area: 'Changed', membership_ids: [accountant] };
    const refusals: [number, string, Record<string, unknown>][] = [
      [409, 'a taken name', { name: 'vesu' }],
      [409, 'a second main branch', { is_main: true }],
      [409, 'someone else’s change', { expected_updated_at: '2020-01-01T00:00:00Z' }],
      [409, 'coming visits', { is_active: false }],
      [400, 'a default not on the new team', { default_doctor_membership_id: doctor }],
      [400, 'a member who is not here', { membership_ids: ['mem_aaaaaaaaaaaaaaaaaaaaa'] }],
      [400, 'hours that end before they start', { closes_at: '09:00' }],
    ];
    for (const [status, label, extra] of refusals) {
      await owner.expect(status, label, 'PATCH', `/app/branches/${branch}`, { ...patch, ...extra });
      expect(await stateOf(branch), label).toBe(before);
    }
    await owner.expect(400, 'the default: field', 'PATCH', `/app/branches/${branch}`, {
      ...patch,
      default_doctor_membership_id: doctor,
    });
    owner.expectValue('the default: field', FIELDS, 'default_doctor_membership_id');
    await owner.expect(400, 'the member: field', 'PATCH', `/app/branches/${branch}`, {
      membership_ids: ['mem_aaaaaaaaaaaaaaaaaaaaa'],
    });
    owner.expectValue('the member: field', FIELDS, 'membership_ids');
    await owner.expect(200, 'cancel', 'POST', `/app/appointments/${visit}/cancel`, {
      cancel_reason: 'patient_asked',
    });
  });

  it('A-6: a save that passes writes both; a default who leaves is cleared, the invited and paused stay', async () => {
    const therapist = fixture.members.therapist;
    const counsellor = fixture.members.counsellor;
    await operatorQuery`
      UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${therapist.membershipId}
    `;
    await operatorQuery`
      UPDATE tenancy.memberships SET status = 'invited' WHERE id = ${counsellor.membershipId}
    `;
    const waiting = [therapist.membershipPublicId, counsellor.membershipPublicId];
    const branch = await openBranch('Both', [doctor, frontDesk, ...waiting], {
      default_doctor_membership_id: doctor,
      default_front_desk_membership_id: frontDesk,
    });
    const path = `/app/branches/${branch}`;
    const updatedAt = owner.last('.data.updated_at');

    await owner.expect(200, 'the team alone', 'PATCH', path, {
      membership_ids: [doctor, ...waiting],
      expected_updated_at: updatedAt,
    });
    owner.expectValue('who left is no default', DEFAULTS, `${doctor},null`);
    expect(owner.last('.data.updated_at') > updatedAt, 'it is a change').toBe(true);
    expect(await teamOf(branch)).toEqual([doctor, ...waiting].sort());

    await owner.expect(200, 'both, the default a new member', 'PATCH', path, {
      area: 'New town',
      membership_ids: [frontDesk, accountant, ...waiting],
      default_front_desk_membership_id: frontDesk,
    });
    owner.expectValue('the area', '.data.area', 'New town');
    owner.expectValue('the defaults', DEFAULTS, `null,${frontDesk}`);
    expect(await teamOf(branch)).toEqual([frontDesk, accountant, ...waiting].sort());

    await owner.expect(200, 'no team sent', 'PATCH', path, { area: 'Old town' });
    expect((await teamOf(branch)).length, 'the team is left alone').toBe(4);
    await owner.expect(200, 'an empty team', 'PATCH', path, { membership_ids: [] });
    expect(await teamOf(branch)).toEqual([]);
  });
});
