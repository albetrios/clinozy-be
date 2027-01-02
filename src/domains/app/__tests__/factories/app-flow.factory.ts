import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type {
  AppFixture,
  AppFixtureRole,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { type JsonValue, jsonQuery } from '@/tests/helpers/json-query.helper.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { injectAuthenticated, injectRoute } from '@/tests/helpers/test-http-inject.helper.js';
import { DEFAULT_WORKING_DAYS } from '@/shared/constants/record-fields.constants.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  addDaysToCalendarDate,
  calendarDateInTimeZone,
  weekdayOfCalendarDate,
} from '@/shared/utils/validation/record-fields.util.js';

/** HTTP methods the app routes answer. */
export type AppFlowMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Per-call options of {@link AppFlow.call}. */
export interface AppFlowCallOptions {
  /** `false` sends a POST without `X-Idempotency-Key`; a string sends that key. */
  idempotencyKey?: string | false;
  /** Sent as `Accept-Language`. */
  language?: string;
  /** No `Authorization` header. */
  anonymous?: boolean;
}

/** One answer of {@link AppFlow.call}. */
export interface AppFlowResponse {
  status: number;
  body: JsonValue;
}

/** The longest body excerpt an assertion message carries. */
const BODY_EXCERPT_LENGTH = 600;

/**
 * A soft assertion inside a test, so one run reports every failed step of a flow; a hard one in a
 * hook (`beforeAll` setup), where Vitest has no test to attach a soft failure to.
 */
function check(actual: unknown, message: string) {
  return expect.getState().currentTestName === undefined
    ? expect(actual, message)
    : expect.soft(actual, message);
}

/**
 * A request flow over the app routes for the app suites: act as a fixture member, call a route
 * under `/api/v1`, assert its status, read the last body with a jq expression.
 *
 * @remarks
 * - **Algorithm:** every POST carries a fresh `X-Idempotency-Key` unless told otherwise, like the
 *   curl helper; the last answer is kept for {@link AppFlow.last} and the value checks.
 * - **Failure modes:** inside a test, status and value checks are soft (`expect.soft`), so one run
 *   reports every failed step of a flow; a step that reads an id from a failed call then fails on
 *   its own. In a hook (the suite's `beforeAll` setup) they are hard — the setup stops at once.
 */
export class AppFlow {
  private token: string;
  private lastResponse: AppFlowResponse = { status: 0, body: null };

  constructor(
    private readonly app: FastifyInstance,
    private readonly fixture: AppFixture,
  ) {
    this.token = fixture.members.owner.token;
  }

  /** Act as this fixture member from now on. */
  as(role: AppFixtureRole): this {
    this.token = this.fixture.members[role].token;
    return this;
  }

  /** Act with this bearer token from now on (a member made by the suite itself). */
  withToken(token: string): this {
    this.token = token;
    return this;
  }

  /** One request; keeps the answer for {@link AppFlow.last}. */
  async call(
    method: AppFlowMethod,
    path: string,
    body?: unknown,
    options: AppFlowCallOptions = {},
  ): Promise<AppFlowResponse> {
    const headers: Record<string, string> = {};
    if (method === 'POST' && options.idempotencyKey !== false) {
      headers['x-idempotency-key'] = options.idempotencyKey ?? `flow-${randomUUID()}`;
    }
    if (options.language) headers['accept-language'] = options.language;
    if (typeof body === 'string') headers['content-type'] = 'application/json';
    const request = {
      method,
      url: testApiPath(path),
      headers,
      ...(body === undefined ? {} : { payload: body }),
    };
    const response = options.anonymous
      ? await injectRoute(this.app, request)
      : await injectAuthenticated(this.app, { ...request, token: this.token });
    let parsed: JsonValue = null;
    if (response.body.length > 0) {
      try {
        parsed = response.json() as JsonValue;
      } catch {
        parsed = response.body;
      }
    }
    this.lastResponse = { status: response.statusCode, body: parsed };
    return this.lastResponse;
  }

  /** {@link AppFlow.call}, then the answer must be `status`; returns the body. */
  async expect(
    status: number,
    label: string,
    method: AppFlowMethod,
    path: string,
    body?: unknown,
    options?: AppFlowCallOptions,
  ): Promise<JsonValue> {
    const response = await this.call(method, path, body, options);
    check(
      response.status,
      `${label} — ${method} ${path} → ${JSON.stringify(response.body).slice(0, BODY_EXCERPT_LENGTH)}`,
    ).toBe(status);
    return response.body;
  }

  /** The last answer's body. */
  lastBody(): JsonValue {
    return this.lastResponse.body;
  }

  /** The last answer through a jq expression, as `jq -r` prints it. */
  last(expression: string): string {
    try {
      return jsonQuery(this.lastResponse.body, expression);
    } catch {
      return '';
    }
  }

  /** The last answer's `expression` must print `want`. */
  expectValue(label: string, expression: string, want: string | number | boolean): void {
    check(this.last(expression), label).toBe(String(want));
  }

  /** Two computed values must match. */
  expectEqual(label: string, got: string, want: string): void {
    check(got, label).toBe(want);
  }
}

/**
 * The fixture organization's calendar day `offset` days from now, as `YYYY-MM-DD` — the twin of
 * the curl helper's `calendar_day`.
 */
export function calendarDay(fixture: AppFixture, offset: number): string {
  return addDaysToCalendarDate({
    date: calendarDateInTimeZone({ timeZone: fixture.organization.timezone }),
    days: offset,
  });
}

/**
 * `count` of the fixture branches' working days (`DEFAULT_WORKING_DAYS`, Monday to Saturday) — or,
 * with `closed`, of the days they are closed (Sunday) — `from` or more days from now, as
 * `YYYY-MM-DD`, in order. A booking on a working one never meets `closed_day`, on whichever weekday
 * the suite runs.
 *
 * @remarks
 * - **Algorithm:** walks {@link calendarDay} forward from `from` for at most `count` weeks.
 * - **Notes:** the one copy — every suite that books ahead uses it (or {@link workingCalendarDay})
 *   instead of its own weekday loop.
 */
export function workingCalendarDays(
  fixture: AppFixture,
  options: { from: number; count: number; closed?: boolean },
): string[] {
  const { from, count, closed = false } = options;
  const found: string[] = [];
  for (let offset = from; found.length < count && offset < from + 7 * count; offset += 1) {
    const day = calendarDay(fixture, offset);
    if (DEFAULT_WORKING_DAYS.includes(weekdayOfCalendarDate(day)) !== closed) found.push(day);
  }
  if (found.length < count) throw new Error(`fewer than ${count} matching days in ${count} weeks`);
  return found;
}

/**
 * The first of the fixture branches' working days `from` or more days from now, as `YYYY-MM-DD`.
 *
 * @remarks
 * - **Algorithm:** the first of {@link workingCalendarDays}.
 * - **Notes:** the one-day form of the one copy.
 */
export function workingCalendarDay(fixture: AppFixture, from: number): string {
  const [day] = workingCalendarDays(fixture, { from, count: 1 });
  if (day === undefined) throw new Error('no working day in a week');
  return day;
}

/** The `Etc/GMT` zone of a whole-hour UTC offset (`Etc/GMT-5` is UTC+5 — POSIX's sign). */
export function zoneOfOffset(offsetHours: number): string {
  if (offsetHours === 0) return 'Etc/GMT';
  return `Etc/GMT${offsetHours > 0 ? '-' : '+'}${Math.abs(offsetHours)}`;
}

/**
 * The whole-hour UTC offset whose local hour is `hour` right now — kept within −10…+13, so the
 * offset one hour on (the same instant an hour later on the wall) is a real zone too.
 */
export function offsetAtLocalHour(hour: number): number {
  const offset = (((hour - new Date().getUTCHours()) % 24) + 24) % 24;
  return offset > 13 ? offset - 24 : offset;
}

/**
 * Moves the fixture organization into the fixed-offset zone whose wall clock reads `hour` now, and
 * the fixture with it ({@link calendarDay} follows) — a suite whose visits are "today, already
 * started" then passes whatever the real clock reads: run at 12, the clinic's day has begun hours
 * ago and ends hours ahead (iteration 21: the suites failed just after midnight in Asia/Kolkata).
 * Answers the zone.
 */
export async function moveOrganizationToLocalHour(
  fixture: AppFixture,
  hour: number,
): Promise<string> {
  const zone = zoneOfOffset(offsetAtLocalHour(hour));
  await operatorQuery`
    UPDATE tenancy.organizations SET timezone = ${zone}
    WHERE public_id = ${fixture.organization.publicId}`;
  fixture.organization.timezone = zone;
  return zone;
}
