import type { SupportedLanguage } from '@/shared/constants/i18n.constants.js';

/** Domain event codes the tasks emit; the notify domain tells the people they name. */
export const TASK_EVENT = {
  RELEASED: 'app.task.released',
} as const;

/**
 * Payload of {@link TASK_EVENT} `RELEASED` (iteration 21, QA #171): a member lost access to their
 * open tasks — a role without tasks, a pause, a lost branch — and the tasks went back to a queue.
 * One per member per change; the organization's owner is told.
 */
export interface TaskReleasedPayload {
  /** Internal user id of the organization's owner. */
  recipient_user_id: number;
  /** Internal id of the organization (the notification's `organization_id`). */
  organization_id: number;
  /** The organization's slug, for the notification's link; `null` when it has none. */
  organization_slug: string | null;
  /** The member whose tasks moved, by name. */
  member_name: string;
  /** How many open tasks moved. */
  task_count: number;
  /** The role queues they went to (`front_desk`, …). */
  queues: string[];
  /** The notification's once key — the member and the moment. */
  dedupe_key: string;
  /** The organization's default language, which the notification is written in. */
  locale: SupportedLanguage;
}
