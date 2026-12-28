# Pending and deferred

| Item | Why it waits | Where it goes |
| --- | --- | --- |
| Deleting a supplier bill's payment after its supplier or vendor was deleted makes the purchase owed again under a deleted one ([LO27](decisions.md)) | not in the bug list; needs its own rule (refuse, or bring the supplier back) | a later `fix` iteration |
| A package whose service's validity days changed after the sale keeps its end date when the bill's date moves ([LO10](decisions.md)) | telling it from a hand-set date needs a stored flag | a later `change`, if clinics meet it |
| Bills whose undone payment was deleted before this fix still show the wrong due amount | out of scope in the brief; a repair needs each clinic's records | the owner's decision |

Deploy steps: none. Sibling work: clinozy-fe's iteration of the same name (bug 1 on the ledger row).
