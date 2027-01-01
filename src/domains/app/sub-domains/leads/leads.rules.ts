import { buildDomainEvent, eventBus } from '@/core/events/event-bus.js';
import { withSavepoint } from '@/infrastructure/database/transaction.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { MILLISECONDS_PER_DAY } from '@/shared/constants/ttl.constants.js';
import { findMembershipIdOfUser } from '@/domains/app/base-record.repository.js';
import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';
import type {
  BaseRecordActionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { ContactsRepository } from '@/domains/app/sub-domains/contacts/contacts.repository.js';
import { contactAwaitsReply } from '@/domains/app/sub-domains/contacts/contacts.serializer.js';
import { ContactMembersRepository } from '@/domains/app/sub-domains/contacts/contact-members/contact-members.repository.js';
import { TasksRepository } from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  fieldValidationError,
} from '@/shared/errors/index.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import { toInstant } from '@/shared/utils/validation/record-fields.util.js';
import {
  LEAD_BOOKED_CLOSING_STATUS_VALUES,
  LEAD_CLOSED_STATUS_VALUES,
  LEAD_INVOLVED_MEMBERSHIPS_MAX,
  LEAD_OPEN_STATUS_VALUES,
  LEAD_STATUS,
} from './leads.constants.js';
import { LEAD_EVENT, type LeadAssignedPayload } from './events/leads.events.js';
import type { LeadsRepository } from './leads.repository.js';
import { LeadInvolvedMemberDto } from './leads.dto.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { serverDate, serverNow } from '@/shared/utils/infrastructure/server-clock.util.js';

const contactsRepository = new ContactsRepository();
const contactMembersRepository = new ContactMembersRepository();
const tasksRepository = new TasksRepository();

/** Whether a status is an open one (L6). */
function isOpen(status: unknown): boolean {
  return (LEAD_OPEN_STATUS_VALUES as readonly unknown[]).includes(status);
}

/**
 * The close date a status move leaves (LF4, D10): entering a closing status stamps now, moving
 * between closing statuses keeps the date it closed, an open status has none.
 */
function closedAtAfter({
  status,
  previous,
}: {
  status: unknown;
  previous?: BaseRecordRow | undefined;
}): Date | null {
  if (!(LEAD_CLOSED_STATUS_VALUES as readonly unknown[]).includes(status)) return null;
  const stillClosed = previous && !isOpen(previous.status) && previous.closed_at instanceof Date;
  return stillClosed ? (previous.closed_at as Date) : serverDate();
}

/** The caller's membership in the organization — 403 for a caller who is not a member. */
async function requireMembership({
  organizationId,
  userId,
  forShare,
}: {
  organizationId: number;
  userId: number | null;
  forShare?: boolean;
}): Promise<number> {
  const membershipId = await findMembershipIdOfUser({ organizationId, userId, forShare });
  if (membershipId === null) {
    throw new ForbiddenError('errors:forbidden').withReason('not_a_member');
  }
  return membershipId;
}

/** The 409 of a closed lead, with the message for the case (L8, L9). */
function leadClosedError(messageKey: string): ConflictError {
  return new ConflictError(messageKey).withReason('lead_closed');
}

/** The 409 of a status the person's bookings own (L11), with the message for the case. */
function leadStatusByBookingError(messageKey: string): ConflictError {
  return new ConflictError(messageKey).withReason('lead_status_by_booking');
}

/** When a hold that starts now ends — the organization's `lead_hold_days` from now (D40). */
async function holdEnd(context: BaseRecordWriteContext): Promise<Date> {
  const { lead_hold_days: holdDays } = await context.ports.organizationSettings(context.scope);
  return new Date(serverNow() + holdDays * MILLISECONDS_PER_DAY);
}

/**
 * The 409 of a lead another member holds (LT19): the words name the holder, never a machine time
 * or an id; `details` carries the lead, the holder and when the hold ends, for the client to show
 * in the clinic's clock.
 */
async function leadHeldError({
  repository,
  lead,
}: {
  repository: LeadsRepository;
  lead: BaseRecordRow;
}): Promise<ConflictError> {
  const ownerId = lead.owner_membership_id as number | null;
  const owner =
    ownerId === null
      ? null
      : await repository.findMemberSummary({
          membershipId: ownerId,
          organizationId: lead.organization_id,
        });
  const heldUntil = (lead.held_until as Date | null) ?? null;
  return new ConflictError('errors:leadHeld', { owner_name: owner?.display_name ?? '' })
    .withReason('lead_held')
    .withDetails({
      lead_id: lead.public_id,
      owner_membership_id: owner?.public_id ?? null,
      owner_name: owner?.display_name ?? null,
      held_until: heldUntil?.toISOString() ?? null,
    });
}

/**
 * Locks a lead (`FOR UPDATE`) for a change of its owner and answers it — a closed lead is a 409
 * `lead_closed` (LT18); null when the lead is gone.
 *
 * @remarks
 * - **Algorithm:** one `SELECT … FOR UPDATE` of the live lead; the lock holds until the unit of
 *   work ends, so a claim or a reassign that races it waits and then reads what the first wrote.
 * - **Failure modes:** `ConflictError` `lead_closed`.
 */
export async function lockOpenLead({
  repository,
  leadId,
}: {
  repository: LeadsRepository;
  leadId: number;
}): Promise<BaseRecordRow | null> {
  const lead = await repository.findById(leadId, { forUpdate: true });
  if (lead && !isOpen(lead.status)) throw leadClosedError('errors:leadClosed');
  return lead;
}

/**
 * Whether the claim refuses a lead as it is (LT18, LT19) — the one rule behind
 * {@link assertLeadClaimable}: a closed or removed lead, or another member's running hold.
 *
 * @remarks
 * - **Algorithm:** pure — reads the lead row given and the server clock; `true` when a claim by
 *   `membershipId` would be refused.
 * - **Failure modes:** none.
 */
export function leadRefusesClaim({
  lead,
  membershipId,
}: {
  lead: BaseRecordRow | null;
  membershipId: number;
}): boolean {
  if (!(lead && isOpen(lead.status))) return true;
  const heldUntil = lead.held_until as Date | null;
  return (
    lead.owner_membership_id !== null &&
    lead.owner_membership_id !== membershipId &&
    heldUntil !== null &&
    heldUntil > serverDate()
  );
}

/**
 * The claim's refusals of a lead as it is (LT18, LT19): a closed or removed lead is a 409
 * `lead_closed`, another member's running hold a 409 `lead_held` with `details` — the one check
 * behind {@link claimLeadForCaller}, after the caller's branch is checked ({@link leadRefusesClaim}).
 *
 * @remarks
 * - **Algorithm:** reads only the lead given (the caller has it locked) and, for `lead_held`, the
 *   holder's name — an unlocked read of words, so the holder's membership is not locked.
 * - **Failure modes:** `ConflictError` `lead_closed`, `lead_held`; resolves when the caller may
 *   claim it.
 */
export async function assertLeadClaimable({
  repository,
  lead,
  membershipId,
}: {
  repository: LeadsRepository;
  lead: BaseRecordRow | null;
  membershipId: number;
}): Promise<void> {
  if (!(lead && isOpen(lead.status))) throw leadClosedError('errors:leadClosed');
  if (leadRefusesClaim({ lead, membershipId })) throw await leadHeldError({ repository, lead });
}

/**
 * The lead claim (D40, L9, LT17) — the one function behind "Claim" on the Leads page and "Claim it"
 * on a lead's task: the caller, a member, owns the open lead and holds it for `lead_hold_days`;
 * claiming again extends the hold.
 *
 * @remarks
 * - **Algorithm:** the caller's membership is held `FOR SHARE` first, then the lead is locked
 *   ({@link lockOpenLead}) — the order a membership leave takes them in (the membership, then the
 *   leads it owns), so a claim and the claimer's removal queue and never deadlock; two claims at
 *   once queue on the lead: the second reads the first's owner and hold. The lead is read with the
 *   caller's branches (they work there, or hold branch:read): a lead moved out of them since its
 *   claim task opened is a 404 that names nobody. Another member's running hold is a 409
 *   `lead_held` with `details`. The write is the repository's guarded claim (a backstop), then the
 *   team is settled and the new owner told ({@link followLeadOwner}): the owner it replaced stays
 *   involved while the team has room, the caller is not also involved.
 * - **Failure modes:** `ConflictError` `lead_closed` (closed or removed), `lead_held`;
 *   `NotFoundError` (a lead in a branch the caller cannot see); `ForbiddenError` `not_a_member`
 *   (an API key, or a member removed meanwhile); with `refuseOnly` (a task's claim that could not
 *   hold the lead's owner before the lead), a lead it may claim after all — its hold ran out
 *   meanwhile — is a `409` `record_changed` (retry), never a claim.
 */
export async function claimLeadForCaller({
  repository,
  leadId,
  context,
  refuseOnly = false,
}: {
  repository: LeadsRepository;
  leadId: number;
  context: BaseRecordWriteContext;
  refuseOnly?: boolean;
}): Promise<BaseRecordRow> {
  // Held until the claim commits, and before the lead — a membership leave locks the membership,
  // then the leads it owns: a member removed at this moment cannot be left owning the lead.
  const membershipId = await requireMembership({
    organizationId: context.organizationId,
    userId: context.userId,
    forShare: true,
  });
  const before = await lockOpenLead({ repository, leadId });
  if (!before) throw leadClosedError('errors:leadClosed');
  const branchId = (before.branch_id as number | null | undefined) ?? null;
  const seesBranch =
    branchId === null ||
    (await tasksRepository.membershipReadsBranch({
      organizationId: context.organizationId,
      membershipId,
      branchId,
    }));
  if (!seesBranch) throw new NotFoundError('Lead');
  await assertLeadClaimable({ repository, lead: before, membershipId });
  if (refuseOnly) throw new ConflictError('errors:resourceBusy').withReason('record_changed');
  const claimed = await repository.claim({
    leadId,
    membershipId,
    heldUntil: await holdEnd(context),
    userId: context.userId,
  });
  if (!claimed) {
    // Refused by the guard: closed, removed or claimed by another member meanwhile
    const now = await repository.findById(leadId);
    if (!(now && isOpen(now.status))) throw leadClosedError('errors:leadClosed');
    throw await leadHeldError({ repository, lead: now });
  }
  const row = claimed as BaseRecordRow;
  await followLeadOwner({ repository, row, before, context });
  return row;
}

/** `claim` on the Leads page (D40, L9): {@link claimLeadForCaller}. */
function createClaimLead(leadsRepository: LeadsRepository) {
  return ({ existing, context }: BaseRecordActionInput): Promise<BaseRecordRow> =>
    claimLeadForCaller({ repository: leadsRepository, leadId: existing.id, context });
}

/**
 * The one team-member rule (LT7, bug 123 review): a member may join a lead's team when active and
 * live here, a role of theirs holds `lead:read`, and the lead has no branch or they may open it
 * (they work there, or hold `branch:read`). The add-one route and the whole-list `PATCH` both ask it
 * — for new entries only: a member already on the list keeps their place.
 */
async function memberCanJoinTeam({
  organizationId,
  membershipId,
  branchId,
}: {
  organizationId: number;
  membershipId: number;
  branchId: number | null;
}): Promise<boolean> {
  const readsLeads = await tasksRepository.membershipHolds({
    organizationId,
    membershipId,
    code: APP_PERMISSIONS.LEAD_READ,
  });
  if (!readsLeads) return false;
  return (
    branchId === null ||
    tasksRepository.membershipReadsBranch({ organizationId, membershipId, branchId })
  );
}

/** The 400 of a member who may not join a lead's team, on `field`. */
function teamMemberCannotWorkError(field: string) {
  return fieldValidationError({ field, messageKey: 'errors:validation.leadTeamMemberCannotWork' });
}

/**
 * The member a team change names (LT7): a membership of this organization (else a 400
 * `membership_id`). To be added: not the owner (checked first), live, and passing
 * {@link memberCanJoinTeam}.
 */
async function teamMemberOf({
  repository,
  existing,
  context,
  publicId,
  toAdd,
}: {
  repository: LeadsRepository;
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
  publicId: string;
  toAdd: boolean;
}): Promise<number> {
  const member = await repository.findTeamMembership({
    publicId,
    organizationId: context.organizationId,
  });
  if (!member || (toAdd && member.isRemoved)) {
    throw fieldValidationError({
      field: 'membership_id',
      messageKey: 'errors:validation.recordReferenceNotFound',
      messageParams: { label: 'team member', id: publicId },
    });
  }
  if (!toAdd) return member.id;
  if (member.id === existing.owner_membership_id) {
    throw fieldValidationError({
      field: 'membership_id',
      messageKey: 'errors:validation.ownerNotAlsoInvolved',
    });
  }
  const canJoin = await memberCanJoinTeam({
    organizationId: context.organizationId,
    membershipId: member.id,
    branchId: existing.branch_id as number | null,
  });
  if (!canJoin) throw teamMemberCannotWorkError('membership_id');
  return member.id;
}

/**
 * The whole-list `involved_membership_ids` (create, `PATCH`) under the same rule as add-one: each
 * member the write put on the team that was not on it before must pass {@link memberCanJoinTeam} —
 * else a 400 on `involved_membership_ids`, and the write rolls back with it.
 */
async function assertNewTeamMembersCanJoin({
  repository,
  row,
  previous,
  context,
}: {
  repository: LeadsRepository;
  row: BaseRecordRow;
  previous: readonly number[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const involved = await repository.listInvolvedMembershipIds(row.id);
  for (const membershipId of involved) {
    if (previous.includes(membershipId)) continue;
    const canJoin = await memberCanJoinTeam({
      organizationId: context.organizationId,
      membershipId,
      branchId: row.branch_id as number | null,
    });
    if (!canJoin) throw teamMemberCannotWorkError('involved_membership_ids');
  }
}

/**
 * The add / remove bodies whose action found the team already as asked (iteration 21 S2c) — the
 * member already on it, or not on it — keyed on the body object the action was given, so the
 * controller that sent it writes no audit row for a change that never happened.
 */
const teamLeftUnchanged = new WeakSet<object>();

/**
 * Whether the team action given this body changed nothing (iteration 21 S2c) — read by the
 * controller after the action, with the same body object it passed in.
 */
export function teamChangeWasNoOp(body: object): boolean {
  return teamLeftUnchanged.has(body);
}

/**
 * Adds one member to a lead's team (bug 123, LT5, LT7). The action holds the lead row locked, so
 * two adds at once both land and the count is exact: at most ten (409 `lead_involved_full`), never
 * the owner (400 `membership_id`); one already there is a no-op (no audit row,
 * {@link teamChangeWasNoOp}), so a retry is safe.
 */
function createAddInvolvedMember(leadsRepository: LeadsRepository) {
  return async ({ existing, input, context }: BaseRecordActionInput): Promise<BaseRecordRow> => {
    const body = parseWithSchema({ schema: LeadInvolvedMemberDto, data: input });
    const membershipId = await teamMemberOf({
      repository: leadsRepository,
      existing,
      context,
      publicId: body.membership_id,
      toAdd: true,
    });
    const joined = await leadsRepository.involveWithinCap({
      organizationId: context.organizationId,
      leadId: existing.id,
      membershipId,
      userId: context.userId,
    });
    if (joined === 'present') {
      teamLeftUnchanged.add(input);
      return existing;
    }
    if (joined === 'full') {
      throw new ConflictError('errors:leadInvolvedFull', {
        max: LEAD_INVOLVED_MEMBERSHIPS_MAX,
      }).withReason('lead_involved_full');
    }
    await leadsRepository.touch({ leadId: existing.id, userId: context.userId });
    await contactMembersRepository.addForContact({
      organizationId: context.organizationId,
      contactId: existing.contact_id as number,
      membershipIds: [membershipId],
      userId: context.userId,
    });
    return (await leadsRepository.findById(existing.id)) ?? existing;
  };
}

/**
 * Takes one member off a lead's team (bug 123, LT5) — only that one; one not on it (the owner
 * included) is a no-op (no audit row, {@link teamChangeWasNoOp}), so a retry is safe.
 */
function createRemoveInvolvedMember(leadsRepository: LeadsRepository) {
  return async ({ existing, input, context }: BaseRecordActionInput): Promise<BaseRecordRow> => {
    const body = parseWithSchema({ schema: LeadInvolvedMemberDto, data: input });
    const membershipId = await teamMemberOf({
      repository: leadsRepository,
      existing,
      context,
      publicId: body.membership_id,
      toAdd: false,
    });
    const involved = await leadsRepository.listInvolvedMembershipIds(existing.id);
    if (!involved.includes(membershipId)) {
      teamLeftUnchanged.add(input);
      return existing;
    }
    await leadsRepository.removeInvolvedMembership({ leadId: existing.id, membershipId });
    await leadsRepository.touch({ leadId: existing.id, userId: context.userId });
    return (await leadsRepository.findById(existing.id)) ?? existing;
  };
}

/** `release` (D40): its owner gives an open lead back to the team — no owner, no hold. */
async function releaseLead({
  existing,
  context,
  repository: records,
}: BaseRecordActionInput): Promise<BaseRecordRow> {
  if (!isOpen(existing.status)) throw leadClosedError('errors:leadClosed');
  const membershipId = await requireMembership({
    organizationId: context.organizationId,
    userId: context.userId,
  });
  if (existing.owner_membership_id !== membershipId) {
    throw new ForbiddenError('errors:leadNotYours').withReason('lead_not_yours');
  }
  const released = await records.update(
    existing.id,
    { owner_membership_id: null, held_until: null },
    context.userId,
  );
  return released ?? existing;
}

/**
 * L11: a lead with a booking still to happen leaves `appointment_scheduled` by hand only for a
 * closing status (the person said no); back to working it is the booking's — cancel it. A lead
 * whose bookings have all ended meanwhile moves freely.
 */
async function assertBookingAllowsMove({
  repository,
  status,
  existing,
}: {
  repository: LeadsRepository;
  status: unknown;
  existing: BaseRecordRow;
}): Promise<void> {
  if (existing.status !== LEAD_STATUS.APPOINTMENT_SCHEDULED) return;
  if ((LEAD_BOOKED_CLOSING_STATUS_VALUES as readonly unknown[]).includes(status)) return;
  if (await repository.hasLiveBooking(existing.contact_id as number)) {
    throw leadStatusByBookingError('errors:leadScheduledUntilBookingEnds');
  }
}

/**
 * A closed lead reopened into `follow_up` with no follow-up date (an undo of a Booked lead whose
 * visit was cancelled meanwhile, bug 167) is dated now — as the visit's cancel dates it — so its
 * follow-up task opens. A live booking leaves it as it is: the bookings move it to Booked.
 */
async function dateReopenedFollowUp({
  repository,
  values,
  existing,
}: {
  repository: LeadsRepository;
  values: Record<string, unknown>;
  existing: BaseRecordRow;
}): Promise<void> {
  if (values.status !== LEAD_STATUS.FOLLOW_UP || isOpen(existing.status)) return;
  const followUpAt = 'follow_up_at' in values ? values.follow_up_at : existing.follow_up_at;
  if (followUpAt !== null && followUpAt !== undefined) return;
  if (await repository.hasLiveBooking(existing.contact_id as number)) return;
  values.follow_up_at = serverDate();
}

/**
 * L11: a lead created, reopened or restored while its person has a booking still to happen is
 * `appointment_scheduled` at once — the response carries the moved row.
 */
async function followBookings({
  repository,
  row,
  context,
}: {
  repository: LeadsRepository;
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (!isOpen(row.status)) return;
  const moved = await repository.followBookings({
    contactId: row.contact_id as number,
    userId: context.userId,
  });
  if (moved) Object.assign(row, moved);
}

/**
 * Adds what a lead reads of others to a page (L1, M3, L8): the contact summary, the contact's last
 * activity and reply state, and the contact's patient file — one read each.
 */
async function decorateLeads({
  outputs,
  context,
}: {
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { organizationId } = context;
  const contactIds = [...new Set(outputs.map((output) => String(output.contact_id)))];
  const contacts = new Map(
    (await contactsRepository.findSummaries(contactIds, organizationId)).map((contact) => [
      contact.id,
      contact,
    ]),
  );
  const patientFiles = await contactsRepository.findPatientFiles(contactIds, organizationId);
  for (const output of outputs) {
    const contact = contacts.get(String(output.contact_id));
    if (contact) {
      const {
        last_activity_at,
        last_sent_at: _sent,
        last_received_at: _received,
        ...summary
      } = contact;
      output.contact = summary;
      output.last_activity_at = toInstant(last_activity_at);
      output.is_awaiting_reply = contactAwaitsReply(contact);
    }
    output.patient_id = patientFiles.get(String(output.contact_id))?.id ?? null;
  }
}

/**
 * The owner is not also involved; the owner it replaced stays involved while the team has room (at
 * most ten, L2 — with ten already they leave it, and the owner's change never fails for it); both
 * handle the contact. Every caller holds the lead row locked, so the count is add-one's.
 */
async function settleTeam({
  repository,
  row,
  before,
  context,
}: {
  repository: LeadsRepository;
  row: BaseRecordRow;
  before: BaseRecordRow | undefined;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const owner = row.owner_membership_id as number | null;
  const previous = (before?.owner_membership_id as number | null | undefined) ?? null;
  if (owner !== null) {
    await repository.removeInvolvedMembership({ leadId: row.id, membershipId: owner });
  }
  if (previous !== null && previous !== owner) {
    await repository.involveWithinCap({
      organizationId: context.organizationId,
      leadId: row.id,
      membershipId: previous,
      userId: context.userId,
    });
  }
  const involved = await repository.listInvolvedMembershipIds(row.id);
  await contactMembersRepository.addForContact({
    organizationId: context.organizationId,
    contactId: row.contact_id as number,
    membershipIds: owner === null ? involved : [owner, ...involved],
    userId: context.userId,
  });
}

/**
 * Tells a member that a lead was given to them: a new owner other than the caller, who is active
 * and may open this lead — it names a person, so its permission and its branch both count. It never
 * fails the write it follows.
 */
async function tellNewOwner({
  row,
  before,
  context,
}: {
  row: BaseRecordRow;
  before: BaseRecordRow | undefined;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const owner = row.owner_membership_id as number | null;
  if (owner === null || owner === before?.owner_membership_id) return;
  try {
    // A savepoint: a failed read would otherwise abort the write itself.
    await withSavepoint(async () => {
      const notice = await context.ports.memberNotice({
        scope: context.scope,
        organizationId: context.organizationId,
        membershipId: owner,
        permissionCode: APP_PERMISSIONS.LEAD_READ,
      });
      if (notice === null || notice.recipientUserId === context.userId) return;
      const branchId = row.branch_id as number | null;
      const readsBranch =
        branchId === null ||
        (await tasksRepository.membershipReadsBranch({
          organizationId: context.organizationId,
          membershipId: owner,
          branchId,
        }));
      if (!readsBranch) return;
      const contact = await contactsRepository.findById(row.contact_id as number);
      await eventBus.emit(
        buildDomainEvent({
          type: LEAD_EVENT.ASSIGNED,
          payload: {
            recipient_user_id: notice.recipientUserId,
            organization_id: context.organizationId,
            organization_slug: notice.organizationSlug,
            lead_public_id: row.public_id,
            lead_number: row.lead_number as number,
            assigned_at: row.updated_at.toISOString(),
            person_name: [contact?.first_name, contact?.last_name].filter(Boolean).join(' '),
            locale: notice.locale,
          } satisfies LeadAssignedPayload,
        }),
      );
    });
  } catch (error) {
    logger.error({ err: error, leadPublicId: row.public_id }, 'app.lead.assigned.notify_failed');
  }
}

/**
 * What follows every change of a lead's owner, whichever route made it: the team is settled (the
 * replaced owner stays involved, L9) and the new owner is told ({@link LEAD_EVENT}).
 */
export async function followLeadOwner(change: {
  repository: LeadsRepository;
  row: BaseRecordRow;
  before: BaseRecordRow | undefined;
  context: BaseRecordWriteContext;
}): Promise<void> {
  await settleTeam(change);
  await tellNewOwner(change);
}

/**
 * Whether the caller may open a lead's branch: the lead has none, the caller holds `branch:read`,
 * or the caller is a member who works there — the branch rule a lead's read follows.
 */
async function callerReadsLeadBranch({
  repository,
  leadId,
  context,
}: {
  repository: LeadsRepository;
  leadId: number;
  context: BaseRecordWriteContext;
}): Promise<boolean> {
  const lead = await repository.findById(leadId);
  const branchId = (lead?.branch_id as number | null | undefined) ?? null;
  if (branchId === null) return true;
  if (await context.can(APP_PERMISSIONS.BRANCH_READ)) return true;
  const membershipId = await findMembershipIdOfUser({
    organizationId: context.organizationId,
    userId: context.userId,
  });
  return (
    membershipId !== null &&
    tasksRepository.membershipReadsBranch({
      organizationId: context.organizationId,
      membershipId,
      branchId,
    })
  );
}

/**
 * The leads rules (launch ROUTE #131, routes-final 5): one open lead per contact, the bookings'
 * `appointment_scheduled`, the `clinic_visited` end state, the owner's hold, claim and release,
 * and what a lead reads of its contact.
 *
 * @remarks
 * - **Algorithm:** a create, a reopening `PATCH` and a restore check the contact has no other open
 *   lead (L6 — the partial unique index backs it up), naming the one it has. `clinic_visited` is
 *   check-in's (L8): neither a create nor a `PATCH` sets it, and a lead in it keeps it.
 *   `appointment_scheduled` is the person's bookings' (L11): neither a create nor a `PATCH` sets
 *   it; while a booking is still to happen a `PATCH` leaves it only for a closing status
 *   (`not_interested`, `invalid`, `lost`); a lead created, reopened or restored while one is
 *   booked takes it at once ({@link LeadsRepository.followBookings}). `closed_at` follows the
 *   status (LF4): entering a closing status stamps it, a reopen empties it. A new owner — on create,
 *   `PATCH` or claim — starts a hold of `lead_hold_days`; no owner, no hold. The owner a `PATCH`,
 *   claim or release replaces stays involved while the team has room (L9, at most ten); the owner
 *   is never also involved. Every member new to a whole-list `involved_membership_ids` (create,
 *   `PATCH`) passes the one team-member rule (LT7), as add-one does; members already on it stay. After every
 *   write the owner and involved members handle the contact (CT11), and a new owner someone else chose
 *   is told ({@link LEAD_EVENT}). `claim` (a member; an open
 *   lead nobody else holds — {@link claimLeadForCaller}, which settles its own team) and `release`
 *   (its owner; an open lead) — D40, L9. `add_involved_member` / `remove_involved_member` change one
 *   team member under the lead's lock (bug 123); `holdBeforeAction` takes a claimer's membership
 *   before the lead. A closed lead reopened into `follow_up` with no date
 *   and no booking to come is dated now (bug 167). `decorate` adds the
 *   contact summary, the contact's activity fields and the patient file — one read each per page.
 * - **Failure modes:** `ConflictError` `lead_open_exists`, `lead_closed`, `lead_held`,
 *   `lead_status_by_booking`, `record_restore_conflict` (the contact was removed), `lead_involved_full`;
 *   `ValidationError` on `membership_id` or `involved_membership_ids`; `NotFoundError` (a claim of
 *   a lead in a branch the caller cannot see); `ForbiddenError` `not_a_member`, `lead_not_yours`.
 */
export function createLeadsRules(repository: LeadsRepository): BaseRecordRules {
  /** The team each `PATCH` found, by the row it read — so its new entries alone are checked. */
  const teamBeforeUpdate = new WeakMap<BaseRecordRow, number[]>();

  /**
   * Refuses a second open lead for the contact (L6, `409 lead_open_exists`). It names the open lead
   * — its number in the words, `lead_id` and `lead_number` in `details` — only to a caller who may
   * open it: the lead has no branch, or the caller works at its branch or holds `branch:read`.
   * Anyone else learns only that one is open in another branch (iteration 21, S3b review).
   */
  const assertNoOtherOpenLead = async ({
    contactId,
    exceptLeadId,
    context,
  }: {
    contactId: number;
    exceptLeadId?: number | undefined;
    context: BaseRecordWriteContext;
  }) => {
    const open = await repository.findOpenLeadOfContact({ contactId, exceptLeadId });
    if (!open) return;
    if (!(await callerReadsLeadBranch({ repository, leadId: open.id, context }))) {
      throw new ConflictError('errors:leadOpenExistsInOtherBranch').withReason('lead_open_exists');
    }
    const contact = await contactsRepository.findById(contactId);
    throw new ConflictError('errors:leadOpenExists', {
      name: [contact?.first_name, contact?.last_name].filter(Boolean).join(' '),
      lead_number: open.lead_number,
    })
      .withReason('lead_open_exists')
      .withDetails({ lead_id: open.public_id, lead_number: open.lead_number });
  };

  return {
    prepareCreate: async (values, context) => {
      if (values.status === LEAD_STATUS.CLINIC_VISITED) {
        throw leadClosedError('errors:leadVisitedByCheckInOnly');
      }
      if (values.status === LEAD_STATUS.APPOINTMENT_SCHEDULED) {
        throw leadStatusByBookingError('errors:leadScheduledByBookingOnly');
      }
      if (isOpen(values.status ?? LEAD_STATUS.NEW)) {
        await assertNoOtherOpenLead({ contactId: values.contact_id as number, context });
      }
      values.closed_at = closedAtAfter({ status: values.status ?? LEAD_STATUS.NEW });
      if (typeof values.owner_membership_id === 'number')
        values.held_until = await holdEnd(context);
    },
    prepareUpdate: async (values, existing, context) => {
      teamBeforeUpdate.set(existing, await repository.listInvolvedMembershipIds(existing.id));
      const status = values.status;
      if (status !== undefined && status !== existing.status) {
        if (existing.status === LEAD_STATUS.CLINIC_VISITED) {
          throw leadClosedError('errors:leadVisitedFinal');
        }
        if (status === LEAD_STATUS.CLINIC_VISITED) {
          throw leadClosedError('errors:leadVisitedByCheckInOnly');
        }
        if (status === LEAD_STATUS.APPOINTMENT_SCHEDULED) {
          throw leadStatusByBookingError('errors:leadScheduledByBookingOnly');
        }
        await assertBookingAllowsMove({ repository, status, existing });
        if (isOpen(status) && !isOpen(existing.status)) {
          await assertNoOtherOpenLead({
            contactId: existing.contact_id as number,
            exceptLeadId: existing.id,
            context,
          });
        }
        values.closed_at = closedAtAfter({ status, previous: existing });
        await dateReopenedFollowUp({ repository, values, existing });
      }
      if (
        'owner_membership_id' in values &&
        values.owner_membership_id !== existing.owner_membership_id
      ) {
        values.held_until = values.owner_membership_id === null ? null : await holdEnd(context);
      }
    },
    prepareRestore: async (deleted, context) => {
      const contact = await contactsRepository.findById(deleted.contact_id as number);
      if (!contact) {
        throw new ConflictError('errors:leadContactRemoved').withReason('record_restore_conflict');
      }
      if (isOpen(deleted.status))
        await assertNoOtherOpenLead({
          contactId: deleted.contact_id as number,
          exceptLeadId: deleted.id,
          context,
        });
    },
    afterWrite: async (row, change, context) => {
      if (change.kind === 'delete') return;
      if (change.kind === 'create' || change.kind === 'update') {
        const previous = change.before ? teamBeforeUpdate.get(change.before) : [];
        if (previous) await assertNewTeamMembersCanJoin({ repository, row, previous, context });
      }
      // The claim settles its own team (claimLeadForCaller); a team action changes no owner.
      if (change.kind === 'transition' && change.action !== 'release') return;
      const written = { repository, row, before: change.before, context };
      if (change.kind === 'restore') await settleTeam(written);
      else await followLeadOwner(written);
      const statusSet =
        change.kind === 'create' ||
        change.kind === 'restore' ||
        row.status !== change.before?.status;
      if (statusSet) await followBookings({ repository, row, context });
    },
    decorate: (outputs, context) => decorateLeads({ outputs, context }),
    holdBeforeAction: async ({ organizationId, action, userId }) => {
      // A claim holds the caller's membership before the lead, as a leave takes them (claimLeadForCaller).
      if (action !== 'claim') return;
      await findMembershipIdOfUser({ organizationId, userId, forShare: true });
    },
    actions: {
      claim: createClaimLead(repository),
      release: releaseLead,
      add_involved_member: createAddInvolvedMember(repository),
      remove_involved_member: createRemoveInvolvedMember(repository),
    },
  };
}
