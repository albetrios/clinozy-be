import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { generateTestTokenAndSession } from '@/tests/helpers/test-auth.js';
import { captureNextVerificationCode } from '@/tests/helpers/verification-code.helper.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { verification_tokens } from '@/domains/auth/sub-domains/auth-method/verification-token/verification-token.schema.js';
import { getUnscopedDatabaseAccessCount } from '@/infrastructure/database/pool/unscoped-query-counter.js';

/**
 * The email-code step-up of a passwordless account redeems its code in one transaction, inside a
 * database context: a query without one reads and writes on the context-free request handle.
 */
describe('POST /auth/step-up by email code — database context', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
  });

  /** A signed-in passwordless person with a live email code. */
  async function personWithLiveCode() {
    const user = await createTestUser({ isEmailVerified: true });
    const { token } = await generateTestTokenAndSession({ userId: user.public_id });
    const codePromise = captureNextVerificationCode(user.email);
    const sent = await injectUnauthenticated(app, {
      method: 'POST',
      url: testApiPath('/auth/email/send-code'),
      payload: { email: user.email },
    });
    expect(sent.statusCode, sent.body).toBe(200);
    return { user, token, code: await codePromise };
  }

  function stepUp(token: string, code: string) {
    return injectAuthenticated(app, {
      method: 'POST',
      url: testApiPath('/auth/step-up'),
      token,
      payload: { code },
    });
  }

  async function liveCodeCount(userId: number): Promise<number> {
    const rows = await getOperatorDatabase()
      .select({ id: verification_tokens.id })
      .from(verification_tokens)
      .where(and(eq(verification_tokens.user_id, userId), isNull(verification_tokens.used_at)));
    return rows.length;
  }

  it('redeems the code, and every other live one, only inside a database context', async () => {
    const { user, token, code } = await personWithLiveCode();
    const unscopedBefore = getUnscopedDatabaseAccessCount();

    const steppedUp = await stepUp(token, code);

    expect(steppedUp.statusCode, steppedUp.body).toBe(200);
    expect(getUnscopedDatabaseAccessCount() - unscopedBefore).toBe(0);
    expect(await liveCodeCount(user.id)).toBe(0);
  });

  it('refuses a wrong code with 401, still inside a context, and leaves the live code alone', async () => {
    const { user, token, code } = await personWithLiveCode();
    const unscopedBefore = getUnscopedDatabaseAccessCount();

    const wrong = await stepUp(token, code === 'ZZZZZZ' ? 'YYYYYY' : 'ZZZZZZ');

    expect(wrong.statusCode, wrong.body).toBe(401);
    expect(getUnscopedDatabaseAccessCount() - unscopedBefore).toBe(0);
    expect(await liveCodeCount(user.id)).toBe(1);
  });

  /** Asks for a code; the answer is the same 200 either way, so TEST_MODE's echo tells if one was issued. */
  async function askForCode(email: string): Promise<string | undefined> {
    const sent = await injectUnauthenticated(app, {
      method: 'POST',
      url: testApiPath('/auth/email/send-code'),
      payload: { email },
    });
    expect(sent.statusCode, sent.body).toBe(200);
    const body = sent.json() as { data: { debug_verification_code?: string } };
    return body.data.debug_verification_code;
  }

  it('emails a new code as soon as the last one was used, and not before', async () => {
    const { user, token, code } = await personWithLiveCode();
    // The code is still in flight: asking again answers 200 and emails nothing.
    expect(await askForCode(user.email)).toBeUndefined();

    const login = await injectUnauthenticated(app, {
      method: 'POST',
      url: testApiPath('/auth/email/login'),
      payload: { email: user.email, code },
    });
    expect(login.statusCode, login.body).toBe(200);

    // "Confirm it's you" right after signing in: a new code, which works.
    const second = await askForCode(user.email);
    expect(second).toMatch(/^[A-Z0-9]{6}$/);
    expect(second).not.toBe(code);
    expect((await stepUp(token, second ?? '')).statusCode).toBe(200);

    // And again after the step-up spent that one.
    expect(await askForCode(user.email)).toMatch(/^[A-Z0-9]{6}$/);
  });
});
