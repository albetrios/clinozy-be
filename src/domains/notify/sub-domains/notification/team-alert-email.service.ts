import i18next from 'i18next';
import {
  MAINTENANCE_SCOPE,
  withMaintenanceDatabaseContext,
} from '@/infrastructure/database/contexts/database-context.js';
import { buildMailCategoryTag, isMailConfigured } from '@/infrastructure/mail/mail.service.js';
import { dispatchOutboxEmail, recordOutboxEmail } from '@/infrastructure/mail/queues/mail.queue.js';
import { listGlobalAdminEmails } from '@/shared/utils/auth/global-admin-role.util.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { buildNotificationEmailHtml } from './workers/notification-email-content.js';

/**
 * One alert for the platform's operators (`GLOBAL_ADMIN_EMAILS`), as {@link sendTeamAlertEmail}
 * takes it.
 *
 * @remarks
 * - **Algorithm:** `key` names the copy pair `common:teamAlerts.<key>Subject` / `…Message`, filled
 *   with `values`; `dedupeKey` keeps one email per alert and address.
 * - **Failure modes:** none — a value shape.
 * - **Side effects:** none.
 * - **Notes:** English only — the operators' language.
 */
export interface TeamAlertEmailInput {
  key: string;
  values: Readonly<Record<string, string | number>>;
  dedupeKey: string;
}

/**
 * Emails the platform's operators: one email per address of `GLOBAL_ADMIN_EMAILS`, through the mail
 * outbox, once per `dedupeKey`.
 *
 * @remarks
 * - **Algorithm:** the addresses; per address one outbox row (`team-alert:<dedupeKey>:<address>`)
 *   in the system-table context (no tenant — the alert is about no organization or many), then its
 *   send on the bulk lane.
 * - **Failure modes:** no address or no mail configuration → logged, `0`; an outbox write fails →
 *   propagates (the caller logs it); a lost send is re-enqueued by the outbox sweeper.
 * - **Side effects:** `auth.mail_outbox` rows; mail jobs.
 * - **Notes:** returns how many addresses were emailed.
 */
export async function sendTeamAlertEmail(input: TeamAlertEmailInput): Promise<number> {
  const addresses = listGlobalAdminEmails();
  if (addresses.length === 0 || !isMailConfigured()) {
    logger.warn(
      { alert: input.key, recipientCount: addresses.length },
      'notify.team_alert.skipped',
    );
    return 0;
  }
  // The copy is plain text here: `buildNotificationEmailHtml` escapes what goes into the HTML.
  const plainText = { lng: 'en', interpolation: { escapeValue: false }, ...input.values };
  const { subject, html } = buildNotificationEmailHtml({
    title: i18next.t(`common:teamAlerts.${input.key}Subject`, plainText),
    message: i18next.t(`common:teamAlerts.${input.key}Message`, plainText),
    actionUrl: null,
    locale: 'en',
  });
  for (const address of addresses) {
    const mailOutboxToken = await withMaintenanceDatabaseContext({
      scope: MAINTENANCE_SCOPE.SYSTEM_TABLE_WORKER,
      callback: () =>
        recordOutboxEmail({
          to: address,
          subject,
          html,
          tags: [buildMailCategoryTag(`team-alert-${input.key}`)],
          dedupeKey: `team-alert:${input.dedupeKey}:${address}`,
        }),
    });
    await dispatchOutboxEmail({ mailOutboxToken, options: { lane: 'bulk' } });
  }
  logger.info({ alert: input.key, recipientCount: addresses.length }, 'notify.team_alert.sent');
  return addresses.length;
}
