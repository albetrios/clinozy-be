# fix-privacy-prices-and-messages-2027-01-01-lotj — as built

Baseline: none · KICKOFF.md approved 2027-01-01

The server half of bugs 104, 178 and 182; each card was seen live by two testers before the fix
(`Verified` on the card). Rows 1 and 2 were built at the same time in their own worktrees and merged
(`5b39d9a`, `748ee1c`).

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 104: a stopped booking message is not sent again (RC-1) | Resend is a 409 `message_stopped` for a message the app stopped, and for a booking message whose visit was cancelled, missed, removed, already done, past, or started over by a move, reinstate or restore; the visit is read under a share lock in the same transaction; a real failure of a visit that still stands resends | also 409 `message_replaced` (a newer message of the same visit); `can_resend` on every contact activity; a restored visit starts its messages over, a restored confirmed visit gets back only its current slot's stopped reminder; the rules job claims the visit before it writes | the reviews: a past visit, a replaced confirm, a move during a rules run, a restore that lost its reminder | [SP4, SP5, SP11, SP12](plans/decisions.md) | `4fab0e6`, `a265f5d`, `ff27e5a`, `ab7f12b`, `df6e4a7` | 2027-01-01 · review agents · standing answer |
| 2 | Bugs 178 and 182: the price billed today; free sessions only on session items (RC-2 – RC-4) | Every offering carries `billed_prices` (a `branch_id` null entry and one per branch a bill takes), worked out by the bill's own pricing, now in `offers.pricing.ts`; an extra-sessions offer that names an item without sessions is a 400 on `offering_ids` on create and on a change of kind, value or items; a bill line without sessions names no extra offer | also a 400 on resume, extend and restore of such an offer; 409 `offering_in_extra_offer` on an offering's category change or restore under a live or scheduled extra offer; both sides lock the offerings `FOR SHARE`; the export writes `billed_prices` as one JSON array | the reviews: the other ways a product comes under a running extra offer, and the race between them | [SP6 – SP8, SP13, SP14](plans/decisions.md) | `0ab00ab`, `1e4654d`, `b7f3a9a`, `ab7f12b`, `df6e4a7` | 2027-01-01 · review agents · standing answer |
| 3 | The cards' steps on the running app; reviews and gates | Independent adversarial reviews of each row, every finding fixed with a test; the Close gates; the dependency audit fixed | the production audit gate failed on two glob advisories | a gate | [SP15](plans/decisions.md) | `90b2a0e` | 2027-01-01 · review agents · standing answer |

## Revisions to upcoming rows

None.

## Limit list — proof

| Bug | Situation | Test |
| --- | --- | --- |
| 104 | a cancel and a Retry saved at the same moment; double click Retry; messages stopped before the fix; a no-show, a move, a delete; a real failure; a move during a rules run; a cancel then a reinstate; a restore; a past visit; a replaced confirm; `can_resend` | `contact-activities-booking-resend.integration.test.ts`; `task-rules.processor.unit.test.ts`, `task-rules-messages.unit.test.ts` |
| 104 | Retry from a tab opened before the fix | the same suite (the server refuses whatever the tab shows); the website's half in clinozy-fe |
| 178 | the front desk and the owner; an offer of one branch; an offer that ends yesterday, today or starts tomorrow; an inactive offering; a branch switched off; the bill takes what `billed_prices` said | `offerings-billed-prices.integration.test.ts`; `offers.pricing.unit.test.ts` |
| 182 | offers saved before the change that name a product (read, pause, rename; no resume, extend or restore); a category change under a running offer, in either order and at the same moment; a restore and a resume at the same moment; a deleted product; the peel still gets 2 sessions | `offers-extra-sessions.integration.test.ts`, `invoices-extra-sessions.integration.test.ts`, `app-package-repair.integration.test.ts` |

## Review

Each row had independent adversarial reviews by agents that built nothing; every finding was fixed
with a test (`a265f5d`, `ff27e5a`, `1e4654d`, `ab7f12b`, `df6e4a7`). No critical or major finding is
open.

## Summary

- Planned, not built: none.
- Built, not planned: SP11 – SP15 — `can_resend`, `message_replaced`, the restore and rules-job
  message fixes, the offering-side 409 `offering_in_extra_offer`, the export's JSON array, glob 15.
- Follow-ups for the next iteration: none from the server. Bug 112's wish (a running offer's price in
  the ready Price message) stays out of scope ([pending-and-deferred](plans/pending-and-deferred.md)).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |

## Gates

On `ab7f12b`, 2027-01-01: `pnpm ci:local` green in full (every static step, the build and the full
test suite, 2482.5 s). After `df6e4a7`: the offerings, appointments and contacts suites 23 files /
229 tests green, and the two changed integration files 41/41 under `pnpm test:rls-role`. No green
stamp for the closing tree is claimed beyond what `plans/test-report.md` finds.
