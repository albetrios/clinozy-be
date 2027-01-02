# Data

No table changes ([db-changes.md](../db-changes.md)).

- `data.branches-kept`: a save that does not touch branches sends none; a new person in a one-open-branch clinic still gets it (website).
- `data.invited-email-locked`: an invited person's email is locked; a wrong one is deleted and invited again (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.branches-kept` | a small change rewrote branches to the open one | branches sent only when changed | bug 111 |
| `data.invited-email-locked` | typed over, "Saved", never changed | locked, with what to do | TL5 |
