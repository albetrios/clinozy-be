/** One access row as the repository reads it. */
interface BranchMemberRecord {
  membership_public_id: string;
  created_at: Date | string;
}

/** A member a replace took off the branch, with their visits still coming there. */
interface RemovedBranchMemberRecord {
  membership_public_id: string;
  upcoming_appointments: number;
}

/** Response shaping for a branch's member list — membership public ids and grant times, and
 * the members a replace removed with their coming visits. */
export const BranchMembersSerializer = {
  many(rows: readonly BranchMemberRecord[]) {
    return rows.map((row) => ({
      membership_id: row.membership_public_id,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    }));
  },

  /** Members a replace took off the branch, each with the visits still coming there (#202). */
  removed(rows: readonly RemovedBranchMemberRecord[]) {
    return rows.map((row) => ({
      membership_id: row.membership_public_id,
      upcoming_appointments: row.upcoming_appointments,
    }));
  },
};
