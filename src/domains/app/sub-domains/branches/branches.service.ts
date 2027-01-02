import type { OrganizationService } from '@/domains/tenancy/sub-domains/organization/organization.service.js';
import type { MembershipService } from '@/domains/tenancy/sub-domains/membership/membership.service.js';
import {
  type OrganizationPrincipalDatabaseScope,
  withAppDatabaseContext,
} from '@/infrastructure/database/contexts/database-context.js';
import { withSavepoint } from '@/infrastructure/database/transaction.js';
import { ConflictError, NotFoundError, ValidationError } from '@/shared/errors/index.js';
import {
  getPostgresConstraintName,
  isPostgresUniqueViolation,
} from '@/shared/utils/infrastructure/postgres-error.util.js';
import { assertRecordNotChangedSince } from '@/shared/utils/validation/record-fields.util.js';
import { omitUndefined } from '@/shared/utils/validation/omit-undefined.util.js';
import type { AppointmentsRepository } from '@/domains/app/sub-domains/appointments/appointments.repository.js';
import type { BranchMembersRepository } from './branch-members/branch-members.repository.js';
import type { MembershipPreferencesRepository } from '@/domains/app/sub-domains/memberships/membership-preferences/membership-preferences.repository.js';
import {
  membershipNotFoundError,
  resolveMembershipIds,
} from '@/domains/app/sub-domains/memberships/memberships.rules.js';
import type { BranchesRepository } from './branches.repository.js';
import { describeRemovedMembers } from '@/domains/app/sub-domains/branches/branch-members/branch-members.rules.js';
import { BranchesSerializer } from './branches.serializer.js';
import type { BranchCreateData, BranchUpdateData } from './branches.types.js';
import type { CreateBranchInput, UpdateBranchInput } from './branches.dto.js';
import { validateCreateBranch, validateUpdateBranch } from './branches.validator.js';

/** The four default-staff fields: API field (a `mem_` id) → column (the membership's id). */
const DEFAULT_STAFF_FIELDS = [
  'default_doctor_membership_id',
  'default_front_desk_membership_id',
  'default_therapist_membership_id',
  'default_pharmacist_membership_id',
] as const;

type DefaultStaffField = (typeof DEFAULT_STAFF_FIELDS)[number];

/** D10: a default-staff member who does not work at the branch. */
const DEFAULT_STAFF_NOT_MEMBER_KEY = 'errors:validation.defaultStaffNotBranchMember';

/** The partial unique index that allows one main branch per organization. */
const ONE_MAIN_BRANCH_INDEX = 'idx_branches_one_main_per_organization';

/** Unique indexes whose violation is a client conflict, with the message each one gives. */
const UNIQUE_CONFLICT_KEYS: Record<string, string> = {
  idx_branches_organization_name_unique: 'errors:branchNameExists',
  [ONE_MAIN_BRANCH_INDEX]: 'errors:branchMainExists',
};

/**
 * Branches of the active organization (launch ROUTE #2): the everyday `my` list every member
 * reads, and the management reads and writes a few hold `branch:*` permissions for.
 *
 * @remarks
 * - **Algorithm:** every call runs inside `withAppDatabaseContext` with the caller's
 *   organization scope, resolves the organization, then reads or writes through the repositories.
 *   `listMine` returns every active branch to a caller who may read all branches, else the
 *   branches in `app.branch_members` for the caller's membership (D9). An `update` writes the branch
 *   and, with `membership_ids`, its team in one transaction, holding the branch row while it checks
 *   (LS9, LS11): any refusal leaves both as they were.
 * - **Failure modes:** `NotFoundError('Branch')` for an unknown or foreign branch;
 *   `ValidationError` for a bad body, a default-staff id that is no member here, or a closing time
 *   at or before the opening time; `ConflictError` for a taken name, a second main branch, a stale
 *   save (`record_changed`) or a close with visits still to come (`branch_has_coming_visits`).
 * - **Side effects:** a create gives its creator access to the new branch; a new team clears a
 *   default who is not on it (LS12); a close or a reopen takes the branch out of every member's saved
 *   branch filter (LS10).
 */
export class BranchesService {
  constructor(
    private readonly organizationService: OrganizationService,
    private readonly membershipService: MembershipService,
    private readonly branchesRepository: BranchesRepository,
    private readonly branchMembersRepository: BranchMembersRepository,
    private readonly appointmentsRepository: AppointmentsRepository,
    private readonly membershipPreferencesRepository: MembershipPreferencesRepository,
  ) {}

  async listMine(options: {
    scope: OrganizationPrincipalDatabaseScope;
    userPublicId: string | undefined;
    canReadAllBranches: boolean;
  }) {
    return withAppDatabaseContext({
      scope: options.scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          options.scope.organizationPublicId,
        );
        if (options.canReadAllBranches) {
          return BranchesSerializer.summaries(
            await this.branchesRepository.listActiveSummaries(organization.id),
          );
        }
        const userId = await this.organizationService.resolveUserInternalIdByPublicId(
          options.userPublicId,
        );
        if (userId === null || userId === undefined) return [];
        return BranchesSerializer.summaries(
          await this.branchesRepository.listActiveSummariesForUser(organization.id, userId),
        );
      },
    });
  }

  async list(options: { scope: OrganizationPrincipalDatabaseScope; includeInactive: boolean }) {
    return withAppDatabaseContext({
      scope: options.scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          options.scope.organizationPublicId,
        );
        return BranchesSerializer.many(
          await this.branchesRepository.listByOrganization(organization.id, {
            include_inactive: options.includeInactive,
          }),
        );
      },
    });
  }

  async get({
    scope,
    branchPublicId,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    branchPublicId: string;
  }) {
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          scope.organizationPublicId,
        );
        const branch = await this.branchesRepository.findByPublicId(
          branchPublicId,
          organization.id,
        );
        if (!branch) throw new NotFoundError('Branch');
        return BranchesSerializer.one(branch);
      },
    });
  }

  /**
   * What a printed paper says of a branch — its name, address, phone and GSTIN (bug 76) — for any
   * member: the branch they work at or not, open or closed, so a patient's paper and a bill's print
   * are the same whoever prints them.
   */
  async getContact({
    scope,
    branchPublicId,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    branchPublicId: string;
  }) {
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          scope.organizationPublicId,
        );
        const branch = await this.branchesRepository.findContactByPublicId(
          branchPublicId,
          organization.id,
        );
        if (!branch) throw new NotFoundError('Branch');
        return BranchesSerializer.contact(branch);
      },
    });
  }

  /**
   * The phone of each branch among `branchPublicIds`, open or closed, whoever reads — one read for
   * a page of bills, each printing its own branch's phone (bug 76). `organizationId` is the scope's
   * organization, already resolved by the caller (a rule's context), so the page costs one query. A
   * branch of another organization, or none, has no entry; nothing else of the branch is answered.
   */
  async findPhones({
    scope,
    organizationId,
    branchPublicIds,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    organizationId: number;
    branchPublicIds: readonly string[];
  }): Promise<ReadonlyMap<string, string>> {
    if (branchPublicIds.length === 0) return new Map();
    return withAppDatabaseContext({
      scope,
      callback: () =>
        this.branchesRepository.findPhonesByPublicIds(branchPublicIds, organizationId),
    });
  }

  async create({
    scope,
    body,
    actingUserPublicId,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    body: unknown;
    actingUserPublicId: string | undefined;
  }) {
    const parsed = validateCreateBranch(body);
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          scope.organizationPublicId,
        );
        const userId =
          (await this.organizationService.resolveUserInternalIdByPublicId(actingUserPublicId)) ??
          undefined;
        const defaultStaff = await this.resolveDefaultStaff({
          organizationId: organization.id,
          input: parsed,
        });
        const { membership_ids: membershipPublicIds, ...fields } = parsed;
        const memberIds =
          membershipPublicIds === undefined
            ? undefined
            : await this.resolveMemberIds({ organizationId: organization.id, membershipPublicIds });
        const createData = omitUndefined({
          ...withoutDefaultStaff(fields),
          organization_id: organization.id,
          created_by_user_id: userId,
        });
        // feat-clinic-setup BR1: a clinic's first branch is its main branch unless the body asked
        // for main itself — an explicit `is_main: true` keeps the one-main 409 (BR2).
        const becomesFirstMain =
          parsed.is_main !== true &&
          !(await this.branchesRepository.hasMainBranch(organization.id));
        const created = await this.mapConflicts({
          name: parsed.name,
          write: () =>
            becomesFirstMain
              ? this.createFirstBranch(createData)
              : this.branchesRepository.create(createData),
        });
        // D13: who works there from day one — the list given, else the creator.
        if (memberIds !== undefined) {
          await this.branchMembersRepository.replaceForBranch({
            branch_id: created.id,
            organization_id: organization.id,
            membership_ids: [...memberIds],
            created_by_user_id: userId,
          });
        } else if (userId !== undefined) {
          await this.branchMembersRepository.grantToUser({
            branch_id: created.id,
            organization_id: organization.id,
            user_id: userId,
            created_by_user_id: userId,
          });
        }
        // D10: the default staff are among the branch's members (checked against the rows just
        // written, so it holds whichever way the list was given).
        await this.assertDefaultStaffAreMembers({ branchId: created.id, defaultStaff });
        if (Object.keys(defaultStaff).length > 0) {
          await this.branchesRepository.update(created.id, defaultStaff, userId);
        }
        const branch = await this.branchesRepository.findByPublicId(
          created.public_id,
          organization.id,
        );
        return BranchesSerializer.one(branch!);
      },
    });
  }

  /**
   * Changes a branch, and with `membership_ids` its team in the same save (LS11) — answering the
   * branch and the members the save took off, with their coming visits there (#202).
   *
   * @remarks
   * - **Algorithm:** with a team: the members resolved, the branch's team lock, the branch row, who
   *   worked there (read inside both locks), then the team; the stale-save check, hours, default
   *   staff, the close check, the write; a default who left is cleared; a close or reopen clears
   *   the saved filters.
   * - **Failure modes:** `NotFoundError('Branch')`; `ValidationError` (body, members, hours,
   *   default staff); `ConflictError` `record_changed`, a taken name, `branch_has_coming_visits`.
   * - **Side effects:** the branch row, `app.branch_members`, the saved filters — no appointment
   *   changes; `removedMembers` is `[]` without `membership_ids` or when no one left.
   */
  async update({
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
    const parsed = validateUpdateBranch(body);
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          scope.organizationPublicId,
        );
        const found = await this.branchesRepository.findByPublicId(branchPublicId, organization.id);
        if (!found) throw new NotFoundError('Branch');
        const userId =
          (await this.organizationService.resolveUserInternalIdByPublicId(actingUserPublicId)) ??
          undefined;
        const defaultStaff = await this.resolveDefaultStaff({
          organizationId: organization.id,
          input: parsed,
        });
        const {
          expected_updated_at: expectedUpdatedAt,
          membership_ids: membershipPublicIds,
          ...fields
        } = parsed;
        // LS11: the team and the branch in one save; a refusal below undoes both. Lock order, as
        // every team save takes it (#202): the branch's team, then the branch row, and only then its
        // member rows — a booking holds the branch row before the doctor's member row, so taking
        // them the same way round, the two never deadlock.
        const memberIds =
          membershipPublicIds === undefined
            ? undefined
            : await this.resolveMemberIds({
                organizationId: organization.id,
                membershipPublicIds,
              });
        if (memberIds !== undefined) await this.branchesRepository.holdTeams([found.id]);
        const existing = await this.holdForSave({ organizationId: organization.id, branch: found });
        // #202: who worked here, read inside those locks — so two saves at once each report exactly
        // the members they removed.
        const before =
          membershipPublicIds === undefined
            ? []
            : await this.branchMembersRepository.listForBranch(found.id);
        if (memberIds !== undefined) {
          await this.branchMembersRepository.replaceForBranch({
            branch_id: found.id,
            organization_id: organization.id,
            membership_ids: [...memberIds],
            created_by_user_id: userId,
          });
        }
        // C12 / D43: a save based on an older version is refused with who and when.
        await assertRecordNotChangedSince({
          row: existing,
          expected: expectedUpdatedAt,
          resolveUserPublicId: (userInternalId) =>
            this.organizationService.resolveUserPublicIdByInternalId(userInternalId),
        });
        assertClosesAfterOpens({
          opens_at: parsed.opens_at ?? existing.opens_at.slice(0, 5),
          closes_at: parsed.closes_at ?? existing.closes_at.slice(0, 5),
        });
        await this.assertDefaultStaffAreMembers({ branchId: existing.id, defaultStaff });
        if (parsed.is_active === false && existing.is_active) {
          await this.assertNoComingVisits({ organizationId: organization.id, branch: existing });
        }
        const changes: BranchUpdateData = omitUndefined({
          ...withoutDefaultStaff(fields),
          ...defaultStaff,
        });
        const updated = await this.mapConflicts({
          name: parsed.name ?? existing.name,
          write: () => this.branchesRepository.update(existing.id, changes, userId),
        });
        if (!updated) throw new NotFoundError('Branch');
        if (membershipPublicIds !== undefined) {
          // LS12: a stored default who left with the new team is cleared, as `PUT …/members` does.
          await this.branchesRepository.clearDefaultStaffNotWorkingThere({
            organization_id: organization.id,
            branch_id: existing.id,
          });
        }
        if (parsed.is_active !== undefined && parsed.is_active !== existing.is_active) {
          await this.membershipPreferencesRepository.removeBranchFromEveryFilter({
            organization_id: organization.id,
            branch_id: existing.id,
          });
        }
        const branch = await this.branchesRepository.findByPublicId(
          branchPublicId,
          organization.id,
        );
        const kept = new Set(membershipPublicIds ?? []);
        return {
          branch: BranchesSerializer.one(branch!),
          removedMembers: await describeRemovedMembers({
            membershipService: this.membershipService,
            appointmentsRepository: this.appointmentsRepository,
            organizationId: organization.id,
            branchId: existing.id,
            removedPublicIds: before
              .map((row) => row.membership_public_id)
              .filter((publicId) => !kept.has(publicId)),
          }),
        };
      },
    });
  }

  /**
   * The branch as it stands once this save holds its row (LS9) — a booking or another save made
   * meanwhile is waited for, then read.
   */
  private async holdForSave({
    organizationId,
    branch,
  }: {
    organizationId: number;
    branch: { id: number; public_id: string };
  }) {
    await this.branchesRepository.lockForSave(branch.id, organizationId);
    const held = await this.branchesRepository.findByPublicId(branch.public_id, organizationId);
    if (!held) throw new NotFoundError('Branch');
    return held;
  }

  /** LS5, LS6: a branch with visits still to come does not close — a 409 with the number. */
  private async assertNoComingVisits({
    organizationId,
    branch,
  }: {
    organizationId: number;
    branch: { id: number; name: string };
  }): Promise<void> {
    const count = await this.appointmentsRepository.countComingAtBranch({
      organizationId,
      branchId: branch.id,
    });
    if (count === 0) return;
    throw new ConflictError('errors:branchHasComingVisits', {
      name: branch.name,
      count,
    }).withReason('branch_has_coming_visits');
  }

  /**
   * Turns the default-staff `mem_` ids in a body into membership ids; `null` clears a field and an
   * absent field stays absent. An id that is no live member of this organization is a 400.
   */
  private async resolveDefaultStaff({
    organizationId,
    input,
  }: {
    organizationId: number;
    input: Partial<Record<DefaultStaffField, string | null | undefined>>;
  }): Promise<Partial<Record<DefaultStaffField, number | null>>> {
    const requested = DEFAULT_STAFF_FIELDS.flatMap((field) => {
      const value = input[field];
      return typeof value === 'string' ? [{ field, publicId: value }] : [];
    });
    // Held until the write commits, so a member who is leaving at this moment is refused below or has
    // the field cleared by the leave step.
    await this.branchesRepository.lockDefaultStaff(
      organizationId,
      requested.map((entry) => entry.publicId),
    );
    const resolved = await this.membershipService.resolveMembershipIdsByPublicIds({
      organizationId,
      membershipPublicIds: requested.map((entry) => entry.publicId),
    });
    const result: Partial<Record<DefaultStaffField, number | null>> = {};
    for (const field of DEFAULT_STAFF_FIELDS) {
      if (input[field] === null) result[field] = null;
    }
    for (const { field, publicId } of requested) {
      const membershipId = resolved.get(publicId);
      if (membershipId === undefined) {
        throw membershipNotFoundError({ field, membershipPublicIds: [publicId] });
      }
      result[field] = membershipId;
    }
    return result;
  }

  /** `membership_ids` → live membership ids of this organization; an unknown one is a 400. */
  private async resolveMemberIds({
    organizationId,
    membershipPublicIds,
  }: {
    organizationId: number;
    membershipPublicIds: readonly string[];
  }): Promise<Set<number>> {
    const resolved = await resolveMembershipIds({
      membershipService: this.membershipService,
      organizationId,
      membershipPublicIds,
    });
    return new Set(resolved.values());
  }

  /** D10: every default-staff member named is one of the branch's live members, else a 400. */
  private async assertDefaultStaffAreMembers({
    branchId,
    defaultStaff,
  }: {
    branchId: number;
    defaultStaff: Partial<Record<DefaultStaffField, number | null>>;
  }): Promise<void> {
    const named = DEFAULT_STAFF_FIELDS.filter((field) => typeof defaultStaff[field] === 'number');
    if (named.length === 0) return;
    const members = await this.branchMembersRepository.listLiveMembershipIds(branchId);
    const outside = named.filter((field) => !members.has(defaultStaff[field] as number));
    if (outside.length > 0) {
      throw new ValidationError(
        DEFAULT_STAFF_NOT_MEMBER_KEY,
        { field: outside[0]! },
        undefined,
        outside.map((field) => ({
          field,
          messageKey: DEFAULT_STAFF_NOT_MEMBER_KEY,
          messageParams: { field },
        })),
      );
    }
  }

  /**
   * Writes a clinic's first branch as its main branch (feat-clinic-setup BR1). When another first
   * branch was written as main at the same moment, the one-main index refuses this one inside its
   * savepoint and it is written again as not main — it never asked for main (BR3).
   */
  private async createFirstBranch(data: BranchCreateData) {
    try {
      return await withSavepoint(() => this.branchesRepository.create({ ...data, is_main: true }));
    } catch (error) {
      if (
        isPostgresUniqueViolation(error) &&
        getPostgresConstraintName(error) === ONE_MAIN_BRANCH_INDEX
      ) {
        return this.branchesRepository.create({ ...data, is_main: false });
      }
      throw error;
    }
  }

  /** Runs a write; a taken name or a second main branch becomes a 409. */
  private async mapConflicts<T>({
    name,
    write,
  }: {
    name: string;
    write: () => Promise<T>;
  }): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (isPostgresUniqueViolation(error)) {
        const key = UNIQUE_CONFLICT_KEYS[getPostgresConstraintName(error) ?? ''];
        if (key) throw new ConflictError(key, { name });
      }
      throw error;
    }
  }
}

/** The body without its default-staff fields (they are written as resolved ids). */
function withoutDefaultStaff<T extends CreateBranchInput | UpdateBranchInput>(
  input: T,
): Omit<T, DefaultStaffField> {
  const {
    default_doctor_membership_id: _doctor,
    default_front_desk_membership_id: _frontDesk,
    default_therapist_membership_id: _therapist,
    default_pharmacist_membership_id: _pharmacist,
    ...rest
  } = input;
  return rest;
}

/** A merged update (body over the stored row) must still close after it opens. */
function assertClosesAfterOpens(hours: { opens_at: string; closes_at: string }): void {
  if (hours.closes_at <= hours.opens_at) {
    throw new ValidationError('errors:validation.branchClosesBeforeOpens', undefined, undefined, [
      { field: 'closes_at', messageKey: 'errors:validation.branchClosesBeforeOpens' },
    ]);
  }
}
