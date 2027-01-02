/** Allowed values of `offerings.category`. */
export const OFFERING_CATEGORY_VALUES = [
  'consultation',
  'treatment',
  'package',
  'lhr',
  'product',
] as const;

/**
 * The categories that sell sessions — treatment, package, laser hair removal: a bill line of one
 * creates a patient offering (PK4), and only there an extra-sessions offer gives anything (M26).
 */
export const OFFERING_SESSION_CATEGORY_VALUES = ['treatment', 'package', 'lhr'] as const;

/** Allowed values of `offerings.specialty`. */
export const OFFERING_SPECIALTY_VALUES = [
  'skin',
  'hair',
  'dental',
  'gynac',
  'physio',
  'general',
] as const;
