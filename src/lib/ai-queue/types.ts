import { z } from "zod";

export const PENDING_PRODUCT_STATUSES = [
  "QUEUED",
  "PROCESSING_AI",
  "READY_FOR_REVIEW",
  "ERROR_AI_GENERATION",
  "APPROVED",
  "REJECTED",
] as const;

export type PendingProductStatus = (typeof PENDING_PRODUCT_STATUSES)[number];

export const SOURCE_TYPES = ["deqx", "manual", "webhook", "batch_cron"] as const;
export type TicketSourceType = (typeof SOURCE_TYPES)[number];

export const SCENE_STYLES = ["auto", "kerala_heritage", "neutral_studio"] as const;
export type SceneStyle = (typeof SCENE_STYLES)[number];
export type ResolvedSceneStyle = "kerala_heritage" | "neutral_studio";

export const RESOLVED_BACKDROP_PRESET_IDS = [
  "antique_teak_door",
  "kerala_temple_stone",
  "nalukettu_courtyard",
  "heritage_brick_arch",
  "vintage_mahogany_salon",
  "garden_daylight_bokeh",
  "limestone_terrace",
  "luxury_marble_lobby",
  "twilight_marble_atrium",
  "neutral_studio",
] as const;

export type ResolvedBackdropPresetId = (typeof RESOLVED_BACKDROP_PRESET_IDS)[number];

export const BACKDROP_PRESET_IDS = ["auto", ...RESOLVED_BACKDROP_PRESET_IDS] as const;
export type BackdropPresetId = (typeof BACKDROP_PRESET_IDS)[number];

export const AI_PROVIDER_IDS = ["gemini", "openai", "mock"] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_VISION_PROVIDER_IDS = ["auto", "gemini", "openai"] as const;
export type AiVisionProviderId = (typeof AI_VISION_PROVIDER_IDS)[number];

export const OPENAI_IMAGE_QUALITIES = ["medium", "high"] as const;
export type OpenAiImageQuality = (typeof OPENAI_IMAGE_QUALITIES)[number];

export type GarmentColorLuminance =
  | "very_light"
  | "light_pastel"
  | "mid_tone"
  | "vibrant_rich"
  | "dark";

export type GarmentColorTemperature = "warm" | "cool" | "neutral";
export type GarmentSheerness = "opaque" | "semi_sheer" | "sheer_organza";
export type GarmentColorSaturation =
  | "muted_pastel"
  | "soft_medium"
  | "rich_vivid"
  | "deep_dark";

export interface GarmentVisualLock {
  primaryColorName: string;
  primaryColorHex: string;
  secondaryColorName: string | null;
  secondaryColorHex: string | null;
  borderColorName: string | null;
  colorLuminance: GarmentColorLuminance;
  colorTemperature: GarmentColorTemperature;
  colorSaturation?: GarmentColorSaturation;
  fabricTypeAndFinish: string;
  sheerness: GarmentSheerness;
  patternAndMotifs: string;
  motifReliefAndDensity?: string | null;
  structuralDetails: string;
  hasVisibleBlouseOrInner: boolean;
  recommendedBlouseNote: string | null;
  source: "gemini_vision" | "openai_vision" | "text_heuristic";
  analyzedAt: string;
}

export const SECOND_SHOT_MODES = ["midshot_detail", "back_view"] as const;
export type SecondShotMode = (typeof SECOND_SHOT_MODES)[number];

export const SHOT_ANGLES = ["cover", "midshot_detail", "back"] as const;
export type ShotAngle = (typeof SHOT_ANGLES)[number];

export const PAIR_STATUSES = ["pending", "generated", "skipped", "failed"] as const;
export type PairStatus = (typeof PAIR_STATUSES)[number];

export const VALIDATION_STATUSES = ["passed", "flagged", "failed", "skipped"] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export const CATALOG_SELECTIONS = ["ai", "raw", "exclude"] as const;
export type CatalogSelection = (typeof CATALOG_SELECTIONS)[number];

export const DEQX_NOTE_STATUSES = ["skipped", "synced", "failed"] as const;
export type DeqxNoteStatus = (typeof DEQX_NOTE_STATUSES)[number];

export const DEFAULT_DEDUPE_MARKER = "[SNS-AI]";

export interface ValidationChecks {
  anatomyAndLimbs: boolean;
  garmentColorMatch: boolean;
  patternPreservation: boolean;
  structuralDetails: boolean;
  fabricTextureMatch: boolean;
  noHallucinatedObjects: boolean;
  backgroundCleanliness: boolean;
  backgroundContrastOk?: boolean;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface PairValidationResult {
  status: ValidationStatus;
  score: number | null;
  criticalFailure: boolean;
  summary: string;
  reasons: string[];
  checks: ValidationChecks | null;
  colorShiftSeverity?: "none" | "minor" | "noticeable" | "severe";
  validatorModel: string | null;
  mimeType: string | null;
  bytes: number | null;
  dimensions: ImageDimensions | null;
  checkedAt: string;
}

export interface AttemptLogEntry {
  attempt: number;
  statusCode: number | null;
  retryable: boolean;
  durationMs: number;
  error: string;
  timestamp: string;
}

export interface ImageComparisonPair {
  /** 0 = AI Hero (Shot 1), 1 = AI Secondary (Shot 2), 2..3 = extra raw reference photos */
  index: number;
  slotLabel: "heroShot" | "detailShot" | "rawRef3" | "rawRef4";
  angle: ShotAngle | "reference";
  rawUrl: string;
  aiUrl: string | null;
  storageBackend: "s3" | "supabase-storage" | "local-disk" | null;
  storageKey: string | null;
  providerId: AiProviderId | null;
  modelId: string | null;
  sceneStyleUsed: ResolvedSceneStyle | null;
  backdropPresetUsed?: ResolvedBackdropPresetId | null;
  backdropReason?: string | null;
  fidelityRetryApplied?: boolean;
  usedShot1Anchor: boolean;
  promptUsed: string | null;
  negativePromptUsed: string | null;
  referenceUrlsUsed: string[];
  modelNotes: string | null;
  status: PairStatus;
  validation: PairValidationResult | null;
  selectedForCatalog: CatalogSelection;
  attempts: number;
  attemptLogs: AttemptLogEntry[];
  durationMs: number | null;
  errorMessage: string | null;
  generatedAt: string | null;
}

export interface ValidationSummary {
  totalRaw: number;
  targetedCount: number;
  generatedCount: number;
  failedCount: number;
  skippedCount: number;
  validationPassedCount: number;
  validationFlaggedCount: number;
  validationFailedCount: number;
  validationSkippedCount: number;
  overallPassed: boolean;
  averageScore: number | null;
  evaluatedAt: string;
}

export interface ErrorDetailEntry {
  index: number;
  angle: string;
  modelId: string;
  message: string;
  statusCode: number | null;
  attempts: number;
  attemptLogs: AttemptLogEntry[];
  timestamp: string;
}

// ---------- PRODUCT DRAFT (1:1 WITH SHIFTNSTYLE DB SCHEMA) ----------

export const ProductDraftOptionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  values: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
  position: z.number().int().min(0).default(0),
});

export const ProductDraftVariantSchema = z.object({
  sku: z.string().trim().min(1).max(100),
  option_values: z.record(z.string(), z.string()).default({}),
  price: z.number().min(0).nullable().optional().default(null),
  compare_at_price: z.number().min(0).nullable().optional().default(null),
  stock: z.number().int().min(0).default(1),
  low_stock_threshold: z.number().int().min(0).default(5),
  is_active: z.boolean().default(true),
});

export const ProductDraftFaqSchema = z.object({
  question: z.string().trim().min(1).max(300),
  answer: z.string().trim().min(1).max(1200),
  sort_order: z.number().int().min(0).default(0),
});

export const CatalogProductDraftSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  slug: z
    .string()
    .trim()
    .min(1, "Slug is required")
    .max(200)
    .regex(/^[a-z0-9-]+$/, "Slug must be lowercase letters, digits, and hyphens"),
  subtitle: z.string().trim().max(200).nullable().optional().default(null),
  description: z.string().trim().max(20000).default(""),
  base_price: z.number().min(0),
  compare_at_price: z.number().min(0).nullable().optional().default(null),
  currency: z.string().trim().max(10).default("INR"),
  brand: z.string().trim().max(120).nullable().optional().default(null),
  category_id: z.string().uuid().nullable().optional().default(null),
  suggested_category_slug: z.string().trim().max(120).nullable().optional().default(null),
  suggested_category_name: z.string().trim().max(120).nullable().optional().default(null),
  auto_create_category: z.boolean().optional().default(false),
  collection_ids: z.array(z.string().uuid()).max(20).optional().default([]),
  tags: z.array(z.string().trim().min(1).max(50)).max(40).optional().default([]),
  attributes: z.record(z.string(), z.string()).optional().default({}),
  meta_title: z.string().trim().max(200).nullable().optional().default(null),
  meta_description: z.string().trim().max(400).nullable().optional().default(null),
  hero_image_alt: z.string().trim().max(240).nullable().optional().default(null),
  secondary_image_alt: z.string().trim().max(240).nullable().optional().default(null),
  options: z.array(ProductDraftOptionSchema).max(5).default([]),
  variants: z.array(ProductDraftVariantSchema).min(1).max(100),
  faqs: z.array(ProductDraftFaqSchema).max(12).optional().default([]),
  source_price: z.number().min(0).nullable().optional().default(null),
  source_quantity: z.number().int().min(0).nullable().optional().default(null),
  price_warning: z.string().max(300).nullable().optional().default(null),
  generated_by_model: z.string().max(120).nullable().optional().default(null),
  generated_at: z.string().nullable().optional().default(null),
});

export type CatalogProductDraft = z.infer<typeof CatalogProductDraftSchema>;
export type ProductDraftOption = z.infer<typeof ProductDraftOptionSchema>;
export type ProductDraftVariant = z.infer<typeof ProductDraftVariantSchema>;
export type ProductDraftFaq = z.infer<typeof ProductDraftFaqSchema>;

export const INGEST_PIPELINE_STEPS = [
  "queued",
  "shot0_and_draft",
  "shot1",
  "finalize",
  "ready_for_review",
  "error",
  "approved",
  "rejected",
] as const;

export type IngestPipelineStep = (typeof INGEST_PIPELINE_STEPS)[number];

export const AUTO_PUBLISH_MODES = ["none", "draft", "live_if_qa_passed"] as const;
export type AutoPublishMode = (typeof AUTO_PUBLISH_MODES)[number];

export type IngestUploadMode = "presigned" | "multipart" | "url_mirrored" | "url_direct";

export interface IngestMeta {
  channel: "deqx_push_api" | "legacy_webhook" | "deqx_webhook";
  uploadMode: IngestUploadMode;
  idempotencyKey: string | null;
  callbackUrl: string | null;
  autoPublish: AutoPublishMode;
  autoPublishReason: string | null;
  providerOverride: AiProviderId | null;
  currentStep: IngestPipelineStep;
  runNonce: string | null;
  queuedAt: string;
  startedAt: string | null;
  heartbeatAt: string | null;
  completedAt: string | null;
  autoRetryCount: number;
  externalMetadata: Record<string, string | number | boolean | null> | null;
}

export const STOREFRONT_SYNC_MODES = [
  "disabled",
  "supabase_admin_auth",
  "supabase_service_role",
  "webhook",
] as const;

export type StorefrontSyncMode = (typeof STOREFRONT_SYNC_MODES)[number];
export type StorefrontSyncStatus = "synced" | "failed" | "skipped";
export type StorefrontSyncAction =
  | "created"
  | "updated"
  | "toggled"
  | "deactivated"
  | "skipped";

export interface StorefrontSyncMeta {
  mode: StorefrontSyncMode;
  status: StorefrontSyncStatus;
  action: StorefrontSyncAction;
  remoteProductId: string | null;
  remoteSlug: string | null;
  remoteUrl: string | null;
  remoteCategorySlug: string | null;
  syncedIsActive: boolean | null;
  attempts: number;
  httpStatus: number | null;
  lastSyncedAt: string | null;
  lastAttemptAt: string;
  lastError: string | null;
  warnings?: string[];
}

export interface SourcePayloadMeta {
  deqxSubject: string;
  deqxDescription: string;
  deqxBodyText: string;
  deqxPriority: string;
  deqxCategoryName: string | null;
  parsedPrice: number | null;
  parsedQuantity: number | null;
  audioUrl: string | null;
  customInstructions: string | null;
  postDeqxInternalNote: boolean;
  existingDeqxNoteDetected: boolean;
  ingest?: IngestMeta;
  storefrontSync?: StorefrontSyncMeta | null;
  backdropPreset?: BackdropPresetId;
  resolvedBackdropPreset?: ResolvedBackdropPresetId | null;
  backdropReason?: string | null;
  garmentVisualLock?: GarmentVisualLock | null;
}

export interface PendingProductRecord {
  id: string;
  ticketId: string;
  sourceType: TicketSourceType;
  batchRunId: string | null;
  deqxTicketUuid: string | null;
  deqxTicketStatus: string;
  internalNote: string;
  title: string | null;
  productCategory: string;
  resolvedProfileKey: string | null;
  sceneStyle: SceneStyle;
  resolvedSceneStyle: ResolvedSceneStyle;
  secondShotMode: SecondShotMode;
  status: PendingProductStatus;
  needsManualAttention: boolean;
  rawImageUrls: string[];
  aiGeneratedUrls: (string | null)[];
  comparisonPairs: ImageComparisonPair[];
  garmentAttributes: string[];
  sourcePayload: SourcePayloadMeta;
  productDraft: CatalogProductDraft | null;
  aiValidationSummary: ValidationSummary | null;
  retryCount: number;
  lastError: string | null;
  errorDetails: ErrorDetailEntry[] | null;
  deqxNoteStatus: DeqxNoteStatus;
  deqxNoteError: string | null;
  deqxNotedAt: string | null;
  reviewNotes: string | null;
  publishedProductId: string | null;
  publishedSlug: string | null;
  publishMode: "live" | "draft" | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishedProductRecord {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  brand: string | null;
  category_id: string | null;
  category_name?: string | null;
  base_price: number;
  compare_at_price: number | null;
  currency: string;
  hero_image: string | null;
  tags: string[];
  attributes: Record<string, string>;
  meta_title: string | null;
  meta_description: string | null;
  is_active: boolean;
  is_featured: boolean;
  images: Array<{ url: string; alt: string | null; sort_order: number }>;
  options: ProductDraftOption[];
  variants: ProductDraftVariant[];
  collection_ids: string[];
  faqs: ProductDraftFaq[];
  source_ticket_id?: string | null;
  storefront_sync?: StorefrontSyncMeta | null;
  created_at: string;
  updated_at: string;
}

export interface DeqxNewTicketListItem {
  id: string;
  ticketNumber: string;
  subject: string;
  cleanTitle: string;
  status: string;
  priority: string;
  inferredCategory: string;
  coverImageUrl: string | null;
  rawImageCount: number;
  price: number | null;
  quantity: number | null;
  hasAudioLink: boolean;
  createdAt: string | null;
  alreadyImported: boolean;
  existingQueueStatus: PendingProductStatus | null;
  existingPublishedSlug: string | null;
  existingInternalNote: string | null;
}

export interface CatalogCategoryRef {
  id: string;
  slug: string;
  name: string;
  is_active: boolean;
}

export interface CatalogCollectionRef {
  id: string;
  slug: string;
  name: string;
}

export interface BatchRunItemOutcome {
  ticketId: string;
  deqxTicketUuid: string | null;
  title: string;
  outcome: "succeeded" | "skipped_duplicate" | "skipped_no_images" | "failed" | "would_import";
  status?: PendingProductStatus;
  avgQaScore?: number | null;
  error?: string;
  durationMs?: number;
}

export interface BatchRunRecord {
  id: string;
  triggerType: "cron" | "internal_scheduler" | "manual" | "webhook";
  slotKey: string | null;
  dryRun: boolean;
  status: "running" | "completed" | "partial" | "failed" | "skipped";
  foundNew: number;
  skippedDuplicate: number;
  skippedNoImages: number;
  processed: number;
  succeeded: number;
  failed: number;
  items: BatchRunItemOutcome[];
  summary: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface WebhookDeliveryRecord {
  id: string;
  eventType: string;
  targetUrl: string;
  httpStatus: number | null;
  ok: boolean;
  durationMs: number | null;
  payloadSummary: Record<string, unknown>;
  responseSnippet: string | null;
  error: string | null;
  deliveredAt: string;
}

export interface AiQueueDiagnostics {
  storeName: string;
  brandName: string;
  storefrontUrl: string;
  cdnBaseUrl: string;
  dbBackend: "supabase" | "local";
  mediaBackend: "s3" | "supabase-storage" | "local-disk";
  migrationReady: boolean;
  migrationError: string | null;
  aiProvider: AiProviderId;
  geminiConfigured: boolean;
  geminiImageModel: string;
  geminiImageModelPro: string;
  geminiValidatorModel: string;
  openaiConfigured: boolean;
  openaiImageModel: string;
  openaiImageModelPro: string;
  openaiImageQuality: OpenAiImageQuality;
  openaiVisionModel: string;
  aiVisionProvider: AiVisionProviderId;
  deqxConfigured: boolean;
  deqxTokenSource: "user_token" | "api_key" | null;
  deqxWorkspaceId: string;
  deqxWorkspaceName: string | null;
  deqxError: string | null;
  tokenExpiryWarning: string | null;
  batchEnabled: boolean;
  batchTimezone: string;
  batchTimes: [string, string];
  nextScheduledRuns: Array<{ slot: string; iso: string; label: string }>;
  outboundWebhookEnabled: boolean;
  devPreviewMode: boolean;
}

// ---------- API INPUT SCHEMAS ----------

export const ListPendingInputSchema = z.object({
  status: z
    .enum([
      "ALL",
      "NEEDS_ATTENTION",
      "QUEUED",
      "PROCESSING_AI",
      "READY_FOR_REVIEW",
      "ERROR_AI_GENERATION",
      "APPROVED",
      "REJECTED",
    ])
    .optional()
    .default("ALL"),
  source: z.enum(["ALL", ...SOURCE_TYPES]).optional().default("ALL"),
  q: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(100).optional().default(60),
  offset: z.number().int().min(0).optional().default(0),
});

export const InitDeqxTicketInputSchema = z.object({
  ticketRef: z.string().trim().min(2).max(120),
  sceneStyle: z.enum(SCENE_STYLES).optional().default("auto"),
  backdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
  secondShotMode: z.enum(SECOND_SHOT_MODES).optional().default("midshot_detail"),
  customInstructions: z.string().trim().max(1000).optional(),
  postDeqxInternalNote: z.boolean().optional().default(true),
  forceReimport: z.boolean().optional().default(false),
});

export const CreateManualJobInputSchema = z.object({
  ticketId: z.string().trim().max(100).optional(),
  title: z.string().trim().min(2, "Title is required").max(180),
  productCategory: z.string().trim().min(2, "Category is required").max(120),
  description: z.string().trim().max(4000).optional().default(""),
  rawImageUrls: z.array(z.string().trim().min(1).max(2000)).min(1, "Upload or add at least 1 product image").max(4),
  garmentAttributes: z.array(z.string().trim().min(1).max(200)).max(24).optional().default([]),
  price: z.number().min(0).nullable().optional().default(null),
  quantity: z.number().int().min(0).nullable().optional().default(1),
  sceneStyle: z.enum(SCENE_STYLES).optional().default("auto"),
  backdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
  secondShotMode: z.enum(SECOND_SHOT_MODES).optional().default("midshot_detail"),
  customInstructions: z.string().trim().max(1000).optional(),
  sourceType: z.enum(SOURCE_TYPES).optional().default("manual"),
});

export const GenerateShotInputSchema = z.object({
  shotIndex: z.union([z.literal(0), z.literal(1)]),
  sceneStyle: z.enum(SCENE_STYLES).optional(),
  backdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
  secondShotMode: z.enum(SECOND_SHOT_MODES).optional(),
  customInstructions: z.string().trim().max(1000).optional(),
  forceRegenerate: z.boolean().optional().default(false),
  providerOverride: z.enum(AI_PROVIDER_IDS).optional(),
});

export const UpdateTicketInputSchema = z.object({
  status: z.enum(["READY_FOR_REVIEW", "REJECTED"]).optional(),
  internalNote: z.string().max(1000).optional(),
  reviewNotes: z.string().max(2000).nullable().optional(),
  pairSelections: z
    .array(
      z.object({
        index: z.number().int().min(0).max(3),
        selectedForCatalog: z.enum(CATALOG_SELECTIONS),
      }),
    )
    .max(4)
    .optional(),
  productDraft: CatalogProductDraftSchema.optional(),
});

export const PublishProductInputSchema = z.object({
  mode: z.enum(["live", "draft"]).default("live"),
  productDraft: CatalogProductDraftSchema.optional(),
  pairSelections: z
    .array(
      z.object({
        index: z.number().int().min(0).max(3),
        selectedForCatalog: z.enum(CATALOG_SELECTIONS),
      }),
    )
    .max(4)
    .optional(),
  internalNote: z.string().max(1000).optional(),
  postDeqxInternalNote: z.boolean().optional().default(true),
  allowRepublish: z.boolean().optional().default(false),
});

export const WebhookProcessInputSchema = CreateManualJobInputSchema.extend({
  sourceType: z.enum(SOURCE_TYPES).optional().default("webhook"),
  providerOverride: z.enum(AI_PROVIDER_IDS).optional(),
  forceRegenerate: z.boolean().optional().default(false),
  async: z.boolean().optional().default(false),
});

export const IngestPresignFileSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(3).max(100),
  sizeBytes: z
    .number()
    .int()
    .positive("File cannot be empty")
    .max(20 * 1024 * 1024, "Maximum file size is 20 MB per image")
    .optional(),
});

export const IngestPresignRequestSchema = z.object({
  ticketId: z.string().trim().max(80).optional(),
  files: z.array(IngestPresignFileSchema).min(1).max(4),
  expiresInSeconds: z.number().int().min(60).max(1800).optional().default(600),
});

const UNRESOLVED_TEMPLATE_RE = /^\{\{[\s\S]+\}\}$/;
const EMPTY_TOKEN_RE = /^(null|undefined|none|n\/a|nil)$/i;

/**
 * Normalizes optional string fields coming from workflow engines (e.g. DEQX node templates),
 * treating blank strings, literal `"null"`/`"undefined"`, and unreplaced `{{ ... }}` tokens as absent.
 */
export function cleanIngestOptionalText(
  val: unknown,
  opts?: { treatNoneAsEmpty?: boolean },
): string | undefined {
  if (val === null || val === undefined) return undefined;
  const raw = typeof val === "string" ? val.trim() : typeof val === "number" ? String(val) : "";
  if (!raw) return undefined;
  if (UNRESOLVED_TEMPLATE_RE.test(raw)) return undefined;
  if (opts?.treatNoneAsEmpty ? EMPTY_TOKEN_RE.test(raw) : /^(null|undefined)$/i.test(raw)) {
    return undefined;
  }
  return raw;
}

export function parseFlexiblePrice(val: unknown): number | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "string") {
    const clean = cleanIngestOptionalText(val, { treatNoneAsEmpty: true });
    if (!clean) return null;
    const stripped = clean
      .replace(/₹|rs\.?|inr|\/-/gi, " ")
      .replace(/,/g, "")
      .trim();
    const match = stripped.match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const n = Number(match[0]);
    return Number.isFinite(n) ? n : null;
  }
  return val as number;
}

export function parseFlexibleQuantity(val: unknown): number | null | undefined {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === "number") return Number.isFinite(val) ? Math.trunc(val) : 1;
  if (typeof val === "string") {
    const clean = cleanIngestOptionalText(val, { treatNoneAsEmpty: true });
    if (!clean) return 1;
    const match = clean.replace(/,/g, "").match(/-?\d+/);
    if (!match) return 1;
    const n = Number.parseInt(match[0], 10);
    return Number.isFinite(n) ? n : 1;
  }
  return val as number;
}

export function normalizeIngestUrlList(val: unknown): string[] {
  const arr = Array.isArray(val) ? val : typeof val === "string" ? [val] : [];
  const out: string[] = [];
  for (const item of arr) {
    const clean = cleanIngestOptionalText(item, { treatNoneAsEmpty: true });
    if (!clean || /\{\{[^}]+\}\}/.test(clean)) continue;
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

/**
 * Normalizes both canonical ShiftStudio keys and DEQX workflow node field aliases
 * (`product_name`, `text_description`, `audio_description`, `cover_image`, `image_2`..`image_4`).
 */
export function normalizeIngestTicketBody(
  raw: Record<string, unknown>,
  headerIdemKey?: string,
): Record<string, unknown> {
  const imagesObj =
    raw.images && typeof raw.images === "object" && !Array.isArray(raw.images)
      ? (raw.images as Record<string, unknown>)
      : null;

  const namedImageUrls = normalizeIngestUrlList([
    raw.coverImage,
    raw.cover_image,
    imagesObj?.cover,
    imagesObj?.coverImage,
    imagesObj?.cover_image,
    raw.image2,
    raw.image_2,
    imagesObj?.image2,
    imagesObj?.image_2,
    raw.image3,
    raw.image_3,
    imagesObj?.image3,
    imagesObj?.image_3,
    raw.image4,
    raw.image_4,
    imagesObj?.image4,
    imagesObj?.image_4,
  ]);

  const combinedRawImageUrls = normalizeIngestUrlList([
    ...(Array.isArray(raw.rawImageUrls) ? raw.rawImageUrls : []),
    ...(Array.isArray(raw.raw_image_urls) ? raw.raw_image_urls : []),
    ...namedImageUrls,
  ]).slice(0, 4);

  const pickText = (...candidates: unknown[]) => {
    for (const c of candidates) {
      const cleaned = cleanIngestOptionalText(c);
      if (cleaned !== undefined) return cleaned;
    }
    return undefined;
  };

  const pickUrl = (...candidates: unknown[]) => {
    for (const c of candidates) {
      const cleaned = cleanIngestOptionalText(c, { treatNoneAsEmpty: true });
      if (cleaned !== undefined && !/\{\{[^}]+\}\}/.test(cleaned)) return cleaned;
    }
    return undefined;
  };

  const rawIdem = pickText(raw.idempotencyKey, raw.idempotency_key, headerIdemKey);
  const safeIdem = rawIdem && !/\{\{[^}]+\}\}/.test(rawIdem) ? rawIdem : undefined;

  return {
    ...raw,
    ticketId: pickText(raw.ticketId, raw.ticket_id, raw.ticket_number),
    deqxTicketUuid: pickText(raw.deqxTicketUuid, raw.deqx_ticket_uuid) ?? null,
    deqxTicketStatus:
      pickText(raw.deqxTicketStatus, raw.deqx_ticket_status, raw.status) ?? "new",
    idempotencyKey: safeIdem,
    title: pickText(raw.title, raw.productName, raw.product_name, raw.subject) ?? "",
    productCategory:
      pickText(raw.productCategory, raw.product_category, raw.category) ?? "",
    description:
      pickText(raw.description, raw.textDescription, raw.text_description) ?? "",
    audioUrl:
      pickUrl(
        raw.audioUrl,
        raw.audio_url,
        raw.audioDescriptionUrl,
        raw.audio_description_url,
        raw.audio_description,
      ) ?? null,
    callbackUrl: pickUrl(raw.callbackUrl, raw.callback_url) ?? null,
    customInstructions: pickText(raw.customInstructions, raw.custom_instructions),
    storageKeys: normalizeIngestUrlList(raw.storageKeys ?? raw.storage_keys).slice(0, 4),
    uploadedRefs: normalizeIngestUrlList(raw.uploadedRefs ?? raw.uploaded_refs).slice(0, 4),
    rawImageUrls: combinedRawImageUrls,
  };
}

export const IngestTicketMetadataSchema = z.object({
  ticketId: z.string().trim().max(80).optional(),
  deqxTicketUuid: z.string().trim().max(120).nullable().optional(),
  deqxTicketStatus: z.string().trim().max(40).optional().default("new"),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  title: z.string().trim().min(2, "Product title is required").max(200),
  productCategory: z.string().trim().max(120).optional().default(""),
  description: z.string().trim().max(12000).optional().default(""),
  audioUrl: z.string().trim().max(2000).nullable().optional().default(null),
  garmentAttributes: z.array(z.string().trim().min(1).max(200)).max(24).optional().default([]),
  price: z.preprocess(
    parseFlexiblePrice,
    z.number().min(0).nullable().optional().default(null),
  ),
  quantity: z.preprocess(
    parseFlexibleQuantity,
    z.number().int().min(0).nullable().optional().default(1),
  ),
  sceneStyle: z.enum(SCENE_STYLES).optional().default("auto"),
  backdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
  secondShotMode: z.enum(SECOND_SHOT_MODES).optional().default("midshot_detail"),
  customInstructions: z.string().trim().max(1000).optional(),
  postDeqxInternalNote: z.boolean().optional().default(false),
  autoProcess: z.boolean().optional().default(true),
  autoPublish: z.enum(AUTO_PUBLISH_MODES).optional().default("none"),
  callbackUrl: z.string().trim().max(500).nullable().optional(),
  mirrorUrls: z.boolean().optional(),
  forceReimport: z.boolean().optional().default(false),
  providerOverride: z.enum(AI_PROVIDER_IDS).optional(),
  externalMetadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
});

export const IngestTicketJsonSchema = IngestTicketMetadataSchema.extend({
  storageKeys: z
    .preprocess(normalizeIngestUrlList, z.array(z.string().min(1).max(500)).max(4))
    .optional()
    .default([]),
  uploadedRefs: z
    .preprocess(normalizeIngestUrlList, z.array(z.string().min(1).max(500)).max(4))
    .optional()
    .default([]),
  rawImageUrls: z
    .preprocess(normalizeIngestUrlList, z.array(z.string().min(1).max(2000)).max(4))
    .optional()
    .default([]),
});

export const IngestStepBodySchema = z.object({
  ticketId: z.string().trim().min(1).max(80),
  step: z.enum(["shot0_and_draft", "shot1", "finalize"]),
  runNonce: z.string().trim().min(1).max(120),
});

export const IngestRetryBodySchema = z.object({
  forceRegenerate: z.boolean().optional().default(false),
  providerOverride: z.enum(AI_PROVIDER_IDS).optional(),
  autoPublish: z.enum(AUTO_PUBLISH_MODES).optional(),
});

export function slugifyText(input: string): string {
  const cleaned = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  return cleaned.slice(0, 140) || "product";
}

export function buildDeterministicSku(
  ticketId: string,
  sizeValue?: string | null,
  prefix = "SNS",
): string {
  const cleanPrefix =
    prefix
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .slice(0, 8) || "SNS";
  const ticketToken =
    ticketId
      .replace(/^(?:TKT|MAN|WHK)[-_]?/i, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .slice(0, 10) || "ITEM";
  const sizeToken =
    (sizeValue ?? "STD")
      .replace(/\bsize\b/gi, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase()
      .slice(0, 8) || "STD";
  return `${cleanPrefix}-${ticketToken}-${sizeToken}`;
}

export function buildValidationSummary(pairs: ImageComparisonPair[]): ValidationSummary {
  const targeted = pairs.filter((p) => p.index === 0 || p.index === 1);
  let generatedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let passedCount = 0;
  let flaggedCount = 0;
  let valFailedCount = 0;
  let valSkippedCount = 0;
  const scores: number[] = [];

  for (const pair of pairs) {
    if (pair.status === "generated") {
      generatedCount += 1;
      const vStatus = pair.validation?.status ?? "skipped";
      if (vStatus === "passed") passedCount += 1;
      else if (vStatus === "flagged") flaggedCount += 1;
      else if (vStatus === "failed") valFailedCount += 1;
      else valSkippedCount += 1;
      if (typeof pair.validation?.score === "number") {
        scores.push(pair.validation.score);
      }
    } else if (pair.status === "failed") {
      failedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  const averageScore =
    scores.length > 0
      ? Math.round(scores.reduce((sum, s) => sum + s, 0) / scores.length)
      : null;

  return {
    totalRaw: pairs.length,
    targetedCount: targeted.length,
    generatedCount,
    failedCount,
    skippedCount,
    validationPassedCount: passedCount,
    validationFlaggedCount: flaggedCount,
    validationFailedCount: valFailedCount,
    validationSkippedCount: valSkippedCount,
    overallPassed:
      generatedCount >= 2 && failedCount === 0 && flaggedCount === 0 && valFailedCount === 0,
    averageScore,
    evaluatedAt: new Date().toISOString(),
  };
}
