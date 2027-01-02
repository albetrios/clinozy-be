import { buildDomainEvent, eventBus } from '@/core/events/event-bus.js';
import { withSavepoint } from '@/infrastructure/database/transaction.js';
import { toSupportedLanguage } from '@/shared/constants/i18n.constants.js';
import { ConflictError } from '@/shared/errors/index.js';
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
 *   members' rows `FOR NO KEY UPDATE` in id order ({@link TasksRepository.lockMemberships} — a
 *   task given to one of them at this moment holds the row `FOR SHARE`, so it lands first and is
 *   swept, or waits and is refused); then {@link TasksRepository.releaseUnworkable}, with each
 *   member's previous main role (`previousMainRoleIds`) as the first queue; then one
 *   {@link TASK_EVENT} `RELEASED` per member ({@link tellTaskReleases}). `FOR NO KEY UPDATE`, not
 *   `FOR UPDATE` (S1d): an insert that only references a member (its foreign key's
 *   `FOR KEY SHARE`) never waits for the hold, so it closes no circle with rows it already holds.
 * - **Lock order:** the members (`FOR NO KEY UPDATE`, id order) → a branch-team save's team lock
 *   and branch row (`holdAfterMembers`, `holdBranchTeamForSave`) → `branch_members` → tasks. A
 *   member's own edit writes their row first, then every team of the organization and the branch
 *   rows, then `branch_members`; a branch-team replace holds its members first
 *   ({@link holdMembersBeforeAccessChange}); the tasks are taken `SKIP LOCKED`, never waited for
 *   (see {@link TasksRepository.releaseUnworkable} for why nothing is lost).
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
  await tellTaskReleases({ organizationId, released });
  return released;
}

/** How many times a team hold starts again before the save gives up with a 409. */
const TEAM_HOLD_ATTEMPTS = 5;

/** A team hold's signal that the team grew under it: roll its locks back and start again. */
class TeamGrewWhileHeld extends Error {}

/**
 * Holds the rows of a branch's team — the members on it now and the ones it is about to have —
 * `FOR NO KEY UPDATE` before its `branch_members` rows are written (iteration 21): the order a
 * member's own edit takes the two in (their row, then their branches), so the two never wait for
 * each other.
 * Answers the team as it stands under the lock — the members a replace may drop.
 *
 * @remarks
 * - **Algorithm:** in a savepoint, read the team (`readTeam`), hold it and the new members in ONE
 *   id-ordered statement, take the caller's next locks (`holdAfterMembers` — a branch-team save's
 *   team lock and branch row, `holdBranchTeamForSave`), read it again. Nobody new: done.
 *   Someone added meanwhile: the savepoint is rolled back — every lock it took goes with it — and
 *   the hold starts again with them in the set, so every attempt takes its locks in order from
 *   nothing held: never a lower member id after a higher one, never a member after the later locks.
 * - **Failure modes:** `ConflictError('errors:conflict')` (409, retryable) only when the team
 *   changed under the hold {@link TEAM_HOLD_ATTEMPTS} times in a row; a query error propagates.
 * - **Side effects:** the rows stay held until the caller's transaction ends.
 */
export async function holdMembersBeforeAccessChange(options: {
  organizationId: number;
  membershipIds: readonly number[];
  readTeam: () => Promise<number[]>;
  /** Locks taken after the members and before the team is read again (none when absent). */
  holdAfterMembers?: () => Promise<void>;
}): Promise<number[]> {
  const repository = new TasksRepository();
  const wanted = new Set(options.membershipIds);
  for (let attempt = 0; attempt < TEAM_HOLD_ATTEMPTS; attempt += 1) {
    try {
      return await withSavepoint(async () => {
        for (const id of await options.readTeam()) wanted.add(id);
        await repository.lockMemberships({
          organizationId: options.organizationId,
          membershipIds: [...wanted],
        });
        await options.holdAfterMembers?.();
        const team = await options.readTeam();
        const added = team.filter((id) => !wanted.has(id));
        if (added.length === 0) return team;
        for (const id of added) wanted.add(id);
        throw new TeamGrewWhileHeld();
      });
    } catch (error) {
      if (!(error instanceof TeamGrewWhileHeld)) throw error;
    }
  }
  throw new ConflictError('errors:conflict');
}

/**
 * Iteration 21 (QA #171): one `task.released` notice to the organization's owner per member whose
 * tasks moved — for a change, a rules run's heal or a restore. Releases of one member are merged
 * first, so a run that heals in several steps tells once per member.
 *
 * @remarks
 * - **Failure modes:** never fails the caller: the notice runs in a savepoint and an error is
 *   logged (`app.task.released.notify_failed`).
 * - **Side effects:** emits {@link TASK_EVENT} `RELEASED`; the notify domain writes the in-app
 *   notification. Nothing released, nothing told — a second run tells nobody.
 */
export async function tellTaskReleases(options: {
  organizationId: number;
  released: readonly TaskRelease[];
}): Promise<void> {
  const { organizationId } = options;
  const released = mergeReleases(options.released);
  if (released.length === 0) return;
  const repository = new TasksRepository();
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

/** The releases of one member added up: their task count, and each queue once. */
function mergeReleases(released: readonly TaskRelease[]): TaskRelease[] {
  const byMember = new Map<number, TaskRelease>();
  for (const release of released) {
    const known = byMember.get(release.membershipId);
    byMember.set(
      release.membershipId,
      known === undefined
        ? { ...release, queues: [...release.queues] }
        : {
            membershipId: release.membershipId,
            taskCount: known.taskCount + release.taskCount,
            queues: [...new Set([...known.queues, ...release.queues])],
          },
    );
  }
  return [...byMember.values()];
}
