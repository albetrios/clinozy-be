import i18next from 'i18next';
import { eventBus, runEnqueueAfterCommit, type DomainEvent } from '@/core/events/event-bus.js';
import {
  LEAD_EVENT,
  type LeadAssignedPayload,
} from '@/domains/app/sub-domains/leads/events/leads.events.js';
import { invalidateCachedUnreadNotificationCounts } from '@/domains/notify/sub-domains/notification/notification-unread-count.cache.js';
import { buildNotificationActionUrl } from '@/domains/notify/sub-domains/notification/notification-action-url.util.js';
import { createAndDispatchNotification } from '@/domains/notify/sub-domains/notification/notification-dispatch.service.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';

/**
 * A `lead.assigned` notification, in the app only, to the member a lead was given to; it names the
 * person and opens the lead.
 *
 * @remarks Runs inside the lead write's `withAppDatabaseContext` (the event is awaited there), so
 * the insert satisfies the notification write-RLS and rolls back with the write. Any error is
 * logged here: a notification never fails the assignment.
 */
async function onLeadAssignedEvent(event: DomainEvent): Promise<void> {
  const payload = event.payload as LeadAssignedPayload;
  const plainText = { lng: payload.locale, interpolation: { escapeValue: false } };
  try {
    const dispatched = await createAndDispatchNotification({
      input: {
        recipientUserIds: [payload.recipient_user_id],
        organization_id: payload.organization_id,
        type: 'lead.assigned',
        title: i18next.t('common:notifications.leadAssignedTitle', plainText),
        message: i18next.t('common:notifications.leadAssignedMessage', {
          ...plainText,
          personName: payload.person_name,
          leadNumber: payload.lead_number,
        }),
        action_url: buildNotificationActionUrl({
          slug: payload.organization_slug,
          page: `/leads/${payload.lead_public_id}`,
        }),
        channels: ['in_app'],
        locale: payload.locale,
        dedupe_key: `${payload.lead_public_id}:${payload.assigned_at}`,
      },
    });
    await runEnqueueAfterCommit(async () => {
      await invalidateCachedUnreadNotificationCounts(dispatched.inAppUserPublicIds);
    });
  } catch (error) {
    logger.error({ err: error, eventType: event.type }, 'notify.lead.dispatch.failed');
  }
}

let leadHandlersRegistered = false;

/** Idempotent registrar of the in-process listener for {@link LEAD_EVENT}. */
export function registerLeadNotificationHandlers(): void {
  if (leadHandlersRegistered) return;
  leadHandlersRegistered = true;
  eventBus.on({ eventType: LEAD_EVENT.ASSIGNED, handler: onLeadAssignedEvent });
}
