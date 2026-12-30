# Pending and deferred

| Record | Why the server does not | What a person does |
| --- | --- | --- |
| People kept by bug 31 before the fix | a dropped removal was never told to the server | looks once through Users and removes who should be gone |
| A permission that came back through bug 35 before the fix | the audit log holds each saved list, not what was meant | looks once through Roles & access |

Deploy steps: none by hand; release the website right after the server. Sibling work: clinozy-fe's iteration of the same name; merge this repository first.
