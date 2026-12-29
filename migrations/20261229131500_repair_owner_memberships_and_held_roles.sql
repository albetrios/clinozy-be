-- Migration: repair_owner_memberships_and_held_roles
-- Created: 2026-12-29T13:15:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-ten-edge-cases (bugs 13, 15): what two writes sent at the same moment left behind, before they
-- took turns.
--
-- 1. Bug 13 — an owner whose membership was suspended or ended while the organization was handed to them:
--    the owner is always an active member, so the membership is active again — with the Owner role, also
--    when a colleague has invited the owner back with another one. An organization whose
--    owner's account is deleted (or going), or who has no membership left, is reported with a NOTICE — a person
--    has to choose its owner.
-- 2. Bug 15 — a role deleted while a live member was given it: a role somebody holds cannot be deleted, so
--    it comes back. When a live role has its name it stays deleted and is reported with a NOTICE — a
--    manager gives that member another role.
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the statements run
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE auth.users NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.organizations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.memberships NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.membership_additional_roles NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.roles NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE tenancy.memberships
SET status = 'active', deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    role_id = COALESCE(owner_role_id, role_id), joined_at = COALESCE(joined_at, now()),
    updated_at = GREATEST(now(), created_at)
FROM (
  SELECT owner_membership_id, owner_role_id
  FROM (
    SELECT id AS owner_membership_id, organization_id, user_id, status AS owner_status,
           deleted_at AS ended_at, delete_reason AS end_reason,
           row_number() OVER (
             PARTITION BY organization_id, user_id
             ORDER BY (deleted_at IS NULL) DESC, deleted_at DESC, id DESC
           ) AS place
    FROM tenancy.memberships
  ) AS latest
  JOIN (
    SELECT id AS organization_id, owner_user_id AS user_id
    FROM tenancy.organizations
    WHERE deleted_at IS NULL
  ) AS owners USING (organization_id, user_id)
  LEFT JOIN (
    SELECT id AS owner_role_id, organization_id
    FROM tenancy.roles
    WHERE is_system AND name = 'Owner' AND deleted_at IS NULL
  ) AS owner_roles USING (organization_id)
  WHERE place = 1
    AND (ended_at IS NOT NULL OR owner_status <> 'active')
    AND end_reason IS DISTINCT FROM 'account_deleted'
) AS locked_out
WHERE id = owner_membership_id;
--> statement-breakpoint

UPDATE tenancy.roles
SET deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), created_at)
FROM (
  SELECT held_role_id
  FROM (
    SELECT id AS held_role_id, organization_id, name,
           row_number() OVER (PARTITION BY organization_id, name ORDER BY deleted_at DESC, id DESC) AS place
    FROM tenancy.roles
    WHERE deleted_at IS NOT NULL
      AND id IN (
        SELECT role_id FROM tenancy.memberships WHERE deleted_at IS NULL
        UNION
        SELECT extra.role_id
        FROM tenancy.membership_additional_roles AS extra
        JOIN tenancy.memberships AS member ON member.id = extra.membership_id
        WHERE member.deleted_at IS NULL
      )
  ) AS gone
  LEFT JOIN (
    SELECT organization_id, name, true AS is_live FROM tenancy.roles WHERE deleted_at IS NULL
  ) AS live USING (organization_id, name)
  WHERE place = 1 AND is_live IS NULL
) AS held
WHERE id = held_role_id;
--> statement-breakpoint

DO $$
DECLARE
  finding RECORD;
BEGIN
  FOR finding IN
    SELECT organization.public_id
    FROM tenancy.organizations AS organization
    LEFT JOIN tenancy.memberships AS owner_member
      ON owner_member.organization_id = organization.id
     AND owner_member.user_id = organization.owner_user_id
     AND owner_member.deleted_at IS NULL
     AND owner_member.status = 'active'
    LEFT JOIN auth.users AS owner
      ON owner.id = organization.owner_user_id
     AND owner.deleted_at IS NULL
     AND owner.deletion_started_at IS NULL
    WHERE organization.deleted_at IS NULL
      AND organization.type = 'TEAM'
      AND (owner_member.id IS NULL OR owner.id IS NULL)
    ORDER BY organization.public_id
  LOOP
    RAISE NOTICE 'left for a person: % has no owner who can open it', finding.public_id;
  END LOOP;
  FOR finding IN
    SELECT DISTINCT member.public_id
    FROM tenancy.memberships AS member
    LEFT JOIN tenancy.membership_additional_roles AS extra ON extra.membership_id = member.id
    JOIN tenancy.roles AS held ON held.id IN (member.role_id, extra.role_id)
    WHERE member.deleted_at IS NULL AND held.deleted_at IS NOT NULL
    ORDER BY member.public_id
  LOOP
    RAISE NOTICE 'left for a person: % holds a deleted role whose name another role has', finding.public_id;
  END LOOP;
END $$;
--> statement-breakpoint

ALTER TABLE auth.users FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.membership_additional_roles FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.roles FORCE ROW LEVEL SECURITY;
