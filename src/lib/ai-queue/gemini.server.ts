import zlib from "node:zlib";
import { z } from "zod";
import {
  getBackdropPresetSpec,
  inferGarmentVisualLockFromText,
  type BackdropPresetSpec,
} from "./backdrop-presets";
import type { CategoryProfile, SizeProfile } from "./category-router";
import {
  MIN_GENERATED_IMAGE_BYTES,
  base64ToBytes,
  bytesToBase64,
  detectImageMimeFromBytes,
  normalizeImageMime,
  parseImageDimensions,
  type LoadedImage,
} from "./image-inspect.server";
import { ProviderRequestError, isRetryableHttpStatus, parseRetryAfterMs } from "./retry.server";
import {
  CatalogProductDraftSchema,
  buildDeterministicSku,
  slugifyText,
  type AiProviderId,
  type CatalogCategoryRef,
  type CatalogCollectionRef,
  type CatalogProductDraft,
  type GarmentVisualLock,
  type PairValidationResult,
  type ResolvedBackdropPresetId,
  type ResolvedSceneStyle,
  type ShotAngle,
} from "./types";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_VALIDATOR_MODEL = "gemini-3.5-flash";

interface GeminiInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiPart {
  text?: string;
  inlineData?: GeminiInlineData;
  inline_data?: GeminiInlineData;
}

interface GeminiResponsePayload {
  candidates?: Array<{
    finishReason?: string;
    finishMessage?: string;
    content?: { parts?: GeminiPart[] };
  }>;
  promptFeedback?: {
    blockReason?: string;
    blockReasonMessage?: string;
  };
  error?: { code?: number; message?: string; status?: string };
}

function stripJsonCodeFence(text: string): string {
  return text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

/**
 * Safely parses JSON returned by Vision/LLM endpoints:
 * - Strips markdown code fences
 * - Falls back to extracting the outer JSON object/array if wrapped in prose
 * - Unwraps single-element (or first-object) arrays like `[{ ... }]` that Gemini 3.5 Flash
 *   occasionally returns under `responseMimeType: "application/json"`.
 */
export function parseModelJsonObject(rawText: string): unknown {
  const cleaned = stripJsonCodeFence(rawText);
  if (!cleaned) {
    throw new Error("Model returned empty JSON text");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const firstObj = cleaned.indexOf("{");
    const lastObj = cleaned.lastIndexOf("}");
    const firstArr = cleaned.indexOf("[");
    const lastArr = cleaned.lastIndexOf("]");
    if (firstArr !== -1 && lastArr > firstArr && (firstObj === -1 || firstArr < firstObj)) {
      parsed = JSON.parse(cleaned.slice(firstArr, lastArr + 1));
    } else if (firstObj !== -1 && lastObj > firstObj) {
      parsed = JSON.parse(cleaned.slice(firstObj, lastObj + 1));
    } else {
      throw new Error(`Invalid JSON returned by model: ${cleaned.slice(0, 120)}`);
    }
  }

  if (Array.isArray(parsed)) {
    const firstObject = parsed.find(
      (item) => item !== null && typeof item === "object" && !Array.isArray(item),
    );
    if (firstObject !== undefined) return firstObject;
    return parsed[0];
  }

  return parsed;
}

// ---------- PURE-JS DETERMINISTIC MOCK PNG GENERATOR (600x800, 3:4) ----------

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/**
 * Generates a valid 600x800 (3:4 portrait, >= 512px) editorial mock PNG with
 * distinct styling per Mahalekshmi-inspired `backdropPreset` (or legacy `sceneStyle`).
 */
export function createDeterministicStudioPng(params: {
  seed: string;
  sceneStyle: ResolvedSceneStyle;
  backdropPreset?: ResolvedBackdropPresetId;
  angle: ShotAngle;
  width?: number;
  height?: number;
}): Uint8Array {
  const width = params.width ?? 600;
  const height = params.height ?? 800;
  let hash = 2166136261;
  for (let i = 0; i < params.seed.length; i += 1) {
    hash ^= params.seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const baseR = 55 + (Math.abs(hash) % 105);
  const baseG = 45 + (Math.abs(hash >> 8) % 90);
  const baseB = 60 + (Math.abs(hash >> 16) % 105);
  const resolvedPreset = params.backdropPreset
    ? getBackdropPresetSpec(params.backdropPreset)
    : params.sceneStyle === "kerala_heritage"
      ? getBackdropPresetSpec("nalukettu_courtyard")
      : getBackdropPresetSpec("neutral_studio");
  const isHeritage = resolvedPreset.legacySceneStyle === "kerala_heritage";
  const isClose = params.angle === "midshot_detail";
  const isBack = params.angle === "back";
  const { wall, floor, accent } = resolvedPreset.mockRgb;

  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);

  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    const ny = y / height;
    for (let x = 0; x < width; x += 1) {
      const nx = x / width;
      const px = row + 1 + x * 3;

      // Preset-matched background gradient
      let r = Math.max(0, Math.min(255, wall[0] - Math.round(ny * 16)));
      let g = Math.max(0, Math.min(255, wall[1] - Math.round(ny * 16)));
      let b = Math.max(0, Math.min(255, wall[2] - Math.round(ny * 16)));

      if (resolvedPreset.id !== "neutral_studio") {
        // Subtle architectural side pillars / doorway framing
        if (nx < 0.14 || nx > 0.86) {
          r = accent[0];
          g = accent[1];
          b = accent[2];
        } else if (ny > 0.82) {
          r = floor[0];
          g = floor[1];
          b = floor[2];
        }
      } else if (ny > 0.86) {
        // Subtle studio floor shadow
        const distCenter = Math.abs(nx - 0.5);
        if (distCenter < 0.22 && ny < 0.91) {
          r = Math.max(0, r - 20);
          g = Math.max(0, g - 20);
          b = Math.max(0, b - 20);
        }
      }

      // Stylized lookbook silhouette
      const scale = isClose ? 1.28 : 1.0;
      const cx = (nx - 0.5) / scale;
      const cy = isClose ? (ny - 0.04) / scale : ny;

      const headHit = cx * cx * 1.6 + (cy - 0.13) * (cy - 0.13) < 0.0042;
      const neckHit = Math.abs(cx) < 0.032 && cy >= 0.18 && cy <= 0.23;
      const shoulderWidth = cy < 0.28 ? 0.18 * ((cy - 0.19) / 0.09) : 0.18;
      const hemExpand = cy > 0.45 ? (cy - 0.45) * 0.18 : 0;
      const halfW = Math.min(0.24, Math.max(0.04, shoulderWidth + hemExpand));
      const garmentHit =
        cy >= 0.21 &&
        cy <= (isClose ? 0.99 : 0.85) &&
        Math.abs(cx) <= halfW;

      if (garmentHit) {
        const pitch = isClose ? 20 : 14;
        const weave = ((Math.floor(x / pitch) + Math.floor(y / pitch)) & 1) === 0;
        const shade = Math.round((cx / halfW) * 16) * (isBack ? -1 : 1);
        const isBorder =
          cy > 0.78 ||
          (!isBack && Math.abs(cx) < 0.012 && cy < 0.55) ||
          (isBack && Math.abs(cx + 0.09) < 0.025 && cy < 0.65);

        if (isBorder && isHeritage) {
          // Gold kasavu / zari trim
          r = 212 + (weave ? 12 : -8);
          g = 174 + (weave ? 10 : -8);
          b = 98 + (weave ? 6 : -6);
        } else {
          const delta = (weave ? 12 : -10) - shade;
          r = Math.max(20, Math.min(245, baseR + delta));
          g = Math.max(20, Math.min(245, baseG + delta));
          b = Math.max(20, Math.min(245, baseB + delta));
        }
      } else if (neckHit) {
        r = 198;
        g = 160;
        b = 132;
      } else if (headHit) {
        if (isBack || cy < 0.115) {
          // Hair
          r = 38;
          g = 32;
          b = 30;
        } else {
          r = 208;
          g = 170;
          b = 142;
        }
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array(idat)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

// ---------- 0. PRE-GENERATION GARMENT VISUAL LOCK (FAST VISION + HEURISTIC FALLBACK) ----------

export const RawVisualLockSchema = z.object({
  primaryColorName: z.string().trim().min(1).max(80),
  primaryColorHex: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .catch("#808080"),
  secondaryColorName: z.string().trim().max(80).nullable().optional().default(null),
  secondaryColorHex: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional()
    .catch(null),
  borderColorName: z.string().trim().max(100).nullable().optional().default(null),
  colorLuminance: z
    .enum(["very_light", "light_pastel", "mid_tone", "vibrant_rich", "dark"])
    .catch("mid_tone"),
  colorSaturation: z
    .enum(["muted_pastel", "soft_medium", "rich_vivid", "deep_dark"])
    .optional()
    .catch(undefined),
  colorTemperature: z.enum(["warm", "cool", "neutral"]).catch("neutral"),
  fabricTypeAndFinish: z.string().trim().min(2).max(200),
  sheerness: z.enum(["opaque", "semi_sheer", "sheer_organza"]).catch("opaque"),
  patternAndMotifs: z.string().trim().min(2).max(320),
  motifReliefAndDensity: z.string().trim().max(260).nullable().optional().default(null),
  structuralDetails: z.string().trim().min(2).max(320),
  hasVisibleBlouseOrInner: z.boolean().optional().default(false),
  recommendedBlouseNote: z.string().trim().max(200).nullable().optional().default(null),
});

const VISUAL_LOCK_GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    primaryColorName: { type: "STRING" },
    primaryColorHex: { type: "STRING" },
    secondaryColorName: { type: "STRING", nullable: true },
    secondaryColorHex: { type: "STRING", nullable: true },
    borderColorName: { type: "STRING", nullable: true },
    colorLuminance: {
      type: "STRING",
      enum: ["very_light", "light_pastel", "mid_tone", "vibrant_rich", "dark"],
    },
    colorSaturation: {
      type: "STRING",
      enum: ["muted_pastel", "soft_medium", "rich_vivid", "deep_dark"],
    },
    colorTemperature: { type: "STRING", enum: ["warm", "cool", "neutral"] },
    fabricTypeAndFinish: { type: "STRING" },
    sheerness: { type: "STRING", enum: ["opaque", "semi_sheer", "sheer_organza"] },
    patternAndMotifs: { type: "STRING" },
    motifReliefAndDensity: { type: "STRING", nullable: true },
    structuralDetails: { type: "STRING" },
    hasVisibleBlouseOrInner: { type: "BOOLEAN" },
    recommendedBlouseNote: { type: "STRING", nullable: true },
  },
  required: [
    "primaryColorName",
    "primaryColorHex",
    "colorLuminance",
    "colorSaturation",
    "colorTemperature",
    "fabricTypeAndFinish",
    "sheerness",
    "patternAndMotifs",
    "structuralDetails",
    "hasVisibleBlouseOrInner",
  ],
};

export function buildVisualLockExtractionPrompt(params: {
  title?: string | null;
  productCategory: string;
}): string {
  return [
    "Inspect the REAL garment(s) in the photo(s) above (ignore hanger, mannequin, bedsheet, floor, white cutout background).",
    `Title hint: ${params.title || "n/a"} | Category hint: ${params.productCategory}`,
    "Be brutally accurate about ACTUAL visible garment colors, low-chroma pastel vs vivid saturation, matte vs sheen finish, sheerness, flat vs raised 3D motif relief, sparse vs dense motif spacing, borders, sleeves, neckline, and whether a stitched blouse/inner top is visibly photographed.",
    "Classify colorLuminance strictly:",
    '- "very_light": pure white, off-white, ivory, cream, unbleached kasavu cotton',
    '- "light_pastel": champagne, beige, pale peach, blush/baby/dusty pastel pink, powder/mist blue, pale aqua/mint, lavender, pastel pista',
    '- "mid_tone": olive, mauve, medium grey, dusty rose, muted sage, taupe',
    '- "vibrant_rich": scarlet/crimson red, rani pink, magenta, burnt orange, mustard yellow, turquoise, teal, peacock blue, royal blue, emerald',
    '- "dark": jet black, charcoal, navy blue, deep plum, royal purple, dark wine, maroon, bottle green, espresso brown',
    "Classify colorSaturation strictly:",
    '- "muted_pastel": soft, dusty, low-chroma pastel tones (e.g., muted blush pink, pale mint/aqua, dusty peach, powder blue)',
    '- "soft_medium": natural mid-chroma dyes without neon intensity',
    '- "rich_vivid": bright saturated jewel/festive dyes (rani pink, crimson, cobalt, bright turquoise)',
    '- "deep_dark": dark low-luminance tones (navy, maroon, bottle green, jet black, deep wine)',
    'Set motifReliefAndDensity concisely describing flatness/3D relief AND spacing — e.g. "flat matte sparse white floral fabric appliqué widely spaced across body — NOT 3D lace, NOT dense all-over embroidery" or "dense woven metallic motifs across border only, plain unpatterned body".',
    "If folded saree with NO visible stitched blouse, set hasVisibleBlouseOrInner=false and recommendedBlouseNote to a 100% plain solid unpatterned matte short-sleeve or elbow-sleeve blouse matched quietly to the saree's body or border color (zero print, zero embroidery, zero lace).",
    "Return ONLY ONE valid JSON object (NOT a JSON array) matching:",
    '{"primaryColorName":"","primaryColorHex":"#RRGGBB","secondaryColorName":null,"secondaryColorHex":null,"borderColorName":null,"colorLuminance":"mid_tone","colorSaturation":"soft_medium","colorTemperature":"neutral","fabricTypeAndFinish":"","sheerness":"opaque","patternAndMotifs":"","motifReliefAndDensity":null,"structuralDetails":"","hasVisibleBlouseOrInner":false,"recommendedBlouseNote":null}',
  ].join("\n");
}

export function toGarmentVisualLock(
  parsed: z.infer<typeof RawVisualLockSchema>,
  source: "gemini_vision" | "openai_vision",
): GarmentVisualLock {
  const inferredSaturation =
    parsed.colorSaturation ??
    (parsed.colorLuminance === "very_light" || parsed.colorLuminance === "light_pastel"
      ? "muted_pastel"
      : parsed.colorLuminance === "dark"
        ? "deep_dark"
        : parsed.colorLuminance === "vibrant_rich"
          ? "rich_vivid"
          : "soft_medium");

  return {
    primaryColorName: parsed.primaryColorName,
    primaryColorHex: parsed.primaryColorHex.toUpperCase(),
    secondaryColorName: parsed.secondaryColorName || null,
    secondaryColorHex: parsed.secondaryColorHex ? parsed.secondaryColorHex.toUpperCase() : null,
    borderColorName: parsed.borderColorName || null,
    colorLuminance: parsed.colorLuminance,
    colorSaturation: inferredSaturation,
    colorTemperature: parsed.colorTemperature,
    fabricTypeAndFinish: parsed.fabricTypeAndFinish,
    sheerness: parsed.sheerness,
    patternAndMotifs: parsed.patternAndMotifs,
    motifReliefAndDensity: parsed.motifReliefAndDensity || null,
    structuralDetails: parsed.structuralDetails,
    hasVisibleBlouseOrInner: Boolean(parsed.hasVisibleBlouseOrInner),
    recommendedBlouseNote: parsed.recommendedBlouseNote || null,
    source,
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Stage 0: Inspects 1–3 raw source garment photos with Gemini Flash (8s hard timeout)
 * to extract true color hexes, luminance, saturation, temperature, sheerness, fabric finish,
 * and motif relief/density for high-contrast backdrop routing & strict zero-drift prompting.
 * Always falls back silently to `inferGarmentVisualLockFromText` on mock/timeout/error.
 */
export async function analyzeRawGarmentVisualLock(params: {
  provider: "gemini" | "mock";
  apiKey?: string | null;
  analyzerModel?: string;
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
  if (params.provider !== "gemini" || !apiKey || params.rawImages.length === 0) {
    return heuristic;
  }

  const model = (params.analyzerModel || DEFAULT_VALIDATOR_MODEL).replace(/^models\//, "");
  const fetchImpl = params.fetchImpl ?? fetch;
  const parts: Array<Record<string, unknown>> = [];
  params.rawImages.slice(0, 3).forEach((img, idx) => {
    parts.push({ text: `Raw garment photo ${idx + 1}:` });
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: bytesToBase64(img.bytes),
      },
    });
  });

  parts.push({
    text: buildVisualLockExtractionPrompt({
      title: params.title,
      productCategory: params.productCategory,
    }),
  });

  const callVisualLock = async (useSchema: boolean): Promise<Response> => {
    const generationConfig: Record<string, unknown> = {
      responseMimeType: "application/json",
      temperature: 0.1,
    };
    if (useSchema) {
      generationConfig.responseSchema = VISUAL_LOCK_GEMINI_RESPONSE_SCHEMA;
    }
    return fetchImpl(
      `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        signal: AbortSignal.timeout(params.timeoutMs ?? 8000),
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig,
        }),
      },
    );
  };

  try {
    let res = await callVisualLock(true);
    if (res.status === 400) {
      res = await callVisualLock(false);
    }
    if (!res.ok) return heuristic;

    const payload = (await res.json()) as GeminiResponsePayload;
    const rawJsonText =
      payload.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text ?? "";
    const parsed = RawVisualLockSchema.parse(parseModelJsonObject(rawJsonText));
    return toGarmentVisualLock(parsed, "gemini_vision");
  } catch {
    return heuristic;
  }
}

// ---------- 1. IMAGE GENERATION (GEMINI + MOCK) ----------

export interface GenerateCatalogImageParams {
  provider: "gemini" | "mock";
  apiKey?: string | null;
  ticketId: string;
  modelId: string;
  angle: ShotAngle;
  sceneStyle: ResolvedSceneStyle;
  backdropPreset?: ResolvedBackdropPresetId;
  aspectRatio: "3:4";
  positivePrompt: string;
  systemInstruction?: string;
  temperature?: number;
  primaryImage: LoadedImage;
  rawReferenceImages: LoadedImage[];
  shot1ConsistencyAnchor?: LoadedImage | null;
  fetchImpl?: typeof fetch;
}

export interface GeneratedCatalogImageResult {
  bytes: Uint8Array;
  mimeType: string;
  providerId: AiProviderId;
  modelId: string;
  modelNotes: string | null;
}

function extractImageFromGeminiPayload(
  payload: GeminiResponsePayload | null,
  cleanModel: string,
): GeneratedCatalogImageResult {
  if (!payload) {
    throw new ProviderRequestError(`Gemini returned a non-JSON response (${cleanModel}).`, {
      statusCode: 502,
      retryable: true,
    });
  }
  if (payload.promptFeedback?.blockReason) {
    throw new ProviderRequestError(
      `Gemini blocked prompt (${payload.promptFeedback.blockReason}): ${payload.promptFeedback.blockReasonMessage ?? "policy filter"}`,
      { statusCode: 422, retryable: false },
    );
  }

  const candidate = payload.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  const textNotes: string[] = [];
  for (const part of parts) {
    if (part.text?.trim()) textNotes.push(part.text.trim());
  }

  for (const part of parts) {
    const inline = part.inlineData ?? part.inline_data;
    if (inline?.data) {
      const bytes = base64ToBytes(inline.data);
      if (bytes.byteLength === 0) {
        throw new ProviderRequestError(`Gemini returned empty image bytes (${cleanModel}).`, {
          statusCode: 502,
          retryable: true,
        });
      }
      const mimeType =
        detectImageMimeFromBytes(bytes) ||
        normalizeImageMime(inline.mimeType ?? inline.mime_type) ||
        "image/jpeg";
      return {
        bytes,
        mimeType,
        providerId: "gemini",
        modelId: cleanModel,
        modelNotes: textNotes.length > 0 ? textNotes.join(" ").slice(0, 400) : null,
      };
    }
  }

  const reason = candidate?.finishReason ?? "NO_IMAGE";
  throw new ProviderRequestError(
    `Gemini (${cleanModel}) did not return an image part (finishReason=${reason}${textNotes[0] ? `: ${textNotes[0].slice(0, 160)}` : ""}).`,
    { statusCode: 502, retryable: reason !== "SAFETY" && reason !== "PROHIBITED_CONTENT" },
  );
}

export async function generateCatalogImage(
  params: GenerateCatalogImageParams,
  signal: AbortSignal,
): Promise<GeneratedCatalogImageResult> {
  if (params.provider === "mock") {
    const presetLabel = params.backdropPreset ?? params.sceneStyle;
    const bytes = createDeterministicStudioPng({
      seed: `${params.ticketId}:${presetLabel}:${params.modelId}`,
      sceneStyle: params.sceneStyle,
      backdropPreset: params.backdropPreset,
      angle: params.angle,
    });
    return {
      bytes,
      mimeType: "image/png",
      providerId: "mock",
      modelId: `mock(${params.modelId})`,
      modelNotes: `Deterministic 600×800 mock studio preview (${presetLabel}, ${params.angle}). Switch AI Provider to Gemini in API Keys & Settings for photorealistic output.`,
    };
  }

  const apiKey = params.apiKey?.trim();
  if (!apiKey) {
    throw new ProviderRequestError(
      "GEMINI_API_KEY is not configured. Save it in API Keys & Settings or switch AI Provider to Mock.",
      { statusCode: 400, retryable: false },
    );
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const parts: Array<Record<string, unknown>> = [
    { text: `Image 1 (PRIMARY raw garment photo — GROUND TRUTH for color, fabric & design — ${params.angle.toUpperCase()} view):` },
    {
      inlineData: {
        mimeType: params.primaryImage.mimeType,
        data: bytesToBase64(params.primaryImage.bytes),
      },
    },
  ];

  params.rawReferenceImages.forEach((ref, idx) => {
    parts.push({
      text: `Image ${idx + 2} (additional real angle / close-up detail photo of the EXACT SAME garment):`,
    });
    parts.push({
      inlineData: {
        mimeType: ref.mimeType,
        data: bytesToBase64(ref.bytes),
      },
    });
  });

  if (params.shot1ConsistencyAnchor) {
    parts.push({
      text: "MODEL & SCENE CONSISTENCY ANCHOR (Previously generated SHOT 1 — match this exact human model's face, hair, build, minimal jewelry/footwear, background architecture, and lighting, while ALWAYS deferring to RAW product photos above for true fabric color, weave, and fine motifs):",
    });
    parts.push({
      inlineData: {
        mimeType: params.shot1ConsistencyAnchor.mimeType,
        data: bytesToBase64(params.shot1ConsistencyAnchor.bytes),
      },
    });
  }

  parts.push({ text: params.positivePrompt });

  const cleanModel = params.modelId.replace(/^models\//, "");
  const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}:generateContent`;

  const callEndpoint = async (flags: {
    includeImageConfig: boolean;
    includeSystemInstruction: boolean;
    includeTemperature: boolean;
  }): Promise<GeneratedCatalogImageResult> => {
    const generationConfig: Record<string, unknown> = {
      responseModalities: ["TEXT", "IMAGE"],
    };
    if (flags.includeImageConfig) {
      generationConfig.imageConfig = { aspectRatio: params.aspectRatio };
    }
    if (flags.includeTemperature) {
      generationConfig.temperature = params.temperature ?? 0.2;
    }

    const requestBody: Record<string, unknown> = {
      contents: [{ role: "user", parts }],
      generationConfig,
    };
    if (flags.includeSystemInstruction && params.systemInstruction?.trim()) {
      requestBody.systemInstruction = {
        parts: [{ text: params.systemInstruction.trim() }],
      };
    }

    const res = await fetchImpl(endpoint, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(requestBody),
    });

    const rawText = await res.text();
    let parsed: GeminiResponsePayload | null = null;
    try {
      parsed = JSON.parse(rawText) as GeminiResponsePayload;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const apiMsg = parsed?.error?.message || rawText.slice(0, 300) || `HTTP ${res.status}`;
      if (res.status === 400) {
        const nextFlags = { ...flags };
        let stripped = false;
        if (
          nextFlags.includeSystemInstruction &&
          /systemInstruction|system_instruction|Developer instruction is not enabled/i.test(apiMsg)
        ) {
          nextFlags.includeSystemInstruction = false;
          stripped = true;
        }
        if (
          nextFlags.includeTemperature &&
          /\btemperature\b/i.test(apiMsg)
        ) {
          nextFlags.includeTemperature = false;
          stripped = true;
        }
        if (
          nextFlags.includeImageConfig &&
          /imageConfig|aspectRatio|Unknown name/i.test(apiMsg)
        ) {
          nextFlags.includeImageConfig = false;
          stripped = true;
        }
        if (stripped) {
          return callEndpoint(nextFlags);
        }
      }
      throw new ProviderRequestError(
        `Gemini API error [${res.status}] (${cleanModel}): ${apiMsg}`,
        {
          statusCode: res.status,
          retryable: isRetryableHttpStatus(res.status),
          retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
        },
      );
    }

    return extractImageFromGeminiPayload(parsed, cleanModel);
  };

  return callEndpoint({
    includeImageConfig: true,
    includeSystemInstruction: Boolean(params.systemInstruction?.trim()),
    includeTemperature: true,
  });
}

// ---------- 2. TWO-STAGE MULTI-REFERENCE VISION QA ----------

export const VisionQaSchema = z.object({
  score: z.number().min(0).max(100),
  criticalFailure: z.boolean().default(false),
  colorShiftSeverity: z
    .enum(["none", "minor", "noticeable", "severe"])
    .optional()
    .catch("none"),
  summary: z.string().max(400).default(""),
  reasons: z.array(z.string().max(240)).max(12).default([]),
  checks: z.object({
    anatomyAndLimbs: z.boolean(),
    garmentColorMatch: z.boolean(),
    patternPreservation: z.boolean(),
    structuralDetails: z.boolean(),
    fabricTextureMatch: z.boolean(),
    noHallucinatedObjects: z.boolean(),
    backgroundCleanliness: z.boolean(),
    backgroundContrastOk: z.boolean().optional().default(true),
  }),
});

const VISION_QA_GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    score: { type: "NUMBER" },
    criticalFailure: { type: "BOOLEAN" },
    colorShiftSeverity: {
      type: "STRING",
      enum: ["none", "minor", "noticeable", "severe"],
    },
    summary: { type: "STRING" },
    reasons: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    checks: {
      type: "OBJECT",
      properties: {
        anatomyAndLimbs: { type: "BOOLEAN" },
        garmentColorMatch: { type: "BOOLEAN" },
        patternPreservation: { type: "BOOLEAN" },
        structuralDetails: { type: "BOOLEAN" },
        fabricTextureMatch: { type: "BOOLEAN" },
        noHallucinatedObjects: { type: "BOOLEAN" },
        backgroundCleanliness: { type: "BOOLEAN" },
        backgroundContrastOk: { type: "BOOLEAN" },
      },
      required: [
        "anatomyAndLimbs",
        "garmentColorMatch",
        "patternPreservation",
        "structuralDetails",
        "fabricTextureMatch",
        "noHallucinatedObjects",
        "backgroundCleanliness",
        "backgroundContrastOk",
      ],
    },
  },
  required: [
    "score",
    "criticalFailure",
    "colorShiftSeverity",
    "summary",
    "reasons",
    "checks",
  ],
};

export function runBinaryImageSanityCheck(
  generatedBytes: Uint8Array,
  declaredMimeType: string,
  checkedAt: string,
):
  | { ok: true; detectedMime: string; dimensions: { width: number; height: number } }
  | { ok: false; result: PairValidationResult } {
  const detectedMime = detectImageMimeFromBytes(generatedBytes);
  const dimensions = parseImageDimensions(generatedBytes);
  const sanityReasons: string[] = [];

  if (!detectedMime) {
    sanityReasons.push(
      `Invalid image header (declared: ${declaredMimeType || "unknown"})`,
    );
  }
  if (generatedBytes.byteLength < MIN_GENERATED_IMAGE_BYTES) {
    sanityReasons.push(`Generated image too small (${generatedBytes.byteLength} bytes)`);
  }
  if (!dimensions) {
    sanityReasons.push("Could not parse image pixel dimensions");
  } else if (dimensions.width < 512 || dimensions.height < 512) {
    sanityReasons.push(
      `Resolution ${dimensions.width}x${dimensions.height} below minimum 512px`,
    );
  }

  if (sanityReasons.length > 0 || !detectedMime || !dimensions) {
    return {
      ok: false,
      result: {
        status: "failed",
        score: 0,
        criticalFailure: true,
        summary: "Failed binary image integrity check.",
        reasons: sanityReasons,
        checks: null,
        validatorModel: "binary-sanity",
        mimeType: detectedMime ?? (declaredMimeType || null),
        bytes: generatedBytes.byteLength,
        dimensions,
        checkedAt,
      },
    };
  }

  return { ok: true, detectedMime, dimensions };
}

export function buildVisionQaPrompt(params: {
  brandName?: string;
  productCategory: string;
  angle: ShotAngle;
  presetSpec: BackdropPresetSpec;
  garmentAttributes: string[];
  visualLock?: GarmentVisualLock | null;
}): string {
  const lockHint = params.visualLock
    ? `Locked raw garment reference: primary=${params.visualLock.primaryColorName} (${params.visualLock.primaryColorHex}, luminance=${params.visualLock.colorLuminance}, saturation=${params.visualLock.colorSaturation ?? "unspecified"}), border=${params.visualLock.borderColorName ?? "n/a"}, fabric=${params.visualLock.fabricTypeAndFinish} (${params.visualLock.sheerness}), motifs=${params.visualLock.patternAndMotifs}${params.visualLock.motifReliefAndDensity ? `, relief_and_density=${params.visualLock.motifReliefAndDensity}` : ""}, visible_blouse_in_raw=${params.visualLock.hasVisibleBlouseOrInner}`
    : "";

  return [
    `You are a STRICT luxury textile fidelity QA inspector for ${params.brandName || "StepNStyle"}.`,
    "Compare the RAW real product photograph(s) against the FINAL AI-GENERATED on-model catalog photograph.",
    `Category: ${params.productCategory} | Shot: ${params.angle} | Target Backdrop: ${params.presetSpec.label}`,
    `Expected attributes: ${params.garmentAttributes.slice(0, 12).join("; ") || "match raw photo"}`,
    ...(lockHint ? [lockHint] : []),
    `Backdrop rubric: ${params.presetSpec.qaRubric}`,
    "",
    "Strict grading criteria:",
    "- garmentColorMatch: FALSE (and set colorShiftSeverity='noticeable' or 'severe') if dye hue OR saturation shifted — INCLUDING pastel-to-vivid oversaturation (e.g., muted dusty blush pink boosted into bright bubblegum/coral pink, pale mint/aqua pushed into vivid/neon cyan, ivory turned yellow, navy turned black, rani pink turned red, or ambient color cast tinting the fabric).",
    "- patternPreservation: FALSE if motifs/borders were altered, tiled/multiplied more densely than raw, flat printed/appliqué motifs turned into 3D floral lace, border width changed, stripes/checks altered, or an unrequested heavily patterned/floral/embroidered blouse was invented when raw photos only showed a folded saree (folded saree fallback MUST be a plain solid unpatterned blouse).",
    "- fabricTextureMatch: FALSE if matte cotton/cotta looks like shiny satin, sheer fabric turned opaque, flat appliqué turned into raised 3D lace/guipure, or real weave texture was wiped smooth.",
    "- structuralDetails: FALSE if sleeves were removed/shortened, neckline changed, buttons/placket count changed, hem cut altered, or an unrequested heavily embellished/patterned blouse was fabricated for a folded saree.",
    "- noHallucinatedObjects: FALSE if there are unsolicited handbags, sunglasses, watches, tattoos, cars, famous landmarks (e.g. Eiffel Tower), watermarks, leftover hangers/mannequins/tags, or bouquets blocking the dress.",
    "- backgroundContrastOk: FALSE if the garment disappears into the background (e.g. white/ivory dress blending into a white/cream wall, or black dress lost in a black corner).",
    "- colorShiftSeverity: 'none' | 'minor' | 'noticeable' | 'severe'.",
    "",
    "Return ONLY ONE valid JSON object (NOT a JSON array) matching this exact shape:",
    '{"score": 0-100, "criticalFailure": boolean, "colorShiftSeverity": "none"|"minor"|"noticeable"|"severe", "summary": "1 concise sentence", "reasons": ["up to 4 specific actionable defects to fix if any"], "checks": {"anatomyAndLimbs": boolean, "garmentColorMatch": boolean, "patternPreservation": boolean, "structuralDetails": boolean, "fabricTextureMatch": boolean, "noHallucinatedObjects": boolean, "backgroundCleanliness": boolean, "backgroundContrastOk": boolean}}',
    "Set criticalFailure=true for wrong garment/color shift, oversaturated pastel dye, altered motif relief/density, distorted fingers/limbs, leftover hanger/tags/bedsheet, or watermarks.",
  ].join("\n");
}

export function evaluateParsedVisionQa(
  parsedQa: z.infer<typeof VisionQaSchema>,
  meta: {
    validatorModel: string;
    detectedMime: string;
    bytes: number;
    dimensions: { width: number; height: number };
    checkedAt: string;
  },
): PairValidationResult {
  const failedKeys = Object.entries(parsedQa.checks)
    .filter(([, ok]) => !ok)
    .map(([k]) => k);

  const fidelityHardFail =
    !parsedQa.checks.garmentColorMatch ||
    !parsedQa.checks.patternPreservation ||
    !parsedQa.checks.fabricTextureMatch ||
    parsedQa.colorShiftSeverity === "severe";

  let status: PairValidationResult["status"] = "passed";
  if (
    parsedQa.criticalFailure ||
    parsedQa.score < 60 ||
    !parsedQa.checks.anatomyAndLimbs ||
    !parsedQa.checks.noHallucinatedObjects ||
    fidelityHardFail
  ) {
    status = "failed";
  } else if (
    parsedQa.score < 80 ||
    failedKeys.length > 0 ||
    parsedQa.colorShiftSeverity === "noticeable"
  ) {
    status = "flagged";
  }

  return {
    status,
    score: Math.round(parsedQa.score),
    criticalFailure: parsedQa.criticalFailure || fidelityHardFail,
    colorShiftSeverity: parsedQa.colorShiftSeverity ?? "none",
    summary:
      parsedQa.summary ||
      (status === "passed"
        ? "Garment fidelity, color accuracy, and editorial contrast passed QA."
        : `Requires review (${failedKeys.join(", ") || "score below 80"}).`),
    reasons: parsedQa.reasons,
    checks: parsedQa.checks,
    validatorModel: meta.validatorModel,
    mimeType: meta.detectedMime,
    bytes: meta.bytes,
    dimensions: meta.dimensions,
    checkedAt: meta.checkedAt,
  };
}

export async function validateGeneratedCatalogImage(params: {
  provider: "gemini" | "mock";
  apiKey?: string | null;
  validatorModel?: string;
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

  if (params.provider === "mock") {
    const score = params.angle === "cover" ? 92 : 89;
    const presetName = params.backdropPreset
      ? getBackdropPresetSpec(params.backdropPreset).shortLabel
      : params.sceneStyle;
    return {
      status: "passed",
      score,
      criticalFailure: false,
      colorShiftSeverity: "none",
      summary: `Mock QA passed (${dimensions.width}×${dimensions.height} PNG, ${presetName}).`,
      reasons: [],
      checks: {
        anatomyAndLimbs: true,
        garmentColorMatch: true,
        patternPreservation: true,
        structuralDetails: true,
        fabricTextureMatch: true,
        noHallucinatedObjects: true,
        backgroundCleanliness: true,
        backgroundContrastOk: true,
      },
      validatorModel: "mock-validator",
      mimeType: detectedMime,
      bytes: params.generatedBytes.byteLength,
      dimensions,
      checkedAt,
    };
  }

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

  const model = (params.validatorModel || DEFAULT_VALIDATOR_MODEL).replace(/^models\//, "");
  const fetchImpl = params.fetchImpl ?? fetch;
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

  const qaParts: Array<Record<string, unknown>> = [
    { text: "RAW source garment photo 1 (primary):" },
    {
      inlineData: {
        mimeType: params.rawImage.mimeType,
        data: bytesToBase64(params.rawImage.bytes),
      },
    },
  ];
  (params.rawReferenceImages ?? []).slice(0, 2).forEach((ref, idx) => {
    qaParts.push({ text: `RAW source garment photo ${idx + 2} (extra angle/detail):` });
    qaParts.push({
      inlineData: {
        mimeType: ref.mimeType,
        data: bytesToBase64(ref.bytes),
      },
    });
  });
  qaParts.push(
    { text: "FINAL AI-GENERATED on-model catalog photo (evaluate against RAW photos above):" },
    {
      inlineData: {
        mimeType: detectedMime,
        data: bytesToBase64(params.generatedBytes),
      },
    },
    { text: qaPrompt },
  );

  const callQa = async (useSchema: boolean): Promise<Response> => {
    const generationConfig: Record<string, unknown> = {
      responseMimeType: "application/json",
      temperature: 0.1,
    };
    if (useSchema) {
      generationConfig.responseSchema = VISION_QA_GEMINI_RESPONSE_SCHEMA;
    }
    return fetchImpl(
      `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        signal: AbortSignal.timeout(params.timeoutMs ?? 25000),
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: qaParts }],
          generationConfig,
        }),
      },
    );
  };

  try {
    let res = await callQa(true);
    if (res.status === 400) {
      res = await callQa(false);
    }

    if (!res.ok) {
      const errText = (await res.text()).slice(0, 200);
      throw new Error(`HTTP ${res.status}: ${errText}`);
    }

    const payload = (await res.json()) as GeminiResponsePayload;
    const rawJsonText =
      payload.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text ?? "";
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

// ---------- 3. PRODUCT DETAILS DRAFT GENERATOR (NO AUDIO) ----------

export const RawGeminiDraftSchema = z.object({
  title: z.string().trim().min(2).max(200),
  subtitle: z.string().trim().max(180).nullable().optional(),
  description: z.string().trim().min(10).max(4000),
  brand: z.string().trim().max(120).nullable().optional(),
  category_slug: z.string().trim().max(120).nullable().optional(),
  suggested_new_category_name: z.string().trim().max(100).nullable().optional(),
  suggested_new_category_slug: z.string().trim().max(100).nullable().optional(),
  collection_slugs: z.array(z.string().trim().max(120)).max(6).optional().default([]),
  tags: z.array(z.string().trim().max(50)).max(20).optional().default([]),
  attributes: z.record(z.string(), z.string().max(160)).optional().default({}),
  meta_title: z.string().trim().max(180).nullable().optional(),
  meta_description: z.string().trim().max(320).nullable().optional(),
  hero_image_alt: z.string().trim().max(220).nullable().optional(),
  secondary_image_alt: z.string().trim().max(220).nullable().optional(),
  size_values: z.array(z.string().trim().min(1).max(40)).max(12).optional().default([]),
});

export interface SanitizeDraftContext {
  ticketId: string;
  fallbackTitle: string;
  fallbackDescription: string;
  garmentAttributes?: string[];
  parsedPrice: number | null;
  parsedQuantity: number | null;
  brandName?: string;
  skuPrefix?: string;
  currency?: string;
  profile: CategoryProfile;
  sizeProfile: SizeProfile;
  categories: CatalogCategoryRef[];
  collections: CatalogCollectionRef[];
  modelUsed: string | null;
}

export function sanitizeProductDraft(
  aiDraft: Partial<z.infer<typeof RawGeminiDraftSchema>> | null,
  ctx: SanitizeDraftContext,
): CatalogProductDraft {
  const defaultBrand = ctx.brandName?.trim() || "StepNStyle";
  const skuPrefix = ctx.skuPrefix?.trim() || "SNS";
  const currency = ctx.currency?.trim() || "INR";

  const cleanTitle = (aiDraft?.title || ctx.fallbackTitle || ctx.ticketId)
    .replace(/^\s*(?:shift|step)\s*(?:n|&|and)\s*style\s*[-–—:]\s*/i, "")
    .replace(/\.+$/, "")
    .trim()
    .slice(0, 180);

  const slug = slugifyText(cleanTitle);

  const basePrice =
    ctx.parsedPrice !== null && Number.isFinite(ctx.parsedPrice) && ctx.parsedPrice > 0
      ? Math.round(ctx.parsedPrice * 100) / 100
      : 0;
  const priceWarning =
    basePrice <= 0
      ? `No valid price was found in source ticket (- Price:). Enter base_price (${currency}) before publishing.`
      : null;

  const stock =
    ctx.parsedQuantity !== null &&
    Number.isFinite(ctx.parsedQuantity) &&
    ctx.parsedQuantity >= 0
      ? Math.floor(ctx.parsedQuantity)
      : 1;

  const catBySlug = new Map(ctx.categories.map((c) => [c.slug.toLowerCase(), c]));
  const aiCatSlug = aiDraft?.category_slug?.trim().toLowerCase() || null;
  const matchedCat =
    (aiCatSlug ? catBySlug.get(aiCatSlug) : undefined) ??
    (ctx.profile.defaultCategorySlug
      ? catBySlug.get(ctx.profile.defaultCategorySlug.toLowerCase())
      : undefined) ??
    null;

  let suggestedSlug: string | null = null;
  let suggestedName: string | null = null;
  if (!matchedCat) {
    if (aiDraft?.suggested_new_category_slug && aiDraft?.suggested_new_category_name) {
      suggestedSlug = slugifyText(aiDraft.suggested_new_category_slug);
      suggestedName = aiDraft.suggested_new_category_name.trim().slice(0, 100);
    } else if (ctx.profile.defaultCategorySlug) {
      suggestedSlug = ctx.profile.defaultCategorySlug;
      suggestedName = ctx.profile.displayName;
    }
  }

  const colBySlug = new Map(ctx.collections.map((c) => [c.slug.toLowerCase(), c.id]));
  const collectionIds = Array.from(
    new Set(
      (aiDraft?.collection_slugs ?? [])
        .map((s) => colBySlug.get(s.toLowerCase()))
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const tagSet = new Set<string>();
  const tags: string[] = [];
  for (const raw of aiDraft?.tags ?? []) {
    const t = raw.trim().toLowerCase().slice(0, 48);
    if (t.length >= 2 && !tagSet.has(t) && tags.length < 12) {
      tagSet.add(t);
      tags.push(t);
    }
  }
  if (tags.length === 0) {
    const autoTags = [
      matchedCat?.name,
      ctx.profile.gender !== "neutral" ? ctx.profile.gender : null,
      ctx.profile.resolvedSceneStyle === "kerala_heritage" ? "ethnic wear" : "tailored",
      ...ctx.profile.matchedKeywords,
    ];
    for (const t of autoTags) {
      const clean = t?.trim().toLowerCase();
      if (clean && clean.length >= 2 && !tagSet.has(clean)) {
        tagSet.add(clean);
        tags.push(clean);
      }
    }
  }

  const attributes: Record<string, string> = {};
  for (const [k, v] of Object.entries(aiDraft?.attributes ?? {})) {
    const cleanKey = k
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_ -]/g, "")
      .slice(0, 40);
    const cleanVal = String(v ?? "")
      .trim()
      .slice(0, 140);
    if (cleanKey && cleanVal) attributes[cleanKey] = cleanVal;
  }
  if (Object.keys(attributes).length === 0 && ctx.garmentAttributes?.length) {
    for (const line of ctx.garmentAttributes) {
      const m = line.match(/^([a-zA-Z0-9 _-]{2,28}):\s*(.+)$/);
      if (m) {
        attributes[m[1].trim().toLowerCase()] = m[2].trim().slice(0, 140);
      }
    }
  }

  const rawSizes = (aiDraft?.size_values ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length >= 1 && s.length <= 36);
  const uniqueSizes = Array.from(new Set(rawSizes));
  const finalSizes =
    uniqueSizes.length > 0 ? uniqueSizes : [ctx.sizeProfile.optionValue || "Free Size"];

  if (!attributes.size && finalSizes[0]) {
    attributes.size = finalSizes.join(", ");
  }

  const options = [{ name: "Size", values: finalSizes, position: 0 }];
  const variants = finalSizes.map((sizeVal, idx) => ({
    sku: buildDeterministicSku(ctx.ticketId, sizeVal, skuPrefix),
    option_values: { Size: sizeVal },
    price: null,
    compare_at_price: null,
    stock: idx === 0 ? stock : 0,
    low_stock_threshold: 5,
    is_active: true,
  }));

  const attrNote = ctx.garmentAttributes?.length
    ? ` Highlights include ${ctx.garmentAttributes.slice(0, 4).join(", ")}.`
    : "";
  const description = (
    aiDraft?.description ||
    ctx.fallbackDescription ||
    `${cleanTitle} curated for refined everyday and festive styling at ${defaultBrand}.${attrNote}`
  )
    .replace(/\s+\n/g, "\n")
    .trim();

  const metaTitle = (aiDraft?.meta_title || `${cleanTitle} | ${defaultBrand}`)
    .trim()
    .slice(0, 160);
  const metaDescription = (
    aiDraft?.meta_description ||
    `Shop ${cleanTitle} at ${defaultBrand}. ${description}`.slice(0, 158)
  )
    .trim()
    .slice(0, 320);

  const brandRaw = aiDraft?.brand?.trim() || null;
  const brand =
    brandRaw && !/^(none|null|n\/a|unknown|unbranded)$/i.test(brandRaw)
      ? brandRaw.slice(0, 100)
      : defaultBrand;

  return CatalogProductDraftSchema.parse({
    title: cleanTitle,
    slug,
    subtitle: aiDraft?.subtitle?.trim() || null,
    description,
    base_price: basePrice,
    compare_at_price: null,
    currency,
    brand,
    category_id: matchedCat?.id ?? null,
    suggested_category_slug: suggestedSlug,
    suggested_category_name: suggestedName,
    auto_create_category: Boolean(!matchedCat && suggestedSlug && suggestedName),
    collection_ids: collectionIds,
    tags,
    attributes,
    meta_title: metaTitle,
    meta_description: metaDescription,
    hero_image_alt:
      aiDraft?.hero_image_alt
        ?.replace(
          /\b(on\s+(?:a\s+)?hanger|folded|flat[- ]?lay|on\s+(?:the\s+)?(?:floor|counter|bed|rack))\b/gi,
          "worn on model",
        )
        .trim() || `${cleanTitle} — full-length front lookbook view`,
    secondary_image_alt:
      aiDraft?.secondary_image_alt
        ?.replace(
          /\b(on\s+(?:a\s+)?hanger|folded|flat[- ]?lay|on\s+(?:the\s+)?(?:floor|counter|bed|rack))\b/gi,
          "worn on model",
        )
        .trim() || `${cleanTitle} — closer fabric and border detail view`,
    options,
    variants,
    faqs: [],
    source_price: ctx.parsedPrice,
    source_quantity: ctx.parsedQuantity,
    price_warning: priceWarning,
    generated_by_model: ctx.modelUsed,
    generated_at: new Date().toISOString(),
  });
}

export function buildProductDraftPrompt(params: {
  brandName: string;
  currency: string;
  ticketId: string;
  title: string;
  productCategory: string;
  bodyText: string;
  garmentAttributes: string[];
  parsedPrice: number | null;
  sizeProfile: SizeProfile;
  categories: CatalogCategoryRef[];
  collections: CatalogCollectionRef[];
}): string {
  const categoryListText = params.categories
    .map((c) => `  - slug: "${c.slug}" | name: "${c.name}"`)
    .join("\n");
  const collectionListText = params.collections
    .map((c) => `  - slug: "${c.slug}" | name: "${c.name}"`)
    .join("\n");

  return [
    `You are the senior merchandising & SEO copywriter for ${params.brandName}, an Indian heritage & tailored apparel storefront.`,
    "Inspect the real product photo(s) and staff notes below and produce clean, accurate, publication-ready catalog copy.",
    "",
    "TONE & LENGTH:",
    '- Title example 1: "Tissue set saree with small check pattern" (natural, descriptive — NO trailing period, NO brand prefix, NO SKU/price inside title)',
    '- Title example 2: "Soft Cotton 3-Piece Formal Suit with Pocket Square"',
    "- Description: 2–3 crisp sentences detailing true visible color, fabric/material, weave/pattern, border/zari/lapel/collar details, included pieces, and ideal occasions.",
    "- Meta title: 50–65 characters.",
    '- Meta description: "Shop ..." editorial summary, 120–158 characters.',
    "",
    "TICKET INPUT (do NOT hallucinate brands, fabrics, or piece counts):",
    `- Ticket: ${params.ticketId}`,
    `- Subject / Title: ${params.title}`,
    `- Inferred category hint: ${params.productCategory}`,
    `- Staff description: ${params.bodyText || "(none)"}`,
    `- Extracted attributes: ${params.garmentAttributes.join("; ") || "(none)"}`,
    `- Detected size hint: ${params.sizeProfile.optionValue}`,
    `- Price (${params.currency || "INR"}): ${params.parsedPrice !== null ? params.parsedPrice : "not provided"} (handled separately — never put price in title)`,
    "",
    "AVAILABLE CATEGORIES (pick exact slug if matching; else null + suggest new):",
    categoryListText || "  (none loaded)",
    "",
    "AVAILABLE COLLECTIONS (pick exact slugs only if genuinely matching, else []):",
    collectionListText || "  (none loaded)",
    "",
    "Return ONLY ONE valid JSON object (NOT a JSON array) matching:",
    JSON.stringify({
      title: "string",
      subtitle: "short 4-8 word tagline or null",
      description: "2-3 concise catalog sentences",
      brand: `extracted brand if explicitly named else ${params.brandName}`,
      category_slug: "matching slug or null",
      suggested_new_category_name: "string or null",
      suggested_new_category_slug: "kebab-case or null",
      collection_slugs: ["optional matching collection slugs"],
      tags: ["5 to 9 lowercase discovery keywords"],
      attributes: {
        color: "primary visible color",
        fabric: "fabric/material",
        pattern: "pattern/weave",
        occasion: "festive / formal / wedding / daily wear",
        size: "detected size",
      },
      meta_title: "50-65 char SEO title",
      meta_description: "120-158 char Shop ... description",
      hero_image_alt: "alt text for on-model full-length front photo (never mention hanger/flat-lay)",
      secondary_image_alt: "alt text for on-model detail photo (never mention hanger/flat-lay)",
      size_values: ["e.g. 40, XL, Free Size, or Unstitched"],
    }),
  ].join("\n");
}

export async function generateProductDraft(params: {
  provider: "gemini" | "mock";
  apiKey?: string | null;
  validatorModel?: string;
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

  if (params.provider === "mock" || !params.apiKey?.trim()) {
    const isEthnic = params.profile.resolvedSceneStyle === "kerala_heritage";
    return sanitizeProductDraft(
      {
        title: params.title,
        subtitle: isEthnic
          ? "Timeless Heritage Editorial Edit"
          : "Tailored Contemporary Studio Edit",
        collection_slugs: isEthnic ? ["new-arrivals", "festive-edit"] : ["new-arrivals", "formal-tailoring"],
        attributes: {
          occasion: isEthnic ? "Festive & Wedding" : "Formal & Business",
          fit: params.sizeProfile.normalizedLabel,
          scene: isEthnic ? "Kerala Heritage" : "Neutral Studio",
        },
      },
      {
        ...ctx,
        modelUsed: params.provider === "mock" ? "mock-copywriter" : "deterministic-fallback",
      },
    );
  }

  const model = (params.validatorModel || DEFAULT_VALIDATOR_MODEL).replace(/^models\//, "");
  const fetchImpl = params.fetchImpl ?? fetch;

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

  const parts: Array<Record<string, unknown>> = [];
  params.rawImages.slice(0, 4).forEach((img, idx) => {
    parts.push({ text: `Product photo ${idx + 1}:` });
    parts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: bytesToBase64(img.bytes),
      },
    });
  });
  parts.push({ text: prompt });

  try {
    const res = await fetchImpl(
      `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        signal: AbortSignal.timeout(25000),
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": params.apiKey.trim(),
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.25,
          },
        }),
      },
    );
    if (!res.ok) {
      const errText = (await res.text()).slice(0, 200);
      throw new Error(`Gemini draft HTTP ${res.status}: ${errText}`);
    }
    const payload = (await res.json()) as GeminiResponsePayload;
    const rawJsonText =
      payload.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text ?? "";
    const parsed = RawGeminiDraftSchema.parse(parseModelJsonObject(rawJsonText));
    return sanitizeProductDraft(parsed, { ...ctx, modelUsed: model });
  } catch (err) {
    console.warn(
      "[ShiftStudio AI] Product draft fell back to deterministic builder:",
      err instanceof Error ? err.message : String(err),
    );
    return sanitizeProductDraft(null, { ...ctx, modelUsed: "deterministic-fallback" });
  }
}

export async function testGeminiConnection(apiKey: string, model: string): Promise<{
  ok: boolean;
  message: string;
}> {
  const cleanModel = model.replace(/^models\//, "");
  try {
    const res = await fetch(
      `${GEMINI_API_BASE}/models/${encodeURIComponent(cleanModel)}`,
      {
        method: "GET",
        signal: AbortSignal.timeout(10000),
        headers: { "x-goog-api-key": apiKey.trim() },
      },
    );
    if (!res.ok) {
      const txt = (await res.text()).slice(0, 200);
      return { ok: false, message: `Gemini API [${res.status}]: ${txt}` };
    }
    const data = (await res.json()) as { displayName?: string; name?: string };
    return {
      ok: true,
      message: `Connected to ${data.displayName || data.name || cleanModel}.`,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
