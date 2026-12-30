# Pending and deferred

Every bug of the brief is built. Left for later, found on the way and named by no card:

| Item | What happens | Why not here |
| --- | --- | --- |
| Videos in "Log a review" | the website offers MP4 and MOV; the server takes images and PDF only, so a video never uploads | a feature of its own: size limits and a safety check for videos |
| `GET /app/medical-sales/dues` | a buyer's due adds up the caller's branches only and does not say so | shown in the store's reminders, not in the patient file |
| The trigger on `patients` for the previous release | clears "no known allergies" when the old version writes an allergy | dropped with the other previous-release triggers (`docs/reference/data/migrations.md`) |

Deploy steps: none by hand. Old patients read "Not asked yet"; no record is rewritten.
Sibling work: clinozy-fe's iteration of the same name. The server goes first; the website of today works with it.
