import { afterAll, beforeAll, describe, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import type { JsonValue } from '@/tests/helpers/json-query.helper.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** One `billed_prices` entry as the offerings routes answer it. */
interface BilledPriceEntry {
  branch_id: string | null;
  price: number;
  price_offer_id: string | null;
  extra_offer_id: string | null;
  extra_sessions: number;
}

/** An offering as the routes answer it — the fields these checks read. */
interface OfferingBody {
  id: string;
  min_price: number | null;
  billed_prices?: BilledPriceEntry[];
}

/**
 * "Billed today" from the server (it-23 bug 178, routes-final §3.10, M26): every offering answers
 * `billed_prices` — the rate the invoice takes today, with no branch picked and at each branch it
 * is offered at — worked out by the bill's own rule, so a member who may not see the lowest price
 * (O15) is shown the price the bill takes while `min_price` stays null. Extra sessions count only
 * on offerings that sell sessions (bug 182).
 */
describe('Offerings — billed prices (bug 178)', () => {
  const S = String(Date.now());

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';

  let gold = '';
  let silver = '';
  let carbon = '';
  let lime = '';
  let vesuFacial = '';
  let sunscreen = '';
  let halfOff = '';
  let tenOff = '';
  let adajanThirty = '';
  let limeForty = '';
  let extraOne = '';

  /** A new offering of this run; its id. */
  async function offering(name: string, body: Record<string, unknown>): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      ...body,
    });
    return flow.last('.data.id');
  }

  /** A new offer of this run; its id. */
  async function offer(name: string, body: Record<string, unknown>): Promise<string> {
    await flow.expect(200, `offer ${name}`, 'POST', '/app/offers', {
      name: `${name} ${S}`,
      ...body,
    });
    return flow.last('.data.id');
  }

  /** The offerings of `body` (a list page or one offering). */
  function offeringsOf(body: JsonValue): OfferingBody[] {
    const data = (body as { data?: unknown } | null)?.data;
    if (Array.isArray(data)) return data as OfferingBody[];
    return data ? [data as OfferingBody] : [];
  }

  /**
   * `price/extra_sessions/price_offer/extra_offer` of an offering's entry for `branch` (null = no
   * branch picked), or `missing`.
   */
  function billed(body: JsonValue, offeringId: string, branch: string | null): string {
    const found = offeringsOf(body).find((entry) => entry.id === offeringId);
    const entry = found?.billed_prices?.find((price) => price.branch_id === branch);
    if (!entry) return 'missing';
    return [
      entry.price,
      entry.extra_sessions,
      entry.price_offer_id ?? '-',
      entry.extra_offer_id ?? '-',
    ].join('/');
  }

  /** The branches an offering's entries name, in order (`all` for the no-branch entry). */
  function entryBranches(body: JsonValue, offeringId: string): string {
    const found = offeringsOf(body).find((entry) => entry.id === offeringId);
    return (found?.billed_prices ?? []).map((entry) => entry.branch_id ?? 'all').join(',');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;

    gold = await offering('Gold facial', { category: 'treatment', price: 3000, min_price: 2600 });
    silver = await offering('Silver facial', { category: 'treatment', price: 3000 });
    carbon = await offering('Carbon facial', { category: 'treatment', price: 2000 });
    lime = await offering('Lime facial', { category: 'treatment', price: 1000 });
    vesuFacial = await offering('Vesu facial', {
      category: 'treatment',
      price: 1000,
      branch_ids: [vesu],
    });
    sunscreen = await offering('Sunscreen', { category: 'product', price: 500 });

    halfOff = await offer('Diwali half', {
      kind: 'percent',
      value: 50,
      offering_ids: [gold, silver],
    });
    tenOff = await offer('Ten everywhere', {
      kind: 'percent',
      value: 10,
      offering_ids: [carbon, vesuFacial],
    });
    adajanThirty = await offer('Thirty at Adajan', {
      kind: 'percent',
      value: 30,
      offering_ids: [carbon],
      branch_ids: [adajan],
    });
    await offer('Ended yesterday', {
      kind: 'percent',
      value: 80,
      offering_ids: [carbon, lime],
      starts_on: calendarDay(fixture, -10),
      ends_on: calendarDay(fixture, -1),
    });
    await offer('Starts tomorrow', {
      kind: 'percent',
      value: 90,
      offering_ids: [carbon, lime],
      starts_on: calendarDay(fixture, 1),
    });
    limeForty = await offer('Lime ends today', {
      kind: 'percent',
      value: 40,
      offering_ids: [lime],
      starts_on: calendarDay(fixture, -3),
      ends_on: calendarDay(fixture, 0),
    });
    extraOne = await offer('One free', { kind: 'extra', value: 1, offering_ids: [carbon] });
    // An extra-sessions offer saved on a product before the rule (bug 182) — old data
    await operatorQuery`
      INSERT INTO app.offer_offerings (offer_id, offering_id, organization_id)
      SELECT o.id, f.id, o.organization_id FROM app.offers o, app.offerings f
      WHERE o.public_id = ${extraOne} AND f.public_id = ${sunscreen}`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('the front desk sees the price the bill takes — the lowest price counted, never shown', async () => {
    flow.as('front_desk');
    const page = await flow.expect(
      200,
      'front desk lists',
      'GET',
      `/app/offerings?q=${S}&limit=50`,
    );
    flow.expectEqual(
      'front desk: Gold facial 50% off stops at the lowest price',
      billed(page, gold, null),
      `2600/0/${halfOff}/-`,
    );
    flow.expectEqual(
      'front desk: Silver facial without a lowest price takes the whole 50%',
      billed(page, silver, null),
      `1500/0/${halfOff}/-`,
    );
    flow.expectValue(
      'front desk: min_price still hidden (O15)',
      `[.data[] | select(.id == "${gold}") | .min_price] | map(tostring) | join(",")`,
      'null',
    );
    const one = await flow.expect(200, 'front desk reads Gold', 'GET', `/app/offerings/${gold}`);
    flow.expectEqual(
      'front desk: one offering, same price',
      billed(one, gold, null),
      `2600/0/${halfOff}/-`,
    );
    flow.expectValue('front desk: one offering, min_price null', '.data.min_price', 'null');
    flow.expectValue(
      'front desk: an entry carries the billed price, never the lowest one',
      '[.data.billed_prices[] | keys[]] | unique | join(",")',
      'branch_id,extra_offer_id,extra_sessions,price,price_offer_id',
    );

    flow.as('owner');
    const owner = await flow.expect(200, 'owner lists', 'GET', `/app/offerings?q=${S}&limit=50`);
    flow.expectEqual('owner: the same 2600', billed(owner, gold, null), `2600/0/${halfOff}/-`);
    flow.expectEqual('owner: at Vesu too', billed(owner, gold, vesu), `2600/0/${halfOff}/-`);
    flow.expectValue(
      'owner: the lowest price shown',
      `[.data[] | select(.id == "${gold}") | .min_price] | join(",")`,
      '2600',
    );
  });

  it('a branch-only offer counts only at its branch; every-branch offerings list every branch', async () => {
    flow.as('front_desk');
    const page = await flow.expect(
      200,
      'front desk lists',
      'GET',
      `/app/offerings?q=${S}&limit=50`,
    );
    flow.expectEqual(
      'Carbon, no branch picked: only offers of every branch — the 10%, not the Adajan 30%',
      billed(page, carbon, null),
      `1800/1/${tenOff}/${extraOne}`,
    );
    flow.expectEqual(
      'Carbon at Vesu: only the 10%',
      billed(page, carbon, vesu),
      `1800/1/${tenOff}/${extraOne}`,
    );
    flow.expectEqual(
      'Carbon at Adajan: the 30%',
      billed(page, carbon, adajan),
      `1400/1/${adajanThirty}/${extraOne}`,
    );
    flow.expectEqual(
      'an offering of Vesu alone: no branch, then Vesu',
      entryBranches(page, vesuFacial),
      `all,${vesu}`,
    );
    const carbonBranches = entryBranches(page, carbon).split(',');
    flow.expectEqual(
      'an every-branch offering: no branch first, Vesu and Adajan among the rest',
      [carbonBranches[0], carbonBranches.includes(vesu), carbonBranches.includes(adajan)].join(','),
      'all,true,true',
    );
  });

  it('an offer ending yesterday or starting tomorrow does not count; one ending today does', async () => {
    flow.as('front_desk');
    const one = await flow.expect(200, 'front desk reads Lime', 'GET', `/app/offerings/${lime}`);
    flow.expectEqual('Lime: the 40% ending today', billed(one, lime, null), `600/0/${limeForty}/-`);
  });

  it('extra sessions only where sessions are sold — a product names no extra offer (bug 182)', async () => {
    flow.as('front_desk');
    const one = await flow.expect(
      200,
      'front desk reads Sunscreen',
      'GET',
      `/app/offerings/${sunscreen}`,
    );
    flow.expectEqual(
      'Sunscreen: no free session, no offer named',
      billed(one, sunscreen, null),
      '500/0/-/-',
    );
  });

  it('the invoice bills what billed_prices said', async () => {
    flow.as('front_desk');
    const page = await flow.expect(
      200,
      'front desk lists',
      'GET',
      `/app/offerings?q=${S}&limit=50`,
    );
    await flow.expect(200, 'a preview at Vesu', 'POST', '/app/invoices/preview', {
      branch_id: vesu,
      items: [
        { offering_id: gold, quantity: 1 },
        { offering_id: silver, quantity: 1 },
        { offering_id: carbon, quantity: 1 },
      ],
    });
    flow.expectEqual(
      'the rates at Vesu',
      flow.last('[.data.items[].rate] | map(tostring) | join(",")'),
      [billed(page, gold, vesu), billed(page, silver, vesu), billed(page, carbon, vesu)]
        .map((entry) => entry.split('/')[0])
        .join(','),
    );
    // The front desk works at Vesu; the owner bills at Adajan
    flow.as('owner');
    await flow.expect(200, 'a preview at Adajan', 'POST', '/app/invoices/preview', {
      branch_id: adajan,
      items: [{ offering_id: carbon, quantity: 1 }],
    });
    flow.expectEqual(
      'Carbon at Adajan',
      flow.last('.data.items[0].rate | tostring'),
      billed(page, carbon, adajan).split('/')[0] ?? '',
    );
  });

  it('an offering of one branch is not quoted an offer of another — the no-branch entry is its branch price (review A)', async () => {
    flow.as('owner');
    const vesuOnly = await offering('Vesu only', {
      category: 'treatment',
      price: 1000,
      branch_ids: [vesu],
    });
    await offer('Half at Adajan', {
      kind: 'percent',
      value: 50,
      offering_ids: [vesuOnly],
      branch_ids: [adajan],
    });
    await offer('Extra at Adajan', {
      kind: 'extra',
      value: 2,
      offering_ids: [vesuOnly],
      branch_ids: [adajan],
    });
    flow.as('front_desk');
    const one = await flow.expect(200, 'front desk reads it', 'GET', `/app/offerings/${vesuOnly}`);
    flow.expectEqual('no branch picked: the Vesu price', billed(one, vesuOnly, null), '1000/0/-/-');
    flow.expectEqual('at Vesu', billed(one, vesuOnly, vesu), '1000/0/-/-');
    flow.expectEqual('no Adajan entry', entryBranches(one, vesuOnly), `all,${vesu}`);
    flow.as('owner');
    await flow.expect(400, 'a bill at Adajan refuses it', 'POST', '/app/invoices/preview', {
      branch_id: adajan,
      items: [{ offering_id: vesuOnly, quantity: 1 }],
    });
  });

  it('an inactive offering answers no billed price — the bill refuses it', async () => {
    flow.as('owner');
    const inactive = await offering('Inactive', {
      category: 'treatment',
      price: 800,
      is_active: false,
    });
    const one = await flow.expect(200, 'it reads', 'GET', `/app/offerings/${inactive}`);
    flow.expectEqual('no entries', entryBranches(one, inactive), '');
    await flow.expect(400, 'a bill refuses it', 'POST', '/app/invoices/preview', {
      branch_id: vesu,
      items: [{ offering_id: inactive, quantity: 1 }],
    });
  });

  it('the export writes billed_prices as one JSON array in one cell (review 2)', async () => {
    flow.as('accountant');
    await flow.expect(200, 'accountant exports', 'GET', `/app/offerings/exports?q=${S}`);
    const content = flow.last('.data.content');
    flow.expectEqual(
      'Carbon billed prices: one JSON array, the no-branch entry first',
      String(content.includes('"[{""branch_id"":null,""price"":1800,')),
      'true',
    );
    flow.expectEqual('no entries joined with |', String(content.includes('}|{')), 'false');
  });

  it('a branch switched off still bills, so it keeps its entry (review 2, probe 5)', async () => {
    flow.as('owner');
    await flow.expect(200, 'Adajan switched off', 'PATCH', `/app/branches/${adajan}`, {
      is_active: false,
    });
    try {
      flow.as('front_desk');
      const one = await flow.expect(
        200,
        'front desk reads Carbon',
        'GET',
        `/app/offerings/${carbon}`,
      );
      flow.expectEqual(
        'Carbon at Adajan: still the 30%',
        billed(one, carbon, adajan),
        `1400/1/${adajanThirty}/${extraOne}`,
      );
      flow.expectEqual(
        'Carbon, no branch picked: still only offers of every branch',
        billed(one, carbon, null),
        `1800/1/${tenOff}/${extraOne}`,
      );
      flow.as('owner');
      await flow.expect(200, 'a bill at Adajan', 'POST', '/app/invoices/preview', {
        branch_id: adajan,
        items: [{ offering_id: carbon, quantity: 1 }],
      });
      flow.expectValue('the bill takes the same rate', '.data.items[0].rate', 1400);
    } finally {
      flow.as('owner');
      await flow.expect(200, 'Adajan switched on', 'PATCH', `/app/branches/${adajan}`, {
        is_active: true,
      });
    }
  });
});
