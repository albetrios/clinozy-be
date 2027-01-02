# fix-task-names-its-failed-message-2027-01-02-daxm — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The owner's instruction for this run: a standing go for plan approvals, reviews and normal steps; decide everything else, take the
best long-term option and record each decision.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **FM1** — Baseline, intake, branch, process, push | — | Baseline `none`, no drop (a review finding on bug 104); a `fix` run **lite**, since `fix-privacy-prices-and-messages-2027-01-01-lotj` is frozen and a correction is a new fix; branch `fix/task-names-its-failed-message`; push once, after the freeze | 2027-01-02 | Claude (standing go) | RED |
| **FM2** — how Retry finds its message | the website picks the latest sent message from the activity list · the server names it on the task | **The server names it**: the list leaves out entries the reader may not read, so the website took an older message for the latest and would have sent it to the patient | 2027-01-02 | Claude (standing go) | RED |
| **FM3** — one definition | a second query beside the rule · one shared SQL definition | **One**: `FAILED_LAST_MESSAGE` (the join, the condition, the id) serves the rule and the read, so the two cannot drift | 2027-01-02 | Claude (standing go) | RED |
| **FM4** — a message the reader may not read | null for them · the id for everyone | **The id for everyone who reads the task**: an opaque id carries no content; with null the screen could not tell "nothing to send" from "not yours to send". The resend keeps its own check and answers 404 | 2027-01-02 | Claude (standing go) | RED |
| **FM5** — which outputs | every output of a task | The list, get, create, change, snooze, resolve, reassign and restore routes, and the CSV export (it writes a column per field). Null on every other rule and once the message no longer qualifies | 2027-01-02 | Claude (standing go) | RED |
| **FM6** — a done task | the latest failure, as on an open one · none | **None** (the review): a message that failed after the task was closed is not what it was about, and a done task has nothing to resend. Snoozed tasks keep the id — Retry is offered there | 2027-01-02 | Claude (standing go) | SCOPE |
