# Operations

- `operations.store-payments-complete`: Medical › Payments lists every payment settling a medicine bill's credit, both ways, and its reversal; clinic credits stay out; nothing twice.
- `operations.age-is-a-filter`: Age counts as a filter; Clear filters removes it (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.store-payments-complete` | only a return's credit listed | every medicine bill's credit | TL3 |
| `operations.age-is-a-filter` | Age alone read "No leads yet" | "No leads match" with Clear filters | TL7 |
