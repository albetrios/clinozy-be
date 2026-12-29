# Pending and deferred

No code path is left for later.

| What stays | Why | What a person does |
| --- | --- | --- |
| Past credits of ₹0 or without the GST, and received orders whose extras miss it | the user's answer (MS4) | voids a wrong credit and returns the stock again |
| Old extras of another medicine on a "GST on top" order | nothing stored proves which was meant (MS19) | edits the batch's rate |
| Half a paisa a pack on odd prices; free packs at the full rate | the user's answers (MS5, MS6) | — |

Deploy: the server first, then the website, which asks open old pages to update (MS20). The two migrations hold the
medicine store's tables until they commit: deploy at a quiet hour. Once a rollback to v9.7.2 is ruled out, one migration
drops the two triggers, with `MedicinesRepository.markCostsWithGst` (`docs/reference/data/migrations.md`).
Sibling work: clinozy-fe's iteration of the same name.
