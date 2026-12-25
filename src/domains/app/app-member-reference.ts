import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import type { BaseRecordReference } from './base-record.types.js';

/**
 * A body field that names a team member — a membership of the organization (`mem_…` on the wire,
 * the membership's internal id in the column).
 *
 * @remarks
 * - **Algorithm:** binds the field to tenancy's `memberships` table, which the base repository
 *   joins to resolve and check the id; the 400 for an unknown id says "team member".
 * - **Notes:** the one place the app's record descriptors reach the tenancy schema, so the
 *   services that declare them stay inside the app domain (the cross-domain service boundary).
 */
export function memberReference(field: string): BaseRecordReference {
  return { field, table: memberships, label: 'team member' };
}

/**
 * {@link memberReference} for the member who owns the record (a lead's or a task's
 * `owner_membership_id`), which the leave step gives back when they go.
 *
 * @remarks
 * - **Algorithm:** the same field, with the member held `FOR SHARE` until the write commits
 *   ({@link BaseRecordReference.isOwner}): an assignment that races the member's leaving either
 *   finds them gone (400) or is seen and released by the leave step.
 */
export function ownerMemberReference(field: string): BaseRecordReference {
  return { ...memberReference(field), isOwner: true };
}
