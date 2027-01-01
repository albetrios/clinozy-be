# fix-tasks-and-reminders-2027-01-01-fgcs — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Bug 125: part payment → the open task shows the new due after the next run; credit part settled → title shows what is left; paid in full → closes; task, bill and reminder agree; a finished task keeps its words | `BRIEF.md:39` | pass | `task-rules-true-words.integration.test.ts`: part payment rewrites the open task; snoozed task keeps snooze and owner; old open task corrected; credit settled in part |
| A-2 Bug 134: with "Let Clinozy handle", a part payment and a remark edit queue no new reminder; a second bill gets its own; two part payments at the same moment leave one reminder; a retried run queues nothing new | `BRIEF.md:40` | pass | `task-rules-true-words.integration.test.ts`: part payment and remark edit send no new reminder, second bill gets its own; two part payments saved at the same moment (two concurrent POST /app/payments) then two runs at once and a retry — one task, one reminder; paid in full then due again — one more reminder |
| A-3 Bug 132: old date + new visit + nothing booked opens the task; a date next week opens none; no date opens it; after "Set follow-up date" it does not come back before that date | `BRIEF.md:41` | pass | `task-rules-true-words.integration.test.ts`: old date + new visit opens; date next week / no date / date today; Set follow-up date stays away until the date and comes back after; 00:10 clinic-time guards |
| A-4 Bug 133: last visit 40 days ago + Scheduled booking 17 days ago → offered back; + booking tomorrow → not; + nothing → offered back; a second run makes no second lead | `BRIEF.md:42` | pass | `task-rules-true-words.integration.test.ts`: old Scheduled booking no longer blocks, tomorrow's does, no-consent patient gets nothing, a second run adds no lead |
| A-5 Bug 94 (clinozy-fe) | `BRIEF.md:43` | clinozy-fe | see clinozy-fe plans/acceptance.md |
| A-6 Bug 99 (clinozy-fe) | `BRIEF.md:44` | clinozy-fe | see clinozy-fe plans/acceptance.md |
| A-7 Bug 138 (clinozy-fe; the server's part here) | `BRIEF.md:45` | pass (server part) | `app-visit-edge-cases.integration.test.ts` A-1b (a session task's closing note hidden from Accountant and Marketing), A-1c (follow-ups and hand tasks: why, note, outcome, words, search and CSV), A-1d (no blind change of a hidden `why`, earlier words kept, nothing said hidden when nothing was); the screens: clinozy-fe plans |
| A-8 Bug 141 (clinozy-fe) | `BRIEF.md:46` | clinozy-fe | see clinozy-fe plans/acceptance.md |
| A-9 Bug 144 (clinozy-fe) | `BRIEF.md:47` | clinozy-fe | see clinozy-fe plans/acceptance.md |
| A-10 Bug 129 (clinozy-fe) | `BRIEF.md:48` | clinozy-fe | see clinozy-fe plans/acceptance.md |
