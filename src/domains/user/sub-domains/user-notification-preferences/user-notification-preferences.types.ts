/**
 * API response shape of one notification switch: what happens for a type on a channel.
 *
 * @remarks
 * `is_enabled` is what is really sent in the open organization, `is_saved` whether the person chose
 * it, `is_locked` whether a choice could change it (always sent, or forced or muted by the
 * organization).
 *
 * Preferences are addressed by `(notification_type, channel)`; the PUT endpoint replaces
 * the complete set, so no client needs a stable row id. sec-T finding #17 dropped the
 * internal bigserial `id` from this shape.
 */
export interface NotificationPreferenceOutput {
  notification_type: string;
  channel: string;
  is_enabled: boolean;
  is_saved: boolean;
  is_locked: boolean;
}

/**
 * Notify's reading of the switches, late-wired by the composition root: this domain owns the stored
 * choices, notify the rule that turns them into what is sent.
 */
export interface NotificationSwitchesPort {
  describeSwitches(options: {
    organizationPublicId: string | undefined;
    choices: readonly { notification_type: string; channel: string; is_enabled: boolean }[];
  }): Promise<NotificationPreferenceOutput[]>;
}
