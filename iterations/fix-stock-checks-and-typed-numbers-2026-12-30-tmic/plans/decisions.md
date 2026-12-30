# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-30 for this run: ask only about high-impact choices the project cannot settle, decide the
rest (the best long-term option) and list it; it is also the go for every plan approval and review. Every row marked
"standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **SN1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-30 | the user | RED |
| **SN2** — Branch | `claude/*` · `fix/stock-checks-and-typed-numbers` | **`fix/stock-checks-and-typed-numbers`** in both repositories: `claude/*` is refused | 2026-12-30 | the user | RED |
| **SN3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in first; then the pull request, and a squash merge once the required checks are green, this repository first | 2026-12-30 | the user | RED |
| **SN4** — Bug 51: stock moved between the count and the save | take the difference off the new figure · ask to count that item again | **Ask again.** Nobody can tell whether the use was before or after the counting (bug 57's own example is a use before it); taking the difference off is right in one case and silently wrong in the other | 2026-12-30 | standing answer | AMBER |
| **SN5** — Bug 51: how the server knows | the time of the count · the figure the person saw | **The figure seen**, sent beside the count. Clocks of clinic computers differ; the figure is what the person compared with | 2026-12-30 | standing answer | AMBER |
| **SN6** — An open website tab from before the change | require the figure · take it when sent | **Taken when sent**: an old tab keeps working as before until it reloads | 2026-12-30 | standing answer | AMBER |
| **SN7** — Edit item › In stock | two requests, as today · one | **One**: the item's change takes the count too, so a refused count leaves nothing half saved. The history still gets its Adjust entry | 2026-12-30 | standing answer | AMBER |
| **SN8** — Bug 54: where a bill's names come from | copied into the bill · read from the vendor and item, deleted ones too | **Read**: a renamed vendor shows the new name, bills saved before are right at once, nothing to migrate | 2026-12-30 | standing answer | AMBER |
| **SN9** — Bug 60: a deleted item in a check | save the rest silently · refuse with its name | **Refuse once with its name**; the page reads the list again and the next save works. Dropping a typed count without a word is the kind of fault this iteration removes | 2026-12-30 | standing answer | AMBER |
| **SN10** — Stock that a past check changed | a repair · leave it | **Left**: the history shows each "Stock check" entry, not which figure was right | 2026-12-30 | standing answer | AMBER |
| **SN11** — Route review | — | **Final** as in [routes-final.md](routes-final.md) | 2026-12-30 | standing answer | AMBER |
| **SN12** — Plan approval | — | **Approved** | 2026-12-30 | the user | RED |
| **SN13** — Bug 51: a use and a receipt that cancel out (supersedes SN5; found by the review) | the figure seen · a counter of the item's movements | **The counter**: every movement counts `quantity_version` up, and a count sends the one it was typed against. The figure alone misses 3 used and 3 received in between; one new column with a constant default, compared only with itself, so nothing is filled or rewritten | 2026-12-30 | standing answer | SCOPE |
| **SN14** — A purchase and a check of the same items at the same moment (found by the review) | as today, rarely "busy, try again" · one lock order | **One order**: a bill's lines are received by item, as a check locks them; the bill keeps its own line order | 2026-12-30 | standing answer | SCOPE |
| **SN15** — Bug 58, "everywhere" | suppliers and MRs only · every list that searches a mobile | **Every list**: invoices, payments, pending credits and medicine sales had the same fault | 2026-12-30 | standing answer | SCOPE |
| **SN16** — A name and a mobile together in the money and sales lists | match every word · leave the phrase search | **Left as it is**: those lists also search payees, bill numbers and medicine names, where word-by-word matching would list wrong rows; it never worked there and is no part of the cards | 2026-12-30 | standing answer | AMBER |
| **SN17** — Who counts the version up (found by the second review) | the application · the database | **The database**, by a trigger: the previous release still serves during a deploy, and a repair may be written in SQL; a balance moved without the count would bring bug 51 back | 2026-12-30 | standing answer | SCOPE |
| **SN18** — A half-typed mobile with a space, `97127 11` | its parts anywhere · one number | **One number**: parts matched people who hold the two pieces in different places. Parts are read apart only where the typing tells them apart | 2026-12-30 | standing answer | SCOPE |
| **SN19** — `counted_quantity` on an item's change without its version | taken, as SN6 · refused | **Refused**: the field is new, so no old tab sends it, and a repeat without the version could undo a colleague's use | 2026-12-30 | standing answer | SCOPE |
