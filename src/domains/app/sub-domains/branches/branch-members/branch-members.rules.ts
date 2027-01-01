import type { MembershipService } from '@/domains/tenancy/sub-domains/membership/membership.service.js';
import type { AppointmentsRepository } from '@/domains/app/sub-domains/appointments/appointments.repository.js';
import { BranchMembersSerializer } from './branch-members.serializer.js';

/**
 * Each member a team save took off a branch, with the visits they still have coming there (as the
 * doctor or the therapist) —
 * scheduled or confirmed, from the organization's today on (fix-booking-branches-and-doctors #202).
 * The one reckoning behind `meta.removed_members` of `PUT /app/branches/{branch_id}/members` and of
 * `PATCH /app/branches/{branch_id}` with `membership_ids`.
 *
 * @remarks
 * - **Algorithm:** the removed `mem_` ids → their internal ids, then one grouped count of their
 *   coming visits at the branch, as the doctor or the therapist; a member with none reads 0. Runs in the caller's context, after
 *   the save, which read who worked there inside its team and branch locks.
 * - **Failure modes:** none; `[]` when no one was removed.
 * - **Side effects:** none — the visits stay as they are.
 */
export async function describeRemovedMembers(options: {
  membershipService: Pick<MembershipService, 'resolveMembershipIdsByPublicIds'>;
  appointmentsRepository: Pick<AppointmentsRepository, 'countComingAtBranchByPerson'>;
  organizationId: number;
  branchId: number;
  removedPublicIds: readonly string[];
}) {
  if (options.removedPublicIds.length === 0) return BranchMembersSerializer.removed([]);
  const internalIds = await options.membershipService.resolveMembershipIdsByPublicIds({
    organizationId: options.organizationId,
    membershipPublicIds: options.removedPublicIds,
  });
  const counts = await options.appointmentsRepository.countComingAtBranchByPerson({
    organizationId: options.organizationId,
    branchId: options.branchId,
    membershipIds: [...internalIds.values()],
  });
  return BranchMembersSerializer.removed(
    options.removedPublicIds.map((publicId) => {
      const internalId = internalIds.get(publicId);
      return {
        membership_public_id: publicId,
        upcoming_appointments: internalId === undefined ? 0 : (counts.get(internalId) ?? 0),
      };
    }),
  );
}
