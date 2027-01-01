# fix-refunds-credits-and-package-changes-2027-01-01-hzjx — as built

Baseline: none · KICKOFF.md approved 2027-01-01

Rows ran in worktrees under the standing answer ([RC4](plans/decisions.md)) and were merged into
`fix/refunds-credits-and-package-changes` by the main session. This record was written at Close from the branch's commits
(`git log main..HEAD`), the schema files, `migrations/` and `docs/routes.txt`; the plan's change files are synced with it
([db-changes.md](plans/db-changes.md), [route-changes.md](plans/route-changes.md), [routes-final.md](plans/routes-final.md)).
Acceptance and its tests: [plans/acceptance.md](plans/acceptance.md).

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 155, 153, 148: a deleted reversal no longer blocks; a bill due again uses the supplier's credit; a return's refund is undone only with its return | 155: partial unique index on live reversals (`idx_payments_live_reverses_payment_id`), a row lock, a race answers 409 `already_reversed`; restoring an old reversal while a new one is live is refused. 153: a supplier bill due again (delete, smaller edit, reversal) takes the supplier's open credits oldest first; a payment that comes back takes them back first. 148: a return's refund can't be deleted, reversed or restored alone (409 `refund_of_return`); new `POST /app/medical-sales/{medical_sale_id}/returns/{medical_sale_return_id}/undo` (idempotent, payment:delete) takes back stock, money and the mark together; `medical_sale_returns` gets a soft delete (`deleted_at`, `deleted_by_user_id`, `delete_reason`, `delete_note`) | the undo route's path fixed as built; three migrations for the return's soft delete, one for the index; payments answer `medical_sale_id` / `medical_sale_return_id`; a return's refund mode is read from its payment now; a credit note stops counting once its money is taken back | the review follow-ups (`7c9169a`); the lock order payment → credit → bills (`ba573bc`) | [RC9](plans/decisions.md), [RC12](plans/decisions.md), [RC18](plans/decisions.md) | `4873405`, `01ef5e4`, `931633b`, `e7ff141`, `7c9169a`, `ba573bc` | 2027-01-01 · review agents · standing answer (`ba573bc`) |
| 2 | Bug 130: a sold package keeps the bill line's name | a patient's package reads `offering_name` from its invoice line | also an invoiced plan row (`offering-suggestions`) reads the bill line's name | found by the review: the plan row still read today's name beside the bill | — | `97c57f0`, `598344b` | 2027-01-01 · review agents · standing answer (`598344b`) |
| 3 | Bugs 147, 150: a credit that names a bill moves that bill | 147: a `give` credit used on another bill writes a credit note on the named bill, moving it paid → refunded; every undo moves both; its own bill refused (409 `credit_own_invoice`). 150: a take got back in money on a named bill is a receipt on it (409 `invoice_paid`, `more_than_due`) | a typed party's take on a patient's bill pays it too; the pending credit is locked before any bill, and a bill's contact change holds its credits first (no deadlock) | the reviews | [RC8](plans/decisions.md), [RC10](plans/decisions.md) | `88cbac7`, `7c9169a`, `8bfaf61` | 2027-01-01 · review agents · standing answer (`8bfaf61`) |
| 4 | Bug 207: a sale keeps its cost; returns take their share out | `app.invoice_items.purchase_rate` and `units_per_pack`, frozen at sale (medicine lines only), old lines backfilled from today's values; a null falls back to today's; live returns come out of the margin, an undone one does not | the plan named `medical_sale_items` with `unit_cost` — a sale's lines are its `medical` invoice's lines, so the columns are on `invoice_items` and named `purchase_rate`, `units_per_pack` | agent-os decides: no such table; the existing column names of the batch | [RC16](plans/decisions.md), [RC17](plans/decisions.md) | `95bd967` | 2027-01-01 · review agents · standing answer (`95bd967`) |
| 5 | Bug 145: a paid-back package loses its sessions | optional `cancel_sessions` (`patient_offering_id`, `sessions`) on a credit note and on settling a `give` pending credit (money or use on a bill); `patient_offerings.sessions_total` lowered (0 allowed) and `sessions_cancelled` raised in the same transaction; the note keeps `patient_offering_id` / `sessions_cancelled`, and taking its money back (delete, reverse, restore) gives them back or takes them again | a bill edit can't revive cancelled sessions (409 `package_sessions_cancelled`, a 400 past 999 with them); `sessions_total + sessions_cancelled` stays within 999 so a refund can always be undone (409 `sessions_over_limit` for older data); a retry that loses the idempotency claim race answers 409 `conflict_in_flight` (every idempotent write) | the reviews (`d74c765`, `1a0fcb0`, `1a2ba09`) | [RC6](plans/decisions.md), [RC7](plans/decisions.md) | `a33e048`, `d74c765`, `1a0fcb0`, `1a2ba09` | 2027-01-01 · review agents · standing answer (`1a2ba09`) |
| 6 | Bug 185: the agreed final amount is kept (bills and medicine sales) | optional `final_amount` per item on invoices (create, change, both previews) and medicine sales (create), stored on `app.invoice_items.final_amount`; the line is priced to it to the paisa, the percent it comes to still stored; above the full price a 400 `final_above_full_price` | the plan named `medical_sale_items.final_amount` and a `PATCH /app/medical-sales` — the column is on `invoice_items`, and a sale is never edited; an older tab sending back the stored percent keeps the final | the review (`2535b37`) | [RC14](plans/decisions.md), [RC15](plans/decisions.md) | `6723ae7`, `2535b37` | 2027-01-01 · review agents · standing answer (`2535b37`) |
| 7 | Bug 151: an advance is read and used on a bill | payments answer `advance_left` (filter `is_advance=true`), contacts `advance_total`; new `POST /app/payments/{payment_id}/use-on-bill` (idempotent, payment:create) writes a `give` pending credit from the advance (`source_payment_id`) and uses it on the bill — a `credit` receipt naming `payments.advance_payment_id`; a used advance can't be changed, deleted or reversed (409 `advance_used`); undo gives it back | a hand-made credit from an advance is checked the same way (409 `not_advance`, `other_contact`, `more_than_left`); the use's own credit can't be restored alone (409 `advance_use_credit`) and is told apart by its link, not its reason text | the reviews (`c729376`, `1a0fcb0`): a restore paid the money out twice | [RC11](plans/decisions.md) | `4c3aca0`, `c729376`, `1a0fcb0` | 2027-01-01 · review agents · standing answer (`1a0fcb0`) |
| 8 | The cards' steps on the running app; reviews; Close gates | the plan's change files, `plans/acceptance.md` and this record synced at Close; OpenAPI response fields declared (`bea14fa`) | not yet: the Close gates (`pnpm ci:local --selected`, the application-role tests, `pnpm sonar:scan`), `/be-pre-merge-review`, `pnpm iteration:test-report` and the cards' steps on the running app | — | — | `bea14fa` | — |

## Revisions to upcoming rows

None — no row was added, removed or reordered; every difference above stayed inside its row.

## Summary

- Planned, not built (deferred — user OK): none. Bug 152 is the website's only ([RC13](plans/decisions.md)).
- Built, not planned: the undo return's soft-delete columns and reasons; `advance_left`, `advance_total`, `advance_payment_id` and
  the `is_advance` filter; the checks on a hand-made credit from an advance; `medical_sale_id` / `medical_sale_return_id` on
  payments; the sold name on an invoiced plan row; the bill-edit refusals that keep cancelled sessions cancelled; 409
  `conflict_in_flight` for a retry that loses the idempotency claim race ([route-changes.md](plans/route-changes.md)).
- Follow-ups for the next iteration: the read-only SQL that lists past records already wrong (double-counted bills, settled
  notes, deleted return refunds, packages refunded before the change) goes in the PR ([RC5](plans/decisions.md)).
- Proof added at Close (test files only, no code change): four must-not-breaks that had no server test — a got-back take counted
  once in the day close, a sale's bill and due unchanged by the cost columns, a package refunded before the change, and a
  `final_amount` below the lowest price (a 400 `below_lowest_price`) — each now proven ([acceptance.md](plans/acceptance.md)).

## Standing deviations

Baseline `none` and a brief from scratch: there is no drop to differ from.

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
