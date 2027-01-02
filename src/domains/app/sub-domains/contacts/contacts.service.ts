import type { OrganizationService } from '@/domains/tenancy/sub-domains/organization/organization.service.js';
import { BaseRecordService } from '@/domains/app/base-record.service.js';
import type { BaseRecordListResult } from '@/domains/app/base-record.types.js';
import { withAppDatabaseContext } from '@/infrastructure/database/contexts/database-context.js';
import { CONTACT_MEMBERS_LINK } from './contact-members/contact-members.repository.js';
import {
  CONTACT_PHONES_CHILD,
  type ContactOpenableFilter,
  type ContactOpenLeadFilter,
  type ContactsRepository,
} from './contacts.repository.js';
import {
  assertContactValues,
  createContactsRules,
  readContactRecordAccessOnce,
} from './contacts.rules.js';
import { contacts } from './contacts.schema.js';
import { serializeContact } from './contacts.serializer.js';
import type { ContactOutput } from './contacts.types.js';
import {
  validateCreateContact,
  validateListContactsQuery,
  validateUpdateContact,
} from './contacts.validator.js';

/**
 * Contacts of the active organization (launch ROUTE #129 — routes-final 4.A): one person shared by
 * their leads, activity, patient file and appointments — list and find, read, add, change
 * ("applies everywhere"), soft-delete with a reason, restore, and the hover card.
 *
 * @remarks
 * - **Algorithm:** the shared {@link BaseRecordService} with this table's parsing, references,
 *   rules and serializer; every call runs in the caller's organization context. `phones` is the
 *   `app.contact_phones` child list (a sent set replaces the whole set); `member_membership_ids`
 *   reads the `app.contact_members` link, written by `PUT /contacts/{contact_id}/members` (4.B).
 *   Not branch-scoped (CT6). `is_openable` (#170) becomes the caller's own
 *   {@link ContactOpenableFilter} — their `patient:read`, `lead:read` and branches — before the list
 *   runs, so the search lists only the people the caller can open and pages them best match first;
 *   `has_open_lead` counts only the open leads in the caller's branches (all with `branch:read`).
 * - **Failure modes:** `NotFoundError('Contact')`; `ValidationError` for a bad body or query, a
 *   household or referrer that is no live contact here, a future birth date or a referrer without
 *   `referral_source = patient` (CT13); `ConflictError` for a number on another household
 *   (`contact_phone_exists`, CT3), a stale save or a restore of a live contact.
 */
export class ContactsService extends BaseRecordService<ContactOutput> {
  constructor(organizationService: OrganizationService, repository: ContactsRepository) {
    super(organizationService, {
      label: 'Contact',
      repository,
      parseCreate: validateCreateContact,
      parseUpdate: validateUpdateContact,
      parseList: validateListContactsQuery,
      serialize: serializeContact,
      references: [
        { field: 'household_contact_id', table: contacts, label: 'contact' },
        { field: 'referred_by_contact_id', table: contacts, label: 'contact' },
      ],
      referenceLists: [
        { field: 'member_membership_ids', link: CONTACT_MEMBERS_LINK, label: 'team member' },
      ],
      childLists: [{ ...CONTACT_PHONES_CHILD, field: 'phones' }],
      conflicts: {
        excl_contact_phones_phone_household: {
          key: 'errors:contactPhoneInAnotherHousehold',
          reason: 'contact_phone_exists',
        },
      },
      checkValues: assertContactValues,
      ...createContactsRules(repository),
    });
  }

  /**
   * One page of contacts; `is_openable` and `has_open_lead` (#170) are answered from the caller's
   * access, never the client's.
   *
   * @remarks
   * - **Algorithm:** parses the query (a bad one is refused first); with `is_openable` or
   *   `has_open_lead` set, reads the caller's access (`contactRecordAccess`) once, in the
   *   organization's context, under a `can` made for this request
   *   ({@link readContactRecordAccessOnce}) — the page's decoration then reuses it instead of asking
   *   the rights again — and hands it to the repository's filters: `is_openable` as a
   *   {@link ContactOpenableFilter}, `has_open_lead` as a {@link ContactOpenLeadFilter} in the
   *   caller's branches (all with `branch:read`, D9); then the shared list (sort, paging, `has_more`).
   * - **Failure modes:** `ValidationError` for a bad query.
   */
  override async list(
    input: Parameters<BaseRecordService<ContactOutput>['list']>[0],
  ): Promise<BaseRecordListResult<ContactOutput>> {
    const derived = validateListContactsQuery(input.query).derived;
    const openable = derived?.is_openable;
    const hasOpenLead = derived?.has_open_lead;
    if (typeof openable !== 'boolean' && typeof hasOpenLead !== 'boolean') return super.list(input);
    const options = input.options ?? {};
    const visibility = options.visibility ?? { allBranches: true };
    const callerCan = visibility.can ?? (async () => true);
    // This request's own `can`: the access kept under it is reused by the page's decoration only
    const requestVisibility = { ...visibility, can: (code: string) => callerCan(code) };
    const access = await withAppDatabaseContext({
      scope: input.scope,
      callback: async () =>
        readContactRecordAccessOnce(
          this.writeContext({
            scope: input.scope,
            organizationId: await this.organizationId(input.scope),
            userId: await this.userId(options.actingUserPublicId),
            visibility: requestVisibility,
          }),
        ),
    });
    const filters: Record<string, ContactOpenableFilter | ContactOpenLeadFilter> = {};
    if (typeof openable === 'boolean') {
      filters.is_openable = {
        openable,
        patients: access.patients,
        leads: access.leads,
        branchIds: access.branchIds,
      };
    }
    if (typeof hasOpenLead === 'boolean') {
      filters.has_open_lead = { hasOpenLead, branchIds: access.branchIds };
    }
    return super.list({
      ...input,
      options: {
        ...options,
        visibility: requestVisibility,
        derived: { ...options.derived, ...filters },
      },
    });
  }
}
