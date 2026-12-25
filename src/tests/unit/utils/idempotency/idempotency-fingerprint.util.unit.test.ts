import { describe, expect, it } from 'vitest';
import {
  buildIdempotencyRequestFingerprint,
  isIdempotencyRouteExcluded,
  responseBodyContainsSecretFields,
} from '@/shared/utils/idempotency/idempotency-fingerprint.util.js';

describe('buildIdempotencyRequestFingerprint', () => {
  it('differs when method, route, or body change', () => {
    const base = buildIdempotencyRequestFingerprint({
      method: 'POST',
      routePath: '/organizations',
      body: { name: 'A' },
    });
    const differentMethod = buildIdempotencyRequestFingerprint({
      method: 'PUT',
      routePath: '/organizations',
      body: { name: 'A' },
    });
    const differentRoute = buildIdempotencyRequestFingerprint({
      method: 'POST',
      routePath: '/api/v1/tenancy/organization/memberships',
      body: { name: 'A' },
    });
    const differentBody = buildIdempotencyRequestFingerprint({
      method: 'POST',
      routePath: '/organizations',
      body: { name: 'B' },
    });
    expect(differentMethod).not.toBe(base);
    expect(differentRoute).not.toBe(base);
    expect(differentBody).not.toBe(base);
  });
});

describe('buildIdempotencyRequestFingerprint — the concrete record (G2-6)', () => {
  const routePath = '/api/v1/app/patients/:patient_id';
  const body = { name: 'Same body' };

  it('differs when the same template and body target another record', () => {
    const patientA = buildIdempotencyRequestFingerprint({
      method: 'PATCH',
      routePath,
      pathParameters: { patient_id: 'pat_A' },
      body,
    });
    const patientB = buildIdempotencyRequestFingerprint({
      method: 'PATCH',
      routePath,
      pathParameters: { patient_id: 'pat_B' },
      body,
    });
    expect(patientB).not.toBe(patientA);
  });

  it('is stable across path-parameter key order', () => {
    const first = buildIdempotencyRequestFingerprint({
      method: 'PATCH',
      routePath: '/api/v1/app/patients/:patient_id/notes/:note_id',
      pathParameters: { patient_id: 'pat_A', note_id: 'note_A' },
      body,
    });
    const reordered = buildIdempotencyRequestFingerprint({
      method: 'PATCH',
      routePath: '/api/v1/app/patients/:patient_id/notes/:note_id',
      pathParameters: { note_id: 'note_A', patient_id: 'pat_A' },
      body,
    });
    expect(reordered).toBe(first);
  });

  it('fingerprints a route without path parameters exactly as before', () => {
    const withoutParameters = buildIdempotencyRequestFingerprint({
      method: 'POST',
      routePath: '/api/v1/app/patients',
      body,
    });
    const withEmptyParameters = buildIdempotencyRequestFingerprint({
      method: 'POST',
      routePath: '/api/v1/app/patients',
      pathParameters: {},
      body,
    });
    expect(withEmptyParameters).toBe(withoutParameters);
  });
});

describe('isIdempotencyRouteExcluded', () => {
  // Matched against the full prefixed Fastify route template (request.routeOptions.url), e.g.
  // `/api/v1/auth/login` — the patterns are suffix-anchored so the /api/v{n} prefix is irrelevant.
  it('excludes auth token issuance and api-key creation routes', () => {
    expect(isIdempotencyRouteExcluded('/api/v1/auth/login')).toBe(true);
    expect(isIdempotencyRouteExcluded('/api/v1/auth/email/login')).toBe(true);
    expect(isIdempotencyRouteExcluded('/api/v1/auth/mfa/login')).toBe(true);
    expect(isIdempotencyRouteExcluded('/api/v1/auth/oauth/google/callback')).toBe(true);
    expect(isIdempotencyRouteExcluded('/api/v1/auth/webauthn/authenticate/verify')).toBe(true);
    expect(isIdempotencyRouteExcluded('/api/v1/auth/refresh')).toBe(true);
    expect(isIdempotencyRouteExcluded('/api/v1/tenancy/organization/api-keys')).toBe(true);
  });

  it('does not exclude account-level or non-issuance routes', () => {
    expect(isIdempotencyRouteExcluded('/api/v1/tenancy/organizations')).toBe(false);
    expect(isIdempotencyRouteExcluded('/api/v1/tenancy/organization/memberships')).toBe(false);
    expect(isIdempotencyRouteExcluded('/api/v1/billing/subscriptions')).toBe(false);
  });
});

describe('responseBodyContainsSecretFields', () => {
  it('detects token and raw key fields in JSON responses', () => {
    expect(
      responseBodyContainsSecretFields(
        JSON.stringify({ data: { access_token: 'jwt', session_public_id: 'sess' } }),
      ),
    ).toBe(true);
    expect(responseBodyContainsSecretFields(JSON.stringify({ data: { raw_key: 'ak_abc' } }))).toBe(
      true,
    );
    expect(
      responseBodyContainsSecretFields(JSON.stringify({ data: { id: 'org-1', name: 'Acme' } })),
    ).toBe(false);
  });

  it('route-audit-#3: flags recovery codes and presigned-URL fields (no-store + no idempotency cache)', () => {
    // MFA recovery codes — plaintext single-use MFA-bypass material.
    expect(
      responseBodyContainsSecretFields(
        JSON.stringify({ data: { recovery_codes: ['ABCD-1234'], method_public_id: 'm1' } }),
      ),
    ).toBe(true);
    // GDPR data-export presigned download URL (carries X-Amz-Signature).
    expect(
      responseBodyContainsSecretFields(
        JSON.stringify({ data: { download_url: 'https://s3/...' } }),
      ),
    ).toBe(true);
    // Upload presign URL.
    expect(
      responseBodyContainsSecretFields(JSON.stringify({ data: { upload_url: 'https://s3/...' } })),
    ).toBe(true);
  });

  it('C-5: flags the signed patient photo / report URLs', () => {
    for (const field of ['file_url', 'thumbnail_url']) {
      expect(
        responseBodyContainsSecretFields(
          JSON.stringify({ data: { [field]: 'https://s3/key?X-Amz-Signature=abc' } }),
        ),
      ).toBe(true);
    }
  });

  it('keeps an answer whose secret-named field holds null, so its create is replayed', () => {
    expect(
      responseBodyContainsSecretFields(
        JSON.stringify({ data: { id: 'pim_1', file_url: null, thumbnail_url: null } }),
      ),
    ).toBe(false);
    expect(
      responseBodyContainsSecretFields(JSON.stringify({ data: { access_token: null, id: 'x' } })),
    ).toBe(false);
    // A secret-named object, even an empty one, still counts as a value.
    expect(responseBodyContainsSecretFields(JSON.stringify({ data: { refresh_token: {} } }))).toBe(
      true,
    );
  });

  // The logs hide personal data, but it is not a secret: a branch, contact or supplier always
  // answers an `email` key, and a repeated key must replay that answer, not run the write again.
  it('keeps an answer that carries personal data only: email, phone, names, notes', () => {
    const contact = {
      id: 'con_p3k8w2m9x4r7n1v5a1b2c',
      email: 'riya@example.com',
      phone: '+919812345678',
      first_name: 'Riya',
      notes: 'Prefers mornings',
      is_email_verified: true,
    };
    expect(responseBodyContainsSecretFields(JSON.stringify({ data: contact }))).toBe(false);
    expect(
      responseBodyContainsSecretFields(JSON.stringify({ data: { ...contact, email: null } })),
    ).toBe(false);
    expect(
      responseBodyContainsSecretFields(
        JSON.stringify({ data: { ...contact, access_token: 'leak' } }),
      ),
    ).toBe(true);
  });

  it('sec-C/M #12: catches secret fields via the isSecretKey backstop (beyond the named allowlist)', () => {
    // Fields NOT in IDEMPOTENCY_SECRET_RESPONSE_FIELD_NAMES but caught by the substring matcher.
    expect(responseBodyContainsSecretFields(JSON.stringify({ data: { client_secret: 's' } }))).toBe(
      true,
    );
    expect(responseBodyContainsSecretFields(JSON.stringify({ data: { csrf_token: 't' } }))).toBe(
      true,
    );
    expect(responseBodyContainsSecretFields(JSON.stringify({ data: { password: 'p' } }))).toBe(
      true,
    );
  });

  it('fails closed via a substring scan when the response body is not valid JSON', () => {
    // The onSend hook can encounter a non-JSON body; the parse-failure branch must still detect
    // secret-bearing fields rather than caching them.
    expect(responseBodyContainsSecretFields('<<<not json "access_token": "leak" >>>')).toBe(true);
    expect(responseBodyContainsSecretFields('totally benign plaintext response')).toBe(false);
  });
});
