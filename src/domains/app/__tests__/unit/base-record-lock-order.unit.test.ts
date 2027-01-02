import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';
import { resolveRecordIds } from '@/domains/app/base-record.repository.js';
import { BranchesRepository } from '@/domains/app/sub-domains/branches/branches.repository.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';

/** Every statement the repository sends, as Postgres would receive it. */
const sent = vi.hoisted(() => [] as string[]);

vi.mock('@/infrastructure/database/contexts/database-context-runtime.js', () => ({
  getRequestDatabase: () =>
    drizzle({
      client: {
        query: async (config: string | { text: string }) => {
          sent.push(typeof config === 'string' ? config : config.text);
          return { rows: [], rowCount: 0, fields: [] };
        },
      } as never,
    }),
}));

/**
 * Iteration 21, S3e: `resolveRecordIds` with `forShare` takes its row locks in ascending internal
 * id order — the order every other hold of the same rows takes (a team save's or a role sweep's
 * `FOR NO KEY UPDATE` on the members, in id order). Rows locked in the order the `public_id` index
 * returns them would let a default-staff `PATCH` share-lock D9 and then wait for D5 while a sweep
 * holds D5 and waits for D9: a deadlock (40P01). Postgres locks a `SELECT … ORDER BY … FOR SHARE`
 * row by row after the sort, so the statement's `ORDER BY id` is the lock order.
 */
describe('resolveRecordIds locks in internal id order', () => {
  it('a FOR SHARE read orders by the internal id before it locks', async () => {
    sent.length = 0;
    await resolveRecordIds({
      table: memberships,
      organizationId: 41,
      publicIds: ['mem_zzzzzzzzzzzzzzzzzzzzz', 'mem_aaaaaaaaaaaaaaaaaaaaa'],
      forShare: true,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/order by ("tenancy"\.)?"memberships"\."id"( asc)? for share$/i);
  });

  it('a branch FOR SHARE read orders by the internal id too, as lockManyForSave does', async () => {
    sent.length = 0;
    await new BranchesRepository().findIdsByPublicIds(
      41,
      ['br_zzzzzzzzzzzzzzzzzzzzz', 'br_aaaaaaaaaaaaaaaaaaaaa'],
      {
        forShare: true,
      },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/order by ("app"\.)?"branches"\."id"( asc)? for share$/i);
  });
});
