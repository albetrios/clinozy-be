# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.close-needs-no-coming-visits` | NEW | A branch closes only when no coming visit is left at it, whatever is booked at the same moment | `BRIEF.md:8` |
| `operations.branch-and-team-together` | CHANGED | A branch and its team are saved together or not at all | `BRIEF.md:9` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.close-needs-no-coming-visits` | closes silently | refused with the number | LS5, LS6, LS9 |
| `operations.branch-and-team-together` | two requests, the first stays when the second is refused | one request, one transaction | LS11, LS12 |
