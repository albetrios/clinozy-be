# fix-lane-seven-edge-cases-2026-12-29-pqqe — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 With only Adajan chosen and Adajan closed, the owner's Appointments (Agenda, Day, Week, Month), Tasks, Today, Payments and Medical payments show the open branches' records at once, without a reload; with two of three chosen, the one still open stays chosen. | `BRIEF.md:37` | — | — |
| A-2 The preferences read never answers a closed branch, for any role; closing or reopening a branch removes it from every member's saved choice. | `BRIEF.md:38` | — | — |
| A-3 Closing a branch with coming visits is a 409 that names the branch and the number, in the reader's language, and changes nothing; the branch drawer shows it at Status and keeps the draft. Past, cancelled, completed, no-show and deleted visits do not count; once the visits are moved or cancelled the branch closes. | `BRIEF.md:39` | — | — |
| A-4 A booking and a close at the same moment never leave a coming visit at a closed branch. | `BRIEF.md:40` | — | — |
| A-5 A front desk member and a doctor of a branch that is already closed see its visits, tasks, leads, bills and payments, and can move or cancel its visits. | `BRIEF.md:41` | — | — |
| A-6 A branch save that is refused for any reason leaves the team, the default people and every field as they were; a save that passes writes both. Invited and paused people stay on the team. | `BRIEF.md:42` | — | — |
| A-7 Every list that fails with nothing to show has the reason and "Try again" in place; "Try again" loads it; a list with rows on screen keeps them. Appointments' four views, Patients, Leads, Users, Branches, Medical and Clinic stock included. | `BRIEF.md:43` | — | — |
| A-8 Every record drawer that fails to load shows the error with "Try again", which opens the record once the server answers; a malformed id is "not found" and back to the list. | `BRIEF.md:44` | — | — |
| A-9 Save branch with a filled holiday, room or machine row saves it; with a half-filled row it stops at that row and saves nothing; when the row is refused after the branch was saved, the drawer stays open, says so and keeps the text. | `BRIEF.md:45` | — | — |
| A-10 In Arabic the Branches list shows "+91 98765 43210" and "5 Lake Road" as typed; every other place that prints a phone or an address does too. | `BRIEF.md:46` | — | — |
| A-11 A front desk member who opens a Medicines link lands in their first room and reads that the page is not open to them, without "connection dropped" and without Retry; a doctor who opens a Clinic stock link too. | `BRIEF.md:47` | — | — |
