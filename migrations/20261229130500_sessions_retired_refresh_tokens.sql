-- Migration: sessions_retired_refresh_tokens
-- Created: 2026-12-29T13:05:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-nine-edge-cases (bug 39). A page reloaded three times on a slow connection presented a
-- refresh secret two steps old. Only the last retired one was remembered, so the third reload read as
-- a stolen secret and signed the person out on every device.
--
-- A session now remembers every refresh secret it retired within the last minute: a list of
-- `{"hash": <sha256 hex>, "retired_at": <ISO 8601>}`, at most twenty, pruned by each rotation
-- (`REFRESH_TOKEN_REUSE_GRACE_MS`, `MAX_RETIRED_REFRESH_TOKENS`).
--
-- Expand only: `previous_refresh_token_hash` and `refresh_token_rotated_at` stay, and are still
-- written, for the release before this one. The default is a constant, so no row is rewritten. The
-- refresh is keyed on app.current_session_public_id, so no policy changes.

ALTER TABLE auth.sessions
  ADD COLUMN IF NOT EXISTS retired_refresh_tokens jsonb NOT NULL DEFAULT '[]'::jsonb;
