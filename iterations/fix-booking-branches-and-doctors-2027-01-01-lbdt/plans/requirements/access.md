# Access

- `access.offering-by-branch`: a treatment sold at some branches only is booked there only, and a switched-off one is not booked anew.
- `access.doctor-by-branch`: a doctor is booked only at a branch where they work; Owner and Admin anywhere.
- `access.walk-in-branch`: a walk-in is made at the branch where the staff are (website).
- `access.branch-in-form`: the booking form shows its branch to a person with two or more open branches (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `access.offering-by-branch` | any offering at any branch, switched off too | active and sold at the visit's branch | BB5 |
| `access.doctor-by-branch` | any doctor at any branch | only who works there, or reads every branch | BB4 |
