# fix-printed-doses-and-dates-2026-12-29-pmzw — acceptance

The server's half; the website's criteria are in clinozy-fe, same iteration.

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-4 The paper is the same for every role, with the phone of the patient's own branch; the rest of the branch stays unreadable | `BRIEF.md` › A-4 | pass | `app-printed-doses` › "answers every role for a branch they do not work at, with nothing else of it", "answers for a closed branch"; live: doctor, therapist and owner print the same footer |
| A-6 The new owner has one unread notification with the person's name that opens the lead; oneself none; the old owner stays involved, the hold starts again | `BRIEF.md` › A-6 | pass | `app-printed-doses` › "a new lead owner is told": a double click, two people at once, the lead's task, another branch; live: the notice opened the lead |
| A-8 One count of days; an older note is returned as it was written | `BRIEF.md` › A-8 | pass | `app-printed-doses` › "still takes and returns a line whose days are only in its note", "keeps the days when a tab from before the field saves the draft"; live: 7 days in Hindi, repeated in English, saved as 10 |
| A-10 A 200-letter note with 30 days is saved | `BRIEF.md` › A-10 | pass | `app-printed-doses` › "keeps the days apart from a note of 200 letters" |
