# fix-lane-four-edge-cases-2026-12-29-ssrp — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Front desk, Accountant and Marketing read a patient's ideas: no word of a note or complaint, only "From the doctor's notes" with the service; Doctor and Owner read the reason as before | `BRIEF.md:36` |  |  |
| A-2 An idea added to the plan by the doctor: Front desk, Accountant and Marketing read the line without its "why"; the Doctor reads it | `BRIEF.md:37` |  |  |
| A-3 "Hair fall since 3 months" with Laser hair removal listed before PRP for scalp gives PRP for scalp; with hair removal alone, no hair idea | `BRIEF.md:38` |  |  |
| A-4 "Constant itching on legs", "Skin thinning after steroid cream" and "No acne" give no idea; "Tan on arms", "Hairfall" and "Losing hair" do | `BRIEF.md:39` |  |  |
| A-5 After two visits for a laser that is not hair removal, no hair-removal package is suggested | `BRIEF.md:40` |  |  |
| A-6 A deleted patient's approved prescription and sessions are in no clinic-wide list nor its count; after a restore they are back | `BRIEF.md:41` |  |  |
| A-7 Sessions 1, 2, 3; 2 undone; the next is 2 and the one after 4 — no number twice, one after another and at the same moment | `BRIEF.md:42` |  |  |
| A-8 A session billed to a package later takes a free number too | `BRIEF.md:43` |  |  |
| A-9 "Copy as next session" on session 1 of 3 records session 4 | `BRIEF.md:44` |  |  |
| A-10 Five adds of one service at the same moment: one saved, the rest `409 suggestion_exists`; with a check-in among them, still one line | `BRIEF.md:45` |  |  |
| A-11 Deleting a patient with 4 unused sessions says so before the delete, at 375 and 1440 px; one with none shows nothing new | `BRIEF.md:46` |  |  |
| A-12 After the delete, New patient on the same mobile and a check-in each open a file that holds the 4 sessions | `BRIEF.md:47` |  |  |
| A-13 The old file restored after the newer one was deleted holds the sessions, those used meanwhile counted | `BRIEF.md:48` |  |  |
| A-14 New patient on a deleted patient's mobile offers "Reopen file" to who may, and the reopened file has its history and sessions | `BRIEF.md:49` |  |  |
| A-15 A person whose deleted file still has unused sessions cannot be removed from the contacts | `BRIEF.md:50` |  |  |
| A-16 Old records: sessions sharing a number, doubled plan lines and sessions left on a deleted file are repaired by the deploy; a second run changes nothing | `BRIEF.md:51` |  |  |
