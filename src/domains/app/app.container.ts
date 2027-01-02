import type { OrganizationPrincipalDatabaseScope } from '@/infrastructure/database/contexts/database-context.js';
import type { FastifyInstance } from 'fastify';
import type { OrganizationService } from '@/domains/tenancy/sub-domains/organization/organization.service.js';
import type { MembershipService } from '@/domains/tenancy/sub-domains/membership/membership.service.js';
import type { MemberRoleService } from '@/domains/tenancy/sub-domains/member-roles/member-role.service.js';
import type { OrganizationSettingsService } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.service.js';
import { ValidationError } from '@/shared/errors/index.js';
import type {
  BaseRecordConfirmedUpload,
  BaseRecordFileLink,
  BaseRecordUploadBinding,
  BaseRecordUploadOwner,
  BaseRecordPorts,
} from './base-record.types.js';
import { BranchesRepository } from './sub-domains/branches/branches.repository.js';
import { BranchesService } from './sub-domains/branches/branches.service.js';
import { OnboardingSetupService } from './sub-domains/onboarding-setup/onboarding-setup.service.js';
import { OfferingsRepository } from './sub-domains/offerings/offerings.repository.js';
import { AppointmentsRepository } from './sub-domains/appointments/appointments.repository.js';
import { BranchMembersRepository } from './sub-domains/branches/branch-members/branch-members.repository.js';
import { BranchMembersService } from './sub-domains/branches/branch-members/branch-members.service.js';
import { type AppRecordServices, createAppRecordServices } from './app-records.container.js';
import type { AppPlanAccessPort } from './app-plan-access.js';
import { MembershipPreferencesRepository } from './sub-domains/memberships/membership-preferences/membership-preferences.repository.js';
import { MembershipPreferencesService } from './sub-domains/memberships/membership-preferences/membership-preferences.service.js';
import { MembershipSavedViewsRepository } from './sub-domains/memberships/membership-saved-views/membership-saved-views.repository.js';
import { MembershipSavedViewsService } from './sub-domains/memberships/membership-saved-views/membership-saved-views.service.js';
import { TaskRuleSettingsRepository } from './sub-domains/tasks/task-rule-settings/task-rule-settings.repository.js';
import { TaskRuleSettingsService } from './sub-domains/tasks/task-rule-settings/task-rule-settings.service.js';
import { PatientIdeasRepository } from './sub-domains/patients/patient-ideas/patient-ideas.repository.js';
import { PatientIdeasService } from './sub-domains/patients/patient-ideas/patient-ideas.service.js';
import { AppMembershipsService } from './sub-domains/memberships/memberships.service.js';
import { ContactsRepository } from './sub-domains/contacts/contacts.repository.js';
import { ContactMembersRepository } from './sub-domains/contacts/contact-members/contact-members.repository.js';
import { ContactMembersService } from './sub-domains/contacts/contact-members/contact-members.service.js';
import {
  type AppMembershipLeaveStep,
  createAppMembershipLeaveStep,
} from './app-membership-leave.js';

/** The app domain's services (the app's own records), decorated on Fastify as `appDomain`. */
export type AppContainer = {
  branchesService: BranchesService;
  /** The clinic setup's status, answers and going live (feat-clinic-setup). */
  onboardingSetupService: OnboardingSetupService;
  branchMembersService: BranchMembersService;
  membershipPreferencesService: MembershipPreferencesService;
  membershipSavedViewsService: MembershipSavedViewsService;
  taskRuleSettingsService: TaskRuleSettingsService;
  patientIdeasService: PatientIdeasService;
  appMembershipsService: AppMembershipsService;
  contactMembersService: ContactMembersService;
  /** The app's part of the membership leave step (launch K4), wired into tenancy. */
  membershipLeaveStep: AppMembershipLeaveStep;
  /** The ports every app record rule calls outside the app (one object, shared by every service). */
  ports: BaseRecordPorts;
  /** Billing's plan access check behind the write guard on every app route (owner decision D3). */
  planAccess: AppPlanAccessPort;
} & AppRecordServices;

/** Builds the app domain container from its repositories and the tenancy services it reads. */
export function createAppContainer({
  organizationService,
  membershipService,
  organizationSettingsService,
  memberRoleService,
  planAccess,
}: {
  organizationService: OrganizationService;
  membershipService: MembershipService;
  organizationSettingsService: OrganizationSettingsService;
  memberRoleService: MemberRoleService;
  /** Billing's `SubscriptionService` (read-only mode for unpaid clinics, D3). */
  planAccess: AppPlanAccessPort;
}): AppContainer {
  const branchesRepository = new BranchesRepository();
  const branchMembersRepository = new BranchMembersRepository();
  const appointmentsRepository = new AppointmentsRepository();
  const membershipPreferencesRepository = new MembershipPreferencesRepository();
  const records = createAppRecordServices(organizationService);
  const branchesService = new BranchesService(
    organizationService,
    membershipService,
    branchesRepository,
    branchMembersRepository,
    appointmentsRepository,
    membershipPreferencesRepository,
  );
  // What table rules may call outside the app records (BaseRecordPorts) — wired once here.
  const ports: BaseRecordPorts = {
    organizationSettings: async (scope) => {
      const settings = await organizationSettingsService.get(scope);
      const timezone = await organizationService.requireOrganizationTimeZone(
        scope.organizationPublicId,
      );
      return {
        default_day_float: settings.default_day_float,
        lead_hold_days: settings.lead_hold_days,
        reminder_hour: settings.reminder_hour,
        retarget_after_days: settings.retarget_after_days,
        deleted_record_purge_days: settings.deleted_record_purge_days,
        timezone,
      };
    },
    memberNotice: async ({ scope, organizationId, membershipId, permissionCode }) => {
      const recipientUserId = await membershipService.findUserIdOfMemberWithPermission({
        organizationId,
        membershipId,
        permissionCode,
      });
      if (recipientUserId === null) return null;
      const { organizationPublicId } = scope;
      const { slug } =
        await organizationService.requireOrganizationByPublicId(organizationPublicId);
      return {
        recipientUserId,
        organizationSlug: slug,
        locale:
          await organizationSettingsService.resolveDefaultLocaleForOrganization(
            organizationPublicId,
          ),
      };
    },
    // Late-wired by the composition root (`wireAppUploads`) — the upload domain registers after app.
    findConfirmedUpload: () => {
      throw new Error('App uploads are not wired (domain-containers.plugin.ts → wireAppUploads)');
    },
    removeImageLocation: () => {
      throw new Error('App uploads are not wired (domain-containers.plugin.ts → wireAppUploads)');
    },
    fileReadUrls: () => {
      throw new Error('App uploads are not wired (domain-containers.plugin.ts → wireAppUploads)');
    },
    bindUploadKeys: () => {
      throw new Error('App uploads are not wired (domain-containers.plugin.ts → wireAppUploads)');
    },
    thumbnailReadUrls: () => {
      throw new Error('App uploads are not wired (domain-containers.plugin.ts → wireAppUploads)');
    },
    // Bug 76: a bill prints its own branch's phone — the branches service, one read per page.
    branchPhones: (options) => branchesService.findPhones(options),
  };
  for (const service of Object.values(records)) service.usePorts(ports);
  return {
    branchesService,
    onboardingSetupService: new OnboardingSetupService(
      organizationService,
      membershipService,
      organizationSettingsService,
      branchesRepository,
      new OfferingsRepository(),
      appointmentsRepository,
    ),
    branchMembersService: new BranchMembersService(
      organizationService,
      membershipService,
      branchesRepository,
      branchMembersRepository,
      appointmentsRepository,
    ),
    membershipPreferencesService: new MembershipPreferencesService(
      organizationService,
      branchesRepository,
      membershipPreferencesRepository,
    ),
    membershipSavedViewsService: new MembershipSavedViewsService(
      organizationService,
      new MembershipSavedViewsRepository(),
    ),
    taskRuleSettingsService: new TaskRuleSettingsService(
      organizationService,
      new TaskRuleSettingsRepository(),
    ),
    patientIdeasService: new PatientIdeasService(organizationService, new PatientIdeasRepository()),
    appMembershipsService: new AppMembershipsService(membershipService, memberRoleService),
    contactMembersService: new ContactMembersService(
      organizationService,
      membershipService,
      new ContactsRepository(),
      new ContactMembersRepository(),
    ),
    membershipLeaveStep: createAppMembershipLeaveStep(),
    ports,
    planAccess,
    ...records,
  };
}

/** What the app's upload port needs of the upload domain. */
export interface AppUploadChecker {
  assertKeyConfirmedForOwner(options: {
    fileKey: string;
    organizationInternalId?: number;
  }): Promise<BaseRecordConfirmedUpload>;
  removeImageLocation(options: {
    scope: OrganizationPrincipalDatabaseScope;
    fileKey: string;
    organizationInternalId: number;
  }): Promise<void>;
  /** Signs the links of the keys bound to the record each names (C-2). */
  createReadUrls(options: {
    organizationInternalId: number;
    bindings: readonly BaseRecordUploadBinding[];
  }): Promise<ReadonlyMap<string, BaseRecordFileLink>>;
  /** Binds the organization's confirmed uploads to a record on its first attach (C-2). */
  bindKeysToRecord(options: {
    organizationInternalId: number;
    fileKeys: readonly string[];
    owner: BaseRecordUploadOwner;
  }): Promise<number>;
  createThumbnailReadUrls(options: {
    organizationPublicId: string;
    thumbnailKeys: readonly string[];
  }): Promise<ReadonlyMap<string, string>>;
}

/**
 * Wires the app's upload ports (`findConfirmedUpload`, `removeImageLocation`, `fileReadUrls`,
 * `thumbnailReadUrls`) to
 * the upload domain — called by the
 * composition root once both containers exist (the upload container registers after the app's).
 *
 * @remarks
 * - **Failure modes:** the port answers null for a key that is missing, unconfirmed or another
 *   organization's (the upload service's `ValidationError`); any other error propagates.
 */
export function wireAppUploads({
  container,
  uploads,
}: {
  container: AppContainer;
  uploads: AppUploadChecker;
}): void {
  container.ports.findConfirmedUpload = async ({ organizationId, fileKey }) => {
    try {
      return await uploads.assertKeyConfirmedForOwner({
        fileKey,
        organizationInternalId: organizationId,
      });
    } catch (error) {
      if (error instanceof ValidationError) return null;
      throw error;
    }
  };
  container.ports.removeImageLocation = ({ scope, organizationId, fileKey }) =>
    uploads.removeImageLocation({ scope, fileKey, organizationInternalId: organizationId });
  container.ports.fileReadUrls = ({ organizationId, bindings }) =>
    uploads.createReadUrls({ organizationInternalId: organizationId, bindings });
  container.ports.bindUploadKeys = ({ organizationId, fileKeys, owner }) =>
    uploads.bindKeysToRecord({ organizationInternalId: organizationId, fileKeys, owner });
  container.ports.thumbnailReadUrls = ({ organizationPublicId, thumbnailKeys }) =>
    uploads.createThumbnailReadUrls({ organizationPublicId, thumbnailKeys });
}

/** Decorates `appDomain` on the Fastify instance (after the tenancy container). */
export function registerAppContainer(application: FastifyInstance): void {
  const { organizationService, membershipService, organizationSettingsService, memberRoleService } =
    application.tenancyDomain;
  application.decorate(
    'appDomain',
    createAppContainer({
      organizationService,
      membershipService,
      organizationSettingsService,
      memberRoleService,
      planAccess: application.billingDomain.subscriptionService,
    }),
  );
}
