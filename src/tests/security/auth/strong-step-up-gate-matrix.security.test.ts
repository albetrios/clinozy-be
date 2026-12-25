import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RegisteredRouteCapture } from '@/app.js';
import { GLOBAL_ROLES } from '@/shared/constants/index.js';
import enErrors from '@/shared/locales/en/errors.json' with { type: 'json' };
import { requireStrongRecentStepUpPreHandler } from '@/shared/middlewares/core/recent-step-up.middleware.js';
import type { StepUpFactor } from '@/shared/utils/auth/recent-step-up.util.js';
import {
  PARAM_NAME_TO_ENTITY,
  publicIdPlaceholderFor,
} from '@/shared/utils/identity/public-id.util.js';
import { MFA_AUTHENTICATION_METHOD } from '@/shared/utils/security/jwt.util.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { generateTestTokenAndSession, makeTestUserSuperAdmin } from '@/tests/helpers/test-auth.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  injectAuthenticated,
  type InjectHttpResult,
} from '@/tests/helpers/test-http-inject.helper.js';
import { seedRecentStepUpForTestUser } from '@/tests/helpers/test-step-up.helper.js';

/**
 * Who calls a route: what the route asks for BEFORE the strong step-up gate, so the gate is what
 * decides — a signed-in person (the `/auth/me` routes), or the platform admin on a session that
 * proved 2FA (`requireRole` first, then the gate — A-2).
 */
type StrongRouteCaller = 'person' | 'platformAdmin';

/** A caller signed in on one session. */
type SignedInCaller = {
  userPublicId: string;
  token: string;
  sessionPublicId: string;
};

/** One route behind `requireStrongRecentStepUpPreHandler`, with the cheapest request it accepts. */
type StrongRoute = {
  method: 'POST' | 'PATCH' | 'DELETE';
  /** The registered pattern after the API prefix; each `:param` gets a placeholder public id. */
  path: string;
  caller: StrongRouteCaller;
  /** The smallest valid body — the schema runs before the preHandler gates, so it must pass. */
  body?: Record<string, unknown>;
};

/**
 * Every route behind the strong gate. Past it each answers for its own reasons — the comment says
 * which; the matrix asserts the gate only.
 */
const STRONG_STEP_UP_ROUTES: readonly StrongRoute[] = [
  // 404 — no such 2FA method (never 401 while signed in), passkey, sign-in way or session.
  { method: 'DELETE', path: '/auth/me/mfa/:mfa_method_id', caller: 'person' },
  { method: 'DELETE', path: '/auth/me/webauthn/credentials/:credential_id', caller: 'person' },
  { method: 'DELETE', path: '/auth/me/auth-methods/:auth_method_id', caller: 'person' },
  { method: 'DELETE', path: '/auth/me/sessions/:session_id', caller: 'person' },
  // 204 — no other session to end.
  { method: 'DELETE', path: '/auth/me/sessions', caller: 'person' },
  // 404 — no such user.
  { method: 'DELETE', path: '/users/:user_id', caller: 'platformAdmin' },
  { method: 'POST', path: '/users/:user_id/suspend', caller: 'platformAdmin' },
];

/**
 * The strong gate inside another preHandler (`requireStrongRecentStepUpWhenBodyHas('status')`), so
 * the route scan cannot see it. 404 past the gate — no such user. (The export that carries medical
 * cells calls the gate inside its handler: `patients.integration.test.ts`.)
 */
const STATUS_CHANGE_ROUTE: StrongRoute = {
  method: 'PATCH',
  path: '/users/:user_id',
  caller: 'platformAdmin',
  body: { status: 'SUSPENDED' },
};

/** The weak factors: enough to enroll, never to pass the strong gate. */
const WEAK_STEP_UP_FACTORS: readonly StepUpFactor[] = ['email_code', 'provisional_mfa'];

/** The strong factors. */
const STRONG_STEP_UP_FACTORS: readonly StepUpFactor[] = ['password', 'mfa'];

/** What a route may answer once past the gate, for its own reasons — never 401, 403 or 5xx. */
const PAST_THE_GATE_STATUSES: readonly number[] = [200, 204, 400, 404, 409, 422];

type ErrorEnvelope = { error?: { code?: string; detail?: string; reason?: string } };

/** `METHOD /api/v1/path` — the form the registered routes are compared in. */
function routeKey(route: { method: string; url: string }): string {
  return `${route.method} ${route.url}`;
}

/** The route's final `preHandler` list, as Fastify built it (after every `onRoute` hook). */
function listPreHandlers(route: RegisteredRouteCapture): unknown[] {
  return [route.routeOptions.preHandler ?? []].flat();
}

/** The inject URL: the API prefix, and a placeholder public id for every `:param`. */
function materializePath(path: string): string {
  return testApiPath(
    path.replace(/:([a-z_]+)/g, (_match, parameterName: string) => {
      const entity = PARAM_NAME_TO_ENTITY[parameterName as keyof typeof PARAM_NAME_TO_ENTITY];
      if (!entity) throw new Error(`No public-id entity for the :${parameterName} parameter`);
      return publicIdPlaceholderFor(entity);
    }),
  );
}

/**
 * The refusal of the strong gate: 403 `errors:strongStepUpRequired` with a `reason` naming what
 * is missing — `second_factor_not_settled` after a provisional 2FA app's window,
 * `strong_step_up_required` otherwise.
 */
function expectStrongStepUpRefusal(
  response: InjectHttpResult,
  factor: StepUpFactor | undefined,
): void {
  expect(response.statusCode, response.body).toBe(403);
  const error = (response.json() as ErrorEnvelope).error;
  expect(error?.code).toBe('forbidden');
  expect(['errors:strongStepUpRequired', enErrors.strongStepUpRequired]).toContain(error?.detail);
  expect(error?.reason).toBe(
    factor === 'provisional_mfa' ? 'second_factor_not_settled' : 'strong_step_up_required',
  );
}

/** The gate let the request through: not its refusal, and an answer of the route's own. */
function expectPastTheGate(response: InjectHttpResult): void {
  const error = (response.json() as ErrorEnvelope | undefined)?.error;
  expect(['errors:strongStepUpRequired', enErrors.strongStepUpRequired]).not.toContain(
    error?.detail,
  );
  expect(PAST_THE_GATE_STATUSES, response.body).toContain(response.statusCode);
}

/**
 * The strong step-up gate matrix: on EVERY route behind
 * `requireStrongRecentStepUpPreHandler`, no window and a weak window are refused the same way and
 * every strong factor passes — and the route list is the live one, so a new strong route cannot
 * be left out.
 */
describe('Security: strong step-up gate matrix', () => {
  let app: FastifyInstance;
  let registeredRoutes: RegisteredRouteCapture[] = [];

  beforeAll(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    registeredRoutes = testApp.registeredRoutes;
    await cleanupDatabase();
  });

  afterAll(async () => {
    await app.close();
  });

  /** A fresh caller of `kind`, signed in on one session that has no step-up window yet. */
  async function signInCaller(kind: StrongRouteCaller): Promise<SignedInCaller> {
    const user = await createTestUser({ email: `strong-gate-${randomUUID()}@test.com` });
    if (kind === 'platformAdmin') {
      await makeTestUserSuperAdmin(user.public_id);
      const session = await generateTestTokenAndSession({
        userId: user.public_id,
        role: GLOBAL_ROLES.SUPER_ADMIN,
        authenticationMethods: [MFA_AUTHENTICATION_METHOD],
      });
      return { userPublicId: user.public_id, ...session };
    }
    const session = await generateTestTokenAndSession({ userId: user.public_id });
    return { userPublicId: user.public_id, ...session };
  }

  /** Signs the route's caller in, opens a window with `factor` (none when `undefined`), calls the route. */
  async function callRoute({
    route,
    factor,
  }: {
    route: StrongRoute;
    factor: StepUpFactor | undefined;
  }): Promise<InjectHttpResult> {
    const caller = await signInCaller(route.caller);
    if (factor) {
      await seedRecentStepUpForTestUser(caller.userPublicId, caller.sessionPublicId, factor);
    }
    return injectAuthenticated(app, {
      method: route.method,
      url: materializePath(route.path),
      token: caller.token,
      ...(route.body ? { payload: route.body } : {}),
    });
  }

  it('lists exactly the routes registered behind requireStrongRecentStepUpPreHandler', () => {
    const gatedRouteKeys = registeredRoutes
      .filter((route) => listPreHandlers(route).includes(requireStrongRecentStepUpPreHandler))
      .map(routeKey)
      .sort();
    const matrixRouteKeys = STRONG_STEP_UP_ROUTES.map((route) =>
      routeKey({ method: route.method, url: testApiPath(route.path) }),
    ).sort();

    expect(matrixRouteKeys).toEqual(gatedRouteKeys);
  });

  describe.each([...STRONG_STEP_UP_ROUTES, STATUS_CHANGE_ROUTE])('$method $path', (route) => {
    it('refuses a session without a step-up window (403 strongStepUpRequired, strong_step_up_required)', async () => {
      expectStrongStepUpRefusal(await callRoute({ route, factor: undefined }), undefined);
    });

    it.each(WEAK_STEP_UP_FACTORS)(
      'refuses a weak %s window, saying when the 2FA app is not settled yet',
      async (factor) => {
        expectStrongStepUpRefusal(await callRoute({ route, factor }), factor);
      },
    );

    it.each(STRONG_STEP_UP_FACTORS)('lets a strong %s window through', async (factor) => {
      expectPastTheGate(await callRoute({ route, factor }));
    });
  });
});
