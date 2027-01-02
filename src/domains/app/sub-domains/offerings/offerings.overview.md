`src/domains/app/sub-domains/offerings/`

# Offerings

Parent: [app](../../app.overview.md)

## Purpose

What the clinic sells (launch ROUTE #11, rebuilt at #128 — routes-final §3): one offering per
service, package or product, with its price, offer price and lowest price, sorted into groups,
and the time-boxed offers on them. Bookings, the patient's plan and bills pick from here. The
offering is at the folder root (`app.offerings`, with `app.offering_branches`); what the
sub-domain owns are its nested sub-domains (D54): the groups and the offers.

## Layout

| File / folder | Role |
| --- | --- |
| `offerings.schema.ts` | `app.offerings` (CHECKs incl. `min_price` ≤ `offer_price` ≤ `price`, indexes, RLS) and the `app.offering_branches` link |
| `offerings.constants.ts` | the category and specialty value lists the CHECKs and validators share |
| `offerings.{dto,validator,serializer,types}.ts` | request shapes, parsing (`offering_group_id`, `branch_id` filters), the response |
| `offerings.rules.ts` | the GST default by category and the price order (O4) |
| `offerings.repository.ts` / `.service.ts` / `.controller.ts` | the shared app record layers on this table; `q` also searches `search_terms` (O9); `min_price` hidden and guarded without `offering:lower_price:read` (O15, D81) |
| `offerings.routes.ts` | the routes below |
| [`offering-groups/`](offering-groups/offering-groups.overview.md) | `app.offering_groups` + `/app/offering-groups…` |
| [`offers/`](offers/offers.overview.md) | `app.offers` (+ `offer_offerings`, `offer_branches`) + `/app/offers…` |

## Routes

One code set for the whole sub-domain (O2): `offering:create` · `offering:update` ·
`offering:delete` cover groups, offerings — prices included — and offers; reads are every member's.

| Route | Gate |
| --- | --- |
| `GET /app/offerings` | `organization:read` (every member) |
| `GET /app/offerings/exports` | `offering:export` (O14) |
| `POST /app/offerings` | `offering:create` |
| `GET /app/offerings/{offering_id}` | `organization:read` (every member) |
| `PATCH /app/offerings/{offering_id}` | `offering:update` |
| `DELETE /app/offerings/{offering_id}` | `offering:delete` |
| `POST /app/offerings/{offering_id}/restore` | `offering:delete` |

## Key invariants

- **Tenant isolation:** ENABLE + FORCE RLS on the organization GUC; the retention-cleanup arm (USING only) lets the deleted-record purge (D38) erase rows.
- **Prices in order (O4):** `min_price` ≤ `offer_price` ≤ `price` — a 400 naming the field, on a create and on the row a `PATCH` would leave; the CHECKs hold the same.
- **No branches = every branch (O5):** the list's `branch_id` keeps the offerings offered there and those with no branches.
- **The lowest price is hidden (O15) and guarded (D81):** `min_price` is `null` in every response without `offering:lower_price:read`, and a create or `PATCH` naming it without the code is a 403 `field_permission_required` — a member who cannot see the floor cannot overwrite it blind.
- **Billed today for everybody (routes-final §3.10, it-23 bug 178):** every response carries `billed_prices` — the rate a bill of today takes, by the bill's own rule (`billedPriceOf` in `offers/offers.pricing.ts` on `OffersRepository.findOfferCandidates`, picked by `offersRunningAt`): one entry per branch the offering is offered at, switched on or off (a bill is taken at either), exactly what a bill there takes, led by the `branch_id` null entry, which counts only the offers that run at every one of those branches — the price at any branch unless an offer of some branches beats it there. Empty for an inactive offering (no bill takes it). The floor is counted in for every member; `min_price` itself is never sent without the code, though a billed price equals it when an offer goes below it; an extra-sessions offer counts only on a treatment, package or laser item (PK4). The CSV export carries the same entries in one column, as one JSON array (an empty cell when there are none).
- **Category change under an extra-sessions offer (it-23 bug 182):** a `PATCH` to a category that sells no sessions while a live or scheduled extra-sessions offer names the offering is a 409 `offering_in_extra_offer` (take the offering off that offer first; the same category sent again is no change); the offer save locks the offerings it names `FOR SHARE`, so the two writes at once never both pass. A restore of a product or a consultation that such an offer names (the offer was resumed while the offering was deleted) is the same 409, and so is one under an offer saved before the rule; the offer save locks the deleted offerings it names too, so a restore and a resume or an extension at once never both pass.
- **Names are unique (any case):** a name another live offering has is a 409 with reason `offering_name_taken` (D81).
- **References are public ids:** a group or branch that is no live record of the organization is a 400 naming the field.
- **Soft delete carries its reason:** `delete_reason` set exactly when `deleted_at` is; `other` needs a `delete_note`. Past appointments, treatments and patient offerings keep a deleted offering.
- **Stale saves refused (D43):** a `PATCH` with an older `expected_updated_at` is a 409 (`record_changed`) naming who changed it and when.
- **Saved views read its query:** `listOfferingsQueryDto` is the `offerings` entry of the saved-view registry (`memberships/membership-saved-views/membership-saved-views.lists.ts`).
