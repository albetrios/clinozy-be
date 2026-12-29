import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { database } from '@/infrastructure/database/connection.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { generateRefreshSecret } from '@/domains/auth/auth.http.util.js';
import { AuthSessionRepository } from '@/domains/auth/sub-domains/auth-session/auth-session.repository.js';
import { AuthSessionService } from '@/domains/auth/sub-domains/auth-session/auth-session.service.js';
import { sessions } from '@/domains/auth/sub-domains/auth-session/auth-session.schema.js';
import { hashRefreshSecret } from '@/domains/auth/sub-domains/auth-session/session-renewal.js';
import type { UserService } from '@/domains/user/user.service.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';

/**
 * audit-#2 and bug 39: renewals sent together with one refresh secret are one browser. The row lock
 * decides them one after the other, so the first rotates and the rest repeat its answer.
 */
describe('refreshSessionCredentials under concurrency (database — audit-#2, bug 39)', () => {
  const service = new AuthSessionService(
    { findById: async () => null } as unknown as UserService,
    new AuthSessionRepository(),
  );

  beforeEach(async () => {
    await cleanupDatabase();
  });

  it('answers five simultaneous renewals with one and the same current secret', async () => {
    const user = await createTestUser({ email: 'refresh-race@example.com' });
    const refreshSecret = generateRefreshSecret({ userPublicId: user.public_id });
    const publicId = generatePublicId('authSession');
    await database.insert(sessions).values({
      public_id: publicId,
      user_id: user.id,
      token_hash: `tok-${publicId}`,
      refresh_token_hash: hashRefreshSecret(refreshSecret),
      ip_address: '127.0.0.1',
      expires_at: new Date(Date.now() + 86_400_000),
    });

    const answers = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((name) =>
        service.refreshSessionCredentials({
          sessionPublicId: publicId,
          userPublicId: user.public_id,
          refreshSecret,
          nextAccessToken: `access-${name}`,
        }),
      ),
    );

    const secrets = new Set(answers.map((answer) => answer.refresh_secret));
    expect(secrets.size).toBe(1);
    const [row] = await database.select().from(sessions).where(eq(sessions.public_id, publicId));
    expect(row!.is_revoked).toBe(false);
    expect(row!.refresh_token_hash).toBe(hashRefreshSecret([...secrets][0]!));
    expect(row!.retired_refresh_tokens.map((entry) => entry.hash)).toEqual([
      hashRefreshSecret(refreshSecret),
    ]);
  });
});
