import { generateKeyPairSync } from 'node:crypto';

/** The value as a PEM (escaped newlines restored), or undefined when it holds none. */
function pemOrUndefined(value: string | undefined, marker: string): string | undefined {
  return value?.includes(marker) ? value.replaceAll('\\n', '\n') : undefined;
}

/**
 * Gives the test process a JWT signing keypair in `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`: the pair
 * the environment already holds (`.env.local`, CI's `test-env` action), else a new one.
 *
 * @remarks
 * - **Algorithm:** the global setup calls this once, so every worker inherits one pair; the setup
 *   file calls it again for the configurations without a global setup (Stryker). Half a pair is
 *   replaced whole: a private key never signs for a public key it does not match.
 * - **Side effects:** writes both variables to `process.env`.
 * - **Notes:** no key is committed. The pair that was, until 28 December 2026, stays refused on
 *   every hosted deploy (`FORBIDDEN_TEST_JWT_KEY_FINGERPRINTS` in `env-schema.ts`).
 */
export function ensureTestJwtKeypair(): void {
  const privateKey = pemOrUndefined(process.env.JWT_PRIVATE_KEY, 'BEGIN PRIVATE KEY');
  const publicKey = pemOrUndefined(process.env.JWT_PUBLIC_KEY, 'BEGIN PUBLIC KEY');
  const keypair =
    privateKey && publicKey
      ? { privateKey, publicKey }
      : generateKeyPairSync('rsa', {
          modulusLength: 2048,
          publicKeyEncoding: { type: 'spki', format: 'pem' },
          privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
  process.env.JWT_PRIVATE_KEY = keypair.privateKey;
  process.env.JWT_PUBLIC_KEY = keypair.publicKey;
}
