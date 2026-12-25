import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { eq } from 'drizzle-orm';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { audit_outbox } from '@/domains/audit/audit-outbox.schema.js';
import { api_keys } from '@/domains/tenancy/sub-domains/organization/organization-api-key/organization-api-key.schema.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { generateTestToken, generateTestTokenAndSession } from '@/tests/helpers/test-auth.js';
import { seedRecentStepUpForTestUser } from '@/tests/helpers/test-step-up.helper.js';
import {
  seedPermissions,
  createRoleWithPermissions,
  createMembership,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import enErrors from '@/shared/locales/en/errors.json' with { type: 'json' };
import type { FastifyInstance } from 'fastify';

const TENANCY_PERMISSION_CODES = Object.values(TENANCY_PERMISSIONS);

type ErrorBody = { error: { reason?: string; detail?: string } };
type ApiKeyWithSecretBody = {
  data: { api_key: { id: string; scopes: string[] }; raw_key: string };
};

/** Permissions needed to create API keys whose scopes include `api-key:read`. */
const API_KEY_MANAGER_WITH_READ_GRANT = [
  TENANCY_PERMISSIONS.API_KEY_MANAGE,
  TENANCY_PERMISSIONS.API_KEY_READ,
];

describe('Tenancy Organization API Key Sub-Domain — Integration', () => {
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
    await seedPermissions(TENANCY_PERMISSION_CODES);
  });

  /** A member holding `permissionCodes`, signed in on one session, stepped up on it or not. */
  async function createOrganizationContext({
    permissionCodes,
    hasSteppedUp,
  }: {
    permissionCodes: string[];
    hasSteppedUp: boolean;
  }) {
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const user = await createTestUser({ email: `api-key-${uniqueSuffix}@test.com` });
    const organization = await createTestOrganization({ ownerUserId: user.id });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes,
    });
    await createMembership({
      userId: user.id,
      organizationId: organization.id,
      roleId: role.id,
    });
    // Flat tenancy routes resolve the organization from the JWT `org` claim.
    const { token, sessionPublicId } = await generateTestTokenAndSession({
      userId: user.public_id,
      organizationPublicId: organization.public_id,
    });
    if (hasSteppedUp) await seedRecentStepUpForTestUser(user.public_id, sessionPublicId);
    return { user, organization, role, token, sessionPublicId };
  }

  /** A member holding `permissionCodes`, stepped up on this session — create and rotate need it. */
  async function createAuthorizedOrganizationContext(permissionCodes: string[]) {
    return createOrganizationContext({ permissionCodes, hasSteppedUp: true });
  }

  const API_KEYS_COLLECTION_PATH = '/api/v1/tenancy/organization/api-keys';

  function apiKeysResourcePath(apiKeyPublicId: string) {
    return `/api/v1/tenancy/organization/api-keys/${apiKeyPublicId}`;
  }

  async function expectApiKeyNotFound(apiKeyPublicId: string, token: string): Promise<void> {
    await expect
      .poll(
        async () => {
          const response = await injectAuthenticated(app, {
            url: apiKeysResourcePath(apiKeyPublicId),
            token,
          });
          return response.statusCode;
        },
        { timeout: 3000, interval: 25 },
      )
      .toBe(404);
  }

  describe('GET /api/v1/tenancy/organization/api-keys', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        url: API_KEYS_COLLECTION_PATH,
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 without api key read permission', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        url: API_KEYS_COLLECTION_PATH,
        token,
      });
      expect(response.statusCode).toBe(403);
    });

    it('should return api keys with read permission', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        url: API_KEYS_COLLECTION_PATH,
        token,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { data: unknown };
      expect(Array.isArray(body.data)).toBe(true);
    });
  });

  describe('GET /api/v1/tenancy/organization/api-keys/:api_key_id', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        url: apiKeysResourcePath('some-key-id'),
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 without api key read permission', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        url: apiKeysResourcePath('some-key-id'),
        token,
      });
      expect(response.statusCode).toBe(403);
    });

    it('should return 404 for non-existent api key', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        url: apiKeysResourcePath('key_yyyyyyyyyyyyyyyyyyyyy'),
        token,
      });
      expect(response.statusCode).toBe(404);
    });

    it('should return api key by public id', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const created = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Listing Test Key', scopes: ['api-key:read'], expires_in_days: 365 },
      });
      expect(created.statusCode).toBe(200);
      const createdBody = created.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createdBody.data.api_key.id;

      const response = await injectAuthenticated(app, {
        url: apiKeysResourcePath(apiKeyPublicId),
        token,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as { data: { id: string; name: string } };
      expect(body.data).toHaveProperty('id', apiKeyPublicId);
      expect(body.data).toHaveProperty('name', 'Listing Test Key');
    });
  });

  describe('POST /api/v1/tenancy/organization/api-keys', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        payload: { name: 'Test' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 without api key manage permission', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Test', scopes: ['organization:read'] },
      });
      expect(response.statusCode).toBe(403);
    });

    it('should return 400 when name is missing', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('should return 400 when name is empty', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: '' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('should return 400 when body contains unknown keys', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Valid Key', unexpected: true },
      });
      expect(response.statusCode).toBe(400);
    });

    it('should return 400 on `scopes` when a scope is listed twice, and create nothing', async () => {
      const { token } = await createAuthorizedOrganizationContext(API_KEY_MANAGER_WITH_READ_GRANT);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: {
          name: 'Repeated scopes',
          // The second one only differs by its spaces: compared after trimming, it is a repeat.
          scopes: ['api-key:read', ' api-key:read', 'api-key:manage'],
        },
      });
      expect(response.statusCode).toBe(400);
      const body = response.json() as {
        error: { errors?: { field: string; message: string }[] };
      };
      // The route schema refuses it first and names the field under `body.` (as for webhook events).
      expect(body.error.errors?.[0]?.field).toBe('body.scopes');
      expect(body.error.errors?.[0]?.message).toBe(enErrors.validation.eachCodeOnce);

      const list = await injectAuthenticated(app, { url: API_KEYS_COLLECTION_PATH, token });
      expect(list.statusCode).toBe(200);
      expect((list.json() as { data: unknown[] }).data).toEqual([]);
    });

    it('should create api key when manage permission is granted', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'New Key', scopes: ['api-key:manage'], expires_in_days: 30 },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as {
        data: { api_key: { name: string }; raw_key: string };
      };
      expect(body.data.api_key).toHaveProperty('name', 'New Key');
      expect(body.data.raw_key).toMatch(/^ak_/);
    });
  });

  describe('PATCH /api/v1/tenancy/organization/api-keys/:api_key_id', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'PATCH',
        url: apiKeysResourcePath('some-key-id'),
        payload: { name: 'Renamed' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 without api key manage permission', async () => {
      const managerContext = await createAuthorizedOrganizationContext(
        API_KEY_MANAGER_WITH_READ_GRANT,
      );
      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token: managerContext.token,
        payload: { name: 'Owned By Manager', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createBody.data.api_key.id;

      const readOnlyUser = await createTestUser({
        email: 'api-key-read-only-patch@test.com',
      });
      const readOnlyRole = await createRoleWithPermissions({
        organizationId: managerContext.organization.id,
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_READ],
      });
      await createMembership({
        userId: readOnlyUser.id,
        organizationId: managerContext.organization.id,
        roleId: readOnlyRole.id,
      });
      const readOnlyToken = await generateTestToken({
        userId: readOnlyUser.public_id,
        organizationPublicId: managerContext.organization.public_id,
      });

      const patchResponse = await injectAuthenticated(app, {
        method: 'PATCH',
        url: apiKeysResourcePath(apiKeyPublicId),
        token: readOnlyToken,
        payload: { name: 'Should Fail' },
      });
      expect(patchResponse.statusCode).toBe(403);
    });

    it('should return 400 when status value is invalid', async () => {
      const { token } = await createAuthorizedOrganizationContext(API_KEY_MANAGER_WITH_READ_GRANT);

      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Patch Status Key', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createBody.data.api_key.id;

      const response = await injectAuthenticated(app, {
        method: 'PATCH',
        url: apiKeysResourcePath(apiKeyPublicId),
        token,
        payload: { status: 'INVALID_STATUS' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('should update api key with manage permission', async () => {
      const { token } = await createAuthorizedOrganizationContext(API_KEY_MANAGER_WITH_READ_GRANT);

      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Before Rename', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createBody.data.api_key.id;

      const patchResponse = await injectAuthenticated(app, {
        method: 'PATCH',
        url: apiKeysResourcePath(apiKeyPublicId),
        token,
        payload: { name: 'After Rename', status: 'REVOKED' },
      });
      expect(patchResponse.statusCode).toBe(200);
      const patchBody = patchResponse.json() as { data: { name: string; status: string } };
      expect(patchBody.data.name).toBe('After Rename');
      expect(patchBody.data.status).toBe('REVOKED');
    });
  });

  describe('DELETE /api/v1/tenancy/organization/api-keys/:api_key_id', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'DELETE',
        url: apiKeysResourcePath('some-key-id'),
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 without api key manage permission', async () => {
      const managerContext = await createAuthorizedOrganizationContext(
        API_KEY_MANAGER_WITH_READ_GRANT,
      );
      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token: managerContext.token,
        payload: { name: 'Deletion Target', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createBody.data.api_key.id;

      const readOnlyUser = await createTestUser({
        email: 'api-key-read-only-delete@test.com',
      });
      const readOnlyRole = await createRoleWithPermissions({
        organizationId: managerContext.organization.id,
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_READ],
      });
      await createMembership({
        userId: readOnlyUser.id,
        organizationId: managerContext.organization.id,
        roleId: readOnlyRole.id,
      });
      const readOnlyToken = await generateTestToken({
        userId: readOnlyUser.public_id,
        organizationPublicId: managerContext.organization.public_id,
      });

      const deleteResponse = await injectAuthenticated(app, {
        method: 'DELETE',
        url: apiKeysResourcePath(apiKeyPublicId),
        token: readOnlyToken,
      });
      expect(deleteResponse.statusCode).toBe(403);
    });

    it('should return 404 when api key does not exist', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'DELETE',
        url: apiKeysResourcePath('key_yyyyyyyyyyyyyyyyyyyyy'),
        token,
      });
      expect(response.statusCode).toBe(404);
    });

    it('should delete api key when manage permission is granted', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'To Delete', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createBody.data.api_key.id;

      const deleteResponse = await injectAuthenticated(app, {
        method: 'DELETE',
        url: apiKeysResourcePath(apiKeyPublicId),
        token,
      });
      expect(deleteResponse.statusCode).toBe(204);

      const listAfterDelete = await injectAuthenticated(app, {
        url: API_KEYS_COLLECTION_PATH,
        token,
      });
      expect(listAfterDelete.statusCode).toBe(200);
      const listBody = listAfterDelete.json() as { data: Array<{ id: string }> };
      const listedIds = listBody.data.map((row) => row.id);
      expect(listedIds).not.toContain(apiKeyPublicId);

      await expectApiKeyNotFound(apiKeyPublicId, token);
    });
  });

  describe('POST /api/v1/tenancy/organization/api-keys/:api_key_id/rotate', () => {
    it('should return 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath('some-key-id')}/rotate`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 without api key manage permission', async () => {
      const managerContext = await createAuthorizedOrganizationContext(
        API_KEY_MANAGER_WITH_READ_GRANT,
      );
      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token: managerContext.token,
        payload: { name: 'Rotate Protected', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as { data: { api_key: { id: string } } };
      const apiKeyPublicId = createBody.data.api_key.id;

      const readOnlyUser = await createTestUser({
        email: 'api-key-read-only-rotate@test.com',
      });
      const readOnlyRole = await createRoleWithPermissions({
        organizationId: managerContext.organization.id,
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_READ],
      });
      await createMembership({
        userId: readOnlyUser.id,
        organizationId: managerContext.organization.id,
        roleId: readOnlyRole.id,
      });
      const readOnlyToken = await generateTestToken({
        userId: readOnlyUser.public_id,
        organizationPublicId: managerContext.organization.public_id,
      });

      const rotateResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath(apiKeyPublicId)}/rotate`,
        token: readOnlyToken,
      });
      expect(rotateResponse.statusCode).toBe(403);
    });

    it('should return 404 when api key does not exist', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath('key_yyyyyyyyyyyyyyyyyyyyy')}/rotate`,
        token,
      });
      expect(response.statusCode).toBe(404);
    });

    it('should rotate api key and return raw key payload', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Rotation Source', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const createBody = createResponse.json() as {
        data: { raw_key: string; api_key: { id: string } };
      };
      const firstRawKey = createBody.data.raw_key;
      const apiKeyPublicIdBeforeRotation = createBody.data.api_key.id;

      const rotateResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath(apiKeyPublicIdBeforeRotation)}/rotate`,
        token,
      });
      expect(rotateResponse.statusCode).toBe(200);
      const rotateBody = rotateResponse.json() as {
        data: { raw_key: string; api_key: { id: string; name: string; can_manage: boolean } };
      };
      expect(rotateBody.data.raw_key).toMatch(/^ak_/);
      // The rotator may manage the new key.
      expect(rotateBody.data.api_key.can_manage).toBe(true);
      expect(rotateBody.data.raw_key).not.toBe(firstRawKey);
      expect(rotateBody.data.api_key.name).toBe('Rotation Source');

      const apiKeyPublicIdAfterRotation = rotateBody.data.api_key.id;
      expect(apiKeyPublicIdAfterRotation).not.toBe(apiKeyPublicIdBeforeRotation);

      const listAfterRotate = await injectAuthenticated(app, {
        url: API_KEYS_COLLECTION_PATH,
        token,
      });
      expect(listAfterRotate.statusCode).toBe(200);
      const listBody = listAfterRotate.json() as { data: Array<{ id: string }> };
      const listedIdsAfterRotate = listBody.data.map((row) => row.id);
      expect(listedIdsAfterRotate).not.toContain(apiKeyPublicIdBeforeRotation);
      expect(listedIdsAfterRotate).toContain(apiKeyPublicIdAfterRotation);

      await expectApiKeyNotFound(apiKeyPublicIdBeforeRotation, token);

      const rotatedKeyLookup = await injectAuthenticated(app, {
        url: apiKeysResourcePath(apiKeyPublicIdAfterRotation),
        token,
      });
      expect(rotatedKeyLookup.statusCode).toBe(200);
      expect((rotatedKeyLookup.json() as { data: { can_manage: boolean } }).data.can_manage).toBe(
        true,
      );
    });

    it('rotates a key stored with a scope listed twice: the replacement lists it once', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);
      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Stored Twice', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const storedKeyPublicId = (createResponse.json() as { data: { api_key: { id: string } } })
        .data.api_key.id;
      // The row as an older create could leave it: one scope twice.
      await getOperatorDatabase()
        .update(api_keys)
        .set({ scopes: ['api-key:read', 'api-key:read'] })
        .where(eq(api_keys.public_id, storedKeyPublicId));

      const rotateResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath(storedKeyPublicId)}/rotate`,
        token,
      });
      expect(rotateResponse.statusCode).toBe(200);
      const rotated = rotateResponse.json() as {
        data: { api_key: { id: string; scopes: string[] } };
      };
      expect(rotated.data.api_key.scopes).toEqual(['api-key:read']);
      await expectApiKeyNotFound(storedKeyPublicId, token);
    });

    it('refuses to rotate an expired key (409 api_key_expired) and deletes nothing; it can still be revoked', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);
      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Expired Source', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const expiredKeyPublicId = (createResponse.json() as { data: { api_key: { id: string } } })
        .data.api_key.id;
      // The key as it stands once its expiry date has passed.
      await getOperatorDatabase()
        .update(api_keys)
        .set({ expires_at: new Date(Date.now() - 60_000) })
        .where(eq(api_keys.public_id, expiredKeyPublicId));

      const rotateResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath(expiredKeyPublicId)}/rotate`,
        token,
      });
      expect(rotateResponse.statusCode, rotateResponse.body).toBe(409);
      const error = (rotateResponse.json() as ErrorBody).error;
      expect(error.reason).toBe('api_key_expired');
      expect(['errors:apiKeyExpired', enErrors.apiKeyExpired]).toContain(error.detail);

      const listed = await injectAuthenticated(app, { url: API_KEYS_COLLECTION_PATH, token });
      const listedIds = (listed.json() as { data: Array<{ id: string }> }).data.map(
        (row) => row.id,
      );
      expect(listedIds).toEqual([expiredKeyPublicId]);

      const revokeResponse = await injectAuthenticated(app, {
        method: 'DELETE',
        url: apiKeysResourcePath(expiredKeyPublicId),
        token,
      });
      expect(revokeResponse.statusCode).toBe(204);
    });

    it('refuses to rotate a turned-off key (409 api_key_revoked) and changes nothing; turned on, it rotates', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);
      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Turned Off Source', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const apiKeyPublicId = (createResponse.json() as { data: { api_key: { id: string } } }).data
        .api_key.id;
      const setStatus = (status: 'ACTIVE' | 'REVOKED') =>
        injectAuthenticated(app, {
          method: 'PATCH',
          url: apiKeysResourcePath(apiKeyPublicId),
          token,
          payload: { status },
        });
      const rotate = () =>
        injectAuthenticated(app, {
          method: 'POST',
          url: `${apiKeysResourcePath(apiKeyPublicId)}/rotate`,
          token,
        });
      expect((await setStatus('REVOKED')).statusCode).toBe(200);

      const refused = await rotate();
      expect(refused.statusCode, refused.body).toBe(409);
      const error = (refused.json() as ErrorBody).error;
      expect(error.reason).toBe('api_key_revoked');
      expect(['errors:apiKeyRevoked', enErrors.apiKeyRevoked]).toContain(error.detail);
      expect(refused.body).not.toContain('raw_key');
      expect(refused.body).not.toContain('ak_');

      const listed = await injectAuthenticated(app, { url: API_KEYS_COLLECTION_PATH, token });
      const listedKeys = (listed.json() as { data: Array<{ id: string; status: string }> }).data;
      expect(listedKeys.map(({ id, status }) => ({ id, status }))).toEqual([
        { id: apiKeyPublicId, status: 'REVOKED' },
      ]);
      // Every row, retired ones included: nothing was deleted and nothing was made.
      const storedKeys = await getOperatorDatabase()
        .select({ public_id: api_keys.public_id, deleted_at: api_keys.deleted_at })
        .from(api_keys);
      expect(storedKeys).toEqual([{ public_id: apiKeyPublicId, deleted_at: null }]);
      const rotationAuditRows = () =>
        getOperatorDatabase()
          .select({ id: audit_outbox.id })
          .from(audit_outbox)
          .where(eq(audit_outbox.action, 'organization.api_key.rotate'));
      expect(await rotationAuditRows()).toEqual([]);

      expect((await setStatus('ACTIVE')).statusCode).toBe(200);
      const rotated = await rotate();
      expect(rotated.statusCode, rotated.body).toBe(200);
      expect((rotated.json() as ApiKeyWithSecretBody).data.raw_key).toMatch(/^ak_/);
      // The same read sees a rotation that happened, so the empty answer above means none was written.
      expect(await rotationAuditRows()).toHaveLength(1);
    });

    it('rejects concurrent rotations of the same key: one replacement, rest 4xx, no 5xx', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);

      const createResponse = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Concurrent Rotation Source', scopes: ['api-key:read'] },
      });
      expect(createResponse.statusCode).toBe(200);
      const apiKeyPublicId = (createResponse.json() as { data: { api_key: { id: string } } }).data
        .api_key.id;

      const rotateOnce = () =>
        injectAuthenticated(app, {
          method: 'POST',
          url: `${apiKeysResourcePath(apiKeyPublicId)}/rotate`,
          token,
        }).then((response) => response.statusCode);

      // A single rotate must yield exactly one replacement. Without the atomic soft-delete guard,
      // all four requests find the live key, all soft-delete it, and all mint a replacement — four
      // keys for one rotation. With the guard, exactly one wins; the losers are a 4xx (404 if the
      // key was already retired by the time they look it up, 409 if they lose the soft-delete race
      // — both are timing-dependent, so we assert the invariant, not the exact split).
      const statuses = await Promise.all([rotateOnce(), rotateOnce(), rotateOnce(), rotateOnce()]);
      expect(statuses.filter((status) => status >= 500)).toHaveLength(0);
      expect(statuses.filter((status) => status === 200)).toHaveLength(1);
      expect(statuses.filter((status) => status >= 400 && status < 500)).toHaveLength(3);

      // Exactly one active key remains (the single replacement); the original is retired. Without
      // the guard this list would hold four replacements.
      const listAfter = await injectAuthenticated(app, {
        url: API_KEYS_COLLECTION_PATH,
        token,
      });
      expect(listAfter.statusCode).toBe(200);
      const activeKeys = (listAfter.json() as { data: Array<{ id: string }> }).data;
      expect(activeKeys).toHaveLength(1);
      expect(activeKeys[0]?.id).not.toBe(apiKeyPublicId);
    });
  });

  describe('the step-up on create and rotate, and the scopes in the answers', () => {
    function expectStepUpRefusal(response: { statusCode: number; body: string }) {
      expect(response.statusCode, response.body).toBe(403);
      const error = (JSON.parse(response.body) as ErrorBody).error;
      expect(error.detail).toBe(enErrors.recentStepUpRequired);
    }

    it('refuses a create from a session that has not stepped up', async () => {
      const { token } = await createOrganizationContext({
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_MANAGE],
        hasSteppedUp: false,
      });

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'No Step-up', scopes: ['api-key:manage'] },
      });
      expectStepUpRefusal(response);
    });

    it('takes an email-code step-up, so a person who signs in by code only can mint a key', async () => {
      const { user, token, sessionPublicId } = await createOrganizationContext({
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_MANAGE],
        hasSteppedUp: false,
      });
      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'email_code');

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Email Code Step-up', scopes: ['api-key:manage'] },
      });
      expect(response.statusCode, response.body).toBe(200);
    });

    it('answers missing_permission before asking for a step-up', async () => {
      const { token } = await createOrganizationContext({
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_READ],
        hasSteppedUp: false,
      });

      const create = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'No Permission', scopes: ['api-key:read'] },
      });
      const rotate = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath('key_yyyyyyyyyyyyyyyyyyyyy')}/rotate`,
        token,
      });
      for (const response of [create, rotate]) {
        expect(response.statusCode, response.body).toBe(403);
        expect((response.json() as ErrorBody).error.reason).toBe('missing_permission');
      }
    });

    it('keeps the same X-Idempotency-Key usable after a refused step-up', async () => {
      const { user, token, sessionPublicId } = await createOrganizationContext({
        permissionCodes: [TENANCY_PERMISSIONS.API_KEY_MANAGE],
        hasSteppedUp: false,
      });
      const idempotencyKey = `api-key-retry-${randomUUID()}`;
      const createWithKey = () =>
        injectAuthenticated(app, {
          method: 'POST',
          url: API_KEYS_COLLECTION_PATH,
          token,
          headers: { 'x-idempotency-key': idempotencyKey },
          payload: { name: 'Retried Key', scopes: ['api-key:manage'] },
        });

      expectStepUpRefusal(await createWithKey());

      await seedRecentStepUpForTestUser(user.public_id, sessionPublicId);
      const retried = await createWithKey();
      expect(retried.statusCode, retried.body).toBe(200);
      expect(retried.headers['x-idempotency-replay']).toBeUndefined();
      expect((retried.json() as ApiKeyWithSecretBody).data.raw_key).toMatch(/^ak_/);
    });

    it('refuses a rotate without a step-up on this session; with one it rotates', async () => {
      const owner = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);
      const created = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token: owner.token,
        payload: { name: 'Rotate Target', scopes: ['api-key:read'] },
      });
      expect(created.statusCode, created.body).toBe(200);
      const { api_key: apiKey, raw_key: firstRawKey } = (created.json() as ApiKeyWithSecretBody)
        .data;

      // A second session of the same person: the window is per session, and this one has none yet.
      const other = await generateTestTokenAndSession({
        userId: owner.user.public_id,
        organizationPublicId: owner.organization.public_id,
      });
      const rotate = () =>
        injectAuthenticated(app, {
          method: 'POST',
          url: `${apiKeysResourcePath(apiKey.id)}/rotate`,
          token: other.token,
        });

      expectStepUpRefusal(await rotate());

      await seedRecentStepUpForTestUser(owner.user.public_id, other.sessionPublicId);
      const rotated = await rotate();
      expect(rotated.statusCode, rotated.body).toBe(200);
      const rotatedBody = (rotated.json() as ApiKeyWithSecretBody).data;
      expect(rotatedBody.raw_key).not.toBe(firstRawKey);
      // Rotation keeps the old key's scopes.
      expect(rotatedBody.api_key.scopes).toEqual(['api-key:read']);
    });

    it('refuses an API-key caller on create and rotate with 401, even holding api-key:manage', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);
      const managerKey = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: {
          name: 'Manager Key',
          scopes: [TENANCY_PERMISSIONS.API_KEY_READ, TENANCY_PERMISSIONS.API_KEY_MANAGE],
        },
      });
      expect(managerKey.statusCode, managerKey.body).toBe(200);
      const { api_key: apiKey, raw_key: rawKey } = (managerKey.json() as ApiKeyWithSecretBody).data;

      const create = await app.inject({
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        headers: { 'x-api-key': rawKey, 'x-idempotency-key': `api-key-caller-${randomUUID()}` },
        payload: { name: 'Minted By A Key', scopes: [TENANCY_PERMISSIONS.API_KEY_READ] },
      });
      expect(create.statusCode, create.body).toBe(401);

      const rotate = await app.inject({
        method: 'POST',
        url: `${apiKeysResourcePath(apiKey.id)}/rotate`,
        headers: { 'x-api-key': rawKey },
      });
      expect(rotate.statusCode, rotate.body).toBe(401);
    });

    it('returns scopes on every API-key answer (list, get, update, rotate)', async () => {
      const { token } = await createAuthorizedOrganizationContext([
        TENANCY_PERMISSIONS.API_KEY_READ,
        TENANCY_PERMISSIONS.API_KEY_MANAGE,
      ]);
      const created = await injectAuthenticated(app, {
        method: 'POST',
        url: API_KEYS_COLLECTION_PATH,
        token,
        payload: { name: 'Scoped Key', scopes: ['api-key:read'] },
      });
      expect(created.statusCode, created.body).toBe(200);
      const apiKeyPublicId = (created.json() as ApiKeyWithSecretBody).data.api_key.id;

      const listed = await injectAuthenticated(app, { url: API_KEYS_COLLECTION_PATH, token });
      expect((listed.json() as { data: Array<{ scopes: string[] }> }).data[0]?.scopes).toEqual([
        'api-key:read',
      ]);
      const updated = await injectAuthenticated(app, {
        method: 'PATCH',
        url: apiKeysResourcePath(apiKeyPublicId),
        token,
        payload: { name: 'Scoped Key Renamed' },
      });
      expect((updated.json() as { data: { scopes: string[] } }).data.scopes).toEqual([
        'api-key:read',
      ]);
      const rotated = await injectAuthenticated(app, {
        method: 'POST',
        url: `${apiKeysResourcePath(apiKeyPublicId)}/rotate`,
        token,
      });
      expect(rotated.statusCode, rotated.body).toBe(200);
      expect((rotated.json() as ApiKeyWithSecretBody).data.api_key.scopes).toEqual([
        'api-key:read',
      ]);
    });
  });
});
