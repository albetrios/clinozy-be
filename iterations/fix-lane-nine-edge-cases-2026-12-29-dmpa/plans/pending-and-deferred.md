# Pending and deferred

| Item | Why | Where |
| --- | --- | --- |
| Drop `auth.sessions.previous_refresh_token_hash` and `refresh_token_rotated_at` | the release before this one still reads them while this one rolls out ([LN8](decisions.md)) | a later migration, once this release is live and a rollback is ruled out |
| A renewal whose answer was lost and that is tried again after more than a minute | accepting it would hide a stolen cookie ([LN6](decisions.md)) | — |

Deploy steps: none by hand. Release the server before the website.
Sibling work: clinozy-fe's iteration of the same name.
