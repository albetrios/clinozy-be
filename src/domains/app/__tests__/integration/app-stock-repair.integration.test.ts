import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

const REPAIR = '20261229053100_repair_stock_rests_and_double_receipts.sql';

/** One movement as the old code wrote it: three decimals, `at` seconds after the first. */
interface OldMovement {
  type: string;
  change: string;
  at: number;
  note?: string;
  /** Points at the purchase. */
  ofPurchase?: boolean;
  /** Reverts the movement at this place of the list. */
  reverts?: number;
}

/**
 * The clinic stock the lane-eight bugs left wrong before their fix (iteration
 * fix-lane-eight-edge-cases-2026-12-29-hljl, A-12): each history is written as the old code wrote
 * it, the repair runs, and the API reads it right — a re-run then changes nothing.
 */
describe('App — repair of stock saved before the fixes (fix-lane-eight-edge-cases)', () => {
  const S = String(Date.now());

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vendor = '';

  /** Runs the repair in one transaction, as the runner does. */
  async function repair(): Promise<void> {
    const contents = await readFile(resolve(process.cwd(), 'migrations', REPAIR), 'utf8');
    const statements = contents
      .split(/\n--> statement-breakpoint\s*\n?/g)
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    await withOperatorTransaction(async (transaction) => {
      // As a deploy runs it: a role row-level security applies to
      await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
      for (const statement of statements) await transaction.unsafe(statement);
    });
  }

  /** An item with this history, its balance the last movement's; its id. */
  async function item(options: {
    name: string;
    size?: number;
    history: OldMovement[];
    purchase?: string;
  }): Promise<string> {
    await flow.expect(200, `item ${options.name}`, 'POST', '/app/stock-items', {
      name: `${options.name} ${S}`,
      ...(options.size === undefined ? {} : { size_per_unit: options.size, measure_unit: 'g' }),
    });
    const id = flow.last('.data.id');
    const ids: number[] = [];
    let after = 0;
    for (const movement of options.history) {
      after = Math.round((after + Number(movement.change)) * 1000) / 1000;
      const isRevert = movement.type === 'reverted';
      const rows = await operatorQuery<{ id: string }[]>`
        INSERT INTO app.stock_item_movements (public_id, organization_id, stock_item_id, type,
          quantity_change, quantity_after, note, stock_purchase_id, reverts_stock_item_movement_id,
          revert_reason, created_at)
        SELECT ${generatePublicId('stockItemMovement')}, item.organization_id, item.id, ${movement.type},
          ${movement.change}::numeric, ${String(after)}::numeric, ${movement.note ?? null},
          (SELECT id FROM app.stock_purchases WHERE public_id = ${movement.ofPurchase ? (options.purchase ?? '') : ''}),
          ${isRevert ? ids[movement.reverts ?? 0]! : null}, ${isRevert ? 'mistake' : null},
          '2026-12-01T06:00:00Z'::timestamptz + make_interval(secs => ${movement.at})
        FROM app.stock_items AS item WHERE item.public_id = ${id}
        RETURNING id`;
      ids.push(Number(rows[0]!.id));
    }
    await operatorQuery`UPDATE app.stock_items SET quantity = ${String(after)}::numeric WHERE public_id = ${id}`;
    return id;
  }

  /** A live purchase without movements of its own; its id and number. */
  async function purchase(): Promise<{ id: string; note: string }> {
    await flow.expect(200, 'a purchase', 'POST', '/app/stock-purchases', {
      stock_vendor_id: vendor,
      items: [{ new_item: { name: `Bought ${Math.random()} ${S}` }, quantity: 1, rate: 1 }],
    });
    const id = flow.last('.data.id');
    const note = `Purchase #${flow.last('.data.stock_purchase_number')} deleted`;
    await operatorQuery`
      UPDATE app.stock_item_movements SET stock_purchase_id = NULL
      WHERE stock_purchase_id = (SELECT id FROM app.stock_purchases WHERE public_id = ${id})`;
    return { id, note };
  }

  /** The item's balance, checked against the sum of its movements. */
  async function balance(id: string): Promise<number> {
    const rows = await operatorQuery<{ quantity: string; total: string; last: string }[]>`
      SELECT item.quantity, sum(movement.quantity_change) AS total,
        (array_agg(movement.quantity_after ORDER BY movement.id DESC))[1] AS last
      FROM app.stock_items AS item
      JOIN app.stock_item_movements AS movement ON movement.stock_item_id = item.id
      WHERE item.public_id = ${id} GROUP BY item.id`;
    const row = rows[0]!;
    expect(Number(row.total)).toBe(Number(row.quantity));
    expect(Number(row.last)).toBe(Number(row.quantity));
    return Number(row.quantity);
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture).as('owner');
    await flow.expect(200, 'a vendor', 'POST', '/app/stock-vendors', { name: `Vendor ${S}` });
    vendor = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-12: rests of grams go, right balances stay, extra receipts are reverted', async () => {
    const opening = { type: 'opening', change: '1', at: 0 };
    const third = (at: number) => ({ type: 'used', change: '-0.333', at });
    const sixth = (at: number) => ({ type: 'used', change: '-0.167', at });
    const wrong: Record<string, [string, number]> = {};

    wrong['three thirds'] = [
      await item({ name: 'Tube', size: 30, history: [opening, third(1), third(2), third(3)] }),
      0,
    ];
    wrong['five sixths'] = [
      await item({
        name: 'Kit',
        size: 6,
        history: [opening, sixth(1), sixth(2), sixth(3), sixth(4), sixth(5)],
      }),
      0.166666667,
    ];
    wrong['since the last count'] = [
      await item({
        name: 'Counted tube',
        size: 30,
        // Counted 20 g, then used up: the count is where the repair starts
        history: [
          { type: 'opening', change: '2', at: 0 },
          third(1),
          { type: 'adjust', change: '-1', at: 2 },
          third(3),
          third(4),
        ],
      }),
      0,
    ];
    wrong['a use taken back'] = [
      await item({
        name: 'Reverted tube',
        size: 30,
        history: [
          opening,
          third(1),
          third(2),
          { type: 'reverted', change: '0.333', at: 3, reverts: 1 },
        ],
      }),
      0.666666667,
    ];

    const right: Record<string, [string, number]> = {};
    right['units and halves'] = [
      await item({
        name: 'Quarter tube',
        size: 30,
        history: [
          { type: 'opening', change: '2', at: 0 },
          { type: 'used', change: '-0.25', at: 1 },
        ],
      }),
      1.75,
    ];
    right['written off by hand'] = [
      await item({
        name: 'Emptied tube',
        size: 30,
        history: [opening, third(1), third(2), third(3), { type: 'used', change: '-0.001', at: 4 }],
      }),
      0,
    ];
    right['without a measure'] = [await item({ name: 'Box', history: [opening, third(1)] }), 0.667];

    const undone = await purchase();
    wrong['a receipt reverted by hand, then the purchase deleted and undone'] = [
      await item({
        name: 'Mask',
        purchase: undone.id,
        history: [
          { type: 'received', change: '10', at: 0, ofPurchase: true },
          { type: 'reverted', change: '-10', at: 5, reverts: 0, ofPurchase: true },
          { type: 'received', change: '10', at: 20, ofPurchase: true },
        ],
      }),
      0,
    ];
    const kept = await purchase();
    right['a purchase deleted and undone'] = [
      await item({
        name: 'Gauze',
        purchase: kept.id,
        history: [
          { type: 'received', change: '4', at: 0, ofPurchase: true },
          {
            type: 'reverted',
            change: '-4',
            at: 10,
            reverts: 0,
            ofPurchase: true,
            note: kept.note,
          },
          { type: 'received', change: '4', at: 20, ofPurchase: true },
        ],
      }),
      4,
    ];
    const counted = await purchase();
    right['an extra receipt counted away since'] = [
      await item({
        name: 'Swab',
        purchase: counted.id,
        history: [
          { type: 'received', change: '10', at: 0, ofPurchase: true },
          { type: 'reverted', change: '-10', at: 5, reverts: 0, ofPurchase: true },
          { type: 'received', change: '10', at: 20, ofPurchase: true },
          { type: 'adjust', change: '-7', at: 30 },
        ],
      }),
      3,
    ];

    // A rest cleared by hand: the balance is right, and exact grams would move it off
    const used = (change: string, times: number, from: number) =>
      Array.from({ length: times }, (_, index) => ({ type: 'used', change, at: from + index }));
    right['a rest used up as grams'] = [
      await item({
        name: 'Rest used',
        size: 60,
        history: [opening, ...used('-0.167', 5, 1), ...used('-0.165', 1, 9)],
      }),
      0,
    ];
    right['a rest written off of one of two tubes'] = [
      await item({
        name: 'Rest off',
        size: 30,
        history: [
          { type: 'opening', change: '2', at: 0 },
          ...used('-0.333', 3, 1),
          { type: 'damaged', change: '-0.001', at: 9 },
        ],
      }),
      1,
    ];
    right['a rest written off, then half the next tube used'] = [
      await item({
        name: 'Rest off early',
        size: 30,
        history: [
          { type: 'opening', change: '1.6', at: 0 },
          ...used('-0.333', 3, 1),
          { type: 'damaged', change: '-0.001', at: 9 },
        ],
      }),
      0.6,
    ];

    /** A purchase's line received, then deleted and undone `rounds` times by the old code. */
    const rounds = (options: { count: number; note: string; taken: boolean[] }): OldMovement[] => {
      const history: OldMovement[] = [
        { type: 'received', change: '10', at: 0, ofPurchase: true },
        { type: 'reverted', change: '-10', at: 5, reverts: 0, ofPurchase: true },
      ];
      for (let round = 0; round < options.count; round += 1) {
        if (options.taken[round]) {
          history.push({
            type: 'reverted',
            change: '-10',
            at: 10 + round * 10,
            reverts: history.length - 1,
            ofPurchase: true,
            note: options.note,
          });
        }
        history.push({ type: 'received', change: '10', at: 15 + round * 10, ofPurchase: true });
      }
      return history;
    };
    const twice = await purchase();
    wrong['deleted and undone twice after a revert by hand'] = [
      await item({
        name: 'Twice',
        purchase: twice.id,
        history: rounds({ count: 2, note: twice.note, taken: [false, true] }),
      }),
      0,
    ];
    const twins = await purchase();
    right['two equal lines, the extra one reverted by hand since'] = [
      await item({
        name: 'Twins',
        purchase: twins.id,
        history: [
          { type: 'received', change: '10', at: 0, ofPurchase: true },
          { type: 'received', change: '10', at: 0, ofPurchase: true },
          { type: 'reverted', change: '-10', at: 5, reverts: 0, ofPurchase: true },
          {
            type: 'reverted',
            change: '-10',
            at: 10,
            reverts: 1,
            ofPurchase: true,
            note: twins.note,
          },
          { type: 'received', change: '10', at: 15, ofPurchase: true },
          { type: 'received', change: '10', at: 15, ofPurchase: true },
          { type: 'reverted', change: '-10', at: 20, reverts: 4, ofPurchase: true },
        ],
      }),
      10,
    ];
    const returned = await purchase();
    right['an extra receipt returned to the vendor by hand'] = [
      await item({
        name: 'Returned',
        purchase: returned.id,
        history: [
          { type: 'opening', change: '20', at: -5 },
          ...rounds({ count: 1, note: returned.note, taken: [false] }).map((movement) => ({
            ...movement,
            ...(movement.reverts === undefined ? {} : { reverts: movement.reverts + 1 }),
          })),
          { type: 'returned', change: '-10', at: 40 },
        ],
      }),
      20,
    ];

    for (const run of ['the repair', 'a re-run']) {
      await repair();
      for (const [label, [id, want]] of Object.entries({ ...wrong, ...right })) {
        expect(await balance(id), `${run}: ${label}`).toBe(want);
      }
    }
    await flow.expect(
      200,
      'the tube reads empty',
      'GET',
      `/app/stock-items/${wrong['three thirds']![0]}`,
    );
    flow.expectValue('out', '.data.stock_level', 'out');
  });
});
