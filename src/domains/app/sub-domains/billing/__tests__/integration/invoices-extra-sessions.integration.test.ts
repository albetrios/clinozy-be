import { afterAll, beforeAll, describe, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * A bill under an extra-sessions offer (it-23 bug 182, M26, PK4): a session line (a peel) gets the
 * free session and names the offer; a product line — under an offer saved before the rule, or an
 * offering made a product since — gets no sessions and names no offer.
 */
describe('Invoices — extra sessions only on session lines (bug 182)', () => {
  const S = String(Date.now());
  const LINE = (index: number) =>
    `[(.data.items[${index}].sessions_total // "none"), (.data.items[${index}].offer_ids | join("|"))] | map(tostring) | join(",")`;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let sunscreen = '';
  let peel = '';
  let later = '';
  let extraOne = '';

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
    peel = await offering('Chemical peel', 'treatment');
    later = await offering('Later product', 'treatment');
    await flow.expect(200, 'one free session', 'POST', '/app/offers', {
      name: `Buy one get one ${S}`,
      kind: 'extra',
      value: 1,
      offering_ids: [peel, later],
    });
    extraOne = flow.last('.data.id');
    // Saved on a product before the rule — old data
    await operatorQuery`
      INSERT INTO app.offer_offerings (offer_id, offering_id, organization_id)
      SELECT o.id, f.id, o.organization_id FROM app.offers o, app.offerings f
      WHERE o.public_id = ${extraOne} AND f.public_id = ${sunscreen}`;
    // Made a product before the category rule (old data) — a PATCH now refuses it (409)
    await operatorQuery`UPDATE app.offerings SET category = 'product' WHERE public_id = ${later}`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('the peel gets two sessions; the products no session and no offer named', async () => {
    flow.as('front_desk');
    await flow.expect(200, 'a preview', 'POST', '/app/invoices/preview', {
      branch_id: fixture.branches.vesu,
      items: [
        { offering_id: sunscreen, quantity: 1 },
        { offering_id: peel, quantity: 1 },
        { offering_id: later, quantity: 1 },
      ],
    });
    flow.expectValue('sunscreen: no sessions, no offer', LINE(0), 'none,');
    flow.expectValue('peel: two sessions, the offer', LINE(1), `2,${extraOne}`);
    flow.expectValue('made a product since: no sessions, no offer', LINE(2), 'none,');
  });
});
