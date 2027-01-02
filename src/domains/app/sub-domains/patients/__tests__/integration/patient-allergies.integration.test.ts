import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** How often each pair of saves is sent at once — enough for either one to come first. */
const ROUNDS = 6;

/**
 * "No known allergies" on a patient file (iteration fix-patient-file-edge-cases-2026-12-30-dkxv,
 * bug 69, PF11): an empty list says nobody asked, the flag that somebody did — and the flag never
 * stands beside an allergy, whoever writes first, and shows only to who may see the allergies.
 */
describe('Patients — no known allergies (bug 69)', () => {
  const S = String(Date.now());
  const digits = `6${S.slice(-7)}`;
  const SAFETY =
    '[(.data.allergies | join("|")), .data.has_no_known_allergies] | map(tostring) | join(",")';
  const FIELDS = '[.error.errors[].field] | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let people = 0;

  /** A flow acting as one fixture member. */
  const as = (role: AppFixtureRole) => new AppFlow(app, fixture).as(role);

  async function contact(): Promise<string> {
    people += 1;
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: `Farida ${people}`,
      last_name: `a${S}`,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    return flow.last('.data.id');
  }

  /** A new patient file with these fields; its path. */
  async function file(fields: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, 'a patient file', 'POST', '/app/patients', {
      contact_id: await contact(),
      home_branch_id: fixture.branches.vesu,
      ...fields,
    });
    return `/app/patients/${flow.last('.data.id')}`;
  }

  async function expectSafety(label: string, path: string, want: string): Promise<void> {
    await flow.expect(200, label, 'GET', path);
    flow.expectValue(label, SAFETY, want);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = as('owner');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a file nobody asked about reads false, one marked reads true, on every answer', async () => {
    const path = await file();
    flow.expectValue('created without it', SAFETY, ',false');
    await flow.expect(200, 'mark it', 'PATCH', path, { has_no_known_allergies: true });
    flow.expectValue('the change answers it', SAFETY, ',true');
    await expectSafety('the file', path, ',true');
    await flow.expect(200, 'another field', 'PATCH', path, { status: 'regular' });
    flow.expectValue('another field leaves it', SAFETY, ',true');
    await flow.expect(204, 'remove the file', 'DELETE', `${path}?reason=mistake`);
    await flow.expect(200, 'bring it back', 'POST', `${path}/restore`);
    flow.expectValue('it came back with the file', SAFETY, ',true');
    await flow.expect(200, 'unmark it', 'PATCH', path, { has_no_known_allergies: false });
    flow.expectValue('back to not asked', SAFETY, ',false');

    await file({ has_no_known_allergies: true, allergies: [] });
    flow.expectValue('created with it', SAFETY, ',true');
  });

  it('an allergy written clears it, and an emptied list does not say none known', async () => {
    const path = await file({ has_no_known_allergies: true });
    await flow.expect(200, 'an allergy', 'PATCH', path, { allergies: ['Penicillin'] });
    flow.expectValue('the allergy clears it', SAFETY, 'Penicillin,false');
    await flow.expect(200, 'another field', 'PATCH', path, { notes: 'Prefers mornings' });
    flow.expectValue('another field keeps the allergy', SAFETY, 'Penicillin,false');
    await flow.expect(200, 'the allergy removed', 'PATCH', path, { allergies: [] });
    flow.expectValue('nobody said none known', SAFETY, ',false');
    await flow.expect(200, 'removed and none known in one save', 'PATCH', path, {
      allergies: [],
      has_no_known_allergies: true,
    });
    flow.expectValue('both kept', SAFETY, ',true');
  });

  it('the two together are a 400 on has_no_known_allergies, sent at once or beside a stored allergy', async () => {
    const both = { allergies: ['Sulfa'], has_no_known_allergies: true };
    await flow.expect(400, 'create with both', 'POST', '/app/patients', {
      contact_id: await contact(),
      home_branch_id: fixture.branches.vesu,
      ...both,
    });
    flow.expectValue('create: the field', FIELDS, 'has_no_known_allergies');
    const path = await file({ allergies: ['Penicillin'] });
    await flow.expect(400, 'change with both', 'PATCH', path, both);
    flow.expectValue('change: the field', FIELDS, 'has_no_known_allergies');
    await flow.expect(400, 'none known beside a stored one', 'PATCH', path, {
      has_no_known_allergies: true,
    });
    flow.expectValue('stored: the field', FIELDS, 'has_no_known_allergies');
    flow.expectValue(
      'stored: the words',
      '.error.errors[0].message',
      'Remove the allergies before saying there are none known',
    );
    await expectSafety('the refused saves changed nothing', path, 'Penicillin,false');
  });

  it('two people at once, no version sent: never none known beside an allergy', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const path = await file();
      const adds = () => as('doctor').call('PATCH', path, { allergies: ['Penicillin'] });
      const marks = () => as('front_desk').call('PATCH', path, { has_no_known_allergies: true });
      const answers = await Promise.all(round % 2 === 0 ? [adds(), marks()] : [marks(), adds()]);
      const [added, marked] = round % 2 === 0 ? answers : [answers[1], answers[0]];
      expect(added?.status, 'the allergy is always saved').toBe(200);
      expect([200, 400], 'none known goes first, or is refused').toContain(marked?.status);
      await expectSafety('after both', path, 'Penicillin,false');
    }
  });

  it('two people at once, each with the version they opened: one is saved, the other is a 409', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const path = await file();
      const opened = { expected_updated_at: flow.last('.data.updated_at') };
      const adds = () => as('doctor').call('PATCH', path, { allergies: ['Penicillin'], ...opened });
      const marks = () =>
        as('front_desk').call('PATCH', path, { has_no_known_allergies: true, ...opened });
      const answers = await Promise.all(round % 2 === 0 ? [adds(), marks()] : [marks(), adds()]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      const refused = answers.find((answer) => answer.status === 409);
      expect(refused?.body).toMatchObject({ error: { reason: 'record_changed' } });
      await flow.expect(200, 'after both', 'GET', path);
      expect(['Penicillin,false', ',true']).toContain(flow.last(SAFETY));
    }
  });

  it('one create sent twice at once with one key makes one file', async () => {
    const body = {
      contact_id: await contact(),
      home_branch_id: fixture.branches.vesu,
      has_no_known_allergies: true,
    };
    const idempotencyKey = `allergies-${randomUUID()}`;
    const send = () => as('front_desk').call('POST', '/app/patients', body, { idempotencyKey });
    await Promise.all([send(), send()]);
    const replay = await send();
    expect(replay.status).toBe(200);
    await flow.expect(200, 'their files', 'GET', `/app/patients?contact_id=${body.contact_id}`);
    flow.expectValue(
      'one file, marked',
      '[.data[].has_no_known_allergies] | map(tostring) | join(",")',
      'true',
    );
  });

  it('who may not see the allergies does not see whether somebody asked, and cannot write it', async () => {
    const path = await file({ has_no_known_allergies: true });
    const search = `q=a${S}&limit=100`;
    for (const role of ['accountant', 'marketing'] as const) {
      const member = as(role);
      await member.expect(200, `${role}: the file`, 'GET', path);
      member.expectValue(
        `${role}: null like the allergies`,
        '[.data.allergies, .data.has_no_known_allergies] | map(tostring) | join(",")',
        'null,null',
      );
      await member.expect(200, `${role}: the list`, 'GET', `/app/patients?${search}`);
      member.expectValue(
        `${role}: null in the list`,
        '[.data[] | .has_no_known_allergies == null] | all',
        'true',
      );
      await member.expect(403, `${role}: no write`, 'PATCH', path, {
        has_no_known_allergies: false,
      });
    }
    for (const role of ['doctor', 'therapist', 'counsellor', 'front_desk', 'pharmacist'] as const) {
      const member = as(role);
      await member.expect(200, `${role}: the file`, 'GET', path);
      member.expectValue(`${role}: sees it`, '.data.has_no_known_allergies', 'true');
    }

    /** The `has_no_known_allergies` cells of a CSV download, sorted and distinct. */
    const cells = (member: AppFlow) => {
      const [header = '', ...rows] = member.last('.data.content').trim().split(/\r?\n/);
      const column = header.split(',').indexOf('has_no_known_allergies');
      expect(column, 'the export has the column').toBeGreaterThan(-1);
      return [...new Set(rows.map((row) => row.split(',')[column]))].sort().join('|');
    };
    const accountant = as('accountant');
    await accountant.expect(200, 'their export', 'GET', `/app/patients/exports?${search}`);
    expect(cells(accountant), "the accountant's cells are blank").toBe('');
    const owner = as('owner').withToken(
      await generateTestToken({
        userId: fixture.members.owner.userPublicId,
        organizationPublicId: fixture.organization.publicId,
        stepUp: true,
      }),
    );
    await owner.expect(200, "the owner's export", 'GET', `/app/patients/exports?${search}`);
    expect(cells(owner), "the owner's cells").toBe('false|true');
  });

  it('a row of the release before: false, and its write of an allergy clears a mark', async () => {
    const path = await file();
    const publicId = path.split('/').at(-1) ?? '';
    const read = async () => {
      const [row] = await operatorQuery<{ marked: boolean; allergies: string[] }[]>`
        SELECT has_no_known_allergies AS marked, allergies FROM app.patients
        WHERE public_id = ${publicId}
      `;
      return row;
    };
    // The release before copies a row without naming the column (a fresh last character: a
    // public id that already ends in "x" must not collide with itself)
    const [old] = await operatorQuery<{ marked: boolean }[]>`
      INSERT INTO app.patients (public_id, organization_id, contact_id, home_branch_id, deleted_at, delete_reason)
      SELECT left(public_id, 24) || CASE WHEN right(public_id, 1) = 'x' THEN 'y' ELSE 'x' END, organization_id, contact_id, home_branch_id, now(), 'duplicate'
      FROM app.patients WHERE public_id = ${publicId}
      RETURNING has_no_known_allergies AS marked
    `;
    expect(old?.marked).toBe(false);

    await flow.expect(200, 'mark it', 'PATCH', path, { has_no_known_allergies: true });
    // The UPDATE the release before sends: the list alone
    await operatorQuery`
      UPDATE app.patients SET allergies = ARRAY['Penicillin'], updated_at = greatest(created_at, now())
      WHERE public_id = ${publicId}
    `;
    expect(await read()).toEqual({ marked: false, allergies: ['Penicillin'] });
    await expect(
      operatorQuery`UPDATE app.patients SET has_no_known_allergies = true WHERE public_id = ${publicId}`,
    ).rejects.toMatchObject({ constraint: 'chk_patients_has_no_known_allergies' });
  });
});
