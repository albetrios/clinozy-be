import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { database } from '@/infrastructure/database/connection.js';
import { webhooks } from '@/domains/notify/sub-domains/webhook/webhook.schema.js';
import { resetEnvCacheForTests } from '@/shared/config/env.config.js';
import {
  DATABASE_APP_ROLE,
  DATABASE_MAINTENANCE_ROLE,
} from '@/shared/constants/project-identity.constants.js';
import { ConfigurationError } from '@/shared/errors/index.js';
import {
  decryptFieldSecret,
  encryptFieldSecret,
} from '@/shared/utils/security/field-secret-encryption.util.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { createTestWebhook } from '@/tests/factories/webhook.factory.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  FIELD_SECRET_ROTATION_COLUMNS,
  assertConnectedRoleBypassesRowLevelSecurity,
  rotateFieldSecrets,
} from '@/scripts/ops/secrets-key-rotate.js';

const KEY_V1 = '11'.repeat(32);
const KEY_V2 = '22'.repeat(32);
const MFA_COLUMN = 'auth.mfa_methods.encrypted_secret';
const WEBHOOK_COLUMN = 'notify.webhooks.encrypted_secret';
const WEBHOOK_PREVIOUS_COLUMN = 'notify.webhooks.encrypted_secret_previous';
const OLD_SECRET = 'rotation-test-secret-on-v1';
const CURRENT_SECRET = 'rotation-test-secret-on-v2';

/**
 * The secrets-key rotation (`pnpm ops:secrets:rotate`): every `encryptFieldSecret` column moves
 * onto the current `SECRETS_ENCRYPTION` key version, so a stored secret still decrypts once the old
 * key leaves the keyring. This lane's role bypasses RLS, as the script's connection must.
 */
describe('rotateFieldSecrets', () => {
  const originalSecretsKeys = process.env.SECRETS_ENCRYPTION_KEYS;
  const originalCurrentVersion = process.env.SECRETS_ENCRYPTION_CURRENT_VERSION;

  function useKeyVersion(version: 'v1' | 'v2'): void {
    process.env.SECRETS_ENCRYPTION_KEYS = JSON.stringify({ v1: KEY_V1, v2: KEY_V2 });
    process.env.SECRETS_ENCRYPTION_CURRENT_VERSION = version;
    resetEnvCacheForTests();
  }

  function restoreEnvVar(name: string, original: string | undefined): void {
    if (original === undefined) delete process.env[name];
    else process.env[name] = original;
  }

  /** A webhook whose signing key is stored as `ciphertext`; returns its row id. */
  async function storeWebhookSecret(ciphertext: string): Promise<number> {
    const organization = await createTestOrganization({
      ownerUserId: (await createTestUser()).id,
    });
    const webhook = await createTestWebhook({ organizationId: organization.id });
    await database
      .update(webhooks)
      .set({ encrypted_secret: ciphertext, encrypted_secret_previous: null })
      .where(eq(webhooks.id, webhook.id));
    return webhook.id;
  }

  async function readWebhook(webhookId: number) {
    const [row] = await database
      .select({
        secret: webhooks.encrypted_secret,
        previousSecret: webhooks.encrypted_secret_previous,
      })
      .from(webhooks)
      .where(eq(webhooks.id, webhookId));
    return row!;
  }

  beforeEach(async () => {
    await cleanupDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    restoreEnvVar('SECRETS_ENCRYPTION_KEYS', originalSecretsKeys);
    restoreEnvVar('SECRETS_ENCRYPTION_CURRENT_VERSION', originalCurrentVersion);
    resetEnvCacheForTests();
  });

  it('walks every column that holds a field secret', () => {
    expect(FIELD_SECRET_ROTATION_COLUMNS.map(({ column }) => column)).toEqual([
      MFA_COLUMN,
      WEBHOOK_COLUMN,
      WEBHOOK_PREVIOUS_COLUMN,
    ]);
  });

  it('re-encrypts a webhook secret onto the current version, leaving one already there alone', async () => {
    useKeyVersion('v1');
    const oldCiphertext = encryptFieldSecret(OLD_SECRET);
    expect(oldCiphertext).toMatch(/^v1:/);
    const oldWebhookId = await storeWebhookSecret(oldCiphertext);
    useKeyVersion('v2');
    const currentCiphertext = encryptFieldSecret(CURRENT_SECRET);
    const currentWebhookId = await storeWebhookSecret(currentCiphertext);

    // Dry run: reports the one old row and writes nothing.
    expect(await rotateFieldSecrets({ apply: false })).toEqual({
      apply: false,
      currentVersion: 'v2',
      updatedByColumn: { [MFA_COLUMN]: 0, [WEBHOOK_COLUMN]: 1, [WEBHOOK_PREVIOUS_COLUMN]: 0 },
    });
    expect((await readWebhook(oldWebhookId)).secret).toBe(oldCiphertext);

    // Apply: the old row moves to v2 and still holds the same secret.
    const applied = await rotateFieldSecrets({ apply: true });
    expect(applied.updatedByColumn[WEBHOOK_COLUMN]).toBe(1);
    const { secret: rotatedCiphertext } = await readWebhook(oldWebhookId);
    expect(rotatedCiphertext).toMatch(/^v2:/);
    expect((await readWebhook(currentWebhookId)).secret).toBe(currentCiphertext);

    // The old key can now leave the keyring: the rotated secret decrypts with v2 alone.
    process.env.SECRETS_ENCRYPTION_KEYS = JSON.stringify({ v2: KEY_V2 });
    resetEnvCacheForTests();
    expect(decryptFieldSecret(rotatedCiphertext)).toBe(OLD_SECRET);

    // A second pass finds nothing left to rotate.
    useKeyVersion('v2');
    const rerun = await rotateFieldSecrets({ apply: true });
    expect(rerun.updatedByColumn[WEBHOOK_COLUMN]).toBe(0);
  });

  it('moves the prior signing key too: the worker signs with it during the rotation overlap', async () => {
    useKeyVersion('v1');
    const previousCiphertext = encryptFieldSecret(OLD_SECRET);
    useKeyVersion('v2');
    const webhookId = await storeWebhookSecret(encryptFieldSecret(CURRENT_SECRET));
    await database
      .update(webhooks)
      .set({ encrypted_secret_previous: previousCiphertext })
      .where(eq(webhooks.id, webhookId));

    const applied = await rotateFieldSecrets({ apply: true });

    expect(applied.updatedByColumn).toEqual({
      [MFA_COLUMN]: 0,
      [WEBHOOK_COLUMN]: 0,
      [WEBHOOK_PREVIOUS_COLUMN]: 1,
    });
    const { previousSecret } = await readWebhook(webhookId);
    expect(previousSecret).toMatch(/^v2:/);
    expect(decryptFieldSecret(previousSecret ?? '')).toBe(OLD_SECRET);
  });

  describe('the connected role', () => {
    it('accepts the role this lane connects with, which bypasses row-level security', async () => {
      await expect(assertConnectedRoleBypassesRowLevelSecurity()).resolves.toBeUndefined();
    });

    it.each([[DATABASE_APP_ROLE], [DATABASE_MAINTENANCE_ROLE]])(
      'refuses %s, which is subject to row-level security',
      async (role) => {
        await database.transaction(async (transaction) => {
          await transaction.execute(sql`SET LOCAL ROLE ${sql.identifier(role)}`);

          const failure = await assertConnectedRoleBypassesRowLevelSecurity(transaction).then(
            () => null,
            (error: unknown) => error,
          );

          expect(failure).toBeInstanceOf(ConfigurationError);
          expect((failure as ConfigurationError).message).toContain(role);
        });
      },
    );

    it.each([[true], [false]])(
      'stops before it reads a value when the role cannot bypass it (apply: %s)',
      async (apply) => {
        useKeyVersion('v1');
        const oldCiphertext = encryptFieldSecret(OLD_SECRET);
        const webhookId = await storeWebhookSecret(oldCiphertext);
        useKeyVersion('v2');
        vi.spyOn(database, 'execute').mockResolvedValueOnce({
          rows: [{ role_name: DATABASE_APP_ROLE, bypasses_row_level_security: false }],
        } as never);
        const readStoredValues = vi.spyOn(FIELD_SECRET_ROTATION_COLUMNS[0]!, 'readStoredValues');

        await expect(rotateFieldSecrets({ apply })).rejects.toBeInstanceOf(ConfigurationError);

        expect(readStoredValues).not.toHaveBeenCalled();
        expect((await readWebhook(webhookId)).secret).toBe(oldCiphertext);
      },
    );
  });
});
