# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.return-adds-up` | CHANGED | The returns of a sale's line give back exactly what it cost | `BRIEF.md:7` |
| `operations.free-only-delivery` | CHANGED | A delivery of only free packs is received | `BRIEF.md:8` |
| `operations.undo-gives-back-what-was-taken` | CHANGED | The undo of a purchase's delete gives back what the delete took | `BRIEF.md:10` |
| `operations.one-new-name` | CHANGED | A new name saved twice at once is one record | `BRIEF.md:13` |
| `operations.free-pack-return` | CHANGED | A pack given free is returned alone, without money | `BRIEF.md:14` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.return-adds-up` | each return rounded alone; the last refused by a paisa | the running share | LE4 |
| `operations.free-only-delivery` | "Receive at least one line" | received, ₹0 | LE6 |
| `operations.undo-gives-back-what-was-taken` | every line received again | what the delete took | LE12 |
| `operations.one-new-name` | a server error for the second | both saved | LE13, LE18 |
| `operations.free-pack-return` | "One of the values is not allowed" | back in stock, nothing refunded | LE5 |
