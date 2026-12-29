`src/domains/notify/sub-domains/notification/`

# Notification

Parent: [notify](../../notify.overview.md)

## Purpose

In-app notification rows: the user-visible feed. `createAndDispatchNotification` checks each recipient's choices, then persists the row and enqueues its channel dispatch; users mark them read or dismiss them via the API. Two cross-domain event handlers create notifications today — `MEMBERSHIP_INVITATION_EVENT.ACCEPTED` and `MEMBERSHIP_INVITATION_EVENT.DECLINED` (`events/membership-invitation.event-handlers.ts`, see Events below).

## Key invariants

- **No insert-time dedupe key**: the `notifications` table has no `source_event_id` column and no `(user, …)` uniqueness, so creating the same logical notification twice yields two rows. Idempotency is enforced **downstream** (dispatch + email), not at insert: the emitter's once key (`data.dedupe_key`, e.g. the invitation's public id) names the email's outbox key, so a replay emails nobody twice.
- **Public ids in the job, never a bigserial**: the dispatch job carries the notification's public id, its organization's (`null` for a notification without one) and its recipient's. The worker reads the row under the organization's scope together with the recipient's (the address sits in the recipient's own `auth.users` row, which the organization's scope alone may not read), or — for a notification without one — under the recipient's (`notifications_owner_select`); no SECURITY DEFINER lookup, no wide maintenance scope. A row that is gone (deleted, erased, lost to a restore) completes the job as skipped.
- **Checked before each send**: the dispatch reads every recipient's stored choices (`auth.user_notification_preferences`, through the SECURITY DEFINER `auth.resolve_notification_choices_by_user_ids`) and the organization's rules for the type (`tenancy.organization_notification_policies`), one query each, and decides each channel the emitter offers in this order: a live mute (`muted_until` in the future) silences it; `security.alert` and `system.*` go out; a mandatory rule sends it; the person's stored choice; the rule's `default_enabled`; else it goes out. That rule is one function, `decideNotificationChannel`: the settings switches (`NotificationService.describeSwitches`, behind `GET /users/me/notification-preferences`) show its answer, so a switch never says one thing while the other happens. In-app on → the inbox row, whose worker job also sends the email when that channel is on. In-app off and email on → no row, only the email, written to the mail outbox in the same transaction and sent in the bulk lane after the commit. Both off → nothing.
- **Links are absolute**: `action_url` is `<FRONTEND_URL>/organization/<slug>/…` (`buildNotificationActionUrl`), because the email keeps only absolute `http(s)` links; a bare path leaves it without a button.
- **Idempotent dispatch enqueue**: the dispatch job's `jobId` is the notification's public id (`ntf_…`), so a recovery/redelivery re-enqueue of the same persisted notification is a BullMQ no-op within the retention window — one notification row never fans out (or emails) twice. Not the bigserial: it restarts at 1 after `TRUNCATE ... RESTART IDENTITY` or a database restore while Redis keeps finished jobs for 7 days, and BullMQ silently drops an add whose job id still exists — a new notification reusing the id would never be dispatched. The email channel's `notification:email-dispatched:` marker is keyed by the public id, and its mail-outbox `dedupe_key` by public ids (`notification:<type>:<dedupe_key>:<user>`), for the same reason.
- **Bounded mark-all-read**: `markAllReadForUser` marks the unread backlog in `NOTIFICATION_MARK_ALL_READ_BATCH_SIZE`-row batches (looping until drained), so a huge backlog cannot become one unbounded, long-held write that stalls concurrent inserts for that user; the returned count is summed from each statement's `RETURNING` (never a separate pre-count).
- **Email outcome is honest**: the worker reports `email:outbox_pending` (not `email:queued`) when the mail-outbox row persisted but its BullMQ enqueue failed — the mail-outbox sweeper re-enqueues it and the `mail_outbox_pending` gauge tracks the depth.
- **Tenant-scoped**: notifications belong to a `(user, organization)` pair. The list, the unread count and mark-all-read answer for the organization the request has open (the signed `org` claim) plus the person's rows with no organization — in the query itself, because the owner policy lets a person read their rows in every organization. The single-notice routes and the data export are keyed by the person alone, on purpose.
- **Read state is monotonic**: `unread → read → dismissed`. Marking a dismissed notification "unread" is not allowed.
- **Best-effort fan-out**: a notification fan-out failure does not roll back the originating transaction (it's a downstream side effect).
- **The unread count is cached, and the error only goes one way**: `GET /notify/notifications/unread-count` is served from Redis (`notify:unread-count:<userPublicId>` → `<organization public id or ->:<count>`, 60 s; a count taken in another organization is a miss) because every open tab polls it. Every write that names a user invalidates after commit — mark-read, mark-all-read, delete, the invitation accepted / declined fan-outs, and the enqueue-rollback delete (the post-commit task carries the recipient's public id). The one writer that cannot name a user — the retention sweep, which deletes by `created_at` — is bounded by the TTL alone, and only ever removes rows — so a stale badge reads **high**, never low. It can show a notification that is gone; it cannot hide one that arrived. Contract: [read-caching](src/PATTERNS.md).

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> unread: notification created
  unread --> read: user opens notification
  read --> dismissed: user dismisses
  unread --> dismissed: user dismisses without reading
  dismissed --> tombstoned: retention sweep after window
  tombstoned --> [*]
```

## Events

- Consumes: `MEMBERSHIP_INVITATION_EVENT.ACCEPTED` — a `membership.invite_accepted` notification (in-app + email) to each organization `membership:create` holder the tenancy accept path resolved.
- Consumes: `MEMBERSHIP_INVITATION_EVENT.DECLINED` — a `membership.invite_declined` notification (in-app only) to the inviter, or to the `membership:create` holders when the inviter is gone.
- Consumes: `LEAD_EVENT.ASSIGNED` — a `lead.assigned` notification (in-app only) to the member someone else gave a lead to; it opens the lead.
- Both handlers (registered by `registerMembershipInvitationNotificationHandlers`) run inside the tenancy write's database context with one dispatch call for all recipients, keyed by the invitation's public id and linking to the clinic's members list. The dispatch writes each recipient in its own savepoint, so one failure neither drops the rest nor fails the accept or decline; the cached unread count of each recipient that got a row is invalidated after commit. Rows are delivered asynchronously by the `notification` BullMQ worker.

## Failure modes

- **Worker crash during fan-out** → BullMQ retries the dispatch job (keyed by the notification's public id), which re-reads the **same** persisted row rather than inserting a new one; the email channel's mail-outbox `dedupeKey` collapses duplicate sends. (The in-app row is created once by the handler, not by the dispatch worker.)
- **Recipient user soft-deleted** → for a notification without an organization the recipient's scope no longer matches (the owner arms require an active user), so the job completes as skipped (`notification.worker.not_found`).
- **Enqueue fails after commit** → the post-commit dispatch deletes the never-dispatched row under its recipient's scope and invalidates their cached unread count.
