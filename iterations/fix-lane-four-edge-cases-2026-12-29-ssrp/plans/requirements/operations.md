# Operations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.delete-warns` | NEW | Deleting a patient says how many bought sessions are unused | `BRIEF.md:10` |
| `operations.reopen-file` | NEW | Adding a patient offers the person's deleted file | `BRIEF.md:10` |
| `operations.idea-fits` | CHANGED | An idea answers the complaint it names, by whole words | `BRIEF.md:11` |
| `operations.deleted-leaves-lists` | CHANGED | A deleted patient's records are in no clinic-wide list | `BRIEF.md:12` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.idea-fits` | any text with "tan" or "hair" in it | whole words, one vocabulary per service | LF12 – LF14 |
| `operations.deleted-leaves-lists` | listed until filled | gone with the file, back with it | LF15 |
