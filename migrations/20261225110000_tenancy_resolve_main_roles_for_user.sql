-- Migration: tenancy_resolve_main_roles_for_user
-- Created: 2026-12-25T11:00:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- The person's data export printed the membership status as the role (`role: "ACTIVE"`). The role
-- name sits in `tenancy.roles`, behind the organization-only tenant policy, so the export — which
-- reads in the person's own scope, across every clinic — cannot join it. This SECURITY DEFINER
-- reader names the main role of one person in each of the given organizations where they hold a
-- membership that has not ended (active, invited or suspended; `deleted_at IS NULL`).
--
--   tenancy.resolve_main_roles_for_user(user_public_id, organization_ids)
--     organization_id, role_public_id, role_name
--
-- EXECUTE goes to the two runtime roles only. No table, index or policy change.

CREATE FUNCTION tenancy.resolve_main_roles_for_user (
  user_public_id_param TEXT,
  organization_ids_param BIGINT[]
) RETURNS TABLE (
  organization_id BIGINT,
  role_public_id TEXT,
  role_name TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = tenancy, auth, public
AS $$
  SELECT
    membership_row.organization_id,
    role_row.public_id::text AS role_public_id,
    role_row.name::text AS role_name
  FROM tenancy.memberships AS membership_row
  INNER JOIN auth.users AS user_row
    ON user_row.id = membership_row.user_id
   AND user_row.public_id = user_public_id_param
   AND user_row.deleted_at IS NULL
  INNER JOIN tenancy.roles AS role_row ON role_row.id = membership_row.role_id
  WHERE membership_row.organization_id = ANY (organization_ids_param)
    AND membership_row.deleted_at IS NULL;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION tenancy.resolve_main_roles_for_user (TEXT, BIGINT[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION tenancy.resolve_main_roles_for_user (TEXT, BIGINT[]) TO clinozy_be_app, clinozy_be_maintenance;
