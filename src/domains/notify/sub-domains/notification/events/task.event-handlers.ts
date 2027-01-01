import i18next from 'i18next';
import { eventBus, runEnqueueAfterCommit, type DomainEvent } from '@/core/events/event-bus.js';
import {
  TASK_EVENT,
  type TaskReleasedPayload,
} from '@/domains/app/sub-domains/tasks/events/tasks.events.js';
import { invalidateCachedUnreadNotificationCounts } from '@/domains/notify/sub-domains/notification/notification-unread-count.cache.js';
import { buildNotificationActionUrl } from '@/domains/notify/sub-domains/notification/notification-action-url.util.js';
import { createAndDispatchNotification } from '@/domains/notify/sub-domains/notification/notification-dispatch.service.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';

/** A queue key as people read it: `front_desk` → `Front desk`. */
function queueLabel(queue: string): string {
  const words = queue.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A `task.released` notification, in the app only, to the organization's owner (iteration 21, QA
 * #171): a member's open tasks went back to a role queue because they can no longer open them; it
 * names the member, how many and the queue, and opens the tasks.
 *
 * @remarks Runs inside the change's `withAppDatabaseContext` (the event is awaited there), so the
 * insert satisfies the notification write-RLS and rolls back with the change. Any error is logged
 * here: a notification never fails the change.
 */
async function onTaskReleasedEvent(event: DomainEvent): Promise<void> {
  const payload = event.payload as TaskReleasedPayload;
  const plainText = { lng: payload.locale, interpolation: { escapeValue: false } };
  try {
    const dispatched = await createAndDispatchNotification({
      input: {
        recipientUserIds: [payload.recipient_user_id],
        organization_id: payload.organization_id,
        type: 'task.released',
        title: i18next.t('common:notifications.taskReleasedTitle', plainText),
        message: i18next.t('common:notifications.taskReleasedMessage', {
          ...plainText,
          count: payload.task_count,
          memberName: payload.member_name,
          queue: payload.queues.map(queueLabel).join(', '),
        }),
        action_url: buildNotificationActionUrl({
          slug: payload.organization_slug,
          page: '/tasks',
        }),
        channels: ['in_app'],
        locale: payload.locale,
        dedupe_key: payload.dedupe_key,
      },
    });
    await runEnqueueAfterCommit(async () => {
      await invalidateCachedUnreadNotificationCounts(dispatched.inAppUserPublicIds);
    });
  } catch (error) {
    logger.error({ err: error, eventType: event.type }, 'notify.task.dispatch.failed');
  }
}

let taskHandlersRegistered = false;

/** Idempotent registrar of the in-process listener for {@link TASK_EVENT}. */
export function registerTaskNotificationHandlers(): void {
  if (taskHandlersRegistered) return;
  taskHandlersRegistered = true;
  eventBus.on({ eventType: TASK_EVENT.RELEASED, handler: onTaskReleasedEvent });
}
