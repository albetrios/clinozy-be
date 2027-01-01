# fix-privacy-prices-and-messages-2027-01-01-lotj — routes final (Route review final, 2027-01-01)

| # | Route | Change | Bug |
| --- | --- | --- | --- |
| RC-1 | `POST /api/v1/app/contacts/{contact_id}/activities/{contact_activity_id}/resend` | 409 with its own reason for a message the app stopped, or a booking message whose visit is cancelled, missed, deleted or moved since | 104 |
| RC-2 | `GET /api/v1/app/offerings`, `GET /api/v1/app/offerings/{offering_id}` | each offering adds `billed_prices` — the price billed today for all branches (`branch_id` null) and per branch; `min_price` unchanged (null for roles that may not read it) | 178 |
| RC-3 | `POST /api/v1/app/offers`, `PATCH /api/v1/app/offers/{offer_id}` | 400 on `offering_ids` when an Extra sessions offer names an offering that gives no sessions | 182 |
| RC-4 | invoice preview and create | a line that gives no sessions names no extra-sessions offer | 182 |

All additive: a website open before the change keeps working.
