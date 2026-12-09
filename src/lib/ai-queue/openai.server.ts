import {
  getBackdropPresetSpec,
  inferGarmentVisualLockFromText,
} from "./backdrop-presets";
import type { CategoryProfile, SizeProfile } from "./category-router";
import {
  RawGeminiDraftSchema,
  RawVisualLockSchema,
  VisionQaSchema,
  buildProductDraftPrompt,
  buildVisionQaPrompt,
  buildVisualLockExtractionPrompt,
  evaluateParsedVisionQa,
  parseModelJsonObject,
  runBinaryImageSanityCheck,
  sanitizeProductDraft,
  toGarmentVisualLock,
  type GeneratedCatalogImageResult,
  type SanitizeDraftContext,
} from "./gemini.server";
import {
  base64ToBytes,
  bytesToBase64,
  detectImageMimeFromBytes,
  normalizeImageMime,
  type LoadedImage,
} from "./image-inspect.server";
import { ProviderRequestError, isRetryableHttpStatus, parseRetryAfterMs } from "./retry.server";
import type {
  CatalogCategoryRef,
  CatalogCollectionRef,
  CatalogProductDraft,
  GarmentVisualLock,
  OpenAiImageQuality,
  PairValidationResult,
  ResolvedBackdropPresetId,
  ResolvedSceneStyle,
  ShotAngle,
} from "./types";

const OPENAI_API_BASE = "https://api.openai.com/v1";
export const DEFAULT_OPENAI_VISION_MODEL = "gpt-4.1-mini";
export const DEFAULT_OPENAI_IMAGE_SIZE = "1024x1536";

interface OpenAiErrorPayload {
  error?: {
    message?: string;
    type?: string;
    code?: string | null;
    param?: string | null;
  };
}

interface OpenAiImageEditPayload extends OpenAiErrorPayload {
  data?: Array<{
    b64_json?: string;
    url?: string;
    revised_prompt?: string;
  }>;
}

interface OpenAiChatCompletionPayload extends OpenAiErrorPayload {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
}

function extFromMime(mimeType: string): string {
  const normalized = normalizeImageMime(mimeType);
  if (normalized === "image/png") return "png";
  if (normalized === "image/webp") return "webp";
  return "jpg";
}

function toDataUri(img: LoadedImage): string {
  const mime = normalizeImageMime(img.mimeType) || "image/jpeg";
  return `data:${mime};base64,${bytesToBase64(img.bytes)}`;
}

function extractChatText(payload: OpenAiChatCompletionPayload): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

// ---------- 1. IMAGE GENERATION VIA POST /v1/images/edits (MULTI-IMAGE MULTIPART) ----------

export interface GenerateOpenAiCatalogImageParams {
  apiKey?: string | null;
  ticketId: string;
  modelId: string;
  angle: ShotAngle;
  quality?: OpenAiImageQuality;
  size?: string;
  editPrompt: string;
  primaryImage: LoadedImage;
  rawReferenceImages: LoadedImage[];
  shot1ConsistencyAnchor?: LoadedImage | null;
  fetchImpl?: typeof fetch;
}

/**
 * Generates an on-model catalog photograph via OpenAI's `/v1/images/edits` endpoint
 * (`gpt-image-2.6-sunburst` / `gpt-image-2.6-flare`) passing all raw garment photos
 * (and optional Shot 1 consistency anchor) as multipart `image[]` uploads.
 */
export async function generateOpenAiCatalogImage(
  params: GenerateOpenAiCatalogImageParams,
  signal: AbortSignal,
): Promise<GeneratedCatalogImageResult> {
  const apiKey = params.apiKey?.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "OPENAI_API_KEY is not configured. Save it in API Keys & Settings or switch AI Provider to Gemini.",
      { statusCode: 400, retryable: false },
    );
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const cleanModel = params.modelId.trim() || "gpt-image-2.6-sunburst";
  const quality: OpenAiImageQuality = params.quality === "medium" ? "medium" : "high";
  const size = params.size?.trim() || DEFAULT_OPENAI_IMAGE_SIZE;

  const attachedImages: Array<{ img: LoadedImage; filename: string; role: string }> = [
    {
      img: params.primaryImage,
      filename: `raw_1_primary_garment.${extFromMime(params.primaryImage.mimeType)}`,
      role: `Image 1 (PRIMARY raw garment photo — GROUND TRUTH for dye hue, saturation, weave, motifs & cut)`,
    },
  ];

  params.rawReferenceImages.slice(0, 3).forEach((ref, idx) => {
    const imgNum = idx + 2;
    attachedImages.push({
      img: ref,
      filename: `raw_${imgNum}_detail.${extFromMime(ref.mimeType)}`,
      role: `Image ${imgNum} (additional angle / close-up detail of the EXACT SAME raw garment)`,
    });
  });

  if (params.shot1ConsistencyAnchor) {
    const anchorNum = attachedImages.length + 1;
    attachedImages.push({
      img: params.shot1ConsistencyAnchor,
      filename: `shot1_model_scene_anchor.${extFromMime(params.shot1ConsistencyAnchor.mimeType)}`,
      role: `Image ${anchorNum} (SHOT 1 MODEL & SCENE CONSISTENCY ANCHOR — keep same model & backdrop, defer to raw Images 1–${attachedImages.length} for true fabric color/motifs)`,
    });
  }

  const imageGuideHeader = [
    "ATTACHED IMAGE ORDER:",
    ...attachedImages.map((entry) => `- ${entry.role}`),
    "",
  ].join("\n");

  const finalPrompt = `${imageGuideHeader}${params.editPrompt}`.slice(0, 31000);

  const callEditEndpoint = async (flags: {
    useArrayFieldName: boolean;
    includeOutputFormat: boolean;
    includeQuality: boolean;
    singleImageOnly: boolean;
  }): Promise<GeneratedCatalogImageResult> => {
    const form = new FormData();
    form.append("model", cleanModel);
    form.append("prompt", finalPrompt);
    form.append("size", size);
    if (flags.includeQuality) {
      form.append("quality", quality);
    }
    if (flags.includeOutputFormat) {
      form.append("output_format", "jpeg");
    }

    const fieldName = flags.useArrayFieldName ? "image[]" : "image";
    const imagesToSend = flags.singleImageOnly
      ? attachedImages.slice(0, 1)
      : attachedImages;

    for (const entry of imagesToSend) {
      const mime = normalizeImageMime(entry.img.mimeType) || "image/jpeg";
      const blob = new Blob([new Uint8Array(entry.img.bytes)], { type: mime });
      form.append(fieldName, blob, entry.filename);
    }

    const res = await fetchImpl(`${OPENAI_API_BASE}/images/edits`, {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    });

    const rawText = await res.text();
    let parsed: OpenAiImageEditPayload | null = null;
    try {
      parsed = JSON.parse(rawText) as OpenAiImageEditPayload;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const apiMsg =
        parsed?.error?.message || rawText.slice(0, 300) || `HTTP ${res.status}`;

      if (res.status === 400) {
        const nextFlags = { ...flags };
        let changed = false;

        if (
          nextFlags.includeOutputFormat &&
          /output_format|unknown parameter.*output_format/i.test(apiMsg)
        ) {
          nextFlags.includeOutputFormat = false;
          changed = true;
        }
        if (
          nextFlags.includeQuality &&
          /\bquality\b|unknown parameter.*quality/i.test(apiMsg)
        ) {
          nextFlags.includeQuality = false;
          changed = true;
        }
        if (
          nextFlags.useArrayFieldName &&
          /image\[\]|unknown parameter.*image|expected.*single.*image/i.test(apiMsg)
        ) {
          nextFlags.useArrayFieldName = false;
          if (/single|one image/i.test(apiMsg)) {
            nextFlags.singleImageOnly = true;
          }
          changed = true;
        }

        if (changed) {
          return callEditEndpoint(nextFlags);
        }
      }

      throw new ProviderRequestError(
        `OpenAI Images API error [${res.status}] (${cleanModel}): ${apiMsg}`,
        {
          statusCode: res.status,
          retryable: isRetryableHttpStatus(res.status),
          retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
        },
      );
    }

    const item = parsed?.data?.[0];
    if (!item) {
      throw new ProviderRequestError(
        `OpenAI (${cleanModel}) returned no image data.`,
        { statusCode: 502, retryable: true },
      );
    }

    let bytes: Uint8Array;
    if (item.b64_json) {
      bytes = base64ToBytes(item.b64_json);
    } else if (item.url) {
      const dl = await fetchImpl(item.url, { method: "GET", signal });
      if (!dl.ok) {
        throw new ProviderRequestError(
          `OpenAI returned image URL that failed to download [${dl.status}].`,
          { statusCode: 502, retryable: true },
        );
      }
      bytes = new Uint8Array(await dl.arrayBuffer());
    } else {
      throw new ProviderRequestError(
        `OpenAI (${cleanModel}) returned neither b64_json nor url.`,
        { statusCode: 502, retryable: true },
      );
    }

    if (bytes.byteLength === 0) {
      throw new ProviderRequestError(
        `OpenAI (${cleanModel}) returned empty image bytes.`,
        { statusCode: 502, retryable: true },
      );
    }

    const mimeType = detectImageMimeFromBytes(bytes) || "image/jpeg";
    return {
      bytes,
      mimeType,
      providerId: "openai",
      modelId: cleanModel,
      modelNotes: item.revised_prompt
        ? item.revised_prompt.slice(0, 400)
        : `OpenAI ${cleanModel} (${size}, quality=${quality}, ${imagesToSend.length} ref image${imagesToSend.length === 1 ? "" : "s"})`,
    };
  };

  return callEditEndpoint({
    useArrayFieldName: true,
    includeOutputFormat: true,
    includeQuality: true,
    singleImageOnly: false,
  });
}

// ---------- 2. OPENAI VISION FALLBACK (STAGE 0 VISUAL LOCK, VISION QA, PRODUCT COPY) ----------

async function callOpenAiVisionJson(params: {
  apiKey: string;
  model: string;
  contentParts: Array<Record<string, unknown>>;
  temperature: number;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const res = await fetchImpl(`${OPENAI_API_BASE}/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(params.timeoutMs),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: params.model.trim() || DEFAULT_OPENAI_VISION_MODEL,
      temperature: params.temperature,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: params.contentParts,
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = (await res.text()).slice(0, 240);
    throw new Error(`OpenAI Vision HTTP ${res.status}: ${errText}`);
  }

  const payload = (await res.json()) as OpenAiChatCompletionPayload;
  return extractChatText(payload);
}

export async function analyzeRawGarmentVisualLockOpenAi(params: {
  apiKey?: string | null;
  visionModel?: string;
  title?: string | null;
  productCategory: string;
  description?: string | null;
  attributes?: string[];
  rawImages: LoadedImage[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<GarmentVisualLock> {
  const heuristic = inferGarmentVisualLockFromText({
    title: params.title,
    productCategory: params.productCategory,
    attributes: params.attributes,
    description: params.description,
  });

  const apiKey = params.apiKey?.trim();
  if (!apiKey || params.rawImages.length === 0) {
    return heuristic;
  }

  const contentParts: Array<Record<string, unknown>> = [];
  params.rawImages.slice(0, 3).forEach((img, idx) => {
    contentParts.push({ type: "text", text: `Raw garment photo ${idx + 1}:` });
    contentParts.push({
      type: "image_url",
      image_url: { url: toDataUri(img), detail: "auto" },
    });
  });
  contentParts.push({
    type: "text",
    text: buildVisualLockExtractionPrompt({
      title: params.title,
      productCategory: params.productCategory,
    }),
  });

  try {
    const rawJsonText = await callOpenAiVisionJson({
      apiKey,
      model: params.visionModel || DEFAULT_OPENAI_VISION_MODEL,
      contentParts,
      temperature: 0.1,
      timeoutMs: params.timeoutMs ?? 12000,
      fetchImpl: params.fetchImpl,
    });
    const parsed = RawVisualLockSchema.parse(parseModelJsonObject(rawJsonText));
    return toGarmentVisualLock(parsed, "openai_vision");
  } catch {
    return heuristic;
  }
}

export async function validateGeneratedCatalogImageOpenAi(params: {
  apiKey?: string | null;
  visionModel?: string;
  skipValidation?: boolean;
  brandName?: string;
  rawImage: LoadedImage;
  rawReferenceImages?: LoadedImage[];
  generatedBytes: Uint8Array;
  declaredMimeType: string;
  productCategory: string;
  garmentAttributes: string[];
  visualLock?: GarmentVisualLock | null;
  angle: ShotAngle;
  sceneStyle: ResolvedSceneStyle;
  backdropPreset?: ResolvedBackdropPresetId | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<PairValidationResult> {
  const checkedAt = new Date().toISOString();
  const sanity = runBinaryImageSanityCheck(
    params.generatedBytes,
    params.declaredMimeType,
    checkedAt,
  );
  if (!sanity.ok) {
    return sanity.result;
  }
  const { detectedMime, dimensions } = sanity;

  const apiKey = params.apiKey?.trim();
  if (!apiKey || params.skipValidation) {
    return {
      status: "skipped",
      score: null,
      criticalFailure: false,
      summary: "Binary check passed (vision QA skipped).",
      reasons: [],
      checks: null,
      validatorModel: null,
      mimeType: detectedMime,
      bytes: params.generatedBytes.byteLength,
      dimensions,
      checkedAt,
    };
  }

  const model = params.visionModel?.trim() || DEFAULT_OPENAI_VISION_MODEL;
  const presetSpec = params.backdropPreset
    ? getBackdropPresetSpec(params.backdropPreset)
    : params.sceneStyle === "kerala_heritage"
      ? getBackdropPresetSpec("nalukettu_courtyard")
      : getBackdropPresetSpec("neutral_studio");

  const qaPrompt = buildVisionQaPrompt({
    brandName: params.brandName,
    productCategory: params.productCategory,
    angle: params.angle,
    presetSpec,
    garmentAttributes: params.garmentAttributes,
    visualLock: params.visualLock,
  });

  const contentParts: Array<Record<string, unknown>> = [
    { type: "text", text: "RAW source garment photo 1 (primary):" },
    { type: "image_url", image_url: { url: toDataUri(params.rawImage), detail: "high" } },
  ];
  (params.rawReferenceImages ?? []).slice(0, 2).forEach((ref, idx) => {
    contentParts.push({
      type: "text",
      text: `RAW source garment photo ${idx + 2} (extra angle/detail):`,
    });
    contentParts.push({
      type: "image_url",
      image_url: { url: toDataUri(ref), detail: "auto" },
    });
  });
  contentParts.push(
    {
      type: "text",
      text: "FINAL AI-GENERATED on-model catalog photo (evaluate against RAW photos above):",
    },
    {
      type: "image_url",
      image_url: {
        url: `data:${detectedMime};base64,${bytesToBase64(params.generatedBytes)}`,
        detail: "high",
      },
    },
    { type: "text", text: qaPrompt },
  );

  try {
    const rawJsonText = await callOpenAiVisionJson({
      apiKey,
      model,
      contentParts,
      temperature: 0.1,
      timeoutMs: params.timeoutMs ?? 25000,
      fetchImpl: params.fetchImpl,
    });
    const parsedQa = VisionQaSchema.parse(parseModelJsonObject(rawJsonText));
    return evaluateParsedVisionQa(parsedQa, {
      validatorModel: model,
      detectedMime,
      bytes: params.generatedBytes.byteLength,
      dimensions,
      checkedAt,
    });
  } catch (err) {
    return {
      status: "flagged",
      score: null,
      criticalFailure: false,
      summary: "Vision QA temporarily unavailable — please review visually.",
      reasons: [err instanceof Error ? err.message : String(err)],
      checks: null,
      validatorModel: model,
      mimeType: detectedMime,
      bytes: params.generatedBytes.byteLength,
      dimensions,
      checkedAt,
    };
  }
}

export async function generateProductDraftOpenAi(params: {
  apiKey?: string | null;
  visionModel?: string;
  brandName?: string;
  skuPrefix?: string;
  currency?: string;
  ticketId: string;
  title: string;
  productCategory: string;
  bodyText: string;
  garmentAttributes: string[];
  parsedPrice: number | null;
  parsedQuantity: number | null;
  rawImages: LoadedImage[];
  profile: CategoryProfile;
  sizeProfile: SizeProfile;
  categories: CatalogCategoryRef[];
  collections: CatalogCollectionRef[];
  fetchImpl?: typeof fetch;
}): Promise<CatalogProductDraft> {
  const brandName = params.brandName || "StepNStyle";
  const currency = params.currency || "INR";
  const ctx: SanitizeDraftContext = {
    ticketId: params.ticketId,
    fallbackTitle: params.title,
    fallbackDescription: params.bodyText,
    garmentAttributes: params.garmentAttributes,
    parsedPrice: params.parsedPrice,
    parsedQuantity: params.parsedQuantity,
    brandName,
    skuPrefix: params.skuPrefix || "SNS",
    currency,
    profile: params.profile,
    sizeProfile: params.sizeProfile,
    categories: params.categories,
    collections: params.collections,
    modelUsed: null,
  };

  const apiKey = params.apiKey?.trim();
  if (!apiKey) {
    return sanitizeProductDraft(null, { ...ctx, modelUsed: "deterministic-fallback" });
  }

  const model = params.visionModel?.trim() || DEFAULT_OPENAI_VISION_MODEL;
  const prompt = buildProductDraftPrompt({
    brandName,
    currency,
    ticketId: params.ticketId,
    title: params.title,
    productCategory: params.productCategory,
    bodyText: params.bodyText,
    garmentAttributes: params.garmentAttributes,
    parsedPrice: params.parsedPrice,
    sizeProfile: params.sizeProfile,
    categories: params.categories,
    collections: params.collections,
  });

  const contentParts: Array<Record<string, unknown>> = [];
  params.rawImages.slice(0, 4).forEach((img, idx) => {
    contentParts.push({ type: "text", text: `Product photo ${idx + 1}:` });
    contentParts.push({
      type: "image_url",
      image_url: { url: toDataUri(img), detail: "low" },
    });
  });
  contentParts.push({ type: "text", text: prompt });

  try {
    const rawJsonText = await callOpenAiVisionJson({
      apiKey,
      model,
      contentParts,
      temperature: 0.25,
      timeoutMs: 25000,
      fetchImpl: params.fetchImpl,
    });
    const parsed = RawGeminiDraftSchema.parse(parseModelJsonObject(rawJsonText));
    return sanitizeProductDraft(parsed, { ...ctx, modelUsed: model });
  } catch (err) {
    console.warn(
      "[ShiftStudio AI] OpenAI product draft fell back to deterministic builder:",
      err instanceof Error ? err.message : String(err),
    );
    return sanitizeProductDraft(null, { ...ctx, modelUsed: "deterministic-fallback" });
  }
}

// ---------- 3. CONNECTION TEST ----------

export async function testOpenAiConnection(
  apiKey: string,
  model?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  message: string;
  availableImageModels?: string[];
}> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return { ok: false, message: "No OpenAI API key configured." };
  }

  const targetModel = model?.trim() || "gpt-image-2.6-sunburst";
  try {
    const res = await fetchImpl(`${OPENAI_API_BASE}/models`, {
      method: "GET",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${trimmedKey}`,
      },
    });

    if (!res.ok) {
      const txt = (await res.text()).slice(0, 220);
      return { ok: false, message: `OpenAI API [${res.status}]: ${txt}` };
    }

    const payload = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (payload.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    const imageModels = ids
      .filter((id) => /gpt-image/i.test(id))
      .sort();

    if (ids.includes(targetModel)) {
      return {
        ok: true,
        message: `Connected to OpenAI. Model "${targetModel}" is available${imageModels.length > 1 ? ` (${imageModels.slice(0, 4).join(", ")})` : ""}.`,
        availableImageModels: imageModels,
      };
    }

    if (imageModels.length > 0) {
      return {
        ok: true,
        message: `OpenAI key valid. Configured model "${targetModel}" was not in /v1/models list; account image models include: ${imageModels.slice(0, 5).join(", ")}.`,
        availableImageModels: imageModels,
      };
    }

    return {
      ok: true,
      message: `OpenAI key valid (${ids.length} models visible). Note: verify your org has access to "${targetModel}" (GPT Image models require OpenAI org verification).`,
      availableImageModels: [],
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
