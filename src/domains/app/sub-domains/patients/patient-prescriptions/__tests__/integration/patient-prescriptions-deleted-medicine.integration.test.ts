import { afterAll, beforeAll, describe, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * A line naming a store medicine deleted since the screen loaded it (bug #97): Repeat last Rx, an
 * open draft, Copy prescription and a saved kit all send its id. The line saves as an outside
 * medicine — its written name kept, no `medicine_id` — on a create and a change, for prescriptions
 * and kits; another clinic's medicine is still a 400, a live one stays linked, an approved
 * prescription stays final.
 */
describe('Prescription lines of a deleted medicine — integration (bug #97)', () => {
  const S = String(Date.now());
  const FIELDS = '[.error.errors[].field] | join(",")';
  const LINES = '[.data.items[] | "\\(.medicine_name)|\\(.medicine_id)"] | join(";")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let otherFixture: AppFixture;
  let flow: AppFlow;
  let otherFlow: AppFlow;
  let doctor = '';
  let today = '';
  let patientFile = '';
  let prescriptions = '';
  let removed = '';
  let live = '';
  let otherClinicMedicine = '';
  let draftBefore = '';
  let draftApprovedAsIs = '';

  /** A medicine of `via`'s organization; returns its public id. */
  async function medicine(via: AppFlow, name: string): Promise<string> {
    await via.expect(200, `manufacturer for ${name}`, 'POST', '/app/manufacturers', {
      name: `Pharma ${name} ${S}`,
    });
    const manufacturer = via.last('.data.id');
    await via.expect(200, `medicine ${name}`, 'POST', '/app/medicines', {
      name: `${name} ${S}`,
      manufacturer_id: manufacturer,
      mrp: 100,
    });
    return via.last('.data.id');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    otherFixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    otherFlow = new AppFlow(app, otherFixture).as('owner');
    doctor = fixture.members.doctor.membershipPublicId;
    today = calendarDay(fixture, 0);
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Rhea',
      last_name: `x${S}`,
      phones: [{ phone: `+917${S.slice(-7)}61`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, 'her file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: fixture.branches.vesu,
      doctor_membership_id: doctor,
    });
    patientFile = flow.last('.data.id');
    prescriptions = `/app/patients/${patientFile}/prescriptions`;
    removed = await medicine(flow, 'Adapalene');
    live = await medicine(flow, 'Clindamycin');
    otherClinicMedicine = await medicine(otherFlow, 'Azelaic');
    // a draft written while the medicine was in the store (old data)
    await flow.expect(200, 'a draft before the delete', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      items: [
        { medicine_name: 'Adapalene 0.1%', medicine_id: removed, dose_night: 1 },
        { medicine_name: 'Clindamycin gel', medicine_id: live, dose_morning: 1 },
      ],
    });
    draftBefore = flow.last('.data.id');
    await flow.expect(200, 'a second draft before the delete', 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      items: [{ medicine_name: 'Adapalene 0.1%', medicine_id: removed, dose_night: 1 }],
    });
    draftApprovedAsIs = flow.last('.data.id');
    await flow.expect(
      204,
      'the store removes it',
      'DELETE',
      `/app/medicines/${removed}?reason=duplicate`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('a new prescription with the deleted medicine saves it as outside, once on a retry', async () => {
    const body = {
      doctor_membership_id: doctor,
      prescription_date: today,
      items: [
        { medicine_name: 'Adapalene 0.1%', medicine_id: removed, dose_night: 1, remarks: 'thin' },
        { medicine_name: 'Clindamycin gel', medicine_id: live, dose_morning: 1 },
      ],
    };
    const key = `bug-ninety-seven-${S}`;
    await flow.expect(200, 'Repeat last Rx saves', 'POST', prescriptions, body, {
      idempotencyKey: key,
    });
    const created = flow.last('.data.id');
    flow.expectValue(
      'the removed one outside, the live one linked',
      LINES,
      `Adapalene 0.1%|null;Clindamycin gel|${live}`,
    );
    flow.expectValue('the line keeps its remarks', '.data.items[0].remarks', 'thin');
    await flow.expect(200, 'the same save again', 'POST', prescriptions, body, {
      idempotencyKey: key,
    });
    flow.expectValue('the same prescription', '.data.id', created);
    await flow.expect(200, 'the list', 'GET', `${prescriptions}?status=draft`);
    flow.expectValue(
      'one new prescription, not two',
      `[.data[] | select(.id != "${draftBefore}" and .id != "${draftApprovedAsIs}")] | length`,
      1,
    );
    await flow.expect(200, 'approve it', 'POST', `${prescriptions}/${created}/approve`);
    flow.expectValue('approved', '.data.status', 'approved');
    await flow.expect(409, 'an approved one stays final', 'PATCH', `${prescriptions}/${created}`, {
      items: [{ medicine_name: 'Adapalene 0.1%', medicine_id: removed }],
    });
    flow.expectValue('approved: why', '.error.reason', 'prescription_approved');
  });

  it('a draft from before the delete saves and approves', async () => {
    await flow.expect(200, 'open the draft', 'GET', `${prescriptions}/${draftBefore}`);
    flow.expectValue(
      'the saved draft still names the medicine',
      LINES,
      `Adapalene 0.1%|${removed};Clindamycin gel|${live}`,
    );
    const updatedAt = flow.last('.data.updated_at');
    await flow.expect(
      200,
      'the drawer saves the draft',
      'PATCH',
      `${prescriptions}/${draftBefore}`,
      {
        items: [
          { medicine_name: 'Adapalene 0.1%', medicine_id: removed, dose_night: 1 },
          { medicine_name: 'Clindamycin gel', medicine_id: live, dose_morning: 1 },
          { medicine_name: 'Adapalene 0.1%', medicine_id: removed, dose_morning: 1 },
        ],
        advice: 'Sunscreen',
        expected_updated_at: updatedAt,
      },
    );
    flow.expectValue(
      'every line of the removed one outside',
      LINES,
      `Adapalene 0.1%|null;Clindamycin gel|${live};Adapalene 0.1%|null`,
    );
    await flow.expect(200, 'approve it', 'POST', `${prescriptions}/${draftBefore}/approve`);
    flow.expectValue('approved', '.data.status', 'approved');
  });

  it('a draft from before the delete approved as it is keeps no removed medicine', async () => {
    await flow.expect(
      200,
      'approve it unchanged',
      'POST',
      `${prescriptions}/${draftApprovedAsIs}/approve`,
    );
    flow.expectValue('approved', '.data.status', 'approved');
    flow.expectValue('the removed one is outside', LINES, 'Adapalene 0.1%|null');
  });

  it("another clinic's medicine is still refused", async () => {
    await flow.expect(400, "another clinic's medicine", 'POST', prescriptions, {
      doctor_membership_id: doctor,
      prescription_date: today,
      items: [{ medicine_name: 'Azelaic', medicine_id: otherClinicMedicine }],
    });
    flow.expectValue('field', FIELDS, 'items');
    await flow.expect(400, "a kit of another clinic's medicine", 'POST', '/app/prescription-kits', {
      name: `Other ${S}`,
      items: [{ medicine_name: 'Azelaic', medicine_id: otherClinicMedicine }],
    });
    flow.expectValue('kit field', FIELDS, 'items');
  });

  it('a saved kit with the deleted medicine saves and changes', async () => {
    flow.as('doctor');
    await flow.expect(200, 'a kit with the removed one', 'POST', '/app/prescription-kits', {
      name: `Acne ${S}`,
      items: [
        { medicine_name: 'Adapalene 0.1%', medicine_id: removed },
        { medicine_name: 'Clindamycin gel', medicine_id: live },
      ],
    });
    const kit = flow.last('.data.id');
    flow.expectValue(
      'kit: outside and linked',
      LINES,
      `Adapalene 0.1%|null;Clindamycin gel|${live}`,
    );
    const updatedAt = flow.last('.data.updated_at');
    await flow.expect(200, 'change the kit', 'PATCH', `/app/prescription-kits/${kit}`, {
      items: [
        { medicine_name: 'Clindamycin gel', medicine_id: live },
        { medicine_name: 'Adapalene 0.1%', medicine_id: removed },
      ],
      expected_updated_at: updatedAt,
    });
    flow.expectValue(
      'changed: outside and linked',
      LINES,
      `Clindamycin gel|${live};Adapalene 0.1%|null`,
    );
    flow.as('owner');
  });
});
