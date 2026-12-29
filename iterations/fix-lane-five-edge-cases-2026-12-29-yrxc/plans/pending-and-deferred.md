# Pending and deferred

| Item | Why | Where |
| --- | --- | --- |
| Bug 66 — packs of one medicine with different MRPs | the user's word: not in this lane ([LF4](decisions.md)) | stays Pending on the shared tracker |

Deploy steps: none by hand. The migration locks the medicine and order tables until it commits — deploy off-peak.
Sibling work: clinozy-fe's iteration of the same name.
