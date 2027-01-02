# fix-privacy-prices-and-messages-2027-01-01-lotj — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-privacy-prices-and-messages-2027-01-01-lotj` (type `fix`, topic `privacy-prices-and-messages`) |
| Mode | initial — Baseline `none` ([SP1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `59ee8f206b84` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/privacy-prices-and-messages` ([SP2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-privacy-prices-and-messages-2027-01-01-lotj/` — bugs 98, 110, 112, 113, 126, 161, 164 and the website's half of 104, 178 and 182 |

## 2. Goal and scope

**Goal.** A stopped message stays stopped, everybody reads the price the bill takes, and a free session is promised only where it is given.

**In scope:** the server half of bugs 104, 178 and 182. **Out of scope:** `BRIEF.md` › Out of scope; the other bugs are the website's.

## 3. Locked decisions

- [SP4, SP5](plans/decisions.md) — stopped messages. [SP6](plans/decisions.md) — billed price. [SP7, SP8](plans/decisions.md) — free sessions.
- [SP3](plans/decisions.md) push policy; [SP9](plans/decisions.md) route review final; [SP10](plans/decisions.md) approved.

## 4. Features and order

1. `stopped-messages-and-billed-prices` (flow) — [story](plans/features/stopped-messages-and-billed-prices/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 104: a stopped booking message is not sent again (RC-1) | feature | — | `/be-build-requirement`, `be-i18n-message-guard` | A-4 | Claude | open |
| 2 | Bugs 178 and 182: the price billed today; free sessions only on session items (RC-2 – RC-4) | feature | — | `/be-build-requirement`, `be-api-contract-guard` | A-7, A-8 | Claude | open |
| 3 | The cards' steps on the running app; reviews and gates | flow | 1, 2 | `be-kickoff-iteration` › Close | all | Claude | open |

Rows 1 and 2 touch separate files and run at the same time.

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.lower-price` | [requirements/access.md](plans/requirements/access.md) |
| `realtime.cancel-and-retry` | [requirements/realtime.md](plans/requirements/realtime.md) |
| `data.old-offers` | [requirements/data.md](plans/requirements/data.md) |
| `quality.old-tabs` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None waiting.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; every situation of the limit list proven; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close
gates green; `plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; integration tests with real saves at the same moment, unit tests beside the changed files,
and the cards' own steps on the running app.

### Limit list — what can really happen after the fix

| Bug | Situations |
| --- | --- |
| 98 | two people save the same photo (the bug itself); a read again after an upload, every 5 minutes and on focus; Reload after a 409 |
| 104 | two people at once (a cancel and a Retry saved at the same moment); double click Retry; Retry after a reload or from a tab opened before the fix; messages stopped before the fix; a no-show and a move; a real failure |
| 110 | the status moving at midnight (the server's answer decides); double click Resume |
| 112 | an offering switched off while the chat is open (old information on screen) |
| 113 | none of the people or time situations — it only writes text; the cases are the screen languages |
| 126 | the next patient (hidden again); old history lines and the server's lines; roles without payment access; the Leads chat |
| 161 | the next patient; the Leads and booking chats; Call and WhatsApp |
| 164 | a file from a check-in and a later lead (old data); a lead closed while the file is open; a role without lead access; a lead of another branch |
| 178 | other roles (the lowest price visible or not); offers of one branch; an offer that starts or ends today; offerings and offers made before the change |
| 182 | offers saved before the change that name a product; an offering whose kind changes after an offer names it |
