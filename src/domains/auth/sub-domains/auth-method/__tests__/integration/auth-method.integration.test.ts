import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUserWithPassword } from '@/tests/factories/user.factory.js';
import { generateTestToken, generateTestTokenAndSession } from '@/tests/helpers/test-auth.js';
import { seedRecentStepUpForTestUser } from '@/tests/helpers/test-step-up.helper.js';
import {
  getOperatorDatabase,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { auth_methods } from '@/domains/auth/sub-domains/auth-method/auth-method.schema.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { users } from '@/domains/user/user.schema.js';
import { MAX_PASSWORD_STEP_UP_ATTEMPTS } from '@/shared/constants/security.constants.js';
import { getUnscopedDatabaseAccessCount } from '@/infrastructure/database/pool/unscoped-query-counter.js';
import { mail_outbox } from '@/infrastructure/mail/mail-outbox.schema.js';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

/** The per-user credential lock's namespace (ASCII `ACRD`), as `auth-method.repository.ts` takes it. */
const CREDENTIAL_MUTATION_ADVISORY_LOCK_NAMESPACE = 0x41_43_52_44;

describe('Auth Method Sub-Domain — Integration', () => {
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

  describe('POST /api/v1/auth/login', () => {
    it('should return 400 for missing credentials', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/login'),
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('should return 401 for invalid credentials', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/login'),
        payload: {
          email: 'nonexistent@test.com',
          password: 'WrongPassword123!',
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 200 for valid credentials', async () => {
      const { user, password } = await createTestUserWithPassword();
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/login'),
        payload: { email: user.email, password },
      });
      expect(response.statusCode).toBe(200);
      expect(
        (response.json() as { data?: { access_token?: string } }).data?.access_token,
      ).toBeDefined();
    });
  });

  describe('POST /api/v1/auth/email/send-code', () => {
    it('should accept an email code send request', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/email/send-code'),
        payload: { email: 'email-code-integration@test.com' },
      });
      expect(response.statusCode).toBe(200);
    });
  });

  describe('GET /api/v1/auth/oauth/:provider', () => {
    it('returns the provider authorize redirect URL (200)', async () => {
      // setup.ts pins fake OAuth client credentials, so the authorize URL is
      // built deterministically (pure string work, no outbound call).
      const response = await injectUnauthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/oauth/google'),
      });
      expect(response.statusCode, response.body).toBe(200);
      const body = (response.json() as { data: { redirect_url?: string } }).data;
      expect(body.redirect_url).toContain('accounts.google.com');
    });
  });

  describe('self-service auth-method management — happy paths', () => {
    it('POST then DELETE /auth/me/auth-methods round-trips a EMAIL_CODE method', async () => {
      const { user, password } = await createTestUserWithPassword();
      const token = await generateTestToken({ userId: user.public_id });

      // Auth-method mutations require a recent step-up (password re-proof).
      const stepUp = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/step-up'),
        token,
        payload: { password },
      });
      expect(stepUp.statusCode, stepUp.body).toBe(200);

      // The last-login-capable guard counts auth_methods rows; give the user a
      // PASSWORD method row so removing the email-code is not removing the last one.
      await getOperatorDatabase()
        .insert(auth_methods)
        .values({
          public_id: generatePublicId('authMethod'),
          user_id: user.id,
          method_type: 'PASSWORD',
          is_primary: true,
          verified_at: new Date(),
        });

      // EMAIL_CODE is the only type this endpoint may create (route-#3).
      const create = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/me/auth-methods'),
        token,
        payload: { method_type: 'EMAIL_CODE' },
      });
      expect(create.statusCode, create.body).toBe(200);
      const created = (create.json() as { data: { id?: string; public_id?: string } }).data;
      const methodPublicId = created.id ?? created.public_id;
      expect(methodPublicId).toBeTypeOf('string');

      // The user keeps the password method, so the last-login-capable
      // credential guard does not block this delete.
      const remove = await injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath(`/auth/me/auth-methods/${methodPublicId}`),
        token,
      });
      expect(remove.statusCode, remove.body).toBe(204);
    });
  });

  describe('sign-in ways — one email code, never zero ways', () => {
    /** A signed-in person with a strong step-up on their session. */
    async function steppedUpPerson() {
      const { user } = await createTestUserWithPassword();
      const { token, sessionPublicId } = await generateTestTokenAndSession({
        userId: user.public_id,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');
      return { user, token };
    }

    /** Two live sign-in ways for the person: an email code and a Google account. */
    async function seedTwoLoginWays(userId: number) {
      const emailCodePublicId = generatePublicId('authMethod');
      const oauthPublicId = generatePublicId('authMethod');
      await getOperatorDatabase()
        .insert(auth_methods)
        .values([
          { public_id: emailCodePublicId, user_id: userId, method_type: 'EMAIL_CODE' },
          {
            public_id: oauthPublicId,
            user_id: userId,
            method_type: 'OAUTH',
            provider: 'google',
            provider_user_id: `google-${oauthPublicId}`,
          },
        ]);
      return { emailCodePublicId, oauthPublicId };
    }

    async function liveMethodPublicIds(userId: number): Promise<string[]> {
      const rows = await getOperatorDatabase()
        .select({ public_id: auth_methods.public_id })
        .from(auth_methods)
        .where(and(eq(auth_methods.user_id, userId), isNull(auth_methods.revoked_at)));
      return rows.map((row) => row.public_id);
    }

    function removeMethod(token: string, methodPublicId: string) {
      return injectAuthenticated(app, {
        method: 'DELETE',
        url: testApiPath(`/auth/me/auth-methods/${methodPublicId}`),
        token,
      });
    }

    it('a second add of the email-code way answers 409 email_code_already_added and adds no row', async () => {
      const { user, token } = await steppedUpPerson();
      const addEmailCode = () =>
        injectAuthenticated(app, {
          method: 'POST',
          url: testApiPath('/auth/me/auth-methods'),
          token,
          payload: { method_type: 'EMAIL_CODE' },
        });

      const first = await addEmailCode();
      expect(first.statusCode, first.body).toBe(200);
      const second = await addEmailCode();
      expect(second.statusCode, second.body).toBe(409);
      expect(second.json()).toMatchObject({ error: { reason: 'email_code_already_added' } });

      expect(await liveMethodPublicIds(user.id)).toHaveLength(1);
    });

    it('a delete waits for a concurrent one and then refuses the last sign-in way', async () => {
      const { user, token } = await steppedUpPerson();
      const { emailCodePublicId, oauthPublicId } = await seedTwoLoginWays(user.id);

      // A concurrent delete of the email code, held open just before its commit.
      let removal: ReturnType<typeof removeMethod> | undefined;
      await withOperatorTransaction(async (transaction) => {
        await transaction`SELECT pg_advisory_xact_lock(${CREDENTIAL_MUTATION_ADVISORY_LOCK_NAMESPACE}::int, (hashtextextended(${String(user.id)}::text, 0) & 2147483647::bigint)::int)`;
        await transaction`UPDATE auth.auth_methods SET revoked_at = now() WHERE public_id = ${emailCodePublicId}`;
        removal = removeMethod(token, oauthPublicId);
        await waitForLockWait({
          tableName: 'pg_advisory_xact_lock',
          failureMessage: 'The second delete did not wait for the first one',
        });
      });

      const response = await removal!;
      expect(response.statusCode, response.body).toBe(403);
      expect(await liveMethodPublicIds(user.id)).toEqual([oauthPublicId]);
    });

    it('two deletes at once leave one sign-in way: one 204, one 403', async () => {
      const { user, token } = await steppedUpPerson();
      const { emailCodePublicId, oauthPublicId } = await seedTwoLoginWays(user.id);

      const responses = await Promise.all([
        removeMethod(token, emailCodePublicId),
        removeMethod(token, oauthPublicId),
      ]);

      expect(responses.map((response) => response.statusCode).sort()).toEqual([204, 403]);
      expect(await liveMethodPublicIds(user.id)).toHaveLength(1);
    });
  });

  describe('POST /api/v1/auth/step-up — password attempt budget (A-3)', () => {
    it('counts wrong passwords toward the login lockout and signs the session out once the budget is spent', async () => {
      const { user } = await createTestUserWithPassword();
      const token = await generateTestToken({ userId: user.public_id });
      const stepUp = () =>
        injectAuthenticated(app, {
          method: 'POST',
          url: testApiPath('/auth/step-up'),
          token,
          payload: { password: 'Not-The-Password-1!' },
        });

      for (let attempt = 1; attempt < MAX_PASSWORD_STEP_UP_ATTEMPTS; attempt += 1) {
        const wrong = await stepUp();
        expect(wrong.statusCode, wrong.body).toBe(401);
      }
      const [counted] = await getOperatorDatabase()
        .select({ failedLoginCount: users.failed_login_count })
        .from(users)
        .where(eq(users.id, user.id));
      expect(counted?.failedLoginCount).toBe(MAX_PASSWORD_STEP_UP_ATTEMPTS - 1);

      const spent = await stepUp();
      expect(spent.statusCode, spent.body).toBe(401);
      expect(spent.body).toContain('signed out');

      // The session that spent the budget no longer authenticates.
      const afterwards = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/auth/me/auth-methods'),
        token,
      });
      expect(afterwards.statusCode, afterwards.body).toBe(401);
    });
  });

  describe('POST /api/v1/auth/password/change', () => {
    it('answers a wrong current password 400 on `current_password`, never 401, and changes nothing', async () => {
      const { user, password } = await createTestUserWithPassword();
      const token = await generateTestToken({ userId: user.public_id, stepUp: true });

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/password/change'),
        token,
        payload: {
          current_password: 'Not-The-Password-42!',
          new_password: 'A-Brand-New-Passphrase-42!',
        },
      });

      expect(response.statusCode, response.body).toBe(400);
      expect(response.json()).toMatchObject({
        error: { reason: 'current_password_incorrect', errors: [{ field: 'current_password' }] },
      });
      const login = await injectUnauthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/login'),
        payload: { email: user.email, password },
      });
      expect(login.statusCode, login.body).toBe(200);
    });

    it("emails the owner that the password changed, with a this-wasn't-me line", async () => {
      const { user, password } = await createTestUserWithPassword();
      const token = await generateTestToken({ userId: user.public_id, stepUp: true });

      const unscopedBefore = getUnscopedDatabaseAccessCount();

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/auth/password/change'),
        token,
        payload: { current_password: password, new_password: 'A-Brand-New-Passphrase-42!' },
      });
      expect(response.statusCode, response.body).toBe(200);
      // The outbox row is written in the owner's context, never on the context-free handle.
      expect(getUnscopedDatabaseAccessCount() - unscopedBefore).toBe(0);

      const notices = await getOperatorDatabase()
        .select({ to: mail_outbox.to_addresses, html: mail_outbox.html })
        .from(mail_outbox)
        .where(eq(mail_outbox.subject, 'Your password was changed'));
      const notice = notices.find((row) => JSON.stringify(row.to) === JSON.stringify([user.email]));
      expect(notice?.html).toContain("This wasn't me?");
    });
  });
});
