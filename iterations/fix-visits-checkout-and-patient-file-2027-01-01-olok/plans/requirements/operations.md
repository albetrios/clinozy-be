# Operations

- `operations.visit-by-card` — a card opens its own visit (website).
- `operations.paid-visit-moves-on` — paid in full: Pharmacy with a prescription to give, else completed (website, on the existing forward-only stage route).
- `operations.package-words` — "package session used" only for a package (website).
- `operations.saved-bill-due` — the message after a save comes from the saved bill (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.visit-by-card` | the patient's first open visit | the visit of the card | VC12 |
| `operations.paid-visit-moves-on` | stays in Checkout | Pharmacy or completed | VC10, VC11 |
| `operations.package-words` | any bought record | a package | VC14 |
| `operations.saved-bill-due` | the form's last total | the saved bill | VC15 |
