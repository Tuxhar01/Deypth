import { describe, expect, it } from 'vitest';
import {
  AtomicClaimSchema,
  ClaimRelationshipSchema,
  ConfidenceAssessmentSchema,
  EvidenceSourceSchema,
  FactualStatusSchema,
  FramingStatusSchema,
  NormalizedBoundingBoxSchema,
  OcrRegionSchema,
  PipelineErrorSchema,
  PipelineRunSchema,
  PipelineStageNameSchema,
  ScreenshotCropLimitationSchema,
  SourceLineageSchema,
  SourceQualityClassificationSchema,
  StageStatusSchema,
  TextSpanOffsetSchema,
} from '../src/index';

describe('Deep Domain Model Validation', () => {
  describe('NormalizedBoundingBoxSchema', () => {
    it('accepts valid normalized coordinates', () => {
      const valid = { xMin: 0.1, yMin: 0.2, xMax: 0.8, yMax: 0.9 };
      const parsed = NormalizedBoundingBoxSchema.parse(valid);
      expect(parsed.xMin).toBe(0.1);
      expect(parsed.xMax).toBe(0.8);
    });

    it('rejects bounding box where xMin >= xMax', () => {
      const invalid = { xMin: 0.8, yMin: 0.2, xMax: 0.1, yMax: 0.9 };
      expect(() => NormalizedBoundingBoxSchema.parse(invalid)).toThrow(
        /xMin must be strictly less than xMax/,
      );
    });

    it('rejects bounding box where yMin >= yMax', () => {
      const invalid = { xMin: 0.1, yMin: 0.9, xMax: 0.8, yMax: 0.2 };
      expect(() => NormalizedBoundingBoxSchema.parse(invalid)).toThrow(
        /yMin must be strictly less than yMax/,
      );
    });

    it('rejects out of range coordinates (< 0 or > 1)', () => {
      expect(() =>
        NormalizedBoundingBoxSchema.parse({ xMin: -0.1, yMin: 0.2, xMax: 0.8, yMax: 0.9 }),
      ).toThrow();
      expect(() =>
        NormalizedBoundingBoxSchema.parse({ xMin: 0.1, yMin: 0.2, xMax: 1.5, yMax: 0.9 }),
      ).toThrow();
    });
  });

  describe('OcrRegion and ScreenshotCropLimitation', () => {
    it('validates an OCR region record with reading order index', () => {
      const ocr = {
        id: '11111111-1111-4111-8111-111111111111',
        documentId: '22222222-2222-4222-8222-222222222222',
        boundingBox: { xMin: 0.05, yMin: 0.1, xMax: 0.95, yMax: 0.3 },
        detectedText: 'FEDERAL RESERVE ECONOMIC DATA',
        ocrConfidence: 0.98,
        readingOrderIndex: 0,
      };

      const parsed = OcrRegionSchema.parse(ocr);
      expect(parsed.detectedText).toBe('FEDERAL RESERVE ECONOMIC DATA');
      expect(parsed.readingOrderIndex).toBe(0);
    });

    it('validates screenshot crop limitations detecting cropped axes or legends', () => {
      const crop = {
        documentId: '22222222-2222-4222-8222-222222222222',
        hasCroppedAxes: true,
        hasCroppedLegend: true,
        hasCroppedFootnotes: true,
        hasCroppedHeaderOrSourceAttribution: false,
        cropLimitationNotes: 'Bottom X-axis indicating the 2008-2024 timeframe was cropped.',
      };

      const parsed = ScreenshotCropLimitationSchema.parse(crop);
      expect(parsed.hasCroppedAxes).toBe(true);
      expect(parsed.hasCroppedLegend).toBe(true);
    });
  });

  describe('Atomic Claims: Separating Factual Status from Framing Status', () => {
    it('validates a claim that is factually accurate but misleadingly framed', () => {
      const claim = {
        id: '33333333-3333-4333-8333-333333333333',
        documentId: '22222222-2222-4222-8222-222222222222',
        claimText: 'Gas prices rose 100% under Current Administration.',
        factualStatus: 'FACTUALLY_ACCURATE',
        framingStatus: 'MISLEADING_OMISSION',
        confidence: {
          rawModelScore: 0.89,
          evidenceQualityScore: 0.95,
          calibratedBand: 'HIGH',
          calibrationStatus: 'EMPIRICALLY_CALIBRATED',
          auditRationale: 'Price doubled from April 2020 pandemic lockdown bottom to 2022 peak.',
        },
        origin: 'MODEL_GENERATED',
        extractedAt: new Date().toISOString(),
      };

      const parsed = AtomicClaimSchema.parse(claim);
      expect(parsed.factualStatus).toBe('FACTUALLY_ACCURATE');
      expect(parsed.framingStatus).toBe('MISLEADING_OMISSION');
    });

    it('rejects invalid factual and framing status enum values', () => {
      expect(() => FactualStatusSchema.parse('TRUE_ENOUGH')).toThrow();
      expect(() => FramingStatusSchema.parse('VERY_DECEIVING')).toThrow();
    });

    it('enforces span offset invariants (startOffset < endOffset)', () => {
      expect(() => TextSpanOffsetSchema.parse({ startOffset: 50, endOffset: 10 })).toThrow(
        /startOffset must be strictly less than endOffset/,
      );
      expect(() => TextSpanOffsetSchema.parse({ startOffset: 20, endOffset: 20 })).toThrow(
        /startOffset must be strictly less than endOffset/,
      );
    });
  });

  describe('Claim Relationships', () => {
    it('validates a legitimate relationship between two different claims', () => {
      const rel = {
        id: '44444444-4444-4444-8444-444444444444',
        sourceClaimId: '33333333-3333-4333-8333-333333333333',
        targetClaimId: '55555555-5555-4555-8555-555555555555',
        type: 'QUALIFIES',
        rationale: 'Claim B limits the geographic scope of Claim A to metropolitan areas.',
      };

      const parsed = ClaimRelationshipSchema.parse(rel);
      expect(parsed.type).toBe('QUALIFIES');
    });

    it('rejects self-referencing claim relationships', () => {
      const selfRef = {
        id: '44444444-4444-4444-8444-444444444444',
        sourceClaimId: '33333333-3333-4333-8333-333333333333',
        targetClaimId: '33333333-3333-4333-8333-333333333333', // identical!
        type: 'CONTRADICTS',
        rationale: 'Self contradictory claim.',
      };

      expect(() => ClaimRelationshipSchema.parse(selfRef)).toThrow(
        /Claim relationship cannot be self-referencing/,
      );
    });
  });

  describe('Source Lineage and Unknown Publication Dates', () => {
    it('allows unknown publication date (null or undefined) without defaulting to today', () => {
      const sourceWithNull = {
        id: '66666666-6666-4666-8666-666666666666',
        url: 'https://example.com/undated-whitepaper.pdf',
        title: 'Undated Historical Research Summary',
        publishedAt: null,
        retrievedAt: new Date().toISOString(),
        snapshotHashSha256: 'a'.repeat(64),
        trustTier: 'PRIMARY_OFFICIAL',
      };

      const parsed = EvidenceSourceSchema.parse(sourceWithNull);
      expect(parsed.publishedAt).toBeNull();
    });

    it('validates source lineage capturing wire reprint and circularity', () => {
      const lineage = {
        sourceId: '66666666-6666-4666-8666-666666666666',
        originalPublisher: 'Associated Press',
        syndicationChain: ['News Outlet A', 'Aggregator B', 'Blog C'],
        citingOriginalUrl: 'https://apnews.com/article/original-reporting-123',
        isCircularReporting: true,
        corroborationStatus: 'CIRCULAR_SYNDICATION',
        independenceAnalysisRationale:
          'Outlet A reprinted AP wire copy without independent reporting.',
      };

      const parsed = SourceLineageSchema.parse(lineage);
      expect(parsed.isCircularReporting).toBe(true);
      expect(parsed.corroborationStatus).toBe('CIRCULAR_SYNDICATION');
    });

    it('validates source quality classification', () => {
      const quality = {
        sourceId: '66666666-6666-4666-8666-666666666666',
        trustTier: 'PEER_REVIEWED_ACADEMIC',
        domainVerification: 'VERIFIED_OUTLET',
        hasEditorialProcess: true,
        classificationRationale: 'Published in Lancet with peer-reviewed oversight.',
      };

      const parsed = SourceQualityClassificationSchema.parse(quality);
      expect(parsed.hasEditorialProcess).toBe(true);
    });
  });

  describe('Confidence Handling and Calibration Status', () => {
    it('initializes with UNCALIBRATED status and unavailable (undefined) calibratedBand by default', () => {
      const defaultConf = ConfidenceAssessmentSchema.parse({
        auditRationale: 'Initial extraction before empirical verification.',
      });

      expect(defaultConf.calibrationStatus).toBe('UNCALIBRATED');
      expect(defaultConf.calibratedBand).toBeUndefined();
      expect(defaultConf.rawModelScore).toBeUndefined();
    });

    it('isolates rawModelScore without directly dictating calibratedBand when empirically calibrated', () => {
      const conf = ConfidenceAssessmentSchema.parse({
        rawModelScore: 0.99, // LLM hallucination of high confidence
        calibratedBand: 'VERY_LOW', // Calibrated based on poor evidence quality
        calibrationStatus: 'EMPIRICALLY_CALIBRATED',
        auditRationale: 'Raw model reported 0.99 but single uncorroborated blog source.',
      });

      expect(conf.rawModelScore).toBe(0.99);
      expect(conf.calibratedBand).toBe('VERY_LOW');
      expect(conf.calibrationStatus).toBe('EMPIRICALLY_CALIBRATED');
    });

    it('rejects populated calibratedBand when calibrationStatus is UNCALIBRATED', () => {
      expect(() =>
        ConfidenceAssessmentSchema.parse({
          calibratedBand: 'HIGH',
          calibrationStatus: 'UNCALIBRATED',
          auditRationale: 'Cannot assert calibrated band while uncalibrated.',
        }),
      ).toThrow(
        /calibratedBand may only be populated when calibrationStatus is EMPIRICALLY_CALIBRATED/,
      );
    });

    it('rejects populated calibratedBand when calibrationStatus is HEURISTICALLY_ESTIMATED', () => {
      expect(() =>
        ConfidenceAssessmentSchema.parse({
          calibratedBand: 'MEDIUM',
          calibrationStatus: 'HEURISTICALLY_ESTIMATED',
          auditRationale: 'Heuristic estimate cannot claim calibrated band.',
        }),
      ).toThrow(
        /calibratedBand may only be populated when calibrationStatus is EMPIRICALLY_CALIBRATED/,
      );
    });
  });

  describe('Pipeline Runs and Failure States', () => {
    it('validates structured error reporting for retryable pipeline failure', () => {
      const error = {
        stage: 'EVIDENCE_COLLECTION',
        errorCode: 'NETWORK_TIMEOUT',
        errorMessage: 'Source origin timed out after 15000ms.',
        isRetryable: true,
        occurredAt: new Date().toISOString(),
        contextDetails: { targetUrl: 'https://example.com/slow-endpoint', attempt: 1 },
      };

      const parsed = PipelineErrorSchema.parse(error);
      expect(parsed.isRetryable).toBe(true);
      expect(parsed.errorCode).toBe('NETWORK_TIMEOUT');
    });

    it('validates a multi-stage pipeline run execution state', () => {
      const run = {
        id: '77777777-7777-4777-8777-777777777777',
        investigationId: '88888888-8888-4888-8888-888888888888',
        currentStage: 'CLAIM_EXTRACTION',
        stageHistory: [
          {
            stage: 'INPUT_INGESTION',
            status: 'COMPLETED',
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
          },
          {
            stage: 'CLAIM_EXTRACTION',
            status: 'RUNNING',
            startedAt: new Date().toISOString(),
          },
        ],
        isCompleted: false,
        hasFailed: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const parsed = PipelineRunSchema.parse(run);
      expect(parsed.currentStage).toBe('CLAIM_EXTRACTION');
      expect(parsed.stageHistory).toHaveLength(2);
    });

    it('rejects invalid pipeline stage names and stage statuses', () => {
      expect(() => PipelineStageNameSchema.parse('AI_MAGIC_STAGE')).toThrow();
      expect(() => StageStatusSchema.parse('HALFWAY_DONE')).toThrow();
    });
  });
});
