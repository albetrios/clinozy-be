import { UnauthorizedError } from '@/shared/errors/index.js';
import {
  PRINCIPAL_SCOPE,
  withAppDatabaseContext,
  type UserPrincipalDatabaseScope,
} from '@/infrastructure/database/contexts/database-context.js';
import { PAGINATION } from '@/shared/constants/pagination.constants.js';
import { omitUndefined } from '@/shared/utils/validation/omit-undefined.util.js';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from '@/shared/constants/notification.constants.js';
import { decideNotificationChannel } from './notification-decision.util.js';
import type { NotificationRepository } from './notification.repository.js';
import type { UserService } from '@/domains/user/user.service.js';
import {
  getCachedUnreadNotificationCount,
  invalidateCachedUnreadNotificationCount,
  setCachedUnreadNotificationCount,
} from './notification-unread-count.cache.js';

/**
 * Options forwarded from controllers/event handlers into {@link NotificationService.listForUser}.
 *
 * @remarks
 * - **Algorithm:** consumed verbatim by the repository keyset-pagination layer.
 * - **Failure modes:** invalid `after` cursors raise inside the repository.
 * - **Side effects:** none (read-only).
 * - **Notes:** `include_total` is opt-in because the inbox stays keyset-only by default.
 */
export interface NotificationListServiceOptions {
  after?: string;
  limit?: number;
  include_total?: boolean;
}

/**
 * One notification switch as {@link NotificationService.describeSwitches} answers it.
 *
 * @remarks
 * - **Algorithm:** none — a value shape, one per type and channel.
 * - **Failure modes:** none.
 * - **Side effects:** none.
 * - **Notes:** `is_enabled` is what happens, `is_saved` what the person did about it.
 */
export interface NotificationSwitch {
  notification_type: NotificationType;
  channel: NotificationChannel;
  /** Whether it is sent (`WEB_PUSH`: whether the website may show it) in the open organization. */
  is_enabled: boolean;
  /** Whether the person made a choice of their own. */
  is_saved: boolean;
  /** Whether a choice changes nothing: always sent, forced or muted by the organization, or never sent. */
  is_locked: boolean;
}

/**
 * The owning user's in-app notification inbox: list, read state, unread count and delete.
 *
 * @remarks
 * - **Algorithm:** controller-facing methods take the token-minted
 *   {@link UserPrincipalDatabaseScope}, resolve the user public id to an internal id via
 *   {@link UserService}, then run the repository call inside `withAppDatabaseContext` so
 *   Postgres RLS sees the correct identity GUCs; the data-export path
 *   (`listForUserDataExport`, a worker caller) stays on `withAppDatabaseContext (user scope)`.
 *   Creating and dispatching a notification is `createAndDispatchNotification`
 *   (`notification-dispatch.service.ts`).
 * - **Failure modes:** `UnauthorizedError` for unknown user public ids; repository errors
 *   propagate.
 * - **Side effects:** Postgres reads/writes against `notify.notifications` (mark-read,
 *   mark-all-read, delete).
 * - **Notes:** the list, the unread count and mark-all-read answer for the organization the scope has
 *   open, plus the person's notices with none; the single-notice methods and the data export are
 *   keyed by the person alone.
 */
export class NotificationService {
  constructor(
    private readonly repository: NotificationRepository,
    private readonly userService: UserService,
  ) {}

  /**
   * Resolves the caller's internal id from **inside** the caller's database context.
   *
   * @remarks
   * Every method here needs `user.id` to scope its query, and each used to fetch the whole user
   * row through `UserService.findUserRecordByPublicId` BEFORE opening its own context. That opened
   * a second transaction and held a second pooled checkout for a value the request already had the
   * public id for: `GET /notify/notifications/unread-count` spent eight round trips and two
   * checkouts to return one integer. Called inside the context, this joins the transaction that is
   * already open — the same reuse `AuthMeContextService.getContext` documents. The DB pool is what
   * runs out first under load, so halving the checkouts per request is the point.
   */
  private async resolveUserIdInContext(user_public_id: string): Promise<number> {
    const userId = await this.userService.resolveInternalIdByPublicId(user_public_id);
    if (userId === null) throw new UnauthorizedError();
    return userId;
  }

  /**
   * List notifications for a user using keyset pagination. Takes a
   * {@link NotificationListServiceOptions} object so HTTP controllers can pass parsed
   * pagination input forward unchanged.
   */
  async listForUser({
    scope,
    options = {},
  }: {
    scope: UserPrincipalDatabaseScope;
    options?: NotificationListServiceOptions | undefined;
  }) {
    const limit = options.limit ?? PAGINATION.DEFAULT_LIMIT;
    return withAppDatabaseContext({
      scope,
      callback: async () =>
        this.repository.findByUser(
          await this.resolveUserIdInContext(scope.userPublicId),
          omitUndefined({
            after: options.after,
            limit,
            include_total: options.include_total,
          }),
          scope.organizationPublicId ?? null,
        ),
    });
  }

  /**
   * What a person's notification switches show: for every type and channel, whether it is sent in
   * the open organization, whether the person chose, and whether a choice could change it.
   *
   * @remarks
   * - **Algorithm:** the organization's live rules (one read; none without an organization), then
   *   {@link decideNotificationChannel} — the rule the dispatch sends by — per type and channel.
   * - **Failure modes:** none beyond the query.
   * - **Side effects:** none. Runs in the CALLER's database context: the user domain asks it beside
   *   its own read of the stored choices.
   */
  async describeSwitches(options: {
    organizationPublicId: string | undefined;
    choices: readonly { notification_type: string; channel: string; is_enabled: boolean }[];
  }): Promise<NotificationSwitch[]> {
    const rules =
      options.organizationPublicId === undefined
        ? []
        : await this.repository.listAllOrganizationNotificationRules(options.organizationPublicId);
    return NOTIFICATION_TYPES.flatMap((type) =>
      NOTIFICATION_CHANNELS.map((channel) => {
        const isThisSwitch = (row: { notification_type: string; channel: string }) =>
          row.notification_type === type && row.channel === channel;
        const choice = options.choices.find(isThisSwitch);
        const decision = decideNotificationChannel({
          type,
          channel,
          choice: choice?.is_enabled,
          rule: rules.find(isThisSwitch),
        });
        return {
          notification_type: type,
          channel,
          is_enabled: decision.isEnabled,
          is_saved: choice !== undefined,
          is_locked: decision.isLocked,
        };
      }),
    );
  }

  /** Lists notification metadata for a GDPR data-export bundle (capped by caller). */
  async listForUserDataExport(options: { userPublicId: string; limit: number }) {
    return withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ userPublicId: options.userPublicId }),
      callback: async () =>
        this.repository.listForUserDataExport(
          await this.resolveUserIdInContext(options.userPublicId),
          options.limit,
        ),
    });
  }

  async get({ public_id, scope }: { public_id: string; scope: UserPrincipalDatabaseScope }) {
    return withAppDatabaseContext({
      scope,
      callback: async () =>
        this.repository.findByPublicIdForUser(
          public_id,
          await this.resolveUserIdInContext(scope.userPublicId),
        ),
    });
  }

  async markRead({ public_id, scope }: { public_id: string; scope: UserPrincipalDatabaseScope }) {
    const result = await withAppDatabaseContext({
      scope,
      callback: async () =>
        this.repository.markRead(public_id, await this.resolveUserIdInContext(scope.userPublicId)),
    });
    // After the commit: invalidating first would let a concurrent read repopulate the pre-write
    // count, which is the race the tombstone exists to close.
    await invalidateCachedUnreadNotificationCount(scope.userPublicId);
    return result;
  }

  async markAllRead(scope: UserPrincipalDatabaseScope) {
    const result = await withAppDatabaseContext({
      scope,
      callback: async () =>
        this.repository.markAllReadForUser(
          await this.resolveUserIdInContext(scope.userPublicId),
          scope.organizationPublicId ?? null,
        ),
    });
    await invalidateCachedUnreadNotificationCount(scope.userPublicId);
    return result;
  }

  /**
   * The unread badge — polled by every open tab, and the reason this cache exists.
   *
   * @remarks
   * - **Algorithm:** Redis first; on a miss, count in Postgres and populate. The cache is read
   *   only here, after the route's `authenticate` has produced the scope, because Redis sits
   *   outside RLS — reading it earlier would hand one user another's count.
   * - **Failure modes:** a Redis outage reads as a miss and the count comes from Postgres.
   * - **Side effects:** one Redis read, and a write on a miss.
   * - **Notes:** a hit skips the whole database round trip, which for this route was the entire
   *   request: a transaction, a `set_config`, an id resolve and a `COUNT`, to return one integer.
   */
  async getUnreadCount(scope: UserPrincipalDatabaseScope) {
    const organizationPublicId = scope.organizationPublicId ?? null;
    const cached = await getCachedUnreadNotificationCount({
      userPublicId: scope.userPublicId,
      organizationPublicId,
    });
    if (cached !== null) return cached;

    const count = await withAppDatabaseContext({
      scope,
      callback: async () =>
        this.repository.countUnreadForUser(
          await this.resolveUserIdInContext(scope.userPublicId),
          organizationPublicId,
        ),
    });
    await setCachedUnreadNotificationCount({
      userPublicId: scope.userPublicId,
      organizationPublicId,
      count,
    });
    return count;
  }

  async deleteNotification({
    public_id,
    scope,
  }: {
    public_id: string;
    scope: UserPrincipalDatabaseScope;
  }) {
    const result = await withAppDatabaseContext({
      scope,
      callback: async () =>
        this.repository.deleteByPublicIdForUser(
          public_id,
          await this.resolveUserIdInContext(scope.userPublicId),
        ),
    });
    // Only when a row actually went. A miss here is a 404, and tombstoning on one would let a
    // caller cold-start their own cache at will by deleting ids that do not exist. Deleting an
    // already-READ notification does not change the count either, but the row's read state is not
    // in hand at this point and that redundant invalidation costs one Postgres count at worst.
    if (result) await invalidateCachedUnreadNotificationCount(scope.userPublicId);
    return result;
  }
}
