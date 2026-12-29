# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.return-price` | CHANGED | A return is priced as the form shows it, never ₹0 in silence | `BRIEF.md:5` |
| `operations.extra-item-gst` | CHANGED | An unexpected item takes the order's GST | `BRIEF.md:7` |
| `operations.receive-changed-order` | CHANGED | A changed order is refused in plain words | `BRIEF.md:8` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.return-price` | ₹0 without a batch rate | the supplier's price, or asked | MS8, MS9 |
| `operations.extra-item-gst` | always inside | the order's | MS10 |
| `operations.receive-changed-order` | a code | refused as changed | MS11 |
