import type { DemonstrationProvenanceType, InvestigationResponse } from './api-types';

export interface DemoGallerySummary {
  id: string;
  title: string;
  category: string;
  provenanceType: DemonstrationProvenanceType;
  provenanceLabel: string;
  claimText: string;
  verdict: string;
  variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
  description: string;
}

export const DEMO_INVESTIGATIONS: Record<string, InvestigationResponse> = {
  // 1. Supported Factual Claim: James Webb Space Telescope (Manual Offline Fixture)
  'd0000001-0000-4000-8000-000000000001': {
    schemaVersion: '2.0.0',
    requestId: 'demo-req-jwst-001',
    investigationId: 'd0000001-0000-4000-8000-000000000001',
    status: 'COMPLETED',
    submittedText:
      'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.',
    generatedAt: '2026-11-20T12:00:00.000Z',
    durationMs: 4210,
    modelProvenance: {
      requestedModel: 'gemini-3.1-flash-lite (offline fixture)',
      actualModel: 'gemini-3.1-flash-lite (offline fixture)',
    },
    summary:
      'Verified supported (illustrative fixture): The James Webb Space Telescope launched on December 25, 2021, on an Ariane 5 rocket from the Guiana Space Centre in Kourou, corroborated by official NASA and European Space Agency documentation.',
    claims: [
      {
        id: 'c1111111-0001-4000-8000-000000000001',
        claimText:
          'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.',
        factualStatus: 'FACTUALLY_ACCURATE',
        framingStatus: 'ACCURATELY_FRAMED',
        hasEvaluatedEvidence: true,
        contextNotes:
          'Illustrative offline fixture based on historical NASA and ESA launch bulletins. Exact launch time was 12:20 UTC.',
      },
    ],
    sources: [
      {
        id: 's1111111-0001-4000-8000-000000000001',
        url: 'https://www.nasa.gov/press-release/nasas-webb-space-telescope-launches-to-see-first-light',
        title: "NASA's Webb Space Telescope Launches to See First Light",
        trustTier: 'PRIMARY_OFFICIAL',
        snapshotHashSha256: '48ed090293fe50a47660f40a1ae442964e5c81118e80577dd67cb30a9638e208',
        retrievedAt: '2026-11-20T12:00:01.000Z',
        evaluationStatus: 'EVALUATED',
      },
    ],
    citations: [
      {
        id: 'e1111111-0001-4000-8000-000000000001',
        claimId: 'c1111111-0001-4000-8000-000000000001',
        sourceId: 's1111111-0001-4000-8000-000000000001',
        sourceUrl:
          'https://www.nasa.gov/press-release/nasas-webb-space-telescope-launches-to-see-first-light',
        sourceTitle: "NASA's Webb Space Telescope Launches to See First Light",
        quotation:
          "The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Europe's Spaceport in Kourou, French Guiana.",
        offsets: {
          startOffset: 120,
          endOffset: 256,
        },
        spanHashSha256: '48ed090293fe50a47660f40a1ae442964e5c81118e80577dd67cb30a9638e208',
        verificationStatus: 'EXACT_MATCH_VERIFIED',
      },
    ],
    hasSufficientEvidence: true,
    persisted: true,
    persistenceStatus: 'PERSISTED',
    isDemoExample: true,
    demoProvenanceType: 'MANUAL_OFFLINE_FIXTURE',
    provenance: 'Illustrative offline demonstration fixture (manually constructed)',
    demoDisclaimer:
      'This report is a deterministic offline fixture created for demonstration and testing. Quotations and metadata are illustrative and do not originate from an authentic live pipeline run.',
  },

  // 2. Material Contextual Omission: Titanic Lifeboats (Diagnostic Offline Fixture)
  'd0000002-0000-4000-8000-000000000002': {
    schemaVersion: '2.0.0',
    requestId: 'demo-req-titanic-002',
    investigationId: 'd0000002-0000-4000-8000-000000000002',
    status: 'COMPLETED',
    submittedText:
      'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.',
    generatedAt: '2026-11-20T12:05:00.000Z',
    durationMs: 5820,
    modelProvenance: {
      requestedModel: 'gemini-3.1-flash-lite (diagnostic fixture)',
      actualModel: 'gemini-3.1-flash-lite (diagnostic fixture)',
    },
    summary:
      'Contextual omission verified (diagnostic fixture): While the Titanic technically carried 20 lifeboats (exceeding the 16 required under outdated 1894 Board of Trade tonnage rules), those 20 boats had an aggregate capacity of only 1,178 seats for the 2,224 persons aboard, creating a catastrophic 47% deficit in passenger evacuation capacity.',
    claims: [
      {
        id: 'c2222222-0002-4000-8000-000000000002',
        claimText:
          'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.',
        factualStatus: 'FACTUALLY_ACCURATE',
        framingStatus: 'MISLEADING_OMISSION',
        hasEvaluatedEvidence: true,
        contextNotes:
          'Technically accurate in isolation under 1894 Board of Trade merchant shipping regulations, but conceals that total lifeboat accommodation was mathematically incapable of evacuating the passengers and crew.',
      },
    ],
    sources: [
      {
        id: 's2222222-0002-4000-8000-000000000002',
        url: 'https://www.titanicinquiry.org/BOTInq/BOTReport/BOTRep02.php',
        title: "British Wreck Commissioner's Inquiry Report into the Loss of the SS Titanic",
        trustTier: 'PRIMARY_OFFICIAL',
        snapshotHashSha256: '9c5b7aa38196747239d8399f2265df9c0d70e0a581fabc241c83be494af9ee95',
        retrievedAt: '2026-11-20T12:05:02.000Z',
        evaluationStatus: 'EVALUATED',
      },
    ],
    citations: [
      {
        id: 'e2222222-0002-4000-8000-000000000002',
        claimId: 'c2222222-0002-4000-8000-000000000002',
        sourceId: 's2222222-0002-4000-8000-000000000002',
        sourceUrl: 'https://www.titanicinquiry.org/BOTInq/BOTReport/BOTRep02.php',
        sourceTitle: "British Wreck Commissioner's Inquiry Report into the Loss of the SS Titanic",
        quotation:
          'The total lifeboat capacity was 1,178, whereas there were 2,224 persons aboard the ship.',
        offsets: {
          startOffset: 340,
          endOffset: 428,
        },
        spanHashSha256: '9c5b7aa38196747239d8399f2265df9c0d70e0a581fabc241c83be494af9ee95',
        verificationStatus: 'EXACT_MATCH_VERIFIED',
      },
    ],
    statementFraming: {
      id: 'f2222222-0002-4000-8000-000000000002',
      statement:
        'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.',
      proposedFraming: 'MISLEADING_OMISSION',
      materialImplication:
        'Implies that the lifeboat provision was sufficient to ensure safety for all passengers and crew on board.',
      missingContext:
        'The 20 lifeboats only accommodated 1,178 of the 2,224 persons on board, leaving over 1,000 without lifeboat capacity despite exceeding outdated 1894 regulations.',
      evidenceOutcome: 'CRYPTOGRAPHICALLY_VERIFIED',
      supportingSourceIds: ['s2222222-0002-4000-8000-000000000002'],
      contextualSourceIds: ['s2222222-0002-4000-8000-000000000002'],
      verifiedSpans: [
        {
          sourceId: 's2222222-0002-4000-8000-000000000002',
          sourceUrl: 'https://www.titanicinquiry.org/BOTInq/BOTReport/BOTRep02.php',
          spanId: 'sp222222-0002-4000-8000-000000000002',
          exactText:
            'The total lifeboat capacity was 1,178, whereas there were 2,224 persons aboard the ship.',
          startOffset: 340,
          endOffset: 428,
          isVerified: true,
        },
      ],
      framingClassification: 'MISLEADING_OMISSION',
      explanation:
        'While the statement is technically accurate regarding British Board of Trade regulations of 1894 (which only required 16 lifeboats for vessels over 10,000 tons), highlighting compliance conceals that total lifeboat accommodation fell short by more than 1,000 seats.',
      uncertaintyNotes:
        'The British Board of Trade regulations were updated in 1914 following Lord Mersey’s inquiry report.',
      isVerified: true,
      semanticSupportVerified: true,
      contextualCoverageStatus: 'COMPLETE',
      contextualConflictDetected: false,
    },
    hasSufficientEvidence: true,
    persisted: true,
    persistenceStatus: 'PERSISTED',
    isDemoExample: true,
    demoProvenanceType: 'DIAGNOSTIC_OFFLINE_FIXTURE',
    provenance: 'Diagnostic offline framing fixture (constructed from Phase 2 diagnostic tests)',
    demoDisclaimer:
      'This report is an offline diagnostic fixture based on Phase 2 framing test scenarios. It does not represent a completed live end-to-end investigation.',
  },

  // 3. Contradicted Claim: Ptolemaic Solar Distance (Manual Offline Fixture)
  'd0000003-0000-4000-8000-000000000003': {
    schemaVersion: '2.0.0',
    requestId: 'demo-req-ptolemy-003',
    investigationId: 'd0000003-0000-4000-8000-000000000003',
    status: 'COMPLETED',
    submittedText:
      'The ancient Ptolemaic model placed the Sun in orbit around the Earth at an average distance of 93 million miles.',
    generatedAt: '2026-11-20T12:10:00.000Z',
    durationMs: 3890,
    modelProvenance: {
      requestedModel: 'gemini-3.1-flash-lite (offline fixture)',
      actualModel: 'gemini-3.1-flash-lite (offline fixture)',
    },
    summary:
      'Directly contradicted (illustrative fixture): In the ancient Ptolemaic system (documented in the Almagest), the distance to the Sun was estimated at approximately 1,210 Earth radii (~4.8 million miles), not 93 million miles. The modern 93-million-mile figure (1 AU) was not established until 17th-century parallax measurements by Cassini and Richer.',
    claims: [
      {
        id: 'c3333333-0003-4000-8000-000000000003',
        claimText:
          'The ancient Ptolemaic model placed the Sun in orbit around the Earth at an average distance of 93 million miles.',
        factualStatus: 'FACTUALLY_INACCURATE',
        framingStatus: 'DECONTEXTUALIZED',
        hasEvaluatedEvidence: true,
        contextNotes:
          'Historical astronomical texts conclusively show Ptolemy calculated the solar distance as ~1,210 Earth radii (~4.8 million miles). The 93-million-mile value is anachronistic.',
      },
    ],
    sources: [
      {
        id: 's3333333-0003-4000-8000-000000000003',
        url: 'https://plato.stanford.edu/entries/ptolemy/',
        title: 'Claudius Ptolemy - Stanford Encyclopedia of Philosophy',
        trustTier: 'PEER_REVIEWED_ACADEMIC',
        snapshotHashSha256: '3fd44fac51902f59153e1ef65da8b37b765005bac6330981f09cc0888810f0ac',
        retrievedAt: '2026-11-20T12:10:01.000Z',
        evaluationStatus: 'EVALUATED',
      },
    ],
    citations: [
      {
        id: 'e3333333-0003-4000-8000-000000000003',
        claimId: 'c3333333-0003-4000-8000-000000000003',
        sourceId: 's3333333-0003-4000-8000-000000000003',
        sourceUrl: 'https://plato.stanford.edu/entries/ptolemy/',
        sourceTitle: 'Claudius Ptolemy - Stanford Encyclopedia of Philosophy',
        quotation:
          'Ptolemy calculated the solar distance to be 1,210 Earth radii, corresponding to approximately 4.8 million miles.',
        offsets: {
          startOffset: 880,
          endOffset: 991,
        },
        spanHashSha256: '3fd44fac51902f59153e1ef65da8b37b765005bac6330981f09cc0888810f0ac',
        verificationStatus: 'EXACT_MATCH_VERIFIED',
      },
    ],
    hasSufficientEvidence: true,
    persisted: true,
    persistenceStatus: 'PERSISTED',
    isDemoExample: true,
    demoProvenanceType: 'MANUAL_OFFLINE_FIXTURE',
    provenance: 'Illustrative offline demonstration fixture (manually constructed)',
    demoDisclaimer:
      'This report is a deterministic offline fixture created for demonstration and testing. Quotations and metadata are illustrative and do not originate from an authentic live pipeline run.',
  },

  // 4. Insufficient Evidence Claim: Voyager 1 Heliopause Anomaly (Manual Offline Fixture)
  'd0000004-0000-4000-8000-000000000004': {
    schemaVersion: '2.0.0',
    requestId: 'demo-req-voyager-004',
    investigationId: 'd0000004-0000-4000-8000-000000000004',
    status: 'INSUFFICIENT_EVIDENCE',
    submittedText:
      'Voyager 1 detected an unexpected hydrogen wall density anomaly at the heliopause that conclusively refutes the standard magnetohydrodynamic model of the interstellar medium.',
    generatedAt: '2026-11-20T12:15:00.000Z',
    durationMs: 3100,
    modelProvenance: {
      requestedModel: 'gemini-3.1-flash-lite (offline fixture)',
      actualModel: 'gemini-3.1-flash-lite (offline fixture)',
    },
    summary:
      'Insufficient public evidence (illustrative fixture): While Voyager 1 and New Horizons data confirmed Lyman-alpha hydrogen scattering near the heliopause boundary, verified scientific literature contains no consensus or definitive refutation of standard interstellar magnetohydrodynamic models.',
    claims: [
      {
        id: 'c4444444-0004-4000-8000-000000000004',
        claimText:
          'Voyager 1 detected an unexpected hydrogen wall density anomaly at the heliopause that conclusively refutes the standard magnetohydrodynamic model of the interstellar medium.',
        factualStatus: 'UNVERIFIABLE',
        framingStatus: 'UNDETERMINED',
        hasEvaluatedEvidence: false,
        contextNotes:
          'Public scientific literature indicates observations are actively studied within current MHD frameworks; no peer-reviewed consensus refutation was verified.',
      },
    ],
    sources: [
      {
        id: 's4444444-0004-4000-8000-000000000004',
        url: 'https://voyager.jpl.nasa.gov/mission/science/interstellar-mission/',
        title: 'Voyager Interstellar Mission - NASA Jet Propulsion Laboratory',
        trustTier: 'PRIMARY_OFFICIAL',
        snapshotHashSha256: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
        retrievedAt: '2026-11-20T12:15:01.000Z',
        evaluationStatus: 'UNATTEMPTED',
      },
    ],
    citations: [],
    uncertaintyNotes:
      'The search and retrieval pipeline did not identify independent quotations with sufficient certainty to corroborate or refute the claim. Note: Lack of evidence is not proof that the statement is false.',
    hasSufficientEvidence: false,
    persisted: true,
    persistenceStatus: 'PERSISTED',
    isDemoExample: true,
    demoProvenanceType: 'MANUAL_OFFLINE_FIXTURE',
    provenance: 'Illustrative offline demonstration fixture (manually constructed)',
    demoDisclaimer:
      'This report is a deterministic offline fixture created for demonstration and testing. Quotations and metadata are illustrative and do not originate from an authentic live pipeline run.',
  },
};

export const DEMO_GALLERY_SUMMARIES: DemoGallerySummary[] = [
  {
    id: 'd0000001-0000-4000-8000-000000000001',
    title: 'James Webb Space Telescope Launch',
    category: 'Supported Factual Claim',
    provenanceType: 'MANUAL_OFFLINE_FIXTURE',
    provenanceLabel: 'Illustrative Offline Fixture',
    claimText:
      'The James Webb Space Telescope launched on December 25, 2021, aboard an Ariane 5 rocket from Kourou, French Guiana.',
    verdict: 'Factually Accurate',
    variant: 'success',
    description:
      'Manually assembled offline fixture demonstrating verified claim corroboration against official NASA documentation.',
  },
  {
    id: 'd0000002-0000-4000-8000-000000000002',
    title: 'Titanic Lifeboat Regulatory Compliance',
    category: 'Material Contextual Omission',
    provenanceType: 'DIAGNOSTIC_OFFLINE_FIXTURE',
    provenanceLabel: 'Diagnostic Framing Fixture',
    claimText:
      'The Titanic was equipped with 20 lifeboats, exceeding the British Board of Trade safety regulations at the time of its 1912 maiden voyage.',
    verdict: 'Misleading Omission',
    variant: 'warning',
    description:
      'Constructed from Phase 2 diagnostic tests illustrating experimental framing evaluation of selective omission vs total capacity.',
  },
  {
    id: 'd0000003-0000-4000-8000-000000000003',
    title: 'Ptolemaic Geocentric Solar Distance',
    category: 'Contradicted Claim',
    provenanceType: 'MANUAL_OFFLINE_FIXTURE',
    provenanceLabel: 'Illustrative Offline Fixture',
    claimText:
      'The ancient Ptolemaic model placed the Sun in orbit around the Earth at an average distance of 93 million miles.',
    verdict: 'Factually Inaccurate',
    variant: 'danger',
    description:
      'Manually assembled offline fixture illustrating deterministic refutation by historical academic documentation.',
  },
  {
    id: 'd0000004-0000-4000-8000-000000000004',
    title: 'Voyager 1 Heliopause Density Anomaly',
    category: 'Insufficient Evidence',
    provenanceType: 'MANUAL_OFFLINE_FIXTURE',
    provenanceLabel: 'Illustrative Offline Fixture',
    claimText:
      'Voyager 1 detected an unexpected hydrogen wall density anomaly at the heliopause that conclusively refutes the standard magnetohydrodynamic model of the interstellar medium.',
    verdict: 'Could Not Verify',
    variant: 'neutral',
    description:
      'Illustrative offline fixture demonstrating conservative epistemics when public evidence is insufficient to verify or refute.',
  },
];

export function getDemoInvestigationById(id: string): InvestigationResponse | null {
  return DEMO_INVESTIGATIONS[id] ?? null;
}

export function listDemoGallerySummaries(): DemoGallerySummary[] {
  return DEMO_GALLERY_SUMMARIES;
}
