import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  insertAuditRow,
  runRepairMigrations,
} from '@/domains/app/__tests__/factories/app-repair.factory.js';

const SESSIONS_PER_UNIT = '20261229064057_patient_offerings_sessions_per_unit.sql';

/**
 * The packages bugs 12 and 13 left wrong before their fix (iteration
 * fix-bill-save-and-contact-form-2026-12-29-fdxv, A-7): each is damaged here as the old code left
 * it, the migrations run as a deploy runs them, and the API reads it right — a re-run changes nothing.
 */
describe('App — repair of packages saved before the fix (fix-bill-save-and-contact-form)', () => {
  const S = String(Date.now());
  const digits = `9${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let people = 0;

  /** An audit row of a change made through the API. */
  const audited = (action: string, metadata: Record<string, unknown>): Promise<void> =>
    insertAuditRow({ organizationPublicId: fixture.organization.publicId, action, metadata });

  async function patient(firstName: string): Promise<{ contact: string; file: string }> {
    people += 1;
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `file ${firstName}`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: branch,
    });
    return { contact, file: flow.last('.data.id') };
  }

  async function offering(name: string, body: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category: 'package',
      price: 2000,
      sessions: 5,
      gst_percent: 0,
      ...body,
    });
    return flow.last('.data.id');
  }

  async function bill(
    contact: string,
    offeringId: string,
    quantity = 1,
  ): Promise<{ id: string; line: string }> {
    await flow.expect(200, 'a bill', 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ offering_id: offeringId, quantity }],
    });
    return { id: flow.last('.data.id'), line: flow.last('.data.items[0].id') };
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

  describe('bug 13: the sessions a unit was sold with, for what was bought before', () => {
    /** What each bought offering must read once filled: the sessions of one unit, by its name here. */
    const want = new Map<string, { id: string; perUnit: number; isPackage: boolean }>();
    let file = '';

    /** Sells a unit (or more) of an offering, then leaves it with `left` sessions. */
    async function sold(options: {
      name: string;
      contact: string;
      sessions: number;
      quantity?: number;
      left: number;
      perUnit: number;
      isPackage: boolean;
    }): Promise<{ id: string; offeringId: string }> {
      const offeringId = await offering(options.name, {
        sessions: options.sessions,
        category: options.sessions > 1 ? 'package' : 'treatment',
      });
      await bill(options.contact, offeringId, options.quantity);
      const [row] = await operatorQuery<{ id: string }[]>`
        UPDATE app.patient_offerings SET sessions_total = ${options.left}
        WHERE offering_id = (SELECT id FROM app.offerings WHERE public_id = ${offeringId})
        RETURNING public_id AS id`;
      const id = row!.id;
      want.set(options.name, { id, perUnit: options.perUnit, isPackage: options.isPackage });
      return { id, offeringId };
    }

    /** Changes an item on the price list; the audit row, when one is kept, is the test's to add. */
    async function changedSince(offeringId: string, body: Record<string, unknown>): Promise<void> {
      await flow.expect(200, 'its item changes', 'PATCH', `/app/offerings/${offeringId}`, body);
    }

    async function perUnits(): Promise<Record<string, number>> {
      const rows = await operatorQuery<{ id: string; per_unit: number }[]>`
        SELECT public_id AS id, sessions_per_unit AS per_unit FROM app.patient_offerings`;
      const byId = new Map(rows.map((row) => [row.id, row.per_unit]));
      return Object.fromEntries([...want].map(([name, { id }]) => [name, byId.get(id) ?? 0]));
    }

    it('fills every one from its bill, the audit log and the price list', async () => {
      const asha = await patient('Asha');
      file = asha.file;
      const { contact } = asha;
      const pack = { contact, sessions: 5, perUnit: 5, isPackage: true };
      await sold({ ...pack, name: 'untouched pair', quantity: 2, left: 10 });
      await sold({ ...pack, name: 'cut to 1, its item as it was', left: 1 });
      await sold({ ...pack, name: 'pair cut to 1, its item as it was', quantity: 2, left: 1 });
      const single = { contact, sessions: 1, left: 1, perUnit: 1, isPackage: false };
      await sold({ ...single, name: 'a single treatment' });

      // No audit row is as old as these sales: a change of the item since then cannot be ruled out
      const lost = await sold({
        ...pack,
        name: 'cut to 1, nothing shows it (BF6)',
        left: 1,
        perUnit: 1,
        isPackage: false,
      });
      await changedSince(lost.offeringId, { price: 2500 });
      const grown = await sold({ ...single, name: 'single, its item grew unseen' });
      await changedSince(grown.offeringId, { category: 'package', sessions: 6 });

      await audited('app.contact.update', { changed_fields: ['first_name'] });
      const cut = await sold({
        ...pack,
        name: 'cut to 1 in the audit log, its item now a product',
        left: 1,
        perUnit: 2,
      });
      await audited('app.patient_offering.update', {
        patient_offering_public_id: cut.id,
        changed_fields: ['sessions_total', 'expected_updated_at'],
      });
      await changedSince(cut.offeringId, { category: 'product', sessions: 1 });
      await audited('app.offering.update', {
        offering_public_id: cut.offeringId,
        changed_fields: ['category', 'sessions'],
      });
      const extended = await sold({ ...single, name: 'single, only its end date changed' });
      await audited('app.patient_offering.update', {
        patient_offering_public_id: extended.id,
        changed_fields: ['valid_until'],
      });
      const repriced = await sold({ ...pack, name: 'cut to 1, its item only repriced', left: 1 });
      await changedSince(repriced.offeringId, { price: 2500 });
      await audited('app.offering.update', {
        offering_public_id: repriced.offeringId,
        changed_fields: ['price'],
      });
      const later = await sold({ ...single, name: 'single, its item became a package' });
      await changedSince(later.offeringId, { category: 'package', sessions: 6 });
      await audited('app.offering.update', {
        offering_public_id: later.offeringId,
        changed_fields: ['category', 'sessions'],
      });

      await runRepairMigrations({
        files: [SESSIONS_PER_UNIT],
        rewind: ['ALTER TABLE app.patient_offerings DROP COLUMN sessions_per_unit'],
      });

      expect(await perUnits()).toEqual(
        Object.fromEntries([...want].map(([name, { perUnit }]) => [name, perUnit])),
      );
      const bought = `/app/patients/${file}/offerings?limit=50`;
      for (const isPackage of [true, false]) {
        await flow.expect(200, 'the list', 'GET', `${bought}&is_package=${isPackage}`);
        const listed = (flow.lastBody() as { data: { id: string; is_package: boolean }[] }).data;
        expect(listed.every((row) => row.is_package === isPackage)).toBe(true);
        expect(new Set(listed.map((row) => row.id))).toEqual(
          new Set([...want.values()].flatMap((row) => (row.isPackage === isPackage ? row.id : []))),
        );
      }
    });

    it('a re-run changes nothing', async () => {
      const before = await perUnits();
      // What staff cut since stays what it was sold as
      await operatorQuery`
        UPDATE app.patient_offerings SET sessions_total = 1
        WHERE public_id = ${want.get('untouched pair')!.id}`;
      await runRepairMigrations({ files: [SESSIONS_PER_UNIT] });
      expect(await perUnits()).toEqual(before);
    });
  });
});
