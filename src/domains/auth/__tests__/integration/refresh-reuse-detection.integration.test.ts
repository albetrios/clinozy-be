import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { createTestUserWithPassword } from '@/tests/factories/user.factory.js';
import { sessions } from '@/domains/auth/sub-domains/auth-session/auth-session.schema.js';
import { REFRESH_TOKEN_REUSE_GRACE_MS } from '@/shared/constants/security.constants.js';

const ALLOWED_ORIGIN = 'http://localhost:3000';

function sessionCookiePair(headers: {
  'set-cookie'?: string | string[] | number | undefined;
}): string {
  const raw = headers['set-cookie'];
  const cookies = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith('session_id='));
  expect(sessionCookie).toBeDefined();
  return String(sessionCookie).split(';')[0]!.trim();
}

describe('refresh-token reuse detection only acts on issued secrets', () => {
  let application: FastifyInstance;

  beforeAll(async () => {
    const { app: testApplication } = await createTestApp();
    application = testApplication;
  });

  afterAll(async () => {
    await application.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
  });

  async function login(email: string, password: string) {
    const response = await injectUnauthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/login'),
      payload: { email, password },
    });
    expect(response.statusCode).toBe(200);
    return {
      accessToken: (response.json() as { data: { access_token: string } }).data.access_token,
      cookie: sessionCookiePair(response.headers),
    };
  }

  function refresh(cookie: string) {
    return application.inject({
      method: 'POST',
      url: testApiPath('/auth/refresh'),
      headers: { cookie, origin: ALLOWED_ORIGIN },
      payload: {},
    });
  }

  it('a stolen bearer cannot log the user out everywhere with a made-up secret', async () => {
    const { user, password } = await createTestUserWithPassword();
    const attackerHeld = await login(user.email, password);
    const victimDevice = await login(user.email, password);

    // The stolen bearer can list session ids — but holds no refresh secret.
    const sessionsResponse = await injectAuthenticated(application, {
      method: 'GET',
      url: testApiPath('/auth/me/sessions'),
      token: attackerHeld.accessToken,
    });
    expect(sessionsResponse.statusCode).toBe(200);
    const victimSessionId = victimDevice.cookie.slice('session_id='.length).split('.')[0]!;
    const listed = (sessionsResponse.json() as { data: Array<{ id: string }> }).data;
    expect(listed.map((session) => session.id)).toContain(victimSessionId);

    for (const fabricated of ['made-up-secret', 'made-up~not-a-real-mac']) {
      const forged = await refresh(`session_id=${victimSessionId}.${fabricated}`);
      expect(forged.statusCode).toBe(401);
    }

    // Nothing was revoked: both sessions still work.
    const meStillWorks = await injectAuthenticated(application, {
      method: 'GET',
      url: testApiPath('/users/me'),
      token: attackerHeld.accessToken,
    });
    expect(meStillWorks.statusCode).toBe(200);
    const victimRefresh = await refresh(victimDevice.cookie);
    expect(victimRefresh.statusCode).toBe(200);
  });

  /** Moves the session's last rotation far enough into the past that its window is over. */
  async function endRenewalWindow(cookie: string): Promise<void> {
    const sessionPublicId = cookie.slice('session_id='.length).split('.')[0]!;
    await getOperatorDatabase()
      .update(sessions)
      .set({
        refresh_token_rotated_at: new Date(Date.now() - REFRESH_TOKEN_REUSE_GRACE_MS - 1000),
      })
      .where(eq(sessions.public_id, sessionPublicId));
  }

  async function expectSignedIn(accessToken: string): Promise<void> {
    const me = await injectAuthenticated(application, {
      method: 'GET',
      url: testApiPath('/users/me'),
      token: accessToken,
    });
    expect(me.statusCode).toBe(200);
  }

  // Bug 39: a page reloaded on a slow connection sends the same cookie again and again, because no
  // answer reached it. The third one used to sign the person out on every device.
  it.each(['one after another', 'all at once'])(
    'accepts five renewals with the same cookie, %s, and leaves other devices alone',
    async (order) => {
      const { user, password } = await createTestUserWithPassword();
      const device = await login(user.email, password);
      const otherDevice = await login(user.email, password);

      const answers =
        order === 'all at once'
          ? await Promise.all([1, 2, 3, 4, 5].map(() => refresh(device.cookie)))
          : [];
      while (answers.length < 5) answers.push(await refresh(device.cookie));

      expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200, 200, 200, 200]);
      await expectSignedIn(otherDevice.accessToken);
      // Whichever answer the browser keeps, its cookie renews after the window too.
      await endRenewalWindow(device.cookie);
      const kept = await refresh(sessionCookiePair(answers[0]!.headers));
      expect(kept.statusCode).toBe(200);
      await expectSignedIn((kept.json() as { data: { access_token: string } }).data.access_token);
    },
  );

  // Someone with a copy of the cookie and its owner, both at work: each renewal ends the other's
  // access token, so the other one renews moments later.
  it('ends every session as soon as two holders of one cookie renew in turn', async () => {
    const { user, password } = await createTestUserWithPassword();
    const owner = await login(user.email, password);
    const otherDevice = await login(user.email, password);

    const thief = await refresh(owner.cookie);
    const ownerAgain = await refresh(owner.cookie);
    expect([thief.statusCode, ownerAgain.statusCode]).toEqual([200, 200]);
    expect((await refresh(sessionCookiePair(thief.headers))).statusCode).toBe(200);

    expect((await refresh(sessionCookiePair(ownerAgain.headers))).statusCode).toBe(401);
    expect((await refresh(otherDevice.cookie)).statusCode).toBe(401);
  });

  it('replaying an issued, retired secret still revokes the whole session family', async () => {
    const { user, password } = await createTestUserWithPassword();
    const device = await login(user.email, password);
    const otherDevice = await login(user.email, password);

    const firstRotation = await refresh(device.cookie);
    expect(firstRotation.statusCode).toBe(200);
    await endRenewalWindow(device.cookie);
    const secondRotation = await refresh(sessionCookiePair(firstRotation.headers));
    expect(secondRotation.statusCode).toBe(200);
    const newestCookie = sessionCookiePair(secondRotation.headers);

    const replay = await refresh(device.cookie);
    expect(replay.statusCode).toBe(401);

    // The issued secret proved a replay: every session of the user is gone.
    expect((await refresh(newestCookie)).statusCode).toBe(401);
    const otherDeviceMe = await injectAuthenticated(application, {
      method: 'GET',
      url: testApiPath('/users/me'),
      token: otherDevice.accessToken,
    });
    expect(otherDeviceMe.statusCode).toBe(401);
  });
});
