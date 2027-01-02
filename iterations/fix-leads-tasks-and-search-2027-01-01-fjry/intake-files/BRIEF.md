# Brief — Leads keep their team, tasks go to someone who can open them, search finds everyone, answers are kept

Iteration 21 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 123, 136, 137, 143, 167, 168, 170, 171, 172 and 175, by their number there.

## What changes

1. **Bug 123 — Adding a person to a lead adds only that person.** Pressing + or × on a lead's team changes that one person; people who joined meanwhile stay.
2. **Bug 136 — A call-back for an unhappy patient goes to someone who can work on it.** The visit's doctor gets it only while still active and able to see tasks; otherwise it goes to the Doctor list.
3. **Bug 137 — "Retry send" keeps your answer and note.** When the message is sent again and Clinozy closes the task at the same moment, the task shows the person's answer, the note and who did it.
4. **Bug 143 — A task done shows on the person's timeline**, for people who may see tasks, as the New task form says.
5. **Bug 167 — Undo after "Not interested", "Invalid" or "Lost" on a Booked lead works:** the lead opens again and is Booked again while its visit is live.
6. **Bug 168 — "Claim it" on a task uses the lead's own claim:** a lead a colleague holds or a closed lead is refused with a clear text; the old owner stays on the lead's team.
7. **Bug 170 — Search finds a patient behind many leads of the same name:** each role is asked only for people it may open; when there are more matches, the list says so.
8. **Bug 171 — Tasks move when their owner can no longer open them:** after a role change, a pause or a branch taken away, those tasks go to the role's list and keep "was <name>"; a task is never given to someone who cannot open it.
9. **Bug 172 — A person just added is found at once:** search answers are refreshed after every change to a lead, contact or booking, and when the search opens.
10. **Bug 175 — Refused Claim and Reopen speak plainly:** a normal date and time in the clinic's way and the holder's name, the lead's number without inner codes, and the row shows the new owner at once.

## Why

Front desk, counsellors and doctors lose team members on leads, miss urgent call-backs, lose their notes, cannot undo a slip, take a lead from a colleague without a word, do not find patients they are looking for, and read computer codes.

## Affected screens, entities and routes

- Screens: Leads (list, drawer, team), Tasks, Today, New task, Ctrl+K search, Write prescription finder, patient timeline
- Entities: lead, task, membership, contact, appointment, activity
- Routes: the lead team, status, claim and reopen routes; task resolve and reassign; the command search route; the membership update route; the activity list

## Rules

- At most ten people on a lead's team; the owner is never also listed as involved.
- Nobody can set Booked by hand when there is no live visit.
- The message of "Retry send" is sent once; a task whose message cannot be sent stays open; tasks that close by themselves keep "Done by Clinozy".
- Only one of two people claiming at once gets the lead; a free lead can still be claimed from its task; people without lead rights are refused.
- Roles without Leads never see a lead in search; front desk and owner see leads and patients in one list; the best match stays on top.
- A change between two roles that both see tasks moves nothing; tasks of a branch the person keeps stay with them.
- A timeline line about a task is shown only to people who may see tasks; patients never see it.
- Old visits keep the name of a doctor who left.

## Acceptance criteria

- [ ] A-1 A note written by a colleague meanwhile keeps them on the lead after + on another person; three quick + on slow internet save all three; × removes only that person
- [ ] A-2 A call-back from a bad check-in, a 1-star review or "Unhappy" on a feedback task for a removed, paused or task-less doctor goes to the Doctor list; an active doctor still gets it, urgent, same due time
- [ ] A-3 Retry send with a note: the note is saved, the Done list shows "Retry send" and the person; ten times never "Done by Clinozy"; the same for "Checked in", "Confirmed on call" and "No show"; the message is sent once
- [ ] A-4 Closing a task writes a line on the person's timeline; an accountant (no task rights) does not see it; the New task form's words are true
- [ ] A-5 Booked → Not interested / Invalid / Lost → Undo gives Booked, with no error; if the visit was cancelled meanwhile Undo gives Follow-up; the follow-up time comes back
- [ ] A-6 A lead claimed on Leads by one person is refused from the task for another with a clear text; a lost lead cannot be claimed from its task; after a claim from a task the old owner stays on the team; a free lead can be claimed from the task
- [ ] A-7 With 8 leads and 1 patient called Priya, the doctor, therapist, pharmacist and accountant find the patient; with more than 8 matches the list says there are more; a role without Leads sees no lead
- [ ] A-8 Counsellor → Accountant moves their open tasks to the Counsellor list; a pause moves them to the role's list; a branch taken away moves only that branch's tasks; assign refuses someone who cannot open the task; "was <name>" shows who had it
- [ ] A-9 A name searched, then added as a lead or contact, is found at the next search; a colleague's new person is found at the next opening; a deleted lead is no longer offered
- [ ] A-10 A refused claim shows a normal date and time and the holder; Reopen names the open lead only by its number with a button to open it; the row shows the new owner and no Claim button right after

## Out of scope

- The other bugs of the list; tasks already given to people who left before this change are handled only as the plan's decisions say.
