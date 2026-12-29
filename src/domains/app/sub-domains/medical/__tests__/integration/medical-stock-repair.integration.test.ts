import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import { createAppFixture } from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

const REPAIR = '20261229091500_repair_stock_in_deleted_medicines.sql';

/**
 * Stock that bug 55 left in deleted medicines (iteration fix-lane-five-edge-cases-2026-12-29-yrxc,
 * LF15): each is damaged here as the old code damaged it, the repair migration runs, and the API
 * lists it right — a re-run then changes nothing.
 */
describe('Medical store — repair of stock in deleted medicines (fix-lane-five-edge-cases)', () => {
  const S = String(Date.now());
  const T = `r${S}`;

  let app: FastifyInstance;
  let flow: AppFlow;
  let maker = '';
  let supplier = '';

  /** Runs the repair in one transaction, as the runner does — under a role RLS applies to. */
  async function repair(): Promise<void> {
    const contents = await readFile(resolve(process.cwd(), 'migrations', REPAIR), 'utf8');
    const statements = contents
      .split(/\n--> statement-breakpoint\s*\n?/g)
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    await withOperatorTransaction(async (transaction) => {
      await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
      for (const statement of statements) await transaction.unsafe(statement);
    });
  }

  async function medicine(name: string, quantity: number, unitsPerPack = 1): Promise<string> {
    await flow.expect(200, `medicine ${name}`, 'POST', '/app/medicines', {
      name: `${name} ${T}`,
      manufacturer_id: maker,
      mrp: 100,
      units_per_pack: unitsPerPack,
      batches: quantity === 0 ? [] : [{ batch_number: 'A', expiry_month: '2030-01', quantity }],
    });
    return flow.last('.data.id');
  }

  /** Deletes it under its stock, as a pack that came back after the delete left it. */
  const damage = (id: string, at = 'now()') =>
    withOperatorTransaction((transaction) =>
      transaction.unsafe(
        `UPDATE app.medicines SET deleted_at = GREATEST(created_at, ${at}), delete_reason = 'mistake' WHERE public_id = '${id}'`,
      ),
    );

  /**
   * Packs received for a medicine deleted before: the old code counted each pack as one unit — its
   * batch then holds `held` units.
   */
  async function receivedAsUnits(
    name: string,
    packs: number,
    perPack: number,
    held = packs,
  ): Promise<string> {
    const id = await medicine(name, 0, perPack);
    await flow.expect(200, `order ${name}`, 'POST', '/app/medical-purchase-orders', {
      supplier_id: supplier,
      items: [{ medicine_id: id, quantity: packs, rate: 20 }],
    });
    const order = flow.last('.data.id');
    await flow.expect(200, 'receive', 'POST', `/app/medical-purchase-orders/${order}/receive`, {});
    await withOperatorTransaction(async (transaction) => {
      await transaction.unsafe(
        `UPDATE app.medicine_batches SET quantity = ${held} WHERE medicine_id = (SELECT id FROM app.medicines WHERE public_id = '${id}')`,
      );
      await transaction.unsafe(
        `UPDATE app.medicines SET quantity = ${held} WHERE public_id = '${id}'`,
      );
      await transaction.unsafe(
        `UPDATE app.medical_purchase_orders SET received_at = now() + interval '1 minute' WHERE public_id = '${order}'`,
      );
    });
    await damage(id);
    return id;
  }

  const stateOf = () => operatorQuery<
    { public_id: string; name: string; quantity: number; is_deleted: boolean; updated_at: Date }[]
  >`
    SELECT public_id, name, quantity, deleted_at IS NOT NULL AS is_deleted, updated_at
    FROM app.medicines ORDER BY id`;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    flow = new AppFlow(app, await createAppFixture(app)).as('owner');
    await flow.expect(200, 'a maker', 'POST', '/app/manufacturers', { name: `Sun ${T}` });
    maker = flow.last('.data.id');
    await flow.expect(200, 'a supplier', 'POST', '/app/suppliers', { name: `Agency ${T}` });
    supplier = flow.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('A-11: brings stocked ones back, renames a namesake, counts loose goods, leaves the rest', async () => {
    const plain = await medicine('Cetaphil', 3);
    const taken = await medicine('Kojic', 2);
    const empty = await medicine('Empty', 0);
    const live = await medicine('Live', 4);
    await damage(plain);
    await damage(taken);
    await damage(empty);
    await medicine('Kojic', 0);

    const loose = await receivedAsUnits('Paracetamol', 3, 10);
    const big = await receivedAsUnits('Vitamin', 120, 100);
    // 11,880 units more would pass the 9999 packs a batch holds
    const full = await receivedAsUnits('Zinc', 120, 100, 999_000);

    await repair();

    const after = new Map((await stateOf()).map((row) => [row.public_id, row]));
    const shown = (id: string) => {
      const row = after.get(id);
      return [row?.name, row?.quantity, row?.is_deleted];
    };
    expect(shown(plain)).toEqual([`Cetaphil ${T}`, 3, false]);
    expect(shown(taken)).toEqual([`Kojic ${T} (old ${taken.slice(-4).toUpperCase()})`, 2, false]);
    expect(shown(empty)).toEqual([`Empty ${T}`, 0, true]);
    expect(shown(live)).toEqual([`Live ${T}`, 4, false]);
    expect(shown(loose)).toEqual([`Paracetamol ${T}`, 30, false]);
    expect(shown(big), 'more than 9999 units').toEqual([`Vitamin ${T}`, 12_000, false]);
    expect(shown(full), 'a full batch keeps its count').toEqual([`Zinc ${T}`, 999_000, false]);
    await flow.expect(200, 'its batch too', 'GET', `/app/medicines/${loose}`);
    flow.expectValue('thirty', '.data.batches[0].quantity', 30);

    const before = await stateOf();
    await repair();
    expect(await stateOf(), 'a re-run changes nothing').toEqual(before);
  });
});
