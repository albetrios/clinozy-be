# fix-refunds-credits-and-package-changes-2027-01-01-hzjx — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-refunds-credits-and-package-changes-2027-01-01-hzjx` (type `fix`, topic `refunds-credits-and-package-changes`) |
| Mode | initial — Baseline `none` ([RC1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `803a27687668` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/refunds-credits-and-package-changes` ([RC2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-refunds-credits-and-package-changes-2027-01-01-hzjx/` — bug 152, and the website's half of 145, 147, 148, 150, 151, 155 and 185 |

## 2. Goal and scope

**Goal.** Money given back, credits used and packages sold stay true: nothing is counted or asked for twice, a paid-back package is closed, and past names, prices and profit never move.

**In scope:** the server half of bugs 130, 145, 147, 148, 150, 151, 153, 155, 185 and 207 (iteration 22 of the bug list). Bug 152 is the website's only. **Out of scope:** `BRIEF.md` › Out of scope.

## 3. Locked decisions

[RC1 – RC20](plans/decisions.md). The high-impact ones: RC5 (no past money record rewritten), RC6 (package cancelled by a count, not a new status), RC9 (a return's refund is never removed alone), RC12 (a new reversal after a deleted one), RC14 (the agreed final amount stored on the line), RC16 (old sales' cost frozen at what they show today).

## 4. Features and order

1. `money-given-back-stays-true` (flow) — every row below.

## 5. ROUTE

| # | Work item | Kind | Depends on | Files (own) | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 155, 153 and 148: a deleted reversal no longer blocks; a bill due again uses the supplier's credit; a return's refund is undone only with its return | feature | — | `billing/payments/*` (rules, repository, ledger, schema, routes, serializer, types), `billing/supplier-credits/*`, `medical/medical-sales/*`, `billing/pending-credits/pending-credits.repository.ts`, `public-id.util.ts`, two migrations | `/be-build-requirement`, `be-db-migration-maintainer`, `be-idempotency-guard` | A-7, A-8, A-9 | Claude | done |
| 2 | Bug 130: a sold package keeps the bill line's name | feature | — | `billing/invoices/invoices.repository.ts`, `patients/patient-offerings/*` (rules, types, serializer, routes) | `/be-build-requirement` | A-2 | Claude | done |
| 3 | Bugs 147 and 150: a credit that names a bill moves that bill | feature | 1 | `billing/pending-credits/*` (rules, routes), `billing/payments/*` (ledger, repository, rules) | `/be-build-requirement` | A-3, A-4 | Claude | done |
| 4 | Bug 207: a sale keeps its cost; returns take their share out | feature | 1 | `medical/medical-sales/*` (schema, repository, rules, serializer), one migration | `be-schema-generator`, `be-db-migration-maintainer` | A-11 | Claude | done |
| 5 | Bug 145: a paid-back package loses the sessions that go with it | feature | 2, 3 | `patients/patient-offerings/*`, `billing/invoice-credit-notes/*`, `billing/pending-credits/*` (dto, rules, routes), `billing/payments/payments.rules.ts`, one migration | `/be-build-requirement`, `be-db-migration-maintainer` | A-1 | Claude | done |
| 6 | Bug 185: the agreed final amount of a line is kept (bills and medicine sales) | feature | 2, 4 | `billing/invoices/*`, `medical/medical-sales/*` (dto, rules, repository, routes, types), one migration | `be-schema-generator`, `be-db-migration-maintainer` | A-10 | Claude | done |
| 7 | Bug 151: an advance is read and used on a bill | feature | 5, 6 | `billing/payments/*` (rules, repository, routes, dto, controller), `billing/pending-credits/pending-credits.rules.ts`, `billing/invoices/*` (repository, serializer) | `/be-build-requirement`, `be-idempotency-guard` | A-5 | Claude | done |
| 8 | The cards' steps on the running app; reviews; Close gates | flow | 1 – 7 | — | `be-kickoff-iteration` › Close | all | Claude | in progress |

Two rows are dependent only when one needs the other's result or both change the same file ([RC3](plans/decisions.md)). Rows 1 and 2 start at once; 3 and 4 start when 1 is done; 5 when 2 and 3 are; 6 when 2 and 4 are; 7 when 5 and 6 are. The shared registries — `src/shared/locales/*/errors.json`, `docs/routes.txt`, the generated OpenAPI and the overview docs — are written by each row and merged by the main session ([RC4](plans/decisions.md)).

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.*` | [requirements/operations.md](plans/requirements/operations.md) |
| `data.*` | [requirements/data.md](plans/requirements/data.md) |
| `quality.old-tabs` | [requirements/quality.md](plans/requirements/quality.md) |

## 7. Open AMBER items

None waiting.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; every situation of the limit list proven once at the cheapest level that proves it; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green; `plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; a test that fails before and passes after for each bug; integration tests with real saves at the same moment for "two people at once"; the cards' own steps on the running app.

### Limit list — what can really happen after the fix

| Bug | Situations |
| --- | --- |
| 130 | old data (packages sold before the change show the bill line's name at once); old information on screen until reload |
| 145 | two people give money back for one package at once; double click and retry after reload (one cancel); a stale "4 left" on screen; a wrong refund taken back (delete, reverse, restore); packages refunded before the change |
| 147 | two people: a give-back on bill A and the use of its credit on bill B at once; double click and retry; a stale drawer; bill A in another branch; undo (delete, restore, reverse) of the use |
| 148 | two undos or an undo and a new return at once; double click and retry after reload; an old tab that still offers Delete on the refund; a closed day; a return kept as store credit |
| 150 | two people: Receive on the bill and Got it back at once; double click and retry; the bill paid meanwhile (old information on screen); a Take from a supplier; undo |
| 151 | two people use one advance at once; double click and retry; the advance's day already closed; an advance in another branch; advances taken before the change |
| 152 | retry after a lost answer, also after closing or reloading the form (website only — the server already refuses a changed retry) |
| 153 | two payments of one supplier deleted at once; Undo right after the delete; a credit used for more than its amount |
| 155 | two people press Reverse at once; a restore of the deleted reversal while a new one is live |
| 185 | old bills (lines keep their percent); an old website tab that still sends a percent; GST on the lower price |
| 207 | sales saved before the change (frozen at what they show today); the batch bought again, its rate edited or its pack size changed; the previous release writing lines during the deploy |
