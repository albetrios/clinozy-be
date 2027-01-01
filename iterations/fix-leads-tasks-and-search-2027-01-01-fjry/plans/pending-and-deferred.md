# Pending and deferred

| Record | Why the server does not | What a person does |
| --- | --- | --- |
| A task on someone who cannot open it, from before this change | nothing to do by hand: the next task-rules run moves it to its role's list ([LT14](decisions.md)) | nothing; it shows in the role's list within the hour of the release |
| A lead's team that lost a person before this change | the old list was saved as it was sent; who was dropped is not recorded | adds them again with + |
| A task answer the rules closed before this change ("Done by Clinozy") | the note and the words never reached the server | nothing; new answers are kept |
| A removed, paused or role-changed member on the demo clinic | the demo plan has one seat, so no second member can be made live ([LT16](decisions.md)) | proven by integration tests |
| The cards' live replays and pictures (A-1 – A-10) | the demo clinic is replayed on the test site after merge; the tests prove each card ([acceptance](acceptance.md)) | replays them on the test site after merge |
| The website before this change | it still sends the whole team list and ignores `details`; both keep working | releases the website right after the server; the old page reloads itself |
| A paused member's running lead hold | pausing moves the member's tasks (A-8) but keeps their lead holds until they end; whether a pause should also release leads is a product choice outside this iteration (pre-merge verifier note) | a later iteration, if the owner wants it |

Deploy steps: none by hand; no migration. Release the website right after the server. Sibling work: clinozy-fe's iteration
of the same name; merge this repository first ([LT3](decisions.md)).
