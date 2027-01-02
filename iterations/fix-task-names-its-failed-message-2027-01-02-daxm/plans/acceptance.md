# fix-task-names-its-failed-message-2027-01-02-daxm — acceptance

The server's half; the website resends by the field in clinozy-fe (`fix-privacy-prices-and-messages-2027-01-01-lotj`).

Tests: **F** = `src/domains/app/sub-domains/tasks/__tests__/integration/task-failed-message.integration.test.ts`, **U** =
`src/domains/app/sub-domains/tasks/__tests__/unit/tasks-failed-message.rules.unit.test.ts`.

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Every route that answers a task, and the CSV, names the latest failed message | FM2, FM5 | pass | F "names the latest failed message, on every route that answers a task", and the restore in "is null on every other task…" — fails before, passes after |
| A-2 A payment receipt is named to a member without payment:read, whose list shows only an older failed message | FM4 | pass | F "names a payment receipt to a member without payment:read…" — fails before, passes after |
| A-3 Null once a newer message was delivered, once the message is queued again, and on a done task, also after a later failure | FM5, FM6 | pass | F "is null once a newer message was delivered"; F "refuses the resend…" (its last step); F "names the latest failed message…" (its done steps) |
| A-4 Null for a reminder the app stopped; null on every other task | FM5 | pass | F "is null when the latest message is a reminder the app stopped", "is null on every other task…"; U |
| A-5 One read of the messages per page, none without such a task | FM3 | pass | F "a page reads the messages once, however many tasks it holds" — counted on the SQL |
| A-6 The resend of a message the member may not read is a 404, and no other message is queued | FM4 | pass | F "refuses the resend of a message the member may not read, and queues no other one" |
| A-7 Another organization's message is never answered | FM3 | pass | F "never answers another organization's message"; the file also passes as the application role (`pnpm test:rls-role`) |
| A-8 The Close gates green | be-kickoff-iteration › Close | pass | `ci:local --selected`, `test:rls-role:changed` (927 tests) and `sonar:scan` green on `dd811db5`; AS-BUILT row 2 |
