import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { OffersRepository } from '@/domains/app/sub-domains/offerings/offers/offers.repository.js';

/**
 * Extra sessions only on offerings that sell sessions (it-23 bug 182, M26, PK4): an extra-sessions
 * offer names treatments, packages and laser hair removal — a product or a consultation is a 400
 * on `offering_ids`. An offer saved before the rule that names a product stays readable, pausable
 * and renamable; a change of its kind, value or offerings must leave no such item.
 */
describe('Offers — extra sessions only where sessions are sold (bug 182)', () => {
  const S = String(Date.now());
  const FIELDS = '[.error.errors[].field] | join(",")';
  const MESSAGE = 'Extra sessions can only be given on treatments, packages and laser hair removal';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let sunscreen = '';
  let consultation = '';
  let peel = '';
  let pack = '';
  let laser = '';

  /** A new offering of this run; its id. */
  async function offering(name: string, category: string): Promise<string> {
    await flow.expect(200, `offering ${name}`, 'POST', '/app/offerings', {
      name: `${name} ${S}`,
      category,
      price: 1000,
    });
    return flow.last('.data.id');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    sunscreen = await offering('Sunscreen', 'product');
    consultation = await offering('Skin consultation', 'consultation');
    peel = await offering('Chemical peel', 'treatment');
    pack = await offering('Glow pack', 'package');
    laser = await offering('Laser', 'lhr');
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a new extra-sessions offer names only treatments, packages and laser', async () => {
    await flow.expect(400, 'extra on a product and a peel', 'POST', '/app/offers', {
      name: `One plus one ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [sunscreen, peel],
    });
    flow.expectValue('product: the field', FIELDS, 'offering_ids');
    flow.expectValue('product: the message', '.error.errors[0].message', MESSAGE);
    await flow.expect(400, 'extra on a consultation', 'POST', '/app/offers', {
      name: `Free consult ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [consultation],
    });
    flow.expectValue('consultation: the field', FIELDS, 'offering_ids');
    await flow.expect(200, 'extra on a peel, a pack and laser', 'POST', '/app/offers', {
      name: `Session items ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [peel, pack, laser],
    });
    await flow.expect(200, '% off still takes a product', 'POST', '/app/offers', {
      name: `Product ten ${S}`,
      kind: 'percent',
      value: 10,
      offering_ids: [sunscreen, consultation],
    });
  });

  it('a change to extra sessions leaves no product', async () => {
    await flow.expect(200, 'a % offer on a product', 'POST', '/app/offers', {
      name: `Turns extra ${S}`,
      kind: 'percent',
      value: 10,
      offering_ids: [sunscreen],
    });
    const offer = flow.last('.data.id');
    await flow.expect(400, 'made extra sessions', 'PATCH', `/app/offers/${offer}`, {
      kind: 'extra',
      value: 1,
    });
    flow.expectValue('kind change: the field', FIELDS, 'offering_ids');
    await flow.expect(200, 'made extra sessions on a peel', 'PATCH', `/app/offers/${offer}`, {
      kind: 'extra',
      value: 1,
      offering_ids: [peel],
    });
    await flow.expect(400, 'a product added to it', 'PATCH', `/app/offers/${offer}`, {
      offering_ids: [peel, sunscreen],
    });
    flow.expectValue('product added: the field', FIELDS, 'offering_ids');
  });

  it('an offer saved before the rule that names a product stays readable and editable', async () => {
    await flow.expect(200, 'an extra offer on a peel', 'POST', '/app/offers', {
      name: `Old one plus one ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [peel],
    });
    const offer = flow.last('.data.id');
    await operatorQuery`
      INSERT INTO app.offer_offerings (offer_id, offering_id, organization_id)
      SELECT o.id, f.id, o.organization_id FROM app.offers o, app.offerings f
      WHERE o.public_id = ${offer} AND f.public_id = ${sunscreen}`;

    await flow.expect(200, 'it reads', 'GET', `/app/offers/${offer}`);
    flow.expectValue('both offerings named', '.data.offering_ids | length', 2);
    await flow.expect(200, 'renamed', 'PATCH', `/app/offers/${offer}`, {
      name: `Old renamed ${S}`,
    });
    await flow.expect(200, 'paused', 'PATCH', `/app/offers/${offer}`, { is_active: false });
    await flow.expect(400, 'resumed with the product', 'PATCH', `/app/offers/${offer}`, {
      is_active: true,
    });
    flow.expectValue('resume: the field', FIELDS, 'offering_ids');
    await flow.expect(400, 'more sessions', 'PATCH', `/app/offers/${offer}`, { value: 2 });
    flow.expectValue('value change: the field', FIELDS, 'offering_ids');
    await flow.expect(400, 'the product kept', 'PATCH', `/app/offers/${offer}`, {
      offering_ids: [peel, sunscreen],
    });
    flow.expectValue('product kept: the field', FIELDS, 'offering_ids');
    await flow.expect(200, 'the product taken off', 'PATCH', `/app/offers/${offer}`, {
      offering_ids: [peel],
    });
    flow.expectValue('the peel alone', '.data.offering_ids | join(",")', peel);
    await flow.expect(200, 'then it resumes', 'PATCH', `/app/offers/${offer}`, { is_active: true });
  });

  it('a category change to a product is refused while a running extra offer names the offering (review B)', async () => {
    const treatment = await offering('Seq peel', 'treatment');
    await flow.expect(200, 'an extra offer on it', 'POST', '/app/offers', {
      name: `Seq extra ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [treatment],
    });
    const offer = flow.last('.data.id');
    await flow.expect(409, 'made a product', 'PATCH', `/app/offerings/${treatment}`, {
      category: 'product',
    });
    flow.expectValue('the reason', '.error.reason', 'offering_in_extra_offer');
    await flow.expect(
      200,
      'made a package — still sells sessions',
      'PATCH',
      `/app/offerings/${treatment}`,
      {
        category: 'package',
      },
    );
    await flow.expect(200, 'the offer paused', 'PATCH', `/app/offers/${offer}`, {
      is_active: false,
    });
    await flow.expect(200, 'then made a product', 'PATCH', `/app/offerings/${treatment}`, {
      category: 'product',
    });
    await flow.expect(200, 'the paused offer still reads', 'GET', `/app/offers/${offer}`);
    await flow.expect(200, 'and renames', 'PATCH', `/app/offers/${offer}`, {
      name: `Seq renamed ${S}`,
    });
    await flow.expect(400, 'resumed with its offerings re-sent', 'PATCH', `/app/offers/${offer}`, {
      is_active: true,
      offering_ids: [treatment],
    });
  });

  it('an extra offer and a category change at the same moment never leave a product under the offer (review C)', async () => {
    let productLinked = 0;
    for (let round = 0; round < 6; round += 1) {
      const treatment = await offering(`Race peel ${round}`, 'treatment');
      const [created, patched] = await Promise.all([
        flow.call('POST', '/app/offers', {
          name: `Race extra ${round} ${S}`,
          kind: 'extra',
          value: 1,
          offering_ids: [treatment],
        }),
        flow.call('PATCH', `/app/offerings/${treatment}`, { category: 'product' }),
      ]);
      flow.expectEqual(
        `round ${round}: exactly one write wins`,
        [created.status, patched.status].sort().join(','),
        created.status === 200 ? '200,409' : '200,400',
      );
      const rows = await operatorQuery<{ category: string }[]>`
        SELECT f.category FROM app.offer_offerings l
        JOIN app.offers o ON o.id = l.offer_id JOIN app.offerings f ON f.id = l.offering_id
        WHERE f.public_id = ${treatment} AND o.kind = 'extra' AND o.deleted_at IS NULL`;
      if (rows.some((row) => row.category === 'product')) productLinked += 1;
    }
    flow.expectEqual('rounds with a product under an extra offer', String(productLinked), '0');
  });

  it('an offering made a product before the rule (old data): the offer still reads and names no free session', async () => {
    const later = await offering('Later product', 'treatment');
    await flow.expect(200, 'an extra offer on it', 'POST', '/app/offers', {
      name: `Later ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [later],
    });
    const offer = flow.last('.data.id');
    await operatorQuery`UPDATE app.offerings SET category = 'product' WHERE public_id = ${later}`;
    await flow.expect(200, 'the offer reads', 'GET', `/app/offers/${offer}`);
    await flow.expect(200, 'and renames', 'PATCH', `/app/offers/${offer}`, {
      name: `Later renamed ${S}`,
    });
    await flow.expect(200, 'the offering reads, no free session', 'GET', `/app/offerings/${later}`);
    flow.expectValue(
      'billed: no extra offer on a product',
      '[.data.billed_prices[0].extra_sessions, (.data.billed_prices[0].extra_offer_id // "none")] | map(tostring) | join(",")',
      '0,none',
    );
  });

  it('the offer saves first: a category change sent while it holds the offering waits, then is refused (review C, other order)', async () => {
    const treatment = await offering('Held peel', 'treatment');
    // Hold the offer save right after its check read the offering (FOR SHARE), before it commits
    const original = OffersRepository.prototype.findOfferingsWithoutSessions;
    let signalChecked = () => {};
    const checked = new Promise<void>((resolve) => {
      signalChecked = resolve;
    });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(OffersRepository.prototype, 'findOfferingsWithoutSessions').mockImplementation(
      async function (this: OffersRepository, options) {
        const answer = await original.call(this, options);
        signalChecked();
        await released;
        return answer;
      },
    );
    const offerSave = flow.call('POST', '/app/offers', {
      name: `Held extra ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [treatment],
    });
    await checked;
    const categoryChange = flow.call('PATCH', `/app/offerings/${treatment}`, {
      category: 'product',
    });
    // The category change must be waiting in Postgres on the offering row the offer holds
    flow.expectEqual(
      'the category change waits on the offering the offer holds',
      String(await waitsOnOfferingLock('for update')),
      'true',
    );
    const during = await operatorQuery<{ category: string }[]>`
      SELECT category FROM app.offerings WHERE public_id = ${treatment}`;
    flow.expectEqual(
      'still a treatment while the offer holds it',
      during.map((row) => row.category).join(','),
      'treatment',
    );
    release();
    const [saved, changed] = await Promise.all([offerSave, categoryChange]);
    flow.expectEqual('the offer saved', String(saved.status), '200');
    flow.expectEqual('then the category change is refused', String(changed.status), '409');
    flow.expectEqual(
      'the reason',
      String((changed.body as { error?: { reason?: string } } | null)?.error?.reason),
      'offering_in_extra_offer',
    );
    const rows = await operatorQuery<{ category: string }[]>`
      SELECT category FROM app.offerings WHERE public_id = ${treatment}`;
    flow.expectEqual('still a treatment', rows.map((row) => row.category).join(','), 'treatment');
  });

  /**
   * Whether a request is waiting in Postgres on an `app.offerings` row lock taken by a read with
   * this locking clause (`for update`, `for share`) — polled for about two seconds.
   */
  async function waitsOnOfferingLock(lockingClause: string): Promise<boolean> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const waiters = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query ILIKE ${`%"app"."offerings"%${lockingClause}%`}`;
      if ((waiters[0]?.count ?? 0) > 0) return true;
      await delay(50);
    }
    return false;
  }

  /** A new extra-sessions offer of one session on `offeringIds`; its id. */
  async function extraOffer(name: string, body: Record<string, unknown>): Promise<string> {
    await flow.expect(200, `extra offer ${name}`, 'POST', '/app/offers', {
      name: `${name} ${S}`,
      kind: 'extra',
      value: 1,
      ...body,
    });
    return flow.last('.data.id');
  }

  it('a paused extra offer whose offering became a product pauses and renames, but does not resume (review 2, probe 1)', async () => {
    const treatment = await offering('Resume peel', 'treatment');
    const offer = await extraOffer('Resume extra', { offering_ids: [treatment] });
    await flow.expect(200, 'paused', 'PATCH', `/app/offers/${offer}`, { is_active: false });
    await flow.expect(200, 'made a product', 'PATCH', `/app/offerings/${treatment}`, {
      category: 'product',
    });
    await flow.expect(200, 'renamed while paused', 'PATCH', `/app/offers/${offer}`, {
      name: `Resume renamed ${S}`,
    });
    await flow.expect(400, 'resumed', 'PATCH', `/app/offers/${offer}`, { is_active: true });
    flow.expectValue('resume: the field', FIELDS, 'offering_ids');
    flow.expectValue('resume: the message', '.error.errors[0].message', MESSAGE);
    await flow.expect(200, 'still paused', 'GET', `/app/offers/${offer}`);
    flow.expectValue('the status', '.data.status', 'paused');
  });

  it('an ended extra offer whose offering became a product is not extended (review 2, probe 2)', async () => {
    const treatment = await offering('Extend peel', 'treatment');
    const offer = await extraOffer('Extend extra', {
      offering_ids: [treatment],
      starts_on: calendarDay(fixture, -5),
      ends_on: calendarDay(fixture, -1),
    });
    await flow.expect(200, 'made a product', 'PATCH', `/app/offerings/${treatment}`, {
      category: 'product',
    });
    await flow.expect(400, 'extended', 'PATCH', `/app/offers/${offer}`, {
      ends_on: calendarDay(fixture, 30),
    });
    flow.expectValue('extend: the field', FIELDS, 'offering_ids');
    await flow.expect(400, 'made to end today', 'PATCH', `/app/offers/${offer}`, {
      ends_on: calendarDay(fixture, 0),
    });
    await flow.expect(400, 'moved to start later', 'PATCH', `/app/offers/${offer}`, {
      starts_on: calendarDay(fixture, 10),
      ends_on: calendarDay(fixture, 20),
    });
    await flow.expect(200, 'an end date still past', 'PATCH', `/app/offers/${offer}`, {
      ends_on: calendarDay(fixture, -2),
    });
    flow.expectValue('still ended', '.data.status', 'ended');
  });

  it('a deleted extra offer whose offering became a product is not restored running (review 2, probe 3)', async () => {
    const treatment = await offering('Restore peel', 'treatment');
    const running = await extraOffer('Restore extra', { offering_ids: [treatment] });
    const paused = await extraOffer('Restore paused', {
      offering_ids: [treatment],
      is_active: false,
    });
    await flow.expect(
      204,
      'running one deleted',
      'DELETE',
      `/app/offers/${running}?reason=duplicate`,
    );
    await flow.expect(
      204,
      'paused one deleted',
      'DELETE',
      `/app/offers/${paused}?reason=duplicate`,
    );
    await flow.expect(200, 'made a product', 'PATCH', `/app/offerings/${treatment}`, {
      category: 'product',
    });
    await flow.expect(400, 'the running one restored', 'POST', `/app/offers/${running}/restore`);
    flow.expectValue('restore: the field', FIELDS, 'offering_ids');
    await flow.expect(200, 'the paused one restores', 'POST', `/app/offers/${paused}/restore`);
    flow.expectValue('restored paused', '.data.status', 'paused');
  });

  it('a category re-sent unchanged is no category change (review 2, probe 9)', async () => {
    const treatment = await offering('Same category', 'treatment');
    await extraOffer('Same category extra', { offering_ids: [treatment] });
    await operatorQuery`UPDATE app.offerings SET category = 'product' WHERE public_id = ${treatment}`;
    await flow.expect(200, 'a price change', 'PATCH', `/app/offerings/${treatment}`, {
      price: 900,
    });
    await flow.expect(
      200,
      'a price change with the same category',
      'PATCH',
      `/app/offerings/${treatment}`,
      {
        price: 800,
        category: 'product',
      },
    );
  });

  it('a deleted product still linked to an extra offer does not block it (review 2, probe 10)', async () => {
    const treatment = await offering('Linked peel', 'treatment');
    const gone = await offering('Gone product', 'product');
    const offer = await extraOffer('Linked extra', { offering_ids: [treatment] });
    await operatorQuery`
      INSERT INTO app.offer_offerings (offer_id, offering_id, organization_id)
      SELECT o.id, f.id, o.organization_id FROM app.offers o, app.offerings f
      WHERE o.public_id = ${offer} AND f.public_id = ${gone}`;
    await flow.expect(
      204,
      'the product deleted',
      'DELETE',
      `/app/offerings/${gone}?reason=mistake`,
    );
    await flow.expect(200, 'more sessions', 'PATCH', `/app/offers/${offer}`, { value: 2 });
    await flow.expect(200, 'paused', 'PATCH', `/app/offers/${offer}`, { is_active: false });
    await flow.expect(200, 'resumed', 'PATCH', `/app/offers/${offer}`, { is_active: true });
  });

  it('offer saves naming the same offerings in either order, category changes and bills at once never fail (review 2 guard)', async () => {
    const first = await offering('Crossed peel', 'treatment');
    const second = await offering('Crossed pack', 'package');
    const statuses: number[] = [];
    for (let round = 0; round < 6; round += 1) {
      const calls = await Promise.all([
        flow.call('POST', '/app/offers', {
          name: `Crossed forward ${round} ${S}`,
          kind: 'extra',
          value: 1,
          offering_ids: [first, second],
        }),
        flow.call('POST', '/app/offers', {
          name: `Crossed back ${round} ${S}`,
          kind: 'extra',
          value: 1,
          offering_ids: [second, first],
        }),
        flow.call('PATCH', `/app/offerings/${first}`, {
          category: round % 2 === 0 ? 'lhr' : 'treatment',
          price: 1000 + round,
        }),
        flow.call('PATCH', `/app/offerings/${second}`, { price: 1100 + round }),
        flow.call('POST', '/app/invoices/preview', {
          branch_id: fixture.branches.vesu,
          items: [
            { offering_id: first, quantity: 1 },
            { offering_id: second, quantity: 1 },
          ],
        }),
        flow.call('GET', `/app/offerings?q=Crossed`),
      ]);
      statuses.push(...calls.map((call) => call.status));
    }
    flow.expectEqual(
      'no 5xx (no deadlock)',
      statuses.filter((status) => status >= 500).join(','),
      '',
    );
  });

  it('a product resumed under an extra offer while deleted is not restored while the offer runs (review R3)', async () => {
    const mask = await offering('Restored mask', 'treatment');
    const offer = await extraOffer('Restored mask extra', { offering_ids: [mask] });
    await flow.expect(200, 'paused', 'PATCH', `/app/offers/${offer}`, { is_active: false });
    await flow.expect(200, 'made a product', 'PATCH', `/app/offerings/${mask}`, {
      category: 'product',
    });
    await flow.expect(
      204,
      'the product deleted',
      'DELETE',
      `/app/offerings/${mask}?reason=mistake`,
    );
    await flow.expect(
      200,
      'resumed — the deleted product skipped',
      'PATCH',
      `/app/offers/${offer}`,
      {
        is_active: true,
      },
    );
    await flow.expect(409, 'the product restored', 'POST', `/app/offerings/${mask}/restore`);
    flow.expectValue('restore: the reason', '.error.reason', 'offering_in_extra_offer');
    await flow.expect(404, 'still deleted', 'GET', `/app/offerings/${mask}`);
    await flow.expect(200, 'the offer paused', 'PATCH', `/app/offers/${offer}`, {
      is_active: false,
    });
    await flow.expect(200, 'then the product restores', 'POST', `/app/offerings/${mask}/restore`);
    flow.expectValue('restored as a product', '.data.category', 'product');
  });

  it('a treatment under a running extra offer restores (review R3)', async () => {
    const peelAgain = await offering('Restored peel', 'treatment');
    await extraOffer('Restored peel extra', { offering_ids: [peelAgain] });
    await flow.expect(204, 'deleted', 'DELETE', `/app/offerings/${peelAgain}?reason=mistake`);
    await flow.expect(200, 'restored', 'POST', `/app/offerings/${peelAgain}/restore`);
  });

  /**
   * A treatment under an extra offer, then the offer paused, the treatment made a product and
   * deleted — a resume of the offer skips it, a restore of it is refused while the offer runs.
   */
  async function deletedProductUnderPausedOffer(
    name: string,
  ): Promise<{ product: string; offer: string }> {
    const product = await offering(name, 'treatment');
    const offer = await extraOffer(`${name} extra`, { offering_ids: [product] });
    await flow.expect(200, 'paused', 'PATCH', `/app/offers/${offer}`, { is_active: false });
    await flow.expect(200, 'made a product', 'PATCH', `/app/offerings/${product}`, {
      category: 'product',
    });
    await flow.expect(204, 'deleted', 'DELETE', `/app/offerings/${product}?reason=mistake`);
    return { product, offer };
  }

  /** The product's category, whether it is live, and whether the offer is switched on. */
  async function productAndOfferState({
    product,
    offer,
  }: {
    product: string;
    offer: string;
  }): Promise<string> {
    const rows = await operatorQuery<{ state: string }[]>`
      SELECT o.category || ',' || CASE WHEN o.deleted_at IS NULL THEN 'live' ELSE 'deleted' END
        || ',' || CASE WHEN f.is_active THEN 'running' ELSE 'paused' END AS state
      FROM app.offerings o, app.offers f WHERE o.public_id = ${product} AND f.public_id = ${offer}`;
    return rows[0]?.state ?? 'missing';
  }

  /** A promise and the function that settles it — the hold a spied repository read waits on. */
  function gate(): { opened: Promise<void>; open: () => void } {
    let open = () => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  }

  it('a product restore and an offer resume at the same moment: the restore checks first, the resume waits and is refused', async () => {
    const { product, offer } = await deletedProductUnderPausedOffer('Restore first mask');
    // Hold the restore right after its check read the offers, before it commits
    const original = OffersRepository.prototype.hasRunningExtraOffer;
    const checked = gate();
    const released = gate();
    vi.spyOn(OffersRepository.prototype, 'hasRunningExtraOffer').mockImplementation(async function (
      this: OffersRepository,
      options,
    ) {
      const answer = await original.call(this, options);
      checked.open();
      await released.opened;
      return answer;
    });
    const restore = flow.call('POST', `/app/offerings/${product}/restore`);
    await checked.opened;
    const resume = flow.call('PATCH', `/app/offers/${offer}`, { is_active: true });
    const waited = await waitsOnOfferingLock('for share');
    released.open();
    const [restored, resumed] = await Promise.all([restore, resume]);
    flow.expectEqual('the resume waits on the offering the restore holds', String(waited), 'true');
    flow.expectEqual('the restore passes', String(restored.status), '200');
    flow.expectEqual('then the resume is refused', String(resumed.status), '400');
    flow.expectEqual(
      'a live product under a paused offer',
      await productAndOfferState({ product, offer }),
      'product,live,paused',
    );
  });

  it('a product restore and an offer resume at the same moment: the resume checks first, the restore waits and is refused', async () => {
    const { product, offer } = await deletedProductUnderPausedOffer('Resume first mask');
    // Hold the resume right after its check read the offerings (FOR SHARE), before it commits
    const original = OffersRepository.prototype.findOfferingsWithoutSessions;
    const checked = gate();
    const released = gate();
    vi.spyOn(OffersRepository.prototype, 'findOfferingsWithoutSessions').mockImplementation(
      async function (this: OffersRepository, options) {
        const answer = await original.call(this, options);
        checked.open();
        await released.opened;
        return answer;
      },
    );
    const resume = flow.call('PATCH', `/app/offers/${offer}`, { is_active: true });
    await checked.opened;
    const restore = flow.call('POST', `/app/offerings/${product}/restore`);
    const waited = await waitsOnOfferingLock('for update');
    released.open();
    const [resumed, restored] = await Promise.all([resume, restore]);
    flow.expectEqual(
      'the restore waits on the deleted offering the resume holds',
      String(waited),
      'true',
    );
    flow.expectEqual('the resume passes', String(resumed.status), '200');
    flow.expectEqual('then the restore is refused', String(restored.status), '409');
    flow.expectEqual(
      'the reason',
      String((restored.body as { error?: { reason?: string } } | null)?.error?.reason),
      'offering_in_extra_offer',
    );
    flow.expectEqual(
      'a deleted product under a running offer',
      await productAndOfferState({ product, offer }),
      'product,deleted,running',
    );
  });
});
