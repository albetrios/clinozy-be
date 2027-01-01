import { buildDomainEvent, eventBus } from '@/core/events/event-bus.js';
import { withSavepoint } from '@/infrastructure/database/transaction.js';
import { toSupportedLanguage } from '@/shared/constants/i18n.constants.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { serverNow } from '@/shared/utils/infrastructure/server-clock.util.js';
import { TASK_EVENT, type TaskReleasedPayload } from './events/tasks.events.js';
import { type TaskRelease, TasksRepository } from './tasks.repository.js';

/** Whose access changed: members named, or every member holding a role. */
export type TaskAccessChange = { membershipIds: readonly number[] } | { roleId: number };

/**
 * Iteration 21 (QA #171): after a change that may take away what a member sees — a role without
 * `task:read`, a pause, a lost branch, a role losing `task:read` or `branch:read` — their open tasks
 * they can no longer open go back to a role queue, and the organization's owner is told.
 *
 * @remarks
 * - **Algorithm:** in the caller's transaction, after the access change is written: hold the
 *   members' rows `FOR UPDATE` ({@link TasksRepository.lockMemberships} — a task given to one of
 *   them at this moment holds the row `FOR SHARE`, so it lands first and is swept, or waits and is
 *   refused); then {@link TasksRepository.releaseUnworkable}, with each member's previous main role
 *   (`previousMainRoleIds`) as the first queue; then one {@link TASK_EVENT} `RELEASED` per member.
 * - **Failure modes:** a query error propagates and rolls the change back; the notice never fails
 *   it (a savepoint, logged).
 * - **Side effects:** updates `app.tasks`, inserts `app.task_owner_changes`; the notify domain
 *   writes the owner's in-app notification.
 * - **Notes:** running it again finds nothing and tells nobody.
 */
export async function releaseLostTaskAccess(options: {
  organizationId: number;
  change: TaskAccessChange;
  previousMainRoleIds?: ReadonlyMap<number, number>;
}): Promise<TaskRelease[]> {
  const repository = new TasksRepository();
  const { organizationId, change } = options;
  const membershipIds = await repository.lockMemberships({ organizationId, ...change });
  if (membershipIds.length === 0) return [];
  const previous = options.previousMainRoleIds ?? new Map<number, number>();
  const roleKeys = await repository.findRoleKeys([...new Set(previous.values())]);
  const previousRoleKeys = new Map<number, string>();
  for (const [membershipId, roleId] of previous) {
    const key = roleKeys.get(roleId);
    if (key !== undefined) previousRoleKeys.set(membershipId, key);
  }
  const released = await repository.releaseUnworkable({
    organizationId,
    membershipIds,
    previousRoleKeys,
  });
  if (released.length > 0) await tellOwner({ repository, organizationId, released });
  return released;
}

/** One `task.released` notice to the organization's owner per member whose tasks moved. */
async function tellOwner(options: {
  repository: TasksRepository;
  organizationId: number;
  released: readonly TaskRelease[];
}): Promise<void> {
  const { repository, organizationId, released } = options;
  try {
    // A savepoint: a failed notice would otherwise abort the change itself.
    await withSavepoint(async () => {
      const target = await repository.findReleaseNoticeTarget({
        organizationId,
        membershipIds: released.map((release) => release.membershipId),
      });
      if (target === null) return;
      const at = serverNow();
      for (const release of released) {
        await eventBus.emit(
          buildDomainEvent({
            type: TASK_EVENT.RELEASED,
            payload: {
              recipient_user_id: target.ownerUserId,
              organization_id: organizationId,
              organization_slug: target.organizationSlug,
              member_name: target.memberNames.get(release.membershipId) ?? '',
              task_count: release.taskCount,
              queues: release.queues,
              dedupe_key: `task-released:${release.membershipId}:${at}`,
              locale: toSupportedLanguage(target.locale),
            } satisfies TaskReleasedPayload,
          }),
        );
      }
    });
  } catch (error) {
    logger.error({ err: error, organizationId }, 'app.task.released.notify_failed');
  }
}
