# Background requirements

The list of background work is [worker-changes.md](../worker-changes.md). Every rule below runs inside the rules run, under its run lock.

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `background.payment-words-follow-bill` | CHANGED | An open or snoozed `payment_due` / `settle_by` task says what is still owed | `BRIEF.md:7` |
| `background.one-reminder-per-bill` | CHANGED | One `payment_due` task and reminder per debt of a bill; payments and edits are the same debt | `BRIEF.md:8` |
| `background.next-visit-passed-follow-up` | CHANGED | Only a follow-up date today or later keeps `next_visit` away | `BRIEF.md:9` |
| `background.retarget-future-bookings` | CHANGED | Only a booking from today on keeps a lapsed patient from re-targeting | `BRIEF.md:10` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `background.payment-words-follow-bill` | words written once | words follow the record while open | TR4 |
| `background.one-reminder-per-bill` | a new task and reminder after each payment or edit | one per debt | TR5 |
| `background.next-visit-passed-follow-up` | any follow-up date blocks for ever | a passed date no longer blocks | TR7 |
| `background.retarget-future-bookings` | a forgotten past booking blocks for ever | only today on | TR8 |
