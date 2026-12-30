# fix-removals-plan-changes-and-roles-2026-12-29-sbdp — as built

Baseline: none · KICKOFF.md approved 2026-12-29

Each card's steps were run on the running app before any change; all nine bugs were seen.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 35: a role's permissions changed one at a time (RC-1, RC-2) | `PATCH` beside the `PUT`, one path for both under the role's row lock; only what really changed is written and audited | permission checks no longer wait up to 14 s after a save; a role delete waits for a save (RC-8) | two people saving at once made the wait visible; the review | [RP4 – RP6, RP15, RP19](plans/decisions.md) | `6228f67`, `1a503b1`, `1933774` | 2026-12-29 · review agents · standing answer |
| 2 | Bugs 40, 37 and 38: the unpaid plan, the received payment, the named card (RC-3 – RC-6) | The bill is voided first, then what is left is cancelled, then the new plan starts, all inside one lock; `payment_received`; `card` | `only_if_unpaid` on two routes; resume refused while unpaid (RC-7); a void bill is never a payment; our own new plan is kept when Stripe's message is stored first | the website's build; the review | [RP7 – RP11, RP14, RP16 – RP18](plans/decisions.md) | `e281b14`, `fce5049` | 2026-12-29 · review agents · standing answer |
| 3 | The cards' steps on the running app; reviews and gates | All nine replayed; payments against a local stand-in for Stripe | — | no key ([RP10](plans/decisions.md)) | [RP10](plans/decisions.md) | — | 2026-12-29 · review agents · standing answer |

## Revisions to upcoming rows

None.

## Limit list — proof

| Bug | Situation | Test |
| --- | --- | --- |
| 35 | two people at once: other box, same box, eight at once; a copy against a tick; the role deleted meanwhile; View off against Edit on | `member-role-permission-races.integration.test.ts`; the last in clinozy-fe `roles-matrix.test.ts` |
| 35 | other requests while a role is saved | `permission-cache-takeover.integration.test.ts` |
| 37 | Stripe's message late; reload before it; a second person | `subscription-unpaid-plan.integration.test.ts` › payment set-up; clinozy-fe `AccountBillingPanel.payment.test.tsx` |
| 38 | two people press Pay now; double click; paid meanwhile | `subscription-retry-payment.integration.test.ts` |
| 40 | two people at once; double click, retry; the payment at the same moment; Stripe failing at each step; an old form elsewhere | `subscription-unpaid-plan.integration.test.ts` |

Bugs 31, 32, 33, 36 and 39 are in clinozy-fe's `AS-BUILT.md`.

## Review

Two reviewers who built nothing. Roles: no critical or major finding, two minors, a doc line and a nit, all fixed with tests.
Billing: nobody ended a paid plan, made two live ones or charged twice; three majors and three minors — five fixed with tests
in `fce5049`, one is the owner's written rule ([RP20](plans/decisions.md)). A second look at the fixes: all held; one rare major
(a later bill voided by hand) and one minor (the lock after a crash), fixed with tests ([RP21, RP22](plans/decisions.md)).

## Summary

- Planned, not built: none.
- Built, not planned: RC-7, RC-8, `only_if_unpaid`, the shorter wait of permission checks.
- Follow-ups for the next iteration: RP20, for the owner to decide.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
