# Pending and deferred

| Record | Why the server does not | What a person does |
| --- | --- | --- |
| A report with 0 files made before the fix | the file never reached the server | uploads the report again |
| A report saved with mixed pages before the fix | the picked order was never kept | uploads it again when the order matters |
| A task closed as "Move to another slot", "Booked a visit" or "Offered a review visit" with nothing saved | not provable, or past its day ([UA11](decisions.md)) | books the visit when it is found |
| A task the website before this change closes after the repair ran | the repair runs once, with this server's release | releases the website right after the server; the old page reloads itself |
| A file sent and confirmed but never added to a record | nothing sweeps those (true before, for an Owner; now for every sender) | a sweep of unbound confirmed uploads, its own change ([UA8](decisions.md)) |

Deploy steps: none by hand; release the website right after the server. Sibling work: clinozy-fe's iteration of the same name; merge this repository first.
