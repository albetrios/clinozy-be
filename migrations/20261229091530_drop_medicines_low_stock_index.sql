-- migration-transaction: none reason="DROP INDEX CONCURRENTLY cannot run in a transaction"
-- Migration: drop_medicines_low_stock_index
-- Created: 2026-12-29T09:15:30.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-five-edge-cases (bug 54): "Low stock" now counts the unexpired batches, which
-- idx_medicine_batches_medicine_stock serves. This partial index on quantity <= min_stock has no reader
-- left and only costs every stock move a write.

DROP INDEX CONCURRENTLY IF EXISTS app.idx_medicines_organization_low;
