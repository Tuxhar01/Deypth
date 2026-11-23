import { z } from 'zod';
import { ContentOriginSchema } from './provenance';

/**
 * Normalized bounding box coordinates within [0.0, 1.0] relative space.
 * Enforces geometric validity (xMin < xMax and yMin < yMax).
 */
export const NormalizedBoundingBoxSchema = z
  .object({
    xMin: z.number().min(0).max(1),
    yMin: z.number().min(0).max(1),
    xMax: z.number().min(0).max(1),
    yMax: z.number().min(0).max(1),
  })
  .refine((box) => box.xMin < box.xMax, {
    message: 'xMin must be strictly less than xMax',
  })
  .refine((box) => box.yMin < box.yMax, {
    message: 'yMin must be strictly less than yMax',
  });

export type NormalizedBoundingBox = z.infer<typeof NormalizedBoundingBoxSchema>;

/**
 * An individual OCR detected text region within an image or scanned document.
 */
export const OcrRegionSchema = z.object({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  boundingBox: NormalizedBoundingBoxSchema,
  detectedText: z.string().min(1),
  ocrConfidence: z.number().min(0).max(1),
  readingOrderIndex: z.number().int().nonnegative(),
});

export type OcrRegion = z.infer<typeof OcrRegionSchema>;

/**
 * Identifies visual or layout cropping limitations in screenshots,
 * specifically missing contextual markers like chart axes, legends, or footnotes.
 */
export const ScreenshotCropLimitationSchema = z.object({
  documentId: z.string().uuid(),
  hasCroppedAxes: z.boolean().default(false),
  hasCroppedLegend: z.boolean().default(false),
  hasCroppedFootnotes: z.boolean().default(false),
  hasCroppedHeaderOrSourceAttribution: z.boolean().default(false),
  cropLimitationNotes: z.string().optional(),
});

export type ScreenshotCropLimitation = z.infer<typeof ScreenshotCropLimitationSchema>;

/**
 * Represents an ingested document and its extracted textual representations.
 */
export const DocumentRecordSchema = z.object({
  id: z.string().uuid(),
  inputId: z.string().uuid(),
  mimeType: z.string().min(1),
  rawContent: z.string(),
  contentHashSha256: z.string().regex(/^[a-f0-9]{64}$/i),
  origin: ContentOriginSchema,
  ocrRegions: z.array(OcrRegionSchema).optional(),
  cropLimitation: ScreenshotCropLimitationSchema.optional(),
  ingestedAt: z.string().datetime(),
});

export type DocumentRecord = z.infer<typeof DocumentRecordSchema>;
