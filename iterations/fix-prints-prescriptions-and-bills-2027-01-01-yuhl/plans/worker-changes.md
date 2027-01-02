# fix-prints-prescriptions-and-bills-2027-01-01-yuhl — background work

Iteration `fix-prints-prescriptions-and-bills-2027-01-01-yuhl` · MODE initial (Baseline `none`, [SB1](decisions.md)) · Intake mode `brief` ·
Intake hash `e8187bee01ea` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

## Before → after

| Job | What changes | Before | After | Why |
| --- | --- | --- | --- | --- |
| task rules run (WC-9 receipt messages) | the text of a receipt paid by a used credit, and its Activity line | "we have received ₹500.00" | "your credit of ₹500.00 was used on invoice …" | bug 210, [SB6](decisions.md) |
