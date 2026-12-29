import { describe, expect, it } from 'vitest';
import { PATIENT_IDEA_SOURCE } from '@/domains/app/sub-domains/patients/patient-ideas/patient-ideas.constants.js';
import { ruleIdeas } from '@/domains/app/sub-domains/patients/patient-ideas/patient-ideas.rules.js';
import type {
  IdeaOffering,
  PatientIdeasHistory,
} from '@/domains/app/sub-domains/patients/patient-ideas/patient-ideas.types.js';

/** An active offering of the menu. */
function offering(id: number, name: string, sessions = 1): IdeaOffering {
  return {
    id,
    publicId: `ofr_${String(id).padStart(21, 'a')}`,
    name,
    category: 'Skin',
    sessions,
    price: '1000.00',
  };
}

const CONSULTATION = offering(1, 'Consultation');
const D_TAN = offering(2, 'D-Tan facial');
const PEEL = offering(3, 'Chemical peel');
const PRP = offering(4, 'PRP hair therapy');
const LHR_SINGLE = offering(5, 'LHR full face');
const LHR_PACKAGE = offering(6, 'LHR full face package', 6);
const HYDRA = offering(7, 'Hydra facial');
const MENU = [CONSULTATION, D_TAN, PEEL, PRP, LHR_SINGLE, LHR_PACKAGE, HYDRA];

/** A patient with no history — each case adds what it reads. */
function history(overrides: Partial<PatientIdeasHistory> = {}): PatientIdeasHistory {
  return {
    treatmentSuggestions: [],
    complaints: [],
    diagnoses: [],
    visitCount: 0,
    lastServiceName: null,
    packagesAlmostUsedOfferingIds: [],
    ...overrides,
  };
}

/** The prototype's rules (routes-final 7.N, PI1) — what the plan shows without AI ideas. */
describe('ruleIdeas', () => {
  it('starts a first visit with a consultation', () => {
    const ideas = ruleIdeas({
      history: history(),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas).toEqual([
      {
        offering: CONSULTATION,
        reason: 'First visit · start with a consultation',
        source: PATIENT_IDEA_SOURCE.FIRST,
      },
    ]);
  });

  it("follows the doctor's suggestion note first, quoting it", () => {
    const ideas = ruleIdeas({
      history: history({ treatmentSuggestions: ['Start PRP next month'], visitCount: 1 }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas[0]).toEqual({
      offering: PRP,
      reason: "Doctor's note · “Start PRP next month”",
      source: PATIENT_IDEA_SOURCE.NOTE,
    });
  });

  it('answers complaints and diagnoses — pigmentation, hair fall, acne — once each', () => {
    const ideas = ruleIdeas({
      history: history({
        complaints: ['Uneven tan on cheeks'],
        diagnoses: ['Telogen effluvium with hair fall', 'Mild acne'],
        visitCount: 1,
      }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas.map((idea) => [idea.offering.id, idea.reason, idea.source])).toEqual([
      [D_TAN.id, 'Complaint · Uneven tan on cheeks', PATIENT_IDEA_SOURCE.HISTORY],
      [PRP.id, 'Complaint · hair fall', PATIENT_IDEA_SOURCE.HISTORY],
      [PEEL.id, 'Complaint · acne', PATIENT_IDEA_SOURCE.HISTORY],
    ]);
  });

  it('names pigmentation when the word comes from a diagnosis, not a complaint', () => {
    const ideas = ruleIdeas({
      history: history({ diagnoses: ['Melasma'], visitCount: 1 }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas[0]?.reason).toBe('Complaint · pigmentation');
  });

  it("suggests a package of the last service's family after two visits — never a single session", () => {
    const ideas = ruleIdeas({
      history: history({ visitCount: 3, lastServiceName: 'LHR full face' }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas).toEqual([
      {
        offering: LHR_PACKAGE,
        reason: '3 visits so far · a package saves on each session',
        source: PATIENT_IDEA_SOURCE.CONSISTENCY,
      },
    ]);
  });

  it('renews a package almost used up', () => {
    const ideas = ruleIdeas({
      history: history({ visitCount: 1, packagesAlmostUsedOfferingIds: [LHR_PACKAGE.id] }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas).toEqual([
      {
        offering: LHR_PACKAGE,
        reason: 'Package almost used up · renew',
        source: PATIENT_IDEA_SOURCE.RENEW,
      },
    ]);
  });

  it('never suggests an offering already in the plan, and takes the next match instead', () => {
    const ideas = ruleIdeas({
      history: history({ complaints: ['tan'], visitCount: 1 }),
      offerings: MENU,
      excluded: new Set([D_TAN.id]),
      canReadNotes: true,
    });

    expect(ideas.map((idea) => idea.offering.id)).toEqual([PEEL.id]);
  });

  it('suggests an offering at most once and stops at four', () => {
    const ideas = ruleIdeas({
      history: history({
        treatmentSuggestions: ['Peel', 'LHR', 'Hydra', 'PRP'],
        complaints: ['acne and tan'],
        visitCount: 2,
        lastServiceName: 'LHR',
        packagesAlmostUsedOfferingIds: [LHR_PACKAGE.id],
      }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });

    expect(ideas).toHaveLength(4);
    expect(new Set(ideas.map((idea) => idea.offering.id)).size).toBe(4);
  });

  it('answers nothing when the menu has no match', () => {
    expect(
      ruleIdeas({
        history: history({ complaints: ['tan'], visitCount: 1 }),
        offerings: [HYDRA],
        excluded: new Set(),
        canReadNotes: true,
      }),
    ).toEqual([]);
  });

  describe('reads whole words, one kind per service (fix-lane-four-edge-cases, LF12 – LF14)', () => {
    const REMOVAL = offering(20, 'Laser hair reduction – full face', 6);
    const REMOVAL_NAMED = offering(21, 'Unwanted hair laser');
    const EYE_PRP = offering(22, 'Under-eye PRP');
    const HAIR_PRP = offering(23, 'PRP for scalp');
    const SCAR_LASER = offering(24, 'Fractional laser for acne scars');
    const FACIAL_PACKAGE = offering(25, 'Carbon laser facial package', 4);
    const HAIR_SERVICE = offering(26, 'GFC hair therapy');
    const CLINIC = [REMOVAL, REMOVAL_NAMED, EYE_PRP, HAIR_SERVICE, HAIR_PRP, PEEL, FACIAL_PACKAGE];

    const ideasOf = (
      overrides: Partial<PatientIdeasHistory>,
      offerings: readonly IdeaOffering[] = CLINIC,
    ) =>
      ruleIdeas({
        history: history({ visitCount: 1, ...overrides }),
        offerings,
        excluded: new Set(),
        canReadNotes: true,
      }).map((idea) => idea.offering.id);

    it.each([
      'Hair fall since 3 months',
      'hairfall',
      'Hair-loss at the temples',
      'Losing her hair',
      'Thinning on the crown',
      'Alopecia areata',
      'Loosing a lot of hair',
      'My hair is falling',
    ])('answers "%s" with PRP for the scalp, never hair removal', (complaint) => {
      expect(ideasOf({ complaints: [complaint] })).toEqual([HAIR_PRP.id]);
    });

    it('takes another hair service without a PRP for hair, and nothing when only removal is left', () => {
      const complaints = ['Hair fall'];
      expect(ideasOf({ complaints }, [REMOVAL, EYE_PRP, HAIR_SERVICE])).toEqual([HAIR_SERVICE.id]);
      expect(ideasOf({ complaints }, [REMOVAL, REMOVAL_NAMED, EYE_PRP])).toEqual([]);
      expect(ideasOf({ complaints }, [REMOVAL, offering(27, 'PRP')])).toEqual([27]);
      expect(
        ideasOf({ complaints }, [
          offering(28, 'PRP elbow'),
          offering(29, 'Ovarian PRP'),
          offering(30, 'Full body waxing for hair'),
        ]),
      ).toEqual([]);
      expect(ideasOf({ complaints }, [offering(31, 'Laser hair fall treatment')])).toEqual([31]);
    });

    it.each([
      'Constant itching on legs',
      'Stan has a rash',
      'Skin thinning after a steroid cream',
      'Hypopigmentation on the back',
      'No acne, no hair fall',
      'Denies any hair loss',
      'No history of hair fall. No active acne',
      'No c/o hair fall, no h/o melasma',
      'No acne or pimples',
      'Feels scared',
      'Dehydrated skin, peeling',
    ])('finds nothing to answer in "%s"', (complaint) => {
      expect(ideasOf({ complaints: [complaint] })).toEqual([]);
    });

    it('still hears a concern named after a denied one', () => {
      expect(ideasOf({ complaints: ['No acne, but tan on arms'] })).toEqual([PEEL.id]);
    });

    it('follows a note to the same kind of service', () => {
      expect(ideasOf({ treatmentSuggestions: ['Laser hair removal, 6 sittings'] })).toEqual([
        REMOVAL.id,
      ]);
      expect(ideasOf({ treatmentSuggestions: ['Drink water, stay hydrated'] })).toEqual([]);
      expect(ideasOf({ treatmentSuggestions: ['Start PRP'] }, [REMOVAL, HAIR_SERVICE])).toEqual([
        HAIR_SERVICE.id,
      ]);
    });

    it('reads the aftercare in a note as aftercare, and "peeling" as a peel', () => {
      const menu = [
        REMOVAL,
        offering(32, 'Chemical Peeling'),
        offering(33, 'Back Peeling package', 4),
      ];
      expect(
        ideasOf({ treatmentSuggestions: ['Glycolic peel x4, no waxing for a week'] }, menu),
      ).toEqual([32]);
      expect(ideasOf({ treatmentSuggestions: ['Chemical peeling 4 sittings'] }, menu)).toEqual([
        32,
      ]);
      expect(ideasOf({ treatmentSuggestions: ['No LHR this month, start a peel'] }, menu)).toEqual([
        32,
      ]);
      expect(ideasOf({ complaints: ['Pigmentation on cheeks'] }, menu)).toEqual([32]);
      expect(ideasOf({ visitCount: 2, lastServiceName: 'Back Peeling' }, menu)).toEqual([33]);
      expect(ideasOf({ visitCount: 2, lastServiceName: 'Ear wax removal' }, menu)).toEqual([]);
    });

    it('takes the PRP the note names', () => {
      const suggest = (note: string, offerings: readonly IdeaOffering[]) =>
        ideasOf({ treatmentSuggestions: [note] }, offerings);
      expect(suggest('Under-eye PRP monthly', [HAIR_PRP, EYE_PRP])).toEqual([EYE_PRP.id]);
      expect(suggest('PRP for scalp', [EYE_PRP, HAIR_PRP])).toEqual([HAIR_PRP.id]);
    });

    it('never takes a scar laser or a laser facial for hair removal', () => {
      expect(ideasOf({ visitCount: 3, lastServiceName: SCAR_LASER.name })).toEqual([]);
      expect(ideasOf({ visitCount: 3, lastServiceName: 'Carbon laser facial' })).toEqual([
        FACIAL_PACKAGE.id,
      ]);
      expect(ideasOf({ visitCount: 3, lastServiceName: REMOVAL.name })).toEqual([REMOVAL.id]);
    });
  });

  it('quotes the complaint that names the pigmentation, not the first one', () => {
    const [idea] = ruleIdeas({
      history: history({ complaints: ['Itching', 'Dark spots on cheek'], visitCount: 1 }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: true,
    });
    expect(idea?.reason).toBe('Complaint · Dark spots on cheek');
  });

  it("keeps the notes' words from a caller who may not read notes", () => {
    const ideas = ruleIdeas({
      history: history({
        treatmentSuggestions: ['LHR only after abortion check-up'],
        complaints: ['HIV positive, dark spots on cheek'],
        diagnoses: ['Hair fall'],
        packagesAlmostUsedOfferingIds: [HYDRA.id],
      }),
      offerings: MENU,
      excluded: new Set(),
      canReadNotes: false,
    });
    expect(ideas.map((idea) => idea.reason)).toEqual([
      "From the doctor's notes",
      "From the doctor's notes",
      "From the doctor's notes",
      'Package almost used up · renew',
    ]);
  });
});
