import type { OrganizationService } from '@/domains/tenancy/sub-domains/organization/organization.service.js';
import type {
  MembershipBranchAccessPort,
  MembershipRemovedBranch,
  MembershipService,
} from '@/domains/tenancy/sub-domains/membership/membership.service.js';
import {
  type OrganizationPrincipalDatabaseScope,
  withAppDatabaseContext,
} from '@/infrastructure/database/contexts/database-context.js';
import { NotFoundError, ValidationError } from '@/shared/errors/index.js';
import type { BranchesRepository } from '@/domains/app/sub-domains/branches/branches.repository.js';
import { AppointmentsRepository } from '@/domains/app/sub-domains/appointments/appointments.repository.js';
import type { BranchMembersRepository } from './branch-members.repository.js';
import { BranchMembersSerializer } from './branch-members.serializer.js';
import { resolveMembershipIds } from '@/domains/app/sub-domains/memberships/memberships.rules.js';
import { validateReplaceBranchMembers } from './branch-members.validator.js';
import { releaseLostTaskAccess } from '@/domains/app/sub-domains/tasks/tasks.access-release.js';
import { holdBranchTeamForSave } from '@/domains/app/sub-domains/branches/branches.service.js';
import { describeRemovedMembers } from './branch-members.rules.js';

/**
 * Who works in a branch (launch ROUTE #2, D9) — read and replaced by the few who manage branches;
 * the everyday `GET /app/branches/my` reads the same rows through the branches service.
 *
 * @remarks
 * - **Algorithm:** inside the caller's `withAppDatabaseContext`, resolve the organization and the
 *   live branch (404 otherwise); a replace resolves every `mem_` id to its membership and makes that
 *   set the branch's exact member list.
 * - **Failure modes:** `NotFoundError('Branch')`; `ValidationError` for a bad body or an id that is
 *   no live member of this organization.
 * - **Side effects:** a replace deletes and inserts `app.branch_members` rows (an ended member's
 *   row stays, D57), clears a default-staff field naming someone no longer working there (C15) and
 *   hands a dropped member's open tasks of the branch to a queue (QA #171, `releaseLostTaskAccess`).
 *   It changes no appointment: a member taken off keeps their visits there, which the branch's desk
 *   still reads; the replace answers how many are still to come, per member it removed (#202).
 */
export class BranchMembersService implements MembershipBranchAccessPort {
  constructor(
    private readonly organizationService: OrganizationService,
    private readonly membershipService: MembershipService,
    private readonly branchesRepository: BranchesRepository,
    private readonly branchMembersRepository: BranchMembersRepository,
    private readonly appointmentsRepository: AppointmentsRepository = new AppointmentsRepository(),
  ) {}

  async list({
    scope,
    branchPublicId,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    branchPublicId: string;
  }) {
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const ids = await this.requireBranchId({ scope, branchPublicId });
        return BranchMembersSerializer.many(
          await this.branchMembersRepository.listForBranch(ids.branch),
        );
      },
    });
  }

  async replace({
    scope,
    branchPublicId,
    body,
    actingUserPublicId,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    branchPublicId: string;
    body: unknown;
    actingUserPublicId: string | undefined;
  }) {
    const parsed = validateReplaceBranchMembers(body);
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const ids = await this.requireBranchId({ scope, branchPublicId });
        const resolved = await resolveMembershipIds({
          membershipService: this.membershipService,
          organizationId: ids.organization,
          membershipPublicIds: parsed.membership_ids,
        });
        const userId =
          (await this.organizationService.resolveUserInternalIdByPublicId(actingUserPublicId)) ??
          undefined;
        // The one lock order of every team save (holdBranchTeamForSave): the members, then the team
        // lock and the branch row, then `branch_members` — a member's own edit's order and a
        // booking's (the branch row before the `branch_members` rows).
        const teamBefore = await holdBranchTeamForSave({
          organizationId: ids.organization,
          branchId: ids.branch,
          membershipIds: [...resolved.values()],
          branchesRepository: this.branchesRepository,
          branchMembersRepository: this.branchMembersRepository,
        });
        // #202: who works here, read inside the team lock — two saves at once take turns and each
        // reports exactly the members it removed (the later one reads the earlier's).
        const before = await this.branchMembersRepository.listForBranch(ids.branch);
        await this.branchMembersRepository.replaceForBranch({
          branch_id: ids.branch,
          organization_id: ids.organization,
          membership_ids: [...resolved.values()],
          created_by_user_id: userId,
        });
        // C15 / D14: a default-staff field names one of the branch's members.
        await this.branchesRepository.clearDefaultStaffNotWorkingThere({
          organization_id: ids.organization,
          branch_id: ids.branch,
        });
        // QA #171: who no longer works here hands on their open tasks of this branch.
        await releaseLostTaskAccess({
          organizationId: ids.organization,
          change: { membershipIds: teamBefore },
        });
        return {
          members: BranchMembersSerializer.many(
            await this.branchMembersRepository.listForBranch(ids.branch),
          ),
          removedMembers: await describeRemovedMembers({
            membershipService: this.membershipService,
            appointmentsRepository: this.appointmentsRepository,
            organizationId: ids.organization,
            branchId: ids.branch,
            removedPublicIds: before
              .map((row) => row.membership_public_id)
              .filter((publicId) => !resolved.has(publicId)),
          }),
        };
      },
    });
  }

  /**
   * The branches each membership works in, for the membership routes (launch ROUTE #4). Runs in
   * the caller's context.
   */
  async listBranchPublicIdsByMembershipIds(options: {
    membershipIds: readonly number[];
  }): Promise<Map<number, string[]>> {
    return this.branchMembersRepository.listBranchPublicIdsByMembershipIds(options.membershipIds);
  }

  /**
   * The memberships that work at a branch — the team list's `branch_id` filter (launch T2). Runs in
   * the caller's context.
   *
   * @remarks
   * - **Algorithm:** resolve the `brn_` id inside the organization, then its member rows.
   * - **Failure modes:** none; `null` for an id that is no branch of the organization.
   */
  async listMembershipIdsAtBranch(options: {
    organizationId: number;
    branchPublicId: string;
  }): Promise<number[] | null> {
    const resolved = await this.branchesRepository.findIdsByPublicIds(options.organizationId, [
      options.branchPublicId,
    ]);
    const branchId = resolved.get(options.branchPublicId);
    if (branchId === undefined) return null;
    return this.branchMembersRepository.listMembershipIdsForBranch(branchId);
  }

  /**
   * Sets the exact branches a membership works in (the member invite and edit, launch ROUTE #4), and
   * answers each branch it took them off with the visits they still have coming there (#202).
   *
   * @remarks
   * - **Algorithm:** in the caller's context, resolve every `brn_` id to a live branch of the
   *   organization; with their membership row already held by the caller's write, hold every team
   *   of the organization (by branch id, so no save waits on another in a circle and none changes
   *   where they work meanwhile), read where they work, then hold the rows of the branches left
   *   and joined, in id order — the one order of every team save (member rows, team locks, branch
   *   rows, then `branch_members`; `holdBranchTeamForSave`); then make the set the membership's
   *   branch list and count, per branch left, their scheduled or confirmed visits from today on.
   * - **Failure modes:** `ValidationError` on `branch_ids` for an id that is no live branch here.
   * - **Side effects:** deletes and inserts `app.branch_members` rows and clears a default-staff
   *   field naming them at a branch they left (C15); changes no appointment.
   */
  async replaceBranchesForMembership(options: {
    organizationId: number;
    membershipId: number;
    branchPublicIds: readonly string[];
    createdByUserId: number | null;
  }): Promise<MembershipRemovedBranch[]> {
    const resolved = await this.branchesRepository.findIdsByPublicIds(
      options.organizationId,
      options.branchPublicIds,
    );
    const unknown = options.branchPublicIds.filter((publicId) => !resolved.has(publicId));
    if (unknown.length > 0) {
      const params = { branch_id: unknown.join(', ') };
      throw new ValidationError('errors:validation.membershipBranchNotFound', params, undefined, [
        {
          field: 'branch_ids',
          messageKey: 'errors:validation.membershipBranchNotFound',
          messageParams: params,
        },
      ]);
    }
    // Their membership row is held by the caller's write; then every team of the organization, by
    // branch id: no team save can change where they work while this one reads it (#202). Then the
    // rows of the branches this save touches, in id order, before `branch_members` — the one order
    // of every team save (holdBranchTeamForSave) and a booking's (the branch row first).
    await this.branchesRepository.holdTeams(
      await this.branchesRepository.listIdsByOrganization(options.organizationId),
    );
    const before = await this.branchesRepository.findIdsByPublicIds(
      options.organizationId,
      (
        await this.branchMembersRepository.listBranchPublicIdsByMembershipIds([
          options.membershipId,
        ])
      ).get(options.membershipId) ?? [],
    );
    await this.branchesRepository.lockManyForSave(
      [...resolved.values(), ...before.values()],
      options.organizationId,
    );
    await this.branchMembersRepository.replaceForMembership({
      membership_id: options.membershipId,
      organization_id: options.organizationId,
      branch_ids: [...resolved.values()],
      created_by_user_id: options.createdByUserId,
    });
    // C15 / D14: the branches they no longer work at drop them from their default staff.
    await this.branchesRepository.clearDefaultStaffNotWorkingThere({
      organization_id: options.organizationId,
      membership_id: options.membershipId,
    });
    const removed: MembershipRemovedBranch[] = [];
    for (const [branchPublicId, branchId] of before) {
      if (resolved.has(branchPublicId)) continue;
      const counts = await this.appointmentsRepository.countComingAtBranchByPerson({
        organizationId: options.organizationId,
        branchId,
        membershipIds: [options.membershipId],
      });
      removed.push({
        branch_public_id: branchPublicId,
        upcoming_appointments: counts.get(options.membershipId) ?? 0,
      });
    }
    return removed;
  }

  /** The organization's and the live branch's internal ids; 404 when the branch is not here. */
  private async requireBranchId({
    scope,
    branchPublicId,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    branchPublicId: string;
  }): Promise<{ organization: number; branch: number }> {
    const organization = await this.organizationService.requireOrganizationByPublicId(
      scope.organizationPublicId,
    );
    const branch = await this.branchesRepository.findByPublicId(branchPublicId, organization.id);
    if (!branch) throw new NotFoundError('Branch');
    return { organization: organization.id, branch: branch.id };
  }
}
