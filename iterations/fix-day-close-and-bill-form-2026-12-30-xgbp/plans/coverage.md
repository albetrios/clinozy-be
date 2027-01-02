# fix-day-close-and-bill-form-2026-12-30-xgbp — coverage

## Coverage

| Source | Item | Requirement | Feature | Acceptance | Status |
| --- | --- | --- | --- | --- | --- |
| `BRIEF.md` › 76 | a bill prints its own branch | `access.branch-print`, `data.bill-gstin` | day-close-and-bill-form | A-3 | covered |
| `BRIEF.md` › 77 | a day with money is never forgotten | `data.carried-opening`, `background.day-close-auto-close` | day-close-and-bill-form | A-4 | covered |
| `BRIEF.md` › 79 | a give-back can be undone | `operations.undo-give-back` | day-close-and-bill-form | A-6 | covered |
| `BRIEF.md` › 80 | the close checks what the person saw | `operations.close-on-seen-cash`, `quality.close-concurrency` | day-close-and-bill-form | A-7 | covered |
| `BRIEF.md` › 81 | reopen is for today and yesterday | `access.reopen-window`, `data.close-figures`, `background.day-close-auto-close` | day-close-and-bill-form | A-8 | covered |
| `BRIEF.md` › 82 | a day that closed itself shows its gap | `data.close-figures` | day-close-and-bill-form | A-9 | covered |
| `BRIEF.md` › Rules | closed days, recounts and old bills never change | `quality.past-records`, `quality.close-concurrency` | day-close-and-bill-form | A-4, A-7, A-8 | covered |
| `BRIEF.md` › 74, 75, 78 | website only — clinozy-fe, same iteration | — | — | A-1, A-2, A-5 | covered |
| `BRIEF.md` › Out of scope | bug 73, bug 185, the other iterations | — | — | — | out-of-scope ([DC1](decisions.md)) |

## Reconciliation

Brief from scratch — nothing to reconcile.

## Delta

Initial (Baseline `none`).
