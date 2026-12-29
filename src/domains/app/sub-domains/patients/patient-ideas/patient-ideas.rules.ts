import {
  PATIENT_IDEA_SOURCE,
  PATIENT_IDEAS_CONCERN_LABELS,
  PATIENT_IDEAS_DENIAL_FILLERS,
  PATIENT_IDEAS_DENIALS,
  PATIENT_IDEAS_DENIED_LIST_WORDS,
  PATIENT_IDEAS_MAX,
  PATIENT_IDEAS_NOTE_REASON,
  PATIENT_IDEAS_PACKAGE_VISITS,
  type PatientIdeaSource,
} from './patient-ideas.constants.js';
import type { IdeaOffering, PatientIdea, PatientIdeasHistory } from './patient-ideas.types.js';

/**
 * Whether what comes right after `before` is denied — "no acne", "denies any hair loss", the second
 * of "no acne or pimples" — read back word by word to the start of its clause.
 */
function isDenied(before: string): boolean {
  const clause = before.split(/[.,;:!?\n]/).at(-1)!;
  let listWords = 0;
  for (const word of clause.toLowerCase().trim().split(/\s+/).reverse()) {
    if (PATIENT_IDEAS_DENIALS.has(word)) return true;
    if (word === 'or' || word === 'nor') listWords = PATIENT_IDEAS_DENIED_LIST_WORDS;
    else if (!PATIENT_IDEAS_DENIAL_FILLERS.has(word)) {
      if (listWords === 0) return false;
      listWords -= 1;
    }
  }
  return false;
}

/** Whether a text says `word` — in a place where it is not denied; a denied one, the next is read. */
function saysWord({ text, word }: { text: string; word: RegExp }): boolean {
  let from = 0;
  for (;;) {
    const match = word.exec(text.slice(from));
    if (!match) return false;
    const at = from + match.index;
    if (!isDenied(text.slice(0, at))) return true;
    from = at + match[0].length;
  }
}

/** Whether a text says one of `words` ({@link saysWord}). */
function says({ text, words }: { text: string; words: readonly RegExp[] }): boolean {
  return words.some((word) => saysWord({ text, word }));
}

/** The words that name a concern of {@link PATIENT_IDEAS_CONCERN_LABELS}. */
function wordsOf(concern: string): readonly RegExp[] {
  return PATIENT_IDEAS_CONCERN_LABELS.find((entry) => entry.label === concern)!.words;
}

/** How many words of `text` a service's name shares — which of several the text means. */
function sharedWords({ name, text }: { name: string; text: string }): number {
  const wordsIn = (value: string) => new Set(value.toLowerCase().match(/[a-z]+/g));
  const said = wordsIn(text);
  return [...wordsIn(name)].filter((word) => said.has(word)).length;
}

/** One kind of service: its names, best match first — a name in `never` is another kind. */
interface ServiceKind {
  names: readonly RegExp[];
  never?: RegExp;
}

/** Laser hair removal or reduction (LHR), by any of its names. */
const HAIR_REMOVAL =
  /\b(?:lhr|(?:unwanted|facial) hair|hair[\s-]?(?:removal|reduction|remover)|laser hair(?! (?:growth|regrowth|therapy|restoration|fall|loss)))\b/i;

/** Any service that takes hair away — never an answer to hair fall. */
const TAKES_HAIR_AWAY = new RegExp(
  `${HAIR_REMOVAL.source}|\\b(?:wax(?:ing)?|threading|epilation|electrolysis)\\b`,
  'i',
);

/** Gives hair back: PRP for hair or scalp, another hair service, a PRP that names no area. */
const HAIR_GROWTH: ServiceKind = {
  names: [
    /\bprp\b.*\b(?:hair|scalp)\b|\b(?:hair|scalp)\b.*\bprp\b/i,
    /\bhair[\s-]?(?:growth|regrowth|fall|loss)\b/i,
    /^(?!.*\blaser\b).*\b(?:hair|scalp)\b/i,
    /^prp(?:\s+(?:therapy|treatment|session|injection)s?)?[^a-z]*$/i,
  ],
  never: TAKES_HAIR_AWAY,
};

const PEEL = /\bpeel(?:s|ings?)?\b/i;
/** Hydra facial, HydraFacial — "hydration" and "dehydrated" are not one. */
const HYDRA = /\bhydra(?!t)/i;

/** A doctor's suggestion note → the offerings it points at (the prototype's keyword map). */
const SUGGESTION_KEYWORDS: readonly { note: RegExp; service: ServiceKind }[] = [
  { note: HAIR_REMOVAL, service: { names: [HAIR_REMOVAL] } },
  { note: PEEL, service: { names: [PEEL] } },
  { note: HYDRA, service: { names: [HYDRA, /\bfacials?\b/i] } },
  { note: HAIR_GROWTH.names[0]!, service: HAIR_GROWTH },
  {
    note: /\bprp\b/i,
    service: { names: [/\bprp\b/i, ...HAIR_GROWTH.names], never: TAKES_HAIR_AWAY },
  },
];

/** The concerns the rules answer, in order, with the offerings that answer them. */
const CONCERN_OFFERINGS: readonly { concern: string; service: ServiceKind }[] = [
  { concern: 'pigmentation', service: { names: [/\b(?:de?-?tan|peel(?:s|ings?)?)\b/i] } },
  { concern: 'hair fall', service: HAIR_GROWTH },
  { concern: 'acne', service: { names: [/\b(?:peel(?:s|ings?)?|acne)\b/i] } },
];

/** The last service → the package family it belongs to (two or more visits). */
const PACKAGE_KEYWORDS: readonly RegExp[] = [HAIR_REMOVAL, PEEL, /\b(?:facials?|hydra(?!t)\w*)\b/i];

/**
 * The plan's ideas from history by the prototype's rules (routes-final 7.N, PI1; H:4355–4367) —
 * what the patient file shows when there are no AI ideas.
 *
 * @remarks
 * - **Algorithm:** in order, each adding an offering at most once and never one in `excluded` (the
 *   plan's offerings that are not declined): the doctor's treatment suggestions by keyword; the
 *   complaints and diagnoses by the concerns they name, in whole words (pigmentation → a de-tan or
 *   peel, hair fall → PRP or another hair service but never hair removal, acne → a peel); two or
 *   more visits → a package (more than one session)
 *   of the last service's family; each package almost used up → the same offering, to renew; no
 *   visit and no idea yet → a consultation. The first {@link PATIENT_IDEAS_MAX}. An offering is
 *   found by name among the active ones: the kind's best name first, then the one that shares most words with the doctor's note, then catalogue order. The
 *   notes' own words are in a `reason` only for a caller who reads clinical notes
 *   (`canReadNotes`); anyone else reads {@link PATIENT_IDEAS_NOTE_REASON}.
 * - **Failure modes:** none — pure.
 */
export function ruleIdeas(options: {
  history: PatientIdeasHistory;
  offerings: readonly IdeaOffering[];
  excluded: ReadonlySet<number>;
  /** The caller holds `patient:clinical_record:read`. */
  canReadNotes: boolean;
}): PatientIdea[] {
  const { history, offerings, excluded, canReadNotes } = options;
  const ideas: PatientIdea[] = [];
  const isFree = (offering: IdeaOffering) =>
    !(excluded.has(offering.id) || ideas.some((idea) => idea.offering.id === offering.id));
  const find = ({
    service,
    text = '',
    packageOnly = false,
  }: {
    service: ServiceKind;
    /** What the note says: among several of the kind, the one named most like it. */
    text?: string | undefined;
    packageOnly?: boolean | undefined;
  }) => {
    const open = offerings.filter(
      (offering) =>
        isFree(offering) &&
        !service.never?.test(offering.name) &&
        (!packageOnly || offering.sessions > 1),
    );
    for (const name of service.names) {
      const [best] = open
        .filter((entry) => name.test(entry.name))
        .map((offering) => ({ offering, shared: sharedWords({ name: offering.name, text }) }))
        .sort((one, other) => other.shared - one.shared);
      if (best) return best.offering;
    }
    return undefined;
  };
  const noteReason = (words: string) => (canReadNotes ? words : PATIENT_IDEAS_NOTE_REASON);
  const push = ({
    offering,
    reason,
    source,
  }: {
    offering: IdeaOffering | undefined;
    reason: string;
    source: PatientIdeaSource;
  }) => {
    if (offering && isFree(offering)) ideas.push({ offering, reason, source });
  };

  for (const note of history.treatmentSuggestions) {
    const keyword = SUGGESTION_KEYWORDS.find((entry) => says({ text: note, words: [entry.note] }));
    if (keyword)
      push({
        offering: find({ service: keyword.service, text: note }),
        reason: noteReason(`Doctor's note · “${note}”`),
        source: PATIENT_IDEA_SOURCE.NOTE,
      });
  }
  const texts = [...history.complaints, ...history.diagnoses, ...history.treatmentSuggestions];
  for (const entry of CONCERN_OFFERINGS) {
    const words = wordsOf(entry.concern);
    if (!texts.some((text) => says({ text, words }))) continue;
    // The prototype names pigmentation by its complaint
    const complaint = history.complaints.find((text) => says({ text, words }));
    const label = entry.concern === 'pigmentation' ? (complaint ?? entry.concern) : entry.concern;
    push({
      offering: find({ service: entry.service }),
      reason: noteReason(`Complaint · ${label}`),
      source: PATIENT_IDEA_SOURCE.HISTORY,
    });
  }
  if (history.visitCount >= PATIENT_IDEAS_PACKAGE_VISITS && history.lastServiceName !== null) {
    const service = history.lastServiceName;
    const family = PACKAGE_KEYWORDS.find((entry) => entry.test(service));
    if (family) {
      push({
        offering: find({ service: { names: [family] }, packageOnly: true }),
        reason: `${history.visitCount} visits so far · a package saves on each session`,
        source: PATIENT_IDEA_SOURCE.CONSISTENCY,
      });
    }
  }
  for (const offeringId of history.packagesAlmostUsedOfferingIds) {
    push({
      offering: offerings.find((offering) => offering.id === offeringId),
      reason: 'Package almost used up · renew',
      source: PATIENT_IDEA_SOURCE.RENEW,
    });
  }
  if (history.visitCount === 0 && ideas.length === 0) {
    push({
      offering: find({ service: { names: [/\bconsult/i] } }),
      reason: 'First visit · start with a consultation',
      source: PATIENT_IDEA_SOURCE.FIRST,
    });
  }
  return ideas.slice(0, PATIENT_IDEAS_MAX);
}
