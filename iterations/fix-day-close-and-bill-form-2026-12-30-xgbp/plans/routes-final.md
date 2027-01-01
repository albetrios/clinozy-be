# Clinozy API — final routes, sub-domain by sub-domain (fix-day-close-and-bill-form-2026-12-30-xgbp)

**Route review final — 2026-12-30.** Every sub-domain is confirmed ([DC12](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `33ee449` on branch `fix/day-close-and-bill-form`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Day closes | `billing/day-closes/` | 0 new, 4 changed (+ the auto-close) | payments | **final (rev 2, confirmed 2026-12-30)** |
| 2 | Branches | `branches/` | 0 new, 1 changed | — | **final (rev 1, confirmed 2026-12-30)** |
| 3 | Invoices | `billing/invoices/` (+ `medical/medical-sales/`) | 0 new, 4 changed | branches | **final (rev 1, confirmed 2026-12-30)** |
| 4 | Pending credits | `billing/pending-credits/` | 0 new, 2 changed | payments | **final (rev 1, confirmed 2026-12-30)** — added at review, [DC18](decisions.md) |

App total: **0 routes added, 0 removed**; three columns on day-close events, one on invoices, one event kind, one field on pending-credit reads; no permission changes.

## 1. Day closes — final (rev 2, confirmed 2026-12-30)

1. **Decisions:** [DC2 – DC8, DC13 – DC16](decisions.md). Rev 2 (kickoff): the carry reaches every open carried day up to the next
   closed day; an opening waits for a close in flight; payment edits lock days in date order; the sweep's read arm on events.
2. **Open questions:** none.
3. **Tables:** `app.day_close_events` gains `counted_cash`, `expected_cash` (money) and `difference_reason` (text ≤ 280) — written on a
   `closed` and an `auto_closed` event, null on the others — and `opening_cash` (money), written on `opened`, `recounted` and the new
   kind `carried`. The kind list gains `carried`. Older `closed` / `auto_closed` events get `counted_cash` and `expected_cash` from
   their own text once; the event of a day still closed also gets the day's `difference_reason`.
4. **Permissions:** unchanged — open, close `payment:update`; reopen `payment:delete`.
5. **Common to every route:** a day's events come back inside the day close, each with its figures (`counted_cash`, `expected_cash`,
   `difference_reason`, `opening_cash`; null where they do not apply).
6. **Objects returned:** the day close as today; each event as above.
7. **Routes:**

| # | Method | Path | Change | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/day-closes/{day_close_id}/close` | takes an optional `expected_cash` — the expected cash the person saw | `payment:update` | req |
| 2 | POST | `/day-closes/{day_close_id}/reopen` | only for the organization's today and yesterday | `payment:delete` | req |
| 3 | GET | `/day-closes`, `/day-closes/{day_close_id}` | events carry their figures | `payment:read` | — |

8. **Request details:** close — `counted_cash*`, `difference_reason` (1–280), `expected_cash` (money, optional). Reopen — `reason*` as today.
9. **Errors:** close — `expected_cash` that differs from the server's by a paisa or more → **409 `expected_cash_moved`**, its detail
   naming the expected cash now; nothing is written. Reopen — a day before yesterday → **422 `reopen_too_old`** (the day only gets
   older; a reversal on an open day puts it right). The rest as today.
10. **Rules worth knowing:**
    - Close compares under the day's `FOR UPDATE` lock, after summing the live payments, so a payment written a moment before is seen;
      a close without `expected_cash` behaves as today.
    - When a day closes — by a person or by the auto-close — the branch's later day closes are taken `FOR UPDATE` one by one in date
      order up to its next closed day; each that is `open` with a `carried` opening that differs from the count gets the count as its
      `opening_cash` and a `carried` event records the new opening. A recounted opening and a closed day never change. Opening a day
      first takes the branch's previous day close `FOR SHARE`, so it reads the count of a close in flight. Every lock on days goes in
      date order — a payment edit that moves a payment between days too — so two writes cannot wait on each other.
    - The auto-close skips an open day with a `reopened` event in the last 24 hours, in the sweep's probe and in the job; the probe
      reads `app.day_close_events` through the maintenance read arm `app.day_closes` already has.
    - A `closed` / `auto_closed` event written without figures (by the previous release) takes them from its day; an `opened` /
      `recounted` one its opening (a previous-release trigger).
    - The `closed` event's text stays as today (`Counted …, expected …`), for readers that do not take the figures.
11. **Code changes:** `day-closes.dto.ts` (close body), `day-closes.rules.ts` (compare, reopen window, event figures, the carry),
    `day-closes.repository.ts` (the carry, the event figures), `day-close-auto-close.repository.ts` (grace, figures, the carry),
    `day-closes.schema.ts` + a migration, constants, the English messages, the route descriptions, tests.
12. **Nested sub-domains:** none.

## 2. Branches — final (rev 1, confirmed 2026-12-30)

| # | Method | Path | Change | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/branches/{branch_id}/contact` | also `name`, `address_line_one`, `address_line_two`, `area`, `city`, `state`, `postal_code` — what a printed paper's header and footer say of a branch | `organization:read` | — |

- **Rules:** any branch of the clinic, closed or not worked at too; 404 for any other id. The rest of a branch keeps `branch:read`.

## 3. Invoices — final (rev 1, confirmed 2026-12-30)

| # | Method | Path | Change | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/invoices` | keeps the branch's `gst_number` on the bill | `payment:create` | req |
| 2 | POST | `/medical-sales` | its invoice keeps the branch's `gst_number` | as today | req |
| 3 | GET | `/invoices`, `/invoices/{invoice_id}` | return `gst_number` (null when the branch had none) | `payment:read` | — |

- **Tables:** `app.invoices` gains `gst_number` (text, nullable — the branch's GSTIN when the bill was made). The migration fills every
  existing invoice once with its branch's current GSTIN.
- **Rules:** the branch of an invoice never changes after it is made, so the GSTIN is written once; a branch edited later changes no bill.

## 4. Pending credits — final (rev 1, confirmed 2026-12-30)

Added at review ([DC18](decisions.md)): the website's "Undo give-back" (bug 79) must know whether a credit gave money back. A
credit's `status` is set by the payment that settles its last rupee, so a credit given back in part and then used on a bill reads
`used` — and `settled_amount` mixes a refund with a use on a bill.

| # | Method | Path | Change | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/pending-credits` (+ the medical store's credits list) | each credit also returns `given_back_amount` and `undoable_given_back_amount` (DC25) | `payment:read` | — |
| 2 | GET | `/pending-credits/{pending_credit_id}` (+ every answer that returns a credit) | as 1 | `payment:read` | — |

- **Field:** `given_back_amount` (money, 0 when none) — the credit's live `refund` payments that no live reversal undid. A use on a
  bill and money got back count nothing. An undo of the give-back (deleting the refund) and a reversal bring it to 0.
- **Field:** `undoable_given_back_amount` (money, 0 when none; DC25, the website review) — the part of
  `given_back_amount` whose refunds sit on a day still open: only those can be deleted, so the website offers Undo
  give-back only while it is above 0. DC26: and of those, only the ones the reader may delete — a branch they may
  write in, `payment:delete` — so the field says what the reader's own delete would do.
- **Tables:** none — read from the payments a credit's reads already load (`payment_ids`).
