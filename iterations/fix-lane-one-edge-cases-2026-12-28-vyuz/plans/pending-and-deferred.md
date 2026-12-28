# Pending and deferred

No code path is left for later: the three items first deferred are built ([LO29](decisions.md)). Two kinds of old
record cannot be repaired by the server, because the right value is stored nowhere ([LO35](decisions.md)):

| Old record | Why the server cannot repair it | What a person does |
| --- | --- | --- |
| A package whose lowered sessions came back before this fix (bug 2) | the lowered number was overwritten, and the audit log keeps the field's name, not its value | lowers the sessions once more; they now stay |
| A bill saved with a far-away date, such as the year 9999 (bug 11) | the real date was never sent | the connected app sends the right date |

Deploy steps: none by hand. The two migrations lock the money tables until they commit — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name (bug 1 on the ledger row).
