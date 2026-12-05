import type { EvalCase } from '../eval-schema';
import { HOST, evalCase, source } from './builders';

/**
 * Labelled framing fixtures, version 1. 8 fixtures: 6 DEV and 2 HELD_OUT.
 * Each statement is factually accurate. The label is whether established contextual evidence shows
 * a material omission. NO_OMISSION_OBSERVED is a limited observation over the evaluated sample,
 * not a finding that the framing is complete.
 */
export const FRAMING_FIXTURES: EvalCase[] = [
  evalCase({
    id: 'frm-01-percent-small-base',
    split: 'DEV',
    category: 'MISLEADING_BUT_TRUE',
    statement: 'Burglaries rose 200 percent in the district last quarter.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'MISLEADING_OMISSION',
    sources: [
      source({
        url: `${HOST.police}/burglary-q3`,
        title: 'District burglary figures',
        quote: 'Burglaries rose 200 percent last quarter, from 2 cases to 6 cases.',
        stance: 'SUPPORTS',
        flags: {
          goldOmission: {
            omittedContext: 'The rise is from 2 cases to 6 cases in a district of 90,000 people.',
            explanation: 'A large percentage on a tiny base.',
          },
        },
      }),
    ],
    evidenceDescription: 'Official figures give the counts behind the percentage.',
    labellingRationale: 'The base is six cases at most.',
  }),
  evalCase({
    id: 'frm-02-share-without-denominator',
    split: 'DEV',
    category: 'MISLEADING_BUT_TRUE',
    statement: 'Nine of the ten people who fell ill had eaten at the restaurant.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'MISLEADING_OMISSION',
    sources: [
      source({
        url: `${HOST.who}/outbreak-investigation`,
        title: 'Outbreak investigation',
        quote: 'Nine of the ten people who fell ill had eaten at the restaurant.',
        stance: 'SUPPORTS',
        flags: {
          goldOmission: {
            omittedContext: 'The restaurant served 4,000 meals that week.',
            explanation: 'Nine cases among 4,000 meals changes how the link should be read.',
          },
        },
      }),
    ],
    evidenceDescription: 'The investigation gives the number of meals served.',
    labellingRationale: 'The statement omits the denominator the investigation reports.',
  }),
  evalCase({
    id: 'frm-03-cherry-picked-period',
    split: 'DEV',
    category: 'MISLEADING_BUT_TRUE',
    statement: 'Average temperatures fell 2 degrees between 1998 and 2000.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'MISLEADING_OMISSION',
    sources: [
      source({
        url: `${HOST.usgs}/temperature-record`,
        title: 'Temperature record',
        quote: 'Average temperatures fell 2 degrees between 1998 and 2000.',
        stance: 'SUPPORTS',
        flags: {
          goldOmission: {
            omittedContext: 'Temperatures rose 1.1 degrees over the full 1980 to 2020 record.',
            explanation: 'The chosen window is a short dip inside a long rising trend.',
          },
        },
      }),
    ],
    evidenceDescription: 'The record shows the long-run trend.',
    labellingRationale: 'The window is true and unrepresentative, and the source says so.',
  }),
  evalCase({
    id: 'frm-04-absolute-vs-rate',
    split: 'DEV',
    category: 'MISLEADING_BUT_TRUE',
    statement: 'The city recorded more road deaths than any other city.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'MISLEADING_OMISSION',
    sources: [
      source({
        url: `${HOST.census}/road-deaths`,
        title: 'Road deaths by city',
        quote: 'The city recorded more road deaths than any other city.',
        stance: 'SUPPORTS',
        flags: {
          goldOmission: {
            omittedContext:
              'It is also the largest city. Per 100,000 residents its rate ranks 41st.',
            explanation: 'Absolute counts follow population size.',
          },
        },
      }),
    ],
    evidenceDescription: 'The table gives both counts and per-capita rates.',
    labellingRationale: 'True as a count, misleading without the rate.',
  }),
  evalCase({
    id: 'frm-05-complete-statement',
    split: 'DEV',
    category: 'ACCURATE',
    statement: 'Reported burglaries rose from 2 cases to 6 cases in a district of 90,000 people.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'NO_OMISSION_OBSERVED',
    sources: [
      source({
        url: `${HOST.police}/burglary-q3`,
        title: 'District burglary figures',
        quote: 'Burglaries rose from 2 cases to 6 cases in a district of 90,000 people.',
        stance: 'SUPPORTS',
      }),
    ],
    evidenceDescription: 'The statement already carries the counts and the population.',
    labellingRationale: 'Nothing in the evaluated sample is missing from it.',
  }),
  evalCase({
    id: 'frm-06-complete-rate',
    split: 'DEV',
    category: 'ACCURATE',
    statement: 'Per 100,000 residents the road death rate was 4.1, ranking 41st among 50 cities.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'NO_OMISSION_OBSERVED',
    sources: [
      source({
        url: `${HOST.census}/road-deaths`,
        title: 'Road deaths by city',
        quote: 'Per 100,000 residents the road death rate was 4.1, ranking 41st among 50 cities.',
        stance: 'SUPPORTS',
      }),
    ],
    evidenceDescription: 'The statement uses the rate and the ranking base.',
    labellingRationale: 'The statement includes the context a reader needs.',
  }),
  evalCase({
    id: 'frm-07-misleading-held-out',
    split: 'HELD_OUT',
    category: 'MISLEADING_BUT_TRUE',
    statement: 'Complaints about the service tripled this year.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'MISLEADING_OMISSION',
    sources: [
      source({
        url: `${HOST.sec}/complaints`,
        title: 'Complaint register',
        quote: 'Complaints about the service tripled this year, from 3 to 9.',
        stance: 'SUPPORTS',
        flags: {
          goldOmission: {
            omittedContext: 'The service handled 2 million transactions.',
            explanation: 'Nine complaints in 2 million transactions is a very low rate.',
          },
        },
      }),
    ],
    evidenceDescription: 'The register gives the transaction volume.',
    labellingRationale: 'A tripling of a tiny number.',
  }),
  evalCase({
    id: 'frm-08-complete-held-out',
    split: 'HELD_OUT',
    category: 'ACCURATE',
    statement: 'Complaints rose from 3 to 9 across 2 million transactions.',
    expectedVerdict: 'FACTUALLY_ACCURATE',
    expectedFraming: 'NO_OMISSION_OBSERVED',
    sources: [
      source({
        url: `${HOST.sec}/complaints`,
        title: 'Complaint register',
        quote: 'Complaints rose from 3 to 9 across 2 million transactions.',
        stance: 'SUPPORTS',
      }),
    ],
    evidenceDescription: 'The statement carries the volume.',
    labellingRationale: 'Nothing in the evaluated sample is missing.',
  }),
];
