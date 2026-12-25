import { createHash } from 'node:crypto';
import { resolveAccessTokenRoleForUser } from '@/shared/utils/auth/global-admin-role.util.js';
import { signAccessToken } from '@/shared/utils/security/jwt.util.js';
import { env } from '@/shared/config/env.config.js';
import { omitUndefined } from '@/shared/utils/validation/omit-undefined.util.js';
import {
  ensurePersonalOrganizationPublicId,
  resolveDefaultActiveOrganizationPublicId,
} from '@/domains/tenancy/sub-domains/organization/resolve-active-organization.js';
import { withoutUnmetOrganizationMfa } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-mfa-active-organization.js';
import type { OrganizationSettingsService } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.service.js';
import type { MfaService } from '@/domains/auth/sub-domains/auth-mfa/auth-mfa.service.js';
import type { AuthSessionService } from '@/domains/auth/sub-domains/auth-session/auth-session.service.js';
import { sessionExpiresAtFromNow } from '@/domains/auth/sub-domains/auth-session/session-lifetime.js';

/** User fields required to decide MFA policy and mint a session after first-factor success. */
export interface FirstFactorAuthUser {
  id: number;
  public_id: string;
  email: string;
  status: string;
  is_email_verified: boolean;
  is_mfa_enabled: boolean;
}

/** Result of a successful first-factor authentication step (password, email code, OAuth, WebAuthn). */
export type FirstFactorAuthResult =
  | { access_token: string; session_public_id: string; session_refresh_secret: string }
  | { mfa_required: true; mfa_session_token: string };

/**
 * Central post-first-factor gate: enforces organization MFA policy before issuing a JWT/session.
 *
 * @remarks
 * Password login, email code, OAuth, and WebAuthn must all call this helper so tenant-required MFA
 * cannot be bypassed by alternate authentication methods. A person with 2FA gets the 2FA step. A
 * person WITHOUT 2FA has no second factor to give, so they are signed in (a step they could not
 * pass locked them out of their own account), and the token leaves out an organization that
 * requires 2FA ({@link withoutUnmetOrganizationMfa}, the rule refresh applies): that clinic stays
 * closed (`403 mfa_required`) until they set up 2FA.
 *
 * A PASSWORD alone is the exception (`passwordOnlyPolicy`). It also opens the step-up that adds a first
 * 2FA app, so a stolen one would set up the thief's own app and walk into the clinic. A person of a
 * clinic that requires 2FA who has none signs in with an emailed code, a provider or a passkey instead
 * — something a leaked password does not hold; their password sign-in stops at the 2FA step.
 *
 * `ensurePersonalOrganizationOnMiss` (item #5) opts a caller into self-healing: when the user
 * resolves to NO active organization but personal organizations are enabled, provision their personal organization so
 * the minted token carries it instead of `undefined`. Only **non-pinned** callers may opt in — the
 * email-code login mints inside its single-use-code transaction (audit-#12) and self-provisions
 * post-commit, so it must NOT trigger this separate-connection write. `ensurePersonalOrganizationPublicId`
 * is best-effort and never throws, so opting in cannot fail a login.
 */
export async function completeFirstFactorAuth(options: {
  user: FirstFactorAuthUser;
  ipAddress: string;
  userAgent?: string | undefined;
  mfaService: MfaService;
  authSessionService: AuthSessionService;
  /** Password sign-in only: asks for the 2FA step when a clinic of the person requires it (see @remarks). */
  passwordOnlyPolicy?: Pick<OrganizationSettingsService, 'userHasOrganizationRequiringMfa'>;
  /** Non-pinned callers only: provision a personal organization when the user resolves to none (see @remarks). */
  ensurePersonalOrganizationOnMiss?: boolean;
}): Promise<FirstFactorAuthResult> {
  if (
    options.user.is_mfa_enabled ||
    (await options.passwordOnlyPolicy?.userHasOrganizationRequiringMfa(options.user.id))
  ) {
    const mfaSessionToken = await options.mfaService.createMfaSession(options.user.public_id);
    return { mfa_required: true, mfa_session_token: mfaSessionToken };
  }

  // Default active organization for this login: personal (when enabled) else most-recent team,
  // else undefined (team-only mode with no team yet → the frontend redirects to onboarding).
  // This session has not proved a second factor, so a clinic that requires 2FA stays out of its token.
  let organizationPublicId = await withoutUnmetOrganizationMfa({
    userId: options.user.id,
    organizationPublicId: await resolveDefaultActiveOrganizationPublicId(options.user.id),
    sessionMfaVerified: false,
  });
  // Item #5: a personal-organization user who resolves to nothing (a signup-time provisioning miss) would be
  // stranded on the onboarding wizard. Self-heal on the opted-in non-pinned paths so the token
  // carries their personal organization. Best-effort + idempotent — never fails the login. It runs
  // after the 2FA filter, so a person whose only organization is a 2FA clinic gets their personal
  // one; filtered again, so a personal organization that itself requires 2FA stays out too.
  if (
    !organizationPublicId &&
    options.ensurePersonalOrganizationOnMiss &&
    env.PERSONAL_ORGANIZATION_ENABLED
  ) {
    organizationPublicId = await withoutUnmetOrganizationMfa({
      userId: options.user.id,
      organizationPublicId: await ensurePersonalOrganizationPublicId(options.user),
      sessionMfaVerified: false,
    });
  }

  const jsonWebToken = await signAccessToken({
    userId: options.user.public_id,
    role: resolveAccessTokenRoleForUser({
      email: options.user.email,
      status: options.user.status,
      isEmailVerified: options.user.is_email_verified,
      isMfaEnabled: options.user.is_mfa_enabled,
    }),
    organizationPublicId,
  });

  const sessionTokenHash = createHash('sha256').update(jsonWebToken).digest('hex');
  const expiresAt = sessionExpiresAtFromNow();

  const session = await options.authSessionService.createSessionForUser({
    userPublicId: options.user.public_id,
    data: omitUndefined({
      token_hash: sessionTokenHash,
      ip_address: options.ipAddress,
      user_agent: options.userAgent,
      expires_at: expiresAt,
    }),
  });

  // First-factor login deliberately does NOT grant a step-up window: a sensitive
  // credential mutation must be preceded by an explicit re-authentication (MFA verify
  // for MFA users, or `POST /auth/step-up` with the password for password users) so a
  // stolen bearer token alone cannot mutate credentials. See `requireRecentStepUpPreHandler`.
  return {
    access_token: jsonWebToken,
    session_public_id: session.public_id,
    session_refresh_secret: session.refresh_secret,
  };
}
