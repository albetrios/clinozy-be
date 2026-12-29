# Operations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.short-mobile` | CHANGED | A filled-in number that is not a full mobile stops the save; a saved number is never dropped | `BRIEF.md:7` |
| `operations.contact-save` | CHANGED | The form closes after the save; a refusal keeps the typing; a colleague's change is kept | `BRIEF.md:10` |
| `operations.preference-words` | CHANGED | A custom preference is kept whole or refused with a message | `BRIEF.md:11` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.short-mobile` | the number is deleted | the save is refused | clinozy-fe |
| `operations.contact-save` | closes, then saves | saves, then closes | clinozy-fe |
| `operations.preference-words` | cut to what fits | kept or refused | BF4 |
