import { toText } from '@/shared/utils/validation/record-fields.util.js';
import {
  type BaseRecordRow,
  findMembershipIdOfUser,
} from '@/domains/app/base-record.repository.js';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import {
  type StockMove,
  type StockMoveResult,
  StockItemsRepository,
} from '@/domains/app/sub-domains/stock/stock-items/stock-items.repository.js';
import { ConflictError } from '@/shared/errors/index.js';
import { StockItemMovementsRepository } from './stock-item-movements.repository.js';

const itemsRepository = new StockItemsRepository();
const movementsRepository = new StockItemMovementsRepository();

/** A stock quantity in thousandths, as people type and count it (S4). */
export function quantityMilli(value: unknown): number {
  return Math.round(Number(value ?? 0) * 1000);
}

/** Thousandths back to a quantity, as the decimal text a write sends. */
export function quantityText(milli: number): string {
  return (milli / 1000).toFixed(3);
}

/** A balance and the figure the person saw when they counted — undefined from a website that sends none. */
export interface SeenBalance {
  name: unknown;
  /** The balance now. */
  quantity: unknown;
  /** What the screen showed. */
  expected: number | undefined;
}

/**
 * Refuses a count typed against another balance than the one there now: nobody can tell whether what
 * moved in between was before or after the counting, so the items are counted again.
 *
 * @remarks
 * - **Algorithm:** compared in thousandths, what a screen shows and sends (S4); a balance without a
 *   seen figure is not compared.
 * - **Failure modes:** `ConflictError` `stock_changed` naming every item that moved.
 */
export function assertBalancesAsSeen(balances: readonly SeenBalance[]): void {
  const moved = balances.filter(
    ({ quantity, expected }) =>
      expected !== undefined && quantityMilli(quantity) !== quantityMilli(expected),
  );
  if (moved.length === 0) return;
  throw new ConflictError('errors:stockChanged', {
    names: moved.map(({ name }) => toText(name)).join(', '),
  }).withReason('stock_changed');
}

/** The same change the other way round — what a revert moves. */
export function oppositeChange(change: unknown): string {
  const text = toText(change);
  return text.startsWith('-') ? text.slice(1) : `-${text}`;
}

/**
 * S5: moves a live item's balance ({@link StockMove}) on its locked row and answers the change and
 * the balance it left — below zero is a 409 `not_enough_stock` naming what is left, in the measure
 * when the amount was.
 *
 * @remarks
 * - **Algorithm:** the row is locked, then moved only while it stays at or above zero, so
 *   concurrent movements can never take it below.
 * - **Failure modes:** `ConflictError` `not_enough_stock`.
 */
export async function moveStock(options: {
  stockItemId: number;
  move: StockMove;
}): Promise<StockMoveResult> {
  const moved = await itemsRepository.moveQuantity({
    id: options.stockItemId,
    move: options.move,
  });
  if (moved !== null) return moved;
  const item = await itemsRepository.findById(options.stockItemId);
  const inMeasure = options.move.kind === 'measure';
  const left = Number(item?.quantity ?? 0) * (inMeasure ? Number(item?.size_per_unit) : 1);
  throw new ConflictError('errors:stockNotEnough', {
    quantity: quantityMilli(left) / 1000,
    unit: toText(inMeasure ? item?.measure_unit : item?.unit),
  }).withReason('not_enough_stock');
}

/** What one movement says beyond its item, type and change (S7, S8, S14). */
export interface StockMovementLinks {
  used_for?: string | null;
  note?: string | null;
  patient_treatment_id?: number | null;
  stock_purchase_id?: number | null;
  stock_count_id?: number | null;
  reverts_stock_item_movement_id?: number | null;
  revert_reason?: string | null;
}

/**
 * S5: writes one movement — the item's balance moved and the row that records the change it made,
 * with the balance it left and the caller as its author (K2) — inside the caller's transaction.
 *
 * @remarks
 * - **Failure modes:** `ConflictError` `not_enough_stock`; a second revert of one movement violates
 *   `idx_stock_item_movements_reverts` (the caller maps it).
 */
export async function writeStockMovement(options: {
  context: BaseRecordWriteContext;
  stockItemId: number;
  type: string;
  move: StockMove;
  links?: StockMovementLinks;
}): Promise<BaseRecordRow> {
  const { context } = options;
  const { change, after } = await moveStock({
    stockItemId: options.stockItemId,
    move: options.move,
  });
  return movementsRepository.insert({
    ...options.links,
    organization_id: context.organizationId,
    stock_item_id: options.stockItemId,
    type: options.type,
    quantity_change: change,
    quantity_after: after,
    author_membership_id: await findMembershipIdOfUser({
      organizationId: context.organizationId,
      userId: context.userId,
    }),
    created_by_user_id: context.userId,
  });
}
