import crypto from "node:crypto";
import { getResolvedStudioRuntime, type ResolvedStudioRuntime } from "@/lib/settings.server";
import { resolveFetchableMediaRef, saveMediaBytes } from "@/lib/storage/media";
import { dispatchLifecycleWebhook, dispatchOutboundWebhook } from "@/lib/webhooks.server";
import { mapBackdropPresetToLegacySceneStyle } from "./backdrop-presets";
import { extractSizeProfile, selectCategoryProfile } from "./category-router";
import {
  buildImportedInternalNote,
  fetchDeqxTicketBundle,
  isNewTicketStatus,
  parseAttributesFromDescription,
  parseDeqxTicketBundle,
  postDeqxInternalNote,
  type DeqxInternalNoteResult,
} from "./deqx.server";
import {
  analyzeRawGarmentVisualLock,
  generateCatalogImage,
  generateProductDraft,
  validateGeneratedCatalogImage,
} from "./gemini.server";
import { fetchSafeImageSource, type LoadedImage } from "./image-inspect.server";
import {
  analyzeRawGarmentVisualLockOpenAi,
  generateOpenAiCatalogImage,
  generateProductDraftOpenAi,
  validateGeneratedCatalogImageOpenAi,
} from "./openai.server";
import { buildCatalogPrompt } from "./prompt-builder";
import { RetryExhaustedError, withExponentialRetry } from "./retry.server";
import {
  ensureUniqueProductSlug,
  getPendingProductByDeqxUuid,
  getPendingProductByIdempotencyKey,
  getPendingProductByTicketId,
  loadCatalogRefs,
  patchPendingProductFields,
  upsertPendingProduct,
} from "./store.server";
import {
  buildValidationSummary,
  type AiProviderId,
  type BackdropPresetId,
  type ErrorDetailEntry,
  type GarmentVisualLock,
  type ImageComparisonPair,
  type IngestMeta,
  type PairValidationResult,
  type PendingProductRecord,
  type ResolvedBackdropPresetId,
  type ResolvedSceneStyle,
  type SceneStyle,
  type SecondShotMode,
  type ShotAngle,
  type TicketSourceType,
} from "./types";
import {
  assertSafeImageUrl,
  isInternalMediaRef,
  isManagedStorageKey,
} from "./url-safety.server";

export function resolveVisionProvider(
  imageProvider: AiProviderId,
  runtime: Pick<ResolvedStudioRuntime, "config" | "secrets">,
): "gemini" | "openai" | "mock" {
  if (imageProvider === "mock") return "mock";
  const pref = runtime.config.aiVisionProvider ?? "auto";
  const hasGemini = Boolean(runtime.secrets.geminiApiKey?.trim());
  const hasOpenAi = Boolean(runtime.secrets.openaiApiKey?.trim());

  if (pref === "gemini") {
    return hasGemini ? "gemini" : hasOpenAi ? "openai" : "mock";
  }
  if (pref === "openai") {
    return hasOpenAi ? "openai" : hasGemini ? "gemini" : "mock";
  }
  // Hybrid Auto: prefer Gemini Flash when available (fast & near-free), else OpenAI Vision
  if (hasGemini) return "gemini";
  if (hasOpenAi) return "openai";
  return "mock";
}

/**
 * Guards Shot 2 from anchoring onto a drifted or QA-failed Shot 1 so color oversaturation
 * or hallucinated motifs never compound across shots.
 */
export function shouldUseShot1ConsistencyAnchor(
  shot1Pair: ImageComparisonPair | null | undefined,
): boolean {
  if (!shot1Pair || shot1Pair.status !== "generated" || !shot1Pair.aiUrl) {
    return false;
  }
  const v = shot1Pair.validation;
  if (!v) return true;
  if (v.status === "failed") return false;
  if (v.colorShiftSeverity === "severe") return false;
  if (v.checks) {
    if (
      v.checks.garmentColorMatch === false ||
      v.checks.patternPreservation === false ||
      v.checks.fabricTextureMatch === false
    ) {
      return false;
    }
  }
  return true;
}

export function buildInitialComparisonPairs(params: {
  rawImageUrls: string[];
  secondShotMode: SecondShotMode;
  modelId: string;
  providerId: AiProviderId;
  resolvedSceneStyle: ResolvedSceneStyle;
  resolvedBackdropPreset?: ResolvedBackdropPresetId;
}): ImageComparisonPair[] {
  const {
    rawImageUrls,
    secondShotMode,
    modelId,
    providerId,
    resolvedSceneStyle,
    resolvedBackdropPreset,
  } = params;
  const shot1Raw = rawImageUrls[0];
  const shot2Raw = rawImageUrls[1] ?? rawImageUrls[0];
  const shot2Angle: ShotAngle = secondShotMode === "back_view" ? "back" : "midshot_detail";

  const makeTarget = (
    index: 0 | 1,
    slotLabel: "heroShot" | "detailShot",
    angle: ShotAngle,
    rawUrl: string,
  ): ImageComparisonPair => ({
    index,
    slotLabel,
    angle,
    rawUrl,
    aiUrl: null,
    storageBackend: null,
    storageKey: null,
    providerId,
    modelId,
    sceneStyleUsed: resolvedSceneStyle,
    backdropPresetUsed: resolvedBackdropPreset ?? null,
    backdropReason: null,
    fidelityRetryApplied: false,
    usedShot1Anchor: false,
    promptUsed: null,
    negativePromptUsed: null,
    referenceUrlsUsed: [],
    modelNotes: null,
    status: "pending",
    validation: null,
    selectedForCatalog: "ai",
    attempts: 0,
    attemptLogs: [],
    durationMs: null,
    errorMessage: null,
    generatedAt: null,
  });

  const pairs: ImageComparisonPair[] = [
    makeTarget(0, "heroShot", "cover", shot1Raw),
    makeTarget(1, "detailShot", shot2Angle, shot2Raw),
  ];

  for (let i = 2; i < Math.min(rawImageUrls.length, 4); i += 1) {
    pairs.push({
      index: i,
      slotLabel: i === 2 ? "rawRef3" : "rawRef4",
      angle: "reference",
      rawUrl: rawImageUrls[i],
      aiUrl: null,
      storageBackend: null,
      storageKey: null,
      providerId: null,
      modelId: null,
      sceneStyleUsed: null,
      usedShot1Anchor: false,
      promptUsed: null,
      negativePromptUsed: null,
      referenceUrlsUsed: [],
      modelNotes: null,
      status: "skipped",
      validation: null,
      selectedForCatalog: "exclude",
      attempts: 0,
      attemptLogs: [],
      durationMs: null,
      errorMessage: null,
      generatedAt: null,
    });
  }

  return pairs;
}

function validateInputImageRefs(urls: string[]): void {
  for (const url of urls) {
    if (isInternalMediaRef(url) || isManagedStorageKey(url)) continue;
    assertSafeImageUrl(url);
  }
}

/**
 * Step 1 (DEQX): Strictly enforces `status === "new"`, locks duplicates by `ticket_id` OR
 * `deqx_ticket_uuid`, posts optional strictly internal dedupe comment (never mutates status).
 */
export async function initDeqxTicketStep(params: {
  ticketRef: string;
  sceneStyle: SceneStyle;
  backdropPreset?: BackdropPresetId;
  secondShotMode: SecondShotMode;
  customInstructions?: string;
  postDeqxInternalNote: boolean;
  forceReimport: boolean;
  sourceType?: TicketSourceType;
  batchRunId?: string | null;
}): Promise<{
  record: PendingProductRecord;
  skippedDuplicate: boolean;
  deqxNote: DeqxInternalNoteResult | null;
}> {
  const runtime = await getResolvedStudioRuntime();
  const bundle = await fetchDeqxTicketBundle(params.ticketRef, { runtime });
  const parsed = parseDeqxTicketBundle(bundle, runtime.config.dedupeMarker);

  if (!isNewTicketStatus(parsed.deqxStatus)) {
    throw new Error(
      `Ticket ${parsed.ticketId} has DEQX status "${parsed.deqxStatus}". Only tickets with status "new" can be imported.`,
    );
  }

  const existing =
    (await getPendingProductByTicketId(parsed.ticketId)) ??
    (await getPendingProductByDeqxUuid(parsed.deqxTicketUuid));

  if (existing && !params.forceReimport) {
    return { record: existing, skippedDuplicate: true, deqxNote: null };
  }

  if (parsed.rawImageUrls.length === 0) {
    throw new Error(
      `DEQX ticket ${parsed.ticketId} contains no HTTPS product images in markdown or attachments.`,
    );
  }

  validateInputImageRefs(parsed.rawImageUrls);

  const requestedPreset: BackdropPresetId =
    params.backdropPreset ?? runtime.config.defaultBackdropPreset ?? "auto";
  const dbSafeSceneStyle = mapBackdropPresetToLegacySceneStyle(
    requestedPreset,
    params.sceneStyle,
  );

  const profile = selectCategoryProfile(parsed.productCategory, {
    title: parsed.title,
    attributes: parsed.garmentAttributes,
    sceneStyle: params.sceneStyle,
    backdropPreset: requestedPreset,
    provider: runtime.config.aiProvider,
    flashModel: runtime.config.geminiImageModel,
    proModel: runtime.config.geminiImageModelPro,
    openaiFlashModel: runtime.config.openaiImageModel,
    openaiProModel: runtime.config.openaiImageModelPro,
  });

  const pairs = buildInitialComparisonPairs({
    rawImageUrls: parsed.rawImageUrls,
    secondShotMode: params.secondShotMode,
    modelId: profile.modelId,
    providerId: runtime.config.aiProvider,
    resolvedSceneStyle: profile.resolvedSceneStyle,
    resolvedBackdropPreset: profile.resolvedBackdropPreset,
  });

  const nowIso = new Date().toISOString();
  const internalNote = existing?.internalNote?.trim()
    ? existing.internalNote
    : buildImportedInternalNote(parsed.ticketId, runtime.config.dedupeMarker);

  let deqxNote: DeqxInternalNoteResult | null = null;
  if (params.postDeqxInternalNote && !parsed.existingDeqxNoteDetected) {
    deqxNote = await postDeqxInternalNote({
      deqxTicketUuid: parsed.deqxTicketUuid,
      note: internalNote,
      runtime,
    });
  } else if (parsed.existingDeqxNoteDetected) {
    deqxNote = {
      status: "synced",
      error: null,
      notedAt: existing?.deqxNotedAt ?? nowIso,
    };
  }

  const record: PendingProductRecord = {
    id: existing?.id ?? crypto.randomUUID(),
    ticketId: parsed.ticketId,
    sourceType: params.sourceType ?? "deqx",
    batchRunId: params.batchRunId ?? existing?.batchRunId ?? null,
    deqxTicketUuid: parsed.deqxTicketUuid,
    deqxTicketStatus: parsed.deqxStatus,
    internalNote,
    title: parsed.title,
    productCategory: parsed.productCategory,
    resolvedProfileKey: profile.key,
    sceneStyle: dbSafeSceneStyle,
    resolvedSceneStyle: profile.resolvedSceneStyle,
    secondShotMode: params.secondShotMode,
    status: "PROCESSING_AI",
    needsManualAttention: parsed.price === null || parsed.price <= 0,
    rawImageUrls: parsed.rawImageUrls,
    aiGeneratedUrls: [null, null],
    comparisonPairs: pairs,
    garmentAttributes: parsed.garmentAttributes,
    sourcePayload: {
      deqxSubject: parsed.subject,
      deqxDescription: parsed.rawDescription,
      deqxBodyText: parsed.bodyText,
      deqxPriority: parsed.deqxPriority,
      deqxCategoryName: parsed.deqxCategoryName,
      parsedPrice: parsed.price,
      parsedQuantity: parsed.quantity,
      audioUrl: parsed.audioUrl,
      customInstructions: params.customInstructions?.trim() || null,
      postDeqxInternalNote: params.postDeqxInternalNote,
      existingDeqxNoteDetected: parsed.existingDeqxNoteDetected,
      backdropPreset: requestedPreset,
      resolvedBackdropPreset: profile.resolvedBackdropPreset,
      backdropReason: profile.backdropReason,
    },
    productDraft: existing?.productDraft ?? null,
    aiValidationSummary: null,
    retryCount: existing ? existing.retryCount + 1 : 0,
    lastError: null,
    errorDetails: null,
    deqxNoteStatus: deqxNote ? deqxNote.status : (existing?.deqxNoteStatus ?? "skipped"),
    deqxNoteError: deqxNote ? deqxNote.error : (existing?.deqxNoteError ?? null),
    deqxNotedAt: deqxNote?.notedAt ?? existing?.deqxNotedAt ?? null,
    reviewNotes: existing?.reviewNotes ?? null,
    publishedProductId: existing?.publishedProductId ?? null,
    publishedSlug: existing?.publishedSlug ?? null,
    publishMode: existing?.publishMode ?? null,
    reviewedBy: existing?.reviewedBy ?? null,
    reviewedAt: existing?.reviewedAt ?? null,
    publishedAt: existing?.publishedAt ?? null,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  const saved = await upsertPendingProduct(record);

  await dispatchOutboundWebhook({
    event: "ticket.imported",
    payload: {
      ticketId: saved.ticketId,
      sourceType: saved.sourceType,
      title: saved.title,
      productCategory: saved.productCategory,
      deqxTicketUuid: saved.deqxTicketUuid,
    },
  });

  return { record: saved, skippedDuplicate: false, deqxNote };
}

/**
 * Step 1 (Manual Upload / Webhook): Initializes an AI queue record directly from uploaded
 * garment images (`/api/media/uploads/...`) or HTTPS URLs + structured fields.
 */
export async function initManualJobStep(params: {
  ticketId?: string;
  deqxTicketUuid?: string | null;
  deqxTicketStatus?: string;
  title: string;
  productCategory: string;
  description?: string;
  audioUrl?: string | null;
  rawImageUrls: string[];
  garmentAttributes?: string[];
  price?: number | null;
  quantity?: number | null;
  sceneStyle?: SceneStyle;
  backdropPreset?: BackdropPresetId;
  secondShotMode?: SecondShotMode;
  customInstructions?: string;
  postDeqxInternalNote?: boolean;
  sourceType?: TicketSourceType;
  initialStatus?: "QUEUED" | "PROCESSING_AI";
  ingestMeta?: IngestMeta;
  forceReimport?: boolean;
}): Promise<{
  record: PendingProductRecord;
  skippedDuplicate: boolean;
  duplicateReason?: "idempotency_key" | "ticket_id" | "deqx_ticket_uuid";
}> {
  const runtime = await getResolvedStudioRuntime();
  const sourceType = params.sourceType ?? "manual";
  const prefix = sourceType === "webhook" ? "WHK" : "MAN";
  const generatedId = `${prefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const ticketId =
    params.ticketId?.trim().replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80) || generatedId;
  const deqxUuid = params.deqxTicketUuid?.trim() || null;
  const idempotencyKey = params.ingestMeta?.idempotencyKey?.trim() || null;

  if (idempotencyKey) {
    const byIdem = await getPendingProductByIdempotencyKey(idempotencyKey);
    if (byIdem && !params.forceReimport) {
      return {
        record: byIdem,
        skippedDuplicate: true,
        duplicateReason: "idempotency_key",
      };
    }
  }

  const existingById = await getPendingProductByTicketId(ticketId);
  if (existingById && !params.forceReimport) {
    return {
      record: existingById,
      skippedDuplicate: true,
      duplicateReason: "ticket_id",
    };
  }

  const existingByUuid = deqxUuid ? await getPendingProductByDeqxUuid(deqxUuid) : null;
  if (existingByUuid && !params.forceReimport) {
    return {
      record: existingByUuid,
      skippedDuplicate: true,
      duplicateReason: "deqx_ticket_uuid",
    };
  }

  const existing = existingById ?? existingByUuid;

  const dedupedUrls = Array.from(
    new Set(params.rawImageUrls.map((u) => u.trim()).filter(Boolean)),
  ).slice(0, 4);
  if (dedupedUrls.length === 0) {
    throw new Error("At least 1 valid product image is required.");
  }
  validateInputImageRefs(dedupedUrls);

  const bodyText = (params.description ?? "").trim();
  const explicitAttrs = (params.garmentAttributes ?? []).map((a) => a.trim()).filter(Boolean);
  const garmentAttributes =
    explicitAttrs.length > 0
      ? explicitAttrs
      : parseAttributesFromDescription(params.title, bodyText);

  const sceneStyle = params.sceneStyle ?? "auto";
  const requestedPreset: BackdropPresetId =
    params.backdropPreset ?? runtime.config.defaultBackdropPreset ?? "auto";
  const dbSafeSceneStyle = mapBackdropPresetToLegacySceneStyle(
    requestedPreset,
    sceneStyle,
  );
  const secondShotMode = params.secondShotMode ?? "midshot_detail";

  const initialProvider: AiProviderId =
    params.ingestMeta?.providerOverride ?? runtime.config.aiProvider;
  const profile = selectCategoryProfile(params.productCategory, {
    title: params.title,
    attributes: garmentAttributes,
    sceneStyle,
    backdropPreset: requestedPreset,
    provider: initialProvider,
    flashModel: runtime.config.geminiImageModel,
    proModel: runtime.config.geminiImageModelPro,
    openaiFlashModel: runtime.config.openaiImageModel,
    openaiProModel: runtime.config.openaiImageModelPro,
  });

  const pairs = buildInitialComparisonPairs({
    rawImageUrls: dedupedUrls,
    secondShotMode,
    modelId: profile.modelId,
    providerId: initialProvider,
    resolvedSceneStyle: profile.resolvedSceneStyle,
    resolvedBackdropPreset: profile.resolvedBackdropPreset,
  });

  const parsedPrice =
    params.price !== null &&
    params.price !== undefined &&
    Number.isFinite(params.price) &&
    params.price > 0
      ? params.price
      : null;
  const parsedQuantity =
    params.quantity !== null &&
    params.quantity !== undefined &&
    Number.isFinite(params.quantity)
      ? Math.max(0, Math.floor(params.quantity))
      : 1;

  const initialStatus = params.initialStatus ?? "PROCESSING_AI";
  const nowIso = new Date().toISOString();
  const record: PendingProductRecord = {
    id: existing?.id ?? crypto.randomUUID(),
    ticketId: existing?.ticketId ?? ticketId,
    sourceType,
    batchRunId: null,
    deqxTicketUuid: deqxUuid ?? existing?.deqxTicketUuid ?? null,
    deqxTicketStatus: params.deqxTicketStatus?.trim() || sourceType,
    internalNote: `${runtime.config.dedupeMarker} Created via ${params.ingestMeta?.channel === "deqx_push_api" ? "DEQX Push API" : sourceType} on ${nowIso.slice(0, 10)}`,
    title: params.title.trim(),
    productCategory: params.productCategory.trim(),
    resolvedProfileKey: profile.key,
    sceneStyle: dbSafeSceneStyle,
    resolvedSceneStyle: profile.resolvedSceneStyle,
    secondShotMode,
    status: initialStatus,
    needsManualAttention: parsedPrice === null,
    rawImageUrls: dedupedUrls,
    aiGeneratedUrls: [null, null],
    comparisonPairs: pairs,
    garmentAttributes,
    sourcePayload: {
      deqxSubject: params.title.trim(),
      deqxDescription: bodyText,
      deqxBodyText: bodyText,
      deqxPriority: "medium",
      deqxCategoryName: params.productCategory.trim(),
      parsedPrice,
      parsedQuantity,
      audioUrl: params.audioUrl?.trim() || null,
      customInstructions: params.customInstructions?.trim() || null,
      postDeqxInternalNote: Boolean(params.postDeqxInternalNote),
      existingDeqxNoteDetected: false,
      ...(params.ingestMeta ? { ingest: params.ingestMeta } : {}),
      backdropPreset: requestedPreset,
      resolvedBackdropPreset: profile.resolvedBackdropPreset,
      backdropReason: profile.backdropReason,
    },
    productDraft: existing?.productDraft ?? null,
    aiValidationSummary: null,
    retryCount: existing ? existing.retryCount + 1 : 0,
    lastError: null,
    errorDetails: null,
    deqxNoteStatus: existing?.deqxNoteStatus ?? "skipped",
    deqxNoteError: existing?.deqxNoteError ?? null,
    deqxNotedAt: existing?.deqxNotedAt ?? null,
    reviewNotes: existing?.reviewNotes ?? null,
    publishedProductId: existing?.publishedProductId ?? null,
    publishedSlug: existing?.publishedSlug ?? null,
    publishMode: existing?.publishMode ?? null,
    reviewedBy: existing?.reviewedBy ?? null,
    reviewedAt: existing?.reviewedAt ?? null,
    publishedAt: existing?.publishedAt ?? null,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  const saved = await upsertPendingProduct(record);

  if (initialStatus === "QUEUED") {
    void dispatchLifecycleWebhook({
      event: "ticket.queued",
      callbackUrl: saved.sourcePayload.ingest?.callbackUrl,
      payload: {
        ticketId: saved.ticketId,
        sourceType: saved.sourceType,
        uploadMode: saved.sourcePayload.ingest?.uploadMode ?? "url_direct",
        title: saved.title,
        productCategory: saved.productCategory,
        deqxTicketUuid: saved.deqxTicketUuid,
        rawImageCount: saved.rawImageUrls.length,
        autoPublish: saved.sourcePayload.ingest?.autoPublish ?? "none",
      },
    }).catch(() => undefined);
  } else {
    await dispatchOutboundWebhook({
      event: "ticket.imported",
      payload: {
        ticketId: saved.ticketId,
        sourceType: saved.sourceType,
        title: saved.title,
        productCategory: saved.productCategory,
      },
    });
  }

  return { record: saved, skippedDuplicate: false };
}

function needsFidelityRetry(validation: PairValidationResult): boolean {
  if (validation.status === "skipped") return false;
  if (validation.colorShiftSeverity === "severe") return true;
  if (!validation.checks) return false;
  return (
    validation.checks.garmentColorMatch === false ||
    validation.checks.patternPreservation === false ||
    validation.checks.fabricTextureMatch === false
  );
}

function countCoreFidelityChecks(validation: PairValidationResult): number {
  const c = validation.checks;
  if (!c) return 0;
  return (
    (c.garmentColorMatch ? 1 : 0) +
    (c.patternPreservation ? 1 : 0) +
    (c.fabricTextureMatch ? 1 : 0)
  );
}

function colorShiftRank(severity: PairValidationResult["colorShiftSeverity"]): number {
  switch (severity) {
    case "none":
      return 3;
    case "minor":
      return 2;
    case "noticeable":
      return 1;
    case "severe":
      return 0;
    default:
      return 2;
  }
}

function isBetterFidelityCandidate(
  candidate: PairValidationResult,
  baseline: PairValidationResult,
): boolean {
  if (candidate.status === "failed" && baseline.status === "passed") return false;
  const candCore = countCoreFidelityChecks(candidate);
  const baseCore = countCoreFidelityChecks(baseline);
  if (candCore !== baseCore) return candCore > baseCore;

  const candColor = colorShiftRank(candidate.colorShiftSeverity);
  const baseColor = colorShiftRank(baseline.colorShiftSeverity);
  if (candColor !== baseColor) return candColor > baseColor;

  if (candidate.status === "passed" && baseline.status !== "passed") return true;
  return (candidate.score ?? 0) > (baseline.score ?? 0);
}

function buildFidelityCorrectionReasons(validation: PairValidationResult): string[] {
  const out = [...validation.reasons];
  const c = validation.checks;
  if (c?.garmentColorMatch === false || validation.colorShiftSeverity === "severe") {
    out.push(
      "Restore the EXACT raw product dye hue, brightness, and saturation under neutral 5500K key light — zero amber/yellow, red, blue, or green ambient cast.",
    );
  }
  if (c?.patternPreservation === false) {
    out.push(
      "Reproduce the EXACT raw embroidery motifs, print layout, check/stripe pitch, and border/zari width without simplifying, omitting, or inventing patterns.",
    );
  }
  if (c?.fabricTextureMatch === false) {
    out.push(
      "Match the EXACT raw textile weave, gloss/matte sheen, and sheerness (keep sheer organza/net translucent, keep matte cotton matte, keep silk zari crisp).",
    );
  }
  if (c?.backgroundContrastOk === false) {
    out.push(
      "Maintain strong figure-ground tonal separation between the garment edges and the background without tinting the dress itself.",
    );
  }
  return Array.from(new Set(out.map((s) => s.trim()).filter(Boolean))).slice(0, 6);
}

/**
 * Steps 2 & 4: Generate or regenerate Shot 1 (Hero) or Shot 2 (Mid-Shot Detail / Back View)
 * using all raw ticket photos, Stage 0 garment visual lock, category+color-aware editorial
 * backdrop presets, Shot 1 consistency anchor on Shot 2, and a time-bounded 1× fidelity retry.
 */
export async function generateSingleShotStep(params: {
  ticketId: string;
  shotIndex: 0 | 1;
  sceneStyleOverride?: SceneStyle;
  backdropPresetOverride?: BackdropPresetId;
  secondShotModeOverride?: SecondShotMode;
  customInstructionsOverride?: string;
  forceRegenerate?: boolean;
  providerOverride?: AiProviderId;
}): Promise<{ record: PendingProductRecord; pair: ImageComparisonPair; skipped: boolean }> {
  const runtime = await getResolvedStudioRuntime();
  const provider: AiProviderId = params.providerOverride ?? runtime.config.aiProvider;
  const visionProvider = resolveVisionProvider(provider, runtime);
  const existing = await getPendingProductByTicketId(params.ticketId);
  if (!existing) throw new Error(`Queue ticket "${params.ticketId}" was not found.`);
  if (existing.rawImageUrls.length === 0) {
    throw new Error(`Queue ticket "${params.ticketId}" has no raw images.`);
  }

  // Fast skip before any remote image fetch or Stage 0 vision call
  const existingPair = existing.comparisonPairs[params.shotIndex];
  if (existingPair?.status === "generated" && existingPair.aiUrl && !params.forceRegenerate) {
    return { record: existing, pair: existingPair, skipped: true };
  }

  const shot1ResolvedPreset =
    existing.comparisonPairs[0]?.backdropPresetUsed ??
    existing.sourcePayload.resolvedBackdropPreset ??
    null;

  const explicitPreset = params.backdropPresetOverride;
  const requestedPreset: BackdropPresetId =
    explicitPreset && explicitPreset !== "auto"
      ? explicitPreset
      : explicitPreset === "auto"
        ? params.shotIndex === 1 && !params.forceRegenerate && shot1ResolvedPreset
          ? shot1ResolvedPreset
          : "auto"
        : params.shotIndex === 1 &&
            (!params.sceneStyleOverride || params.sceneStyleOverride === "auto") &&
            shot1ResolvedPreset
          ? shot1ResolvedPreset
          : params.sceneStyleOverride && params.sceneStyleOverride !== "auto"
            ? "auto"
            : (existing.sourcePayload.backdropPreset ??
                runtime.config.defaultBackdropPreset ??
                "auto");

  const effectiveSceneStyle: SceneStyle =
    explicitPreset && explicitPreset !== "auto"
      ? mapBackdropPresetToLegacySceneStyle(explicitPreset, existing.sceneStyle ?? "auto")
      : explicitPreset === "auto"
        ? "auto"
        : (params.sceneStyleOverride ?? existing.sceneStyle ?? "auto");

  const effectiveSecondShot =
    params.secondShotModeOverride ?? existing.secondShotMode ?? "midshot_detail";
  const effectiveInstructions =
    params.customInstructionsOverride !== undefined
      ? params.customInstructionsOverride.trim() || null
      : existing.sourcePayload.customInstructions;

  // Initial heuristic profile (refined once Stage 0 visual lock completes)
  let profile = selectCategoryProfile(existing.productCategory, {
    title: existing.title ?? undefined,
    attributes: existing.garmentAttributes,
    sceneStyle: effectiveSceneStyle,
    backdropPreset: requestedPreset,
    visualLock: existing.sourcePayload.garmentVisualLock ?? null,
    provider,
    flashModel: runtime.config.geminiImageModel,
    proModel: runtime.config.geminiImageModelPro,
    openaiFlashModel: runtime.config.openaiImageModel,
    openaiProModel: runtime.config.openaiImageModelPro,
  });

  const pairs: ImageComparisonPair[] =
    existing.comparisonPairs.length >= 2
      ? existing.comparisonPairs.map((p) => ({ ...p }))
      : buildInitialComparisonPairs({
          rawImageUrls: existing.rawImageUrls,
          secondShotMode: effectiveSecondShot,
          modelId: profile.modelId,
          providerId: provider,
          resolvedSceneStyle: profile.resolvedSceneStyle,
          resolvedBackdropPreset: profile.resolvedBackdropPreset,
        });

  const currentPair = pairs[params.shotIndex];
  const angle: ShotAngle =
    params.shotIndex === 0
      ? "cover"
      : effectiveSecondShot === "back_view"
        ? "back"
        : "midshot_detail";
  const slotLabel: "heroShot" | "detailShot" =
    params.shotIndex === 0 ? "heroShot" : "detailShot";

  const primaryRawUrl =
    params.shotIndex === 1 && existing.rawImageUrls[1]
      ? existing.rawImageUrls[1]
      : existing.rawImageUrls[0];
  const auxRawUrls = existing.rawImageUrls.filter((u) => u !== primaryRawUrl);

  // Best-effort Shot 1 anchor for Shot 2 — guarded so QA-failed / color-drifted Shot 1 never pollutes Shot 2
  const shot1Ref =
    params.shotIndex === 1 && shouldUseShot1ConsistencyAnchor(pairs[0])
      ? pairs[0]?.aiUrl ?? null
      : null;
  let shot1AnchorImage: LoadedImage | null = null;
  if (shot1Ref && (provider === "gemini" || provider === "openai")) {
    try {
      const fetchRef = resolveFetchableMediaRef(shot1Ref, runtime);
      shot1AnchorImage = await fetchSafeImageSource(fetchRef, AbortSignal.timeout(10000));
    } catch {
      shot1AnchorImage = null;
    }
  } else if (shot1Ref && provider === "mock") {
    shot1AnchorImage = {
      bytes: new Uint8Array(0),
      mimeType: "image/png",
      sourceUrl: shot1Ref,
    };
  }

  const stepStartedAt = Date.now();
  let lastBuiltPrompt: ReturnType<typeof buildCatalogPrompt> | null = null;

  try {
    // Load raw source images ONCE so Stage 0, generation, fidelity retry, and Vision QA share bytes
    let primaryImage: LoadedImage;
    let rawReferenceImages: LoadedImage[] = [];

    if (provider === "mock") {
      primaryImage = {
        bytes: new Uint8Array(0),
        mimeType: "image/png",
        sourceUrl: primaryRawUrl,
      };
      rawReferenceImages = auxRawUrls.map((u) => ({
        bytes: new Uint8Array(0),
        mimeType: "image/png",
        sourceUrl: u,
      }));
    } else {
      const loadedRaw = await withExponentialRetry(
        async (signal) => {
          const primary = await fetchSafeImageSource(
            resolveFetchableMediaRef(primaryRawUrl, runtime),
            signal,
          );
          const auxSettled = await Promise.allSettled(
            auxRawUrls.map((u) =>
              fetchSafeImageSource(resolveFetchableMediaRef(u, runtime), signal),
            ),
          );
          const refs = auxSettled
            .filter((r): r is PromiseFulfilledResult<LoadedImage> => r.status === "fulfilled")
            .map((r) => r.value);
          return { primary, refs };
        },
        { maxRetries: 1, baseDelayMs: 800, maxDelayMs: 2500, timeoutMs: 18000 },
      );
      primaryImage = loadedRaw.value.primary;
      rawReferenceImages = loadedRaw.value.refs;
    }

    // Stage 0: Extract or reuse structured GarmentVisualLock (cached on ticket so Shot 2 adds 0ms)
    const cachedLock = existing.sourcePayload.garmentVisualLock ?? null;
    const hasVisionLock =
      cachedLock !== null &&
      (cachedLock.source === "gemini_vision" || cachedLock.source === "openai_vision");
    const shouldReuseLock =
      cachedLock !== null &&
      (hasVisionLock || params.shotIndex === 1 || provider === "mock");

    const visualLock: GarmentVisualLock = shouldReuseLock
      ? cachedLock
      : visionProvider === "openai"
        ? await analyzeRawGarmentVisualLockOpenAi({
            apiKey: runtime.secrets.openaiApiKey,
            visionModel: runtime.config.openaiVisionModel,
            title: existing.title,
            productCategory: existing.productCategory,
            description: existing.sourcePayload.deqxBodyText,
            attributes: existing.garmentAttributes,
            rawImages: [primaryImage, ...rawReferenceImages],
            timeoutMs: 10000,
          })
        : await analyzeRawGarmentVisualLock({
            provider: visionProvider === "gemini" ? "gemini" : "mock",
            apiKey: runtime.secrets.geminiApiKey,
            analyzerModel: runtime.config.geminiValidatorModel,
            title: existing.title,
            productCategory: existing.productCategory,
            description: existing.sourcePayload.deqxBodyText,
            attributes: existing.garmentAttributes,
            rawImages: [primaryImage, ...rawReferenceImages],
            timeoutMs: 8000,
          });

    profile = selectCategoryProfile(existing.productCategory, {
      title: existing.title ?? undefined,
      attributes: existing.garmentAttributes,
      sceneStyle: effectiveSceneStyle,
      backdropPreset: requestedPreset,
      visualLock,
      provider,
      flashModel: runtime.config.geminiImageModel,
      proModel: runtime.config.geminiImageModelPro,
      openaiFlashModel: runtime.config.openaiImageModel,
      openaiProModel: runtime.config.openaiImageModelPro,
    });
    const sizeProfile = extractSizeProfile(
      existing.garmentAttributes,
      profile.gender,
      profile.garmentClass,
    );

    const builtPrompt = buildCatalogPrompt({
      ticketId: existing.ticketId,
      title: existing.title,
      productCategory: existing.productCategory,
      brandName: runtime.config.brandName,
      profile,
      sizeProfile,
      garmentAttributes: existing.garmentAttributes,
      visualLock,
      angle,
      rawReferenceCount: 1 + rawReferenceImages.length,
      hasShot1ConsistencyAnchor: Boolean(shot1AnchorImage),
      customInstructions: effectiveInstructions,
    });
    lastBuiltPrompt = builtPrompt;

    const runImageGeneration = (
      prompt: ReturnType<typeof buildCatalogPrompt>,
      temperature: number,
      signal: AbortSignal,
    ) => {
      if (provider === "openai") {
        return generateOpenAiCatalogImage(
          {
            apiKey: runtime.secrets.openaiApiKey,
            ticketId: existing.ticketId,
            modelId: profile.modelId,
            angle,
            quality: runtime.config.openaiImageQuality,
            editPrompt: prompt.editPrompt,
            primaryImage,
            rawReferenceImages,
            shot1ConsistencyAnchor: shot1AnchorImage,
          },
          signal,
        );
      }
      return generateCatalogImage(
        {
          provider: provider === "gemini" ? "gemini" : "mock",
          apiKey: runtime.secrets.geminiApiKey,
          ticketId: existing.ticketId,
          modelId: profile.modelId,
          angle,
          sceneStyle: profile.resolvedSceneStyle,
          backdropPreset: profile.resolvedBackdropPreset,
          aspectRatio: profile.aspectRatioHint,
          positivePrompt: prompt.positivePrompt,
          systemInstruction: prompt.systemInstruction,
          temperature,
          primaryImage,
          rawReferenceImages,
          shot1ConsistencyAnchor: provider === "gemini" ? shot1AnchorImage : null,
        },
        signal,
      );
    };

    const runVisionQa = (
      generatedBytes: Uint8Array,
      declaredMimeType: string,
      timeoutMs?: number,
    ) => {
      if (visionProvider === "openai") {
        return validateGeneratedCatalogImageOpenAi({
          apiKey: runtime.secrets.openaiApiKey,
          visionModel: runtime.config.openaiVisionModel,
          skipValidation: runtime.config.aiSkipValidation,
          brandName: runtime.config.brandName,
          rawImage: primaryImage,
          rawReferenceImages,
          generatedBytes,
          declaredMimeType,
          productCategory: existing.productCategory,
          garmentAttributes: existing.garmentAttributes,
          visualLock,
          angle,
          sceneStyle: profile.resolvedSceneStyle,
          backdropPreset: profile.resolvedBackdropPreset,
          timeoutMs,
        });
      }
      return validateGeneratedCatalogImage({
        provider: visionProvider === "gemini" ? "gemini" : "mock",
        apiKey: runtime.secrets.geminiApiKey,
        validatorModel: runtime.config.geminiValidatorModel,
        skipValidation: runtime.config.aiSkipValidation,
        brandName: runtime.config.brandName,
        rawImage: primaryImage,
        rawReferenceImages,
        generatedBytes,
        declaredMimeType,
        productCategory: existing.productCategory,
        garmentAttributes: existing.garmentAttributes,
        visualLock,
        angle,
        sceneStyle: profile.resolvedSceneStyle,
        backdropPreset: profile.resolvedBackdropPreset,
        timeoutMs,
      });
    };

    const retryResult = await withExponentialRetry(
      async (signal) => runImageGeneration(builtPrompt, 0.2, signal),
      { maxRetries: 2, baseDelayMs: 1500, maxDelayMs: 6000, timeoutMs: 45000 },
    );

    let winningGenerated = retryResult.value;
    let winningPrompt = builtPrompt;
    let winningValidation = await runVisionQa(
      winningGenerated.bytes,
      winningGenerated.mimeType,
    );

    let totalAttempts = retryResult.attempts;
    let fidelityRetryApplied = false;

    // Automatic 1× fidelity self-correction retry (time-bounded to stay inside Vercel 60s limit)
    const elapsedBeforeRetry = Date.now() - stepStartedAt;
    if (
      provider !== "mock" &&
      runtime.config.aiAutoRetryOnFidelityFail &&
      !runtime.config.aiSkipValidation &&
      needsFidelityRetry(winningValidation) &&
      elapsedBeforeRetry < 28_000
    ) {
      try {
        const correctionReasons = buildFidelityCorrectionReasons(winningValidation);
        const correctivePrompt = buildCatalogPrompt({
          ticketId: existing.ticketId,
          title: existing.title,
          productCategory: existing.productCategory,
          brandName: runtime.config.brandName,
          profile,
          sizeProfile,
          garmentAttributes: existing.garmentAttributes,
          visualLock,
          angle,
          rawReferenceCount: 1 + rawReferenceImages.length,
          hasShot1ConsistencyAnchor: Boolean(shot1AnchorImage),
          customInstructions: effectiveInstructions,
          fidelityCorrectionReasons: correctionReasons,
        });

        const retryBudgetMs = Math.max(
          12_000,
          Math.min(26_000, 52_000 - (Date.now() - stepStartedAt)),
        );
        const retryGenerated = await runImageGeneration(
          correctivePrompt,
          0.12,
          AbortSignal.timeout(retryBudgetMs),
        );

        totalAttempts += 1;
        fidelityRetryApplied = true;

        const retryValidation = await runVisionQa(
          retryGenerated.bytes,
          retryGenerated.mimeType,
          12_000,
        );

        if (isBetterFidelityCandidate(retryValidation, winningValidation)) {
          const prevScore = winningValidation.score ?? "—";
          const nextScore = retryValidation.score ?? "—";
          winningGenerated = {
            ...retryGenerated,
            modelNotes: [
              retryGenerated.modelNotes,
              `Auto fidelity retry selected (${prevScore} → ${nextScore}/100).`,
            ]
              .filter(Boolean)
              .join(" ")
              .slice(0, 400),
          };
          winningValidation = retryValidation;
          winningPrompt = correctivePrompt;
        } else {
          winningGenerated = {
            ...winningGenerated,
            modelNotes: [
              winningGenerated.modelNotes,
              `Auto fidelity retry evaluated (${retryValidation.score ?? "—"}/100); kept higher-scoring attempt 1 (${winningValidation.score ?? "—"}/100).`,
            ]
              .filter(Boolean)
              .join(" ")
              .slice(0, 400),
          };
        }
      } catch {
        // Non-fatal: preserve attempt 1 so timeout/rate-limit on fidelity retry never drops a shot
      }
    }

    const stored = await saveMediaBytes({
      folder: "ai-queue",
      groupId: existing.ticketId,
      slotLabel,
      bytes: winningGenerated.bytes,
      mimeType: winningGenerated.mimeType,
      runtime,
    });

    const updatedPair: ImageComparisonPair = {
      index: params.shotIndex,
      slotLabel,
      angle,
      rawUrl: primaryRawUrl,
      aiUrl: stored.storedRef,
      storageBackend: stored.backend,
      storageKey: stored.storageKey,
      providerId: winningGenerated.providerId,
      modelId: winningGenerated.modelId,
      sceneStyleUsed: profile.resolvedSceneStyle,
      backdropPresetUsed: profile.resolvedBackdropPreset,
      backdropReason: profile.backdropReason,
      fidelityRetryApplied,
      usedShot1Anchor: Boolean(shot1AnchorImage),
      promptUsed:
        provider === "openai" ? winningPrompt.editPrompt : winningPrompt.positivePrompt,
      negativePromptUsed: winningPrompt.negativePrompt,
      referenceUrlsUsed: rawReferenceImages.map((r) => r.sourceUrl),
      modelNotes: winningGenerated.modelNotes,
      status: "generated",
      validation: winningValidation,
      selectedForCatalog: "ai",
      attempts: totalAttempts,
      attemptLogs: retryResult.attemptLogs,
      durationMs: Date.now() - stepStartedAt,
      errorMessage: null,
      generatedAt: new Date().toISOString(),
    };

    const saved = await patchPendingProductFields(params.ticketId, (fresh) => {
      const mergedPairs =
        fresh.comparisonPairs.length >= 2
          ? fresh.comparisonPairs.map((p) => (p.index === params.shotIndex ? updatedPair : p))
          : pairs.map((p) => (p.index === params.shotIndex ? updatedPair : p));

      const summary = buildValidationSummary(mergedPairs);
      const hasQaIssue = mergedPairs.some(
        (p) =>
          p.status === "generated" &&
          (p.validation?.status === "flagged" || p.validation?.status === "failed"),
      );
      const priceMissing =
        fresh.productDraft !== null
          ? fresh.productDraft.base_price <= 0
          : (fresh.sourcePayload.parsedPrice ?? 0) <= 0;
      const freshPrevErrors = (fresh.errorDetails ?? []).filter(
        (e) => e.index !== params.shotIndex,
      );

      const nextStatus =
        fresh.status === "READY_FOR_REVIEW" || fresh.status === "ERROR_AI_GENERATION"
          ? mergedPairs[0]?.status === "failed"
            ? "ERROR_AI_GENERATION"
            : "READY_FOR_REVIEW"
          : fresh.status;

      const nextBackdropPreset: BackdropPresetId =
        explicitPreset ??
        fresh.sourcePayload.backdropPreset ??
        runtime.config.defaultBackdropPreset ??
        "auto";
      const shouldUpdateTicketResolved =
        params.shotIndex === 0 ||
        !fresh.sourcePayload.resolvedBackdropPreset ||
        Boolean(explicitPreset);
      const nextLock =
        visualLock.source === "gemini_vision" ||
        visualLock.source === "openai_vision" ||
        !fresh.sourcePayload.garmentVisualLock
          ? visualLock
          : fresh.sourcePayload.garmentVisualLock;

      const patch: Partial<PendingProductRecord> = {
        sceneStyle: mapBackdropPresetToLegacySceneStyle(
          nextBackdropPreset,
          effectiveSceneStyle,
        ),
        resolvedSceneStyle: profile.resolvedSceneStyle,
        secondShotMode: effectiveSecondShot,
        resolvedProfileKey: profile.key,
        comparisonPairs: mergedPairs,
        aiGeneratedUrls: [mergedPairs[0]?.aiUrl ?? null, mergedPairs[1]?.aiUrl ?? null],
        aiValidationSummary: summary,
        errorDetails: freshPrevErrors.length > 0 ? freshPrevErrors : null,
        lastError:
          freshPrevErrors.length > 0
            ? freshPrevErrors.map((e) => `[${e.angle}] ${e.message}`).join(" | ")
            : null,
        needsManualAttention:
          fresh.needsManualAttention || hasQaIssue || freshPrevErrors.length > 0 || priceMissing,
        status: nextStatus,
        sourcePayload: {
          ...fresh.sourcePayload,
          customInstructions: effectiveInstructions,
          backdropPreset: nextBackdropPreset,
          resolvedBackdropPreset: shouldUpdateTicketResolved
            ? profile.resolvedBackdropPreset
            : fresh.sourcePayload.resolvedBackdropPreset,
          backdropReason: shouldUpdateTicketResolved
            ? profile.backdropReason
            : fresh.sourcePayload.backdropReason,
          garmentVisualLock: nextLock,
        },
      };
      return patch;
    });

    return { record: saved, pair: updatedPair, skipped: false };
  } catch (err) {
    const isExhausted = err instanceof RetryExhaustedError;
    const message = err instanceof Error ? err.message : String(err);
    const attemptLogs = isExhausted ? err.attemptLogs : [];
    const attempts = isExhausted ? err.attempts : 1;
    const statusCode = isExhausted ? err.statusCode : null;

    const failedPair: ImageComparisonPair = {
      ...currentPair,
      index: params.shotIndex,
      slotLabel,
      angle,
      rawUrl: primaryRawUrl,
      providerId: provider,
      modelId: profile.modelId,
      sceneStyleUsed: profile.resolvedSceneStyle,
      backdropPresetUsed: profile.resolvedBackdropPreset,
      backdropReason: profile.backdropReason,
      fidelityRetryApplied: false,
      usedShot1Anchor: Boolean(shot1AnchorImage),
      promptUsed:
        (provider === "openai"
          ? lastBuiltPrompt?.editPrompt
          : lastBuiltPrompt?.positivePrompt) ?? currentPair.promptUsed,
      negativePromptUsed: lastBuiltPrompt?.negativePrompt ?? currentPair.negativePromptUsed,
      status: "failed",
      attempts,
      attemptLogs,
      durationMs: Date.now() - stepStartedAt,
      errorMessage: message,
      selectedForCatalog: currentPair.aiUrl ? "ai" : "raw",
    };

    const errEntry: ErrorDetailEntry = {
      index: params.shotIndex,
      angle,
      modelId: profile.modelId,
      message,
      statusCode,
      attempts,
      attemptLogs,
      timestamp: new Date().toISOString(),
    };

    const saved = await patchPendingProductFields(params.ticketId, (fresh) => {
      const mergedPairs =
        fresh.comparisonPairs.length >= 2
          ? fresh.comparisonPairs.map((p) => (p.index === params.shotIndex ? failedPair : p))
          : pairs.map((p) => (p.index === params.shotIndex ? failedPair : p));
      const freshPrevErrors = (fresh.errorDetails ?? []).filter(
        (e) => e.index !== params.shotIndex,
      );
      const nextErrors = [...freshPrevErrors, errEntry];
      const summary = buildValidationSummary(mergedPairs);
      return {
        comparisonPairs: mergedPairs,
        aiGeneratedUrls: [mergedPairs[0]?.aiUrl ?? null, mergedPairs[1]?.aiUrl ?? null],
        aiValidationSummary: summary,
        errorDetails: nextErrors,
        lastError: nextErrors.map((e) => `[${e.angle}] ${e.message}`).join(" | "),
        needsManualAttention: true,
        retryCount: fresh.retryCount + (params.forceRegenerate ? 1 : 0),
      };
    });

    return { record: saved, pair: failedPair, skipped: false };
  }
}

/**
 * Step 3: Generates structured product copy JSON without audio transcription.
 */
export async function generateProductDraftStep(params: {
  ticketId: string;
  providerOverride?: AiProviderId;
}): Promise<PendingProductRecord> {
  const runtime = await getResolvedStudioRuntime();
  const imageProvider: AiProviderId = params.providerOverride ?? runtime.config.aiProvider;
  const visionProvider = resolveVisionProvider(imageProvider, runtime);
  const existing = await getPendingProductByTicketId(params.ticketId);
  if (!existing) throw new Error(`Queue ticket "${params.ticketId}" was not found.`);

  const { categories, collections } = await loadCatalogRefs();
  let rawImages: LoadedImage[] = [];
  if (
    (visionProvider === "gemini" && runtime.secrets.geminiApiKey) ||
    (visionProvider === "openai" && runtime.secrets.openaiApiKey)
  ) {
    const rawSettled = await Promise.allSettled(
      existing.rawImageUrls
        .slice(0, 4)
        .map((url) =>
          fetchSafeImageSource(
            resolveFetchableMediaRef(url, runtime),
            AbortSignal.timeout(12000),
          ),
        ),
    );
    rawImages = rawSettled
      .filter((r): r is PromiseFulfilledResult<LoadedImage> => r.status === "fulfilled")
      .map((r) => r.value);
  }

  const profile = selectCategoryProfile(existing.productCategory, {
    title: existing.title ?? undefined,
    attributes: existing.garmentAttributes,
    sceneStyle: existing.sceneStyle,
    backdropPreset:
      existing.sourcePayload.resolvedBackdropPreset ??
      existing.sourcePayload.backdropPreset ??
      runtime.config.defaultBackdropPreset,
    visualLock: existing.sourcePayload.garmentVisualLock ?? null,
    provider: imageProvider,
    flashModel: runtime.config.geminiImageModel,
    proModel: runtime.config.geminiImageModelPro,
    openaiFlashModel: runtime.config.openaiImageModel,
    openaiProModel: runtime.config.openaiImageModelPro,
  });
  const sizeProfile = extractSizeProfile(
    existing.garmentAttributes,
    profile.gender,
    profile.garmentClass,
  );

  const draft =
    visionProvider === "openai"
      ? await generateProductDraftOpenAi({
          apiKey: runtime.secrets.openaiApiKey,
          visionModel: runtime.config.openaiVisionModel,
          brandName: runtime.config.brandName,
          skuPrefix: runtime.config.skuPrefix,
          currency: runtime.config.defaultCurrency,
          ticketId: existing.ticketId,
          title: existing.title || existing.ticketId,
          productCategory: existing.productCategory,
          bodyText: existing.sourcePayload.deqxBodyText || "",
          garmentAttributes: existing.garmentAttributes,
          parsedPrice: existing.sourcePayload.parsedPrice,
          parsedQuantity: existing.sourcePayload.parsedQuantity,
          rawImages,
          profile,
          sizeProfile,
          categories,
          collections,
        })
      : await generateProductDraft({
          provider: visionProvider === "gemini" ? "gemini" : "mock",
          apiKey: runtime.secrets.geminiApiKey,
          validatorModel: runtime.config.geminiValidatorModel,
          brandName: runtime.config.brandName,
          skuPrefix: runtime.config.skuPrefix,
          currency: runtime.config.defaultCurrency,
          ticketId: existing.ticketId,
          title: existing.title || existing.ticketId,
          productCategory: existing.productCategory,
          bodyText: existing.sourcePayload.deqxBodyText || "",
          garmentAttributes: existing.garmentAttributes,
          parsedPrice: existing.sourcePayload.parsedPrice,
          parsedQuantity: existing.sourcePayload.parsedQuantity,
          rawImages,
          profile,
          sizeProfile,
          categories,
          collections,
        });

  const uniqueSlug = await ensureUniqueProductSlug(
    draft.slug,
    existing.publishedProductId,
  );
  const finalDraft = { ...draft, slug: uniqueSlug };

  // Column-scoped patch: touches ONLY title, productDraft (and escalates needsManualAttention if true)
  // so concurrent Shot 1 generation never loses its `comparisonPairs` write.
  const draftNeedsAttention =
    finalDraft.base_price <= 0 || Boolean(finalDraft.price_warning);

  return patchPendingProductFields(params.ticketId, (fresh) => ({
    title: finalDraft.title,
    productDraft: finalDraft,
    ...(draftNeedsAttention || fresh.needsManualAttention
      ? { needsManualAttention: true }
      : {}),
  }));
}

/**
 * Step 5: Recomputes QA summary & marks ticket READY_FOR_REVIEW (or ERROR_AI_GENERATION).
 */
export async function finalizeTicketStep(params: {
  ticketId: string;
}): Promise<PendingProductRecord> {
  const nowIso = new Date().toISOString();
  const saved = await patchPendingProductFields(params.ticketId, (existing) => {
    const summary = buildValidationSummary(existing.comparisonPairs);
    const heroFailed = existing.comparisonPairs[0]?.status === "failed";
    const allTargetsFailed = summary.generatedCount === 0 && summary.failedCount > 0;
    const shouldError = heroFailed || allTargetsFailed;

    const hasQaIssue = existing.comparisonPairs.some(
      (p) =>
        p.status === "generated" &&
        (p.validation?.status === "flagged" || p.validation?.status === "failed"),
    );
    const priceMissing = (existing.productDraft?.base_price ?? 0) <= 0;
    const finalStatus = shouldError ? "ERROR_AI_GENERATION" : "READY_FOR_REVIEW";

    const nextSourcePayload = existing.sourcePayload.ingest
      ? {
          ...existing.sourcePayload,
          ingest: {
            ...existing.sourcePayload.ingest,
            currentStep: shouldError ? ("error" as const) : ("ready_for_review" as const),
            heartbeatAt: nowIso,
            completedAt: nowIso,
          },
        }
      : undefined;

    return {
      status: finalStatus,
      aiValidationSummary: summary,
      needsManualAttention:
        shouldError || summary.failedCount > 0 || hasQaIssue || priceMissing,
      ...(nextSourcePayload ? { sourcePayload: nextSourcePayload } : {}),
    };
  });

  const callbackUrl = saved.sourcePayload?.ingest?.callbackUrl;
  if (saved.status === "READY_FOR_REVIEW") {
    await dispatchLifecycleWebhook({
      event: "ticket.ready_for_review",
      callbackUrl,
      payload: {
        ticketId: saved.ticketId,
        deqxTicketUuid: saved.deqxTicketUuid,
        sourceType: saved.sourceType,
        title: saved.title,
        avgQaScore: saved.aiValidationSummary?.averageScore ?? null,
        overallPassed: saved.aiValidationSummary?.overallPassed ?? false,
        needsManualAttention: saved.needsManualAttention,
        reviewUrl: `/admin/ai-queue?ticket=${encodeURIComponent(saved.ticketId)}`,
      },
    });
  } else if (saved.status === "ERROR_AI_GENERATION") {
    await dispatchLifecycleWebhook({
      event: "ticket.error",
      callbackUrl,
      payload: {
        ticketId: saved.ticketId,
        deqxTicketUuid: saved.deqxTicketUuid,
        sourceType: saved.sourceType,
        title: saved.title,
        error: saved.lastError ?? "Hero shot generation failed.",
        retryUrl: `/api/v1/ingest/tickets/${encodeURIComponent(saved.ticketId)}/retry`,
      },
    });
  }

  return saved;
}

/**
 * Convenience full pipeline runner used by the twice-daily batch job & inbound webhook endpoint.
 */
export async function runFullTicketPipeline(params: {
  ticketId: string;
  sceneStyle?: SceneStyle;
  backdropPreset?: BackdropPresetId;
  secondShotMode?: SecondShotMode;
  customInstructions?: string;
  forceRegenerate?: boolean;
  providerOverride?: AiProviderId;
}): Promise<PendingProductRecord> {
  await Promise.allSettled([
    generateSingleShotStep({
      ticketId: params.ticketId,
      shotIndex: 0,
      sceneStyleOverride: params.sceneStyle,
      backdropPresetOverride: params.backdropPreset,
      secondShotModeOverride: params.secondShotMode,
      customInstructionsOverride: params.customInstructions,
      forceRegenerate: params.forceRegenerate,
      providerOverride: params.providerOverride,
    }),
    generateProductDraftStep({
      ticketId: params.ticketId,
      providerOverride: params.providerOverride,
    }),
  ]);

  // When Smart Auto is used, omit backdropPresetOverride on Shot 2 so it inherits Shot 1's resolved backdrop
  const shot2PresetOverride =
    params.backdropPreset && params.backdropPreset !== "auto"
      ? params.backdropPreset
      : undefined;

  await generateSingleShotStep({
    ticketId: params.ticketId,
    shotIndex: 1,
    sceneStyleOverride: params.sceneStyle,
    backdropPresetOverride: shot2PresetOverride,
    secondShotModeOverride: params.secondShotMode,
    customInstructionsOverride: params.customInstructions,
    forceRegenerate: params.forceRegenerate,
    providerOverride: params.providerOverride,
  });

  return finalizeTicketStep({ ticketId: params.ticketId });
}
