# Pending and deferred

| Item | Why it waits | Where it goes |
| --- | --- | --- |
| Bug 73 | the user asked to skip it in this iteration | a later iteration |
| Drop the three previous-release triggers of this iteration — `trg_day_close_events_figures_for_previous_release`, `trg_invoices_gst_number_for_previous_release`, `trg_day_closes_carry_for_previous_release` — with their functions (the carry trigger's text function too) | they complete what the release before this one leaves out, while it can still run: during the rollout and after a rollback ([DC15](decisions.md), [DC10](decisions.md), [DC20](decisions.md), [DC23](decisions.md)) | one contract migration, once a rollback to the release before is ruled out ([`migrations.md`](../../../docs/reference/data/migrations.md) › Previous-release triggers) |
| A `FOR SELECT` read arm for the auto-close sweep on `app.day_close_events`, `app.day_closes` and `app.payments` | the arm sits in each table's `FOR ALL` policy, so the maintenance role could delete there too; the three keep one shape until they change together ([DC14](decisions.md), [DC21](decisions.md)) | one follow-up change for the three tables |
| Split the GSTIN fill into batches | only if a copy of production holds more than about 120,000 bills whose branch has a GSTIN (deploy step 1, [DC21](decisions.md)) | before this deploy, if the count says so |

Open owner questions: none. Every high-impact choice was asked once and answered ([DC7](decisions.md), [DC10](decisions.md), [DC11](decisions.md), [DC19](decisions.md)).

Deploy steps:

1. **Before the deploy**, on a copy of production (a Neon branch), as the operator: `SELECT count(*) FROM app.invoices AS invoice JOIN app.branches AS branch ON branch.id = invoice.branch_id WHERE branch.gst_number IS NOT NULL`. Measured locally at about 2.5 s per 100,000 such bills (not measured on production data). Above about 120,000, split the fill first: while it runs, every write to a table that points at a branch waits, and an app connection gives up after 3 s.
2. Off-peak, with no long transaction open: `20261230075717`, `20261230081818`, `20261230092209` and `20261230110429` each hold their tables until they commit ([`migrations.md`](../../../docs/reference/data/migrations.md) › long-held locks).
3. The deploy log prints `open days whose carried opening follows a later close now: <n>` twice — once for the repair and once for its second run beside the carry trigger. `<n>` is how many open days took a later close's count; each has a `carried` line in its log.
4. The server before the website: the website reads `gst_number`, `given_back_amount` and the event figures, and sends `expected_cash`.
5. A rollback needs no step by hand: the previous-release triggers carry that release's closes and fill its events and bills.
6. While the release before still runs (the rollout, or after a rollback), a payment moved to another day and a close of that day at the same moment may meet in a deadlock: one of the two gets a 409 and succeeds when sent again ([DC23](decisions.md)).

Sibling repository: clinozy-fe, the iteration of the same name — the website side of bugs 74–82. It merges after this one.
