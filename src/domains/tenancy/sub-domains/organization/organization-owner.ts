import { ForbiddenError } from '@/shared/errors/index.js';
import type { OrganizationRepository } from './organization.repository.js';
import type { Organization } from './organization.types.js';

/**
 * Refuses a caller who is not the organization's owner (`owner_user_id`) — an API key, which has
 * no user, included. MUST run inside the organization's database context.
 *
 * @remarks
 * - **Algorithm:** resolves the caller's internal id (`resolveUserIdByPublicId`, `null` for no
 *   user) and compares it with the organization's `owner_user_id`.
 * - **Failure modes:** `ForbiddenError(messageKey)` reason `owner_only`.
 * - **Side effects:** none — one read.
 * - **Notes:** the one owner check behind the organization's status change (B2-3) and delete and
 *   its `security_policy` — each with its own message.
 */
export async function assertCallerOwnsOrganization({
  organizationRepository,
  organization,
  callerUserPublicId,
  messageKey,
}: {
  organizationRepository: Pick<OrganizationRepository, 'resolveUserIdByPublicId'>;
  organization: Pick<Organization, 'owner_user_id'>;
  callerUserPublicId: string | undefined;
  messageKey: string;
}): Promise<void> {
  const callerUserId = await organizationRepository.resolveUserIdByPublicId(callerUserPublicId);
  if (callerUserId === null || callerUserId !== organization.owner_user_id) {
    throw new ForbiddenError(messageKey).withReason('owner_only');
  }
}
