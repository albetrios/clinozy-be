import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { carriedEventText } from '@/domains/app/sub-domains/billing/day-closes/day-closes.repository.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { runRepairMigrations } from '@/domains/app/__tests__/factories/app-repair.factory.js';

/** The repair at deploy, and its second pass beside the previous-release carry trigger (DC20). */
const REPAIRS = [
  '20261230092209_repair_stale_carried_openings.sql',
  '20261230110429_day_closes_carry_for_previous_release.sql',
];

/**
 * The open days the previous release left with a stale carried opening (iteration
 * fix-day-close-and-bill-form-2026-12-30-xgbp, bug 77, DC19): a day started before the day before it
 * was closed kept the older close's count. Each is damaged here as the old code left it (the carry
 * this release writes is taken back), the repair runs as a deploy runs it, and the API reads the
 * day right — a closed day, a recount, a day past the next closed one and a day whose later close
 * was reopened stay as they are, and a re-run changes nothing.
 */
describe('App — repair of carried openings left stale before the day-close fix (bug 77)', () => {
  const S = String(Date.now());
  const OPENING = '"\\(.data.opening_cash):\\(.data.opening_source)"';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branchCount = 0;

  const day = (offset: number) => calendarDay(fixture, offset);

  /** A branch of this run, so each test's days are its own; its id. */
  async function branch(name: string): Promise<string> {
    branchCount += 1;
    await flow.expect(200, `branch ${name}`, 'POST', '/app/branches', {
      name: `${name} ${branchCount} ${S}`,
      address_line_one: '12 Ring Road',
      area: name,
      city: 'Surat',
      postal_code: '395007',
      phone: '+919876543210',
      email: `repair.${branchCount}.${S}@fixture.example`,
    });
    return flow.last('.data.id');
  }

  /** Opens `date` — carried, or recounted at `recount`; its id. */
  async function openDay(branchId: string, date: string, recount?: number): Promise<string> {
    await flow.expect(200, `open ${date}`, 'POST', '/app/day-closes', {
      branch_id: branchId,
      close_date: date,
      ...(recount === undefined ? {} : { opening_source: 'recounted', opening_cash: recount }),
    });
    return flow.last('.data.id');
  }

  /** Records cash in on `date`. */
  async function cash(branchId: string, date: string, amount: number): Promise<void> {
    await flow.expect(200, `cash ${amount} on ${date}`, 'POST', '/app/payments', {
      kind: 'money_back',
      branch_id: branchId,
      splits: [{ mode: 'cash', amount }],
      paid_at: `${date}T10:00:00+05:30`,
    });
  }

  /** Closes a day at `counted`. */
  async function closeDay(id: string, counted: number): Promise<void> {
    await flow.expect(200, `close at ${counted}`, 'POST', `/app/day-closes/${id}/close`, {
      counted_cash: counted,
    });
  }

  /** A day's opening as `opening:source`. */
  async function opening(id: string): Promise<string> {
    await flow.expect(200, 'the day', 'GET', `/app/day-closes/${id}`);
    return flow.last(OPENING);
  }

  /** Puts a day's opening back to `amount` and takes back its carried lines — the old release's day. */
  async function asTheOldReleaseLeftIt(id: string, amount: number): Promise<void> {
    await operatorQuery`
      UPDATE app.day_closes SET opening_cash = ${amount} WHERE public_id = ${id}`;
    await operatorQuery`
      DELETE FROM app.day_close_events
      WHERE kind = 'carried'
        AND day_close_id = (SELECT id FROM app.day_closes WHERE public_id = ${id})`;
  }

  /** The deploy log line of a repair that changed `count` days. */
  const changed = (count: number) =>
    `NOTICE open days whose carried opening follows a later close now: ${count}`;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
  });

  afterAll(async () => {
    await app.close();
  });

  describe.each(REPAIRS)('%s', (REPAIR) => {
    it('the bug: an open day started before an earlier day closed takes its count, with its line — up to the next closed day', async () => {
      flow.as('owner');
      const chain = await branch('Chain');
      await closeDay(await openDay(chain, day(-5), 1000), 1000);
      const lateClose = await openDay(chain, day(-4));
      const recounted = await openDay(chain, day(-3), 700);
      const stale = await openDay(chain, day(-2));
      const closedStale = await openDay(chain, day(-1));
      await closeDay(closedStale, 1000);
      const afterClosed = await openDay(chain, day(0));
      await cash(chain, day(-4), 500);
      await closeDay(lateClose, 1500);
      expect.soft(await opening(stale), 'this release carries the late close').toBe('1500:carried');
      await asTheOldReleaseLeftIt(stale, 1000);
      expect.soft(await opening(stale), 'as the old release left it').toBe('1000:carried');

      // Another branch's open day on the same dates, carried from its own older close.
      const other = await branch('Other');
      await closeDay(await openDay(other, day(-5), 300), 300);
      const otherDay = await openDay(other, day(-2));

      const notices = await runRepairMigrations({ files: [REPAIR] });
      expect.soft(notices, 'the deploy log says how many').toContain(changed(1));
      expect.soft(await opening(stale), 'the late close’s count').toBe('1500:carried');
      flow.expectValue('its expected cash follows', '.data.expected_cash', 1500);
      flow.expectValue(
        'its log says so',
        '[.data.events[] | "\\(.kind):\\(.opening_cash)"] | join(" ")',
        'opened:1000 carried:1500',
      );
      flow.expectValue('by no one: the repair', '.data.events[-1].membership_id', 'null');
      flow.expectValue(
        'worded as this release words it',
        '.data.events[-1].text',
        carriedEventText({ countedCash: 1500, from: day(-4), was: 1000 }),
      );
      expect.soft(await opening(recounted), 'a recount stays').toBe('700:recounted');
      expect
        .soft(await opening(closedStale), 'a closed day stays: its cash was counted')
        .toBe('1000:carried');
      expect
        .soft(await opening(afterClosed), 'past the next closed day nothing moves')
        .toBe('1000:carried');
      expect
        .soft(await opening(otherDay), 'another branch keeps its own close')
        .toBe('300:carried');
    });

    it('a day whose later close was reopened since keeps the count it carried, as the release does', async () => {
      flow.as('owner');
      const kept = await branch('Kept');
      const earlier = await openDay(kept, day(-3), 100);
      const yesterday = await openDay(kept, day(-1));
      const today = await openDay(kept, day(0));
      await closeDay(earlier, 100);
      await cash(kept, day(-1), 50);
      await closeDay(yesterday, 150);
      await flow.expect(200, 'reopen yesterday', 'POST', `/app/day-closes/${yesterday}/reopen`, {
        reason: 'Recount',
      });
      expect.soft(await opening(today), 'the release keeps yesterday’s count').toBe('150:carried');

      const notices = await runRepairMigrations({ files: [REPAIR] });
      expect.soft(notices).toContain(changed(0));
      expect.soft(await opening(today), 'the repair too').toBe('150:carried');
      expect.soft(await opening(yesterday), 'the reopened day keeps its own').toBe('100:carried');
    });

    it('a re-run changes nothing', async () => {
      flow.as('owner');
      const again = await branch('Again');
      await closeDay(await openDay(again, day(-2), 200), 200);
      const late = await openDay(again, day(-1));
      const stale = await openDay(again, day(0));
      await cash(again, day(-1), 40);
      await closeDay(late, 240);
      await asTheOldReleaseLeftIt(stale, 200);
      expect.soft(await runRepairMigrations({ files: [REPAIR] })).toContain(changed(1));

      const stamps = async (): Promise<string> => {
        const rows = await operatorQuery<{ stamp: string }[]>`
          SELECT concat_ws('|', (SELECT max(updated_at) FROM app.day_closes),
            (SELECT count(*) FROM app.day_close_events), (SELECT sum(opening_cash) FROM app.day_closes)) AS stamp`;
        return rows[0]!.stamp;
      };
      const before = await stamps();
      expect.soft(await runRepairMigrations({ files: [REPAIR] })).toContain(changed(0));
      expect(await stamps()).toBe(before);
      expect(await opening(stale)).toBe('240:carried');
    });
  });
});
