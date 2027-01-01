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
  drainAuditOutbox,
  erasePackageOfLine,
  runRepairMigrations,
} from '@/domains/app/__tests__/factories/app-repair.factory.js';

const SESSIONS_PER_UNIT = '20261229092210_patient_offerings_sessions_per_unit.sql';
const REWIND = ['ALTER TABLE app.patient_offerings DROP COLUMN sessions_per_unit'];
const RESTORE = '20261229092220_restore_packages_erased_by_a_category_change.sql';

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
  let asha = { contact: '', file: '' };
  let others = '';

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

  /** A clinic of its own — each member may write only so often a minute — whose audit log has begun. */
  async function startClinic(): Promise<void> {
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    branch = fixture.branches.vesu;
    asha = await patient('Asha');
    others = (await patient('Others')).contact;
    // The audit log reaches back past every sale here
    await drainAuditOutbox();
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    await startClinic();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('bug 13: the sessions a unit was sold with, for what was bought before', () => {
    /** One bought offering as the test sold it. */
    interface Sold {
      id: string;
      path: string;
      invoice: string;
      line: string;
      offeringId: string;
    }

    /** What each must read once filled — the sessions of one unit (null: not known), and whether it is a package. */
    const want = new Map<string, { sold: Sold; perUnit: number | null; isPackage: boolean }>();

    /** Sells units of an item to Asha. */
    async function soldOn(offeringId: string, quantity = 1): Promise<Sold> {
      const { id: invoice, line } = await bill(asha.contact, offeringId, quantity);
      const [row] = await operatorQuery<{ id: string }[]>`
        SELECT o.public_id AS id FROM app.patient_offerings o
          JOIN app.invoice_items i ON i.id = o.invoice_item_id WHERE i.public_id = ${line}`;
      const id = row!.id;
      return { id, path: `/app/patients/${asha.file}/offerings/${id}`, invoice, line, offeringId };
    }

    /** Sells units of an item of `sessions` sessions, and what it must be filled with. */
    async function sell(
      name: string,
      options: { sessions: number; quantity?: number },
      filled: { perUnit: number | null; isPackage: boolean },
    ): Promise<Sold> {
      const offeringId = await offering(name, {
        sessions: options.sessions,
        category: options.sessions > 1 ? 'package' : 'treatment',
      });
      const sold = await soldOn(offeringId, options.quantity);
      want.set(name, { sold, ...filled });
      return sold;
    }

    const single = { sessions: 1 };
    const pack = { sessions: 5 };
    const asSingle = { perUnit: 1, isPackage: false };
    const unknown = { perUnit: null, isPackage: false };

    async function setSessions(sold: Sold, sessions: number): Promise<void> {
      await flow.expect(200, `${sessions} sessions`, 'PATCH', sold.path, {
        sessions_total: sessions,
      });
    }

    /** Changes a line as the previous release did: it knew no sessions per unit, and refused none. */
    async function setLine(sold: Sold, body: Record<string, unknown>): Promise<void> {
      await operatorQuery`
        UPDATE app.patient_offerings SET sessions_per_unit = NULL WHERE public_id = ${sold.id}`;
      await flow.expect(200, 'its line changes', 'PATCH', `/app/invoices/${sold.invoice}`, {
        items: [{ id: sold.line, quantity: 1, ...body }],
      });
    }

    async function setItem(sold: Sold, body: Record<string, unknown>): Promise<void> {
      await flow.expect(
        200,
        'its item changes',
        'PATCH',
        `/app/offerings/${sold.offeringId}`,
        body,
      );
    }

    /** Sold before what the audit log still holds: nothing of it is there. */
    async function longAgo(sold: Sold): Promise<void> {
      await operatorQuery`
        WITH line AS (
          UPDATE app.invoice_items SET created_at = now() - interval '200 days'
          WHERE public_id = ${sold.line} RETURNING id
        )
        UPDATE app.patient_offerings SET created_at = now() - interval '200 days'
        WHERE invoice_item_id = (SELECT id FROM line)`;
      await operatorQuery`
        DELETE FROM audit.outbox
        WHERE metadata ->> 'patient_offering_public_id' = ${sold.id}
          OR metadata ->> 'offering_public_id' = ${sold.offeringId}`;
    }

    async function perUnits(): Promise<Record<string, number | null>> {
      const rows = await operatorQuery<{ id: string; per_unit: number | null }[]>`
        SELECT public_id AS id, sessions_per_unit AS per_unit FROM app.patient_offerings`;
      const byId = new Map(rows.map((row) => [row.id, row.per_unit]));
      return Object.fromEntries(
        [...want].map(([name, { sold }]) => [name, byId.get(sold.id) ?? null]),
      );
    }

    const wanted = () =>
      Object.fromEntries([...want].map(([name, { perUnit }]) => [name, perUnit]));

    /** Runs the fill on every row, as the deploy did, and checks each. */
    async function fill(): Promise<void> {
      await runRepairMigrations({
        files: [SESSIONS_PER_UNIT],
        rewind: REWIND,
      });
      expect(await perUnits()).toEqual(wanted());
    }

    it('brings a package cut to 1 back where its sale is known', async () => {
      await sell('untouched pair', { ...pack, quantity: 2 }, { perUnit: 5, isPackage: true });
      const asItWas = await sell('cut, its item as it was', pack, { perUnit: 5, isPackage: true });
      await setSessions(asItWas, 1);
      const pair = await sell(
        'pair cut to 1',
        { ...pack, quantity: 2 },
        { perUnit: 5, isPackage: true },
      );
      await setSessions(pair, 1);
      const repriced = await sell('cut, its item repriced', pack, { perUnit: 5, isPackage: true });
      await setSessions(repriced, 1);
      await setItem(repriced, { price: 2500 });
      const changed = await sell('cut, its item now a product', pack, {
        perUnit: 2,
        isPackage: true,
      });
      await setSessions(changed, 1);
      await setItem(changed, { category: 'product', sessions: 1 });
      const whole = await sell('never cut, its item now one session', pack, {
        perUnit: 5,
        isPackage: true,
      });
      await setItem(whole, { sessions: 1 });
      const old = await sell('sold long ago, its item never written', pack, {
        perUnit: 5,
        isPackage: true,
      });
      await setSessions(old, 1);
      await longAgo(old);
      await operatorQuery`
        UPDATE app.offerings SET created_at = now() - interval '300 days',
          updated_at = now() - interval '300 days' WHERE public_id = ${old.offeringId}`;
      const oldWhole = await sell('sold long ago and whole, its item repriced', pack, {
        perUnit: null,
        isPackage: true,
      });
      await setItem(oldWhole, { price: 2500 });
      await longAgo(oldWhole);
      await drainAuditOutbox();
      await fill();
    });

    it('never makes a package of a single treatment', async () => {
      await sell('single', single, asSingle);
      await sell(
        'single, three of it',
        { ...single, quantity: 3 },
        { perUnit: 1, isPackage: true },
      );
      const grown = await sell('single, its item became a package', single, asSingle);
      await setItem(grown, { category: 'package', sessions: 6 });
      const extended = await sell('single, only its end date changed', single, asSingle);
      await flow.expect(200, 'its end date', 'PATCH', extended.path, { valid_until: '2099-01-01' });

      const swapped = await sell('package cut, then its line a single', pack, asSingle);
      await setSessions(swapped, 1);
      await setLine(swapped, { offering_id: await plainSingle() });
      const corrected = await sell(
        'two singles cut, then one',
        { ...single, quantity: 2 },
        asSingle,
      );
      await setSessions(corrected, 1);
      await setLine(corrected, { quantity: 1 });
      const raised = await sell('single raised, then set back', single, asSingle);
      await setSessions(raised, 3);
      await setSessions(raised, 1);
      const standing = await sell('single standing at 3', single, { perUnit: 1, isPackage: true });
      await setSessions(standing, 3);

      // The same four, their item changed since: nothing says any more what it sold
      const swappedChanged = await sell('as swapped, item changed', pack, unknown);
      await setSessions(swappedChanged, 1);
      const other = await plainSingle();
      await setLine(swappedChanged, { offering_id: other });
      await flow.expect(200, 'that item grows', 'PATCH', `/app/offerings/${other}`, {
        sessions: 6,
      });
      const correctedChanged = await sell(
        'as corrected, item changed',
        { ...single, quantity: 2 },
        unknown,
      );
      await setSessions(correctedChanged, 1);
      await setLine(correctedChanged, { quantity: 1 });
      await setItem(correctedChanged, { sessions: 6 });
      const raisedChanged = await sell('as raised, item changed', single, unknown);
      await setSessions(raisedChanged, 3);
      await setSessions(raisedChanged, 1);
      await setItem(raisedChanged, { sessions: 6 });
      const standingChanged = await sell('as standing, item changed', single, {
        perUnit: null,
        isPackage: true,
      });
      await setSessions(standingChanged, 3);
      await setItem(standingChanged, { sessions: 6 });

      await drainAuditOutbox();
      await fill();

      for (const sold of [standing, standingChanged]) {
        await setSessions(sold, 1);
        flow.expectValue('back at 1: a single treatment', '.data.is_package', false);
        await setSessions(sold, 3);
      }
    });

    it('hides what the records leave unclear', async () => {
      const lost = await sell('sold and cut long ago, its item repriced since', pack, unknown);
      await setSessions(lost, 1);
      await setItem(lost, { price: 2500 });
      await longAgo(lost);
      const grown = await sell('single long ago, its item grew unseen', single, unknown);
      await setItem(grown, { category: 'package', sessions: 6 });
      await longAgo(grown);
      const oldRaised = await sell('at 3 long ago, its item one session', single, {
        perUnit: null,
        isPackage: true,
      });
      await setSessions(oldRaised, 3);
      await setItem(oldRaised, { price: 2500 });
      await longAgo(oldRaised);
      const unlogged = await sell('single, its item changed outside the log', single, asSingle);
      await operatorQuery`
        UPDATE app.offerings SET sessions = 6, category = 'package', updated_at = now()
        WHERE public_id = ${unlogged.offeringId}`;
      const contradicts = await sell('at 1 with no change on record', pack, unknown);
      await operatorQuery`
        UPDATE app.patient_offerings SET sessions_total = 1 WHERE public_id = ${contradicts.id}`;
      const byKey = await sell('set to 1 by an API key, item changed', single, unknown);
      await setSessions(byKey, 1);
      await operatorQuery`
        UPDATE audit.outbox SET actor_user_public_id = NULL, actor_api_key_public_id = 'key_test'
        WHERE metadata ->> 'patient_offering_public_id' = ${byKey.id}`;
      await setItem(byKey, { sessions: 6 });
      await drainAuditOutbox();
      await fill();
    });

    it('reads the changes still waiting in the audit outbox, and those that failed', async () => {
      const waiting = await sell('single, its item’s change waiting', single, asSingle);
      await setItem(waiting, { category: 'package', sessions: 6 });
      const failed = await sell('single, its item’s change failed', single, asSingle);
      await setItem(failed, { category: 'package', sessions: 6 });
      const cut = await sell('cut and its item changed, all waiting', pack, {
        perUnit: 2,
        isPackage: true,
      });
      await setSessions(cut, 1);
      await setItem(cut, { sessions: 1 });
      const corrected = await sell(
        'two singles cut, then one, waiting',
        { ...single, quantity: 2 },
        unknown,
      );
      await setSessions(corrected, 1);
      await setLine(corrected, { quantity: 1 });
      await setItem(corrected, { sessions: 6 });
      await operatorQuery`
        UPDATE audit.outbox SET status = 'FAILED'
        WHERE metadata ->> 'offering_public_id' = ${failed.offeringId}`;
      await fill();
      await drainAuditOutbox();
    });

    it('the list, its filter and every row agree; a re-run changes nothing', async () => {
      const bought = `/app/patients/${asha.file}/offerings?limit=100`;
      for (const isPackage of [true, false]) {
        await flow.expect(200, 'the list', 'GET', `${bought}&is_package=${isPackage}`);
        const listed = (flow.lastBody() as { data: { id: string; is_package: boolean }[] }).data;
        expect(listed.every((row) => row.is_package === isPackage)).toBe(true);
        expect(new Set(listed.map((row) => row.id))).toEqual(
          new Set(
            [...want.values()].flatMap((row) => (row.isPackage === isPackage ? row.sold.id : [])),
          ),
        );
      }
      await setSessions(want.get('untouched pair')!.sold, 1);
      await runRepairMigrations({ files: [SESSIONS_PER_UNIT] });
      expect(await perUnits(), 'what staff cut since stays what it was sold as').toEqual(wanted());
    });

    it('another quantity after the fill is never worse than before it, for every kind of row', async () => {
      await startClinic();
      const kinds: {
        name: string;
        item: { sessions: number };
        quantity: number;
        prepare?: (sold: Sold) => Promise<void>;
        free?: boolean;
        next: number;
        want: number;
      }[] = [];
      const product = { category: 'product', sessions: 1 };
      const cutAndChanged = (left: number) => async (sold: Sold) => {
        await setSessions(sold, left);
        await setItem(sold, product);
      };
      const old = async (sold: Sold) => {
        await setItem(sold, product);
        await longAgo(sold);
      };
      const cut = (left: number) => (sold: Sold) => setSessions(sold, left);
      const both = (
        name: string,
        item: { sessions: number },
        [one, two]: [
          Partial<(typeof kinds)[number]> & { want: number },
          Partial<(typeof kinds)[number]> & { want: number },
        ],
      ) =>
        kinds.push(
          { name: `${name}, one more`, item, quantity: 1, next: 2, ...one },
          { name: `${name}, one less`, item, quantity: 2, next: 1, ...two },
        );
      both('whole', pack, [{ want: 10 }, { want: 5 }]);
      both('whole, long ago, its item now a product', pack, [
        { want: 10, prepare: old },
        { want: 5, prepare: old },
      ]);
      both('two free sessions', pack, [
        { want: 14, free: true },
        { want: 7, free: true },
      ]);
      both('two free sessions, long ago', pack, [
        { want: 14, free: true, prepare: longAgo },
        { want: 7, free: true, prepare: longAgo },
      ]);
      both('cut, its item as it was', pack, [
        { want: 6, prepare: cut(1) },
        { want: 3, prepare: cut(8) },
      ]);
      both('cut, its item changed', pack, [
        { want: 8, prepare: cutAndChanged(4) },
        { want: 4, prepare: cutAndChanged(8) },
      ]);
      both('cut to 1, its item changed', pack, [
        { want: 3, prepare: cutAndChanged(1) },
        { want: 1, prepare: cutAndChanged(1) },
      ]);
      both('free sessions and cut', pack, [
        { want: 12, free: true, prepare: cut(6) },
        { want: 6, free: true, prepare: cut(12) },
      ]);
      both('free sessions and cut below the item', pack, [
        { want: 8, free: true, prepare: cut(3) },
        { want: 3, free: true, prepare: cut(8) },
      ]);
      both('a single raised', single, [
        { want: 4, prepare: cut(3) },
        { want: 3, prepare: cut(4) },
      ]);
      both('a single', single, [{ want: 2 }, { want: 1 }]);

      const sold: Sold[] = [];
      for (const kind of kinds) {
        const offeringId = await offering(kind.name, {
          sessions: kind.item.sessions,
          category: kind.item.sessions > 1 ? 'package' : 'treatment',
        });
        if (kind.free) {
          await flow.expect(200, 'an offer', 'POST', '/app/offers', {
            name: `Two free, ${kind.name}`,
            kind: 'extra',
            value: 2,
            offering_ids: [offeringId],
          });
        }
        const one = await soldOn(offeringId, kind.quantity);
        await kind.prepare?.(one);
        sold.push(one);
      }
      await drainAuditOutbox();
      await runRepairMigrations({ files: [SESSIONS_PER_UNIT], rewind: REWIND });

      for (const [index, kind] of kinds.entries()) {
        const { invoice, line, path } = sold[index]!;
        const items = [{ id: line, quantity: kind.next }];
        await flow.expect(200, kind.name, 'POST', `/app/invoices/${invoice}/preview`, { items });
        flow.expectValue(`${kind.name}: the preview`, '.data.items[0].sessions_total', kind.want);
        await flow.expect(200, kind.name, 'PATCH', `/app/invoices/${invoice}`, { items });
        await flow.expect(200, kind.name, 'GET', path);
        flow.expectValue(kind.name, '.data.sessions_total', kind.want);
      }
    });

    /** A treatment of one session, sold to nobody yet. */
    function plainSingle(): Promise<string> {
      people += 1;
      return offering(`Plain ${people}`, { sessions: 1, category: 'treatment' });
    }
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
        notice.startsWith(`LOG why it was left: ${sold.invoice} `)
          ? [notice.slice(`LOG why it was left: ${sold.invoice} ${sold.line} `.length)]
          : [],
      );

    /** Runs the repair — with what the API staged already in the log, unless `waiting`. */
    async function restore({ waiting = false } = {}): Promise<void> {
      if (!waiting) await drainAuditOutbox();
      left = await runRepairMigrations({ files: [RESTORE] });
    }

    async function itemChanged(offeringId: string, body: Record<string, unknown>): Promise<void> {
      await flow.expect(200, 'its item changes', 'PATCH', `/app/offerings/${offeringId}`, body);
    }

    async function billSaved(invoice: string, body: Record<string, unknown>): Promise<void> {
      await flow.expect(200, 'the bill is saved', 'PATCH', `/app/invoices/${invoice}`, body);
    }

    /** Changes a package as staff do. */
    async function packageChanged(sold: Erased, body: Record<string, unknown>): Promise<void> {
      const bought = `/app/patients/${sold.file}/offerings`;
      await flow.expect(200, 'their package', 'GET', bought);
      await flow.expect(200, 'it changes', 'PATCH', `${bought}/${flow.last('.data[0].id')}`, body);
    }

    async function soldLine(name: string, item: Record<string, unknown>, quantity = 1) {
      const offeringId = await offering(name, item);
      return soldOf(offeringId, quantity);
    }

    async function soldOf(offeringId: string, quantity = 1): Promise<Erased> {
      const { contact, file } = await patient('Nisha');
      const { id: invoice, line } = await bill(contact, offeringId, quantity);
      return { file, contact, invoice, line, offeringId };
    }

    /**
     * Sells `item` — to someone else too, whose package stays: what shows it sold sessions — runs
     * `between`, makes the item a product, and saves the bill as the old code did: package gone.
     */
    async function erased(
      name: string,
      options: {
        item?: Record<string, unknown>;
        quantity?: number;
        between?: (sold: Erased) => Promise<void>;
        category?: string;
        save?: (sold: Erased) => Record<string, unknown>;
        soldToOthers?: boolean;
      } = {},
    ): Promise<Erased> {
      const sold = await soldLine(name, { validity_days: 30, ...options.item }, options.quantity);
      if (options.soldToOthers !== false) await bill(others, sold.offeringId);
      await options.between?.(sold);
      await itemChanged(sold.offeringId, { category: options.category ?? 'product' });
      await erasePackageOfLine(sold.line);
      await billSaved(sold.invoice, options.save?.(sold) ?? { overall_discount: 100 });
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

    /** Whether the deploy log names the bill as one that got its package back. */
    const namedRestored = (sold: Erased): boolean =>
      left.includes(`NOTICE package restored: ${sold.invoice} ${sold.line}`);

    /** Not restored, and listed for exactly this. */
    async function expectListed(sold: Erased, why: string): Promise<void> {
      expect.soft(await packageOf(sold), `${why}: no package`).toBe('');
      expect.soft(reasons(sold), why).toEqual([why]);
      expect.soft(namedRestored(sold), `${why}: not named as restored`).toBe(false);
    }

    /** Neither restored nor listed. */
    async function expectIgnored(sold: Erased, label: string): Promise<void> {
      expect.soft(await packageOf(sold), `${label}: no package`).toBe('');
      expect.soft(reasons(sold), `${label}: not listed`).toEqual([]);
    }

    it('brings back what the records prove, on the patient’s page and on a deleted bill', async () => {
      await startClinic();
      const discount = await erased('Discounted');
      const consultation = await erased('Now a consultation', {
        category: 'consultation',
        quantity: 2,
        item: { validity_days: 0 },
      });
      const next = await patient('Next');
      const moved = await erased('Moved', { save: () => ({ contact_id: next.contact }) });
      const deleted = await erased('Deleted bill');
      const reason = 'reason=duplicate';
      await flow.expect(204, 'delete it', 'DELETE', `/app/invoices/${deleted.invoice}?${reason}`);
      const repriced = await erased('Repriced', {
        between: (sold) => itemChanged(sold.offeringId, { price: 2100 }),
      });
      const grew = await erased('Two of it since', {
        between: ({ invoice, line }) => billSaved(invoice, { items: [{ id: line, quantity: 2 }] }),
      });
      const bigger = await offering('Bigger pack', { sessions: 8 });
      const swapped = await erased('Its item since', {
        between: async ({ invoice, line, offeringId }) => {
          await billSaved(invoice, { items: [{ id: line, offering_id: bigger, quantity: 1 }] });
          await billSaved(invoice, { items: [{ id: line, offering_id: offeringId, quantity: 1 }] });
        },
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

      for (const sold of [discount, moved, repriced, swapped, paid]) {
        expect.soft(await packageOf(sold)).toBe('5,0,5,30,30,live');
        expect.soft(reasons(sold)).toEqual([]);
      }
      for (const sold of [discount, moved, repriced, swapped, paid, grew, consultation, deleted]) {
        expect.soft(namedRestored(sold), 'its bill is named').toBe(true);
      }
      expect.soft(await packageOf(grew)).toBe('10,0,5,30,30,live');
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
      await startClinic();
      const doubts: [string, Erased][] = [
        [
          'its item changed category more than once',
          await erased('Twice', {
            between: (sold) => itemChanged(sold.offeringId, { category: 'treatment' }),
          }),
        ],
        [
          'its lines were changed after its item changed category',
          await erased('Lines sent', {
            save: ({ line }) => ({ items: [{ id: line, quantity: 2 }] }),
          }),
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
              const { id, line } = await bill(contact, await offering('Other pack'));
              await packageChanged(
                { file, contact, invoice: id, line, offeringId: '' },
                { sessions_total: 9 },
              );
            },
          }),
        ],
      ];
      const back = await erased('Back to a package');
      await itemChanged(back.offeringId, { category: 'package' });
      doubts.push(['its item sells sessions again', back]);
      const product = await erased('Always a product', {
        item: { category: 'product' },
        category: 'consultation',
      });
      const again = await offering('A package before this sale', { category: 'package' });
      await bill(others, again);
      await itemChanged(again, { category: 'product' });
      const asProduct = await soldOf(again);
      await itemChanged(again, { category: 'consultation' });
      await billSaved(asProduct.invoice, { overall_discount: 100 });
      const alone = await erased('Sold to nobody else', { soldToOthers: false });
      for (const sold of [product, asProduct, alone]) {
        doubts.push(['nothing shows its item sold sessions before its category changed', sold]);
      }
      const put = await soldLine('Sold as another package', { sessions: 8 });
      const became = await offering('Put on the line as a product');
      await bill(others, became);
      await itemChanged(became, { category: 'product' });
      await billSaved(put.invoice, {
        items: [{ id: put.line, offering_id: became, quantity: 1 }],
      });
      await billSaved(put.invoice, { overall_discount: 100 });
      doubts.push(['its lines were changed after its item changed category', put]);
      const unlogged = await erased('Changed outside the log');
      await operatorQuery`
        UPDATE app.offerings SET updated_at = clock_timestamp() WHERE public_id = ${unlogged.offeringId}`;
      doubts.push(['its item was changed in a way the audit log does not show', unlogged]);
      const old = await erased('Before the audit log');
      await operatorQuery`
        UPDATE app.invoice_items SET created_at = now() - interval '200 days'
        WHERE public_id = ${old.line}`;
      doubts.push(['the audit log does not reach back to its sale', old]);

      await restore();

      for (const [why, sold] of doubts) await expectListed(sold, why);
    });

    it('lists a package that may have been made good, or whose erasing save is not on record', async () => {
      await startClinic();
      const replaced = await erased('Replaced by another pack');
      await bill(replaced.contact, await offering('The other pack', { sessions: 6 }));
      const creamed = await erased('Bought a cream since');
      await bill(creamed.contact, await offering('A cream', { category: 'product', sessions: 1 }));
      const unsaved = await erased('Its save lost');
      const alone = await erased('Its save lost, sold to nobody else', { soldToOthers: false });
      const back = await erased('Its save lost, a package again');
      await itemChanged(back.offeringId, { category: 'package' });
      await operatorQuery`
        DELETE FROM audit.outbox WHERE action = 'app.invoice.update'
          AND metadata ->> 'invoice_public_id' = ANY(${[unsaved.invoice, alone.invoice, back.invoice]})`;

      // A session done since on the file the person had then, deleted for a new one
      const refiled = await erased('Done on a deleted file');
      await flow.expect(200, 'done', 'POST', `/app/patients/${refiled.file}/treatments`, {
        name: 'Session',
      });
      await operatorQuery`
        UPDATE app.patient_treatments
        SET offering_id = (SELECT id FROM app.offerings WHERE public_id = ${refiled.offeringId})
        WHERE public_id = ${flow.last('.data.id')}`;
      const moved = await erased('On a new file');
      for (const sold of [refiled, moved]) {
        const old = `/app/patients/${sold.file}?reason=mistake`;
        await flow.expect(204, 'its file goes', 'DELETE', old);
        await flow.expect(200, 'a new one', 'POST', '/app/patients', {
          contact_id: sold.contact,
          home_branch_id: branch,
        });
        sold.file = flow.last('.data.id');
      }

      await restore();

      await expectListed(replaced, 'the patient bought sessions of another item since');
      expect.soft(await packageOf(creamed), 'a cream replaces nothing').toBe('5,0,5,30,30,live');
      const lost = 'no save on record explains its missing package';
      await expectListed(unsaved, lost);
      await expectListed(alone, lost);
      await expectListed(back, 'its item sells sessions again');
      await expectListed(refiled, 'the patient had it done since, on no package');
      expect.soft(await packageOf(moved)).toBe('5,0,5,30,30,live');
      await flow.expect(200, 'the new file', 'GET', `/app/patients/${moved.file}/offerings`);
      flow.expectValue('holds it', '[.data[].sessions_left] | map(tostring) | join(",")', '5');
    });

    it('neither restores nor lists a line that never had a package', async () => {
      const product = { category: 'product' };
      const cream = await soldLine('Cream', product);
      await itemChanged(cream.offeringId, { price: 1900 });
      await billSaved(cream.invoice, { overall_discount: 100 });
      const became = await soldLine('Became a package', product);
      await itemChanged(became.offeringId, { category: 'package' });
      await billSaved(became.invoice, { overall_discount: 100 });
      const unsaved = await soldLine('Bill not changed since', product);
      await itemChanged(unsaved.offeringId, { category: 'consultation' });
      await billSaved(unsaved.invoice, { remark: 'Call first' });
      const visit = await erased('A consultation bill', {
        item: { category: 'package', sessions: 3 },
      });
      await operatorQuery`
        UPDATE app.invoices SET type = 'consultation' WHERE public_id = ${visit.invoice}`;
      const treated = await soldLine('Still a package', {});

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
        between: (sold) => packageChanged(sold, { sessions_total: 3 }),
      });
      const offerDoubt = 'an extra-sessions offer may have applied';
      const free = await offering('With free sessions', { validity_days: 30 });
      await flow.expect(200, 'an offer', 'POST', '/app/offers', {
        name: `Two free ${S}`,
        kind: 'extra',
        value: 2,
        offering_ids: [free],
      });
      const offer = `/app/offers/${flow.last('.data.id')}`;
      const nisha = await patient('Nisha');
      const billed = await bill(nisha.contact, free);
      // Since it-23 bug 182 a running extra-sessions offer blocks this change (409
      // offering_in_extra_offer); the data this repair reads was made before that, so the offer is
      // paused first — the repair asks only whether such an offer named the item.
      await flow.expect(200, 'the offer pauses', 'PATCH', offer, { is_active: false });
      await itemChanged(free, { category: 'product' });
      await erasePackageOfLine(billed.line);
      await billSaved(billed.id, { overall_discount: 100 });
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
        between: async () => {
          const other = await offering('Named by the offer instead');
          await flow.expect(200, 'it names another', 'PATCH', offer, { offering_ids: [other] });
        },
      });
      const handDate = await erased('End date by hand', {
        between: (sold) => packageChanged(sold, { valid_until: '2099-01-01' }),
      });
      await restore();
      await expectListed(reworked, offerDoubt);
      expect(await packageOf(handDate)).toBe('5,0,5,no end,-,live');
    });

    it('reads the changes still waiting in the audit outbox, and those that failed', async () => {
      await startClinic();
      const proven = await erased('All waiting');
      const twice = await erased('Changed twice, waiting');
      await itemChanged(twice.offeringId, { category: 'consultation' });
      const resized = await erased('Sessions changed, failed');
      await itemChanged(resized.offeringId, { sessions: 9 });
      const lines = await erased('Lines changed, failed');
      await billSaved(lines.invoice, { items: [{ id: lines.line, quantity: 2 }] });
      await operatorQuery`
        UPDATE audit.outbox SET status = 'FAILED'
        WHERE status = 'PENDING' AND (metadata ->> 'offering_public_id' = ${resized.offeringId}
          OR metadata ->> 'invoice_public_id' = ${lines.invoice})`;
      await restore({ waiting: true });
      expect.soft(await packageOf(proven)).toBe('5,0,5,30,30,live');
      await expectListed(twice, 'its item changed category more than once');
      await expectListed(resized, "its item's sessions changed since the sale");
      await expectListed(lines, 'its lines were changed after its item changed category');
    });

    it('names only the bill and the line in the public deploy log, never why', async () => {
      const doubtful = await erased('Private reason', { save: () => ({ overall_discount: 100 }) });
      await itemChanged(doubtful.offeringId, { sessions: 9 });
      await restore();
      expect(reasons(doubtful)).toHaveLength(1);
      const printed = left.filter((line) => line.startsWith('NOTICE '));
      expect(printed).toContain(`NOTICE left for a person: ${doubtful.invoice} ${doubtful.line}`);
      for (const line of printed) {
        expect(line).toMatch(
          /^NOTICE (left for a person|package restored): invc_[a-z0-9]{21} iitm_[a-z0-9]{21}$/,
        );
      }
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
      expect(left.join('\n'), 'public ids only').not.toMatch(/Nisha|Next|Others|Om\b|\+91/);
    });
  });
});
