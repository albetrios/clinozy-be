/** Allowed values of `stock_items.category` (S6). */
export const STOCK_ITEM_CATEGORY_VALUES = [
  'creams_serums',
  'peels',
  'masks',
  'consumables',
  'equipment',
  'other',
] as const;

/** Allowed values of `stock_items.unit` (S6). */
export const STOCK_ITEM_UNIT_VALUES = [
  'piece',
  'tube',
  'bottle',
  'kit',
  'pack',
  'box',
  'vial',
  'ampoule',
  'sachet',
  'jar',
  'roll',
  'pair',
  'ml',
  'g',
  'litre',
] as const;

/** Allowed values of `stock_items.measure_unit` — what one unit holds (S6). */
export const STOCK_ITEM_MEASURE_UNIT_VALUES = ['ml', 'g', 'pcs', 'units'] as const;

/** An item's derived stock level (S6): `out` at zero, `low` at or under the minimum. */
export const STOCK_ITEM_LEVEL = {
  OK: 'ok',
  LOW: 'low',
  OUT: 'out',
} as const;

/** Allowed values of the derived `stock_level`. */
export const STOCK_ITEM_LEVEL_VALUES = [
  STOCK_ITEM_LEVEL.OK,
  STOCK_ITEM_LEVEL.LOW,
  STOCK_ITEM_LEVEL.OUT,
] as const;

/** A new item's minimum when none is sent (S6). */
export const STOCK_ITEM_DEFAULT_MIN_QUANTITY = 1;

/** A new item's maximum when none is sent (S6). */
export const STOCK_ITEM_DEFAULT_MAX_QUANTITY = 10;

/** The largest quantity a stock column holds. */
export const STOCK_QUANTITY_MAX = 999_999_999.999;

/**
 * How finely a balance and its movements are kept: a third of a tube is 0.333333333, so 10 g of a
 * 30 g tube reads back as exactly 10 g. What people type has three decimals.
 */
export const STOCK_BALANCE_COLUMN = { precision: 18, scale: 9 } as const;

/** The most days the Items tab's `lasts_days_to` filter takes — ten years (D81). */
export const STOCK_LASTS_DAYS_FILTER_MAX = 3650;
