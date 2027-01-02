import { generate as generateTotpCode } from 'otplib';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser, createTestUserWithPassword } from '@/tests/factories/user.factory.js';
import { generateTestToken, generateTestTokenAndSession } from '@/tests/helpers/test-auth.js';
import { seedRecentStepUpForTestUser } from '@/tests/helpers/test-step-up.helper.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { auth_methods } from '@/domains/auth/sub-domains/auth-method/auth-method.schema.js';
import { redisConnection } from '@/infrastructure/cache/redis.client.js';
import { mail_outbox } from '@/infrastructure/mail/mail-outbox.schema.js';
import { PROVISIONAL_FACTOR_PERIOD_SECONDS } from '@/shared/constants/security.constants.js';
import { TOTP_STEP_SECONDS } from '@/shared/constants/ttl.constants.js';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { sessions } from '@/domains/auth/sub-domains/auth-session/auth-session.schema.js';

/** The session's "proved a second factor" mark, read past RLS. */
async function sessionMfaVerifiedAt(sessionPublicId: string): Promise<Date | null | undefined> {
  const [row] = await getOperatorDatabase()
    .select({ mfa_verified_at: sessions.mfa_verified_at })
    .from(sessions)
    .where(eq(sessions.public_id, sessionPublicId));
  return row?.mfa_verified_at;
}

/** Seconds the previous window's code must still have before the boundary for the helper to use it. */
const PREVIOUS_CODE_MARGIN_SECONDS = 5;

/** Codes each TOTP secret has already spent in this file — the server refuses a replayed code. */
const spentTotpCodesBySecret = new Map<string, Set<string>>();

/**
 * A TOTP code the server accepts now (its ±1 window of 30 s steps) that this secret has not spent.
 *
 * @remarks Consumed codes are replay-protected, and a 30 s boundary can pass mid-test, so a fixed
 * offset from "now" can land on a code an earlier request spent. The current window is tried
 * first, then the next (safe if a boundary passes before the request lands), then the previous.
 * The previous window's code stops being accepted at the next boundary, so it is used only with
 * {@link PREVIOUS_CODE_MARGIN_SECONDS} left before it; closer than that, the helper waits for the
 * boundary and picks again (the previous code, taken 2 s before a boundary, reached the server
 * after it — two steps back — and was refused: a PR CI flake).
 */
async function unspentTotpCode(secret: string): Promise<string> {
  const spentCodes = spentTotpCodesBySecret.get(secret) ?? new Set<string>();
  spentTotpCodesBySecret.set(secret, spentCodes);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const secondsLeftInWindow = TOTP_STEP_SECONDS - (nowSeconds % TOTP_STEP_SECONDS);
  for (const offsetSeconds of [0, TOTP_STEP_SECONDS, -TOTP_STEP_SECONDS]) {
    if (offsetSeconds < 0 && secondsLeftInWindow < PREVIOUS_CODE_MARGIN_SECONDS) {
      await new Promise((resolve) => setTimeout(resolve, secondsLeftInWindow * 1000 + 100));
      return unspentTotpCode(secret);
    }
    // otplib `epoch` is in SECONDS.
    const candidate = await generateTotpCode({ secret, epoch: nowSeconds + offsetSeconds });
    if (!spentCodes.has(candidate)) {
      spentCodes.add(candidate);
      return candidate;
    }
  }
  throw new Error('Every TOTP code in the accepted window is already spent');
}

describe('MFA Sub-Domain — Integration', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { app: testApplication } = await createTestApp();
    app = testApplication;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
  });

  describe('POST /api/v1/auth/mfa/login', () => {
    it('should return 400 for missing body', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/mfa/login'),
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    // Issue #1 regression: a TOTP code alone (without a valid mfa_session_token
    // minted by POST /auth/login after password verification) must never mint a
    // session. The session token is unforgeable, so an attacker who only knows a
    // victim's user id and a 6-digit code cannot log in.
    it('should return 401 for a TOTP code without a valid mfa_session_token', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/mfa/login'),
        payload: {
          mfa_session_token: 'forged-or-expired-token',
          totp_code: '123456',
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should no longer expose the removed public /auth/mfa/challenge route', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/mfa/challenge'),
        payload: { user_id: 'any-user', code: '123456' },
      });
      expect(response.statusCode).toBe(404);
    });

    it('returns 401 when a recovery code that already completed a login is replayed', async () => {
      const { user, password } = await createTestUserWithPassword({ isEmailVerified: true });
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');

      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(200);
      const { secret } = (enroll.json() as { data: { secret: string } }).data;

      const confirm = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: await generateTotpCode({ secret }) },
      });
      expect(confirm.statusCode, confirm.body).toBe(200);
      const [recoveryCode] = (confirm.json() as { data: { recovery_codes: string[] } }).data
        .recovery_codes;
      expect(recoveryCode).toBeTypeOf('string');

      /** Signs in with the password and spends `recoveryCode` on the MFA challenge it returns. */
      async function completeLoginWithRecoveryCode() {
        const login = await injectUnauthenticated(app, {
          method: 'POST',
          url: testApiPath('/auth/login'),
          payload: { email: user.email, password },
        });
        expect(login.statusCode, login.body).toBe(200);
        const { mfa_session_token: mfaSessionToken } = (
          login.json() as { data: { mfa_session_token: string } }
        ).data;
        expect(mfaSessionToken).toBeTypeOf('string');
        return injectUnauthenticated(app, {
          method: 'POST',
          url: testApiPath('/auth/mfa/login'),
          payload: { mfa_session_token: mfaSessionToken, recovery_code: recoveryCode },
        });
      }

      const firstUse = await completeLoginWithRecoveryCode();
      expect(firstUse.statusCode, firstUse.body).toBe(200);
      expect((firstUse.json() as { data: { access_token?: string } }).data.access_token).toBeTypeOf(
        'string',
      );

      // A fresh, valid MFA challenge does not revive a spent recovery code.
      const replay = await completeLoginWithRecoveryCode();
      expect(replay.statusCode, replay.body).toBe(401);
    });
  });

  describe('GET /api/v1/auth/me/mfa', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/me/mfa'),
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return MFA methods for authenticated user', async () => {
      const user = await createTestUser();
      const token = await generateTestToken({ userId: user.public_id });
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/me/mfa'),
        token,
      });
      expect(response.statusCode).toBe(200);
    });
  });

  describe('DELETE /api/v1/auth/me/mfa/:mfa_method_id', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'DELETE',
        url: testApiPath('/auth/me/mfa/test-id'),
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 400 for a malformed method id (route schema, before any lookup)', async () => {
      // The `:mfa_method_id` param is an opaque `am_<21>` public id (route-#10). A malformed
      // value must be refused by the route schema — never reach the service, where it would be
      // an unbounded string used in a lookup.
      const user = await createTestUser({ isEmailVerified: true });
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');

      const response = await injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath('/auth/me/mfa/not-a-public-id'),
        token,
      });
      expect(response.statusCode, response.body).toBe(400);
    });

    it('answers a well-formed but unknown method id 404 — never 401, the caller is signed in', async () => {
      // A method that is unknown, gone or another person's answers the same 404 as the sibling passkey route — no existence leak, and no
      // 401 that the website would read as "signed out".
      const user = await createTestUser({ isEmailVerified: true });
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');

      const response = await injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath(`/auth/me/mfa/${generatePublicId('authMethod')}`),
        token,
      });
      expect(response.statusCode, response.body).toBe(404);
      expect((response.json() as { error: { code: string } }).error.code).toBe('not_found');
    });

    it('returns the declared 204 and the method disappears from GET /me/mfa', async () => {
      // The route had exactly ONE case (a 401) and no success assertion, while the service side
      // is well covered. This closes the route half: a real enrolled TOTP method is removed over
      // HTTP, the declared 204 is observed, and the follow-up read proves it is gone.
      const { user, password } = await createTestUserWithPassword({ isEmailVerified: true });
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');

      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(200);
      const { secret } = (enroll.json() as { data: { secret: string } }).data;

      const confirm = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: await generateTotpCode({ secret }) },
      });
      expect(confirm.statusCode, confirm.body).toBe(200);
      // Confirming marked the session as having proved 2FA.
      expect(await sessionMfaVerifiedAt(sessionPublicId)).toBeInstanceOf(Date);

      const enrolled = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/me/mfa'),
        token,
      });
      const methods = (enrolled.json() as { data: Array<{ id: string }> }).data;
      expect(methods).toHaveLength(1);
      const methodPublicId = methods[0]!.id;

      const response = await injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath(`/auth/me/mfa/${methodPublicId}`),
        token,
      });
      expect(response.statusCode, response.body).toBe(204);
      expect(response.body).toBe('');
      // With the last factor gone, no session keeps the 2FA mark (refresh and switch mint `amr`
      // from it, so a clinic requiring 2FA would still admit it).
      expect(await sessionMfaVerifiedAt(sessionPublicId)).toBeNull();
      // A step-up that passed in another tab before the removal and marks only now finds no 2FA
      // method under the credential lock — the session stays unmarked.
      expect(
        await app.authDomain.mfaService.markSessionSecondFactorProved({
          userPublicId: user.public_id,
          sessionPublicId,
        }),
      ).toBe(false);
      expect(await sessionMfaVerifiedAt(sessionPublicId)).toBeNull();

      const afterDelete = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/me/mfa'),
        token,
      });
      expect(afterDelete.statusCode).toBe(200);
      expect((afterDelete.json() as { data: unknown[] }).data).toHaveLength(0);

      // With the factor gone, the password alone signs in again: a real access token, no challenge.
      const login = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/login'),
        payload: { email: user.email, password },
      });
      expect(login.statusCode, login.body).toBe(200);
      const loginBody = (
        login.json() as { data: { access_token?: string; mfa_required?: boolean } }
      ).data;
      expect(loginBody.access_token).toBeTypeOf('string');
      expect(loginBody.mfa_required).toBeUndefined();
    });
  });

  describe('POST /api/v1/auth/me/mfa/enroll/confirm', () => {
    it('returns 401 without authentication', async () => {
      // The route asserted only its success status. Every other authed route in the domain pins its 401;
      // without it, a registration that dropped `app.authenticate` would let an unauthenticated
      // caller reach the enrollment-confirmation path.
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        payload: { code: '123456' },
      });
      expect(response.statusCode, response.body).toBe(401);
    });

    it('a wrong code is a 400 mfa_code_wrong on `code`, a spent stage 400 mfa_enroll_expired — never 401; the session stays', async () => {
      const user = await createTestUser({ isEmailVerified: true });
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');

      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(200);
      const { secret } = (enroll.json() as { data: { secret: string } }).data;
      const rightCode = await unspentTotpCode(secret);
      const wrongCode = rightCode === '000000' ? '111111' : '000000';

      type RefusalBody = {
        error: { code: string; reason?: string; errors?: Array<{ field: string }> };
      };
      const wrong = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: wrongCode },
      });
      expect(wrong.statusCode, wrong.body).toBe(400);
      const wrongError = (wrong.json() as RefusalBody).error;
      expect(wrongError).toMatchObject({ code: 'invalid_field', reason: 'mfa_code_wrong' });
      expect(wrongError.errors?.map((item) => item.field)).toEqual(['code']);

      // The stage takes one try: the right code now finds nothing staged — still a 400.
      const expired = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: rightCode },
      });
      expect(expired.statusCode, expired.body).toBe(400);
      expect((expired.json() as RefusalBody).error.reason).toBe('mfa_enroll_expired');

      // The session is untouched: the same bearer still reads, and 2FA stayed off.
      const methods = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/me/mfa'),
        token,
      });
      expect(methods.statusCode, methods.body).toBe(200);
      expect((methods.json() as { data: unknown[] }).data).toHaveLength(0);
    });
  });

  describe('full TOTP ceremony (enroll → confirm → verify → mfa login)', () => {
    it('completes step-up verify and the public mfa login with valid TOTP codes', async () => {
      const { user, password } = await createTestUserWithPassword({ isEmailVerified: true });
      const token = await generateTestToken({ userId: user.public_id });

      const stepUp = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/step-up'),
        token,
        payload: { password },
      });
      expect(stepUp.statusCode, stepUp.body).toBe(200);

      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(200);
      const { secret } = (enroll.json() as { data: { secret: string } }).data;
      expect(secret).toBeTypeOf('string');

      const enrollmentCode = await unspentTotpCode(secret);
      const confirm = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: enrollmentCode },
      });
      expect(confirm.statusCode, confirm.body).toBe(200);

      // The accepted enrollment code is spent: confirm has no staged enrollment left to match it
      // (400 mfa_enroll_expired — the signed-in confirm never answers 401), and verify treats it as a
      // replay (the step-up keeps its 401).
      const confirmReplay = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: enrollmentCode },
      });
      expect(confirmReplay.statusCode, confirmReplay.body).toBe(400);
      expect((confirmReplay.json() as { error: { reason?: string } }).error.reason).toBe(
        'mfa_enroll_expired',
      );
      const verifyReplay = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/verify'),
        token,
        payload: { code: enrollmentCode },
      });
      expect(verifyReplay.statusCode, verifyReplay.body).toBe(401);

      // Authenticated step-up verification with a code the enrollment did not spend.
      const verify = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/verify'),
        token,
        payload: { code: await unspentTotpCode(secret) },
      });
      expect(verify.statusCode, verify.body).toBe(200);

      // Password login now returns the MFA challenge envelope instead of a token.
      const login = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/login'),
        payload: { email: user.email, password },
      });
      expect(login.statusCode, login.body).toBe(200);
      const loginBody = (
        login.json() as { data: { mfa_required?: boolean; mfa_session_token?: string } }
      ).data;
      expect(loginBody.mfa_required).toBe(true);
      expect(loginBody.mfa_session_token).toBeTypeOf('string');

      // Public MFA completion mints the real access token.
      const mfaLogin = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/mfa/login'),
        payload: {
          mfa_session_token: loginBody.mfa_session_token,
          totp_code: await unspentTotpCode(secret),
        },
      });
      expect(mfaLogin.statusCode, mfaLogin.body).toBe(200);
      const mfaLoginBody = (mfaLogin.json() as { data: { access_token?: string } }).data;
      expect(mfaLoginBody.access_token).toBeTypeOf('string');
    });
  });

  /**
   * A-1: brief mailbox access to a passwordless account opens an email-code step-up, which can
   * enroll a TOTP factor. That factor must not be a strong step-up factor for 72 hours, and never on
   * the session that enrolled it — otherwise it signs the owner out everywhere and removes their
   * credentials. The owner is emailed about the enrollment.
   */
  describe('a factor enrolled under an email-code window is provisional (A-1)', () => {
    /** Enrolls a TOTP factor for a passwordless user on a session stepped up by email code. */
    async function enrollUnderEmailCodeWindow() {
      const user = await createTestUser({ isEmailVerified: true });
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'email_code');
      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(200);
      const { secret } = (enroll.json() as { data: { secret: string } }).data;
      const confirm = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: await unspentTotpCode(secret) },
      });
      expect(confirm.statusCode, confirm.body).toBe(200);
      return { user, token, sessionPublicId, secret };
    }

    async function stepUpWithTotp({ token, code }: { token: string; code: string }) {
      const verify = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/verify'),
        token,
        payload: { code },
      });
      expect(verify.statusCode, verify.body).toBe(200);
    }

    /** `DELETE /auth/me/sessions` — signs out every other session; needs a strong step-up. */
    function signOutEverywhereElse(token: string) {
      return injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath('/auth/me/sessions'),
        token,
      });
    }

    async function endProvisionalPeriod(userId: number) {
      await getOperatorDatabase()
        .update(auth_methods)
        .set({ provisional_until: new Date(Date.now() - 1000) })
        .where(and(eq(auth_methods.user_id, userId), isNull(auth_methods.revoked_at)));
    }

    it('records the factor as provisional and emails the owner', async () => {
      const { user, sessionPublicId } = await enrollUnderEmailCodeWindow();

      const [factor] = await getOperatorDatabase()
        .select({
          provisionalUntil: auth_methods.provisional_until,
          enrolledOn: auth_methods.enrolled_on_session_public_id,
        })
        .from(auth_methods)
        .where(and(eq(auth_methods.user_id, user.id), eq(auth_methods.method_type, 'MFA_TOTP')));
      expect(factor?.enrolledOn).toBe(sessionPublicId);
      const provisionalForMilliseconds = (factor?.provisionalUntil?.getTime() ?? 0) - Date.now();
      expect(provisionalForMilliseconds).toBeGreaterThan(
        (PROVISIONAL_FACTOR_PERIOD_SECONDS - 60) * 1000,
      );

      const notices = await getOperatorDatabase()
        .select({ to: mail_outbox.to_addresses, subject: mail_outbox.subject })
        .from(mail_outbox)
        .where(eq(mail_outbox.subject, 'A new sign-in factor was added to your account'));
      expect(notices.map((notice) => notice.to)).toContainEqual([user.email]);
    });

    it('never counts as strong on the session that enrolled it, even after the period', async () => {
      const { user, token, secret } = await enrollUnderEmailCodeWindow();

      await stepUpWithTotp({ token, code: await unspentTotpCode(secret) });
      const whileProvisional = await signOutEverywhereElse(token);
      expect(whileProvisional.statusCode, whileProvisional.body).toBe(403);

      await endProvisionalPeriod(user.id);
      await stepUpWithTotp({ token, code: await unspentTotpCode(secret) });
      const afterPeriod = await signOutEverywhereElse(token);
      expect(afterPeriod.statusCode, afterPeriod.body).toBe(403);
    });

    it('counts as strong on another session once the period has passed', async () => {
      const { user, secret } = await enrollUnderEmailCodeWindow();
      const otherToken = await generateTestToken({ userId: user.public_id });

      await stepUpWithTotp({
        token: otherToken,
        code: await unspentTotpCode(secret),
      });
      const whileProvisional = await signOutEverywhereElse(otherToken);
      expect(whileProvisional.statusCode, whileProvisional.body).toBe(403);

      await endProvisionalPeriod(user.id);
      await stepUpWithTotp({
        token: otherToken,
        code: await unspentTotpCode(secret),
      });
      const afterPeriod = await signOutEverywhereElse(otherToken);
      expect(afterPeriod.statusCode, afterPeriod.body).toBe(204);

      const notices = await getOperatorDatabase()
        .select({ to: mail_outbox.to_addresses })
        .from(mail_outbox)
        .where(eq(mail_outbox.subject, 'Your other sessions were signed out'));
      expect(notices.map((notice) => notice.to)).toContainEqual([user.email]);
    });

    it('a factor enrolled under a password step-up is strong at once', async () => {
      const { user, password } = await createTestUserWithPassword({ isEmailVerified: true });
      const token = await generateTestToken({ userId: user.public_id });
      const stepUp = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/step-up'),
        token,
        payload: { password },
      });
      expect(stepUp.statusCode, stepUp.body).toBe(200);
      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      const { secret } = (enroll.json() as { data: { secret: string } }).data;
      const confirm = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: await unspentTotpCode(secret) },
      });
      expect(confirm.statusCode, confirm.body).toBe(200);

      await stepUpWithTotp({ token, code: await unspentTotpCode(secret) });
      const signedOut = await signOutEverywhereElse(token);
      expect(signedOut.statusCode, signedOut.body).toBe(204);
    });
  });

  /**
   * An app added during a weak re-sign-in is not settled for 72 hours, and always on the session
   * that added it. Marking only the email-code window let a 72-hour provisional factor turn into a
   * settled one in minutes: add app A, verify with it, then add app B.
   */
  describe('an app enrolled under a not-settled window is provisional', () => {
    /** Inits and confirms an authenticator app on `token`'s session; returns its secret. */
    async function enrollApp(token: string): Promise<string> {
      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(200);
      const { secret } = (enroll.json() as { data: { secret: string } }).data;
      const confirm = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll/confirm'),
        token,
        payload: { code: await unspentTotpCode(secret) },
      });
      expect(confirm.statusCode, confirm.body).toBe(200);
      return secret;
    }

    /** The live app's two "not settled" marks. */
    async function liveAppMarks(userId: number) {
      const [row] = await getOperatorDatabase()
        .select({
          provisionalUntil: auth_methods.provisional_until,
          enrolledOn: auth_methods.enrolled_on_session_public_id,
        })
        .from(auth_methods)
        .where(
          and(
            eq(auth_methods.user_id, userId),
            eq(auth_methods.method_type, 'MFA_TOTP'),
            isNull(auth_methods.revoked_at),
          ),
        );
      return row;
    }

    async function verifyTotp(options: { token: string; code: string }) {
      const verify = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/verify'),
        token: options.token,
        payload: { code: options.code },
      });
      expect(verify.statusCode, verify.body).toBe(200);
    }

    it('regression: app A under email_code → re-sign-in with A (provisional_mfa) → app B is provisional', async () => {
      const user = await createTestUser({ isEmailVerified: true });
      const adding = await generateTestTokenAndSession({ userId: user.public_id });
      await seedRecentStepUpForTestUser(user.public_id, adding.sessionPublicId, 'email_code');

      const secretA = await enrollApp(adding.token);
      await verifyTotp({ token: adding.token, code: await unspentTotpCode(secretA) });
      expect(await redisConnection.get(`step-up:${user.public_id}:${adding.sessionPublicId}`)).toBe(
        'provisional_mfa',
      );

      // App B, added under the weak provisional_mfa window, replaces A — and is not settled.
      const secretB = await enrollApp(adding.token);
      const marks = await liveAppMarks(user.id);
      expect(marks?.enrolledOn).toBe(adding.sessionPublicId);
      const provisionalForMilliseconds = (marks?.provisionalUntil?.getTime() ?? 0) - Date.now();
      expect(provisionalForMilliseconds).toBeGreaterThan(
        (PROVISIONAL_FACTOR_PERIOD_SECONDS - 60) * 1000,
      );

      // On another session B's code opens only a weak window, which cannot sign out everywhere.
      const other = await generateTestTokenAndSession({ userId: user.public_id });
      await verifyTotp({ token: other.token, code: await unspentTotpCode(secretB) });
      expect(await redisConnection.get(`step-up:${user.public_id}:${other.sessionPublicId}`)).toBe(
        'provisional_mfa',
      );
      const signOutEverywhereElse = await injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath('/auth/me/sessions'),
        token: other.token,
      });
      expect(signOutEverywhereElse.statusCode, signOutEverywhereElse.body).toBe(403);
    });

    it.each(['email_code', 'provisional_mfa'] as const)(
      'an app enrolled under a %s window carries both marks',
      async (window) => {
        const user = await createTestUser({ isEmailVerified: true });
        const { token, sessionPublicId } = await generateTestTokenAndSession({
          userId: user.public_id,
        });
        await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, window);
        await enrollApp(token);
        const marks = await liveAppMarks(user.id);
        expect(marks?.enrolledOn).toBe(sessionPublicId);
        expect(marks?.provisionalUntil).toBeInstanceOf(Date);
      },
    );

    it.each(['mfa', 'password'] as const)(
      'an app enrolled under a settled %s window is settled at once',
      async (window) => {
        const user = await createTestUser({ isEmailVerified: true });
        const { token, sessionPublicId } = await generateTestTokenAndSession({
          userId: user.public_id,
        });
        await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, window);
        await enrollApp(token);
        expect(await liveAppMarks(user.id)).toEqual({ provisionalUntil: null, enrolledOn: null });
      },
    );
  });

  describe('pre-hijacking guard: unverified email cannot seed a login factor', () => {
    it('rejects MFA enrollment with 403 for an UNVERIFIED account, even after a valid step-up', async () => {
      // Account pre-hijacking (Trojan-credential variant): an attacker who pre-registers a
      // victim's email holds an UNVERIFIED account whose password they set. A password step-up is
      // a factor they control, so it must NOT let them seed an MFA method — which would survive the
      // victim's password-reset recovery (reset revokes sessions, not enrolled factors). Email
      // verification is the gate that the pre-registering attacker cannot pass.
      const { user, password } = await createTestUserWithPassword({ isEmailVerified: false });
      const token = await generateTestToken({ userId: user.public_id });

      const stepUp = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/step-up'),
        token,
        payload: { password },
      });
      expect(stepUp.statusCode, stepUp.body).toBe(200);

      const enroll = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/mfa/enroll'),
        token,
        payload: { method_type: 'MFA_TOTP' },
      });
      expect(enroll.statusCode, enroll.body).toBe(403);
      expect((enroll.json() as { error: { code: string } }).error.code).toBe('forbidden');
    });
  });
});
