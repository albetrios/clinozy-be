import { afterAll, beforeAll, describe, it } from 'vitest';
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
 * RC-3 / VC20 (bug 189): the one-appointment read says whether the visit has a prescription to fill
 * — a live, approved prescription of this appointment no live medical sale fills — so Front desk,
 * who takes the payment without `patient_prescription:read`, can move a paid visit to Pharmacy or
 * complete it. The list keeps its shape; another organization cannot read the visit at all.
 */
describe('Appointments — has_prescription_to_fill (RC-3, VC20)', () => {
  const S = String(Date.now());
  const T = `r${S}`;
  const digits = `7${S.slice(-7)}`;
  const FLAG = '.data.has_prescription_to_fill';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let doctor = '';
  let today = '';
  let medicine = '';

  /** A contact of this run, then a walk-in for them at Vesu (checked in; the file opens). */
  async function visitOf(
    firstName: string,
    suffix: string,
  ): Promise<{
    contact: string;
    visit: string;
    patient: string;
  }> {
    flow.as('front_desk');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: T,
      phones: [{ phone: `+91${digits}${suffix}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    return { contact, ...(await walkIn(contact)) };
  }

  /** A walk-in of `contact` at Vesu, as Front desk. */
  async function walkIn(contact: string): Promise<{ visit: string; patient: string }> {
    flow.as('front_desk');
    await flow.expect(200, 'a walk-in', 'POST', '/app/appointments', {
      contact_id: contact,
      branch_id: vesu,
      doctor_membership_id: doctor,
      service_label: 'Consultation',
      is_walk_in: true,
    });
    return { visit: flow.last('.data.id'), patient: flow.last('.data.patient_id') };
  }

  /** A prescription of `visit` by the doctor — approved unless `draft`. */
  async function prescribe({
    patient,
    visit,
    draft = false,
  }: {
    patient: string;
    visit: string;
    draft?: boolean;
  }): Promise<string> {
    flow.as('doctor');
    const prescriptions = `/app/patients/${patient}/prescriptions`;
    await flow.expect(200, 'a prescription', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      appointment_id: visit,
      items: [{ medicine_name: `Tretinoin ${T}`, medicine_id: medicine, quantity: 1 }],
    });
    const prescription = flow.last('.data.id');
    if (!draft) {
      await flow.expect(200, 'approve', 'POST', `${prescriptions}/${prescription}/approve`);
    }
    return prescription;
  }

  /** Front desk reads the visit; the flag must be `want`. */
  async function expectFlag(label: string, visit: string, want: boolean): Promise<void> {
    flow.as('front_desk');
    await flow.expect(
      200,
      `${label} — Front desk reads the visit`,
      'GET',
      `/app/appointments/${visit}`,
    );
    flow.expectValue(label, FLAG, want);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    vesu = fixture.branches.vesu;
    doctor = fixture.members.doctor.membershipPublicId;
    today = calendarDay(fixture, 0);

    flow.as('owner');
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Lab ${T}` });
    await flow.expect(200, 'a medicine', 'POST', '/app/medicines', {
      name: `Tretinoin ${T}`,
      composition: 'Tretinoin 0.025%',
      manufacturer_id: flow.last('.data.id'),
      mrp: 300,
      batches: [
        {
          batch_number: 'B1',
          expiry_month: calendarDay(fixture, 400).slice(0, 7),
          quantity: 10,
          purchase_rate: 200,
        },
      ],
    });
    medicine = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('1. Front desk cannot read prescriptions, yet reads the flag (no 403)', async () => {
    flow.as('front_desk');
    await flow.expect(403, 'no patient_prescription:read', 'GET', '/app/patient-prescriptions');
    const { visit } = await visitOf('Asha', '01');
    await expectFlag('no prescription: false', visit, false);
  });

  it('2. approved and not filled → true; filled → false; the sale voided → true again', async () => {
    const { contact, visit, patient } = await visitOf('Bela', '02');
    const prescription = await prescribe({ patient, visit });
    await expectFlag('approved, not filled: true', visit, true);

    flow.as('pharmacist');
    await flow.expect(200, 'sell it', 'POST', '/app/medical-sales', {
      branch_id: vesu,
      contact_id: contact,
      patient_prescription_id: prescription,
      member_ids: [doctor],
      items: [{ medicine_id: medicine, quantity: 1 }],
    });
    const sale = flow.last('.data.id');
    await expectFlag('filled: false', visit, false);

    flow.as('owner');
    await flow.expect(
      204,
      'void the sale',
      'DELETE',
      `/app/medical-sales/${sale}?reason=wrong_items`,
    );
    await expectFlag('the sale voided: true again', visit, true);
  });

  it('3. a draft is not to fill until approved', async () => {
    const { visit, patient } = await visitOf('Chirag', '03');
    const prescription = await prescribe({ patient, visit, draft: true });
    await expectFlag('draft: false', visit, false);
    flow.as('doctor');
    await flow.expect(
      200,
      'approve',
      'POST',
      `/app/patients/${patient}/prescriptions/${prescription}/approve`,
    );
    await expectFlag('approved: true', visit, true);
  });

  it('4. a deleted prescription does not count', async () => {
    const { visit, patient } = await visitOf('Dev', '04');
    const prescription = await prescribe({ patient, visit });
    await expectFlag('before the delete: true', visit, true);
    // An approved prescription is not deleted through the API (P15); the row is, as a purge would.
    await operatorQuery`
      UPDATE app.patient_prescriptions SET deleted_at = now(), delete_reason = 'mistake'
      WHERE public_id = ${prescription}
    `;
    await expectFlag('deleted: false', visit, false);
  });

  it("5. another visit's prescription does not count — not even the same patient's", async () => {
    const { contact, visit, patient } = await visitOf('Esha', '05');
    await prescribe({ patient, visit });
    await expectFlag('the first visit: true', visit, true);
    // The first visit ends; the person comes back the same day.
    flow.as('front_desk');
    await flow.expect(
      200,
      'complete the first visit',
      'POST',
      `/app/appointments/${visit}/complete`,
    );
    const second = await walkIn(contact);
    await expectFlag('the second visit (in progress): false', second.visit, false);
  });

  it('6. only a visit in progress says it: completed or cancelled → false', async () => {
    const done = await visitOf('Gita', '07');
    await prescribe({ patient: done.patient, visit: done.visit });
    await expectFlag('checked in: true', done.visit, true);
    flow.as('front_desk');
    await flow.expect(200, 'complete', 'POST', `/app/appointments/${done.visit}/complete`);
    await expectFlag('completed: false', done.visit, false);

    const called = await visitOf('Hema', '08');
    await prescribe({ patient: called.patient, visit: called.visit });
    await expectFlag('checked in: true', called.visit, true);
    flow.as('front_desk');
    await flow.expect(
      200,
      'undo the check-in',
      'POST',
      `/app/appointments/${called.visit}/undo-check-in`,
    );
    await flow.expect(200, 'cancel', 'POST', `/app/appointments/${called.visit}/cancel`, {
      cancel_reason: 'patient_asked',
    });
    flow.expectValue('cancelled', '.data.status', 'cancelled');
    await expectFlag('cancelled: false', called.visit, false);
  });

  it('7. a deleted patient file → false', async () => {
    const { visit, patient } = await visitOf('Isha', '09');
    await prescribe({ patient, visit });
    await expectFlag('before the delete: true', visit, true);
    await operatorQuery`
      UPDATE app.patients SET deleted_at = now(), delete_reason = 'mistake'
      WHERE public_id = ${patient}
    `;
    await expectFlag('the file deleted: false', visit, false);
  });

  it('8. another organization cannot read the visit; the list keeps its shape', async () => {
    const { visit, patient } = await visitOf('Farah', '06');
    await prescribe({ patient, visit });

    const other = await createAppFixture(app);
    const otherFlow = new AppFlow(app, other);
    otherFlow.as('owner');
    await otherFlow.expect(404, "another clinic's visit", 'GET', `/app/appointments/${visit}`);

    flow.as('front_desk');
    await flow.expect(200, 'the list', 'GET', `/app/appointments?q=${T}`);
    flow.expectValue('the visit is listed', `[.data[].id] | index("${visit}") != null`, true);
    flow.expectValue(
      'no list item carries the flag',
      '[.data[] | has("has_prescription_to_fill")] | any',
      false,
    );
  });
});
