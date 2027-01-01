# fix-prints-prescriptions-and-bills-2027-01-01-yuhl — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-prints-prescriptions-and-bills-2027-01-01-yuhl` (type `fix`, topic `prints-prescriptions-and-bills`) |
| Mode | initial — Baseline `none` ([SB1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `e8187bee01ea` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/prints-prescriptions-and-bills` ([SB2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-prints-prescriptions-and-bills-2027-01-01-yuhl/` — bugs 158, 160, 190, 197, 200, 212, 214, 215 and the website's half of 97 |

## 2. Goal and scope

**Goal.** A removed medicine never blocks a prescription, and a used credit is never told as money received.

**In scope:** bug 97 (the server's half) and bug 210. **Out of scope:** `BRIEF.md` › Out of scope; the other bugs are the website's.

## 3. Locked decisions

- [SB4, SB5](plans/decisions.md) — removed medicines. [SB6, SB7](plans/decisions.md) — credit messages.
- [SB3](plans/decisions.md) push policy; [SB8](plans/decisions.md) route review final; [SB9](plans/decisions.md) approved; [SB10](plans/decisions.md) build order.

## 4. Features and order

1. `prescriptions-and-credit-messages` (flow) — [story](plans/features/prescriptions-and-credit-messages/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 97: a removed medicine kept as an outside line (RC-1 – RC-4) | feature | — | `/be-build-requirement`, `be-api-contract-guard` | A-1 | Claude | implementing |
| 2 | Bug 210: a used credit's message and Activity line | feature | — | `be-workers-events`, `be-i18n-message-guard` | A-7 | Claude | implementing |
| 3 | The cards' steps on the running app; reviews and gates | flow | 1, 2 | `be-kickoff-iteration` › Close | all | Claude | pending |

Rows 1 and 2 touch separate files and run at the same time.

| Row | Files | Depends on |
| --- | --- | --- |
| 1 | `patient-prescriptions.rules.ts`, the kits' rules, their tests | — |
| 2 | `task-rule-messages.repository.ts`, `task-rules-messages.processor.ts`, the payment Activity line, their tests | — |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.removed-medicine-outside` | [requirements/operations.md](plans/requirements/operations.md) |
| `notifications.credit-used` | [requirements/notifications.md](plans/requirements/notifications.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None waiting.

## 8. Standing deviations

None yet.

## 9. Verification

A-1 and A-7 with tests that fail before and pass after, on a real database; the cards' steps on the running app; the Close gates.

## 10. Limits — what can really happen after the fix

| Bug | Limit |
| --- | --- |
| 97 | Old information on screen (a drawer opened before the medicine was removed) and old data (a draft written before) save as outside; a retry of the same save makes one prescription; another clinic's medicine id is still refused; an approved one still answers 409. |
| 158 | Double click on Save with Pad text: one question, one save, the Pad lines once; after a reload the Pad is empty (it never saved), and closing with Pad text always asks first. |
| 160 | Old data only: prescriptions, bills and orders saved before print right; print only reads, nobody else can change it meanwhile. |
| 190 | Slow internet: the next visit fills the date only once loaded and while untouched; a visit moved after approval never changes the approved paper; Copy prescription does not copy an old date; old prescriptions without a date print no line. |
| 197 | Old information on screen: a refund or its undo refreshes the list, card and preview; every role sees the same word. |
| 200 | None: the row shows two numbers the page already has; nothing is saved. |
| 210 | A retry of the rules run and two runs at once queue one message per payment; a reversed payment gets none; messages already written stay. |
| 212 | Old data: orders received before show the mark at once (the server already keeps it); an order not received yet is unchanged. |
| 214 | None beyond light and dark mode: a colour only. |
| 215 | Old data: an order without a note prints "No additional notes". |
