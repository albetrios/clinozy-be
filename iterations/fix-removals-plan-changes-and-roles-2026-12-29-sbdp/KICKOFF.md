# fix-removals-plan-changes-and-roles-2026-12-29-sbdp — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-removals-plan-changes-and-roles-2026-12-29-sbdp` (type `fix`, topic `removals-plan-changes-and-roles`) |
| Mode | initial — Baseline `none` ([RP1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `32771d1d0864` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/removals-plan-changes-and-roles` ([RP2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-removals-plan-changes-and-roles-2026-12-29-sbdp/` — bugs 31, 32, 33, 36 and 39, and the website's half of 35, 37, 38 and 40 |

## 2. Goal and scope

**Goal.** Two people can edit one role; a plan that is not paid can be changed or dropped, and one that is paid never is.

**In scope:** bugs 35, 37, 38 and 40 on the server. **Out of scope:** `BRIEF.md` › Out of scope; the other bugs are the website's.

## 3. Locked decisions

- [RP4 – RP6](plans/decisions.md) — one permission at a time. [RP7 – RP11](plans/decisions.md) — the unpaid plan and its payment.
- [RP3](plans/decisions.md) push policy; [RP12](plans/decisions.md) route review final; [RP13](plans/decisions.md) approved.

## 4. Features and order

1. `roles-and-unpaid-plans` (flow) — [story](plans/features/roles-and-unpaid-plans/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 35: a role's permissions changed one at a time, saves of one role one after the other (RC-1, RC-2) | feature | — | `/be-build-requirement`, `be-idempotency-guard` | A-8, A-9 | Claude | done |
| 2 | Bugs 40, 37 and 38: an unpaid plan replaced or dropped, a paid one never; the payment set-up says when the payment is in; the retry names the card (RC-3 – RC-6) | feature | — | `/be-build-requirement`, `be-idempotency-guard` | A-11, A-12, A-14, A-15 | Claude | done |
| 3 | The cards' steps on the running app; reviews and gates | flow | 1, 2 | `be-kickoff-iteration` › Close | A-8, A-9, A-11, A-12, A-14, A-15 | Claude | done |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.one-permission` | [requirements/operations.md](plans/requirements/operations.md) |
| `integrations.unpaid-plan`, `integrations.payment-received`, `integrations.card-named` | [requirements/integrations.md](plans/requirements/integrations.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[RP11](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; every situation of the limit list proven; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close
gates green; `plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; an integration suite for each row with real saves at the same moment, unit tests beside the
changed files, and the cards' own steps on the running app. Stripe is a local stand-in built from its documentation (no key in this
session, [RP10](plans/decisions.md)).

### Limit list — what can really happen after the fix

| Bug | Situations |
| --- | --- |
| 31 | page closed or reloaded; browser dies or no internet inside the ten seconds; sign-out; clinic switched; double click; someone else removed the person first |
| 32 | the photo's link expired while the page stayed open; the photo cannot load |
| 33 | no internet at "Go home"; "Go home" pressed twice; the only clinic is the lost one |
| 35 | two people at the same moment, different boxes and the same box; fast ticks; the role deleted meanwhile; "Copy access from" against a tick; View switched off while someone switches Edit on |
| 36 | none — it only changes the page's address |
| 37 | Stripe's message 20 seconds late; page closed or reloaded before it; a second person with the old form open |
| 38 | two people press Pay now at once; double click; page closed right after the card was saved; the plan got paid meanwhile |
| 39 | the person accepts while the form is open |
| 40 | two people change it at once; double click and retry; the payment lands at the same moment; Stripe fails half-way; an old form in another tab |
