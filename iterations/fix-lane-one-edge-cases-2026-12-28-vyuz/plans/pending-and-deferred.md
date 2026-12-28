# Pending and deferred

No code path is left for later: the three items first deferred are built ([LO29](decisions.md)). Four kinds of old
record cannot be repaired by the server, because the right value is stored nowhere ([LO35](decisions.md)) or two readings are possible ([LO32](decisions.md)):

| Old record | Why the server cannot repair it | What a person does |
| --- | --- | --- |
| A package whose lowered sessions came back before this fix (bug 2) | the lowered number was overwritten, and the audit log keeps the field's name, not its value | lowers the sessions once more; they now stay |
| A bill saved with a far-away date, such as the year 9999 (bug 11) | the real date was never sent | the connected app sends the right date |
| A bill moved to another patient while a refund, or the first patient's payment by credit, was on it (bug 10) | a mistake and a deliberate correction look the same | checks the bill; the deploy's log names each one |
| A bill, purchase or credit with more live payments than it is for | which payment is the extra one is a person's call | deletes the extra payment; the deploy's log names each one |

Deploy steps: none by hand. The two migrations lock the money tables until they commit — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name (bug 1 on the ledger row).
