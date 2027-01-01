import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';
import { MedicalSalesRepository } from '@/domains/app/sub-domains/medical/medical-sales/medical-sales.repository.js';

/** Every statement the repository sends, and the rows the next one answers with. */
const database = vi.hoisted(() => ({
  sent: [] as string[],
  rows: [] as unknown[][],
}));

vi.mock('@/infrastructure/database/contexts/database-context-runtime.js', () => ({
  getRequestDatabase: () =>
    drizzle({
      client: {
        query: async (config: string | { text: string }) => {
          database.sent.push(typeof config === 'string' ? config : config.text);
          const rows = database.rows;
          return { rows, rowCount: rows.length, fields: [] };
        },
      } as never,
    }),
}));

const repository = new MedicalSalesRepository();

const OPTIONS = {
  organizationId: 7,
  q: undefined,
  createdFrom: undefined,
  createdTo: undefined,
  branchScope: undefined,
  limit: 1,
};

/**
 * Bug 211: "Send payment reminders" counts every buyer who owes, not only the page. The count and
 * the total are window sums in the rows' own statement, so a sale saved while it reads is in both
 * or in neither — there is no second read to disagree with the first.
 */
describe('MedicalSalesRepository.findDues — the page and the whole answer', () => {
  it('reads the rows and the totals of every matching buyer in one statement, before the limit', async () => {
    database.sent.length = 0;
    database.rows = [];
    await repository.findDues(OPTIONS);
    expect(database.sent).toHaveLength(1);
    const [statement = ''] = database.sent;
    expect(statement).toMatch(/count\(\*\) over \(\)/);
    expect(statement).toMatch(/sum\(sum\([^)]*"due_amount"\)\) over \(\)/);
    expect(statement.indexOf('over ()')).toBeLessThan(statement.indexOf(' limit '));
  });

  it('answers the whole count and total beside the capped rows, without the window fields', async () => {
    database.rows = [
      // node-postgres rows arrive as arrays in the selected order.
      ['ctc_a', '600.00', 2, '2026-12-01', [], 3, '1050.50'],
    ];
    const page = await repository.findDues(OPTIONS);
    expect(page.customer_count).toBe(3);
    expect(page.due_total).toBe('1050.50');
    expect(page.rows).toHaveLength(1);
    expect(Object.keys(page.rows[0] ?? {}).sort()).toEqual([
      'contact_id',
      'due_total',
      'oldest_sold_at',
      'sale_count',
      'sales',
    ]);
  });

  it('answers zeros when no buyer matches', async () => {
    database.rows = [];
    expect(await repository.findDues(OPTIONS)).toEqual({
      rows: [],
      customer_count: 0,
      due_total: '0',
    });
  });

  it('answers zeros without a read when the caller sees no branch', async () => {
    database.sent.length = 0;
    const page = await repository.findDues({
      ...OPTIONS,
      branchScope: { column: 'branch_id', ids: [] },
    });
    expect(page).toEqual({ rows: [], customer_count: 0, due_total: '0' });
    expect(database.sent).toHaveLength(0);
  });
});
