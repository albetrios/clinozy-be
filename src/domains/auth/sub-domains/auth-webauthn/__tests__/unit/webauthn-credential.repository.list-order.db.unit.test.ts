import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { database } from '@/infrastructure/database/connection.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { WebauthnCredentialRepository } from '@/domains/auth/sub-domains/auth-webauthn/webauthn-credential.repository.js';
import { webauthn_credentials } from '@/domains/auth/sub-domains/auth-webauthn/webauthn-credential.schema.js';

/** Without an `ORDER BY` a limited read answers in heap order, which an update of a row changes. */
describe('WebauthnCredentialRepository.listActiveByUserId — order (database)', () => {
  const repository = new WebauthnCredentialRepository();

  beforeEach(async () => {
    await cleanupDatabase();
  });

  it('lists the passkeys newest first, ties by id, whatever order the rows lie in', async () => {
    const user = await createTestUser();
    const createdAtByCredentialId = {
      'cred-oldest': new Date('2026-01-01T10:00:00.000Z'),
      'cred-tied-first': new Date('2026-02-01T10:00:00.000Z'),
      'cred-tied-second': new Date('2026-02-01T10:00:00.000Z'),
      'cred-newest': new Date('2026-03-01T10:00:00.000Z'),
    };
    for (const credentialId of Object.keys(createdAtByCredentialId)) {
      await repository.createCredential({
        user_id: user.id,
        credential_id: credentialId,
        public_key: `pk-${credentialId}`,
        counter: 0,
        device_type: 'singleDevice',
        backed_up: false,
        transports: ['internal'],
      });
    }
    // Rewritten newest first, so the heap order is not the wanted order either.
    for (const [credentialId, createdAt] of Object.entries(createdAtByCredentialId).reverse()) {
      await database
        .update(webauthn_credentials)
        .set({ created_at: createdAt })
        .where(eq(webauthn_credentials.credential_id, credentialId));
    }

    const listed = await repository.listActiveByUserId(user.id);

    expect(listed.map((credential) => credential.credential_id)).toEqual([
      'cred-newest',
      'cred-tied-second',
      'cred-tied-first',
      'cred-oldest',
    ]);
  });
});
