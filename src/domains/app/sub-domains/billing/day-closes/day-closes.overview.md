`src/domains/app/sub-domains/billing/day-closes/`

# Day close

Parent: [billing](../billing.overview.md)

## Purpose

One branch's day of cash — opening, expected and counted — and what happened to it (launch
ROUTE #136 — routes-final 8.E, B25–B27). Tables `app.day_closes` and `app.day_close_events`.
Closing locks the day's money (B6); the auto-close worker (WC-39) closes the days nobody closed.

## Layout

| File | Role |
| --- | --- |
| `day-closes.schema.ts` | the two tables: one row per branch and day, closed exactly when the close's fields are set, the generated difference, RLS (with the sweep's read arm) |
| `day-closes.constants.ts` | statuses, opening sources, close kinds, event kinds, the backdate limit, the reopen window |
| `day-closes.rules.ts` | the carried opening, the expected cash at close (and its check against the page's), the reason check, reopen (today and yesterday), the events with their figures, a page's live figures |
| `day-closes.repository.ts` | the shared reads and writes, the day's live money, the close's `FOR UPDATE`, the opening's lock on the day before, the carry of a close's count |
| `day-close-auto-close.repository.ts` | the auto-close worker's reads and writes on its pinned handle |
| `day-closes.{dto,validator,serializer,types}.ts` | request shapes, the response with figures and events |
| `day-closes.service.ts` / `.controller.ts` / `.routes.ts` | routes 28–32 |
| `queues/` · `workers/` | WC-39: the hourly sweep (`day-close-auto-close-sweep`) and the per-organization job (`day-close-auto-close`) |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/day-closes` | `payment:read` |
| `POST /app/day-closes` | `payment:update` |
| `GET /app/day-closes/{day_close_id}` | `payment:read` |
| `POST /app/day-closes/{day_close_id}/close` | `payment:update` — whoever counts the drawer: Front desk, Counsellor, Accountant, Owner, Admin (launch D83 (2), the deliberate rule) |
| `POST /app/day-closes/{day_close_id}/reopen` | `payment:delete` — Owner, Admin, Accountant (launch D83 (2)); today and yesterday only (bug 81) |

## Key invariants

- **Expected cash (B25):** the opening plus the cash received less the cash paid in the day's live
  payments; a count that differs needs a reason. A close that sends the expected cash its page
  showed is refused (409 `expected_cash_moved`, nothing written) when the day's is now another —
  cash was recorded while the drawer was counted (bug 80).
- **Never changed or deleted:** opened, recounted, carried, closed, auto-closed, reopened — each step
  an event (B27) that keeps its own figures: a close's count, expected cash and reason, an
  opening's cash (bug 81). `text` is an English log line (a reopen's: the reason as typed); a
  client renders by `kind` and the event's figures, and shows a kind it does not know as a plain
  line.
- **The carried opening follows (bug 77, DC13):** a close carries its count to the later open days
  of its branch whose opening was carried, up to the next closed day — recounted days keep their
  own and the carry goes on past them — each with a `carried` event; the auto-close carries too.
  An opening first takes the day before it `FOR SHARE`, so a close in flight finishes first.
  Every day lock is taken in date order — a payment moved to another day, and a reversal dated
  before its payment's day, take the earlier day first — so none of these can deadlock. A
  `carried` event is timed when it is written (`clock_timestamp()`), never before the opening its
  close waited for. The days the previous release left open with an older close's count were
  carried once at deploy (`migrations/20261230092209_repair_stale_carried_openings.sql`, DC19): an
  open, carried day whose last earlier close came after its opening was last set takes that count,
  with a `carried` event by no one; closed days and recounts stay.
- **Reopen (bug 81, D77):** only today and yesterday (422 `reopen_too_old` before); the count is
  cleared, the close's figures stay on its event. A carried opening follows the day before again
  (bug 77): a close the carry could not reach while this day was closed is taken, with a `carried`
  event. The reopen holds the day, then the day before `FOR SHARE` — out of date order, and safe:
  a carry reads the day closed until the reopen commits, so it never waits on it.
- **Auto close (B26):** a day still open at the end of the day after it closes with the count
  taken as expected (`close_kind = auto`); money on a day nobody opened opens it first. An
  expected cash below zero is counted as nothing, with a difference reason. A day reopened in the
  last 24 hours is left alone (bug 81) — the sweep reads the events through the maintenance read
  arm of `app.day_close_events`; the job reads them again once it holds the day, in a statement of
  its own, so a reopen that landed while it waited is seen.
