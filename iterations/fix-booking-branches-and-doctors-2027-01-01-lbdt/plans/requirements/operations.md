# Operations

- `operations.locked-after-check-in`: after check-in, what the server will not change is locked with a reason; Reason and Notes save.
- `operations.doctor-off-branch`: taking a doctor off a branch says how many coming visits they still have there.
- `operations.own-treatment-wins`, `operations.clicked-time-kept`: the clinic's own treatment and the clicked time are what is booked (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.locked-after-check-in` | `A checked_in appointment cannot be moved` | a plain sentence per status | BB3 |
| `operations.doctor-off-branch` | silent | the upcoming appointments per removed member | BB6 |
