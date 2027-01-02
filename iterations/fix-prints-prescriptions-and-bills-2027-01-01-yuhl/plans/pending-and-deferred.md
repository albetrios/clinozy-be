# Pending and deferred

| Record | Why the server does not | What a person does |
| --- | --- | --- |
| Receipt messages already written for a used credit (bug 210) | past records are never rewritten ([SB7](decisions.md)); they only wait in the queue | nothing: none was sent |

Deploy steps: none by hand, no migration; release the website right after the server. Sibling work: clinozy-fe's iteration of the same name; merge this repository first.
