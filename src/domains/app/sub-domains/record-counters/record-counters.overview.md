# record-counters

`app.record_counters` — the running-number counters (no routes). One row per organization and
counter: `<table>.<column>` for the "#12" numbers (`app.fn_assign_record_number`) and
`invoices:gstin:<GSTIN>:<financial year>` for the GST invoice number `2026-27/0042` — one series
per GSTIN, shared by the branches that hold it — or `invoices:<branch_id>:<financial year>` for a
branch without a GSTIN (`app.fn_assign_invoice_number`, D23). A new GSTIN's count starts at 1, with
no gap (VC23); the GSTIN counters were seeded once, by the migration, from the highest per-branch
count of the branches holding each GSTIN (how every invoice was counted before). A branch that
loses its GSTIN counts on after every number it printed that year
(`app.fn_branch_invoice_series_after_gst_removed`). A counter only grows, so a purged record never
gives its number back (schema review H7).
