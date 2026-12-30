# Data

- `data.allergies-written`: a patient keeps the allergies, or that they have none known ([db-changes.md](../db-changes.md)).
- `data.birth-kept`: a birth changes only when a person changes it (website).
- `file.starts-empty`: nothing typed for one patient reaches another (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.allergies-written` | a list that cannot say if somebody asked | also "no known allergies" | PF11 |
