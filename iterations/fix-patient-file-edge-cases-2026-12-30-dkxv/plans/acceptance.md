# fix-patient-file-edge-cases-2026-12-30-dkxv — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 After opening Asha, then Bharat, and typing for Asha, Bharat's new prescription, smart note, team note, four clinical boxes and the treatment, check-in and review drawers are empty. | `BRIEF.md:56` | — | — |
| A-2 A save for Asha that is answered after Bharat's file opened is saved for Asha and leaves Bharat's file as it is. | `BRIEF.md:57` | — | — |
| A-3 Birth date to Age and Save, and Age to Birth date and Save, keep the birth; typing a new one changes it; clearing a filled box clears it. | `BRIEF.md:58` | — | — |
| A-4 A second person's edit of the same patient made meanwhile is never overwritten unseen. | `BRIEF.md:59` | — | — |
| A-5 With three medicines and an advice typed, Repeat last Rx and a kit keep them, add only what is missing, once, also on a double click; an empty prescription is filled as before. | `BRIEF.md:60` | — | — |
| A-6 After a fully billed peel, a peel from a check-in is planned and the page says "1 added to suggestions"; one still planned or billed in part is not doubled, also from two check-ins at once, and the page says it was already in the plan. | `BRIEF.md:61` | — | — |
| A-7 A penicillin allergy warns for amoxiclav and co-amoxiclav, a sulfa allergy for cotrimoxazole and co-trimoxazole; Doxy 100 does not warn. | `BRIEF.md:62` | — | — |
| A-8 A `.jfif` photo is saved; a name with ".." says "Rename the file and try again"; a text file named .jpg says why; Retry shows only for a failure that can pass. | `BRIEF.md:63` | — | — |
| A-9 Front desk opens Edit patient from the list and from every page of the file; Front desk and Marketing open Log a review; after saving they are back where they were. Accountant still cannot edit; Front desk still cannot open Clinical notes. | `BRIEF.md:64` | — | — |
| A-10 An allergy written in New patient, Edit patient or Rx check shows in the file, the side panel and the red band, warns on a matching medicine, and stops when removed. Accountant and Marketing do not see it. | `BRIEF.md:65` | — | — |
| A-11 An old patient reads "Not asked yet"; one marked "No known allergies" reads so; the two never stand together, also when two people save at once. | `BRIEF.md:66` | — | — |
| A-12 A draft has no Print in the list or in the drawer, and its preview and any paper made from it say DRAFT; an approved one prints without the word. | `BRIEF.md:67` | — | — |
| A-13 Front desk sees phone, age, address, consents, next visit and dues; Pharmacist sees phone, age and consents; Accountant keeps the short panel; Marketing sees the person, and no visit or dues; Doctor and Counsellor are unchanged. | `BRIEF.md:68` | — | — |
| A-14 Staff of one branch read "Nothing due at your branch" and "No invoices at your branch"; staff who see every branch read the full due, or "All paid · nothing due"; a one-branch clinic reads as before. | `BRIEF.md:69` | — | — |
