# Access

- `access.delete-only-with-right` — Delete and Remove in the patient file only with "Patients · Delete" (website; the server already asks it).
- `access.reviews-outside-clinical-notes` — Marketing and front desk read and log reviews outside Clinical notes, never reading a medical note (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `access.delete-only-with-right` | shown to every editor | shown to who may delete | VC8 |
| `access.reviews-outside-clinical-notes` | only inside Clinical notes | also on the Overview for roles that cannot open Clinical notes | VC9 |
