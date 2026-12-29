import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  getOperatorPool,
  operatorQuery,
  waitForLockWait,
} from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** One write of a race: its method, path and body. */
interface RaceWrite {
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
}

/**
 * What a bill sold stays sold (iteration fix-bill-save-and-contact-form-2026-12-29-fdxv, bug 12): a
 * line that stays on a bill keeps the sessions it sold whatever its item is in today's price list,
 * and saves made at the same instant lose neither the package nor its sessions.
 */
describe('Bills keep the package they sold — integration (PK4, B12, B14, A-1 – A-3, A-6, A-14, A-15)', () => {
  const S = String(Date.now());
  const digits = `7${S.slice(-7)}`;
  const REASON = '.error.reason';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let people = 0;

  /** A contact with a patient file. */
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

  /** An offering of this run — a 6-session package unless the body says otherwise. */
  async function offering(name: string, body: Record<string, unknown> = {}): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category: 'package',
      price: 6000,
      sessions: 6,
      gst_percent: 0,
      ...body,
    });
    return flow.last('.data.id');
  }

  async function change(offeringId: string, body: Record<string, unknown>): Promise<void> {
    await flow.expect(200, 'the price list changes', 'PATCH', `/app/offerings/${offeringId}`, body);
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

  async function save(label: string, invoice: string, body: Record<string, unknown>) {
    await flow.expect(200, label, 'PATCH', `/app/invoices/${invoice}`, body);
  }

  /** What a patient holds: each bought offering's `total/used`. */
  async function expectHolds(label: string, file: string, want: string): Promise<void> {
    await flow.expect(200, label, 'GET', `/app/patients/${file}/offerings`);
    flow.expectValue(
      label,
      '[.data[] | [.sessions_total, .sessions_used] | map(tostring) | join("/")] | join(",")',
      want,
    );
  }

  /** The id of the one offering a patient bought. */
  async function boughtId(file: string): Promise<string> {
    await flow.expect(200, 'what they bought', 'GET', `/app/patients/${file}/offerings`);
    return flow.last('.data[0].id');
  }

  /** Sends the writes at once, each on its own flow; answers the statuses in order. */
  async function atOnce(writes: readonly RaceWrite[]): Promise<number[]> {
    const answers = await Promise.all(
      writes.map((write) =>
        new AppFlow(app, fixture).as('owner').call(write.method, write.path, write.body),
      ),
    );
    return answers.map((answer) => answer.status);
  }

  /**
   * Holds a bought offering's row, sends each write a moment after the one before so they queue on it
   * in that order, then lets go: both have read before either has written.
   */
  async function queuedOn(bought: string, writes: readonly RaceWrite[]): Promise<number[]> {
    const holder = await getOperatorPool().connect();
    const answers: Promise<number[]>[] = [];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM app.patient_offerings WHERE public_id = $1 FOR UPDATE', [
        bought,
      ]);
      for (const [index, write] of writes.entries()) {
        answers.push(atOnce([write]));
        if (index === 0) {
          await waitForLockWait({
            tableName: 'patient_offerings',
            failureMessage: 'the first write never waited for the package',
          });
        } else {
          await new Promise((done) => setTimeout(done, 250));
        }
      }
      await holder.query('COMMIT');
    } finally {
      holder.release();
    }
    return (await Promise.all(answers)).flat();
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

  for (const category of ['product', 'consultation'] as const) {
    it(`A-1: an unused package whose item became a ${category} keeps its 6 sessions on every kind of save`, async () => {
      const asha = await patient('Asha');
      const bela = await patient('Bela');
      const pack = await offering(`Glow ${category}`);
      const { id, line } = await bill(asha.contact, pack);
      const before = await boughtId(asha.file);
      await change(pack, { category });

      const kept = { id: line, offering_id: pack, quantity: 1 };
      await flow.expect(200, 'preview the discount', 'POST', `/app/invoices/${id}/preview`, {
        overall_discount: 500,
        items: [kept],
      });
      flow.expectValue('the preview still sells 6', '.data.items[0].sessions_total', 6);
      await expectHolds('a preview writes nothing', asha.file, '6/0');

      await save('₹500 off', id, { overall_discount: 500 });
      await expectHolds('after the discount', asha.file, '6/0');
      await save('₹600 off, its lines sent', id, { overall_discount: 600, items: [kept] });
      await expectHolds('after the discount with its lines', asha.file, '6/0');
      await save('another date', id, { invoice_date: calendarDay(fixture, -1) });
      await expectHolds('after the date', asha.file, '6/0');
      await save('the team', id, { member_ids: [fixture.members.doctor.membershipPublicId] });
      await expectHolds('after the team', asha.file, '6/0');
      expect(await boughtId(asha.file), 'the same package all along').toBe(before);
      await save('the contact', id, { contact_id: bela.contact });
      await expectHolds('it left Asha', asha.file, '');
      await expectHolds('and is with Bela', bela.file, '6/0');
      expect(await boughtId(bela.file), 'the same package moved').toBe(before);
    });
  }

  it('A-2: a deleted item keeps its sessions; quantity, removal and a used package work as before', async () => {
    const asha = await patient('Asha');
    const gone = await offering('Gone');
    const first = await bill(asha.contact, gone);
    await change(gone, { category: 'product' });
    await flow.expect(204, 'its item goes', 'DELETE', `/app/offerings/${gone}?reason=mistake`);
    await save('₹500 off', first.id, { overall_discount: 500 });
    await expectHolds('6 kept', asha.file, '6/0');
    await save('two of it', first.id, {
      items: [{ id: first.line, offering_id: gone, quantity: 2 }],
    });
    await expectHolds('6 more', asha.file, '12/0');
    await save('one again', first.id, {
      items: [{ id: first.line, offering_id: gone, quantity: 1 }],
    });
    await expectHolds('6 less', asha.file, '6/0');

    const peel = await offering('Peel', { category: 'treatment', sessions: 1, price: 1000 });
    await save('the line goes, a peel comes', first.id, {
      overall_discount: 0,
      items: [{ offering_id: peel, quantity: 1 }],
    });
    await expectHolds('the unused package went with its line', asha.file, '1/0');

    const bela = await patient('Bela');
    const used = await offering('Used');
    const second = await bill(bela.contact, used);
    await flow.expect(200, 'a session', 'POST', `/app/patients/${bela.file}/treatments`, {
      name: 'Session',
      patient_offering_id: await boughtId(bela.file),
    });
    await change(used, { category: 'product' });
    await save('₹500 off', second.id, { overall_discount: 500 });
    await expectHolds('one of 6 used', bela.file, '6/1');
    for (const [label, items] of [
      ['remove it', [{ offering_id: peel, quantity: 1 }]],
      ['two of it', [{ id: second.line, quantity: 2 }]],
      ['another item', [{ id: second.line, offering_id: peel, quantity: 1 }]],
    ] as const) {
      await flow.expect(409, label, 'PATCH', `/app/invoices/${second.id}`, { items });
      flow.expectValue(`${label}: why`, REASON, 'offering_in_use');
    }
    await expectHolds('untouched', bela.file, '6/1');
  });

  it('A-3: a line that sold no sessions gets none when its item later becomes a package', async () => {
    const asha = await patient('Asha');
    const cream = await offering('Cream', { category: 'product', sessions: 1, price: 900 });
    const { id, line } = await bill(asha.contact, cream);
    await change(cream, { category: 'package', sessions: 6 });
    await save('₹100 off', id, { overall_discount: 100 });
    await expectHolds('none after a discount', asha.file, '');
    await save('two of it', id, { items: [{ id: line, offering_id: cream, quantity: 2 }] });
    await expectHolds('none after a quantity', asha.file, '');
    await save('and one more, as a new line', id, {
      items: [
        { id: line, quantity: 2 },
        { offering_id: cream, quantity: 1 },
      ],
    });
    await expectHolds('the new line sells today’s package', asha.file, '6/0');
  });

  it('A-14: another quantity moves the sessions one unit was sold with, in the preview too', async () => {
    const pack = await offering('Per unit');
    for (const { quantity, cut, next, want } of [
      { quantity: 1, cut: 1, next: 2, want: 7 },
      { quantity: 2, cut: 1, next: 3, want: 7 },
      { quantity: 1, cut: 3, next: 3, want: 15 },
      { quantity: 2, cut: 8, next: 1, want: 2 },
      { quantity: 2, cut: 7, next: 1, want: 1 },
    ]) {
      const label = `${6 * quantity} cut to ${cut}, ${quantity} → ${next}`;
      const asha = await patient('Asha');
      const { id, line } = await bill(asha.contact, pack, quantity);
      await flow.expect(
        200,
        label,
        'PATCH',
        `/app/patients/${asha.file}/offerings/${await boughtId(asha.file)}`,
        { sessions_total: cut },
      );
      const items = [{ id: line, offering_id: pack, quantity: next }];
      await flow.expect(200, label, 'POST', `/app/invoices/${id}/preview`, { items });
      flow.expectValue(`${label}: the preview`, '.data.items[0].sessions_total', want);
      await save(label, id, { items });
      await expectHolds(label, asha.file, `${want}/0`);
    }
  });

  it('A-14: a unit is not taken away when fewer sessions are left than it was sold with', async () => {
    const asha = await patient('Asha');
    const pack = await offering('Refunded');
    const { id, line } = await bill(asha.contact, pack, 2);
    const cut = async (sessions: number) => {
      const bought = `/app/patients/${asha.file}/offerings/${await boughtId(asha.file)}`;
      await flow.expect(200, `cut to ${sessions}`, 'PATCH', bought, { sessions_total: sessions });
    };
    const units = (quantity: number) => ({ items: [{ id: line, quantity }] });
    await cut(3);
    for (const [method, path] of [
      ['POST', `/app/invoices/${id}/preview`],
      ['PATCH', `/app/invoices/${id}`],
    ] as const) {
      await flow.expect(400, `${method}: one unit less`, method, path, units(1));
      flow.expectValue(
        `${method}: the line, why, and what to do`,
        '[.error.reason, .error.errors[0].field, .error.errors[0].message] | join(" | ")',
        `sessions_already_taken_off | items/0 | Refunded ${S}: sessions were already taken off this package. Correct its sessions in the patient file first, then change the quantity.`,
      );
    }
    await expectHolds('nothing saved', asha.file, '3/0');
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${id}`);
    flow.expectValue('still two units', '.data.items[0].quantity', 2);
    await save('a discount still saves', id, { overall_discount: 100, ...units(2) });
    await cut(6);
    await flow.expect(400, 'none left either', 'PATCH', `/app/invoices/${id}`, units(1));

    // Corrected, one unit goes and comes back: no session nobody paid for
    await cut(8);
    await save('one unit', id, units(1));
    await expectHolds('8 less 6', asha.file, '2/0');
    await save('two again', id, units(2));
    await expectHolds('8 again', asha.file, '8/0');
  });

  it('A-15: a bill deleted as a session of its package is spent: one is refused, always', async () => {
    const pack = await offering('Deleted');
    const asha = await patient('Asha');
    const race = async (order: 'spend' | 'delete' | 'together') => {
      const { id, line } = await bill(asha.contact, pack);
      const [row] = await operatorQuery<{ id: string }[]>`
        SELECT o.public_id AS id FROM app.patient_offerings o
          JOIN app.invoice_items i ON i.id = o.invoice_item_id WHERE i.public_id = ${line}`;
      const bought = row!.id;
      const spend: RaceWrite = {
        method: 'POST',
        path: `/app/patients/${asha.file}/treatments`,
        body: { name: 'Session', patient_offering_id: bought },
      };
      const remove: RaceWrite = { method: 'DELETE', path: `/app/invoices/${id}?reason=mistake` };
      const answers =
        order === 'together'
          ? await atOnce([spend, remove])
          : await queuedOn(bought, order === 'spend' ? [spend, remove] : [remove, spend]);
      const [spent, removed] = order === 'delete' ? [...answers].reverse() : answers;
      const [left] = await operatorQuery<{ used: number; deleted: boolean }[]>`
        SELECT sessions_used AS used, deleted_at IS NOT NULL AS deleted
        FROM app.patient_offerings WHERE public_id = ${bought}`;
      if (spent === 200) {
        expect([spent, removed, left], order).toEqual([200, 409, { used: 1, deleted: false }]);
      } else {
        expect([400, 409], order).toContain(spent);
        expect([removed, left], order).toEqual([204, { used: 0, deleted: true }]);
      }
      return spent;
    };
    expect(await race('spend'), 'the session came first').toBe(200);
    expect(await race('delete'), 'the delete came first').not.toBe(200);
    for (let round = 0; round < 16; round += 1) await race('together');
  });

  it('A-6: a discount and the item’s change to Product at once lose neither', async () => {
    const asha = await patient('Asha');
    for (let round = 1; round <= 4; round += 1) {
      const pack = await offering(`Raced ${round}`);
      const { id } = await bill(asha.contact, pack);
      expect(
        await atOnce([
          { method: 'PATCH', path: `/app/invoices/${id}`, body: { overall_discount: 100 } },
          { method: 'PATCH', path: `/app/offerings/${pack}`, body: { category: 'product' } },
        ]),
      ).toEqual([200, 200]);
      await expectHolds('every package kept', asha.file, Array(round).fill('6/0').join(','));
      await flow.expect(200, 'the bill', 'GET', `/app/invoices/${id}`);
      flow.expectValue('the discount kept', '.data.overall_discount', 100);
      await flow.expect(200, 'the item', 'GET', `/app/offerings/${pack}`);
      flow.expectValue('the category kept', '.data.category', 'product');
    }
  });

  it('A-6: a discount, or another quantity, and a package’s cut to 1 at once lose neither', async () => {
    const pack = await offering('Cut');
    const race = async (body: (line: string) => unknown, cutFirst: boolean, want: string) => {
      const asha = await patient('Asha');
      const { id, line } = await bill(asha.contact, pack);
      const bought = await boughtId(asha.file);
      const change: RaceWrite = { method: 'PATCH', path: `/app/invoices/${id}`, body: body(line) };
      const cut: RaceWrite = {
        method: 'PATCH',
        path: `/app/patients/${asha.file}/offerings/${bought}`,
        body: { sessions_total: 1 },
      };
      expect(await queuedOn(bought, cutFirst ? [cut, change] : [change, cut])).toEqual([200, 200]);
      await expectHolds('what is left', asha.file, want);
    };
    const discount = () => ({ overall_discount: 100 });
    await race(discount, true, '1/0');
    await race(discount, false, '1/0');
    const two = (line: string) => ({ items: [{ id: line, quantity: 2 }] });
    // Cut to 1, then one unit more of it: the unit adds the 6 it is sold with (BF17)
    await race(two, true, '7/0');
    // One unit more, then the cut: staff set 1
    await race(two, false, '1/0');
  });

  it('A-6: a session spent as its line is taken off is never lost', async () => {
    const asha = await patient('Asha');
    const { id } = await bill(asha.contact, await offering('Spent'));
    const peel = await offering('Swap', { category: 'treatment', sessions: 1, price: 1000 });
    const bought = await boughtId(asha.file);
    const answers = await queuedOn(bought, [
      {
        method: 'POST',
        path: `/app/patients/${asha.file}/treatments`,
        body: { name: 'Session', patient_offering_id: bought },
      },
      {
        method: 'PATCH',
        path: `/app/invoices/${id}`,
        body: { items: [{ offering_id: peel, quantity: 1 }] },
      },
    ]);
    expect(answers).toEqual([200, 409]);
    await expectHolds('the used package stays', asha.file, '6/1');
  });

  it('A-6: two discounts at once keep the package, and the bill adds up', async () => {
    const asha = await patient('Asha');
    const pack = await offering('Twice');
    const { id } = await bill(asha.contact, pack);
    await change(pack, { category: 'consultation' });
    const discount = (amount: number): RaceWrite => ({
      method: 'PATCH',
      path: `/app/invoices/${id}`,
      body: { overall_discount: amount },
    });
    expect(await atOnce([discount(100), discount(200)])).toEqual([200, 200]);
    await expectHolds('6 kept', asha.file, '6/0');
    const [row] = await operatorQuery<{ adds_up: boolean }[]>`
      SELECT total = 6000 - overall_discount AND overall_discount IN (100, 200) AS adds_up
      FROM app.invoices WHERE public_id = ${id}`;
    expect(row?.adds_up).toBe(true);
  });
});
