/** The most ideas a patient's plan shows, stored or computed (routes-final 7.N, PI1). */
export const PATIENT_IDEAS_MAX = 4;

/** Which of the prototype's rules an idea came from (PI1). */
export const PATIENT_IDEA_SOURCE = {
  NOTE: 'note',
  HISTORY: 'history',
  CONSISTENCY: 'consistency',
  RENEW: 'renew',
  FIRST: 'first',
} as const;

/** One of {@link PATIENT_IDEA_SOURCE}'s values. */
export type PatientIdeaSource = (typeof PATIENT_IDEA_SOURCE)[keyof typeof PATIENT_IDEA_SOURCE];

/** How many visits make a package worth suggesting (PI1 — "a package saves on each session"). */
export const PATIENT_IDEAS_PACKAGE_VISITS = 2;

/** A package with at most this many sessions left is "almost used up" (PI1). */
export const PATIENT_IDEAS_RENEW_SESSIONS_LEFT = 1;

/** How many of the patient's clinical notes the rules read, newest first. */
export const PATIENT_IDEAS_NOTES_LIMIT = 60;

/** How many active offerings the rules choose from — the clinic's menu. */
export const PATIENT_IDEAS_OFFERINGS_LIMIT = 200;

/** What an idea from a clinical note says to a caller who may not read notes — never their words. */
export const PATIENT_IDEAS_NOTE_REASON = "From the doctor's notes";

/**
 * The concerns a complaint or a diagnosis note names, by the words that name them (PI1) — whole
 * words: "Constant" is no tan, "skin thinning" no hair fall, "hypopigmentation" no pigmentation.
 */
export const PATIENT_IDEAS_CONCERN_LABELS: readonly { label: string; words: RegExp }[] = [
  {
    label: 'pigmentation',
    words:
      /\b(?:(?:sun[\s-]?|de-?)?tan(?:s|ned|ning)?|(?:hyper)?pigment\w*|melasma|pih|uneven|dark (?:spot|patch)(?:s|es)?)\b/i,
  },
  { label: 'acne scars', words: /\bscar(?:s|red|ring)?\b/i },
  { label: 'acne', words: /\b(?:acne|pimples?|break-?outs?)\b/i },
  {
    label: 'hair fall',
    words:
      /\b(?:hair[\s-]?(?:fall(?:ing)?|loss|thinning|shedding)|(?:falling|thinning|shedding) hair|hair (?:is |are |has been |keeps )(?:falling|thinning|shedding)|(?:losing|loosing|loses|lost|loss of|thinning of)(?: (?:a lot of|lots of|the|my|his|her|their))* hair|thinning (?:at|on|over)(?: the)? (?:crown|scalp|temples?|hairline)|receding hairline|alopecia|bald(?:ing|ness)?)\b/i,
  },
  {
    label: 'unwanted hair',
    words: /\b(?:unwanted hair|facial hair|hirsut\w*|laser hair|lhr)\b/i,
  },
  { label: 'ageing', words: /\b(?:wrinkles?|fine lines?|ageing|aging|sagging)\b/i },
  { label: 'dark circles', words: /\bdark circles?\b/i },
  { label: 'dull skin', words: /\b(?:dull(?:ness)?|glow(?:ing)?)\b/i },
  { label: 'dandruff', words: /\b(?:dandruff|flak(?:es|y|ing))\b/i },
  { label: 'dry skin', words: /\b(?:dry skin|dryness)\b/i },
];

/**
 * What denies the concern right after it: "no acne", "denies any hair loss", "no h/o melasma", the
 * second of "no acne or pimples".
 */
export const PATIENT_IDEAS_DENIAL =
  /\b(?:no|not|nil|without|avoid|denies|denied)\s+(?:(?:any|active|new|known|more|(?:history|complaints?|signs?) of|h\/o|c\/o)\s+)*(?:(?:[a-z-]+\s+){1,3}(?:or|nor)\s+)*$/i;
