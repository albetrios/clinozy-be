`src/domains/app/sub-domains/tasks/`

# Tasks

Parent: [app](../../app.overview.md)

## Purpose

The work queue (routes-final §10, launch ROUTE #138): tasks added by hand, follow-ups set when a
task is resolved, and the tasks the rules open and close by themselves. Tables `app.tasks` and
`app.task_owner_changes`; the rules' switches live in the nested
[task-rule-settings](task-rule-settings/task-rule-settings.overview.md).

## Layout

| File | Role |
| --- | --- |
| `tasks.schema.ts` | `app.tasks` (kind, rule key, owner or role queue, the person, one record link, the generated `source_key`, the one-open-task-per-rule-per-record index) and `app.task_owner_changes` (append-only), RLS |
| `tasks.constants.ts` | kinds, the 15 rules, the role queues, statuses, outcomes and the ones each rule offers (`TASK_RULE_OUTCOMES`), tabs, scopes |
| `tasks.{dto,validator,serializer,types}.ts` | request shapes, parsing (the tab → status, the type filter, the rules-on filter), the response (the person's summary, owner changes, `can_clinozy_handle`, `next_task_id`, `failed_message_id`) |
| `tasks.repository.ts` | the shared app record layer plus Mine, the type filter, the rules-on filter, owner checks (`memberCanOwnTask`), owner-change rows, the record's person and branch, the leave step's release and `releaseUnworkable`, `insertRuleTask`, `findFailedMessageIds` |
| `tasks.access-release.ts` | `releaseLostTaskAccess` — after a change that takes access away: hold the members, release their tasks, tell the owner (`events/tasks.events.ts`, `TASK_EVENT.RELEASED`) |
| `tasks.rules.ts` | owner and record checks, rule tasks never edited, the actions `resolve` (the outcomes the task offers and their effects, what's next) and `reassign` (the lead moves too), the drawer's decoration |
| `tasks.rule-tasks.ts` | `openRuleTask` / `openCallBackTask` — the write-time rule tasks (a check-in or review needing action, an `unhappy` outcome) |
| `tasks.service.ts` / `.controller.ts` / `.routes.ts` | the routes below |
| `task-rule-conditions.repository.ts` | the 15 rules as SQL — which records open a task, while when it stays open, its due time and owner |
| `task-rules.repository.ts` | the rules job's reads and writes on its pinned handle; the sweep's organization read; `queueClinozyMessage` (a queued WhatsApp entry from Clinozy with its `automation_kind`) |
| `task-rule-messages.repository.ts` | the reads of the messages the run queues (D78): the day-before reminders, the confirm requests, the receipts |
| `queues/` · `workers/` | TK4: the five-minute sweep (`task-rules-sweep`) and the per-organization job (`task-rules`) |
| `task-rule-settings/` | routes 11–12 — the switches |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/tasks` | `task:read` |
| `GET /app/tasks/exports` | `task:export` |
| `POST /app/tasks` | `task:create` |
| `GET /app/tasks/{task_id}` | `task:read` |
| `PATCH /app/tasks/{task_id}` | `task:update` |
| `POST /app/tasks/{task_id}/snooze` | `task:update` |
| `POST /app/tasks/{task_id}/resolve` | `task:update` |
| `POST /app/tasks/{task_id}/reassign` | `task:update` |
| `DELETE /app/tasks/{task_id}` | `task:delete` |
| `POST /app/tasks/{task_id}/restore` | `task:delete` |

## The rules worker (TK4, TK10)

Every five minutes `task-rules-sweep` pages through the active team organizations and adds one
deduplicated `task-rules` job each. The job, in the organization's context and one transaction,
first takes the organization's run lock (`TaskRulesRepository.lockRun` — a transaction-scoped
advisory lock in the `TASK_RULES_RUN` space, main's `acquireResourceQuotaLock` on the worker's handle), so a retried or stalled job running beside a fresh
one waits its turn and then finds the steps taken and the notices queued. Then it:
wakes the snoozed tasks whose time came; per rule closes the open tasks whose record no longer
qualifies ("Done by Clinozy"), then rewrites the words of the open and snoozed tasks of the rules
whose words carry money — `payment_due` and `settle_by`, `wordsFollowRecord` — to the amount owed
now (iteration 16 TR4, `refreshTaskWords`; id, owner, snooze and due stay, a finished task keeps its
words), then — when the rule is on — opens one task for each record that
qualifies and has no open one (nor one a person resolved for the same occasion — below); then takes
the step of the due tasks of the rules set to "Let Clinozy handle" (a queued WhatsApp message for
`confirm`, `payment_due` and `feedback` — none to a person who replied STOP, D32: their task stays
for a person; a re-target lead for `gone_quiet`) and closes them, marked
`is_handled_by_clinozy` — like a person's resolution, that keeps the rule quiet while its condition
holds, so a reminder goes out once per condition, not every run. A task closed only because its
record changed is not marked, and a fresh one opens when the record qualifies again. At most 200
tasks per rule per run.

It then opens a re-target lead (launch D35, D79 WC-17 — `kind` `retarget`, no owner) for each
patient whose last visit — checked in or completed — is the clinic's `retarget_after_days` (default
90) or more ago, with marketing consent, nothing booked from today on (clinic time — the rules' own
`nothingBooked`; a booking left open on a past day blocks nothing, iteration 16 TR8), no open lead and no re-target lead since that
visit; staff send the first message.

Then, when the clinic's WhatsApp is connected and delivery is on, it queues Clinozy's notices
(launch D78, `workers/task-rules-messages.processor.ts`): the day-before reminder of tomorrow's
bookings once the clinic's `reminder_hour` has passed (WC-6, `reminder_queued`), the confirm
request of each scheduled booking not asked yet — more than 2 hours and at most 60 days ahead, no
walk-in (WC-5, `confirm_requested`) — and the receipt of each `receipt` payment of the last 24 hours
(WC-9) — a pending credit used on the bill is named as a credit used, never as money received (#210). Reminders go first, so a booking due both gets the reminder alone. A notice moves only the
contact's `last_activity_at` (a question the person asked still waits for a person — the `reply`
rule). `confirm`'s own step sends nothing when the booking was asked already. Before a booking message is written the run claims its booking (bug 104): one conditional update
takes the booking's row lock and moves its reminder status only if the booking is still live, in
the status and at the slot the text was written for, with the reminder status the run read — a
booking moved, cancelled, missed or removed since the run read it gets nothing, and the next run
writes the right message; a move's reset to `not_sent` is never overwritten. A booking, a move,
a status change and a delete ask for the run right after their commit, and so does a message or a
call (D81 T7, WC-48) — a reply or a confirm closes its task at once rather than at the next sweep;
the job asks for delivery when it queued anything. One job waits per organization, and one more
while it runs, so a write committed during a run is picked up by the next.

## Key invariants

- **Tenant isolation:** ENABLE + FORCE RLS on the organization GUC on both tables; the retention
  arm (USING only) lets the deleted-record purge erase `app.tasks` rows.
- **One open task per rule per record (TK4):** the unique partial index on
  `(organization_id, rule_key, source_key)`; every rule task goes through it.
- **Each step once (TK10, D78):** one run per organization at a time (the run lock); a task whose
  step Clinozy took (`is_handled_by_clinozy`) or a person resolved keeps the rule from opening
  another for the same occasion.
- **What an occasion is (fix-lane-six-edge-cases):** a visit's tasks (`confirm`, `arrive`, `rebook`) count
  from when the booking took its time (`appointments.slot_set_at`; `arrive` also from the undo of a
  check-in, `check_in_undone_at`), and an open one of before a move closes for a fresh one; `aftercare` and `medical_rep_visit`
  from their due moment (`anchorAt` null); a message, a visit or a follow-up date from its own time.
  `payment_due` counts from the bill's creation, or from when the bill was last paid in full
  (`invoices.paid_in_full_at`, kept by a database trigger) — whichever is later (iteration 16 TR15):
  a part payment or an edit is the same debt, so one task and one reminder per debt; a bill due again
  after it was paid in full is a new one, however its earlier task closed. Only `claim` and `settle_by` count from the
  record's `updated_at`: any change there may change what is owed or who holds it.
- **Book the next visit (iteration 16 TR7):** `next_visit` opens when the patient has no follow-up
  date still to come — none, or one before today (clinic time); a date today or later keeps it away.
  A passed follow-up date is a new occasion (TR16) from the end of that clinic-local day (TR20): a task
  closed with "Set follow-up date" comes back once that date has gone by with no visit.
- **A call-back follows its record (TR4):** `call_back` stays open while its check-in or review is live, of
  a live patient, low and without an action (`CALL_BACK_NEEDED`); an edit rewords it, a delete or a
  correction asks for the run that closes it, and the undo of a delete opens the same task again
  (`reopenCallBacks`, and the run for one it was closing at that moment) unless a person finished it. An `unhappy` visit's call-back has no record and
  waits for a person.
- **A clinical reason stays private (B1-1):** a task of any kind — a rule's, a follow-up set from
  one, one added by hand — linked to a check-in or a session (`TASK_CLINICAL_REASON_READERS`) loses its
  `why`, closing note, `outcome` and `result_text` (null, with `is_why_hidden`) in every read and the CSV
  for a caller who may not read that record, and `q` does not search its `why` for them (iteration 16
  TR18, TR21). The title stays. A task with no such record keeps everything. `is_why_hidden` is true
  only when one of `why`, `note` or `result_text` held words (TR23).
- **Words a caller cannot read are never changed blind (TR23, TR25):** on such a task, a `why` sent over
  stored words is a 403 `field_permission_required` (a task with no `why` takes one); a resolve with no
  note keeps the earlier note, and one with a note keeps the earlier note first, then a
  `TASK_NOTE_ATTEMPT_SEPARATOR` line, then the new note — within the 280 of `TASK_NOTE_MAX_LENGTH`, else a
  400 `note` with a fixed message (it names no length, TR26; trying shorter notes can still show the room left, an accepted limit, TR27). The kept note may be an earlier attempt's, beside the closer's name.
- **Retry resends the rule's own message (bug 104):** a `failed_message` task names it in
  `failed_message_id` — the contact's latest sent message while the rule holds, read with the rule's
  own SQL (`FAILED_LAST_MESSAGE` in `task-rule-conditions.repository.ts`), one read for a page; null
  once it was delivered, queued again or is a stopped reminder, on a done task (a later failure is not
  what it was about) and on every other task. The id is not narrowed to what the reader may read (a
  payment receipt without `payment:read` is named): a client that picked the message from the contact's
  activity list, which hides such an entry, would resend an older one. The resend makes its own checks,
  never swapping the message: a hidden one is a 404, a caller without `contact_activity:update` a 403, a
  booking message whose visit changed or that was replaced a 409.
- **An owner or a role queue (TK6):** one of the two; an owner is an active member who can see tasks,
  and a queue's role must hold `task:read` here — a queue nobody can see is a 400 `owner_role` (launch
  D83 (5); the rules' own queues are chosen by the rule).
- **One owner check, everywhere (iteration 21 — QA #136, #171):** an owner is active, not removed, a
  main or extra role of theirs holds `task:read`, and they may open the task's branch (none, one they
  work at, or every branch through `branch:read`) — `taskMember` in SQL, `memberCanOwnTask` in code.
  The rules and the write-time call-backs (a worse check-in, a 1-star review, "Unhappy") give the task
  to the record's member only when it holds, else the rule's queue — urgent and due as before; the
  visit keeps its doctor. A create, a reassign and "What's next" to a member who cannot see the
  task's branch are a 400 `owner_membership_id` (`taskOwnerCannotSeeBranch`; one who cannot work
  tasks at all is `taskOwnerCannotWork` — the check holds the member's row `FOR SHARE` before it
  reads them, so a pause landing at that moment is read as a pause); a restored open task, or a
  call-back opened again, leaves an owner who no longer passes, and the owner is told
  (`tellTaskReleases`).
- **Seeing less hands tasks on (QA #171):** a role change, a pause (by hand or the seat check after a
  downgrade), a lost branch (the member's `branch_ids`, a branch's members `PUT`, a branch edit's
  `membership_ids`), an ownership transfer or a role losing `task:read` or `branch:read` (no other
  code) runs `releaseLostTaskAccess` in that change's transaction: the members' rows held
  `FOR NO KEY UPDATE` in id order (an assignment in flight holds them `FOR SHARE`, so one waits for the
  other), then `releaseUnworkable` — each open task they can no longer open goes to the first queue
  whose role sees tasks: their previous main role's, the rule's, their main role's now, else Admin's,
  with an owner-change row by the server ("Was …", one insert per sweep; the roles read once per
  sweep) — and one `app.task.released` event per member (`tellTaskReleases`): the organization's
  owner gets an in-app `task.released` notice naming the lists in their language. The leave step uses
  the same queue order. Every rules run holds the members `FOR SHARE` first (an owner it picks
  cannot lose access before it commits), heals a task already stuck this way and tells the owner
  once per member at its end; a second run moves nothing and tells nobody.
- **Lock order (iteration 21):** memberships, then `branch_members`, then tasks. A member's own edit
  writes their row first; a branch-team replace holds its team and new members first, then its
  team lock and branch row (`holdMembersBeforeAccessChange` with `holdAfterMembers`, one savepoint
  that starts again if the team grew meanwhile); the seat check holds its candidates in id order. Those member
  holds (a team save, a sweep's `lockMemberships`, the seat check) are `FOR NO KEY UPDATE`, never
  `FOR UPDATE` (S1d): an insert that only points at a member (its foreign key's `FOR KEY SHARE`)
  never waits for them, while an owner check's `FOR SHARE` still does. A sweep takes
  the tasks `FOR UPDATE SKIP LOCKED` and reads them again under the lock: a task another writer holds
  (a reassign) is left to it — its owner check of a swept member waits for the sweep and refuses,
  and anything left stuck is healed by the next rules run — so the two never deadlock. A reassign
  and a resolve hold their members `FOR SHARE` in id order before the task row (`holdBeforeAction`:
  the caller, the new owner of the reassign or of "What's next", the task's owner and its lead's
  owner), the order a sweep and a membership leave (membership, leads, tasks) take — so a team change
  dropping the new owner waits for the reassign and then sweeps what it gave. The owners are read
  before any lock, so they can change first (S3b review): the action holds its members `FOR SHARE`
  in one statement (`lockMembershipsForShare`), then the task's visit, then its lead `FOR UPDATE`,
  then the task (`lockActionTarget`) — a leave's order — and reads both owners again under the task's
  lock. An owner it does not hold (the task or its lead given to someone else meanwhile) is a `409`
  `record_changed` the client retries, never a member locked out of order, which could deadlock with
  that member's leave (40P01). One exception (bug 168): when only the lead's owner changed, the
  action is the caller's own claim (`isCallersClaim` — "Claim it", or a `claim` task given to
  oneself) and the lead now refuses it (`leadRefusesClaim` — another member's running hold, or
  closed), the hold lets the action run its own checks in their order — the task's visibility,
  `transition_not_allowed`, the outcome, `lead:update` (403) — and the claim then answers as the
  Leads page's does: a lead moved to a branch the caller cannot see is its `404`, else `409`
  `lead_held` naming the new holder, or `lead_closed`. Nothing about the holder is told before
  those checks pass (S3d review), and the claim runs `refuseOnly`: a hold that ran out in between is
  `record_changed`, never a claim with the new holder unlocked.
- **Rule tasks are the server's (TK7, TK9):** never changed or deleted by hand (`409 rule_task`).
- **Who had it (TK8):** every reassign, every leave and every release writes an owner-change row.
- **A claim task given to oneself is the lead's claim (S3 review of LT17):** a reassign of a `claim`
  task to the caller runs the lead's own claim (`claimLeadForCaller`) — a colleague's running hold
  is a 409 `lead_held`, a closed lead a 409 `lead_closed`. Given to another member it is a manager's
  override of the lead's owner, as a `PATCH` of `owner_membership_id` on the lead is. The claim
  task of a removed or closed lead is closed by the next rules run (its record no longer qualifies).
- **The person's timeline (LT25, QA #143):** a task a person closes — any outcome but `no_answer` —
  writes one `system` entry on its person's timeline, linked to the task (`task_id`, the `tasks`
  group): `Task done: <title> · <answer>` (`TASK_DONE_ACTIVITY_LABEL`). A task linked to a
  check-in or a session writes its title alone — the answer is kept from those who may not read that
  record (iteration 16 TR29). Only holders of `task:read`
  read it (the entry's link gate); the rules' own closes, a snooze and a task about nobody write
  none, and a second resolve of a done task is a 409 that writes nothing.
- **An answer after its own record (`record_saved`):** an answer whose form was saved first ("Rebooked" and
  its booking) may find the task just closed by the rules because of that record. It then completes the
  close with its words, its note and who gave it; a person's close, or a step the app took, stays.
  `record_saved` is checked, not trusted (S3b review): the caller must have written, since the task
  opened, a record that ends its rule (`TASK_RULE_CAUSE_RECORDS` — the resent message, the visit
  confirmed or checked in, the booking, the follow-up date, the check-in or review). A stale page
  whose record another member wrote keeps the system's close and is refused like any answer to a
  done task. `call_back`, `payment_due`, `settle_by` and `medical_rep_visit` have no record an answer
  saves and keep the 15-minute window alone. Whether the close leaves the rule awake
  (`is_resolved_automatically`, with a resolver) is the rule's alone (`RULES_ENDED_BY_A_RECORD`:
  `rebook`, `next_visit`, `feedback`, `aftercare`), so the same answer leaves the same rule whichever
  came first: the new visit cancelled, the rule asks again. A `next_visit` answer stays awake only
  when the person has a visit booked ahead — the rule's own "booked" (scheduled, confirmed or checked
  in, from today; `hasSomethingBooked`); a follow-up date is the person's own plan, and clearing it
  later does not ask again. The website sends `record_saved` for every answer whose record step
  wrote — "Rebooked", "Retry send", "Checked in", "Confirmed on call", "No show" (QA #137) — so the
  answer, its note and who gave it are kept, never the words of an automatic close; the record step
  (the message sent again) runs once, and the answer writes no record of its own.
- **Each task its own outcomes (D81 TASKS-M2):** a resolve takes only an outcome its rule offers
  (`TASK_RULE_OUTCOMES`) — a task made by hand `done` or `no_answer` — else a 400 `outcome`.
- **A lead moves only with `lead:update` (D81 TASKS-M3):** the claim of a `claim` task and the
  reassign of a lead's task move the lead's owner, so they need `lead:update` too (a 403
  `missing_permission`).
- **One type filter (D81 T6):** `rule_key` and `kind` (each a comma list) together are a task of
  any rule or kind named — `rule_key IN (…) OR kind IN (…)`.
- **Stale saves refused (D43):** a `PATCH` with an older `expected_updated_at` is a 409.
- **The server's words are English (D81 TASKS-M4, M6):** a rule task's `title` and `why`, a
  `no_answer` snooze's `snooze_label` and an automatic close's `result_text` — a translated
  client renders from `rule_key`, `outcome` and the linked record. The CSV export writes
  `contact` as JSON in one cell and `owner_changes` as its entries' JSON joined with `|`.
