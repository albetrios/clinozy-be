# Frontend route map — fix-lane-ten-edge-cases-2026-12-29-ysop

For the frontend: what changed in the API for this iteration's design drop, each design operation's
route, every route the API has, and the design features the backend dropped.

Section 3 is generated — `pnpm iteration:frontend-map fix-lane-ten-edge-cases-2026-12-29-ysop` rewrites it from `docs/routes.txt`, the
OpenAPI document and `plans/routes-final.md`. Write sections 1, 2 and 4 by hand.

## 1. What changes on every call

- No route and no permission changes.
- `GET` and `PUT /users/me/notification-preferences` answer every type and channel, with `is_saved` and `is_locked` beside `is_enabled`. Send only the person's own choices; a locked switch keeps its stored choice whatever is sent.
- `POST /tenancy/organization/api-keys` takes up to 200 codes, more than the list has.
- A member's `role_ids` holds live roles only and may be empty.
- New refusal: `409 membership_role_deleted` when a removed member is brought back while a role they held is deleted; the message names it.

## 2. Each design operation → its route

| Design operation | Route(s) today | Notes |
| --- | --- | --- |
| Notification switches | `GET`, `PUT /users/me/notification-preferences` | show `is_enabled`; `is_locked` cannot be switched; `WEB_PUSH` is the website's to show |
| Create an API key | `POST /tenancy/organization/api-keys` | every permission the form offers fits in one key |

## 3. Every available route

<!-- GENERATED:START -->
<!-- GENERATED:END -->

## 4. Design features the backend dropped

None.
