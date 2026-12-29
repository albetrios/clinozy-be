# fix-lane-six-edge-cases-2026-12-29-ddez — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: take every decision yourself (the recommended option), record it here,
never ask. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **LS1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user (full iteration) | RED |
| **LS2** — Branch | `claude/*` · `fix/lane-six-edge-cases` | **`fix/lane-six-edge-cases`** in both repositories, from the latest `main` | 2026-12-29 | the user | RED |
| **LS3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in before every push; then the pull request, and a squash merge once every check is green | 2026-12-29 | the user | RED |
| **LS4** — Bug 12: where the text is hidden | not copied into the task · hidden when the task is read | **Hidden when it is read,** by the check-in's own reader list (`PATIENT_MEDICAL_DETAIL_READERS`): the clinical team still needs the words, and tasks already written are covered. The answer says so in `is_why_hidden`, so the website can show "Hidden for your role" | 2026-12-29 | standing answer | RED |
| **LS5** — Bug 12: which tasks | the call-back · every task the app fills from a clinical record | **Every one:** the call-back of a check-in and the aftercare call, which names the treatment itself (its readers also hold `patient_treatment:read`). A reason a person typed is theirs to show | 2026-12-29 | standing answer | RED |
| **LS6** — Bug 12: a search for the treatment | leave · leave the hidden reason out | **Left out** for a caller who may not read it — a search that finds the task tells the name | 2026-12-29 | standing answer | RED |
| **LS7** — Bug 28: when a call-back is still needed | no action logged · also: the record is live and still low | **Both.** The same limits that open it (`worse`, score ≤ 4, rating ≤ 3) now keep it open, for a live record of a live patient; an `unhappy` visit's call-back, which has no record, waits for a person as before | 2026-12-29 | standing answer | RED |
| **LS8** — Bug 28: the undo of a delete | a new task · the same task open again | **The same task open again,** when the app closed it and the record needs it; one a person finished stays finished | 2026-12-29 | standing answer | RED |
| **LS9** — Bug 50: what starts a finished visit task again | any change (launch D74 (5)) · a new time | **A new time:** booking, a move of the date or time, and bringing back a cancel stamp `slot_set_at`, which Confirm, Has arrived and Rebook count from. Replaces "the record's next change" of launch D74 (5) for them | 2026-12-29 | standing answer | RED |
| **LS10** — Bug 50: the other rules that count from `updated_at` | leave · all · those timed by a day | **Those timed by a day** — aftercare and the medical representative's visit: a finished task stays finished while its due moment is the same | 2026-12-29 | standing answer | RED |
| **LS11** — Bug 50: `payment_due`, `settle_by`, `claim` | the same · as today | **As today:** a change to a bill or a credit with money open can change what is owed, and a reminder lost there costs money; a claim ends with the lead held | 2026-12-29 | standing answer | AMBER |
| **LS12** — Bug 33: how a booking with an inactive doctor is refused | `409 slot_closed` · `400` on the field | **`400` on `doctor_membership_id`,** as a task's owner who cannot work is; the free times answer `is_open: false`, `doctor_inactive` | 2026-12-29 | standing answer | RED |
| **LS13** — Bug 33: visits already booked with the doctor | cancel them · keep them | **Keep them:** a note saves, the patient can be checked in or cancelled; only a new time asks for another doctor | 2026-12-29 | standing answer | RED |
| **LS14** — Bug 33: a therapist who is not active | leave · refuse when named | **Refused when a write names them** (`therapist_membership_id`); an optional therapist saved before does not block a move | 2026-12-29 | standing answer | RED |
| **LS15** — Bug 34: where the old status is kept | guess it · a column | **A column,** `status_before_check_in`, written by the check-in and cleared by its undo. Replaces "undo → confirmed" of the launch's A5 | 2026-12-29 | standing answer | RED |
| **LS16** — Bug 34: a visit checked in before the deploy | Confirmed · Scheduled | **Scheduled** when nothing says it was confirmed: a needless call costs less than a missed one. A walk-in stays Confirmed — the person came | 2026-12-29 | standing answer | RED |
| **LS17** — Bug 37: a moved walk-in | counts as busy · is a planned booking | **A planned booking:** `is_walk_in` turns false with the move, so the free times and the database's own clash rules hold its time | 2026-12-29 | standing answer | RED |
| **LS18** — Bug 38 | widen the dates · keep 1900–2199 | **Keep them:** lane one already answers `400` for the year 9999; the website drops such a date from its link | 2026-12-29 | standing answer | RED |
| **LS19** — Old data | leave · a migration | **A migration:** a walk-in moved before the fix becomes a planned booking unless its time is taken. The old call-backs need none — the next round closes them | 2026-12-29 | the user (nothing partial, existing data included) | RED |
| **LS20** — Rows in parallel | worktree lanes · one checkout | **One checkout for the server,** the website beside it in its own repository: the server's rows share the appointments and the task rules' files | 2026-12-29 | Claude | AMBER |
| **LS21** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed; one answer field and one closed reason added | 2026-12-29 | standing answer | RED |
| **LS22** — Approval | approve · send back | **Approved** | 2026-12-29 | standing answer | RED |
