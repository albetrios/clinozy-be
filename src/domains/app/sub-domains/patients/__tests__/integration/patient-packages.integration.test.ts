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
import { erasePackageOfLine } from '@/domains/app/__tests__/factories/app-repair.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * A package is what was sold with more than one session (iteration
 * fix-bill-save-and-contact-form-2026-12-29-fdxv, bug 13): one cut down to 1 session stays a package
 * in the list, its filter, the read, the change's answer and the renewal idea; a single treatment
 * never becomes one because its item or its bill changed.
 */
describe('A package stays a package — integration (PK4, A-4 – A-6)', () => {
  const S = String(Date.now());
  const digits = `8${S.slice(-7)}`;
  const PACKAGE =
    '[.data.sessions_total, .data.is_package, .data.status] | map(tostring) | join(",")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branch = '';
  let people = 0;

  async function patient(firstName: string): Promise<{ contact: string; bought: string }> {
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
    return { contact, bought: `/app/patients/${flow.last('.data.id')}/offerings` };
  }

  async function offering(name: string, sessions: number): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category: sessions > 1 ? 'package' : 'treatment',
      price: 1000 * sessions,
      sessions,
      gst_percent: 0,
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

  /** The one offering a patient bought. */
  async function boughtId(bought: string): Promise<string> {
    await flow.expect(200, 'what they bought', 'GET', bought);
    return flow.last('.data[0].id');
  }

  /** The list, the read and both filters say the same of a patient's one bought offering. */
  async function expectPackage(label: string, bought: string, want: string): Promise<void> {
    const id = await boughtId(bought);
    const isPackage = want.split(',')[1] === 'true';
    flow.expectValue(
      `${label}: the list`,
      '[.data[0].sessions_total, .data[0].is_package, .data[0].status] | map(tostring) | join(",")',
      want,
    );
    await flow.expect(200, `${label}: read`, 'GET', `${bought}/${id}`);
    flow.expectValue(`${label}: the read`, PACKAGE, want);
    await flow.expect(200, `${label}: packages`, 'GET', `${bought}?is_package=true`);
    flow.expectValue(`${label}: is_package=true`, '.data | length', isPackage ? 1 : 0);
    await flow.expect(200, `${label}: the others`, 'GET', `${bought}?is_package=false`);
    flow.expectValue(`${label}: is_package=false`, '.data | length', isPackage ? 0 : 1);
  }

  async function setSessions(bought: string, sessions: number, want: string): Promise<void> {
    await flow.expect(200, `${sessions} sessions`, 'PATCH', `${bought}/${await boughtId(bought)}`, {
      sessions_total: sessions,
    });
    flow.expectValue(`the answer to ${sessions} sessions`, PACKAGE, want);
  }

  /** The offerings the renewal idea names for a patient. */
  async function expectRenewal(bought: string, want: string): Promise<void> {
    await flow.expect(200, 'the ideas', 'GET', bought.replace(/offerings$/, 'offering-ideas'));
    flow.expectValue(
      'the renewal idea',
      '[.data[] | select(.source == "renew") | .offering_id] | join(",")',
      want,
    );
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

  it('A-4: a package of 4 cut to 1 stays a package, can be used, then reads used up', async () => {
    const asha = await patient('Asha');
    const pack = await offering('Peel pack', 4);
    const { id, line } = await bill(asha.contact, pack);
    await expectPackage('as sold', asha.bought, '4,true,active');
    await expectRenewal(asha.bought, '');
    await setSessions(asha.bought, 1, '1,true,active');
    await expectPackage('cut to 1', asha.bought, '1,true,active');
    await expectRenewal(asha.bought, pack);
    await flow.expect(200, 'a discount', 'PATCH', `/app/invoices/${id}`, { overall_discount: 100 });
    await expectPackage('after a discount', asha.bought, '1,true,active');
    await flow.expect(200, 'the price list', 'PATCH', `/app/offerings/${pack}`, {
      category: 'product',
      sessions: 1,
    });
    await flow.expect(200, 'its line sent as it is', 'PATCH', `/app/invoices/${id}`, {
      items: [{ id: line, offering_id: pack, quantity: 1 }],
    });
    await expectPackage('after its item changed', asha.bought, '1,true,active');
    await flow.expect(
      200,
      'its last session',
      'POST',
      asha.bought.replace(/offerings$/, 'treatments'),
      { name: 'Peel', patient_offering_id: await boughtId(asha.bought) },
    );
    await expectPackage('used', asha.bought, '1,true,used_up');
  });

  it('A-4: two units cut stay a package, down to one unit with 1 session too', async () => {
    const asha = await patient('Asha');
    const { id, line } = await bill(asha.contact, await offering('Pair pack', 5), 2);
    await setSessions(asha.bought, 1, '1,true,active');
    await setSessions(asha.bought, 6, '6,true,active');
    await flow.expect(200, 'one unit', 'PATCH', `/app/invoices/${id}`, {
      items: [{ id: line, quantity: 1 }],
    });
    await expectPackage('one unit', asha.bought, '1,true,active');
  });

  it('A-4: three single treatments bought at once and cut to 1 stay a package', async () => {
    const asha = await patient('Asha');
    await bill(asha.contact, await offering('Three peels', 1), 3);
    await expectPackage('as sold', asha.bought, '3,true,active');
    await setSessions(asha.bought, 1, '1,true,active');
    await expectPackage('cut to 1', asha.bought, '1,true,active');
  });

  it('A-4: a package cut to 1 stays a package on the next file, and its session numbers stay apart', async () => {
    const asha = await patient('Asha');
    const pack = await offering('Followed pack', 4);
    await bill(asha.contact, pack);
    const id = await boughtId(asha.bought);
    const treatments = asha.bought.replace(/offerings$/, 'treatments');
    const session = async (path: string): Promise<number> => {
      const body = { name: 'Peel', patient_offering_id: id };
      await flow.expect(200, 'a session', 'POST', path, body);
      return Number(flow.last('.data.session_number'));
    };
    expect(await session(treatments)).toBe(1);
    const first = flow.last('.data.id');
    expect(await session(treatments)).toBe(2);
    await flow.expect(200, 'undo the first', 'POST', `${treatments}/${first}/reverse`, {
      reason: 'Wrong day',
    });
    await setSessions(asha.bought, 1, '1,true,used_up');
    await setSessions(asha.bought, 2, '2,true,active');

    const file = asha.bought.split('/').at(-2);
    await flow.expect(204, 'the file goes', 'DELETE', `/app/patients/${file}?reason=mistake`);
    await flow.expect(200, 'the next one', 'POST', '/app/patients', {
      contact_id: asha.contact,
      home_branch_id: branch,
    });
    const next = `/app/patients/${flow.last('.data.id')}/offerings`;
    await expectPackage('followed', next, '2,true,active');
    await expectRenewal(next, pack);
    expect(await session(next.replace(/offerings$/, 'treatments')), 'the free number').toBe(1);
    await expectPackage('used up', next, '2,true,used_up');

    const bela = await patient('Bela');
    const cut = await bill(bela.contact, pack);
    await setSessions(bela.bought, 1, '1,true,active');
    const old = bela.bought.split('/').at(-2);
    await flow.expect(204, 'her file goes', 'DELETE', `/app/patients/${old}?reason=mistake`);
    await flow.expect(200, 'her next one', 'POST', '/app/patients', {
      contact_id: bela.contact,
      home_branch_id: branch,
    });
    const hers = `/app/patients/${flow.last('.data.id')}/offerings`;
    await expectPackage('cut and followed', hers, '1,true,active');
    await flow.expect(200, 'one more unit', 'PATCH', `/app/invoices/${cut.id}`, {
      items: [{ id: cut.line, quantity: 2 }],
    });
    await expectPackage('what a unit was sold with', hers, '5,true,active');
  });

  it('A-5: a single treatment is not a package, whatever its item or its quantity becomes', async () => {
    const bela = await patient('Bela');
    const peel = await offering('Peel', 1);
    const { id, line } = await bill(bela.contact, peel);
    await expectPackage('as sold', bela.bought, '1,false,active');
    await expectRenewal(bela.bought, '');
    await flow.expect(200, 'its item gets 6 sessions', 'PATCH', `/app/offerings/${peel}`, {
      category: 'package',
      sessions: 6,
    });
    await flow.expect(200, 'a discount', 'PATCH', `/app/invoices/${id}`, { overall_discount: 100 });
    await expectPackage('still single', bela.bought, '1,false,active');
    await flow.expect(200, 'two of it', 'PATCH', `/app/invoices/${id}`, {
      items: [{ id: line, quantity: 2 }],
    });
    await expectPackage('two sold at once', bela.bought, '2,true,active');
    await flow.expect(200, 'one again', 'PATCH', `/app/invoices/${id}`, {
      items: [{ id: line, quantity: 1 }],
    });
    await expectPackage('single again', bela.bought, '1,false,active');
  });

  it('A-5: a line changed to another item is what that item sells', async () => {
    const bela = await patient('Bela');
    const [single, pack] = [await offering('Swap single', 1), await offering('Swap pack', 4)];
    const { id, line } = await bill(bela.contact, pack);
    const swap = (offeringId: string) =>
      flow.expect(200, 'another item', 'PATCH', `/app/invoices/${id}`, {
        items: [{ id: line, offering_id: offeringId, quantity: 1 }],
      });
    await swap(single);
    await expectPackage('now a single', bela.bought, '1,false,active');
    await swap(pack);
    await expectPackage('a package again', bela.bought, '4,true,active');
  });

  it('A-6: a discount and a cut to 1 at once: the discount and the package both stay', async () => {
    const pack = await offering('Raced pack', 4);
    for (let round = 0; round < 4; round += 1) {
      const asha = await patient('Asha');
      const { id } = await bill(asha.contact, pack);
      const bought = await boughtId(asha.bought);
      const answers = await Promise.all([
        new AppFlow(app, fixture).call('PATCH', `/app/invoices/${id}`, { overall_discount: 100 }),
        new AppFlow(app, fixture).call('PATCH', `${asha.bought}/${bought}`, { sessions_total: 1 }),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      await expectPackage('cut to 1', asha.bought, '1,true,active');
      await flow.expect(200, 'the bill', 'GET', `/app/invoices/${id}`);
      flow.expectValue('its discount', '.data.overall_discount', 100);
    }
  });

  it('a write of the previous release, which knows no such column, is right too', async () => {
    const asha = await patient('Asha');
    const { line } = await bill(asha.contact, await offering('Old release pack', 5), 2);
    const single = await offering('Old release single', 1);
    const [sold] = await operatorQuery<{ organization_id: number; patient_id: number }[]>`
      SELECT organization_id::int, patient_id::int FROM app.patient_offerings
      WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${line})`;
    await erasePackageOfLine(line);
    await operatorQuery`
      INSERT INTO app.patient_offerings
        (public_id, organization_id, patient_id, offering_id, invoice_item_id, sessions_total)
      SELECT ${generatePublicId('patientOffering')}, ${sold!.organization_id}, ${sold!.patient_id},
        offering_id, id, 10
      FROM app.invoice_items WHERE public_id = ${line}`;
    const perUnit = async (): Promise<number | undefined> => {
      const [row] = await operatorQuery<{ per_unit: number }[]>`
        SELECT o.sessions_per_unit AS per_unit FROM app.patient_offerings o
          JOIN app.invoice_items i ON i.id = o.invoice_item_id WHERE i.public_id = ${line}`;
      return row?.per_unit;
    };
    expect(await perUnit(), 'ten sessions over two units').toBe(5);
    // A discount of the previous release writes the same offering again, after a cut to 1
    await operatorQuery`
      UPDATE app.patient_offerings SET sessions_total = 1, offering_id = offering_id
      WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${line})`;
    expect(await perUnit(), 'the sale is not rewritten').toBe(5);
    await operatorQuery`
      UPDATE app.patient_offerings SET sessions_total = 2,
        offering_id = (SELECT id FROM app.offerings WHERE public_id = ${single})
      WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${line})`;
    expect(await perUnit(), 'another item: what it sells').toBe(1);
  });

  it("bug 130: a sold package keeps its bill line's name and sessions after the price list changes", async () => {
    const asha = await patient('Asha');
    const pack = await offering('Hair pack of 4', 4);
    const { id } = await bill(asha.contact, pack);
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${id}`);
    const lineName = flow.last('.data.items[0].name');
    expect(lineName, 'the line is sold as the price list named it').toBe(`Hair pack of 4 ${S}`);
    await flow.expect(200, 'the price list renamed', 'PATCH', `/app/offerings/${pack}`, {
      name: `Hair pack of 6 ${S}`,
      sessions: 6,
      price: 6000,
    });
    const SOLD = '[.offering_name, .sessions_total, .sessions_left] | map(tostring) | join(",")';
    const want = `${lineName},4,4`;
    await flow.expect(200, 'what she bought', 'GET', asha.bought);
    flow.expectValue('the list', `.data[0] | ${SOLD}`, want);
    await flow.expect(200, 'her packages', 'GET', `${asha.bought}?is_package=true`);
    flow.expectValue('the Packages read', `.data[0] | ${SOLD}`, want);
    const bought = flow.last('.data[0].id');
    await flow.expect(200, 'by item', 'GET', `${asha.bought}?offering_id=${pack}&status=active`);
    flow.expectValue('the filters still find it', `.data[0] | ${SOLD}`, want);
    await flow.expect(200, 'the read', 'GET', `${asha.bought}/${bought}`);
    flow.expectValue('the single read', `.data | ${SOLD}`, want);
    await flow.expect(200, 'a date', 'PATCH', `${asha.bought}/${bought}`, {
      valid_until: '2099-01-01',
    });
    flow.expectValue("the change's answer", `.data | ${SOLD}`, want);

    const bela = await patient('Bela');
    await bill(bela.contact, pack);
    await flow.expect(200, 'her packages', 'GET', `${bela.bought}?is_package=true`);
    flow.expectValue('a new sale', `.data[0] | ${SOLD}`, `Hair pack of 6 ${S},6,6`);
  });

  it("bug 130: an invoiced plan row reads its bill line's name; one not yet billed, today's", async () => {
    const asha = await patient('Asha');
    const plan = asha.bought.replace(/offerings$/, 'offering-suggestions');
    const pack = await offering('Plan pack of 4', 4);
    const other = await offering('Plan facial', 1);
    await flow.expect(200, 'plan the pack', 'POST', plan, { offering_id: pack });
    const billed = flow.last('.data.id');
    await flow.expect(200, 'plan the facial', 'POST', plan, { offering_id: other });
    const open = flow.last('.data.id');
    const { id } = await bill(asha.contact, pack);
    flow.expectValue(
      'the bill bills the plan row',
      '.data.items[0].patient_offering_suggestion_id',
      billed,
    );
    await flow.expect(200, 'the bill', 'GET', `/app/invoices/${id}`);
    const lineName = flow.last('.data.items[0].name');
    await flow.expect(200, 'the pack renamed', 'PATCH', `/app/offerings/${pack}`, {
      name: `Plan pack of 6 ${S}`,
      sessions: 6,
      price: 6000,
    });
    await flow.expect(200, 'the facial renamed', 'PATCH', `/app/offerings/${other}`, {
      name: `Plan facial renamed ${S}`,
    });
    await flow.expect(200, 'the plan', 'GET', plan);
    flow.expectValue(
      'the invoiced row reads as sold',
      `.data[] | select(.id == "${billed}") | .offering_name`,
      lineName,
    );
    flow.expectValue(
      'the open row offers the price list as it is',
      `.data[] | select(.id == "${open}") | .offering_name`,
      `Plan facial renamed ${S}`,
    );
    await flow.expect(200, 'the invoiced row', 'GET', `${plan}/${billed}`);
    flow.expectValue('the single read', '.data.offering_name', lineName);
  });

  it("bug 130: a package written before the change reads its line's name, no migration", async () => {
    const asha = await patient('Asha');
    const pack = await offering('Legacy pack', 3);
    const { line } = await bill(asha.contact, pack);
    const [sold] = await operatorQuery<{ organization_id: number; patient_id: number }[]>`
      SELECT organization_id::int, patient_id::int FROM app.patient_offerings
      WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${line})`;
    await erasePackageOfLine(line);
    // The row as an earlier release wrote it, then the price list renamed in the database
    await operatorQuery`
      INSERT INTO app.patient_offerings
        (public_id, organization_id, patient_id, offering_id, invoice_item_id, sessions_total)
      SELECT ${generatePublicId('patientOffering')}, ${sold!.organization_id}, ${sold!.patient_id},
        offering_id, id, 3
      FROM app.invoice_items WHERE public_id = ${line}`;
    await operatorQuery`
      UPDATE app.offerings SET name = ${`Legacy pack renamed ${S}`} WHERE public_id = ${pack}`;
    await flow.expect(200, 'what she bought', 'GET', asha.bought);
    flow.expectValue('the sold name', '.data[0].offering_name', `Legacy pack ${S}`);
  });

  it('the previous release cannot erase a package whose line stays; this one still removes it', async () => {
    const asha = await patient('Asha');
    const pack = await offering('Guarded pack', 6);
    const { id, line } = await bill(asha.contact, pack);
    const eraseAsBefore = () => operatorQuery`
      DELETE FROM app.patient_offerings
      WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${line})`;
    await eraseAsBefore();
    await expectPackage('kept', asha.bought, '6,true,active');

    await flow.expect(200, 'a product', 'POST', '/app/offerings', {
      name: `Guarded product ${S}`,
      category: 'product',
      price: 500,
    });
    const product = flow.last('.data.id');
    await flow.expect(200, 'the line sells a product now', 'PATCH', `/app/invoices/${id}`, {
      items: [{ id: line, offering_id: product, quantity: 1 }],
    });
    await flow.expect(200, 'what they bought', 'GET', asha.bought);
    flow.expectValue('the package went with its item', '.data | length', 0);
    await flow.expect(200, 'a package again', 'PATCH', `/app/invoices/${id}`, {
      items: [{ offering_id: pack, quantity: 1 }],
    });
    await expectPackage('its new line', asha.bought, '6,true,active');
    await flow.expect(200, 'that line taken off', 'PATCH', `/app/invoices/${id}`, {
      items: [{ offering_id: product, quantity: 1 }],
    });
    await flow.expect(200, 'what they bought', 'GET', asha.bought);
    flow.expectValue('the package went with its line', '.data | length', 0);
  });
});
