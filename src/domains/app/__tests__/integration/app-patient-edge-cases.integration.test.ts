import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

const REPAIR = '20261229044800_repair_deleted_patients_sessions_and_plan_lines.sql';
const NOTE = 'LHR only after abortion check-up';
const COMPLAINT = 'HIV positive, dark spots on cheek';

/**
 * Six edge cases of the patient file (iteration fix-lane-four-edge-cases-2026-12-29-ssrp): private
 * notes, deleted patients, plan ideas, session numbers and plan lines — each through the routes, as
 * the roles that meet it, and the records the bugs left wrong before their fix.
 */
describe('App — patient edge cases (fix-lane-four-edge-cases)', () => {
  const S = String(Date.now());
  const digits = `8${S.slice(-7)}`;
  const PLANNED = '.data.next_offering_ids | join("|")';
  const HELD = '.data.held_offering_ids | join("|")';
  const SESSIONS = '[.data[] | .sessions_left] | sort | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let people = 0;

  interface Person {
    contact: string;
    file: string;
    phone: string;
  }

  async function open(contact: string): Promise<string> {
    await flow.expect(200, 'a patient file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: branch,
    });
    return flow.last('.data.id');
  }

  async function person(firstName: string): Promise<Person> {
    people += 1;
    const phone = `+91${digits}${String(people).padStart(2, '0')}`;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    return { contact, phone, file: await open(contact) };
  }

  async function offering(name: string, body: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category: 'treatment',
      price: 2000,
      gst_percent: 0,
      ...body,
    });
    return flow.last('.data.id');
  }

  async function bill(contact: string, item: Record<string, unknown>): Promise<string> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ quantity: 1, ...item }],
    });
    return flow.last('.data.id');
  }

  async function bought(file: string): Promise<string> {
    await flow.expect(200, 'what they bought', 'GET', `/app/patients/${file}/offerings`);
    return flow.last('.data[0].id');
  }

  async function note(file: string, kind: string, text: string): Promise<void> {
    await flow.expect(200, `a ${kind}`, 'POST', `/app/patients/${file}/clinical-notes`, {
      kind,
      text,
    });
  }

  async function remove(file: string): Promise<void> {
    await flow.expect(204, 'delete the file', 'DELETE', `/app/patients/${file}?reason=mistake`);
  }

  async function record(file: string, patientOffering?: string): Promise<string> {
    await flow.expect(200, 'a session', 'POST', `/app/patients/${file}/treatments`, {
      name: 'Laser',
      ...(patientOffering ? { patient_offering_id: patientOffering } : {}),
    });
    return flow.last('.data.id');
  }

  async function numbers(file: string): Promise<string> {
    await flow.expect(200, 'the sessions', 'GET', `/app/patients/${file}/treatments?limit=50`);
    return flow.last(
      '[.data[] | select(.status == "done") | .session_number] | sort | map(tostring) | join(",")',
    );
  }

  async function checkIn(file: string, nextOfferings?: string[]): Promise<void> {
    await flow.expect(200, 'a check-in', 'POST', `/app/patients/${file}/check-ins`, {
      feel: 'better',
      score: 8,
      ...(nextOfferings ? { next_offering_ids: nextOfferings } : {}),
    });
  }

  /** The statuses of an offering's lines in the plan. */
  async function linesOf(file: string, service: string): Promise<string> {
    await flow.expect(200, 'the plan', 'GET', `/app/patients/${file}/offering-suggestions`);
    return flow.last(
      `[.data[] | select(.offering_id == "${service}") | .status] | sort | join(",")`,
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
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-1, A-2: the words of a note reach only who may read notes — in ideas and in the plan', async () => {
    flow.as('owner');
    // Hair removal comes first on this menu: A-3 below relies on it
    const lhr = await offering('Laser hair removal', { price: 2500 });
    await offering('Chemical peel', { price: 1800 });
    const kavya = await person('Kavya');
    await note(kavya.file, 'treatment_suggestion', NOTE);
    await note(kavya.file, 'complaint', COMPLAINT);
    const ideas = `/app/patients/${kavya.file}/offering-ideas`;
    const plan = `/app/patients/${kavya.file}/offering-suggestions`;

    flow.as('doctor');
    await flow.expect(200, 'the doctor reads the ideas', 'GET', ideas);
    expect(flow.last('[.data[].reason] | join(" / ")')).toBe(
      `Doctor's note · “${NOTE}” / Complaint · ${COMPLAINT}`,
    );
    await flow.expect(200, 'and adds one, with its reason', 'POST', plan, {
      offering_id: lhr,
      reason: `Doctor's note · “${NOTE}”`,
    });
    const line = flow.last('.data.id');

    for (const role of ['front_desk', 'accountant', 'marketing'] as const) {
      flow.as(role);
      await flow.expect(200, `${role} reads the ideas`, 'GET', ideas);
      expect(flow.last('[.data[] | "\\(.offering_name)|\\(.reason)"] | join(",")'), role).toBe(
        `Chemical peel ${S}|From the doctor's notes`,
      );
      for (const path of [plan, `${plan}/${line}`]) {
        await flow.expect(200, `${role} reads the plan`, 'GET', path);
        expect(JSON.stringify(flow.lastBody()), role).not.toContain('abortion');
      }
    }
    flow.as('front_desk');
    await flow.expect(200, 'the front desk changes the line', 'PATCH', `${plan}/${line}`, {
      quantity: 2,
    });
    flow.expectValue('without reading why', '.data.reason', 'null');
    await flow.expect(403, 'nor clearing it blind', 'PATCH', `${plan}/${line}`, { reason: null });
    flow.expectValue('refused by name', '.error.reason', 'field_permission_required');
    flow.as('doctor');
    await flow.expect(200, 'the doctor still reads why', 'GET', `${plan}/${line}`);
    flow.expectValue('the reason is kept', '.data.reason', `Doctor's note · “${NOTE}”`);
  });

  it('A-3, A-4: hair fall is never answered with hair removal; a word inside a word is none', async () => {
    flow.as('owner');
    const complain = async (text: string): Promise<string> => {
      const { file } = await person('Idea');
      await note(file, 'complaint', text);
      await flow.expect(200, text, 'GET', `/app/patients/${file}/offering-ideas`);
      return flow.last('[.data[].offering_name] | join(",")');
    };
    expect(await complain('Hair fall since 3 months'), 'only hair removal on the menu').toBe('');
    await offering('PRP for scalp', { price: 4000 });
    expect(await complain('Hair fall since 3 months')).toBe(`PRP for scalp ${S}`);
    expect(await complain('Hairfall, losing hair')).toBe(`PRP for scalp ${S}`);
    expect(await complain('Constant itching on legs')).toBe('');
    expect(await complain('Skin thinning after steroid cream')).toBe('');
    expect(await complain('Tan on arms')).toBe(`Chemical peel ${S}`);
  });

  it("A-6: a deleted patient's prescription and sessions leave every clinic-wide list, and come back", async () => {
    flow.as('owner');
    const { file } = await person('Deleted');
    await flow.expect(200, 'a prescription', 'POST', `/app/patients/${file}/prescriptions`, {
      doctor_membership_id: fixture.members.doctor.membershipPublicId,
      prescription_date: calendarDay(fixture, 0),
      items: [{ medicine_name: 'Doxycycline 100' }],
    });
    const prescription = flow.last('.data.id');
    await flow.expect(
      200,
      'approved',
      'POST',
      `/app/patients/${file}/prescriptions/${prescription}/approve`,
    );
    const session = await record(file);
    const lists = async (): Promise<string> => {
      flow.as('pharmacist');
      await flow.expect(
        200,
        'to fill',
        'GET',
        '/app/patient-prescriptions?status=approved&is_filled=false',
      );
      const queue = flow.last(
        `"\\([.data[] | select(.id == "${prescription}")] | length)/\\(.meta.pagination.estimated_total)"`,
      );
      flow.as('owner');
      await flow.expect(200, 'every session', 'GET', '/app/patient-treatments?limit=100');
      return `${queue} ${flow.last(`[.data[] | select(.id == "${session}")] | length`)}`;
    };
    expect(await lists()).toBe('1/1 1');
    await remove(file);
    expect(await lists()).toBe('0/0 0');
    await flow.expect(200, 'the file is back', 'POST', `/app/patients/${file}/restore`);
    expect(await lists()).toBe('1/1 1');
  });

  it('A-7, A-8: no two live sessions of a package share a number', async () => {
    flow.as('owner');
    const { contact, file } = await person('Sessions');
    const pack = await offering('Laser pack', { price: 6000, sessions: 8 });
    await bill(contact, { offering_id: pack });
    const laser = await bought(file);
    await record(file, laser);
    const second = await record(file, laser);
    await record(file, laser);
    await flow.expect(
      200,
      'undo the second',
      'POST',
      `/app/patients/${file}/treatments/${second}/reverse`,
      { reason: 'Recorded twice' },
    );
    await record(file, laser);
    flow.expectValue('the free number', '.data.session_number', 2);
    await record(file, laser);
    flow.expectValue('then the next one', '.data.session_number', 4);

    const atOnce = await Promise.all(
      [1, 2, 3].map(() =>
        flow.call('POST', `/app/patients/${file}/treatments`, {
          name: 'Laser',
          patient_offering_id: laser,
        }),
      ),
    );
    expect(atOnce.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(await numbers(file)).toBe('1,2,3,4,5,6,7');

    // A session recorded first and billed to a package after an undo in the middle
    const other = await person('Billed');
    const loose: string[] = [];
    for (const _ of [1, 2, 3]) {
      await flow.expect(200, 'a loose one', 'POST', `/app/patients/${other.file}/treatments`, {
        name: 'Laser',
        offering_id: pack,
      });
      loose.push(flow.last('.data.id'));
    }
    const invoice = await bill(other.contact, {
      offering_id: pack,
      patient_treatment_ids: loose.slice(0, 2),
    });
    await flow.expect(
      200,
      'undo the first billed',
      'POST',
      `/app/patients/${other.file}/treatments/${loose[0]}/reverse`,
      { reason: 'Recorded twice' },
    );
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${invoice}`);
    const line = flow.last('.data.items[0].id');
    await flow.expect(200, 'bill the third too', 'PATCH', `/app/invoices/${invoice}`, {
      items: [{ id: line, quantity: 1, patient_treatment_ids: [loose[2]] }],
    });
    expect(await numbers(other.file)).toBe('1,2');
  });

  it('A-10: a service enters a plan once, also from two people and a check-in at the same moment', async () => {
    flow.as('owner');
    const { file } = await person('Plan');
    const facial = await offering('Glow facial');
    const plan = `/app/patients/${file}/offering-suggestions`;
    const answers = await Promise.all([
      ...[1, 2, 3, 4, 5].map(() => flow.call('POST', plan, { offering_id: facial })),
      ...[1, 2].map(() =>
        flow.call('POST', `/app/patients/${file}/check-ins`, {
          feel: 'better',
          score: 8,
          next_offering_ids: [facial],
        }),
      ),
    ]);
    const adds = answers.slice(0, 5);
    expect(adds.filter((answer) => answer.status === 200).length).toBeLessThanOrEqual(1);
    for (const answer of adds.filter((entry) => entry.status !== 200)) {
      expect(answer.status).toBe(409);
      expect(JSON.stringify(answer.body)).toContain('suggestion_exists');
    }
    expect(answers.slice(5).map((answer) => answer.status)).toEqual([200, 200]);
    await flow.expect(200, 'the plan', 'GET', plan);
    flow.expectValue('one line', '.data | length', 1);
    const line = flow.last('.data[0].id');

    // Two declined lines moved back at once: one holds the service again
    await flow.expect(200, 'declined', 'PATCH', `${plan}/${line}`, { status: 'declined' });
    await flow.expect(200, 'a second line', 'POST', plan, {
      offering_id: facial,
      status: 'declined',
    });
    const second = flow.last('.data.id');
    const back = await Promise.all(
      [line, second].map((id) => flow.call('PATCH', `${plan}/${id}`, { status: 'planned' })),
    );
    expect(back.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([200, 409]);
  });

  it('A-10: a line billed in full is not opened again beside a newer one', async () => {
    flow.as('owner');
    const { contact, file } = await person('Reopen');
    const facial = await offering('Gold facial');
    const plan = `/app/patients/${file}/offering-suggestions`;
    await flow.expect(200, 'a line', 'POST', plan, { offering_id: facial });
    const line = flow.last('.data.id');
    await bill(contact, { offering_id: facial });
    await flow.expect(200, 'billed in full: the service again', 'POST', plan, {
      offering_id: facial,
    });
    await flow.expect(409, 'more of the billed one', 'PATCH', `${plan}/${line}`, { quantity: 2 });
    flow.expectValue('refused by name', '.error.reason', 'suggestion_exists');
  });

  it('bug 65: a check-in plans a treatment again once its line is billed in full, and names what the plan held', async () => {
    flow.as('owner');
    const { contact, file } = await person('Paid');
    const peel = await offering('Paid peel');
    const facial = await offering('Planned facial');
    const declined = await offering('Declined laser');
    const plan = `/app/patients/${file}/offering-suggestions`;
    for (const service of [peel, facial]) {
      await flow.expect(200, 'a line', 'POST', plan, { offering_id: service });
    }
    await flow.expect(200, 'a declined line', 'POST', plan, {
      offering_id: declined,
      status: 'declined',
    });
    await bill(contact, { offering_id: peel });

    await checkIn(file, [peel, facial, declined]);
    flow.expectValue('planned: billed in full, declined', PLANNED, `${peel}|${declined}`);
    flow.expectValue('held: still planned', HELD, facial);
    const saved = flow.last('.data.id');
    expect(await linesOf(file, peel)).toBe('accepted,planned');
    expect(await linesOf(file, facial)).toBe('planned');

    await flow.expect(200, 'read later', 'GET', `/app/patients/${file}/check-ins/${saved}`);
    flow.expectValue(
      'only the create says what was held',
      '.data | has("held_offering_ids")',
      false,
    );

    // All of them held: the check-in is saved all the same
    await checkIn(file, [peel, facial]);
    flow.expectValue('nothing planned', PLANNED, '');
    flow.expectValue('both held, as asked', HELD, `${peel}|${facial}`);
    await checkIn(file);
    flow.expectValue('none asked, none held', '.data.held_offering_ids | tostring', '[]');
  });

  it('bug 65: a line billed in part, or whose bill was deleted, holds on the plan page and in a check-in', async () => {
    flow.as('owner');
    const { contact, file } = await person('Part');
    const peel = await offering('Part peel');
    const plan = `/app/patients/${file}/offering-suggestions`;
    /** The plan page's own answer, then the check-in's: both must say the same. */
    const isHeld = async (label: string): Promise<void> => {
      await flow.expect(409, `${label}: the plan page`, 'POST', plan, { offering_id: peel });
      await checkIn(file, [peel]);
      flow.expectValue(`${label}: held`, HELD, peel);
      flow.expectValue(`${label}: not planned`, PLANNED, '');
    };
    await flow.expect(200, 'two of them', 'POST', plan, { offering_id: peel, quantity: 2 });
    await bill(contact, { offering_id: peel });
    await isHeld('one of two billed');

    const second = await bill(contact, { offering_id: peel });
    await flow.expect(
      204,
      'the second bill goes',
      'DELETE',
      `/app/invoices/${second}?reason=mistake`,
    );
    await isHeld('its bill deleted');
    expect(await linesOf(file, peel)).toBe('accepted');

    await flow.expect(200, 'the bill is back', 'POST', `/app/invoices/${second}/restore`);
    await checkIn(file, [peel]);
    flow.expectValue('billed in full: planned again', PLANNED, peel);
  });

  it('bug 65: the first bill deleted after the treatment was planned again leaves both lines, never a third (PF23)', async () => {
    flow.as('owner');
    const { contact, file } = await person('Both');
    const peel = await offering('Both peel');
    const plan = `/app/patients/${file}/offering-suggestions`;
    /** The peel's lines not billed in full, sorted. */
    const openLines = async (): Promise<string> => {
      await flow.expect(200, 'the plan', 'GET', plan);
      return flow.last(
        `[.data[] | select(.offering_id == "${peel}" and (.is_fully_invoiced | not)) | .id] | sort | join(",")`,
      );
    };
    await flow.expect(200, 'a line', 'POST', plan, { offering_id: peel });
    const first = flow.last('.data.id');
    const invoice = await bill(contact, {
      offering_id: peel,
      patient_offering_suggestion_id: first,
    });
    expect(await openLines(), 'billed in full').toBe('');

    await checkIn(file, [peel]);
    flow.expectValue('planned again', PLANNED, peel);
    const newer = await openLines();
    expect(newer).not.toBe('');

    await flow.expect(204, 'the bill goes', 'DELETE', `/app/invoices/${invoice}?reason=mistake`);
    const both = [first, newer].sort().join(',');
    expect(await openLines(), 'two open lines').toBe(both);

    await checkIn(file, [peel]);
    flow.expectValue('another check-in: held', HELD, peel);
    flow.expectValue('and not planned', PLANNED, '');
    await flow.expect(409, 'the plan page adds none', 'POST', plan, { offering_id: peel });
    expect(await openLines(), 'no third').toBe(both);

    await bill(contact, { offering_id: peel, patient_offering_suggestion_id: first });
    expect(await openLines(), 'the first billed again: the newer is open').toBe(newer);
  });

  it('bug 65: two check-ins at the same moment plan a billed treatment once', async () => {
    flow.as('owner');
    const { contact, file } = await person('Together');
    const peel = await offering('Together peel');
    await flow.expect(200, 'a line', 'POST', `/app/patients/${file}/offering-suggestions`, {
      offering_id: peel,
    });
    await bill(contact, { offering_id: peel });
    const answers = await Promise.all(
      [7, 8].map((score) =>
        flow.call('POST', `/app/patients/${file}/check-ins`, {
          feel: 'better',
          score,
          next_offering_ids: [peel],
        }),
      ),
    );
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const said = answers.map((answer) => {
      const { data } = answer.body as unknown as {
        data: { next_offering_ids: string[]; held_offering_ids: string[] };
      };
      return `${data.next_offering_ids.length} planned, ${data.held_offering_ids.length} held`;
    });
    expect(said.sort()).toEqual(['0 planned, 1 held', '1 planned, 0 held']);
    expect(await linesOf(file, peel)).toBe('accepted,planned');
  });

  it('bug 65: the same check-in sent again answers the same body and plans nothing more', async () => {
    flow.as('owner');
    const { file } = await person('Again');
    const peel = await offering('Again peel');
    const facial = await offering('Again facial');
    await flow.expect(200, 'a line', 'POST', `/app/patients/${file}/offering-suggestions`, {
      offering_id: facial,
    });
    const send = () =>
      flow.call(
        'POST',
        `/app/patients/${file}/check-ins`,
        { feel: 'better', score: 8, next_offering_ids: [peel, facial] },
        { idempotencyKey: `again-${S}` },
      );
    const first = await send();
    flow.expectValue('one planned', PLANNED, peel);
    flow.expectValue('one held', HELD, facial);
    const second = await send();
    expect(second.status).toBe(200);
    expect((second.body as { data: unknown }).data).toEqual((first.body as { data: unknown }).data);
    expect(await linesOf(file, peel)).toBe('planned');
    await flow.expect(200, 'the check-ins', 'GET', `/app/patients/${file}/check-ins`);
    flow.expectValue('one check-in', '.data | length', 1);
  });

  it('bug 65: a line billed in full comes back from a delete beside a newer one', async () => {
    flow.as('owner');
    const { contact, file } = await person('Restore');
    const peel = await offering('Restore peel');
    const plan = `/app/patients/${file}/offering-suggestions`;
    await flow.expect(200, 'a line', 'POST', plan, { offering_id: peel });
    const line = flow.last('.data.id');
    await bill(contact, { offering_id: peel });
    await flow.expect(204, 'deleted', 'DELETE', `${plan}/${line}?reason=mistake`);
    await flow.expect(200, 'a newer line', 'POST', plan, { offering_id: peel });
    await flow.expect(200, 'the billed one is back', 'POST', `${plan}/${line}/restore`);
    expect(await linesOf(file, peel)).toBe('accepted,planned');
  });

  it('A-12 – A-15: what a person bought follows them to their next file', async () => {
    flow.as('owner');
    const { contact, file, phone } = await person('Peel');
    const pack = await offering('Peel pack', { price: 8000, sessions: 4 });
    await bill(contact, { offering_id: pack });
    await record(file, await bought(file));
    await remove(file);

    await flow.expect(200, 'the person', 'GET', `/app/contacts?phone=${encodeURIComponent(phone)}`);
    flow.expectValue(
      'names the deleted file',
      '.data[0] | "\\(.patient_id) \\(.removed_patient_id)"',
      `null ${file}`,
    );
    await flow.expect(
      409,
      'the person stays: they have sessions to use',
      'DELETE',
      `/app/contacts/${contact}?reason=mistake`,
    );
    flow.expectValue('why', '.error.reason', 'contact_in_use');

    const next = await open(contact);
    await flow.expect(200, 'the new file', 'GET', `/app/patients/${next}/offerings`);
    flow.expectValue('holds the sessions', SESSIONS, '3');
    await flow.expect(200, 'the person', 'GET', `/app/contacts/${contact}`);
    flow.expectValue(
      'with a live file again',
      '.data | "\\(.patient_id) \\(.removed_patient_id)"',
      `${next} null`,
    );
    await flow.expect(409, 'one live file (P1)', 'POST', `/app/patients/${file}/restore`);
    await record(next, await bought(next));
    flow.expectValue('the count goes on', '.data.session_number', 2);

    await remove(next);
    await flow.expect(200, 'the first file is back', 'POST', `/app/patients/${file}/restore`);
    await flow.expect(200, 'its packages', 'GET', `/app/patients/${file}/offerings`);
    flow.expectValue('with what was used meanwhile', SESSIONS, '2');

    // A check-in opens the next file by itself
    await remove(file);
    await flow.expect(200, 'a walk-in, checked in at once', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: branch,
      doctor_membership_id: fixture.members.doctor.membershipPublicId,
      is_walk_in: true,
      service_label: 'Peel',
    });
    await flow.expect(200, 'the person', 'GET', `/app/contacts/${contact}`);
    const opened = flow.last('.data.patient_id');
    expect(opened).not.toBe(file);
    await flow.expect(200, 'its packages', 'GET', `/app/patients/${opened}/offerings`);
    flow.expectValue('the sessions are there', SESSIONS, '2');
  });

  it('A-12: a package that moved follows its bill, and a session is undone on its own file', async () => {
    flow.as('owner');
    const { contact, file } = await person('Moved');
    const pack = await offering('Moved pack', { price: 8000, sessions: 4 });
    const unused = await bill(contact, { offering_id: pack });
    await remove(file);
    const next = await open(contact);
    await flow.expect(204, 'the bill goes', 'DELETE', `/app/invoices/${unused}?reason=mistake`);
    await flow.expect(200, 'its package with it', 'GET', `/app/patients/${next}/offerings`);
    flow.expectValue('nothing bought', SESSIONS, '');
    await flow.expect(200, 'the bill is back', 'POST', `/app/invoices/${unused}/restore`);
    await flow.expect(200, 'on the live file', 'GET', `/app/patients/${next}/offerings`);
    flow.expectValue('all four', SESSIONS, '4');

    const session = await record(next, await bought(next));
    await remove(next);
    await flow.expect(200, 'the first file', 'POST', `/app/patients/${file}/restore`);
    await remove(file);
    await flow.expect(200, 'the second one again', 'POST', `/app/patients/${next}/restore`);
    await flow.expect(
      200,
      'undo the session where it was recorded',
      'POST',
      `/app/patients/${next}/treatments/${session}/reverse`,
      { reason: 'Recorded twice' },
    );
    await flow.expect(200, 'and it is given back', 'GET', `/app/patients/${next}/offerings`);
    flow.expectValue('all four again', SESSIONS, '4');
  });

  it('A-15: a person with nothing left to use can still be removed', async () => {
    flow.as('owner');
    const { contact, file } = await person('Nothing');
    await remove(file);
    await flow.expect(204, 'removed', 'DELETE', `/app/contacts/${contact}?reason=mistake`);
  });

  it('A-16: the records saved before the fix are repaired, and a second run changes nothing', async () => {
    flow.as('owner');
    const pack = await offering('Old pack', { price: 6000, sessions: 9 });
    const old = await person('Old');
    await bill(old.contact, { offering_id: pack });
    const laser = await bought(old.file);
    for (const _ of [1, 2, 3, 4, 5]) await record(old.file, laser);
    const plan = `/app/patients/${old.file}/offering-suggestions`;
    const doubled = await offering('Doubled');
    const differing = await offering('Differing');
    const explained = await offering('Explained');
    for (const service of [doubled, differing, explained]) {
      await flow.expect(200, 'a plan line', 'POST', plan, { offering_id: service });
    }
    await operatorQuery`
      UPDATE app.patient_treatments SET session_number = CASE session_number WHEN 4 THEN 3 WHEN 5 THEN 3 ELSE session_number END
      WHERE patient_offering_id = (SELECT id FROM app.patient_offerings WHERE public_id = ${laser})`;
    await operatorQuery`
      INSERT INTO app.patient_offering_suggestions
        (public_id, organization_id, patient_id, offering_id, status, quantity, reason, created_at, updated_at)
      SELECT overlay(line.public_id placing 'zz' from 6), line.organization_id, line.patient_id, line.offering_id, 'planned',
             CASE offering.public_id WHEN ${differing} THEN 3 ELSE line.quantity END,
             CASE offering.public_id WHEN ${explained} THEN 'The doctor said why' END, line.created_at, line.created_at
      FROM app.patient_offering_suggestions line JOIN app.offerings offering ON offering.id = line.offering_id
      WHERE offering.public_id IN (${doubled}, ${differing}, ${explained})`;
    // The file is deleted, a new one opened, and the package stays behind, as before the fix
    await remove(old.file);
    const next = await open(old.contact);
    await operatorQuery`
      UPDATE app.patient_offerings SET patient_id = (SELECT id FROM app.patients WHERE public_id = ${old.file})
      WHERE public_id = ${laser}`;

    const state = async () =>
      operatorQuery<{ state: string }[]>`
        SELECT concat_ws(' ',
          (SELECT patient.public_id FROM app.patient_offerings bought JOIN app.patients patient ON patient.id = bought.patient_id WHERE bought.public_id = ${laser}),
          (SELECT string_agg(session_number::text, ',' ORDER BY id) FROM app.patient_treatments session
            WHERE session.patient_offering_id = (SELECT id FROM app.patient_offerings WHERE public_id = ${laser})),
          (SELECT string_agg(lines::text, ',' ORDER BY lines) FROM (SELECT count(*) AS lines FROM app.patient_offering_suggestions line
            WHERE line.deleted_at IS NULL AND line.patient_id = (SELECT id FROM app.patients WHERE public_id = ${old.file})
            GROUP BY line.offering_id) counted)) AS state`;
    expect((await state())[0]?.state).toBe(`${old.file} 1,2,3,3,3 2,2,2`);
    await repair();
    // The doubled line goes; the ones that say something more wait for a person
    expect((await state())[0]?.state).toBe(`${next} 1,2,3,4,5 1,2,2`);
    const stamps = () =>
      operatorQuery`
        SELECT (SELECT max(updated_at) FROM app.patient_offerings) AS bought,
               (SELECT max(updated_at) FROM app.patient_treatments) AS sessions,
               (SELECT max(updated_at) FROM app.patient_offering_suggestions) AS lines`;
    const before = await stamps();
    await repair();
    expect(await stamps()).toEqual(before);
  });
});
