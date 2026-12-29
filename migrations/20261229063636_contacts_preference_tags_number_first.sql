-- Migration: contacts_preference_tags_number_first
-- Created: 2026-12-29T06:36:36.814Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-bill-save-and-contact-form (bug 15, BF4): a custom preference may start with a number
-- ("10_to_11_am_only"), so each tag is ^[a-z0-9][a-z0-9_]{1,39}$. Wider than before: every stored tag
-- and every write of the previous release still fits. The constraint is replaced in one transaction.

ALTER TABLE app.contacts DROP CONSTRAINT IF EXISTS chk_contacts_preference_tags;
--> statement-breakpoint
ALTER TABLE app.contacts ADD CONSTRAINT chk_contacts_preference_tags
  CHECK (cardinality(preference_tags) <= 12 AND array_to_string(preference_tags, ',') ~ '^([a-z0-9][a-z0-9_]{1,39}(,[a-z0-9][a-z0-9_]{1,39})*)?$') NOT VALID;
--> statement-breakpoint
ALTER TABLE app.contacts VALIDATE CONSTRAINT chk_contacts_preference_tags;
