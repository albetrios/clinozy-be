import {
  isAlwaysSentNotificationType,
  NOTIFICATION_CHANNEL_DEFAULTS,
  type NotificationChannel,
  type NotificationType,
} from '@/shared/constants/notification.constants.js';

/** The part of an organization's rule the decision reads; `is_muted` is a mute that is live now. */
export interface NotificationChannelRule {
  default_enabled: boolean;
  is_mandatory: boolean;
  is_muted: boolean;
}

/** Whether a notification goes out on a channel, and whether the person's choice could change it. */
export interface NotificationChannelDecision {
  isEnabled: boolean;
  isLocked: boolean;
}

/**
 * The one rule for "does this person get this type on this channel": the dispatch sends by it and
 * the settings switches show it, so a switch never says one thing while the other happens (lane ten,
 * bug 41).
 *
 * In this order: a text message is never sent; the organization's live mute silences the channel; an
 * always-sent type (`security.alert`, `system.*`) or a mandatory rule sends it; then the person's own
 * choice, the rule's default, the channel's default. A desktop message (`WEB_PUSH`) is shown by the
 * person's browser with the person's permission, so nothing forces it on — only a mute locks it.
 */
export function decideNotificationChannel({
  type,
  channel,
  choice,
  rule,
}: {
  type: NotificationType;
  channel: NotificationChannel;
  /** The person's stored choice, or `undefined` when they never chose. */
  choice: boolean | undefined;
  rule: NotificationChannelRule | undefined;
}): NotificationChannelDecision {
  if (channel === 'SMS' || rule?.is_muted) return { isEnabled: false, isLocked: true };
  const isForced = isAlwaysSentNotificationType(type) || rule?.is_mandatory === true;
  if (isForced && channel !== 'WEB_PUSH') return { isEnabled: true, isLocked: true };
  return {
    isEnabled: choice ?? rule?.default_enabled ?? NOTIFICATION_CHANNEL_DEFAULTS[channel],
    isLocked: false,
  };
}
