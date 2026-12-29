# Pending and deferred

| Old record | Why the server cannot repair it | What a person does |
| --- | --- | --- |
| A package cut to 1 with no trace left that it was one ([BF6](decisions.md), accepted by the user) | the bill, the price list and the audit log no longer show it | nothing: it still works in New treatment |
| An erased package that is not proven ([BF5, BF11](decisions.md)) | the sessions it had are not certain | checks the bill; the deploy's log names each one |
| An old package with no record of its sessions per unit ([BF22](decisions.md), accepted by the user) | its item changed and its sessions were edited since the sale | corrects its sessions after changing its units |
| A single treatment a connected app once set to 1 session again, its item grown since ([BF23](decisions.md), accepted by the user) | the audit log reads as a package cut to 1 | nothing: it shows on the Packages page |

| An erased package that is not proven: why | the public deploy log names the bill and the line only ([BF25](decisions.md)) | reads the reason in the database server's own log (`why it was left`), or checks the bill |

Deploy steps:

- Off-peak: two migrations hold the organization, bill, package and audit tables until they commit, so every request waits, not billing alone. Measured on a local database: 15 to 17 s and 3 to 5 s with 100,000 bought rows or lines.
- The list for a person needs the deploy's log level at `info` (the default). Copy it after the deploy.
- After a rollback of the app alone, the release before this one refuses a preference that starts with a number when a contact is saved again; nothing is lost.
- Later: a contract migration drops the guard of [BF24](decisions.md).
