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

/** One page of the pharmacy queue as the route answers it. */
interface QueuePage {
  data: { id: string; prescription_number: number; prescription_date: string }[];
  meta: { pagination: { next: string | null; has_more: boolean; estimated_total?: number } };
}

/** One answer of who owes on medical sales. */
interface DuesAnswer {
  data: { contact: { id: string }; due_total: number }[];
  meta: { summary: { customer_count: number; due_total: number } };
}

/** An organization of its own for one limit: its flow, its medicine and a counter for mobiles. */
interface LimitOrganization {
  fixture: AppFixture;
  flow: AppFlow;
  medicine: string;
  doctor: string;
  nextMobile: () => string;
}

/**
 * Bug 211, the server-side limits of the pharmacy queue and of who owes: two people at once on
 * the same prescription, paging over a slow connection while the queue moves, the old website
 * tab's prescription-number search, more than 100 buyers owing, and a member of one branch. Each
 * limit runs on an organization of its own, so every count read is the limit's own.
 */
describe('Medical store — the pharmacy queue and dues at their limits (bug 211)', () => {
  const S = String(Date.now());
  const QUEUE = '/app/patient-prescriptions?status=approved&is_filled=false';
  const MRP = 100;
  let mobileSeed = 0;

  let app: FastifyInstance;

  /** A fresh organization with one medicine of plenty of stock at MRP 100. */
  async function limitOrganization(tag: string): Promise<LimitOrganization> {
    const fixture = await createAppFixture(app);
    const flow = new AppFlow(app, fixture).as('owner');
    await flow.expect(200, 'a manufacturer', 'POST', '/app/manufacturers', {
      name: `Brand ${tag} ${S}`,
    });
    const manufacturer = flow.last('.data.id');
    await flow.expect(200, 'a medicine with plenty of stock', 'POST', '/app/medicines', {
      name: `Limitmed ${tag} ${S}`,
      manufacturer_id: manufacturer,
      mrp: MRP,
      batches: [
        {
          batch_number: 'L1',
          expiry_month: calendarDay(fixture, 900).slice(0, 7),
          quantity: 1000,
          purchase_rate: 50,
        },
      ],
    });
    const medicine = flow.last('.data.id');
    mobileSeed += 1;
    const prefix = `9${String(mobileSeed)}${S.slice(-5)}`;
    let counter = 0;
    return {
      fixture,
      flow,
      medicine,
      doctor: fixture.members.doctor.membershipPublicId,
      nextMobile: () => {
        counter += 1;
        return `${prefix}${String(counter).padStart(3, '0')}`;
      },
    };
  }

  /** A contact with a patient file at Vesu; returns both ids and the 10-digit mobile. */
  async function patient(
    organization: LimitOrganization,
    firstName: string,
  ): Promise<{ contact: string; file: string; mobile: string }> {
    const { flow, fixture } = organization;
    const mobile = organization.nextMobile();
    flow.as('owner');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: `q${S}`,
      phones: [{ phone: `+91${mobile}`, is_primary: true }],
    });
    const contact = flow.last('.data.id');
    await flow.expect(200, `${firstName}'s file`, 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: fixture.branches.vesu,
    });
    return { contact, file: flow.last('.data.id'), mobile };
  }

  /** Patients made one after another (the flow keeps one last answer, so never at once). */
  async function patients(
    organization: LimitOrganization,
    names: string[],
  ): Promise<{ contact: string; file: string; mobile: string }[]> {
    const made: { contact: string; file: string; mobile: string }[] = [];
    for (const name of names) made.push(await patient(organization, name));
    return made;
  }

  /** An approved prescription dated `daysAgo` before today; returns its id and number. */
  async function approvedPrescription(
    organization: LimitOrganization,
    patientFile: string,
    daysAgo: number,
  ): Promise<{ id: string; number: string }> {
    const { flow, fixture } = organization;
    flow.as('owner');
    await flow.expect(
      200,
      'a prescription to fill',
      'POST',
      `/app/patients/${patientFile}/prescriptions`,
      {
        doctor_membership_id: organization.doctor,
        prescription_date: calendarDay(fixture, -daysAgo),
        items: [{ medicine_name: 'Sunscreen SPF 50', quantity: 1 }],
      },
    );
    const id = flow.last('.data.id');
    const number = flow.last('.data.prescription_number');
    flow.as('doctor');
    await flow.expect(
      200,
      'the doctor approves it',
      'POST',
      `/app/patients/${patientFile}/prescriptions/${id}/approve`,
    );
    flow.as('owner');
    return { id, number };
  }

  /** The body of a sale to `contact` at Vesu, filling `prescription` when named. */
  function saleBody(
    organization: LimitOrganization,
    contact: string,
    options: { prescription?: string; quantity?: number; branch?: string } = {},
  ): Record<string, unknown> {
    return {
      branch_id: options.branch ?? organization.fixture.branches.vesu,
      contact_id: contact,
      items: [{ medicine_id: organization.medicine, quantity: options.quantity ?? 1 }],
      ...(options.prescription === undefined
        ? {}
        : { patient_prescription_id: options.prescription }),
    };
  }

  /** One read of the queue by its own reader (a second browser). */
  async function readQueue(
    organization: LimitOrganization,
    query: string,
  ): Promise<{ status: number; page: QueuePage }> {
    const reader = new AppFlow(app, organization.fixture).as('pharmacist');
    const response = await reader.call('GET', `${QUEUE}${query}`);
    return { status: response.status, page: response.body as unknown as QueuePage };
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
  });

  afterAll(async () => {
    await app.close();
  });

  it('limit: two people at once — a fill and a queue read together, and two fills of one prescription', async () => {
    const organization = await limitOrganization('concurrent');
    const { flow } = organization;
    const people = await patients(organization, ['Asha', 'Bina', 'Chetan']);
    const waiting: string[] = [];
    for (const [index, person] of people.entries()) {
      waiting.push((await approvedPrescription(organization, person.file, index)).id);
      waiting.push((await approvedPrescription(organization, person.file, index + 3)).id);
    }
    const [asha] = people as [(typeof people)[number]];
    const target = waiting[0] ?? '';

    const before = await readQueue(organization, '&sort=prescription_date&order=desc');
    flow.expectEqual(
      'before: six waiting',
      String(before.page.meta.pagination.estimated_total),
      '6',
    );

    // The pharmacist sells against X while the other counter reads the queue — at the same moment.
    const seller = new AppFlow(app, organization.fixture).as('pharmacist');
    const [sale, duringRead] = await Promise.all([
      seller.call(
        'POST',
        '/app/medical-sales',
        saleBody(organization, asha.contact, { prescription: target }),
      ),
      readQueue(organization, '&sort=prescription_date&order=desc'),
    ]);
    flow.expectEqual('the fill succeeds', String(sale.status), '200');
    flow.expectEqual('the read during the fill is no error', String(duringRead.status), '200');
    const duringIds = duringRead.page.data.map((row) => row.id);
    const duringTotal = duringRead.page.meta.pagination.estimated_total ?? -1;
    flow.expectEqual(
      'the read during the fill: rows never above its own total',
      String(duringIds.length <= duringTotal),
      'true',
    );
    flow.expectEqual(
      'the read during the fill: X there with six, or gone with five — one snapshot',
      String(duringIds.includes(target) ? duringTotal === 6 : duringTotal === 5),
      'true',
    );

    const after = await readQueue(organization, '&sort=prescription_date&order=desc');
    const afterIds = after.page.data.map((row) => row.id);
    flow.expectEqual('after: X is gone', String(afterIds.includes(target)), 'false');
    flow.expectEqual(
      'after: the total dropped by one',
      String(after.page.meta.pagination.estimated_total),
      '5',
    );
    flow.expectEqual(
      'after: no other prescription lost',
      [...afterIds].sort().join(','),
      waiting
        .filter((id) => id !== target)
        .sort()
        .join(','),
    );

    // Two counters fill the SAME prescription at the same moment — three rounds for more pressure.
    await flow.call('GET', `/app/medicines/${organization.medicine}`);
    const stockBefore = Number(flow.last('.data.quantity'));
    const rounds = [waiting[1], waiting[2], waiting[4]] as string[];
    let sold = 0;
    for (const [round, prescription] of rounds.entries()) {
      const owner = people[round === 0 ? 0 : round === 1 ? 1 : 2] ?? asha;
      const answers = await Promise.all(
        ['pharmacist', 'owner'].map((role) =>
          new AppFlow(app, organization.fixture)
            .as(role as 'pharmacist' | 'owner')
            .call(
              'POST',
              '/app/medical-sales',
              saleBody(organization, owner.contact, { prescription }),
            ),
        ),
      );
      const statuses = answers.map((answer) => answer.status).sort();
      flow.expectEqual(`round ${String(round)}: one sale, one 409`, statuses.join(','), '200,409');
      const refused = answers.find((answer) => answer.status === 409);
      flow.expectEqual(
        `round ${String(round)}: the 409 says filled`,
        JSON.stringify(
          (refused?.body as { error?: { reason?: string } } | undefined)?.error?.reason,
        ),
        '"prescription_filled"',
      );
      sold += answers.filter((answer) => answer.status === 200).length;
      const live = await operatorQuery<{ count: string }[]>`
        SELECT count(*)::text AS count FROM app.medical_sales s
        JOIN app.patient_prescriptions p ON p.id = s.patient_prescription_id
        WHERE p.public_id = ${prescription} AND s.deleted_at IS NULL
      `;
      flow.expectEqual(`round ${String(round)}: one live sale fills it`, live[0]?.count ?? '', '1');
    }
    await flow.call('GET', `/app/medicines/${organization.medicine}`);
    flow.expectEqual(
      'the refused sales took no stock',
      String(Number(flow.last('.data.quantity'))),
      String(stockBefore - sold),
    );
  });

  it('limit: slow internet — 25 waiting walked 10 at a time, and the queue moving between pages', async () => {
    const organization = await limitOrganization('paging');
    const { flow } = organization;
    const people = await patients(organization, ['Dev', 'Esha', 'Farid', 'Gita', 'Hari']);
    /** Newest first: index 0 is today's, index 24 is 24 days ago. */
    const newestFirst: string[] = [];
    for (let daysAgo = 0; daysAgo < 25; daysAgo += 1) {
      const person = people[daysAgo % people.length] ?? people[0];
      newestFirst.push((await approvedPrescription(organization, person?.file ?? '', daysAgo)).id);
    }
    const ordered = '&sort=prescription_date&order=desc&limit=10';

    /** Walks every page from the first; `between` runs after each page is read. */
    async function walk(between?: (pageIndex: number) => Promise<void>): Promise<QueuePage[]> {
      const pages: QueuePage[] = [];
      let after: string | null = null;
      do {
        const answer = await readQueue(
          organization,
          `${ordered}${after === null ? '' : `&after=${encodeURIComponent(after)}`}`,
        );
        flow.expectEqual(`page ${String(pages.length + 1)} answers`, String(answer.status), '200');
        pages.push(answer.page);
        after = answer.page.meta.pagination.has_more ? answer.page.meta.pagination.next : null;
        if (between) await between(pages.length - 1);
      } while (after !== null && pages.length < 10);
      return pages;
    }

    const pages = await walk();
    const seen = pages.flatMap((page) => page.data.map((row) => row.id));
    flow.expectEqual(
      'three pages: 10, 10, 5',
      pages.map((page) => page.data.length).join(','),
      '10,10,5',
    );
    flow.expectEqual(
      'the first page carries the total, later pages none',
      pages.map((page) => String(page.meta.pagination.estimated_total ?? 'none')).join(','),
      '25,none,none',
    );
    flow.expectEqual('all 25 exactly once, newest first', seen.join(','), newestFirst.join(','));
    flow.expectEqual('no duplicates', String(new Set(seen).size), '25');

    // Walk again; between page 1 and page 2 the other counter fills one on page 1 (index 3) and one
    // due on page 2 (index 12). The cursor is keyset, so page 2 starts after page 1's last row.
    const onPageOne = newestFirst[3] ?? '';
    const onPageTwo = newestFirst[12] ?? '';
    const contactOf = async (prescription: string) => {
      const file = await operatorQuery<{ contact: string }[]>`
        SELECT c.public_id AS contact FROM app.patient_prescriptions p
        JOIN app.patients f ON f.id = p.patient_id JOIN app.contacts c ON c.id = f.contact_id
        WHERE p.public_id = ${prescription}
      `;
      return file[0]?.contact ?? '';
    };
    const moving = await walk(async (pageIndex) => {
      if (pageIndex !== 0) return;
      for (const prescription of [onPageOne, onPageTwo]) {
        await flow.expect(
          200,
          'filled between pages',
          'POST',
          '/app/medical-sales',
          saleBody(organization, await contactOf(prescription), { prescription }),
        );
      }
    });
    const movingSeen = moving.flatMap((page) => page.data.map((row) => row.id));
    flow.expectEqual(
      'no duplicate while the queue moves',
      String(new Set(movingSeen).size),
      String(movingSeen.length),
    );
    flow.expectEqual(
      'page 1 as read (with index 3), then every later one but the filled index 12 — no skip',
      movingSeen.join(','),
      newestFirst.filter((id) => id !== onPageTwo).join(','),
    );
    flow.expectEqual(
      'the moving walk: 10, 10, 4',
      moving.map((page) => page.data.length).join(','),
      '10,10,4',
    );
    const fresh = await readQueue(organization, ordered);
    flow.expectEqual(
      'a fresh first page counts 23',
      String(fresh.page.meta.pagination.estimated_total),
      '23',
    );
  });

  it('limit: old website tab — RX-<n>, #<n>, a bare <n> and the mobile digits', async () => {
    const organization = await limitOrganization('search');
    const people = await patients(organization, ['Ira', 'Jay']);
    const [ira, jay] = people as [(typeof people)[number], (typeof people)[number]];
    const made: { id: string; number: string; owner: string }[] = [];
    for (let index = 0; index < 12; index += 1) {
      const person = index % 2 === 0 ? ira : jay;
      const prescription = await approvedPrescription(organization, person.file, index);
      made.push({ ...prescription, owner: person.file });
    }
    const { flow } = organization;
    // The shortest number, so a prefix match would also find its longer siblings (RX-1 → RX-10…).
    const shortest = [...made].sort((left, right) => left.number.length - right.number.length)[0];
    flow.expectEqual(
      'numbers are read',
      String(shortest !== undefined && shortest.number !== ''),
      'true',
    );
    const ids = '[.data[].id] | join(",")';
    flow.as('pharmacist');
    await flow.expect(200, 'q=RX-<n>', 'GET', `${QUEUE}&q=RX-${shortest?.number ?? ''}`);
    flow.expectValue('RX-<n>: exactly that one', ids, shortest?.id ?? '');
    await flow.expect(200, 'q=#<n>', 'GET', `${QUEUE}&q=%23${shortest?.number ?? ''}`);
    flow.expectValue('#<n>: exactly that one', ids, shortest?.id ?? '');
    await flow.expect(
      200,
      'q=rx-<n>, lower case',
      'GET',
      `${QUEUE}&q=rx-${shortest?.number ?? ''}`,
    );
    flow.expectValue('rx-<n>: exactly that one', ids, shortest?.id ?? '');
    // A bare number is read as the prescription number AND as text in the patients' contacts
    // (contact numbers, phone digits), as the invoice and payment searches read it: that
    // prescription always comes back, beside any patient whose contact holds those digits.
    await flow.expect(
      200,
      'q=<n>, a bare number',
      'GET',
      `${QUEUE}&q=${shortest?.number ?? ''}&limit=100`,
    );
    flow.expectEqual(
      '<n>: that prescription among the answers',
      String(
        flow
          .last(ids)
          .split(',')
          .includes(shortest?.id ?? ''),
      ),
      'true',
    );
    await flow.expect(200, "q=Jay's mobile digits", 'GET', `${QUEUE}&q=${jay.mobile}&limit=100`);
    flow.expectValue(
      "the mobile: Jay's six, none of Ira's",
      '[.data[].id] | sort | join(",")',
      made
        .filter((row) => row.owner === jay.file)
        .map((row) => row.id)
        .sort()
        .join(','),
    );
  });

  it('limit: more than 100 buyers owe — 100 rows, the summary over all 101', async () => {
    const organization = await limitOrganization('dues');
    const { flow } = organization;
    const started = Date.now();
    let expectedPaise = 0;
    const buyers: string[] = [];
    // Writes are capped at 100 a minute per member (ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT), so the
    // 202 writes are shared by three members of the store, as three counters would.
    const counters = ['owner', 'admin', 'pharmacist'] as const;
    for (let index = 0; index < 101; index += 1) {
      flow.as(counters[index % counters.length] ?? 'owner');
      await flow.expect(200, `buyer ${String(index)}`, 'POST', '/app/contacts', {
        first_name: `Buyer${'abcdefghij'[index % 10] ?? ''}`,
        last_name: `d${S}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(index / 10)] ?? ''}`,
        phones: [{ phone: `+91${organization.nextMobile()}`, is_primary: true }],
      });
      const contact = flow.last('.data.id');
      buyers.push(contact);
      const quantity = 1 + (index % 3);
      await flow.expect(
        200,
        `buyer ${String(index)} owes`,
        'POST',
        '/app/medical-sales',
        saleBody(organization, contact, { quantity }),
      );
      expectedPaise += Math.round(Number(flow.last('.data.invoice.due_amount')) * 100);
    }
    const seconds = (Date.now() - started) / 1000;
    flow.expectEqual('101 buyers made', String(new Set(buyers).size), '101');
    flow.expectEqual(
      'every due is the MRP × packs',
      String(expectedPaise),
      String((101 + 2 * 33 + 34) * MRP * 100),
    );
    flow.expectEqual('101 real buyers over HTTP in under a minute', String(seconds < 60), 'true');

    const answer = (await flow.expect(
      200,
      'dues, 100 a page',
      'GET',
      '/app/medical-sales/dues?limit=100',
    )) as unknown as DuesAnswer;
    flow.expectEqual('100 rows', String(answer.data.length), '100');
    flow.expectEqual('the count is all 101', String(answer.meta.summary.customer_count), '101');
    flow.expectEqual(
      'the total is all 101 dues',
      String(Math.round(answer.meta.summary.due_total * 100)),
      String(expectedPaise),
    );
    const rowsPaise = answer.data.reduce((sum, row) => sum + Math.round(row.due_total * 100), 0);
    flow.expectEqual(
      'the rows alone fall one buyer short (the smallest due)',
      String(expectedPaise - rowsPaise),
      String(MRP * 100),
    );
    await flow.expect(
      400,
      'more than 100 a page is refused',
      'GET',
      '/app/medical-sales/dues?limit=101',
    );
  });

  it('limit: other roles — a member of one branch counts only their branch', async () => {
    const organization = await limitOrganization('branch');
    const { flow, fixture } = organization;
    const vesuBuyers = await patients(organization, ['Kavi', 'Lina']);
    flow.as('owner');
    for (const buyer of vesuBuyers) {
      await flow.expect(
        200,
        'a Vesu sale',
        'POST',
        '/app/medical-sales',
        saleBody(organization, buyer.contact, { quantity: 2 }),
      );
    }
    await flow.expect(200, 'an Adajan buyer', 'POST', '/app/contacts', {
      first_name: 'Manu',
      last_name: `q${S}`,
      phones: [{ phone: `+91${organization.nextMobile()}`, is_primary: true }],
    });
    const adajanBuyer = flow.last('.data.id');
    await flow.expect(
      200,
      'an Adajan sale',
      'POST',
      '/app/medical-sales',
      saleBody(organization, adajanBuyer, { quantity: 3, branch: fixture.branches.adajan }),
    );
    const SUMMARY = '.meta.summary | [.customer_count, .due_total] | map(tostring) | join(",")';
    await flow.expect(200, 'the owner: every branch', 'GET', '/app/medical-sales/dues?limit=1');
    flow.expectValue('the owner counts three buyers, 700', SUMMARY, `3,${String(7 * MRP)}`);
    flow.as('pharmacist');
    await flow.expect(200, 'a Vesu member', 'GET', '/app/medical-sales/dues?limit=1');
    flow.expectValue('the Vesu member counts two buyers, 400', SUMMARY, `2,${String(4 * MRP)}`);
    await flow.expect(200, 'a Vesu member, every row', 'GET', '/app/medical-sales/dues');
    flow.expectValue(
      'no Adajan buyer in the rows',
      `[.data[].contact.id] | index("${adajanBuyer}") == null`,
      true,
    );
  });
});
