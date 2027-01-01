# fix-privacy-prices-and-messages-2027-01-01-lotj — route changes

| # | Route | Change | Bug |
| --- | --- | --- | --- |
| RC-1 | `POST /api/v1/app/contacts/{contact_id}/activities/{contact_activity_id}/resend` | 409 with its own reason for a message the app stopped, or a booking message whose visit is cancelled, missed, deleted or moved since | 104 |
| RC-2 | `GET /api/v1/app/offerings`, `GET /api/v1/app/offerings/{offering_id}` | each offering adds `billed_prices` — the price billed today for all branches (`branch_id` null) and per branch; `min_price` unchanged (null for roles that may not read it) | 178 |
| RC-3 | `POST /api/v1/app/offers`, `PATCH /api/v1/app/offers/{offer_id}` | 400 on `offering_ids` when an Extra sessions offer names an offering that gives no sessions | 182 |
| RC-4 | invoice preview and create | a line that gives no sessions names no extra-sessions offer | 182 |

All additive: a website open before the change keeps working.

## As built

Routes-final was built as written, plus these additive answers ([SP11](decisions.md), [SP13](decisions.md), [SP14](decisions.md)):

| Route | Added |
| --- | --- |
| `GET /api/v1/app/contacts/{contact_id}/activities`, `GET …/activities/{contact_activity_id}` | `can_resend` on each entry |
| `POST …/activities/{contact_activity_id}/resend` | 409 `message_replaced`; `message_stopped` also for a visit whose start has passed |
| `PATCH /api/v1/app/offerings/{offering_id}`, `POST /api/v1/app/offerings/{offering_id}/restore` | 409 `offering_in_extra_offer` |
| `PATCH /api/v1/app/offers/{offer_id}` (resume, extend), `POST /api/v1/app/offers/{offer_id}/restore` | 400 on `offering_ids` for an extra-sessions offer naming an offering without sessions |
| `GET /api/v1/app/offerings/exports` | `billed_prices` as one JSON array in one cell |
