import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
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
const RESTORE = '20261229065056_restore_packages_erased_by_a_category_change.sql';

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

  describe('bug 12: a package erased because its item became something else', () => {
    /** One sold line as the old code left it: its package gone. */
    interface Erased {
      file: string;
      contact: string;
      invoice: string;
      line: string;
      offeringId: string;
    }

    /** What the last repair left for a person, by bill: the reasons it named. */
    let left: string[] = [];

    /** The reasons a bill was listed for. */
    const reasons = (sold: Erased): string[] =>
      left.flatMap((notice) =>
        notice.startsWith(`left for a person: ${sold.invoice} `)
          ? [notice.slice(`left for a person: ${sold.invoice} ${sold.line} `.length)]
          : [],
      );

    async function restore(): Promise<void> {
      left = await runRepairMigrations({ files: [RESTORE] });
    }

    async function itemChanged(offeringId: string, body: Record<string, unknown>): Promise<void> {
      await flow.expect(200, 'its item changes', 'PATCH', `/app/offerings/${offeringId}`, body);
      await audited('app.offering.update', {
        offering_public_id: offeringId,
        changed_fields: Object.keys(body),
      });
    }

    async function billSaved(invoice: string, fields: readonly string[]): Promise<void> {
      await operatorQuery`UPDATE app.invoices SET updated_at = now() WHERE public_id = ${invoice}`;
      await audited('app.invoice.update', { invoice_public_id: invoice, changed_fields: fields });
    }

    async function erase(line: string): Promise<void> {
      await operatorQuery`
        DELETE FROM app.patient_offerings
        WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${line})`;
    }

    /** Sells `item`, runs `between`, makes the item a product, and saves a discount as the old code did. */
    async function erased(
      name: string,
      options: {
        item?: Record<string, unknown>;
        quantity?: number;
        between?: (sold: Erased) => Promise<void>;
        category?: string;
        fields?: readonly string[];
      } = {},
    ): Promise<Erased> {
      const { contact, file } = await patient('Nisha');
      const offeringId = await offering(name, { validity_days: 30, ...options.item });
      const { id: invoice, line } = await bill(contact, offeringId, options.quantity);
      const sold = { file, contact, invoice, line, offeringId };
      await options.between?.(sold);
      await itemChanged(offeringId, { category: options.category ?? 'product' });
      await erase(line);
      await billSaved(invoice, options.fields ?? ['overall_discount', 'expected_updated_at']);
      return sold;
    }

    /** What a line's package reads, straight from the table (a deleted bill's too); '' without one. */
    async function packageOf(sold: Erased): Promise<string> {
      const [row] = await operatorQuery<{ row: string }[]>`
        SELECT concat_ws(',', o.sessions_total, o.sessions_used, o.sessions_per_unit,
          coalesce((o.valid_until - v.invoice_date)::text, 'no end'),
          coalesce(o.validity_days::text, '-'), coalesce(o.delete_reason, 'live')) AS row
        FROM app.patient_offerings o
          JOIN app.invoice_items i ON i.id = o.invoice_item_id
          JOIN app.invoices v ON v.id = i.invoice_id
        WHERE i.public_id = ${sold.line}`;
      return row?.row ?? '';
    }

    /** Not restored, and listed for exactly this. */
    async function expectListed(sold: Erased, why: string): Promise<void> {
      expect.soft(await packageOf(sold), `${why}: no package`).toBe('');
      expect.soft(reasons(sold), why).toEqual([why]);
    }

    /** Neither restored nor listed. */
    async function expectIgnored(sold: Erased, label: string): Promise<void> {
      expect.soft(await packageOf(sold), `${label}: no package`).toBe('');
      expect.soft(reasons(sold), `${label}: not listed`).toEqual([]);
    }

    beforeAll(async () => {
      // The audit log reaches back past every sale here
      await audited('app.contact.update', { changed_fields: ['first_name'] });
    });

    it('brings back what the records prove, on the patient’s page and on a deleted bill', async () => {
      const discount = await erased('Discounted');
      const consultation = await erased('Now a consultation', {
        category: 'consultation',
        quantity: 2,
        item: { validity_days: 0 },
      });
      const moved = await erased('Moved', { fields: ['contact_id', 'expected_updated_at'] });
      const deleted = await erased('Deleted bill');
      const reason = 'reason=duplicate';
      await flow.expect(204, 'delete it', 'DELETE', `/app/invoices/${deleted.invoice}?${reason}`);
      const repriced = await erased('Repriced', {
        between: (sold) => itemChanged(sold.offeringId, { price: 2100 }),
      });
      const paid = await erased('Paid');
      await flow.expect(200, 'pay it', 'POST', '/app/payments', {
        kind: 'receipt',
        branch_id: branch,
        contact_id: paid.contact,
        invoice_id: paid.invoice,
        splits: [{ mode: 'cash', amount: 100 }],
      });

      await restore();

      for (const sold of [discount, moved, repriced, paid]) {
        expect.soft(await packageOf(sold)).toBe('5,0,5,30,30,live');
        expect.soft(reasons(sold)).toEqual([]);
      }
      expect.soft(await packageOf(consultation)).toBe('10,0,5,no end,-,live');
      expect.soft(await packageOf(deleted)).toBe('5,0,5,30,30,duplicate');
      const bought = `/app/patients/${discount.file}/offerings?is_package=true`;
      await flow.expect(200, 'her packages', 'GET', bought);
      flow.expectValue(
        'five sessions left',
        '[.data[] | [.sessions_left, .status, .offering_id] | map(tostring) | join(",")] | join(" ")',
        `5,active,${discount.offeringId}`,
      );
      await flow.expect(200, 'a discount now', 'PATCH', `/app/invoices/${discount.invoice}`, {
        overall_discount: 100,
      });
      expect(await packageOf(discount), 'and it stays').toBe('5,0,5,30,30,live');
    });

    it('brings a package back without an end date when that cannot be told, and says so', async () => {
      const why = 'came back without an end date: set it if it had one';
      const validity = await erased('Validity changed', {
        between: (sold) => itemChanged(sold.offeringId, { validity_days: 60 }),
      });
      await restore();
      expect(await packageOf(validity)).toBe('5,0,5,no end,-,live');
      expect(reasons(validity)).toEqual([why]);
    });

    it('lists what one record makes doubtful', async () => {
      const doubts: [string, Erased][] = [
        [
          'its item changed category more than once',
          await erased('Twice', {
            between: (sold) => itemChanged(sold.offeringId, { category: 'treatment' }),
          }),
        ],
        [
          'its lines were changed after its item changed category',
          await erased('Lines sent', { fields: ['items', 'overall_discount'] }),
        ],
        [
          'its item is down as one session',
          await erased('One session', { item: { category: 'treatment', sessions: 1 } }),
        ],
        [
          "its item's sessions changed since the sale",
          await erased('Sessions changed', {
            between: (sold) => itemChanged(sold.offeringId, { sessions: 8 }),
          }),
        ],
        [
          'the bill has a credit note',
          await erased('Refunded', {
            between: async ({ contact, invoice }) => {
              const splits = [{ mode: 'cash', amount: 500 }];
              await flow.expect(200, 'pay', 'POST', '/app/payments', {
                kind: 'receipt',
                branch_id: branch,
                contact_id: contact,
                invoice_id: invoice,
                splits,
              });
              await flow.expect(200, 'refund', 'POST', `/app/invoices/${invoice}/credit-notes`, {
                amount: 500,
                reason: 'Not done',
                splits,
              });
            },
          }),
        ],
        [
          'the patient bought the item again since',
          await erased('Bought again', {
            between: async ({ contact, offeringId }) => {
              await bill(contact, offeringId);
            },
          }),
        ],
        [
          'the patient had it done since, on no package',
          await erased('Done since', {
            between: async ({ file, offeringId }) => {
              await flow.expect(200, 'done', 'POST', `/app/patients/${file}/treatments`, {
                name: 'Session',
                offering_id: offeringId,
              });
            },
          }),
        ],
        [
          'sessions of another purchase of the patient were changed since',
          await erased('Made good', {
            between: async ({ contact, file }) => {
              await bill(contact, await offering('Other pack'));
              await flow.expect(200, 'bought', 'GET', `/app/patients/${file}/offerings`);
              await audited('app.patient_offering.update', {
                patient_offering_public_id: flow.last('.data[0].id'),
                changed_fields: ['sessions_total'],
              });
            },
          }),
        ],
      ];
      const back = await erased('Back to a package');
      await itemChanged(back.offeringId, { category: 'package' });
      doubts.push(['its item sells sessions again', back]);
      const old = await erased('Before the audit log');
      await operatorQuery`
        UPDATE app.invoice_items SET created_at = now() - interval '200 days'
        WHERE public_id = ${old.line}`;
      doubts.push(['the audit log does not reach back to its sale', old]);

      await restore();

      for (const [why, sold] of doubts) await expectListed(sold, why);
    });

    it('neither restores nor lists a line that never had a package', async () => {
      const product = { category: 'product' };
      const sell = async (name: string, item: Record<string, unknown>): Promise<Erased> => {
        const { contact, file } = await patient('Om');
        const offeringId = await offering(name, item);
        const { id: invoice, line } = await bill(contact, offeringId);
        return { file, contact, invoice, line, offeringId };
      };
      const cream = await sell('Cream', product);
      await itemChanged(cream.offeringId, { price: 1900 });
      await billSaved(cream.invoice, ['overall_discount']);
      const became = await sell('Became a package', product);
      await itemChanged(became.offeringId, { category: 'package' });
      await billSaved(became.invoice, ['overall_discount']);
      const unsaved = await sell('Bill not changed since', product);
      await itemChanged(unsaved.offeringId, { category: 'consultation' });
      await billSaved(unsaved.invoice, ['invoice_date', 'member_ids', 'remark']);
      const visit = await erased('A consultation bill', {
        item: { category: 'package', sessions: 3 },
      });
      await operatorQuery`
        UPDATE app.invoices SET type = 'consultation' WHERE public_id = ${visit.invoice}`;
      const treated = await sell('Still a package', {});

      await restore();

      await expectIgnored(cream, 'a product');
      await expectIgnored(became, 'a product whose item became a package');
      await expectIgnored(unsaved, 'a bill nobody re-planned');
      await expectIgnored(visit, 'a consultation bill sells no sessions');
      expect(await packageOf(treated), 'a live package is left alone').toBe('5,0,5,no end,-,live');
      expect(reasons(treated)).toEqual([]);
    });

    it('lists sessions a line got only when its item became a package later', async () => {
      const { contact, file } = await patient('Om');
      const offeringId = await offering('Phantom', { category: 'product' });
      const { id: invoice, line } = await bill(contact, offeringId);
      await itemChanged(offeringId, { category: 'package' });
      // As the old code did on the next discount
      await operatorQuery`
        INSERT INTO app.patient_offerings
          (public_id, organization_id, patient_id, offering_id, invoice_item_id, sessions_total)
        SELECT ${generatePublicId('patientOffering')}, i.organization_id, p.id, i.offering_id, i.id, 5
        FROM app.invoice_items i, app.patients p
        WHERE i.public_id = ${line} AND p.public_id = ${file}`;
      const sold = { contact, file, invoice, line, offeringId };
      await restore();
      expect(await packageOf(sold), 'left as it is').toBe('5,0,5,no end,-,live');
      expect(reasons(sold)).toEqual([
        'holds sessions given after its sale, when its item had changed category',
      ]);
    });

    it('lists every package sold before an unexplained change of sessions or of an offer', async () => {
      const cut = await erased('Maybe cut first', {
        between: () =>
          audited('app.patient_offering.update', {
            patient_offering_public_id: generatePublicId('patientOffering'),
            changed_fields: ['sessions_total'],
          }),
      });
      const offerDoubt = 'an extra-sessions offer may have applied';
      const free = await offering('With free sessions', { validity_days: 30 });
      await flow.expect(200, 'an offer', 'POST', '/app/offers', {
        name: `Two free ${S}`,
        kind: 'extra',
        value: 2,
        offering_ids: [free],
      });
      const nisha = await patient('Nisha');
      const billed = await bill(nisha.contact, free);
      await itemChanged(free, { category: 'product' });
      await erase(billed.line);
      await billSaved(billed.id, ['overall_discount']);
      const offered = {
        ...nisha,
        invoice: billed.id,
        line: billed.line,
        offeringId: free,
      };
      await restore();
      await expectListed(cut, 'sessions of a package that is gone were changed since the sale');
      await expectListed(offered, offerDoubt);

      const reworked = await erased('Offer reworked', {
        between: () =>
          audited('app.offer.update', {
            offer_public_id: generatePublicId('offer'),
            changed_fields: ['offering_ids'],
          }),
      });
      const handDate = await erased('End date by hand', {
        between: () =>
          audited('app.patient_offering.update', {
            patient_offering_public_id: generatePublicId('patientOffering'),
            changed_fields: ['valid_until'],
          }),
      });
      await restore();
      await expectListed(reworked, offerDoubt);
      expect(await packageOf(handDate)).toBe('5,0,5,no end,-,live');
    });

    it('a re-run changes nothing', async () => {
      const stamp = async (): Promise<string> => {
        const [row] = await operatorQuery<{ stamp: string }[]>`
          SELECT concat_ws('|', count(*), max(updated_at), sum(sessions_total)) AS stamp
          FROM app.patient_offerings`;
        return row!.stamp;
      };
      const before = await stamp();
      await restore();
      expect(await stamp()).toBe(before);
      expect(left.join('\n'), 'public ids only').not.toMatch(/Nisha|Om\b|\+91/);
    });
  });
});
