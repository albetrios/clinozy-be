import {
  PATIENT_IDEA_SOURCE,
  PATIENT_IDEAS_CONCERN_LABELS,
  PATIENT_IDEAS_DENIAL,
  PATIENT_IDEAS_MAX,
  PATIENT_IDEAS_NOTE_REASON,
  PATIENT_IDEAS_PACKAGE_VISITS,
  type PatientIdeaSource,
} from './patient-ideas.constants.js';
import type { IdeaOffering, PatientIdea, PatientIdeasHistory } from './patient-ideas.types.js';

/** Whether a text names a concern — in a place where it is not denied ("no acne"). */
function namesConcern({ text, words }: { text: string; words: RegExp }): boolean {
  return [...text.matchAll(new RegExp(words, 'gi'))].some(
    (match) => !PATIENT_IDEAS_DENIAL.test(text.slice(0, match.index)),
  );
}

/** The words that name a concern of {@link PATIENT_IDEAS_CONCERN_LABELS}. */
function wordsOf(concern: string): RegExp {
  return PATIENT_IDEAS_CONCERN_LABELS.find((entry) => entry.label === concern)!.words;
}

/** One kind of service: its names, best match first — a name in `never` is another kind. */
interface ServiceKind {
  names: readonly RegExp[];
  never?: RegExp;
}

/** Takes hair away: LHR, laser hair removal or reduction, unwanted hair, waxing. */
const HAIR_REMOVAL =
  /\b(?:lhr|(?:unwanted|facial) hair|hair[\s-]?(?:removal|reduction|remover)|laser hair(?! (?:growth|regrowth|therapy|restoration))|wax(?:ing)?|epilation|electrolysis)\b/i;

/** Gives hair back: PRP for hair or scalp, another hair service, a PRP for no other area. */
const HAIR_GROWTH: ServiceKind = {
  names: [
    /\bprp\b.*\b(?:hair|scalp)\b|\b(?:hair|scalp)\b.*\bprp\b/i,
    /^(?!.*\blaser\b).*\b(?:hair|scalp)\b|\bhair (?:re)?growth\b/i,
    /^(?!.*\b(?:eyes?|face|facial|skin|scars?|knees?|joints?|hands?|neck)\b).*\bprp\b/i,
  ],
  never: HAIR_REMOVAL,
};

const PEEL = /\bpeels?\b/i;
/** Hydra facial, HydraFacial — "hydration" and "dehydrated" are not one. */
const HYDRA = /\bhydra(?!t)/i;

/** A doctor's suggestion note → the offerings it points at (the prototype's keyword map). */
const SUGGESTION_KEYWORDS: readonly { note: RegExp; service: ServiceKind }[] = [
  { note: HAIR_REMOVAL, service: { names: [HAIR_REMOVAL] } },
  { note: PEEL, service: { names: [PEEL] } },
  { note: HYDRA, service: { names: [HYDRA, /\bfacials?\b/i] } },
  { note: /\bprp\b/i, service: { names: [/\bprp\b/i, ...HAIR_GROWTH.names], never: HAIR_REMOVAL } },
];

/** The concerns the rules answer, in order, with the offerings that answer them. */
const CONCERN_OFFERINGS: readonly { concern: string; service: ServiceKind }[] = [
  { concern: 'pigmentation', service: { names: [/\bd(?:e)?-?tan\b|\bpeels?\b/i] } },
  { concern: 'hair fall', service: HAIR_GROWTH },
  { concern: 'acne', service: { names: [/\b(?:peels?|acne)\b/i] } },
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
 *   found by name among the active ones: the kind's best name first, then catalogue order. The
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
    packageOnly = false,
  }: {
    service: ServiceKind;
    packageOnly?: boolean | undefined;
  }) => {
    const open = offerings.filter(
      (offering) =>
        isFree(offering) &&
        !service.never?.test(offering.name) &&
        (!packageOnly || offering.sessions > 1),
    );
    for (const name of service.names) {
      const offering = open.find((entry) => name.test(entry.name));
      if (offering) return offering;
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
    const keyword = SUGGESTION_KEYWORDS.find((entry) => entry.note.test(note));
    if (keyword)
      push({
        offering: find({ service: keyword.service }),
        reason: noteReason(`Doctor's note · “${note}”`),
        source: PATIENT_IDEA_SOURCE.NOTE,
      });
  }
  const texts = [...history.complaints, ...history.diagnoses, ...history.treatmentSuggestions];
  for (const entry of CONCERN_OFFERINGS) {
    const words = wordsOf(entry.concern);
    if (!texts.some((text) => namesConcern({ text, words }))) continue;
    // The prototype names pigmentation by its complaint
    const complaint = history.complaints.find((text) => namesConcern({ text, words }));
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
