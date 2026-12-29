# Pending and deferred

Every bug of the brief is built. Left for later, found on the way and named by no card:

| Item | What happens | Why not here |
| --- | --- | --- |
| Permission cache: a waiting request does not notice that the one it waits for is done | one person sends two requests at the same moment and the first deletes a role: the second can take about 14 seconds | not one of the bugs, and in the cache every request uses; `permission-cache.service.ts`, `waiter_fell_through_to_recompute` |
| Most notification types have no sender yet (billing, security, system, webhook) | their switches say whether such a notice would go out | the notices themselves are features |
| The route success gate can lose a recording | `route-status-observer.ts` names its file by process number and counter; numbers repeat in a long run, and one file then replaces another. Seen once: two passkey routes read as uncovered, and covered when their test ran again | a weakness of the test harness that was there before; a random name in the file cures it |
| Push messages when Clinozy is closed | Desktop works while Clinozy is open in a tab | out of scope in the brief |

## Old records a person has to look at

The migration names each in the deploy log (`left for a person: …`):

| Old record | Why the server cannot repair it | What a person does |
| --- | --- | --- |
| A clinic whose owner deleted their account, or has no membership left | nobody can tell who should own it | chooses the owner with the clinic |
| A member on a deleted role whose name another role has | two roles cannot share a name | gives the member a role in Settings › Users |

What a removal cleared (API keys, branches, tasks of a removed owner) is not brought back.

Deploy steps: none by hand. The migration locks four tenancy tables until it commits — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name. The server goes first; the old website works with it.
