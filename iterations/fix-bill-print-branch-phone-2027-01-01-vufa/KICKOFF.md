# fix-bill-print-branch-phone-2027-01-01-vufa — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-bill-print-branch-phone-2027-01-01-vufa` (type `fix`, topic `bill-print-branch-phone`, Process `lite`) |
| Mode | initial — Baseline `none` ([BP1](plans/decisions.md)) |
| Baseline | `none` |
| Intake | no drop — the contract came with the task ([BP1](plans/decisions.md)) |
| Date | 2027-01-01 |
| Branch | `fix/bill-print-branch-phone` ([BP1](plans/decisions.md)) |
| Sibling | clinozy-fe builds the print against the same contract in parallel (bug 76) |

## 2. Goal and scope

**Goal.** A bill prints its own branch's phone, whoever prints it and whatever became of the branch, without a second read.

**In scope:** `branch_phone` on every invoice output ([BP2](plans/decisions.md), [BP6](plans/decisions.md)): the type, the
serializer, one read per page in the invoice rules' `decorate` through the branches service ([BP4](plans/decisions.md)), the
route descriptions and the OpenAPI record schema, the examples, the docs. **Out of scope:** `GET /app/branches/{branch_id}/contact`
stays as it is (a prescription's paper still reads it); no table, migration or background work.

## 3. Locked decisions

[BP1 – BP7](plans/decisions.md).

## 4. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 76: `branch_phone` on every invoice — the test first (fails), then the port, the branches service read, `decorate`, the types, the serializer, the route schemas, the OpenAPI record and examples, `pnpm docs:all` | feature | — | `/be-build-requirement`, `be-api-contract-guard`, `be-route-schema-doc-guard`, `be-test-generator`, `be-tsdoc-export-guard` | A-1 – A-6 | Claude | planned |
| 2 | The Close gates, the frontend map, the test report | flow | 1 | `be-kickoff-iteration` › Close | A-7 | Claude | planned |

Route changes: [plans/route-changes.md](plans/route-changes.md). Tables and background work: none.

## 5. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green; `plans/test-report.md` and its
log row written; Status `frozen` in the last commit.

## 6. Verification

An integration test on the real database that fails before the change and passes after (logs kept); a unit test for the null arm;
one read per page counted with a spy on the branches service.

### Limit list — what can really happen after the fix

| Situation | Covered by |
| --- | --- |
| The bill's branch is not one the reader works at | A-1 |
| The bill's branch is closed since | A-2 |
| A page of bills across several branches | A-4 (one read, both branches) |
| The branch's phone changes after the bill | read live (BP3) — the print shows today's phone |
| A branch without a phone | cannot exist today (`NOT NULL` + check); null arm unit-tested (BP5) |
| Double click on print, a slow network | the website's; no second read is needed any more (BP2) |
