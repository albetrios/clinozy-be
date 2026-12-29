# fix-lane-six-edge-cases-2026-12-29-ddez — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Marketing sees the call-back and the aftercare task of a "Chemical peel for acne scars" without that name — in the list, the drawer, the CSV and a search for it — with "Hidden for your role"; the Owner, Doctor, Therapist and Front desk read it; a reason a person typed is shown to all. | `BRIEF.md:37` |  |  |
| A-2 A 1-star review deleted, a 1-star review corrected to 5 and a "Worse, 2" check-in corrected to "Better, 9" leave no open call-back; corrected to 2 stars the task says 2/5; the undo of the delete, and of the patient's delete, brings the call-back back — but not one a person finished. | `BRIEF.md:38` |  |  |
| A-3 After a finished Confirm task a note on the visit opens no new one, nor for Has arrived and Rebook; a moved visit and one brought back after a cancel are asked again; a remark on a session does not reopen its finished aftercare call, a new day for the call does. | `BRIEF.md:39` |  |  |
| A-4 With the doctor suspended, a new booking, a move, a copy and bringing back a cancelled visit are refused naming the doctor, and no free times are offered; a note still saves; with another doctor the move saves; with the doctor active again all of it works. The Reschedule form says the doctor is not active and asks for another one. | `BRIEF.md:40` |  |  |
| A-5 Check in and Undo leaves an Unconfirmed visit Unconfirmed and a Confirmed one Confirmed, on the server and on the card. | `BRIEF.md:41` |  |  |
| A-6 A walk-in whose check-in was undone, moved to 4:00 PM of another day, takes 4:00 PM off the free times; a second booking there, and a second moved walk-in, are refused as taken. | `BRIEF.md:42` |  |  |
| A-7 `/appointments?date=9999-12-31` opens the page with no error; the server answers 400 to that date and lists 31 Dec 2199. | `BRIEF.md:43` |  |  |
| A-8 A task with a typed note asks "Discard changes?" on ×, Close, the backdrop, Esc, Back and a link that leaves it; Keep editing keeps the note; without a note it closes at once; picking an outcome, a snooze or a delete does not ask. | `BRIEF.md:44` |  |  |
| A-9 Moved walk-ins of before the fix hold their time after the migration, unless another booking has it; call-backs of deleted and corrected records close on the next round; a re-run changes nothing. | `BRIEF.md:45` |  |  |
