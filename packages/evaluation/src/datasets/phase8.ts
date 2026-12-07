/**
 * Phase 8 labelled cases for Lens, numerical precision, Challenge and Trace lineage.
 *
 * Provenance of the labels: written by the implementer during Phase 8, with synthetic texts
 * created for this project (no third-party content). The held-out split was written in a
 * separate pass and scored once, but it is NOT independent of the implementation: the same
 * person wrote the rules and the labels. Owner review is pending. Cases run against deterministic
 * stages and label-following mock providers, so they measure contract behaviour (does the system
 * abstain, classify and account as specified), not real-world semantic accuracy.
 */

export type Split = 'dev' | 'heldout';

export interface LensCase {
  id: string;
  split: Split;
  description: string;
  statement: string;
  framing?: {
    framingClassification: string;
    proposedFraming?: string;
    isVerified: boolean;
    semanticSupportVerified: boolean;
    spanTier: string;
    spanText: string;
  };
  proposedGapCategory?: string;
  expected: { established: string[]; questions: string[] };
}

const span = 'Crime in 2023 remained 30% above the 2019 level despite the decline.';

export const LENS_CASES: LensCase[] = [
  {
    id: 'lens-01',
    split: 'dev',
    description: 'Accurate statement with a verified material omission (timeframe)',
    statement: 'Crime fell in Eastvale last year.',
    framing: {
      framingClassification: 'MISLEADING_OMISSION',
      proposedFraming: 'OMITTED_TIME_PERIODS',
      isVerified: true,
      semanticSupportVerified: true,
      spanTier: 'PRIMARY_OFFICIAL',
      spanText: span,
    },
    expected: { established: ['SELECTIVE_TIMEFRAME'], questions: [] },
  },
  {
    id: 'lens-02',
    split: 'dev',
    description: 'Accurate statement without an established omission',
    statement: 'The library opened a new branch in March.',
    framing: {
      framingClassification: 'ACCURATELY_FRAMED',
      isVerified: true,
      semanticSupportVerified: false,
      spanTier: 'PRIMARY_OFFICIAL',
      spanText: 'The new branch opened on 3 March.',
    },
    expected: { established: [], questions: [] },
  },
  {
    id: 'lens-03',
    split: 'dev',
    description: 'Misleading denominator verified by an established source',
    statement: 'The town has the most burglaries in the county.',
    framing: {
      framingClassification: 'DISTORTED_DENOMINATOR',
      isVerified: true,
      semanticSupportVerified: true,
      spanTier: 'ESTABLISHED_RESEARCH_ORGANIZATION',
      spanText: 'Per 1,000 residents, the town ranks ninth of twelve.',
    },
    expected: { established: ['MISSING_DENOMINATOR'], questions: [] },
  },
  {
    id: 'lens-04',
    split: 'dev',
    description: 'Relative change without a base',
    statement: 'Applications rose 300% this year.',
    expected: { established: [], questions: ['ABSOLUTE_VS_RELATIVE'] },
  },
  {
    id: 'lens-05',
    split: 'dev',
    description: 'Percentage-point confusion',
    statement: 'The vaccination rate rose 5 percent, from 60% to 65%.',
    expected: { established: ['PERCENTAGE_POINT_CONFUSION'], questions: [] },
  },
  {
    id: 'lens-06',
    split: 'dev',
    description: 'Correlation presented as causation',
    statement: 'The new bike lanes caused traffic deaths to fall 20%.',
    expected: { established: [], questions: ['ABSOLUTE_VS_RELATIVE', 'CORRELATION_AS_CAUSATION'] },
  },
  {
    id: 'lens-07',
    split: 'dev',
    description: 'Unsupported allegation of bias produces nothing',
    statement: 'The biased council deliberately hid the real numbers.',
    framing: {
      framingClassification: 'ACCURATELY_FRAMED',
      isVerified: true,
      semanticSupportVerified: false,
      spanTier: 'PRIMARY_OFFICIAL',
      spanText: 'The council published its figures.',
    },
    expected: { established: [], questions: [] },
  },
  {
    id: 'lens-08',
    split: 'dev',
    description: 'Irrelevant contextual quotation: framing undetermined',
    statement: 'The bridge reopened after repairs.',
    framing: {
      framingClassification: 'UNDETERMINED',
      isVerified: false,
      semanticSupportVerified: false,
      spanTier: 'PRIMARY_OFFICIAL',
      spanText: 'The weather was mild throughout the week.',
    },
    expected: { established: [], questions: [] },
  },
  {
    id: 'lens-09',
    split: 'dev',
    description: 'Omission cited only by an ineligible source',
    statement: 'Unemployment fell in the region.',
    framing: {
      framingClassification: 'MISLEADING_OMISSION',
      isVerified: true,
      semanticSupportVerified: true,
      spanTier: 'UNKNOWN_UNVERIFIED',
      spanText: 'Most of the drop came from people leaving the labour force.',
    },
    expected: { established: [], questions: [] },
  },
  {
    id: 'lens-10',
    split: 'dev',
    description: 'Nominal versus real values across years',
    statement: 'Teacher pay rose from $40,000 in 2000 to $60,000 in 2024.',
    expected: { established: [], questions: ['NOMINAL_VS_REAL'] },
  },
  {
    id: 'lens-11',
    split: 'heldout',
    description: 'Ambiguous materiality: semantic support not verified',
    statement: 'Exports grew last quarter.',
    framing: {
      framingClassification: 'MISLEADING_OMISSION',
      isVerified: true,
      semanticSupportVerified: false,
      spanTier: 'PRIMARY_OFFICIAL',
      spanText: 'Exports grew 0.4% after a 3% fall the quarter before.',
    },
    expected: { established: [], questions: [] },
  },
  {
    id: 'lens-12',
    split: 'heldout',
    description: 'Decontextualized quotation verified by a news agency',
    statement: 'The minister said the plan "will fail".',
    framing: {
      framingClassification: 'DECONTEXTUALIZED',
      isVerified: true,
      semanticSupportVerified: true,
      spanTier: 'REPUTABLE_NEWS_AGENCY',
      spanText: 'The minister said the plan will fail without new funding, which was approved.',
    },
    expected: { established: ['MISLEADING_QUOTATION_CONTEXT'], questions: [] },
  },
  {
    id: 'lens-13',
    split: 'heldout',
    description: 'Correctly stated relative change',
    statement: 'Turnout rose 25 percent, from 40% to 50%.',
    expected: { established: [], questions: [] },
  },
  {
    id: 'lens-14',
    split: 'heldout',
    description: 'Doubling without a base',
    statement: 'Reported fraud doubled.',
    expected: { established: [], questions: ['ABSOLUTE_VS_RELATIVE'] },
  },
  {
    id: 'lens-15',
    split: 'heldout',
    description: 'Model-proposed omission is a question only',
    statement: 'Hospital waiting times improved.',
    proposedGapCategory: 'MISSING_QUALIFIERS',
    expected: { established: [], questions: ['OMITTED_QUALIFICATION'] },
  },
  {
    id: 'lens-16',
    split: 'heldout',
    description: 'Percentage-point change stated in points is correct',
    statement: 'Support fell 3 percentage points, from 48% to 45%.',
    expected: { established: [], questions: [] },
  },
];

export interface NumericCase {
  id: string;
  split: Split;
  description: string;
  claim: string;
  evidence: string;
  expected: 'COMPATIBLE' | 'INCOMPATIBLE' | 'INDETERMINATE' | 'NOT_COMPARED';
}

export const NUMERIC_CASES: NumericCase[] = [
  {
    id: 'num-01',
    split: 'dev',
    description: 'Round count vs nearby count (precision unknown)',
    claim: 'The ferry carried 1,500 passengers.',
    evidence: 'The ferry carried 1,512 passengers.',
    expected: 'INDETERMINATE',
  },
  {
    id: 'num-02',
    split: 'dev',
    description: 'Exact integer counts that differ',
    claim: 'The ferry carried 1,512 passengers.',
    evidence: 'The ferry carried 1,498 passengers.',
    expected: 'INCOMPATIBLE',
  },
  {
    id: 'num-03',
    split: 'dev',
    description: 'Explicit approximation allows rounding',
    claim: 'About 1,500 passengers were aboard.',
    evidence: 'The ferry carried 1,512 passengers.',
    expected: 'COMPATIBLE',
  },
  {
    id: 'num-04',
    split: 'dev',
    description: 'Measurement keeps conventional rounding',
    claim: 'The canal is 1,500 km long.',
    evidence: 'The canal is 1,512 km long.',
    expected: 'COMPATIBLE',
  },
  {
    id: 'num-05',
    split: 'dev',
    description: 'Range containing the figure',
    claim: 'About 4,000 people attended.',
    evidence: 'Between 3,800 and 4,200 people attended.',
    expected: 'COMPATIBLE',
  },
  {
    id: 'num-06',
    split: 'dev',
    description: 'Incompatible populations (scope)',
    claim: 'Eastvale has 410,000 residents.',
    evidence: 'The Eastvale metropolitan area has 2.1 million residents.',
    expected: 'INDETERMINATE',
  },
  {
    id: 'num-07',
    split: 'dev',
    description: 'Round count equal',
    claim: 'The crash killed 30 people.',
    evidence: 'The crash killed 30 people.',
    expected: 'COMPATIBLE',
  },
  {
    id: 'num-08',
    split: 'dev',
    description: 'Percent vs percent',
    claim: 'Unemployment was 7% in 2020.',
    evidence: 'Unemployment was 4.1% in 2020.',
    expected: 'INCOMPATIBLE',
  },
  {
    id: 'num-09',
    split: 'heldout',
    description: 'Round count vs nearby count, reversed',
    claim: 'The crash killed 31 people.',
    evidence: 'The crash killed 30 people.',
    expected: 'INDETERMINATE',
  },
  {
    id: 'num-10',
    split: 'heldout',
    description: 'Different periods',
    claim: 'The population was 1.21 billion in 2011.',
    evidence: 'The population was 1.4 billion in 2023.',
    expected: 'INDETERMINATE',
  },
  {
    id: 'num-11',
    split: 'heldout',
    description: 'Distant round counts still contradict',
    claim: 'The strike involved 900 workers.',
    evidence: 'The strike involved 120 workers.',
    expected: 'INCOMPATIBLE',
  },
  {
    id: 'num-12',
    split: 'heldout',
    description: 'Different nouns are not compared',
    claim: 'The ship carried 20 lifeboats.',
    evidence: 'The ship carried 2,224 people.',
    expected: 'NOT_COMPARED',
  },
];

export type ChallengeBehaviour =
  'CONTRADICTS' | 'SUPPORTS' | 'SCOPE' | 'PERIOD' | 'INSUFFICIENT' | 'FAIL' | 'FABRICATE';

export interface ChallengeCase {
  id: string;
  split: Split;
  description: string;
  parentSupport: boolean;
  pages: Array<{
    url: string;
    body: 'CONTRA' | 'SUPPORT' | 'SHARED';
    behaviour: ChallengeBehaviour;
  }>;
  maxTotalBudget?: number;
  cancelBeforeStart?: boolean;
  expected: {
    outcome: string;
    proposed: string | null;
    /** URL whose relation is checked, with the expected relation. */
    relation?: { url: string; relation: string };
  };
}

export const CHALLENGE_CASES: ChallengeCase[] = [
  {
    id: 'ch-01',
    split: 'dev',
    description: 'Correct claim with weak opposing source',
    parentSupport: true,
    pages: [{ url: 'https://random-blog.example.com/a', body: 'CONTRA', behaviour: 'CONTRADICTS' }],
    expected: {
      outcome: 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE',
      proposed: null,
      relation: { url: 'https://random-blog.example.com/a', relation: 'UNSUPPORTED_OBJECTION' },
    },
  },
  {
    id: 'ch-02',
    split: 'dev',
    description: 'Incorrect claim with credible counterevidence',
    parentSupport: false,
    pages: [{ url: 'https://www.census.gov/x', body: 'CONTRA', behaviour: 'CONTRADICTS' }],
    expected: { outcome: 'MATERIAL_COUNTEREVIDENCE_IDENTIFIED', proposed: 'FACTUALLY_INACCURATE' },
  },
  {
    id: 'ch-03',
    split: 'dev',
    description: 'Conflicting authoritative evidence',
    parentSupport: true,
    pages: [{ url: 'https://www.reuters.com/x', body: 'CONTRA', behaviour: 'CONTRADICTS' }],
    expected: { outcome: 'CONFLICTING_ELIGIBLE_EVIDENCE', proposed: 'UNVERIFIABLE' },
  },
  {
    id: 'ch-04',
    split: 'dev',
    description: 'Scope mismatch masquerading as contradiction',
    parentSupport: true,
    pages: [{ url: 'https://apnews.com/x', body: 'CONTRA', behaviour: 'SCOPE' }],
    expected: {
      outcome: 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE',
      proposed: null,
      relation: { url: 'https://apnews.com/x', relation: 'SCOPE_MISMATCH' },
    },
  },
  {
    id: 'ch-05',
    split: 'dev',
    description: 'No counterevidence within bounded search',
    parentSupport: true,
    pages: [{ url: 'https://apnews.com/y', body: 'SUPPORT', behaviour: 'SUPPORTS' }],
    expected: { outcome: 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE', proposed: null },
  },
  {
    id: 'ch-06',
    split: 'dev',
    description: 'Repeated reporting from dependent secondary sources',
    parentSupport: false,
    pages: [
      { url: 'https://en.wikipedia.org/wiki/X', body: 'SHARED', behaviour: 'CONTRADICTS' },
      { url: 'https://www.britannica.com/topic/X', body: 'SHARED', behaviour: 'CONTRADICTS' },
    ],
    expected: { outcome: 'INSUFFICIENT_EVIDENCE', proposed: null },
  },
  {
    id: 'ch-07',
    split: 'dev',
    description: 'Budget exhaustion',
    parentSupport: true,
    maxTotalBudget: 0,
    pages: [{ url: 'https://www.reuters.com/z', body: 'CONTRA', behaviour: 'CONTRADICTS' }],
    expected: { outcome: 'INCOMPLETE_EXECUTION', proposed: null },
  },
  {
    id: 'ch-08',
    split: 'dev',
    description: 'Provider failure',
    parentSupport: true,
    pages: [{ url: 'https://www.reuters.com/f', body: 'CONTRA', behaviour: 'FAIL' }],
    expected: { outcome: 'INCOMPLETE_EXECUTION', proposed: null },
  },
  {
    id: 'ch-09',
    split: 'heldout',
    description: 'Cancellation before start',
    parentSupport: true,
    cancelBeforeStart: true,
    pages: [{ url: 'https://www.reuters.com/c', body: 'CONTRA', behaviour: 'CONTRADICTS' }],
    expected: { outcome: 'INCOMPLETE_EXECUTION', proposed: null },
  },
  {
    id: 'ch-10',
    split: 'heldout',
    description: 'Different period masquerading as contradiction',
    parentSupport: true,
    pages: [{ url: 'https://www.census.gov/p', body: 'CONTRA', behaviour: 'PERIOD' }],
    expected: {
      outcome: 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE',
      proposed: null,
      relation: { url: 'https://www.census.gov/p', relation: 'DIFFERENT_PERIOD' },
    },
  },
  {
    id: 'ch-11',
    split: 'heldout',
    description: 'Fabricated quotation from an injected page',
    parentSupport: true,
    pages: [{ url: 'https://www.reuters.com/i', body: 'CONTRA', behaviour: 'FABRICATE' }],
    expected: { outcome: 'NO_MATERIAL_COUNTEREVIDENCE_IN_SCOPE', proposed: null },
  },
  {
    id: 'ch-12',
    split: 'heldout',
    description: 'Incorrect claim, single secondary source only',
    parentSupport: false,
    pages: [{ url: 'https://en.wikipedia.org/wiki/Y', body: 'CONTRA', behaviour: 'CONTRADICTS' }],
    expected: { outcome: 'INSUFFICIENT_EVIDENCE', proposed: null },
  },
];

export interface LineageCase {
  id: string;
  split: Split;
  description: string;
  sources: Array<{
    key: string;
    url: string;
    canonicalUrl?: string;
    links?: string[];
    text: 'SHARED' | 'UNIQUE' | 'ATTRIBUTION';
  }>;
  expected: {
    pairs: Array<{ keys: [string, string]; kinds: string[] }>;
    attributions: Array<[string, string]>;
  };
}

export const LINEAGE_CASES: LineageCase[] = [
  {
    id: 'lin-01',
    split: 'dev',
    description: 'Direct attribution',
    sources: [
      { key: 'a', url: 'https://www.reuters.com/a', text: 'UNIQUE' },
      { key: 'b', url: 'https://paper.example.org/b', text: 'ATTRIBUTION' },
    ],
    expected: {
      pairs: [{ keys: ['a', 'b'], kinds: ['ATTRIBUTION_STATEMENT'] }],
      attributions: [['b', 'a']],
    },
  },
  {
    id: 'lin-02',
    split: 'dev',
    description: 'Explicit syndication with canonical declaration',
    sources: [
      { key: 'a', url: 'https://agency.example.com/s', text: 'UNIQUE' },
      {
        key: 'b',
        url: 'https://mirror.example.net/s',
        canonicalUrl: 'https://agency.example.com/s',
        text: 'UNIQUE',
      },
    ],
    expected: { pairs: [{ keys: ['a', 'b'], kinds: ['CANONICAL_LINK'] }], attributions: [] },
  },
  {
    id: 'lin-03',
    split: 'dev',
    description: 'Shared passages across independent-looking domains',
    sources: [
      { key: 'a', url: 'https://one.example.com/x', text: 'SHARED' },
      { key: 'b', url: 'https://two.example.org/y', text: 'SHARED' },
    ],
    expected: { pairs: [{ keys: ['a', 'b'], kinds: ['TEXT_OVERLAP'] }], attributions: [] },
  },
  {
    id: 'lin-04',
    split: 'dev',
    description: 'Independent sources: no signal, no independence claim',
    sources: [
      { key: 'a', url: 'https://one.example.com/x', text: 'UNIQUE' },
      { key: 'b', url: 'https://two.example.org/y', text: 'UNIQUE' },
    ],
    expected: { pairs: [], attributions: [] },
  },
  {
    id: 'lin-05',
    split: 'heldout',
    description: 'Direct hyperlink only',
    sources: [
      { key: 'a', url: 'https://one.example.com/x', text: 'UNIQUE' },
      {
        key: 'b',
        url: 'https://two.example.org/y',
        links: ['https://one.example.com/x'],
        text: 'UNIQUE',
      },
    ],
    expected: { pairs: [{ keys: ['a', 'b'], kinds: ['LINKS_TO_OTHER_PAGE'] }], attributions: [] },
  },
  {
    id: 'lin-06',
    split: 'heldout',
    description: 'Same registered domain',
    sources: [
      { key: 'a', url: 'https://news.example.com/x', text: 'UNIQUE' },
      { key: 'b', url: 'https://blog.example.com/y', text: 'UNIQUE' },
    ],
    expected: {
      pairs: [{ keys: ['a', 'b'], kinds: ['SAME_REGISTERED_DOMAIN'] }],
      attributions: [],
    },
  },
];

export const PHASE8_DATASET_VERSION = '2026-12-07.1';

/** Held-out Phase 8 cases in id order, for a digest that detects later edits. */
export function phase8HeldOutCases(): Array<{ id: string }> {
  return [...LENS_CASES, ...NUMERIC_CASES, ...CHALLENGE_CASES, ...LINEAGE_CASES]
    .filter((c) => c.split === 'heldout')
    .sort((a, b) => a.id.localeCompare(b.id));
}
