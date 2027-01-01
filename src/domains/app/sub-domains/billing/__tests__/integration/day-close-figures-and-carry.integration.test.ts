import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { jsonQuery } from '@/tests/helpers/json-query.helper.js';
import {
  operatorQuery,
  waitForLockWait,
  type OperatorQuery,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import {
  runGlobalRetentionWorkerJob,
  runOrganizationScopedWorkerJob,
} from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { carriedEventText } from '@/domains/app/sub-domains/billing/day-closes/day-closes.repository.js';
import { findOrganizationsWithDaysToClose } from '@/domains/app/sub-domains/billing/day-closes/day-close-auto-close.repository.js';
import { runDayCloseAutoCloseJob } from '@/domains/app/sub-domains/billing/day-closes/workers/day-close-auto-close.processor.js';
import { DAY_CLOSE_AUTO_CLOSE_BELOW_ZERO_REASON } from '@/domains/app/sub-domains/billing/day-closes/workers/day-close-auto-close.constants.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  type AppFlowResponse,
  AppFlow,
  calendarDay,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  PREVIOUS_RELEASE_TRIGGER,
  setPreviousReleaseTriggers,
  withPreviousReleaseTriggers,
} from '@/domains/app/__tests__/factories/app-repair.factory.js';

/**
 * Day close — what a close keeps, the carried opening and the reopen window (iteration
 * fix-day-close-and-bill-form-2026-12-30-xgbp, bugs 77, 80 and 81; routes-final § 1 rev 2):
 *
 * - 80: a close refused when the expected cash moved after the counter read it, and the races of a
 *   payment, a second close and a double click with a close;
 * - 81: reopen only today and yesterday, each close's figures kept on its event (older events filled
 *   from their text, the previous release's filled from the day), and the auto-close leaving a day
 *   reopened in the last 24 hours alone;
 * - 77: a carried opening follows a close of an earlier day — through open days up to the next closed
 *   one, by a person or by the auto-close — an opening waits for a close in flight, and a payment
 *   moved between days cannot deadlock with the carry.
 *
 * Every situation of the plan's limit list has its own test; the races run two real writes at once
 * on the server, and the lock tests hold the lock on an operator connection, so they fail without
 * the lock they prove.
 */
describe('Day close — figures, the carried opening, the reopen window (bugs 77, 80, 81)', () => {
  const S = String(Date.now());
  const REASON = '.error.reason';
  /** A day's opening as `opening:source`. */
  const OPENING = '"\\(.data.opening_cash):\\(.data.opening_source)"';
  /** A day's events as `kind:counted:expected:reason:opening`, joined by spaces. */
  const EVENTS =
    '[.data.events[] | "\\(.kind):\\(.counted_cash):\\(.expected_cash):\\(.difference_reason):\\(.opening_cash)"] | join(" ")';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let branchCount = 0;

  /** 10:00 on `date` in the fixture's time zone (India). */
  const at = (date: string) => `${date}T10:00:00+05:30`;
  /** The fixture organization's day `offset` days from today. */
  const day = (offset: number) => calendarDay(fixture, offset);

  /** A branch of this run, so each test's days are its own; its id. */
  async function branch(name: string): Promise<string> {
    branchCount += 1;
    await flow.expect(200, `branch ${name}`, 'POST', '/app/branches', {
      name: `${name} ${S}`,
      address_line_one: '12 Ring Road',
      area: name,
      city: 'Surat',
      postal_code: '395007',
      phone: '+919876543210',
      email: `${name.toLowerCase().replaceAll(' ', '-')}.${branchCount}.${S}@fixture.example`,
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

  /** A `POST /app/payments` body: cash in (`money_back`) on `date`. */
  function cashIn(branchId: string, date: string, amount: number): Record<string, unknown> {
    return {
      kind: 'money_back',
      branch_id: branchId,
      splits: [{ mode: 'cash', amount }],
      paid_at: at(date),
    };
  }

  /** Records cash in on `date`; its id. */
  async function cash(branchId: string, date: string, amount: number): Promise<string> {
    await flow.expect(
      200,
      `cash ${amount} on ${date}`,
      'POST',
      '/app/payments',
      cashIn(branchId, date, amount),
    );
    return flow.last('.data.id');
  }

  /** Closes a day at `counted`. */
  async function closeDay(id: string, counted: number, extra: Record<string, unknown> = {}) {
    await flow.expect(200, `close at ${counted}`, 'POST', `/app/day-closes/${id}/close`, {
      counted_cash: counted,
      ...extra,
    });
  }

  /** Reads a day; its opening as `opening:source`. */
  async function opening(id: string): Promise<string> {
    await flow.expect(200, 'the day', 'GET', `/app/day-closes/${id}`);
    return flow.last(OPENING);
  }

  /** A day's internal id, for the operator's locks and rows. */
  async function internalId(publicId: string): Promise<number> {
    const [row] = await operatorQuery<Array<{ id: string }>>`
      SELECT id FROM app.day_closes WHERE public_id = ${publicId}`;
    return Number(row?.id);
  }

  /** Every day of a branch, oldest first, as `date:opening:source:status`. */
  async function branchDays(branchId: string): Promise<string> {
    await flow.expect(
      200,
      'the branch days',
      'GET',
      `/app/day-closes?branch_id=${branchId}&limit=100&order=asc`,
    );
    return flow.last(
      '[.data[] | "\\(.close_date):\\(.opening_cash):\\(.opening_source):\\(.status)"] | join(" ")',
    );
  }

  /** The sweep's organizations, then the fixture organization's auto-close job. */
  async function runAutoClose(): Promise<{ swept: boolean; closedCount: number }> {
    const organizationPublicId = fixture.organization.publicId;
    const due = await runGlobalRetentionWorkerJob((databaseHandle) =>
      findOrganizationsWithDaysToClose(databaseHandle),
    );
    const result = await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) =>
        runDayCloseAutoCloseJob({ databaseHandle, organizationPublicId }),
    });
    return { swept: due.includes(organizationPublicId), closedCount: result.closedCount };
  }

  /** `status:reason` of an answer (`ok` for no reason). */
  function outcome(response: AppFlowResponse): string {
    return `${response.status}:${jsonQuery(response.body, '.error.reason // "ok"')}`;
  }

  /**
   * The previous release's day-close triggers: they fill an event's figures and carry a close, so
   * while they are on a test of this release's own figures or carry passes without them. Off for
   * the suite; on only where a test replays the previous release.
   */
  const PREVIOUS_RELEASE_TRIGGERS = [
    PREVIOUS_RELEASE_TRIGGER.dayCloseEventFigures,
    PREVIOUS_RELEASE_TRIGGER.dayCloseCarry,
  ];

  /** Runs `work` as the previous release meets this one: its triggers on. */
  const asThePreviousReleaseMeetsThisOne = (work: () => Promise<void>) =>
    withPreviousReleaseTriggers({ triggers: PREVIOUS_RELEASE_TRIGGERS, enabled: true, work });

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    await setPreviousReleaseTriggers({ triggers: PREVIOUS_RELEASE_TRIGGERS, enabled: false });
  });

  afterAll(async () => {
    await setPreviousReleaseTriggers({ triggers: PREVIOUS_RELEASE_TRIGGERS, enabled: true });
    await app.close();
  });

  it('81: the auto-close leaves a day reopened in the last 24 hours alone — the sweep and the job', async () => {
    flow.as('owner');
    const grace = await branch('Grace');
    const reopenedLately = await openDay(grace, day(-2), 100);
    await operatorQuery`
      INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, occurred_at)
      VALUES (${generatePublicId('dayCloseEvent')}, ${fixture.organization.id},
        ${await internalId(reopenedLately)}, 'reopened', 'An entry is wrong', now() - interval '1 hour')`;
    const first = await runAutoClose();
    expect.soft(first.swept, 'the sweep passes over a day reopened an hour ago').toBe(false);
    expect.soft(first.closedCount, 'the job closes nothing').toBe(0);

    const reopenedLongAgo = await openDay(grace, day(-3), 100);
    await operatorQuery`
      INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, occurred_at)
      VALUES (${generatePublicId('dayCloseEvent')}, ${fixture.organization.id},
        ${await internalId(reopenedLongAgo)}, 'reopened', 'An entry is wrong', now() - interval '25 hours')`;
    const second = await runAutoClose();
    expect.soft(second.swept, 'a day reopened 25 hours ago is due').toBe(true);
    expect
      .soft(await branchDays(grace), 'the older day closed, the reopened one left open')
      .toBe(`${day(-3)}:100:recounted:closed ${day(-2)}:100:recounted:open`);
  });

  it('80: a close refused when the expected cash moved while the drawer was counted', async () => {
    flow.as('owner');
    const north = await branch('North');
    const today = await openDay(north, day(0), 2000);
    await flow.expect(200, 'the day as the counter reads it', 'GET', `/app/day-closes/${today}`);
    const seen = Number(flow.last('.data.expected_cash'));
    expect.soft(seen, 'the expected cash on screen').toBe(2000);
    await cash(north, day(0), 500);
    await flow.expect(
      409,
      'close on the screen of before',
      'POST',
      `/app/day-closes/${today}/close`,
      {
        counted_cash: 1980,
        difference_reason: 'Short by 20',
        expected_cash: seen,
      },
    );
    flow.expectValue('refused: the cash moved', REASON, 'expected_cash_moved');
    flow.expectValue(
      'the detail names the expected cash now',
      '.error.detail | contains("2,500.00")',
      true,
    );
    await flow.expect(200, 'nothing written', 'GET', `/app/day-closes/${today}`);
    flow.expectValue(
      'still open, no close',
      '[.data.status, (.data.events | map(.kind) | join("+"))] | join(",")',
      'open,opened+recounted',
    );
    await closeDay(today, 2480, { difference_reason: 'Short by 20', expected_cash: 2500 });
    flow.expectValue(
      'closed on the expected cash it read again',
      '"\\(.data.expected_cash):\\(.data.counted_cash):\\(.data.difference)"',
      '2500:2480:-20',
    );
    flow.expectValue(
      'the close keeps its figures',
      '.data.events[-1] | "\\(.kind):\\(.counted_cash):\\(.expected_cash):\\(.difference_reason)"',
      'closed:2480:2500:Short by 20',
    );

    const older = await branch('Older client');
    const olderDay = await openDay(older, day(0), 700);
    await closeDay(olderDay, 700);
    flow.expectValue(
      'a close without the expected cash closes as before',
      '"\\(.data.status):\\(.data.expected_cash)"',
      'closed:700',
    );
  });

  it('80: cash recorded and the day closed at the same moment — one wins, never both', async () => {
    flow.as('owner');
    const east = await branch('East');
    const today = await openDay(east, day(0), 1000);
    const [payment, close] = await Promise.all([
      flow.call('POST', '/app/payments', cashIn(east, day(0), 300)),
      flow.call('POST', `/app/day-closes/${today}/close`, {
        counted_cash: 1000,
        expected_cash: 1000,
      }),
    ]);
    const both = `${outcome(payment)} ${outcome(close)}`;
    expect
      .soft(['200:ok 409:expected_cash_moved', '409:day_closed 200:ok'], `one wins: ${both}`)
      .toContain(both);
    await flow.expect(200, 'the day after both', 'GET', `/app/day-closes/${today}`);
    flow.expectValue(
      'the day agrees with the winner',
      '"\\(.data.status):\\(.data.expected_cash)"',
      payment.status === 200 ? 'open:1300' : 'closed:1000',
    );
  });

  it('80: two closes at once and a double click — one close', async () => {
    flow.as('owner');
    const south = await branch('South');
    const today = await openDay(south, day(0), 400);
    const [first, second] = await Promise.all([
      flow.call('POST', `/app/day-closes/${today}/close`, {
        counted_cash: 400,
        expected_cash: 400,
      }),
      flow.call('POST', `/app/day-closes/${today}/close`, {
        counted_cash: 400,
        expected_cash: 400,
      }),
    ]);
    expect
      .soft([outcome(first), outcome(second)].sort(), 'one closes, the other is told')
      .toEqual(['200:ok', '409:transition_not_allowed']);

    const west = await branch('West');
    const westDay = await openDay(west, day(0), 400);
    const key = `double-click-${S}`;
    const body = { counted_cash: 400, expected_cash: 400 };
    const [click, again] = await Promise.all([
      flow.call('POST', `/app/day-closes/${westDay}/close`, body, { idempotencyKey: key }),
      flow.call('POST', `/app/day-closes/${westDay}/close`, body, { idempotencyKey: key }),
    ]);
    // The second click gets the first answer again, or the key's own conflict — the first is still
    // running, or both claimed the key at once (`conflict`, no reason) — never a second close
    // refused as `transition_not_allowed`.
    const answers = [click, again]
      .map((response) =>
        response.status === 200
          ? '200'
          : `${response.status}:${String(jsonQuery(response.body, '.error.code'))}:${String(jsonQuery(response.body, '.error.reason // "none"'))}`,
      )
      .sort();
    expect
      .soft(
        [
          ['200', '200'],
          ['200', '409:conflict_in_flight:none'],
          ['200', '409:conflict:none'],
        ],
        'a double click is answered once',
      )
      .toContainEqual(answers);
    const replay = await flow.call('POST', `/app/day-closes/${westDay}/close`, body, {
      idempotencyKey: key,
    });
    expect.soft(replay.status, 'a retry after the answer replays it').toBe(200);
    await flow.expect(200, 'the day', 'GET', `/app/day-closes/${westDay}`);
    flow.expectValue('one close event', '[.data.events[] | select(.kind == "closed")] | length', 1);
  });

  it('77: two people start the same past day at once — one day; the other is told', async () => {
    for (const [first, second] of [
      ['owner', 'admin'],
      ['owner', 'owner'],
    ] as Array<[AppFixtureRole, AppFixtureRole]>) {
      flow.as('owner');
      const north = await branch(`North ${first} ${second}`);
      const body = { branch_id: north, close_date: day(-1) };
      const answers = await Promise.all([
        new AppFlow(app, fixture).as(first).call('POST', '/app/day-closes', body),
        new AppFlow(app, fixture).as(second).call('POST', '/app/day-closes', body),
      ]);
      expect
        .soft(answers.map(outcome).sort(), `${first} and ${second}: one starts it, one is told`)
        .toEqual(['200:ok', '409:record_already_exists']);
      await flow.expect(
        200,
        'the day',
        'GET',
        `/app/day-closes?branch_id=${north}&close_date_from=${day(-1)}&close_date_to=${day(-1)}`,
      );
      flow.expectValue(`${first} and ${second}: one day`, '.data | length', 1);
    }
  });

  it('81: reopen only today and yesterday, by the roles that reopen; each close keeps its figures', async () => {
    flow.as('owner');
    const reopen = await branch('Reopen');
    const old = await openDay(reopen, day(-2), 300);
    await closeDay(old, 300);
    await flow.expect(
      422,
      'reopen the day before yesterday',
      'POST',
      `/app/day-closes/${old}/reopen`,
      {
        reason: 'An entry is wrong',
      },
    );
    flow.expectValue('too old to reopen', REASON, 'reopen_too_old');
    await flow.expect(200, 'still closed', 'GET', `/app/day-closes/${old}`);
    flow.expectValue('nothing changed', '"\\(.data.status):\\(.data.counted_cash)"', 'closed:300');

    const yesterday = await openDay(reopen, day(-1), 1000);
    await closeDay(yesterday, 900, { difference_reason: 'Taxi for Bharat', expected_cash: 1000 });
    flow.as('front_desk');
    await flow.expect(
      403,
      'the front desk does not reopen',
      'POST',
      `/app/day-closes/${yesterday}/reopen`,
      {
        reason: 'x',
      },
    );
    flow.as('owner');
    await flow.expect(200, 'reopen yesterday', 'POST', `/app/day-closes/${yesterday}/reopen`, {
      reason: 'An entry is wrong',
    });
    await closeDay(yesterday, 1000, { expected_cash: 1000 });
    flow.expectValue(
      'both closes keep their count, expected cash and reason',
      EVENTS,
      'opened:null:null:null:1000 recounted:null:null:null:1000 closed:900:1000:Taxi for Bharat:null reopened:null:null:null:null closed:1000:1000:null:null',
    );

    const today = await openDay(reopen, day(0), 50);
    await closeDay(today, 50);
    await flow.expect(200, 'reopen today', 'POST', `/app/day-closes/${today}/reopen`, {
      reason: 'Recount',
    });
  });

  it('81: a reopen while the auto-close runs — both finish, no count lost', async () => {
    flow.as('owner');
    const race = await branch('Race');
    const yesterday = await openDay(race, day(-1), 600);
    await closeDay(yesterday, 550, { difference_reason: 'Change given', expected_cash: 600 });
    const older = await openDay(race, day(-4), 200);
    const [reopened] = await Promise.all([
      flow.call('POST', `/app/day-closes/${yesterday}/reopen`, { reason: 'An entry is wrong' }),
      runAutoClose(),
    ]);
    expect.soft(outcome(reopened), 'the reopen').toBe('200:ok');
    await flow.expect(200, 'yesterday', 'GET', `/app/day-closes/${yesterday}`);
    flow.expectValue('open again', '.data.status', 'open');
    flow.expectValue(
      'its close kept on the event',
      '[.data.events[] | select(.kind == "closed") | "\\(.counted_cash):\\(.expected_cash):\\(.difference_reason)"] | join(" ")',
      '550:600:Change given',
    );
    await flow.expect(200, 'the older day', 'GET', `/app/day-closes/${older}`);
    flow.expectValue(
      'the job closed the older day',
      '"\\(.data.status):\\(.data.close_kind)"',
      'closed:auto',
    );
  });

  it('81: older events are filled from their text once; the previous release writes them with figures', async () => {
    await asThePreviousReleaseMeetsThisOne(async () => {
      flow.as('owner');
      const history = await branch('History');
      const yesterday = await openDay(history, day(-1), 3000);
      await closeDay(yesterday, 2900, { difference_reason: 'Taxi', expected_cash: 3000 });
      const id = await internalId(yesterday);
      const organization = fixture.organization.id;
      // Events as the previous release wrote them: figures only in the text.
      await operatorQuery`
        INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, counted_cash)
        VALUES
          (${generatePublicId('dayCloseEvent')}, ${organization}, ${id}, 'closed', 'Counted ₹1,02,900.00, expected ₹1,03,000.00', 0),
          (${generatePublicId('dayCloseEvent')}, ${organization}, ${id}, 'auto_closed', 'Auto-closed: counted ₹0.00, expected ₹-500.00', 0),
          (${generatePublicId('dayCloseEvent')}, ${organization}, ${id}, 'auto_closed', 'Auto-closed: counted as expected ₹3,000.00', 0)`;
      await operatorQuery`
        INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, opening_cash)
        VALUES (${generatePublicId('dayCloseEvent')}, ${organization}, ${id}, 'recounted', 'Recounted ₹2,500.00 (carried ₹2,000.00)', 0)`;
      await operatorQuery`
        UPDATE app.day_close_events SET counted_cash = NULL, opening_cash = NULL
        WHERE day_close_id = ${id} AND text IN (
          'Counted ₹1,02,900.00, expected ₹1,03,000.00',
          'Auto-closed: counted ₹0.00, expected ₹-500.00',
          'Auto-closed: counted as expected ₹3,000.00',
          'Recounted ₹2,500.00 (carried ₹2,000.00)')`;
      const migration = readFileSync(
        'migrations/20261230075717_day_close_event_figures.sql',
        'utf8',
      );
      const fill = migration.slice(
        migration.indexOf('UPDATE app.day_close_events AS event'),
        migration.indexOf('AND event.opening_cash IS NULL;') +
          'AND event.opening_cash IS NULL;'.length,
      );
      await operatorQuery.unsafe(fill);
      await operatorQuery.unsafe(fill);
      const filled = await operatorQuery<Array<{ line: string }>>`
        SELECT concat_ws(':', kind, counted_cash, expected_cash, opening_cash) AS line
        FROM app.day_close_events WHERE day_close_id = ${id} AND created_by_user_id IS NULL ORDER BY id`;
      expect
        .soft(
          filled.map((row) => row.line),
          'each figure from its own text, run twice',
        )
        .toEqual([
          'closed:102900.00:103000.00',
          'auto_closed:0.00:-500.00',
          'auto_closed:3000.00:3000.00',
          'recounted:2500.00',
        ]);

      // The previous release writes a close event with no figures, after its day.
      await operatorQuery`
        INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text)
        VALUES (${generatePublicId('dayCloseEvent')}, ${organization}, ${id}, 'closed', 'Counted ₹2,900.00, expected ₹3,000.00')`;
      const [previous] = await operatorQuery<Array<{ line: string }>>`
        SELECT concat_ws(':', counted_cash, expected_cash, difference_reason) AS line
        FROM app.day_close_events WHERE day_close_id = ${id} ORDER BY id DESC LIMIT 1`;
      expect
        .soft(previous?.line, "the previous release's close takes its day's figures")
        .toBe('2900.00:3000.00:Taxi');
    });
  });

  it('77: a close carries its count to the later open days with a carried opening, up to the next closed day', async () => {
    flow.as('owner');
    const carry = await branch('Carry');
    const first = await openDay(carry, day(-7), 1000);
    await closeDay(first, 1000);
    const carriedDay = await openDay(carry, day(-6));
    const recountedDay = await openDay(carry, day(-5), 700);
    const laterCarried = await openDay(carry, day(-4));
    const closedLater = await openDay(carry, day(-3), 400);
    await closeDay(closedLater, 400);
    const afterClosed = await openDay(carry, day(-2));
    expect.soft(await opening(laterCarried), 'carried from the first close').toBe('1000:carried');
    expect.soft(await opening(afterClosed), 'carried from the later close').toBe('400:carried');

    await closeDay(carriedDay, 1200, { difference_reason: 'Found 200', expected_cash: 1000 });
    expect
      .soft(await branchDays(carry), 'the count follows until the next closed day')
      .toBe(
        [
          `${day(-7)}:1000:recounted:closed`,
          `${day(-6)}:1000:carried:closed`,
          `${day(-5)}:700:recounted:open`,
          `${day(-4)}:1200:carried:open`,
          `${day(-3)}:400:recounted:closed`,
          `${day(-2)}:400:carried:open`,
        ].join(' '),
      );
    await flow.expect(200, 'the carried day', 'GET', `/app/day-closes/${laterCarried}`);
    flow.expectValue(
      'its log says so, by who closed',
      '.data.events | map("\\(.kind):\\(.opening_cash):\\(.membership_id != null)") | join(" ")',
      'opened:1000:true carried:1200:true',
    );
    await flow.expect(200, 'the recounted day', 'GET', `/app/day-closes/${recountedDay}`);
    flow.expectValue(
      'a recount keeps its opening',
      '.data.events | map(.kind) | join("+")',
      'opened+recounted',
    );
  });

  /**
   * Runs `work` as the previous release writes in production: the application role, in the
   * organization's context — row-level security and the function grants apply (the operator, a
   * member of the owner role, would pass where the release fails).
   */
  async function asThePreviousRelease(
    work: (transaction: OperatorQuery) => Promise<unknown>,
  ): Promise<void> {
    await withOperatorTransaction(async (transaction) => {
      await transaction.unsafe('SET LOCAL ROLE clinozy_be_app');
      await transaction`
        SELECT set_config('app.current_organization_public_id', ${fixture.organization.publicId}, true)`;
      await work(transaction);
    });
  }

  /** A day's `carried` lines, oldest first, as `text · by member`. */
  async function carriedLines(id: string): Promise<string> {
    await flow.expect(200, 'the day', 'GET', `/app/day-closes/${id}`);
    return flow.last(
      '[.data.events[] | select(.kind == "carried") | "\\(.text) · \\(.membership_id != null)"] | join(" | ")',
    );
  }

  it("77: the previous release's close carries and its reopen re-carries, as this release's do (rollout, rollback)", async () => {
    await asThePreviousReleaseMeetsThisOne(async () => {
      flow.as('owner');
      const owner = fixture.members.owner;
      const rollout = await branch('Rollout');
      await closeDay(await openDay(rollout, day(-3), 1000), 1000);
      const middle = await openDay(rollout, day(-2));
      const last = await openDay(rollout, day(-1));
      const closeAsThePreviousRelease = (id: string, counted: number) =>
        asThePreviousRelease(
          (transaction) => transaction`
            UPDATE app.day_closes
            SET status = 'closed', counted_cash = ${counted}, expected_cash = 1000,
              difference_reason = 'Found', close_kind = 'manual', closed_at = now(),
              closed_by_membership_id = ${owner.membershipId}, updated_by_user_id = ${owner.userId},
              updated_at = GREATEST(created_at, now())
            WHERE public_id = ${id} AND organization_id = ${fixture.organization.id}`,
        );
      const reopenAsThePreviousRelease = (id: string) =>
        asThePreviousRelease(
          (transaction) => transaction`
            UPDATE app.day_closes
            SET status = 'open', counted_cash = NULL, expected_cash = NULL, difference_reason = NULL,
              close_kind = NULL, closed_at = NULL, closed_by_membership_id = NULL,
              updated_by_user_id = ${owner.userId}, updated_at = GREATEST(created_at, now())
            WHERE public_id = ${id} AND organization_id = ${fixture.organization.id}`,
        );

      // During the rollout the previous release closes the middle day; it carries nothing itself.
      await closeAsThePreviousRelease(middle, 1800);
      expect
        .soft(await opening(last), 'the later carried day takes its count')
        .toBe('1800:carried');
      expect
        .soft(
          await carriedLines(last),
          'with its line, worded as this release words it, by who closed',
        )
        .toBe(`${carriedEventText({ countedCash: 1800, from: day(-2), was: 1000 })} · true`);

      // After a rollback: the later day is closed; the middle one is reopened (it re-reads the same
      // close before it) and closed again at 2000 — a closed day keeps its opening — and then the
      // later day is reopened: it takes the count it missed, by who reopened it.
      await closeDay(last, 1800, { expected_cash: 1800 });
      await reopenAsThePreviousRelease(middle);
      expect.soft(await opening(middle), 'nothing missed: the same count').toBe('1000:carried');
      expect.soft(await carriedLines(middle), 'and no line').toBe('');
      await closeAsThePreviousRelease(middle, 2000);
      expect.soft(await opening(last), 'a closed day is never changed').toBe('1800:carried');
      await reopenAsThePreviousRelease(last);
      expect
        .soft(await opening(last), 'the reopened day takes the count it missed')
        .toBe('2000:carried');
      expect
        .soft(await carriedLines(last), 'one line per carry, each by its member')
        .toBe(
          [
            `${carriedEventText({ countedCash: 1800, from: day(-2), was: 1000 })} · true`,
            `${carriedEventText({ countedCash: 2000, from: day(-2), was: 1800 })} · true`,
          ].join(' | '),
        );
    });
  });

  it("77: the previous release's auto-close of two days in one run closes the second on the first's count", async () => {
    await asThePreviousReleaseMeetsThisOne(async () => {
      flow.as('owner');
      const backlog = await branch('Backlog');
      await closeDay(await openDay(backlog, day(-5), 100), 100);
      const first = await openDay(backlog, day(-4));
      const second = await openDay(backlog, day(-3));
      const third = await openDay(backlog, day(-2));
      await cash(backlog, day(-4), 150);
      // The previous release's job: each due day of the branch in date order, in one transaction —
      // taken `FOR UPDATE`, its expected cash from its opening and its money, closed as counted.
      await asThePreviousRelease(async (transaction) => {
        for (const [id, received] of [
          [first, 150],
          [second, 0],
        ] as const) {
          const [held] = await transaction<Array<{ opening: string }>>`
            SELECT opening_cash AS opening FROM app.day_closes WHERE public_id = ${id} AND organization_id = ${fixture.organization.id} FOR UPDATE`;
          const expected = Number(held?.opening) + received;
          await transaction`
            UPDATE app.day_closes
            SET status = 'closed', expected_cash = ${expected}, counted_cash = ${expected},
              difference_reason = NULL, close_kind = 'auto', closed_at = now(),
              updated_at = GREATEST(created_at, now())
            WHERE public_id = ${id} AND organization_id = ${fixture.organization.id}`;
        }
      });
      expect
        .soft(await branchDays(backlog), 'the second day opens and closes on the first one’s count')
        .toBe(
          [
            `${day(-5)}:100:recounted:closed`,
            `${day(-4)}:100:carried:closed`,
            `${day(-3)}:250:carried:closed`,
            `${day(-2)}:250:carried:open`,
          ].join(' '),
        );
      await flow.expect(200, 'the second day', 'GET', `/app/day-closes/${second}`);
      flow.expectValue('closed at that count', '.data.counted_cash', 250);
      const fromTheFirst = `${carriedEventText({ countedCash: 250, from: day(-4), was: 100 })} · false`;
      expect.soft(await carriedLines(second), 'its line, by no one: the job').toBe(fromTheFirst);
      expect
        .soft(
          await carriedLines(third),
          'the day after it too, once — the second close finds it carried',
        )
        .toBe(fromTheFirst);
    });
  });

  it("77: this release's close with the previous release's triggers on writes the same log — one line per later day", async () => {
    const closeAndRead = async (name: string) => {
      flow.as('owner');
      const same = await branch(name);
      await closeDay(await openDay(same, day(-4), 1000), 1000);
      const counted = await openDay(same, day(-3));
      const later = [await openDay(same, day(-2)), await openDay(same, day(-1))];
      await cash(same, day(-3), 300);
      await closeDay(counted, 1300, { expected_cash: 1300 });
      return Promise.all(later.map((id) => carriedLines(id)));
    };
    const off = await closeAndRead('Same off');
    let on: string[] = [];
    await asThePreviousReleaseMeetsThisOne(async () => {
      on = await closeAndRead('Same on');
    });
    const line = `${carriedEventText({ countedCash: 1300, from: day(-3), was: 1000 })} · true`;
    expect.soft(off, 'this release alone').toEqual([line, line]);
    expect.soft(on, 'with the triggers on: the same, never twice').toEqual(off);
  });

  it("77: a close that waits on two later days in turn waits on each in its own statement — it lands (the previous release's triggers on)", async () => {
    // Each wait stays under the 3 s lock wait, and the two together pass the 5 s statement limit:
    // waited inside the one status update, the close would time out (504) where it is a slow 200.
    // 2.6 s leaves each wait about 400 ms below the lock wait on a busy runner (review).
    const holdMilliseconds = 2_600;
    const pause = (milliseconds: number) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds));
    await asThePreviousReleaseMeetsThisOne(async () => {
      flow.as('owner');
      const slow = await branch('Slow saves');
      await closeDay(await openDay(slow, day(-4), 100), 100);
      const closing = await openDay(slow, day(-3));
      const later = [await openDay(slow, day(-2)), await openDay(slow, day(-1))];
      const [firstId, secondId] = await Promise.all(later.map((id) => internalId(id)));
      // Two saves on the later days hold them FOR SHARE, as a payment does: the first until the
      // close has waited on it a while, the second as long again once the first is gone.
      let firstGone!: () => void;
      const afterFirst = new Promise<void>((resolve) => {
        firstGone = resolve;
      });
      let secondTaken!: () => void;
      const secondHeld = new Promise<void>((resolve) => {
        secondTaken = resolve;
      });
      const second = withOperatorTransaction(async (transaction) => {
        await transaction`SELECT id FROM app.day_closes WHERE id = ${secondId} FOR SHARE`;
        secondTaken();
        await afterFirst;
        await pause(holdMilliseconds);
      });
      await secondHeld;
      const { close } = await withOperatorTransaction(async (transaction) => {
        await transaction`SELECT id FROM app.day_closes WHERE id = ${firstId} FOR SHARE`;
        const pending = flow.call('POST', `/app/day-closes/${closing}/close`, {
          counted_cash: 250,
          difference_reason: 'Found',
        });
        await waitForLockWait({
          tableName: 'day_closes',
          failureMessage: 'the close did not wait for the first later day',
        });
        await pause(holdMilliseconds);
        return { close: pending };
      });
      firstGone();
      await second;
      expect.soft(outcome(await close), 'closed, slowly').toBe('200:ok');
      expect
        .soft(await Promise.all(later.map((id) => opening(id))), 'both later days carried')
        .toEqual(['250:carried', '250:carried']);
    });
  });

  it('77: the bug — yesterday closed after today started takes today along (the person, then the auto-close)', async () => {
    flow.as('owner');
    const bug = await branch('Bug');
    const before = await openDay(bug, day(-3), 2000);
    await closeDay(before, 2000);
    await cash(bug, day(-1), 3000);
    const today = await openDay(bug, day(0));
    expect.soft(await opening(today), 'today started from the close before').toBe('2000:carried');
    const yesterday = await openDay(bug, day(-1));
    await closeDay(yesterday, 5000, { expected_cash: 5000 });
    expect
      .soft(await opening(today), "today's opening follows yesterday's count")
      .toBe('5000:carried');

    const job = await branch('Job');
    const start = await openDay(job, day(-5), 2000);
    await closeDay(start, 2000);
    await cash(job, day(-3), 3000);
    const jobToday = await openDay(job, day(0));
    expect
      .soft(await opening(jobToday), 'today started from the close before')
      .toBe('2000:carried');
    await runAutoClose();
    expect
      .soft(await opening(jobToday), 'the auto-close of the unopened day carries too')
      .toBe('5000:carried');
    await flow.expect(200, 'today', 'GET', `/app/day-closes/${jobToday}`);
    flow.expectValue(
      'carried by the server',
      '.data.events[-1] | "\\(.kind):\\(.opening_cash):\\(.membership_id)"',
      'carried:5000:null',
    );
  });

  it('82: the auto-close of a day below zero keeps its expected cash, its ₹0 count and why on its event', async () => {
    flow.as('owner');
    const below = await branch('Below');
    const short = await openDay(below, day(-3), 100);
    await flow.expect(200, 'cash out ₹600', 'POST', '/app/payments', {
      kind: 'expense',
      branch_id: below,
      payee_name: `Plumber ${S}`,
      expense_category: 'maintenance',
      splits: [{ mode: 'cash', amount: 600 }],
      paid_at: at(day(-3)),
    });
    await runAutoClose();
    await flow.expect(200, 'the day', 'GET', `/app/day-closes/${short}`);
    flow.expectValue(
      'closed by the server: ₹0 counted against −₹500, a gap of ₹500',
      '"\\(.data.close_kind):\\(.data.counted_cash):\\(.data.expected_cash):\\(.data.difference)"',
      'auto:0:-500:500',
    );
    flow.expectValue(
      'its event keeps the figures and why',
      '.data.events[-1] | "\\(.kind):\\(.counted_cash):\\(.expected_cash):\\(.difference_reason)"',
      `auto_closed:0:-500:${DAY_CLOSE_AUTO_CLOSE_BELOW_ZERO_REASON}`,
    );
  });

  it('77: an opening read while the day before closes waits for its count — held, and two real saves', async () => {
    flow.as('owner');
    const held = await branch('Held');
    const before = await openDay(held, day(-3), 1000);
    await closeDay(before, 1000);
    const yesterday = await openDay(held, day(-1));
    const yesterdayId = await internalId(yesterday);
    const { opened } = await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.day_closes WHERE id = ${yesterdayId} FOR UPDATE`;
      await transaction`
        UPDATE app.day_closes SET status = 'closed', expected_cash = 1000, counted_cash = 1500,
          difference_reason = 'Found 500', close_kind = 'manual', closed_at = now()
        WHERE id = ${yesterdayId}`;
      const pending = flow.call('POST', '/app/day-closes', { branch_id: held, close_date: day(0) });
      await waitForLockWait({
        tableName: 'day_closes',
        failureMessage: 'the opening did not wait for the close in flight',
      });
      return { opened: pending };
    });
    const answer = await opened;
    expect
      .soft(jsonQuery(answer.body, OPENING), 'the opening is the count of the close it waited for')
      .toBe('1500:carried');

    const real = await branch('Real');
    const realBefore = await openDay(real, day(-3), 800);
    await closeDay(realBefore, 800);
    const realYesterday = await openDay(real, day(-1));
    const [close, open] = await Promise.all([
      flow.call('POST', `/app/day-closes/${realYesterday}/close`, {
        counted_cash: 900,
        difference_reason: 'Found 100',
      }),
      flow.call('POST', '/app/day-closes', { branch_id: real, close_date: day(0) }),
    ]);
    expect.soft(`${outcome(close)} ${outcome(open)}`, 'both saves').toBe('200:ok 200:ok');
    expect
      .soft(
        await opening(jsonQuery(open.body, '.data.id')),
        "today's opening is yesterday's count, in either order",
      )
      .toBe('900:carried');
  });

  it('77: a payment moved to an earlier day locks the days in date order — no deadlock with a close', async () => {
    flow.as('owner');
    const order = await branch('Order');
    const yesterday = await openDay(order, day(-1), 100);
    const today = await openDay(order, day(0), 100);
    const payment = await cash(order, day(0), 100);
    const yesterdayId = await internalId(yesterday);
    const todayId = await internalId(today);
    const { moved, todayFree } = await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.day_closes WHERE id = ${yesterdayId} FOR UPDATE`;
      const pending = flow.call('PATCH', `/app/payments/${payment}`, { paid_at: at(day(-1)) });
      await waitForLockWait({
        tableName: 'day_closes',
        failureMessage: 'the payment edit did not wait for the earlier day',
      });
      let free = true;
      try {
        await operatorQuery`SELECT id FROM app.day_closes WHERE id = ${todayId} FOR UPDATE NOWAIT`;
      } catch {
        free = false;
      }
      return { moved: pending, todayFree: free };
    });
    expect.soft(todayFree, 'while it waits for the earlier day it holds no later one').toBe(true);
    expect.soft(outcome(await moved), 'the payment moved').toBe('200:ok');

    const real = await branch('Order real');
    const realYesterday = await openDay(real, day(-1), 100);
    await openDay(real, day(0));
    const realPayment = await cash(real, day(0), 100);
    // A reason rides along, so the close counts in either order (a matching count drops it): close
    // first → the move finds the day closed; move first → the close takes yesterday with the payment.
    const [close, move] = await Promise.all([
      flow.call('POST', `/app/day-closes/${realYesterday}/close`, {
        counted_cash: 100,
        difference_reason: 'Counted before the move',
      }),
      flow.call('PATCH', `/app/payments/${realPayment}`, { paid_at: at(day(-1)) }),
    ]);
    const both = `${outcome(close)} ${outcome(move)}`;
    expect.soft(['200:ok 409:day_closed', '200:ok 200:ok'], `no deadlock: ${both}`).toContain(both);
  });

  it('77: a day reopened takes the count of a close it missed while it was closed; a recount stays', async () => {
    flow.as('owner');
    const missed = await branch('Missed');
    await closeDay(await openDay(missed, day(-2), 100), 100);
    const yesterday = await openDay(missed, day(-1));
    await cash(missed, day(-1), 50);
    const today = await openDay(missed, day(0));
    await closeDay(today, 100);
    await closeDay(yesterday, 150);
    expect.soft(await opening(today), 'closed: the carry stops before it').toBe('100:carried');
    await flow.expect(200, 'reopen today', 'POST', `/app/day-closes/${today}/reopen`, {
      reason: 'Recount after yesterday',
    });
    expect.soft(await opening(today), "reopened: yesterday's count").toBe('150:carried');
    flow.expectValue(
      'its log',
      '[.data.events[] | .kind] | join(",")',
      'opened,closed,reopened,carried',
    );
    flow.expectValue(
      'the carried line',
      '[.data.events[] | select(.kind == "carried") | .text] | join(",")',
      `Opening ₹150.00, carried from ${day(-1)} (was ₹100.00)`,
    );

    const kept = await branch('Missed recount');
    await closeDay(await openDay(kept, day(-2), 100), 100);
    const keptYesterday = await openDay(kept, day(-1));
    await cash(kept, day(-1), 50);
    const keptToday = await openDay(kept, day(0), 120);
    await closeDay(keptToday, 120);
    await closeDay(keptYesterday, 150);
    await flow.expect(
      200,
      'reopen the recounted day',
      'POST',
      `/app/day-closes/${keptToday}/reopen`,
      {
        reason: 'Recheck',
      },
    );
    expect.soft(await opening(keptToday), 'a recount stays').toBe('120:recounted');
  });

  it('77: a reversal dated before its payment takes its own day first — no later day held while it waits', async () => {
    flow.as('owner');
    const reversed = await branch('Reversal order');
    const yesterday = await openDay(reversed, day(-1), 100);
    const today = await openDay(reversed, day(0), 100);
    const payment = await cash(reversed, day(0), 100);
    await closeDay(today, 200);
    const yesterdayId = await internalId(yesterday);
    const todayId = await internalId(today);
    const { reversal, todayFree } = await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.day_closes WHERE id = ${yesterdayId} FOR UPDATE`;
      const pending = flow.call('POST', `/app/payments/${payment}/reverse`, {
        reason: 'Entered on the wrong day',
        paid_at: at(day(-1)),
      });
      await waitForLockWait({
        tableName: 'day_closes',
        failureMessage: 'the reversal did not wait for its own day',
      });
      let free = true;
      try {
        await operatorQuery`SELECT id FROM app.day_closes WHERE id = ${todayId} FOR UPDATE NOWAIT`;
      } catch {
        free = false;
      }
      return { reversal: pending, todayFree: free };
    });
    expect.soft(todayFree, 'while it waits for the earlier day it holds no later one').toBe(true);
    expect.soft(outcome(await reversal), 'the reversal is written').toBe('200:ok');
  });

  it('77: a carried line is timed when it is written — after the opening its close waited for', async () => {
    flow.as('owner');
    const timed = await branch('Timed');
    await closeDay(await openDay(timed, day(-2), 100), 100);
    const yesterday = await openDay(timed, day(-1));
    await cash(timed, day(-1), 50);
    const yesterdayId = await internalId(yesterday);
    const [branchRow] = await operatorQuery<Array<{ id: string }>>`
      SELECT id FROM app.branches WHERE public_id = ${timed}`;
    const organization = fixture.organization.id;
    const today = generatePublicId('dayClose');
    // Wrapped, so the held transaction commits without waiting for the close it holds back.
    const { close } = await withOperatorTransaction(async (transaction) => {
      // The opening of today holds yesterday FOR SHARE (lockDayBefore); the close begins and waits.
      await transaction`SELECT id FROM app.day_closes WHERE id = ${yesterdayId} FOR SHARE`;
      const pending = flow.call('POST', `/app/day-closes/${yesterday}/close`, {
        counted_cash: 150,
      });
      await waitForLockWait({
        tableName: 'day_closes',
        failureMessage: 'the close did not wait for the held day',
      });
      // …and the opening's rows land after the close began, as the opening's own transaction would.
      await operatorQuery`
        INSERT INTO app.day_closes
          (public_id, organization_id, branch_id, close_date, status, opening_cash, opening_source)
        VALUES (${today}, ${organization}, ${Number(branchRow?.id)}, ${day(0)}, 'open', 100, 'carried')`;
      await operatorQuery`
        INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, opening_cash)
        SELECT ${generatePublicId('dayCloseEvent')}, ${organization}, id, 'opened', 'Opening cash ₹100.00', 100
        FROM app.day_closes WHERE public_id = ${today}`;
      return { close: pending };
    });
    expect.soft(outcome(await close), 'closed').toBe('200:ok');
    expect.soft(await opening(today), "today follows yesterday's count").toBe('150:carried');
    flow.expectValue(
      'opened, then carried',
      '[.data.events[] | .kind] | join(",")',
      'opened,carried',
    );
  });

  it('81: the auto-close reads the reopen again once it holds the day — one that landed meanwhile keeps it open', async () => {
    flow.as('owner');
    const late = await branch('Late reopen');
    const due = await openDay(late, day(-3), 100);
    const dueId = await internalId(due);
    const organization = fixture.organization.id;
    const { job } = await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM app.day_closes WHERE id = ${dueId} FOR UPDATE`;
      await transaction`
        INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text)
        VALUES (${generatePublicId('dayCloseEvent')}, ${organization}, ${dueId}, 'reopened', 'Reopened while the job ran')`;
      const pending = runAutoClose();
      await waitForLockWait({
        tableName: 'day_closes',
        failureMessage: 'the auto-close did not wait for the held day',
      });
      return { job: pending };
    });
    await job;
    expect(await branchDays(late), 'the reopen that landed while it waited counts').toBe(
      `${day(-3)}:100:recounted:open`,
    );
  });
});
