import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { generate as generateTotp } from 'otplib';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser, createTestUserWithPassword } from '@/tests/factories/user.factory.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { generateTestToken, generateTestTokenAndSession } from '@/tests/helpers/test-auth.js';
import { seedRecentStepUpForTestUser } from '@/tests/helpers/test-step-up.helper.js';
import { captureNextVerificationCode } from '@/tests/helpers/verification-code.helper.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import {
  createMembership,
  createRoleWithPermissions,
  seedPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import { organization_settings } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.schema.js';
import { invalidateOrganizationMfaPolicy } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-mfa-policy.js';
import { ensurePersonalOrganization } from '@/domains/tenancy/sub-domains/organization/resolve-active-organization.js';

const ALLOWED_ORIGIN = 'http://localhost:3000';

function tokenClaims(accessToken: string): { org?: string; amr?: string[] } {
  return JSON.parse(Buffer.from(accessToken.split('.')[1]!, 'base64url').toString('utf8'));
}

/** The machine-readable reason on the error envelope (`{ error: { code, reason, detail } }`). */
function errorReason(response: { json: () => unknown }): string | undefined {
  return (response.json() as { error?: { reason?: string } }).error?.reason;
}

function sessionCookiePair(headers: { 'set-cookie'?: string | string[] | number | undefined }) {
  const raw = headers['set-cookie'];
  const cookies = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith('session_id='));
  expect(sessionCookie).toBeDefined();
  return String(sessionCookie).split(';')[0]!.trim();
}

/**
 * Organization-mandated MFA must hold wherever organization authority is minted or used — not only
 * at first-factor login. The attack: log in without MFA while a membership is still INVITED (so the
 * login-time gate does not fire), have the membership become ACTIVE (invitation accepted, or a
 * reactivation), then switch the same first-factor session into the MFA-required organization. The
 * same applies when an organization turns MFA on after its members logged in.
 */
describe('organization MFA policy is enforced after login', () => {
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
    await seedPermissions(Object.values(TENANCY_PERMISSIONS));
  });

  async function organizationWithMember(options: { userId: number; mfaRequired: boolean }) {
    const owner = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: owner.id });
    await getOperatorDatabase()
      .insert(organization_settings)
      .values({
        organization_id: organization.id,
        security_policy: { mfa_required: options.mfaRequired },
        default_locale: 'en',
      });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: [TENANCY_PERMISSIONS.MEMBERSHIP_READ],
    });
    await createMembership({
      userId: options.userId,
      organizationId: organization.id,
      roleId: role.id,
    });
    return organization;
  }

  async function signInByEmailCode(email: string) {
    const codePromise = captureNextVerificationCode(email);
    await injectUnauthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/email/send-code'),
      payload: { email },
    });
    return injectUnauthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/email/login'),
      payload: { email, code: await codePromise },
    });
  }

  function switchTo(token: string, organizationPublicId: string) {
    return injectAuthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/switch-to-organization'),
      token,
      payload: { organization_id: organizationPublicId },
    });
  }

  function listMembers(token: string) {
    return injectAuthenticated(application, {
      method: 'GET',
      url: testApiPath('/tenancy/organization/memberships'),
      token,
    });
  }

  it('a first-factor session cannot switch into an MFA-required organization it joined after login', async () => {
    const user = await createTestUser({ isEmailVerified: true });
    const { token } = await generateTestTokenAndSession({ userId: user.public_id });
    // The membership becomes ACTIVE after the session was issued (invitation accepted).
    const organization = await organizationWithMember({ userId: user.id, mfaRequired: true });

    const response = await switchTo(token, organization.public_id);

    expect(response.statusCode).toBe(403);
    expect(errorReason(response)).toBe('mfa_required');
  });

  it('refuses a token scoped to an MFA-required organization without amr on permission routes', async () => {
    const user = await createTestUser({ isEmailVerified: true });
    const protectedOrganization = await organizationWithMember({
      userId: user.id,
      mfaRequired: true,
    });
    const openOrganization = await organizationWithMember({ userId: user.id, mfaRequired: false });

    const protectedToken = await generateTestToken({
      userId: user.public_id,
      organizationPublicId: protectedOrganization.public_id,
    });
    const refused = await listMembers(protectedToken);
    expect(refused.statusCode).toBe(403);
    expect(errorReason(refused)).toBe('mfa_required');

    // The policy is per organization: the same user, without MFA, still works elsewhere.
    const openToken = await generateTestToken({
      userId: user.public_id,
      organizationPublicId: openOrganization.public_id,
    });
    expect((await listMembers(openToken)).statusCode).toBe(200);
  });

  it('after proving a second factor (MFA enrollment) the same session may switch in', async () => {
    const user = await createTestUser({ isEmailVerified: true });
    const { token, sessionPublicId } = await generateTestTokenAndSession({
      userId: user.public_id,
    });
    const organization = await organizationWithMember({ userId: user.id, mfaRequired: true });
    expect((await switchTo(token, organization.public_id)).statusCode).toBe(403);

    await seedRecentStepUpForTestUser(user.public_id, sessionPublicId);
    const enroll = await injectAuthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/me/mfa/enroll'),
      token,
      payload: { method_type: 'MFA_TOTP' },
    });
    expect(enroll.statusCode).toBe(200);
    const { secret } = (enroll.json() as { data: { secret: string } }).data;
    const confirm = await injectAuthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/me/mfa/enroll/confirm'),
      token,
      payload: { code: await generateTotp({ secret }) },
    });
    expect(confirm.statusCode).toBe(200);

    const switched = await switchTo(token, organization.public_id);
    expect(switched.statusCode).toBe(200);
    const accessToken = (switched.json() as { data: { access_token: string } }).data.access_token;
    expect(tokenClaims(accessToken)).toMatchObject({ org: organization.public_id, amr: ['mfa'] });
    expect((await listMembers(accessToken)).statusCode).toBe(200);
  });

  // A 2FA step the person cannot pass (no 2FA set up) locked them out of their own account.
  it('signs a person without 2FA in by email code, leaving a clinic that requires it out of the token', async () => {
    const { user } = await createTestUserWithPassword({ isEmailVerified: true });
    const personal = await ensurePersonalOrganization({ id: user.id, public_id: user.public_id });
    expect(personal).toBeDefined();
    // The clinic is the login default (teams first), so the rule has to swap it out.
    const organization = await organizationWithMember({ userId: user.id, mfaRequired: true });

    // The email code signs in inside its own pinned transaction, where the rule's reads must work too.
    const login = await signInByEmailCode(user.email);

    expect(login.statusCode, login.body).toBe(200);
    const data = (login.json() as { data: { access_token?: string; mfa_required?: boolean } }).data;
    expect(data.mfa_required).toBeUndefined();
    expect(data.access_token).toEqual(expect.any(String));
    const loginToken = data.access_token as string;
    // Signed into the person's own (personal) organization — never the clinic that needs 2FA.
    expect(tokenClaims(loginToken).org).toBe(personal?.public_id);

    // The clinic stays closed until the person sets up 2FA.
    const refused = await switchTo(loginToken, organization.public_id);
    expect(refused.statusCode).toBe(403);
    expect(errorReason(refused)).toBe('mfa_required');
  });

  // The password also opens the step-up that adds a first 2FA app: signed in with a leaked one, a
  // thief would add their own app and enter the clinic.
  it('gives no session for a password alone to a person of a clinic that requires 2FA', async () => {
    const { user, password } = await createTestUserWithPassword({ isEmailVerified: true });
    await organizationWithMember({ userId: user.id, mfaRequired: true });

    const login = await injectUnauthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/login'),
      payload: { email: user.email, password },
    });

    expect(login.statusCode, login.body).toBe(200);
    expect((login.json() as { data: Record<string, unknown> }).data).toMatchObject({
      mfa_required: true,
    });
    expect(login.json()).not.toHaveProperty('data.access_token');
  });

  it('a session whose last 2FA method was removed no longer enters a clinic that requires 2FA', async () => {
    const user = await createTestUser({ isEmailVerified: true });
    const { token, sessionPublicId } = await generateTestTokenAndSession({
      userId: user.public_id,
    });
    await seedRecentStepUpForTestUser(user.public_id, sessionPublicId, 'password');
    const enroll = await injectAuthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/me/mfa/enroll'),
      token,
      payload: { method_type: 'MFA_TOTP' },
    });
    const { secret } = (enroll.json() as { data: { secret: string } }).data;
    const confirm = await injectAuthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/me/mfa/enroll/confirm'),
      token,
      payload: { code: await generateTotp({ secret }) },
    });
    expect(confirm.statusCode, confirm.body).toBe(200);
    const methods = await injectAuthenticated(application, {
      method: 'GET',
      url: testApiPath('/auth/me/mfa'),
      token,
    });
    const [method] = (methods.json() as { data: { id: string }[] }).data;
    const removed = await injectAuthenticated(application, {
      method: 'DELETE',
      url: testApiPath(`/auth/me/mfa/${method?.id}`),
      token,
    });
    expect(removed.statusCode, removed.body).toBe(204);

    // The clinic that requires 2FA is joined after the removal (the removal itself is refused
    // while one of the person's clinics requires 2FA).
    const organization = await organizationWithMember({ userId: user.id, mfaRequired: true });
    const refused = await switchTo(token, organization.public_id);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(errorReason(refused)).toBe('mfa_required');
  });

  it('an organization turning MFA on refuses existing sessions — and refresh stops minting it', async () => {
    const { user, password } = await createTestUserWithPassword({ isEmailVerified: true });
    const organization = await organizationWithMember({ userId: user.id, mfaRequired: false });
    const login = await injectUnauthenticated(application, {
      method: 'POST',
      url: testApiPath('/auth/login'),
      payload: { email: user.email, password },
    });
    expect(login.statusCode).toBe(200);
    const loginToken = (login.json() as { data: { access_token: string } }).data.access_token;
    const cookie = sessionCookiePair(login.headers);
    const switched = await switchTo(loginToken, organization.public_id);
    expect(switched.statusCode).toBe(200);
    const scopedToken = (switched.json() as { data: { access_token: string } }).data.access_token;
    expect((await listMembers(scopedToken)).statusCode).toBe(200);

    // The organization turns MFA on (the settings service invalidates the cached policy).
    await getOperatorDatabase()
      .update(organization_settings)
      .set({ security_policy: { mfa_required: true } })
      .where(eq(organization_settings.organization_id, organization.id));
    await invalidateOrganizationMfaPolicy(organization.public_id);

    const refused = await listMembers(scopedToken);
    expect(refused.statusCode).toBe(403);
    expect(errorReason(refused)).toBe('mfa_required');

    const refreshed = await application.inject({
      method: 'POST',
      url: testApiPath('/auth/refresh'),
      headers: { cookie, origin: ALLOWED_ORIGIN },
      payload: {},
    });
    expect(refreshed.statusCode).toBe(200);
    const refreshedToken = (refreshed.json() as { data: { access_token: string } }).data
      .access_token;
    expect(tokenClaims(refreshedToken).org).not.toBe(organization.public_id);
  });
});
