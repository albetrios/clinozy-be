import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorPool, operatorQuery } from '@/tests/helpers/operator-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** The migration that moved the count to one series per GSTIN (bug 73); its seed is re-run here. */
const SERIES_MIGRATION = 'migrations/20270101162614_invoice_number_series_per_gstin.sql';

/**
 * B11, D23: the statutory `invoice_number` runs one series per GSTIN and financial year
 * ("2026-27/0412") — branches sharing a GSTIN share one count, a branch without a GSTIN runs its
 * own, a clinic bill and a pharmacy sale take the same count (bug 73). Padded to four digits, never
 * cut: the 10,000th invoice of a series' year is "…/10000", not a copy of "…/1000" that would break
 * the unique number and stop the branch's billing.
 */
describe('Invoice numbering — integration (B11)', () => {
  const S = String(Date.now());
  const digits = `3${S.slice(-7)}`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let offering = '';
  let contact = '';
  let manufacturer = '';

  /** A branch of this run, with `gstNumber` when given; answers its public id. */
  async function newBranch(name: string, gstNumber?: string): Promise<string> {
    await flow.expect(200, `branch ${name}`, 'POST', '/app/branches', {
      name: `${name} ${S}`,
      address_line_one: '1 Station Road',
      area: name,
      city: 'Surat',
      postal_code: '395006',
      phone: '+919876543211',
      email: `${name.toLowerCase().replaceAll(' ', '-')}.${S}@fixture.example`,
      ...(gstNumber === undefined ? {} : { gst_number: gstNumber }),
    });
    return flow.last('.data.id');
  }

  /** Sets (or, with null, removes) a branch's GSTIN. */
  async function setGstNumber(branch: string, gstNumber: string | null): Promise<void> {
    await flow.expect(200, `GSTIN ${gstNumber}`, 'PATCH', `/app/branches/${branch}`, {
      gst_number: gstNumber,
    });
  }

  /** A branch's internal id. */
  async function branchIdOf(branch: string): Promise<number> {
    const [row] = await operatorQuery<{ id: string }[]>`
      SELECT id FROM app.branches WHERE public_id = ${branch}
    `;
    return Number(row?.id);
  }

  /** Sets a branch's per-branch counter — how every bill was counted before bug 73. */
  async function setBranchCounter(branch: string, financialYear: string, value: number) {
    await operatorQuery`
      INSERT INTO app.record_counters (organization_id, counter_key, last_value)
      VALUES (
        ${fixture.organization.id},
        ${`invoices:${await branchIdOf(branch)}:${financialYear}`},
        ${value}
      )
      ON CONFLICT (organization_id, counter_key) DO UPDATE SET last_value = excluded.last_value
    `;
  }

  /** Runs the migration's one-time seed of the GSTIN counters again (operator connection). */
  async function runMigrationSeed(): Promise<void> {
    const seed = readFileSync(SERIES_MIGRATION, 'utf8')
      .split('--> statement-breakpoint')
      .find((segment) => segment.includes('INSERT INTO app.record_counters AS counter'));
    expect(seed, 'the seed statement').toBeDefined();
    await getOperatorPool().query(seed ?? '');
  }

  /** Every number of the organization's bills, `<public id>=<number>` in id order. */
  async function everyNumber(): Promise<string> {
    const rows = await operatorQuery<{ public_id: string; invoice_number: string }[]>`
      SELECT public_id, invoice_number FROM app.invoices
      WHERE organization_id = ${fixture.organization.id} ORDER BY id
    `;
    return rows.map((row) => `${row.public_id}=${row.invoice_number}`).join(',');
  }

  /** A one-line bill at Vesu (or `branch`, dated `invoiceDate`); answers its number. */
  async function bill(
    label: string,
    options: { branch?: string; invoiceDate?: string } = {},
  ): Promise<string> {
    await flow.expect(200, label, 'POST', '/app/invoices', {
      branch_id: options.branch ?? vesu,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
      ...(options.invoiceDate === undefined ? {} : { invoice_date: options.invoiceDate }),
    });
    return flow.last('.data.invoice_number');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    vesu = fixture.branches.vesu;
    flow.as('owner');
    await flow.expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Consult ${S}`,
      price: 500,
    });
    offering = flow.last('.data.id');
    await flow.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Ravi',
      last_name: `n${S}`,
      phones: [{ phone: `+91${digits}01`, is_primary: true }],
    });
    contact = flow.last('.data.id');
    await flow.expect(200, 'their patient file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', { name: `Cipla ${S}` });
    manufacturer = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('pads to four digits and grows past 9999 without cutting the number', async () => {
    const first = await bill('the first bill of the year');
    const financialYear = flow.last('.data.financial_year');
    flow.expectEqual('padded to four digits', first, `${financialYear}/0001`);

    await operatorQuery`
      UPDATE app.record_counters SET last_value = 9999
      WHERE organization_id = ${fixture.organization.id}
        AND counter_key = ${`invoices:${fixture.branchIds.vesu}:${financialYear}`}
    `;
    flow.expectEqual('the 10,000th', await bill('the 10,000th bill'), `${financialYear}/10000`);
    flow.expectEqual('and the next', await bill('the 10,001st bill'), `${financialYear}/10001`);
  });

  it("restarts each branch's series on 1 April, the new financial year (D23)", async () => {
    flow.expectEqual(
      'the last day of a financial year',
      await bill('31 March at Vesu', { invoiceDate: '2025-03-31' }),
      '2024-25/0001',
    );
    flow.expectEqual(
      'the first day of the next one starts again',
      await bill('1 April at Vesu', { invoiceDate: '2025-04-01' }),
      '2025-26/0001',
    );
    flow.expectEqual(
      'and goes on',
      await bill('2 April at Vesu', { invoiceDate: '2025-04-02' }),
      '2025-26/0002',
    );
    flow.expectEqual(
      'another branch without a GSTIN has its own series',
      await bill('1 April at Adajan', {
        branch: fixture.branches.adajan,
        invoiceDate: '2025-04-01',
      }),
      '2025-26/0001',
    );
    flow.expectEqual(
      'a late bill of the old year continues its series',
      await bill('30 March at Vesu, billed late', { invoiceDate: '2025-03-30' }),
      '2024-25/0002',
    );
    const april = flow.last('.data.id');
    await flow.expect(
      400,
      'a date moved into another financial year (B11)',
      'PATCH',
      `/app/invoices/${april}`,
      { invoice_date: '2025-04-03' },
    );
    flow.expectValue('the date: field', '[.error.errors[].field] | join(",")', 'invoice_date');
  });
  it('branches sharing a GSTIN share one count; another GSTIN starts its own (bug 73)', async () => {
    const bandra = await newBranch('Bandra', '27ABCDE1234F1Z5');
    const juhu = await newBranch('Juhu', '27ABCDE1234F1Z5');
    const pune = await newBranch('Pune', '27FGHIJ1234F1Z5');
    const first = await bill('the first bill at Bandra', { branch: bandra });
    const financialYear = flow.last('.data.financial_year');
    flow.expectEqual('Bandra starts the GSTIN series', first, `${financialYear}/0001`);
    flow.expectEqual(
      'Juhu, same GSTIN, goes on',
      await bill('the first bill at Juhu', { branch: juhu }),
      `${financialYear}/0002`,
    );
    flow.expectEqual(
      'another GSTIN starts at 0001',
      await bill('the first bill at Pune', { branch: pune }),
      `${financialYear}/0001`,
    );
    flow.expectEqual(
      'and back at Bandra the shared count goes on',
      await bill('a second bill at Bandra', { branch: bandra }),
      `${financialYear}/0003`,
    );
    flow.expectValue('the series is never sent out', '.data | has("invoice_series")', false);
  });

  it('a pharmacy sale takes the same GSTIN count as a clinic bill (bug 73)', async () => {
    const clinic = await newBranch('Clinic', '24KLMNO1234F1Z5');
    const pharmacy = await newBranch('Pharmacy', '24KLMNO1234F1Z5');
    const first = await bill('a clinic bill', { branch: clinic });
    const financialYear = flow.last('.data.financial_year');
    await flow.expect(200, 'a medicine in stock', 'POST', '/app/medicines', {
      name: `Telma ${S}`,
      manufacturer_id: manufacturer,
      mrp: 120,
      batches: [{ batch_number: 'N1', expiry_month: '2029-06', quantity: 5 }],
    });
    const medicine = flow.last('.data.id');
    await flow.expect(200, 'a pharmacy sale', 'POST', '/app/medical-sales', {
      branch_id: pharmacy,
      contact_id: contact,
      items: [{ medicine_id: medicine, quantity: 1 }],
    });
    flow.expectEqual('the clinic bill', first, `${financialYear}/0001`);
    flow.expectValue('the sale goes on', '.data.invoice.invoice_number', `${financialYear}/0002`);
  });

  it('a GSTIN changed A → B → A repeats no number of A; removed, the branch counts on its own (bug 73)', async () => {
    const athwa = await newBranch('Athwa', '24PQRST1234F1Z5');
    const other = await newBranch('Piplod', '24PQRST1234F1Z5');
    const first = await bill('under A', { branch: athwa });
    const financialYear = flow.last('.data.financial_year');
    flow.expectEqual('A starts', first, `${financialYear}/0001`);
    await setGstNumber(athwa, '24UVWXY1234F1Z5');
    flow.expectEqual(
      'B starts its own series',
      await bill('under B', { branch: athwa }),
      `${financialYear}/0001`,
    );
    await setGstNumber(athwa, '24PQRST1234F1Z5');
    flow.expectEqual(
      'back under A, the next of A',
      await bill('under A again', { branch: athwa }),
      `${financialYear}/0002`,
    );
    flow.expectEqual(
      'and the other branch of A goes on',
      await bill('at the other branch of A', { branch: other }),
      `${financialYear}/0003`,
    );
    await setGstNumber(athwa, null);
    flow.expectEqual(
      'without a GSTIN the branch runs its own series, after every number it printed this year',
      await bill('without a GSTIN', { branch: athwa }),
      `${financialYear}/0003`,
    );
  });

  it('a branch that loses its GSTIN never prints a number twice in a year; given it back, the GSTIN count goes on (bug 73)', async () => {
    const varachha = await newBranch('Varachha', '24QRSTU1234F1Z5');
    const katargam = await newBranch('Katargam', '24QRSTU1234F1Z5');
    await setBranchCounter(varachha, '2024-25', 2);
    const first = await bill('the GSTIN series at Katargam', {
      branch: katargam,
      invoiceDate: '2024-06-01',
    });
    flow.expectEqual('a GSTIN new after release starts at 0001 (VC23)', first, '2024-25/0001');
    const printed = [
      await bill('Varachha under the GSTIN', { branch: varachha, invoiceDate: '2024-06-02' }),
      await bill('and again', { branch: varachha, invoiceDate: '2024-06-03' }),
      await bill('Katargam again', { branch: katargam, invoiceDate: '2024-06-04' }),
    ];
    expect(printed, 'one count across both branches').toEqual([
      '2024-25/0002',
      '2024-25/0003',
      '2024-25/0004',
    ]);
    await setGstNumber(varachha, null);
    flow.expectEqual(
      "its own series goes past 0003, Varachha's last number of the year",
      await bill('Varachha without a GSTIN', { branch: varachha, invoiceDate: '2024-06-05' }),
      '2024-25/0004',
    );
    flow.expectEqual(
      'a year it never billed in starts at 0001',
      await bill('Varachha, another year', { branch: varachha, invoiceDate: '2023-06-05' }),
      '2023-24/0001',
    );
    await setGstNumber(varachha, '24QRSTU1234F1Z5');
    flow.expectEqual(
      'given the GSTIN back, its count goes on — no number of it again',
      await bill('Varachha under the GSTIN again', {
        branch: varachha,
        invoiceDate: '2024-06-06',
      }),
      '2024-25/0005',
    );
  });

  it('a bill and the GSTIN removal at the same moment: the branch still prints no number twice (bug 73)', async () => {
    const udhna = await newBranch('Udhna', '24VWXYZ1234F1Z5');
    const financialYear = (await bill('a first GSTIN bill', { branch: udhna })).split('/')[0] ?? '';
    const [billed, removed] = await Promise.all([
      flow.call('POST', '/app/invoices', {
        branch_id: udhna,
        contact_id: contact,
        items: [{ offering_id: offering, quantity: 1 }],
      }),
      flow.call('PATCH', `/app/branches/${udhna}`, { gst_number: null }),
    ]);
    expect([billed.status, removed.status], 'both land').toEqual([200, 200]);
    const after = await bill('the next bill, without a GSTIN', { branch: udhna });
    const numbers = [
      `${financialYear}/0001`,
      jsonQuery(billed.body, '.data.invoice_number'),
      after,
    ];
    expect(new Set(numbers).size, `three different numbers: ${numbers.join(', ')}`).toBe(3);
  });

  it('two bills at once at two branches of one GSTIN get two numbers (bug 73)', async () => {
    const left = await newBranch('Ghod', '24ZABCD1234F1Z5');
    const right = await newBranch('Dod', '24ZABCD1234F1Z5');
    /** Both branches bill at the same moment; answers the two numbers, sorted. */
    async function atOnce(label: string): Promise<string[]> {
      const answers = await Promise.all(
        [left, right].map((branch) =>
          flow.call('POST', '/app/invoices', {
            branch_id: branch,
            contact_id: contact,
            items: [{ offering_id: offering, quantity: 1 }],
          }),
        ),
      );
      expect(
        answers.map((answer) => answer.status),
        label,
      ).toEqual([200, 200]);
      return answers.map((answer) => jsonQuery(answer.body, '.data.invoice_number')).sort();
    }
    const firstPair = await atOnce('the first two bills of the GSTIN, at once');
    const financialYear = firstPair[0]?.split('/')[0] ?? '';
    expect(firstPair, 'the GSTIN counter made once, two numbers').toEqual([
      `${financialYear}/0001`,
      `${financialYear}/0002`,
    ]);
    expect(await atOnce('two more at once'), 'and the next two').toEqual([
      `${financialYear}/0003`,
      `${financialYear}/0004`,
    ]);
  });

  it('at release, the seed starts a GSTIN after the highest count its branches reached (bug 73)', async () => {
    const one = await newBranch('Adajan Two');
    const two = await newBranch('Rander');
    await setBranchCounter(one, '2026-27', 7);
    await setBranchCounter(two, '2026-27', 12);
    await setGstNumber(one, '24EFGHI1234F1Z5');
    await setGstNumber(two, '24EFGHI1234F1Z5');
    await runMigrationSeed();
    flow.expectEqual(
      'no number printed before the release is printed again',
      await bill('the first GSTIN bill', { branch: one, invoiceDate: '2026-05-10' }),
      '2026-27/0013',
    );
    flow.expectEqual(
      'a new financial year starts at 0001',
      await bill('1 April', { branch: two, invoiceDate: '2025-04-01' }),
      '2025-26/0001',
    );
    flow.expectEqual(
      'at either branch',
      await bill('2 April', { branch: one, invoiceDate: '2025-04-02' }),
      '2025-26/0002',
    );
  });

  it('after release, a GSTIN new to the organization starts at 0001, with no gap (bug 73, VC23)', async () => {
    const citylight = await newBranch('Citylight');
    const own: string[] = [];
    for (const day of ['01', '02', '03', '04', '05']) {
      own.push(
        await bill(`own series ${day}`, { branch: citylight, invoiceDate: `2025-07-${day}` }),
      );
    }
    expect(own.at(-1), 'five bills on its own series').toBe('2025-26/0005');
    await setGstNumber(citylight, '24GHIJK1234F1Z5');
    flow.expectEqual(
      'the GSTIN Y counts from 0001',
      await bill('first under Y', { branch: citylight, invoiceDate: '2025-07-06' }),
      '2025-26/0001',
    );
    await setGstNumber(citylight, null);
    flow.expectEqual(
      'without a GSTIN again, after every number it printed',
      await bill('own series again', { branch: citylight, invoiceDate: '2025-07-07' }),
      '2025-26/0006',
    );
    await setGstNumber(citylight, '24LMNOP1234F1Z5');
    flow.expectEqual(
      'another new GSTIN Z counts from 0001',
      await bill('first under Z', { branch: citylight, invoiceDate: '2025-07-08' }),
      '2025-26/0001',
    );
  });

  it("the migration's seed starts each GSTIN after its branches' counts and changes no bill (bug 73)", async () => {
    const north = await newBranch('North', '24JKLMN1234F1Z5');
    const south = await newBranch('South', '24JKLMN1234F1Z5');
    await setBranchCounter(north, '2023-24', 4);
    await setBranchCounter(south, '2023-24', 9);
    const before = await everyNumber();
    await runMigrationSeed();
    await runMigrationSeed();
    expect(await everyNumber(), 'every number kept').toBe(before);
    const [counter] = await operatorQuery<{ last_value: number }[]>`
      SELECT last_value FROM app.record_counters
      WHERE organization_id = ${fixture.organization.id}
        AND counter_key = 'invoices:gstin:24JKLMN1234F1Z5:2023-24'
    `;
    expect(counter?.last_value, 'the highest of the two, once').toBe(9);
    await setGstNumber(south, null);
    flow.expectEqual(
      'the seeded count goes on, though South left the GSTIN',
      await bill('the next bill of the year', { branch: north, invoiceDate: '2023-06-01' }),
      '2023-24/0010',
    );
  });
  it('a branch that gains a GSTIN mid-year counts on the GSTIN from 0001 (VC24: numbers run per GSTIN)', async () => {
    const adajan = await newBranch('Adajan');
    const own = await bill('on its own series', { branch: adajan });
    const financialYear = own.split('/')[0] ?? '';
    flow.expectEqual('its own series starts', own, `${financialYear}/0001`);
    await bill('and goes on', { branch: adajan });
    await setGstNumber(adajan, '24ABCDE9876F1Z5');
    flow.expectEqual(
      'a GSTIN first met starts at 0001 (VC23), apart from the non-GST numbers before it',
      await bill('under its new GSTIN', { branch: adajan }),
      `${financialYear}/0001`,
    );
    const [row] = await operatorQuery<{ invoice_series: string }[]>`
      SELECT invoice_series FROM app.invoices
      WHERE organization_id = ${fixture.organization.id} ORDER BY id DESC LIMIT 1
    `;
    flow.expectEqual(
      'the series tells the two apart',
      row?.invoice_series ?? '',
      'invoices:gstin:24ABCDE9876F1Z5',
    );
  });

  it('a bill that arrives with its own number still gets its series, so a duplicate is refused (review)', async () => {
    const number = await bill('a numbered bill');
    const columns = await operatorQuery<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'invoices'
        AND column_name NOT IN ('id', 'public_id', 'invoice_sequence', 'invoice_series')
        AND is_generated = 'NEVER' AND is_identity = 'NO'
    `;
    const list = columns.map((column) => `"${column.column_name}"`).join(', ');
    const copy = (publicId: string) =>
      getOperatorPool().query(
        `INSERT INTO app.invoices (public_id, ${list})
         SELECT $1, ${list} FROM app.invoices WHERE organization_id = $2 AND invoice_number = $3
         ORDER BY id LIMIT 1`,
        [publicId, fixture.organization.id, number],
      );
    await expect(copy(generatePublicId('invoice')), 'the same number again').rejects.toThrow(
      /idx_invoices_series_financial_year_number/,
    );
    await expect(
      getOperatorPool().query(
        `UPDATE app.invoices SET invoice_series = 'made up' WHERE organization_id = $1 AND invoice_number = $2`,
        [fixture.organization.id, number],
      ),
      'a series of any other shape',
    ).rejects.toThrow(/chk_invoices_invoice_series/);
  });

  it('a bill made with a GSTIN read before a change prints and counts the GSTIN it is numbered under (VC25)', async () => {
    const athwaGate = await newBranch('Athwa Gate', '24PQRSX1234L1Z6');
    const number = await bill('a bill under the new GSTIN', { branch: athwaGate });
    const columns = await operatorQuery<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'invoices'
        AND column_name NOT IN ('id', 'public_id', 'invoice_sequence', 'invoice_series',
          'invoice_number', 'gst_number')
        AND is_generated = 'NEVER' AND is_identity = 'NO'
    `;
    const list = columns.map((column) => `"${column.column_name}"`).join(', ');
    const copy = generatePublicId('invoice');
    // What the app would insert had it read the branch just before its GSTIN changed: the old GSTIN.
    await getOperatorPool().query(
      `INSERT INTO app.invoices (public_id, invoice_number, gst_number, ${list})
       SELECT $1, '', '24ABCDE1111F1Z2', ${list} FROM app.invoices
       WHERE organization_id = $2 AND invoice_number = $3 AND branch_id = $4
       ORDER BY id LIMIT 1`,
      [copy, fixture.organization.id, number, await branchIdOf(athwaGate)],
    );
    const [row] = await operatorQuery<{ gst_number: string | null; invoice_series: string }[]>`
      SELECT gst_number, invoice_series FROM app.invoices WHERE public_id = ${copy}
    `;
    flow.expectEqual(
      'the GSTIN printed is the one counted under',
      `${row?.gst_number}|${row?.invoice_series}`,
      '24PQRSX1234L1Z6|invoices:gstin:24PQRSX1234L1Z6',
    );
    await expect(
      getOperatorPool().query(
        `UPDATE app.invoices SET gst_number = '24ABCDE1111F1Z2' WHERE public_id = $1`,
        [copy],
      ),
      'a GSTIN other than the one it is counted under',
    ).rejects.toThrow(/chk_invoices_invoice_series/);
  });

  it('a bill that brings its own series keeps the GSTIN it brought, none included (VC25, review)', async () => {
    const number = await bill('a bill at Vesu, which has no GSTIN yet');
    const [source] = await operatorQuery<{ invoice_series: string }[]>`
      SELECT invoice_series FROM app.invoices
      WHERE organization_id = ${fixture.organization.id} AND invoice_number = ${number}
      ORDER BY id DESC LIMIT 1
    `;
    await setGstNumber(vesu, '24KLMNO5678P1Z3');
    const columns = await operatorQuery<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'app' AND table_name = 'invoices'
        AND column_name NOT IN ('id', 'public_id', 'invoice_sequence', 'invoice_number', 'gst_number')
        AND is_generated = 'NEVER' AND is_identity = 'NO'
    `;
    const list = columns.map((column) => `"${column.column_name}"`).join(', ');
    const copy = generatePublicId('invoice');
    // A repair brings the bill's number, its branch series and no GSTIN — as it was printed.
    await getOperatorPool().query(
      `INSERT INTO app.invoices (public_id, invoice_number, gst_number, ${list})
       SELECT $1, '2026-27/9001', NULL, ${list} FROM app.invoices
       WHERE organization_id = $2 AND invoice_number = $3 AND invoice_series = $4
       ORDER BY id LIMIT 1`,
      [copy, fixture.organization.id, number, source?.invoice_series ?? ''],
    );
    const [row] = await operatorQuery<{ gst_number: string | null; invoice_series: string }[]>`
      SELECT gst_number, invoice_series FROM app.invoices WHERE public_id = ${copy}
    `;
    flow.expectEqual(
      'no GSTIN filled in from the branch as it is now',
      `${row?.gst_number}|${row?.invoice_series}`,
      `null|${source?.invoice_series}`,
    );
    await setGstNumber(vesu, null);
  });
});
