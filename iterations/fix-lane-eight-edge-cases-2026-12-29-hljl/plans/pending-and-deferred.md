# Pending and deferred

Every bug of the brief is built. Left for later, each found by the reviews and named by no card:

| Item | What happens | Why not here |
| --- | --- | --- |
| A supplier credit's amount ([LE25](decisions.md)) | the unit rate is rounded to the paisa, then multiplied: a ₹100 pack of 3 credits ₹99.99, a ₹5 pack of 1000 credits ₹10 | it changes the rule a stored credit is checked by, and the website shows the same figure |
| Two check-ins of one new person at the same moment | both look for a patient file before opening one | not reproduced in five tries, and in the appointments lane's code |

## Old records a person has to look at

| Old record | Why the server cannot repair it | What a person does |
| --- | --- | --- |
| A batch received with an expiry in the year 2020 because the full year was typed (bug 87) | the digits that were cut are stored nowhere | opens the medicine and types the month printed on the pack |
| An item whose movements do not add up to its balance, that staff corrected by hand, or with small doses of a big pack, such as 10 ml of 750 ml (bugs 59, 60) | the repair changes only what the movements prove | counts it once in Stock check |

Deploy steps: none by hand. The two migrations lock the clinic stock tables until they commit — deploy off-peak.
While the previous release still serves, using or counting a third of a unit down to nothing can be refused; it works on the new one.
A rollback of the code has the same limit, so roll forward.
Sibling work: clinozy-fe's iteration of the same name.
