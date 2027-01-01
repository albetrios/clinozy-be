import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Bug 189, limit "two people at once or a double click": two desks move the same paid visit on at
 * the same moment. The row lock of the transition (A11, forward only) lets one move land and
 * answers the other 409 `transition_not_allowed` — the visit moves once.
 */
describe('Appointments — a paid visit moved on by two desks at once (bug 189)', () => {
  const S = String(Date.now());
  const T = `s${S}`;
  const digits = `8${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let doctor = '';
  let facial = '';

  /** A walk-in of a new contact at Vesu, at Checkout, its bill paid in full; answers the visit. */
  async function paidVisitAtCheckout(firstName: string, suffix: string): Promise<string> {
    flow.as('front_desk');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: T,
      phones: [{ phone: `+91${digits}${suffix}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, 'a walk-in', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: doctor,
      service_label: 'Consultation',
      is_walk_in: true,
    });
    const visit = flow.last('.data.id');
    await flow.expect(200, 'to checkout', 'POST', `/app/appointments/${visit}/stage`, {
      visit_stage: 'checkout',
    });
    await flow.expect(200, 'the bill', 'POST', '/app/invoices', {
      branch_id: vesu,
      contact_id: contact,
      items: [{ offering_id: facial, quantity: 1 }],
    });
    const bill = flow.last('.data.id');
    await flow.expect(200, 'paid in full', 'POST', '/app/payments', {
      kind: 'receipt',
      branch_id: vesu,
      contact_id: contact,
      invoice_id: bill,
      splits: [{ mode: 'cash', amount: 1180 }],
    });
    await flow.expect(200, 'the bill read', 'GET', `/app/invoices/${bill}`);
    flow.expectValue('paid', '.data.payment_status', 'paid');
    return visit;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    vesu = fixture.branches.vesu;
    doctor = fixture.members.doctor.membershipPublicId;
    flow.as('owner');
    await flow.expect(200, 'offering Facial', 'POST', '/app/offerings', {
      name: `Stage facial ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 18,
      is_gst_inclusive: false,
    });
    facial = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('two desks move it to Pharmacy at once: one 200, one 409, moved once', async () => {
    const visit = await paidVisitAtCheckout('Kavya', '01');
    const path = `/app/appointments/${visit}/stage`;
    const body = { visit_stage: 'pharmacy' };
    // The token is taken when each call starts, so these are two desks' saves sent together
    const answers = await Promise.all([
      flow.as('front_desk').call('POST', path, body),
      flow.as('admin').call('POST', path, body),
    ]);
    expect(answers.map((answer) => answer.status).sort(), 'one lands').toEqual([200, 409]);
    const won = answers.find((answer) => answer.status === 200);
    const lost = answers.find((answer) => answer.status === 409);
    expect(jsonQuery(lost?.body ?? null, '.error.reason')).toBe('transition_not_allowed');

    flow.as('owner');
    await flow.expect(200, 'the visit', 'GET', `/app/appointments/${visit}`);
    flow.expectValue(
      'in Pharmacy, still in progress',
      '[.data.status, .data.visit_stage] | join(",")',
      'checked_in,pharmacy',
    );
    flow.expectValue(
      'moved once: the stamp is the winner’s',
      '.data.visit_stage_changed_at',
      jsonQuery(won?.body ?? null, '.data.visit_stage_changed_at'),
    );
  });

  it('a double click on the same desk: one 200, one 409', async () => {
    const visit = await paidVisitAtCheckout('Lata', '02');
    const path = `/app/appointments/${visit}/stage`;
    flow.as('front_desk');
    const answers = await Promise.all([
      flow.call('POST', path, { visit_stage: 'pharmacy' }),
      flow.call('POST', path, { visit_stage: 'pharmacy' }),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
  });

  it('two desks complete it at once (no prescription to fill): one 200, one 409, completed once', async () => {
    const visit = await paidVisitAtCheckout('Meera', '03');
    flow.as('front_desk');
    await flow.expect(200, 'the visit', 'GET', `/app/appointments/${visit}`);
    flow.expectValue('nothing to fill', '.data.has_prescription_to_fill', false);
    const path = `/app/appointments/${visit}/complete`;
    const answers = await Promise.all([
      flow.as('front_desk').call('POST', path),
      flow.as('admin').call('POST', path),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const won = answers.find((answer) => answer.status === 200);
    flow.as('owner');
    await flow.expect(200, 'the visit', 'GET', `/app/appointments/${visit}`);
    flow.expectValue('completed', '.data.status', 'completed');
    flow.expectValue(
      'completed once',
      '.data.completed_at',
      jsonQuery(won?.body ?? null, '.data.completed_at'),
    );
  });
});
