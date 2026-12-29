`src/domains/tenancy/sub-domains/organization/organization-api-key/`

# Organization API keys (nested resource)

Parent: [organization](../organization.overview.md)

## Purpose

Lifecycle service for organization-scoped API keys — create, list, rotate, revoke, and authenticate-by-prefix (the `X-Api-Key` middleware resolves keys through this sub-domain).

## Layout

- `organization-api-key.controller.ts` / `organization-api-key.service.ts` — thin HTTP + application layer (create/rotate/revoke/authenticate)
- `organization-api-key.repository.ts` / `organization-api-key.schema.ts` — persistence (hash + display prefix, soft-delete)
- `organization-api-key.dto.ts` / `organization-api-key.validator.ts` / `organization-api-key.serializer.ts` / `organization-api-key.types.ts` — request/response shaping
- `workers/` — tombstone-retention worker (hard-deletes soft-deleted keys after the retention window)
- `seed/` — seed contribution
- `__tests__/unit/` — service/validator/serializer/worker unit suites

## Key invariants

- The raw secret (`ak_…`, 32 random bytes) is returned **once** at create/rotate; only its `sha256` hash is stored, with an 8-char display prefix for identification — there is no way to re-read a secret.
- Key scopes are constrained by the caller's own grants: `assertCallerCanGrantPermissionCodes` rejects granting permission codes the caller cannot grant. A code listed twice (compared after trimming) is 400 on `scopes`. One key may name up to `PERMISSION_CODES_MAX` codes, the limit of a role's set and above the whole catalog, so every permission the caller holds fits in one key.
- **Minting a key needs a step-up.** Create and rotate run `requireRecentStepUpPreHandler` after the `api-key:manage` permission check, so a stolen session alone cannot mint a long-lived credential. A missing permission is 403 `reason: missing_permission` and comes first, an API-key caller is 401, and both happen before the `X-Idempotency-Key` check — nothing is claimed or cached, so the same key works after the step-up.
- **Every answer carries the key's stored `scopes`** — as stored, not narrowed by the creator's current role — **and `can_manage`**: whether this caller may change, rotate or revoke the key (it made the key, the key's creator is gone, or it holds every code the creator holds now; an API key caller holds its scopes). The same rule refuses PATCH, rotate and DELETE with 403 `errors:apiKeyCreatorOutranksCaller`, reason `api_key_creator_outranks_caller` (B2-11) — one predicate, `holdsEveryPermissionCode`, also behind the member rule; the list reads each creator and the caller's own codes once.
- **An expired or a turned-off key is not rotated.** After the role ordering and before the retire, rotate answers 409 `api_key_expired` when `expires_at` has passed (the replacement would keep the past expiry), else 409 `api_key_revoked` when `status` is `REVOKED` — nothing changes. `PATCH { status: 'ACTIVE' }` is the one way back for a turned-off key, because it checks that the caller may grant the key's scopes. PATCH and rotate read the key `FOR NO KEY UPDATE`, so two people acting at once are decided one after the other on the row as it stands: a rotate or a turn-on that waited behind a turn-off meets these checks, and of two rotates the second finds no key (404).
- **Rotate keeps each stored scope once**, so an old key stored with a repeat still rotates.
- **A key never holds more than its creator holds now.** `tenancy.resolve_api_key_for_authentication` returns the stored scopes intersected with the creator's current role permissions, so demoting the creator narrows every key they created on its next request, and promoting them restores it.
- Revocation is soft-delete, which also sets `status` to `REVOKED`; hard deletion happens only via the tombstone-retention worker in `workers/`.
- **A key works only while its creator is an active member.** `tenancy.resolve_api_key_for_authentication` also requires the creator's membership in the key's organization to be `active` and the creator's account to be `ACTIVE` and not deleted; a key with no recorded creator (the creator's account was purged) never authenticates. Suspending a member therefore stops every key they created on the next request — including one holding `membership:manage`, which could otherwise PATCH the member back to `ACTIVE` — and reactivating the member revives them. Deleting or leaving the organization still revokes the creator's keys outright.
- **A key works only while its organization is `ACTIVE`.** A suspended or archived organization's keys are refused (401) on their next request, like its members' permissions; reactivating the organization revives them.
- **Authentication itself is never cached.** Every request re-resolves the key against Postgres, so a revoked, expired or deleted-organization key stops working on the very next request rather than at the end of some window. What *is* throttled is the `last_used_at` write: a Redis `SET … NX` claim (`organization-api-key-last-used.throttle.ts`) lets one request per key per minute open the transaction that records it, because that transaction was the only one an authenticated API-key request opened and the `UPDATE` inside it was already a no-op for almost all of them. The claim is never read back — it gates a write, it does not answer a question — which is what keeps it out of the authentication decision.

## Lifecycle

```mermaid
stateDiagram-v2
    [*] --> active: create (raw secret shown once)
    active --> active: rotate (new secret, old hash replaced)
    active --> turned_off: PATCH status REVOKED
    turned_off --> active: PATCH status ACTIVE (scope grant check)
    active --> revoked: revoke (soft-delete)
    turned_off --> revoked: revoke (soft-delete)
    revoked --> [*]: tombstone-retention worker hard-delete
```
