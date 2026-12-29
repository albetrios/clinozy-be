# Pending and deferred

| Item | Why | Where |
| --- | --- | --- |
| Bug 66 — packs of one medicine with different MRPs | nothing to change here: a sale already bills each pack at its own MRP ([LF26](decisions.md)) | the screen is fixed in clinozy-fe's iteration of the same name |

Deploy steps: none by hand. The migration locks the medicine and order tables until it commits — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name.
