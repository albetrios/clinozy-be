# Quality

- `quality.save-only-changes`: a save that changes nothing sends nothing and never says "Saved" (website).
- A retried settle stays one row (idempotent, as today).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `quality.save-only-changes` | "Saved" on a no-change save | no request, no toast | TL5 |
