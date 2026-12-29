# fix-uploads-search-and-task-answers-2026-12-29-qmvp — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: ask only about high-impact choices the project cannot settle, decide the
rest (the best long-term option) and list it. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **UA1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user | RED |
| **UA2** — Branch | `claude/*` · `fix/uploads-search-and-task-answers` | **`fix/uploads-search-and-task-answers`** in both repositories, from the latest `main` | 2026-12-29 | the user | RED |
| **UA3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in first; then the pull request, and a squash merge once the required checks are green, this repository first | 2026-12-29 | the user | RED |
| **UA4** — Bug 16: how a member without `upload:manage` uploads | grant `upload:manage` to every role · a new permission · the record's own right | **The record's own right.** `upload:manage` also reads and deletes other people's uploads; a new code needs a grant in every clinic and every custom role. The record's right is already held, by custom roles and API keys too, and needs no migration of grants | 2026-12-29 | standing answer | RED |
| **UA5** — Bug 16: which records | photos and reports only · every record that takes files | **Every one:** photos and reports (`patient:update` + `patient:clinical_record:read`), reviews, payments, contact messages. The same refusal hit a bill photo and a review screenshot | 2026-12-29 | standing answer | RED |
| **UA6** — Bug 16: which upload actions | all · request and confirm of one's own `organization-file` | **Request, and confirm of one's own.** Reading, deleting, the logo and somebody else's upload keep `upload:manage` | 2026-12-29 | standing answer | RED |
| **UA7** — Bug 16: two-step sign-in and API keys | own check · the shared one | **The shared check** (`assertOrganizationPermission`) runs on the codes that admit the caller, so key scopes, the two-step rule and the audit of a refusal stay as they are | 2026-12-29 | standing answer | RED |
| **UA8** — Bug 16: a file sent and never added to a record | sweep · leave | **Leave,** as today for an Owner: the caps bound what is pending, the rate limit what is sent. A sweep of confirmed files no record names is its own change ([pending](pending-and-deferred.md)) | 2026-12-29 | standing answer | AMBER |
| **UA9** — Bug 18: tasks closed by the bug | bring back the last 30 days · leave them closed | **Bring back the last 30 days** — asked and answered on 2026-12-29 | 2026-12-29 | the user | RED |
| **UA10** — Bug 18: which tasks the repair opens | any person's close · the ones the records prove | **Closed by a person as "Rebooked" or "Book next visit"** (in any of the eleven languages), nothing booked since, and what the rule itself asks still true. The rules close a task again by themselves when that stops being true | 2026-12-29 | standing answer | RED |
| **UA11** — Bug 18: other answers that opened a form | repair too · leave | **Leave:** "Move to another slot", check-ins and reviews are past their day, and a hand-made task's record is not provable | 2026-12-29 | standing answer | AMBER |
| **UA12** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed, 2 changed in who may call them | 2026-12-29 | standing answer | RED |
| **UA13** — Approval | approve · send back | **Approved** — "This is my go for all plan approvals" | 2026-12-29 | the user | RED |
| **UA14** — Review: a visit booked after the answer, then missed or cancelled | bring the task back · leave it closed | **Leave it closed:** the answer was true. No visit made since the task, whatever became of it, is the proof (narrows UA10) | 2026-12-29 | Claude (review) | SCOPE |
| **UA15** — Review: the owner of a task left the clinic | their task · the front desk's queue | **The front desk's queue,** the two rules' own; nobody would see it otherwise | 2026-12-29 | Claude (review) | SCOPE |
| **UA16** — Live test: the rules close a task because its booking was saved, before the answer "Rebooked" comes | leave "Done by Clinozy" · let the answer complete it | **Let it complete the close,** when the website says the answer's record was just saved (`record_saved`, a new optional field): the words, the note and who did it are kept. Without the field, or on a person's close, a `409` as today | 2026-12-29 | Claude (live test) | SCOPE |
