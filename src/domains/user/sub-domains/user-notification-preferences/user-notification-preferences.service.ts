import { ConfigurationError, NotFoundError, ValidationError } from '@/shared/errors/index.js';
import type { UserService } from '@/domains/user/user.service.js';
import type {
  PreferenceRow,
  UserNotificationPreferencesRepository,
} from './user-notification-preferences.repository.js';
import { serializeUserNotificationPreferenceList } from './user-notification-preferences.serializer.js';
import type {
  NotificationPreferenceOutput,
  NotificationSwitchesPort,
} from './user-notification-preferences.types.js';
import { validatePutUserNotificationPreferences } from './user-notification-preferences.validator.js';
import {
  withAppDatabaseContext,
  type UserPrincipalDatabaseScope,
} from '@/infrastructure/database/contexts/database-context.js';

/**
 * Read and replace the authenticated user's notification choices per `(type, channel)`; both answer
 * every switch with what is really sent in the open organization, not only the saved choices.
 *
 * @remarks
 * - **Algorithm:** resolve the user via {@link UserService.findUserRecordByPublicId}, then run the
 *   repository call inside `withAppDatabaseContext (user scope)` so RLS scopes the SELECT/DELETE/INSERT to the
 *   owning user. `put` validates first, then cascades by deleting all existing rows for the user
 *   and inserting the supplied list in one repository call.
 * - **Failure modes:** unknown / soft-deleted user → {@link NotFoundError}; invalid body →
 *   {@link ValidationError} from the validator; channel values violating the schema CHECK
 *   constraint surface as a Postgres error.
 * - **Side effects:** writes to `auth.user_notification_preferences`. No event emission —
 *   the notification dispatch reads the recipients' rows before each send
 *   (`auth.resolve_notification_choices_by_user_ids`).
 * - **Notes:** replace-all semantics intentionally deletes preferences not present in the request,
 *   so partial updates require sending the full set. A switch locked in the open organization is the
 *   exception: its stored choice is kept, whatever the body says or leaves out.
 */
export class UserNotificationPreferencesService {
  constructor(
    private readonly userService: UserService,
    private readonly repository: UserNotificationPreferencesRepository,
  ) {}

  private notificationSwitches: NotificationSwitchesPort | null = null;

  /** Late-wires notify's rule for what is sent; see {@link NotificationSwitchesPort}. */
  wireNotificationSwitches(notificationSwitches: NotificationSwitchesPort): void {
    this.notificationSwitches = notificationSwitches;
  }

  /** The switches as they are in the open organization. MUST run inside the caller's context. */
  private async describeSwitches({
    scope,
    choices,
  }: {
    scope: UserPrincipalDatabaseScope;
    choices: readonly { notification_type: string; channel: string; is_enabled: boolean }[];
  }): Promise<NotificationPreferenceOutput[]> {
    if (!this.notificationSwitches) {
      throw new ConfigurationError(
        'UserNotificationPreferencesService needs notify’s switches (domain-containers.plugin).',
      );
    }
    return this.notificationSwitches.describeSwitches({
      organizationPublicId: scope.organizationPublicId ?? undefined,
      choices,
    });
  }

  /**
   * Resolves the owner's internal id. MUST be called inside the caller's database context — it
   * joins that transaction rather than opening a second one just to turn a public id the request
   * already carries into the internal id (see {@link UserService.resolveInternalIdByPublicId}).
   */
  private async requireUserIdInContext(user_public_id: string): Promise<number> {
    const userId = await this.userService.resolveInternalIdByPublicId(user_public_id);
    if (userId === null) throw new NotFoundError('User');
    return userId;
  }

  /**
   * The choices to store for a save: the ones asked for, except that a switch locked in the open
   * organization keeps the stored choice, or stays without one. The person sees what the
   * organization decided there, not their own choice, so neither naming the switch nor leaving it
   * out says anything about it — the choice counts again when the lock goes.
   */
  private async withLockedChoicesKept(options: {
    scope: UserPrincipalDatabaseScope;
    userId: number;
    asked: readonly PreferenceRow[];
  }): Promise<PreferenceRow[]> {
    const stored = await this.repository.listByUserId(options.userId);
    const switches = await this.describeSwitches({ scope: options.scope, choices: stored });
    const keyOf = (row: { notification_type: string; channel: string }) =>
      `${row.notification_type} ${row.channel}`;
    const locked = new Set(switches.filter((one) => one.is_locked).map(keyOf));
    return [
      ...stored.filter((row) => locked.has(keyOf(row))),
      ...options.asked.filter((row) => !locked.has(keyOf(row))),
    ].map(({ notification_type, channel, is_enabled }) => ({
      notification_type,
      channel,
      is_enabled,
    }));
  }

  async get(scope: UserPrincipalDatabaseScope): Promise<NotificationPreferenceOutput[]> {
    const user_public_id = scope.userPublicId;
    const rows = await withAppDatabaseContext({
      scope,
      callback: async () =>
        this.describeSwitches({
          scope,
          choices: await this.repository.listByUserId(
            await this.requireUserIdInContext(user_public_id),
          ),
        }),
    });
    return serializeUserNotificationPreferenceList(rows);
  }

  async put({
    scope,
    body,
  }: {
    scope: UserPrincipalDatabaseScope;
    body: unknown;
  }): Promise<NotificationPreferenceOutput[]> {
    const user_public_id = scope.userPublicId;
    const parsed = validatePutUserNotificationPreferences(body);
    const rows = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const userId = await this.requireUserIdInContext(user_public_id);
        const saved = await this.repository.replaceAll(
          userId,
          await this.withLockedChoicesKept({ scope, userId, asked: parsed.preferences }),
          userId,
        );
        return this.describeSwitches({ scope, choices: saved });
      },
    });
    return serializeUserNotificationPreferenceList(rows);
  }
}
