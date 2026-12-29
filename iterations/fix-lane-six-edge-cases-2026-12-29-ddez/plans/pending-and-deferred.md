# Pending and deferred

Every bug of the brief is built. Left as it is, named by no card:

| Item | What happens | Why not here |
| --- | --- | --- |
| A finished "Collect the due" or claim task ([LS11](decisions.md)) | a change to its bill can ask again, as before | the money still due did change; no card names it |
| The clinic's time zone changes ([LS29](decisions.md)) | a finished aftercare call may be asked once more | every due moment moves with the zone |

## Old records a person has to look at

| Old record | Why the server cannot repair it | What a person does |
| --- | --- | --- |
| A moved walk-in whose time another booking holds (bug 37) | only the clinic knows which of the two keeps the time; the deploy log says how many | moves one of the two |
| A visit checked in before this release and undone after it (bug 34) | the status it had was stored nowhere; it reads Unconfirmed | presses Confirm if they had confirmed |

Deploy steps: none by hand. The two migrations lock the appointments table until they commit — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name; deploy the server first.
