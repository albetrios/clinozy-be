# Pending and deferred

No code path is left for later. What a person decides:

| Record | Why the server does not | What a person does |
| --- | --- | --- |
| Two old plan lines for one service that say different things (quantity, price, why, visit, check-in) | either may be the one meant ([LF26](decisions.md)) | removes or declines one in the plan |
| A plan line whose bill was deleted, beside a newer line for the same service | both were asked for ([LF25](decisions.md)) | declines one |
| A session recorded on a file that was deleted, whose package moved to the newer file | a deleted file's sessions stay on it ([LF7, LF27](decisions.md)) | to undo that session: deletes the newer file, brings the old one back, undoes it there |

Deploy steps: none by hand. The migration locks five patient and bill tables until it commits — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name; merge this repository first.
Another lane: bug 12 (a check-in's text in the task list).
