import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * A prescription's follow-up date is never before its prescription date (bug 190): a create, a
 * change that moves either date (the other one the stored value) and the approval of an old draft
 * that already holds such a pair are a 400 on `follow_up_date`. The same day and no follow-up save.
 */
describe('Prescription follow-up date — integration (bug 190)', () => {
  const S = String(Date.now());
  const FIELDS = '[.error.errors[].field] | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let doctor = '';
  let today = '';
  let yesterday = '';
  let tomorrow = '';
  let prescriptions = '';
  const line = { medicine_name: 'Sunscreen SPF 50', dose_morning: 1 };

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    doctor = fixture.members.doctor.membershipPublicId;
    today = calendarDay(fixture, 0);
    yesterday = calendarDay(fixture, -1);
    tomorrow = calendarDay(fixture, 1);
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Mira',
      last_name: `f${S}`,
      phones: [{ phone: `+917${S.slice(-7)}62`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, 'her file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: fixture.branches.vesu,
      doctor_membership_id: doctor,
    });
    prescriptions = `/app/patients/${flow.last('.data.id')}/prescriptions`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('a new prescription with a follow-up before its date is refused', async () => {
    await flow.expect(400, 'follow-up the day before', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      follow_up_date: yesterday,
      items: [line],
    });
    flow.expectValue('field', FIELDS, 'follow_up_date');
  });

  it('a follow-up on the same day, a later one or none saves', async () => {
    for (const followUpDate of [today, tomorrow, null]) {
      await flow.expect(200, `follow-up ${followUpDate}`, 'POST', prescriptions, {
        doctor_membership_id: doctor,
        prescription_date: today,
        follow_up_date: followUpDate,
        items: [line],
      });
      flow.expectValue('saved', '.data.follow_up_date', String(followUpDate));
    }
  });

  it('a change of one date is checked against the stored other one', async () => {
    await flow.expect(200, 'a draft with a follow-up', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: yesterday,
      follow_up_date: today,
      items: [line],
    });
    const draft = `${prescriptions}/${flow.last('.data.id')}`;
    await flow.expect(400, 'the date moved past the follow-up', 'PATCH', draft, {
      prescription_date: tomorrow,
    });
    flow.expectValue('date-only field', FIELDS, 'follow_up_date');
    await flow.expect(400, 'the follow-up moved before the date', 'PATCH', draft, {
      follow_up_date: calendarDay(fixture, -2),
    });
    flow.expectValue('follow-up-only field', FIELDS, 'follow_up_date');
    await flow.expect(200, 'the date moved to the follow-up day', 'PATCH', draft, {
      prescription_date: today,
    });
    await flow.expect(200, 'the follow-up cleared, then the date moved on', 'PATCH', draft, {
      follow_up_date: null,
    });
    await flow.expect(200, 'no follow-up to be before', 'PATCH', draft, {
      prescription_date: tomorrow,
    });
  });

  it('approving an old draft whose follow-up is before its date is refused until it is fixed', async () => {
    await flow.expect(200, 'a draft', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      follow_up_date: tomorrow,
      items: [line],
    });
    const id = flow.last('.data.id');
    // a draft saved before the rule
    await operatorQuery`
      UPDATE app.patient_prescriptions SET follow_up_date = ${yesterday}::date WHERE public_id = ${id}`;
    // One key for both tries: a refused approval leaves the key free for the fixed one.
    const approveKey = `approve-${id}`;
    await flow.expect(
      400,
      'approve the bad draft',
      'POST',
      `${prescriptions}/${id}/approve`,
      undefined,
      {
        idempotencyKey: approveKey,
      },
    );
    flow.expectValue('approve field', FIELDS, 'follow_up_date');
    await flow.expect(200, 'still a draft', 'GET', `${prescriptions}/${id}`);
    flow.expectValue('draft', '.data.status', 'draft');
    await flow.expect(200, 'the doctor fixes it', 'PATCH', `${prescriptions}/${id}`, {
      follow_up_date: tomorrow,
    });
    await flow.expect(
      200,
      'approve it with the same key',
      'POST',
      `${prescriptions}/${id}/approve`,
      undefined,
      {
        idempotencyKey: approveKey,
      },
    );
    flow.expectValue('approved', '.data.status', 'approved');
  });
  it('two people changing the two dates at the same time never leave a follow-up before the date', async () => {
    await flow.expect(200, 'a draft', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      follow_up_date: calendarDay(fixture, 3),
      items: [line],
    });
    const draft = `${prescriptions}/${flow.last('.data.id')}`;
    const doctorFlow = new AppFlow(app, fixture).as('doctor');
    // Each change is right on its own; together they would put the follow-up before the date.
    const answers = await Promise.all([
      flow.call('PATCH', draft, { prescription_date: calendarDay(fixture, 2) }),
      doctorFlow.call('PATCH', draft, { follow_up_date: tomorrow }),
    ]);
    expect(answers.map((answer) => answer.status).sort((a, b) => a - b)).toEqual([200, 400]);
    await flow.expect(200, 'what was kept', 'GET', draft);
    const kept = flow.lastBody() as { data: { prescription_date: string; follow_up_date: string } };
    expect(kept.data.follow_up_date >= kept.data.prescription_date).toBe(true);
  });
});
