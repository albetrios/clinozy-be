/** A medicine's GST rate (MD12). */
export const MEDICINE_GST_PERCENT_VALUES = [0, 5, 12, 18, 28] as const;

/** The GST rate a medicine starts with ("preselected 12%"). */
export const MEDICINE_DEFAULT_GST_PERCENT = 12;

/** "Reorder at" and "Fill up to" start here (MD12). */
export const MEDICINE_DEFAULT_MIN_STOCK = 2;

/** "Fill up to" starts here (MD12). */
export const MEDICINE_DEFAULT_MAX_STOCK = 10;

/** The highest stock level, and the most packs a batch or an order line holds (4-digit steppers). */
export const MEDICINE_QUANTITY_MAX = 9999;

/**
 * The most loose units one pack holds (`chk_medicines_units_per_pack`). 1 = sold in whole packs;
 * above 1 = loose strips or tablets, and the medicine's stock counts units.
 */
export const MEDICINE_UNITS_PER_PACK_MAX = 1000;

/**
 * The most units any batch holds — {@link MEDICINE_QUANTITY_MAX} packs of the largest pack. A batch
 * counts units, so its own limit is that many packs × its medicine's units per pack.
 */
export const MEDICINE_BATCH_UNITS_MAX = MEDICINE_QUANTITY_MAX * MEDICINE_UNITS_PER_PACK_MAX;

/** A medicine's stock against its reorder level (MD12). */
export const MEDICINE_STOCK_LEVEL = {
  OK: 'ok',
  LOW: 'low',
  OUT: 'out',
} as const;

/** Allowed values of the medicines list's `stock_level`. */
export const MEDICINE_STOCK_LEVEL_VALUES = [
  MEDICINE_STOCK_LEVEL.OK,
  MEDICINE_STOCK_LEVEL.LOW,
  MEDICINE_STOCK_LEVEL.OUT,
] as const;

/** The "Nearest expiry" filter's windows, in days (MD12, MD14). */
export const MEDICINE_EXPIRY_WINDOW_DAYS_VALUES = [30, 60, 90] as const;

/**
 * How soon a pack expires to be near expiry, in days: the widest window the near-expiry discount is
 * set for, so a pack it was set on always takes it (MD14).
 */
export const MEDICINE_NEAR_EXPIRY_DAYS = 90;

/** Most batches a medicine carries in one save (MD13). */
export const MEDICINE_BATCHES_MAX = 50;

/** Most supplier prices a medicine carries (MD13). */
export const MEDICINE_SUPPLIER_PRICES_MAX = 20;

/** The highest near-expiry discount (MD14). */
export const MEDICINE_NEAR_EXPIRY_DISCOUNT_MAX = 90;
