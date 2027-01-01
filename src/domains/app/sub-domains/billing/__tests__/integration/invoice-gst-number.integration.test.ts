import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorPool, operatorQuery } from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  APP_FIXTURE_ROLES,
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  PREVIOUS_RELEASE_TRIGGER,
  withPreviousReleaseTriggers,
} from '@/domains/app/__tests__/factories/app-repair.factory.js';

/**
 * A bill keeps its branch's GSTIN, and every member reads a branch's printed header (iteration
 * fix-day-close-and-bill-form-2026-12-30-xgbp, bug 76; routes-final § 2 and § 3): a reprint shows
 * the GSTIN of the day the bill was made — a clinic bill and a pharmacy bill alike — whatever the
 * branch says later or whoever prints it, a closed branch's included; a branch without a GSTIN prints
 * none; a bill the previous release writes takes its branch's GSTIN from the trigger.
 */
describe('Bills keep their GSTIN; a branch prints the same for everyone (bug 76)', () => {
  const S = String(Date.now());
  const FIRST_GST = '24ABCDE1234F1Z5';
  const LATER_GST = '24ZYXWV9876K1Z3';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let adajan = '';
  let contact = '';
  let offering = '';
  let medicine = '';

  /** A clinic bill of one line at `branch`; its id. */
  async function clinicBill(branch: string): Promise<string> {
    await flow.expect(200, 'a clinic bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    return flow.last('.data.id');
  }

  /** A bill's GSTIN as it reads now (`null` when it has none). */
  async function gstOf(invoice: string): Promise<string> {
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${invoice}`);
    return flow.last('.data.gst_number');
  }

  /**
   * Runs `work` with the previous release's GSTIN trigger off: it fills a bill written without a
   * GSTIN from the branch, so with it on a create that forgets the field would still pass here.
   */
  const withoutPreviousReleaseTrigger = (work: () => Promise<void>) =>
    withPreviousReleaseTriggers({
      triggers: [PREVIOUS_RELEASE_TRIGGER.invoiceGstNumber],
      enabled: false,
      work,
    });

  /** Sets a branch's GSTIN as the operator (no role needed to prove what a bill keeps). */
  async function setBranchGst(branch: string, gst: string | null): Promise<void> {
    await operatorQuery`UPDATE app.branches SET gst_number = ${gst} WHERE public_id = ${branch}`;
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    adajan = fixture.branches.adajan;
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Gita',
      last_name: `g${S}`,
      phones: [{ phone: `+917${S.slice(-7)}76`, is_primary: true }],
    });
    contact = flow.last('.data.id');
    await flow.expect(200, "Gita's file", 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: adajan,
    });
    await flow.expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Peel ${S}`,
      category: 'treatment',
      price: 1000,
      gst_percent: 18,
    });
    offering = flow.last('.data.id');
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Sun ${S}` });
    await flow.expect(200, 'a medicine in stock', 'POST', '/app/medicines', {
      name: `Sunscreen ${S}`,
      manufacturer_id: flow.last('.data.id'),
      mrp: 499,
      batches: [{ batch_number: 'G1', expiry_month: '2029-01', quantity: 5 }],
    });
    medicine = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a clinic bill and a pharmacy bill keep the GSTIN of the day they were made', async () => {
    await setBranchGst(adajan, FIRST_GST);
    let clinic = '';
    let pharmacy = '';
    // This release's creates write it themselves — the previous release's trigger is off.
    await withoutPreviousReleaseTrigger(async () => {
      clinic = await clinicBill(adajan);
      flow.expectValue('the new bill answers with it', '.data.gst_number', FIRST_GST);
      await flow.expect(200, 'a pharmacy sale', 'POST', '/app/medical-sales', {
        branch_id: adajan,
        contact_id: contact,
        items: [{ medicine_id: medicine, quantity: 1 }],
      });
      pharmacy = flow.last('.data.invoice.id');
    });

    await setBranchGst(adajan, LATER_GST);
    expect.soft(await gstOf(clinic), 'the clinic bill keeps its GSTIN').toBe(FIRST_GST);
    expect.soft(await gstOf(pharmacy), 'the pharmacy bill keeps its GSTIN').toBe(FIRST_GST);
    expect
      .soft(await gstOf(await clinicBill(adajan)), 'a bill made now takes the new one')
      .toBe(LATER_GST);
    await flow.expect(200, 'the list', 'GET', `/app/invoices?branch_id=${adajan}&limit=100`);
    flow.expectValue(
      'the list answers with each bill its own',
      `[.data[] | select(.id == "${clinic}") | .gst_number] | join(",")`,
      FIRST_GST,
    );
  });

  it('a branch without a GSTIN prints none', async () => {
    await setBranchGst(adajan, null);
    const bill = await clinicBill(adajan);
    expect.soft(await gstOf(bill), 'no GSTIN on the bill').toBe('null');
    await flow.expect(200, 'the contact', 'GET', `/app/branches/${adajan}/contact`);
    flow.expectValue('none on the contact either', '.data.gst_number', 'null');
  });

  it('every role reads a closed branch’s printed header: name, address, phone, GSTIN', async () => {
    await setBranchGst(adajan, FIRST_GST);
    const bill = await clinicBill(adajan);
    await operatorQuery`UPDATE app.branches SET is_active = false WHERE public_id = ${adajan}`;
    try {
      const [branch] = await operatorQuery<
        Array<{ name: string; area: string; city: string; postal_code: string }>
      >`SELECT name, area, city, postal_code FROM app.branches WHERE public_id = ${adajan}`;
      for (const role of APP_FIXTURE_ROLES) {
        await flow
          .as(role)
          .expect(200, `${role}: the header`, 'GET', `/app/branches/${adajan}/contact`);
        flow.expectValue(
          `${role}: name, address and GSTIN`,
          '[.data.name, .data.area, .data.city, .data.postal_code, .data.gst_number] | join("|")',
          [branch?.name, branch?.area, branch?.city, branch?.postal_code, FIRST_GST].join('|'),
        );
      }
      flow.as('owner');
      expect.soft(await gstOf(bill), "the closed branch's bill keeps its GSTIN").toBe(FIRST_GST);
    } finally {
      await operatorQuery`UPDATE app.branches SET is_active = true WHERE public_id = ${adajan}`;
    }
  });

  it("a bill the previous release writes takes its branch's GSTIN; an old bill is filled once", async () => {
    await setBranchGst(adajan, FIRST_GST);
    const [branch] = await operatorQuery<Array<{ id: string }>>`
      SELECT id FROM app.branches WHERE public_id = ${adajan}`;
    const publicId = generatePublicId('invoice');
    // The previous release's insert: every column it knows, no gst_number.
    await operatorQuery`
      INSERT INTO app.invoices (public_id, organization_id, type, branch_id, contact_id, invoice_date)
      SELECT ${publicId}, ${fixture.organization.id}, 'clinic', ${Number(branch?.id)}, contact.id,
        (now() at time zone 'Asia/Kolkata')::date
      FROM app.contacts AS contact WHERE contact.public_id = ${contact}`;
    const [row] = await operatorQuery<Array<{ gst_number: string | null }>>`
      SELECT gst_number FROM app.invoices WHERE public_id = ${publicId}`;
    expect.soft(row?.gst_number, 'filled at numbering (VC25)').toBe(FIRST_GST);

    // A bill from before the migration: no GSTIN yet, and no series (bug 73). The migration's fill, run twice, gives it its
    // branch's; a bill of a branch without one stays without.
    await setBranchGst(fixture.branches.vesu, null);
    const vesuBill = await clinicBill(fixture.branches.vesu);
    await operatorQuery`
      UPDATE app.invoices SET gst_number = NULL, invoice_series = ''
      WHERE public_id IN (${publicId}, ${vesuBill})`;
    const migration = readFileSync('migrations/20261230081818_invoices_gst_number.sql', 'utf8');
    const fill = migration.slice(
      migration.indexOf('UPDATE app.invoices AS invoice'),
      migration.indexOf('AND invoice.gst_number IS NULL;') +
        'AND invoice.gst_number IS NULL;'.length,
    );
    // Run on the two old bills only: this file's later bills are counted under a series, and a fill
    // that gave one a GSTIN it was not counted under is refused (`chk_invoices_invoice_series`, VC25).
    const onTheOldBills = fill.replace(
      'AND invoice.gst_number IS NULL;',
      'AND invoice.gst_number IS NULL AND invoice.public_id IN ($1, $2);',
    );
    await getOperatorPool().query(onTheOldBills, [publicId, vesuBill]);
    await getOperatorPool().query(onTheOldBills, [publicId, vesuBill]);
    const filled = await operatorQuery<Array<{ public_id: string; gst_number: string | null }>>`
      SELECT public_id, gst_number FROM app.invoices WHERE public_id IN (${publicId}, ${vesuBill})`;
    const gstBy = new Map(filled.map((bill) => [bill.public_id, bill.gst_number]));
    expect.soft(gstBy.get(publicId), "an old bill takes its branch's GSTIN").toBe(FIRST_GST);
    expect.soft(gstBy.get(vesuBill), 'a branch without one leaves its bill without').toBeNull();
  });
});
