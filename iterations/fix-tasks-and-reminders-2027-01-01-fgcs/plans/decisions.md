# fix-tasks-and-reminders-2027-01-01-fgcs — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2027-01-01 for this run: no questions, no stopping; take every decision (best long-term option), high-impact ones the safest that can be undone, and list each with its reason. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **TR1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — iteration 16 of the bug list, rewritten as `BRIEF.md` | 2027-01-01 | the user | RED |
| **TR2** — Branch | `claude/*` · `fix/tasks-and-reminders` | **`fix/tasks-and-reminders`** in both repositories, from the latest `main` | 2027-01-01 | the user | RED |
| **TR3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in first; then the pull request, and a squash merge once the required checks are green, this repository first | 2027-01-01 | the user | RED |
| **TR4** — Bug 125: how the task learns the new amount | read the amount at display · rewrite the open task's words at each run | **Rewrite an open or snoozed task's words at each run** for `payment_due` and `settle_by`, the two rules whose words carry money. The task keeps its id, owner, snooze and due; a finished task keeps its words (its history) | 2027-01-01 | standing answer | RED |
| **TR5** — Bug 134: when a bill's debt began (`anchor_at`) | the bill's last change (today) · the bill's creation · creation, or when it was last paid in full | **The bill's creation, or the moment its last `payment_due` task closed because it was paid in full**, whichever is later. A payment or an edit is the same debt: no second task, no second message to the patient. A bill due again after it was settled is a new debt | 2027-01-01 | standing answer | RED (! money, patients' messages) |
| **TR6** — Bug 134: a second reminder after some days | add a timed second reminder · one per bill | **One per bill** — a second reminder is a new feature; with the rule not on "Let Clinozy handle" the desk still sees the task while the due is open | 2027-01-01 | standing answer | AMBER |
| **TR7** — Bug 132: which follow-up date keeps `next_visit` away | any date (today) · a date still to come | **A date today or later** (clinic time). A passed date no longer blocks; a task a person closed with "Set follow-up date" stays closed for that visit as today | 2027-01-01 | standing answer | RED |
| **TR8** — Bug 133: which bookings keep a patient off re-targeting | any scheduled / confirmed (today) · from today on | **From today on** (clinic time), the same helper the task rules use. Old bookings are not changed or closed (past records stay as they are) | 2027-01-01 | standing answer | RED |
| **TR9** — Bug 129: the rating promise | build a rating check · change the words | **Change the words** in all 11 languages: "sends the question and closes the task; answers are read in the chat". Reading a rating answer is a new feature, out of scope | 2027-01-01 | standing answer | RED |
| **TR10** — Bugs 94, 99: where a name of a person who left comes from | one fetch per screen · one shared lookup | **One shared lookup on the website** (the team, plus the members who left from the existing `include_ended` read); pickers still list only the team. No server change | 2027-01-01 | standing answer | RED |
| **TR11** — Bugs 138, 141, 144 | change the server · the screens only | **The screens only** — the note and the text are already served | 2027-01-01 | standing answer | RED |
| **TR12** — Old data | repair old rows · let the next run correct them | **No migration:** the next rules run rewrites the open tasks' amounts, opens the missed `next_visit` tasks and the re-target leads; finished tasks and past bookings stay untouched | 2027-01-01 | standing answer | RED (! past records) |
| **TR13** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed, 0 changed | 2027-01-01 | standing answer | RED |
| **TR14** — Approval | approve · send back | **Approved** — "This is my go for all plan approvals" | 2027-01-01 | the user | RED |
