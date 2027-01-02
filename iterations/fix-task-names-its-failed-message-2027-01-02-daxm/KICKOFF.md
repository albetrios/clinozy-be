# fix-task-names-its-failed-message-2027-01-02-daxm — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-task-names-its-failed-message-2027-01-02-daxm` (type `fix`, topic `task-names-its-failed-message`, Process `lite`) |
| Mode | initial — Baseline `none` ([FM1](plans/decisions.md)) |
| Baseline | `none` |
| Intake | no drop — a review finding on bug 104 of `fix-privacy-prices-and-messages-2027-01-01-lotj` ([FM1](plans/decisions.md)) |
| Date | 2027-01-02 |
| Branch | `fix/task-names-its-failed-message` ([FM1](plans/decisions.md)) |
| Sibling | clinozy-fe `fix-privacy-prices-and-messages-2027-01-01-lotj` resends by this field; this server change merges first |

## 2. Goal and scope

**Goal.** "Retry send" sends exactly the message the task is about, whoever presses it — never an older one.

**In scope:** `failed_message_id` on every task output ([FM2](plans/decisions.md), [FM5](plans/decisions.md)): one SQL definition
shared with the rule ([FM3](plans/decisions.md)), one read per page, the types, the serializer, the route descriptions, the
OpenAPI record and examples, the docs. **Out of scope:** the resend endpoint (its own permission check already refuses a message
the caller may not read); no table, migration or background work.

## 3. Locked decisions

[FM1 – FM6](plans/decisions.md).

## 4. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 104: `failed_message_id` on every task — the tests first (fail), then the shared condition, the batched read, `decorate`, the types, the serializer, the route descriptions, the OpenAPI record and examples, `pnpm docs:all` | feature | — | `/be-build-requirement`, `be-api-contract-guard`, `be-route-schema-doc-guard`, `be-test-generator`, `be-rls-tenant-isolation-guard` | A-1 – A-7 | Claude | done |
| 2 | The Close gates, the frontend map, the test report | flow | 1 | `be-kickoff-iteration` › Close | A-8 | Claude | done |

Route changes: [plans/route-changes.md](plans/route-changes.md). Tables and background work: none.

## 5. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green; `plans/test-report.md` and its
log row written; Status `frozen` in the last commit.

## 6. Verification

Integration tests on the real database that fail before the change and pass after; the same tests as the application role, which
row-level security applies to; a unit test for the decoration.

### Limit list — what can really happen after the fix

| Situation | Covered by |
| --- | --- |
| The person pressing Retry may not read the failed message (a payment receipt) | A-2, A-6 |
| A newer message went out, or the message was queued again, after the task opened | A-3 |
| A booking message the app stopped | A-4 |
| A page of many tasks | A-5 (one read) |
| Two people press Retry | the resend endpoint moves a failed message on once; the second is refused (unchanged) |
