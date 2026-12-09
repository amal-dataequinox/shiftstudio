import crypto from "node:crypto";
import { z } from "zod";
import {
  AI_PROVIDER_IDS,
  AI_VISION_PROVIDER_IDS,
  BACKDROP_PRESET_IDS,
  OPENAI_IMAGE_QUALITIES,
  type AiProviderId,
  type AiVisionProviderId,
  type BackdropPresetId,
  type OpenAiImageQuality,
} from "./ai-queue/types";
import {
  decryptSecret,
  encryptSecret,
  generateInboundApiKey,
  hashApiKey,
  maskSecret,
  timingSafeEqualStr,
} from "./crypto.server";
import { mutateLocalJson, readLocalJson } from "./storage/local-db";
import { getSupabaseAdminClient, isSupabaseTableMissing } from "./supabase/server";

export const WEBHOOK_EVENTS = [
  "ticket.queued",
  "ticket.imported",
  "ticket.ready_for_review",
  "ticket.error",
  "ticket.published_live",
  "ticket.published_draft",
  "ticket.status_updated",
  "ticket.rejected",
  "batch.completed",
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];

export const API_KEY_SCOPES = [
  "ingest:write",
  "ingest:read",
  "catalog:publish",
  "ai:process",
  "webhook:deqx",
  "cron:batch",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export type SecretFieldName =
  | "geminiApiKey"
  | "openaiApiKey"
  | "deqxUserToken"
  | "deqxApiToken"
  | "s3AccessKeyId"
  | "s3SecretAccessKey"
  | "outboundWebhookSecret"
  | "cronSecret"
  | "storefrontSyncAnonKey"
  | "storefrontSyncAdminPassword"
  | "storefrontSyncServiceKey"
  | "storefrontSyncWebhookSecret";

export interface StudioConfig {
  // Brand & Queue profile
  appName: string;
  storeName: string;
  brandName: string;
  storefrontUrl: string;
  skuPrefix: string;
  dedupeMarker: string;
  defaultCurrency: string;
  autoPostDeqxNote: boolean;

  // AI provider & models
  aiProvider: AiProviderId;
  geminiImageModel: string;
  geminiImageModelPro: string;
  geminiValidatorModel: string;
  openaiImageModel: string;
  openaiImageModelPro: string;
  openaiImageQuality: OpenAiImageQuality;
  openaiVisionModel: string;
  aiVisionProvider: AiVisionProviderId;
  aiSkipValidation: boolean;
  defaultBackdropPreset: BackdropPresetId;
  aiAutoRetryOnFidelityFail: boolean;

  // Real-time DEQX Push Ingest & async worker
  ingestAutoMirrorUrls: boolean;
  ingestMaxConcurrency: number;
  ingestStaleTimeoutMinutes: number;
  ingestAutoPublishMinQaScore: number;

  // DEQX integration (non-secret)
  deqxApiBaseUrl: string;
  deqxWorkspaceId: string;
  deqxAuthHeader: string;

  // Twice-daily DEQX batch scheduler (optional fallback; paused by default in Push API mode)
  batchEnabled: boolean;
  batchTimezone: string;
  batchTimes: [string, string];
  batchMaxTicketsPerRun: number;
  batchSceneStyle: "auto" | "kerala_heritage" | "neutral_studio";
  batchSecondShotMode: "midshot_detail" | "back_view";
  batchPostDeqxNote: boolean;
  batchCustomInstructions: string;

  // Media storage (non-secret)
  s3Bucket: string;
  s3Region: string;
  s3Endpoint: string;
  cdnBaseUrl: string;
  supabaseStorageBucket: string;

  // Outbound webhooks (non-secret)
  outboundWebhookEnabled: boolean;
  outboundWebhookUrl: string;
  outboundWebhookEvents: WebhookEventType[];

  // Dedicated ShiftNStyle storefront sync (zero code changes via Supabase RLS or optional webhook)
  storefrontSyncMode:
    | "disabled"
    | "supabase_admin_auth"
    | "supabase_service_role"
    | "webhook";
  storefrontSyncSupabaseUrl: string;
  storefrontSyncAdminEmail: string;
  storefrontSyncWebhookUrl: string;
  storefrontSyncPushDrafts: boolean;
  storefrontSyncAutoCreateCategory: boolean;
  storefrontSyncDefaultCategorySlug: string;
  storefrontSyncPreserveStockOnUpdate: boolean;
}

export interface SecretStatus {
  configured: boolean;
  masked: string | null;
  source: "settings" | "env" | "none";
}

export interface PublicStudioSettings {
  config: StudioConfig;
  secrets: Record<SecretFieldName, SecretStatus>;
  updatedAt: string | null;
  encryptionKeyFromEnv: boolean;
}

export interface ResolvedStudioRuntime {
  config: StudioConfig;
  secrets: Record<SecretFieldName, string | null>;
  secretSources: Record<SecretFieldName, "settings" | "env" | "none">;
  updatedAt: string | null;
}

export interface StoredApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  isActive: boolean;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type PublicApiKeyRecord = Omit<StoredApiKeyRecord, "keyHash">;

interface PersistedSettingsDoc {
  config: Partial<StudioConfig>;
  encryptedSecrets: Partial<Record<SecretFieldName, string>>;
  updatedAt: string | null;
}

const LOCAL_SETTINGS_FILE = "studio-settings.json";
const LOCAL_API_KEYS_FILE = "api-keys.json";

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function parseEnvBatchTimes(): [string, string] {
  const raw = process.env.BATCH_SCHEDULE_TIMES?.trim();
  if (raw) {
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => TIME_RE.test(s));
    if (parts.length >= 2) return [parts[0], parts[1]];
    if (parts.length === 1) return [parts[0], "21:00"];
  }
  return ["09:00", "21:00"];
}

export function getDefaultStudioConfig(): StudioConfig {
  const rawProvider = process.env.AI_PROVIDER?.trim().toLowerCase();
  const hasGeminiEnv = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenAiEnv = Boolean(process.env.OPENAI_API_KEY?.trim());
  const defaultProvider: AiProviderId =
    rawProvider === "gemini"
      ? "gemini"
      : rawProvider === "openai"
        ? "openai"
        : rawProvider === "mock"
          ? "mock"
          : hasGeminiEnv
            ? "gemini"
            : hasOpenAiEnv
              ? "openai"
              : "mock";

  const rawOpenAiQuality = process.env.OPENAI_IMAGE_QUALITY?.trim().toLowerCase();
  const defaultOpenAiQuality: OpenAiImageQuality =
    rawOpenAiQuality === "medium" ? "medium" : "high";

  const rawVisionProvider = process.env.AI_VISION_PROVIDER?.trim().toLowerCase();
  const defaultVisionProvider: AiVisionProviderId =
    rawVisionProvider === "gemini" || rawVisionProvider === "openai"
      ? rawVisionProvider
      : "auto";

  return {
    appName: process.env.NEXT_PUBLIC_APP_NAME?.trim() || "ShiftStudio",
    storeName: process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "StepNStyle",
    brandName: process.env.STUDIO_BRAND_NAME?.trim() || "StepNStyle",
    storefrontUrl:
      process.env.NEXT_PUBLIC_STOREFRONT_URL?.trim() || "https://shiftnstyle.com",
    skuPrefix: (process.env.STUDIO_SKU_PREFIX?.trim() || "SNS")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase() || "SNS",
    dedupeMarker: process.env.STUDIO_DEDUPE_MARKER?.trim() || "[SNS-AI]",
    defaultCurrency: process.env.STUDIO_DEFAULT_CURRENCY?.trim() || "INR",
    autoPostDeqxNote: true,

    aiProvider: defaultProvider,
    geminiImageModel:
      process.env.GEMINI_IMAGE_MODEL?.trim() || "gemini-nano-banana-2.1",
    geminiImageModelPro:
      process.env.GEMINI_IMAGE_MODEL_PRO?.trim() || "gemini-3-pro-image",
    geminiValidatorModel:
      process.env.GEMINI_VALIDATOR_MODEL?.trim() || "gemini-3.5-flash",
    openaiImageModel:
      process.env.OPENAI_IMAGE_MODEL?.trim() || "gpt-image-2.6-flare",
    openaiImageModelPro:
      process.env.OPENAI_IMAGE_MODEL_PRO?.trim() || "gpt-image-2.6-sunburst",
    openaiImageQuality: defaultOpenAiQuality,
    openaiVisionModel:
      process.env.OPENAI_VISION_MODEL?.trim() || "gpt-4.1-mini",
    aiVisionProvider: defaultVisionProvider,
    aiSkipValidation:
      process.env.AI_SKIP_VALIDATION?.trim().toLowerCase() === "true",
    defaultBackdropPreset: (() => {
      const raw = process.env.AI_DEFAULT_BACKDROP_PRESET?.trim();
      return raw && (BACKDROP_PRESET_IDS as readonly string[]).includes(raw)
        ? (raw as BackdropPresetId)
        : "auto";
    })(),
    aiAutoRetryOnFidelityFail:
      process.env.AI_AUTO_RETRY_ON_FIDELITY_FAIL?.trim().toLowerCase() !== "false",

    ingestAutoMirrorUrls:
      process.env.INGEST_AUTO_MIRROR_URLS?.trim().toLowerCase() !== "false",
    ingestMaxConcurrency: Math.max(
      1,
      Math.min(6, Number(process.env.INGEST_MAX_CONCURRENCY || "2") || 2),
    ),
    ingestStaleTimeoutMinutes: Math.max(
      2,
      Math.min(60, Number(process.env.INGEST_STALE_TIMEOUT_MINUTES || "5") || 5),
    ),
    ingestAutoPublishMinQaScore: Math.max(
      50,
      Math.min(100, Number(process.env.INGEST_AUTO_PUBLISH_MIN_QA || "80") || 80),
    ),

    deqxApiBaseUrl: (
      process.env.DEQX_API_BASE_URL?.trim() || "https://api.avyaa.deqx.in/api/v1"
    ).replace(/\/+$/, ""),
    deqxWorkspaceId: process.env.DEQX_WORKSPACE_ID?.trim() || "",
    deqxAuthHeader: process.env.DEQX_AUTH_HEADER?.trim() || "x-api-key",

    batchEnabled:
      process.env.BATCH_ENABLED?.trim().toLowerCase() === "true",
    batchTimezone: process.env.BATCH_TIMEZONE?.trim() || "Asia/Kolkata",
    batchTimes: parseEnvBatchTimes(),
    batchMaxTicketsPerRun: Math.max(
      1,
      Math.min(50, Number(process.env.BATCH_MAX_TICKETS_PER_RUN || "10") || 10),
    ),
    batchSceneStyle: "auto",
    batchSecondShotMode: "midshot_detail",
    batchPostDeqxNote: true,
    batchCustomInstructions: "",

    s3Bucket: process.env.S3_BUCKET?.trim() || "",
    s3Region: process.env.S3_REGION?.trim() || "ap-south-1",
    s3Endpoint: process.env.S3_ENDPOINT?.trim() || "",
    cdnBaseUrl: (
      process.env.CDN_BASE_URL?.trim() ||
      process.env.NEXT_PUBLIC_CDN_BASE_URL?.trim() ||
      ""
    ).replace(/\/+$/, ""),
    supabaseStorageBucket:
      process.env.AI_QUEUE_STORAGE_BUCKET?.trim() || "ai-queue-media",

    outboundWebhookEnabled: false,
    outboundWebhookUrl: "",
    outboundWebhookEvents: [
      "ticket.ready_for_review",
      "ticket.error",
      "ticket.published_live",
    ],

    storefrontSyncMode: (() => {
      const raw = process.env.SHIFTNSTYLE_SYNC_MODE?.trim().toLowerCase();
      if (
        raw === "supabase_admin_auth" ||
        raw === "supabase_service_role" ||
        raw === "webhook"
      ) {
        return raw;
      }
      return "disabled";
    })(),
    storefrontSyncSupabaseUrl: (
      process.env.SHIFTNSTYLE_SUPABASE_URL?.trim() || ""
    ).replace(/\/+$/, ""),
    storefrontSyncAdminEmail: process.env.SHIFTNSTYLE_ADMIN_EMAIL?.trim() || "",
    storefrontSyncWebhookUrl: process.env.SHIFTNSTYLE_WEBHOOK_URL?.trim() || "",
    storefrontSyncPushDrafts:
      process.env.SHIFTNSTYLE_PUSH_DRAFTS?.trim().toLowerCase() !== "false",
    storefrontSyncAutoCreateCategory:
      process.env.SHIFTNSTYLE_AUTO_CREATE_CATEGORY?.trim().toLowerCase() !== "false",
    storefrontSyncDefaultCategorySlug:
      process.env.SHIFTNSTYLE_DEFAULT_CATEGORY_SLUG?.trim() || "fancy-saree",
    storefrontSyncPreserveStockOnUpdate:
      process.env.SHIFTNSTYLE_PRESERVE_STOCK_ON_UPDATE?.trim().toLowerCase() !== "false",
  };
}

const ENV_SECRET_MAP: Record<SecretFieldName, string> = {
  geminiApiKey: "GEMINI_API_KEY",
  openaiApiKey: "OPENAI_API_KEY",
  deqxUserToken: "DEQX_USER_TOKEN",
  deqxApiToken: "DEQX_API_TOKEN",
  s3AccessKeyId: "S3_ACCESS_KEY_ID",
  s3SecretAccessKey: "S3_SECRET_ACCESS_KEY",
  outboundWebhookSecret: "OUTBOUND_WEBHOOK_SECRET",
  cronSecret: "CRON_SECRET",
  storefrontSyncAnonKey: "SHIFTNSTYLE_SUPABASE_ANON_KEY",
  storefrontSyncAdminPassword: "SHIFTNSTYLE_ADMIN_PASSWORD",
  storefrontSyncServiceKey: "SHIFTNSTYLE_SUPABASE_SERVICE_ROLE_KEY",
  storefrontSyncWebhookSecret: "SHIFTNSTYLE_WEBHOOK_SECRET",
};

const ALL_SECRET_FIELDS = Object.keys(ENV_SECRET_MAP) as SecretFieldName[];

export const UpdateStudioSettingsSchema = z.object({
  config: z
    .object({
      appName: z.string().trim().min(1).max(60).optional(),
      storeName: z.string().trim().min(1).max(80).optional(),
      brandName: z.string().trim().min(1).max(100).optional(),
      storefrontUrl: z.string().trim().max(300).optional(),
      skuPrefix: z
        .string()
        .trim()
        .min(1)
        .max(10)
        .regex(/^[A-Za-z0-9]+$/)
        .optional(),
      dedupeMarker: z.string().trim().min(2).max(24).optional(),
      defaultCurrency: z.string().trim().min(3).max(6).optional(),
      autoPostDeqxNote: z.boolean().optional(),

      aiProvider: z.enum(AI_PROVIDER_IDS).optional(),
      geminiImageModel: z.string().trim().min(2).max(120).optional(),
      geminiImageModelPro: z.string().trim().min(2).max(120).optional(),
      geminiValidatorModel: z.string().trim().min(2).max(120).optional(),
      openaiImageModel: z.string().trim().min(2).max(120).optional(),
      openaiImageModelPro: z.string().trim().min(2).max(120).optional(),
      openaiImageQuality: z.enum(OPENAI_IMAGE_QUALITIES).optional(),
      openaiVisionModel: z.string().trim().min(2).max(120).optional(),
      aiVisionProvider: z.enum(AI_VISION_PROVIDER_IDS).optional(),
      aiSkipValidation: z.boolean().optional(),
      defaultBackdropPreset: z.enum(BACKDROP_PRESET_IDS).optional(),
      aiAutoRetryOnFidelityFail: z.boolean().optional(),

      ingestAutoMirrorUrls: z.boolean().optional(),
      ingestMaxConcurrency: z.number().int().min(1).max(6).optional(),
      ingestStaleTimeoutMinutes: z.number().int().min(2).max(60).optional(),
      ingestAutoPublishMinQaScore: z.number().int().min(50).max(100).optional(),

      deqxApiBaseUrl: z.string().trim().max(300).optional(),
      deqxWorkspaceId: z.string().trim().max(120).optional(),
      deqxAuthHeader: z.string().trim().min(1).max(60).optional(),

      batchEnabled: z.boolean().optional(),
      batchTimezone: z.string().trim().min(2).max(64).optional(),
      batchTimes: z
        .tuple([z.string().regex(TIME_RE), z.string().regex(TIME_RE)])
        .optional(),
      batchMaxTicketsPerRun: z.number().int().min(1).max(50).optional(),
      batchSceneStyle: z
        .enum(["auto", "kerala_heritage", "neutral_studio"])
        .optional(),
      batchSecondShotMode: z.enum(["midshot_detail", "back_view"]).optional(),
      batchPostDeqxNote: z.boolean().optional(),
      batchCustomInstructions: z.string().max(1000).optional(),

      s3Bucket: z.string().trim().max(160).optional(),
      s3Region: z.string().trim().max(60).optional(),
      s3Endpoint: z.string().trim().max(300).optional(),
      cdnBaseUrl: z.string().trim().max(300).optional(),
      supabaseStorageBucket: z.string().trim().max(120).optional(),

      outboundWebhookEnabled: z.boolean().optional(),
      outboundWebhookUrl: z.string().trim().max(500).optional(),
      outboundWebhookEvents: z.array(z.enum(WEBHOOK_EVENTS)).max(12).optional(),

      storefrontSyncMode: z
        .enum([
          "disabled",
          "supabase_admin_auth",
          "supabase_service_role",
          "webhook",
        ])
        .optional(),
      storefrontSyncSupabaseUrl: z.string().trim().max(300).optional(),
      storefrontSyncAdminEmail: z.string().trim().max(200).optional(),
      storefrontSyncWebhookUrl: z.string().trim().max(500).optional(),
      storefrontSyncPushDrafts: z.boolean().optional(),
      storefrontSyncAutoCreateCategory: z.boolean().optional(),
      storefrontSyncDefaultCategorySlug: z.string().trim().max(140).optional(),
      storefrontSyncPreserveStockOnUpdate: z.boolean().optional(),
    })
    .optional(),
  /**
   * For each secret:
   *  - omit or `undefined`: leave unchanged
   *  - `null` or `""`: clear stored secret (falls back to env var if set)
   *  - non-empty string: encrypt and persist
   */
  secrets: z
    .record(z.enum(ALL_SECRET_FIELDS as [SecretFieldName, ...SecretFieldName[]]), z.string().max(4000).nullable())
    .optional(),
});

async function loadPersistedSettings(): Promise<PersistedSettingsDoc> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("studio_settings")
      .select("config, encrypted_secrets, updated_at")
      .eq("id", true)
      .maybeSingle();

    if (!error && data) {
      return {
        config: (data.config as Partial<StudioConfig>) ?? {},
        encryptedSecrets:
          (data.encrypted_secrets as Partial<Record<SecretFieldName, string>>) ?? {},
        updatedAt: data.updated_at ? String(data.updated_at) : null,
      };
    }
    if (error && !isSupabaseTableMissing(error, "studio_settings")) {
      console.warn("[ShiftStudio settings] Supabase read error:", error.message);
    }
    if (error && !isSupabaseTableMissing(error, "studio_settings")) {
      return { config: {}, encryptedSecrets: {}, updatedAt: null };
    }
    if (!error && !data) {
      return { config: {}, encryptedSecrets: {}, updatedAt: null };
    }
  }

  return readLocalJson<PersistedSettingsDoc>(LOCAL_SETTINGS_FILE, () => ({
    config: {},
    encryptedSecrets: {},
    updatedAt: null,
  }));
}

export async function getResolvedStudioRuntime(): Promise<ResolvedStudioRuntime> {
  const defaults = getDefaultStudioConfig();
  const persisted = await loadPersistedSettings();

  const mergedConfig: StudioConfig = {
    ...defaults,
    ...persisted.config,
    skuPrefix: (persisted.config.skuPrefix || defaults.skuPrefix).toUpperCase(),
    deqxApiBaseUrl: (
      persisted.config.deqxApiBaseUrl || defaults.deqxApiBaseUrl
    ).replace(/\/+$/, ""),
    cdnBaseUrl: (persisted.config.cdnBaseUrl ?? defaults.cdnBaseUrl).replace(
      /\/+$/,
      "",
    ),
    storefrontUrl: (
      persisted.config.storefrontUrl ?? defaults.storefrontUrl
    ).replace(/\/+$/, ""),
    batchTimes:
      Array.isArray(persisted.config.batchTimes) &&
      persisted.config.batchTimes.length === 2
        ? [persisted.config.batchTimes[0], persisted.config.batchTimes[1]]
        : defaults.batchTimes,
    outboundWebhookEvents: Array.isArray(persisted.config.outboundWebhookEvents)
      ? persisted.config.outboundWebhookEvents
      : defaults.outboundWebhookEvents,
  };

  const secrets = {} as Record<SecretFieldName, string | null>;
  const secretSources = {} as Record<SecretFieldName, "settings" | "env" | "none">;

  for (const field of ALL_SECRET_FIELDS) {
    const storedEnc = persisted.encryptedSecrets[field];
    const decrypted = decryptSecret(storedEnc);
    if (decrypted && decrypted.trim()) {
      secrets[field] = decrypted.trim();
      secretSources[field] = "settings";
      continue;
    }
    const envVal = process.env[ENV_SECRET_MAP[field]]?.trim();
    if (envVal) {
      secrets[field] = envVal;
      secretSources[field] = "env";
      continue;
    }
    secrets[field] = null;
    secretSources[field] = "none";
  }

  return {
    config: mergedConfig,
    secrets,
    secretSources,
    updatedAt: persisted.updatedAt,
  };
}

export async function getPublicStudioSettings(): Promise<PublicStudioSettings> {
  const runtime = await getResolvedStudioRuntime();
  const secrets = {} as Record<SecretFieldName, SecretStatus>;
  for (const field of ALL_SECRET_FIELDS) {
    const val = runtime.secrets[field];
    secrets[field] = {
      configured: Boolean(val),
      masked: maskSecret(val),
      source: runtime.secretSources[field],
    };
  }
  return {
    config: runtime.config,
    secrets,
    updatedAt: runtime.updatedAt,
    encryptionKeyFromEnv: Boolean(process.env.SETTINGS_ENCRYPTION_KEY?.trim()),
  };
}

export async function saveStudioSettings(
  input: z.infer<typeof UpdateStudioSettingsSchema>,
  userId?: string | null,
): Promise<PublicStudioSettings> {
  const parsed = UpdateStudioSettingsSchema.parse(input);
  const current = await loadPersistedSettings();
  const nowIso = new Date().toISOString();

  const nextConfig: Partial<StudioConfig> = {
    ...current.config,
    ...(parsed.config ?? {}),
  };
  if (nextConfig.skuPrefix) {
    nextConfig.skuPrefix = nextConfig.skuPrefix.toUpperCase();
  }

  const nextEncrypted: Partial<Record<SecretFieldName, string>> = {
    ...current.encryptedSecrets,
  };

  if (parsed.secrets) {
    for (const [key, value] of Object.entries(parsed.secrets)) {
      const field = key as SecretFieldName;
      if (value === null || value.trim() === "") {
        delete nextEncrypted[field];
      } else {
        nextEncrypted[field] = encryptSecret(value.trim());
      }
    }
  }

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin.from("studio_settings").upsert(
      {
        id: true,
        config: nextConfig,
        encrypted_secrets: nextEncrypted,
        updated_by:
          userId && userId !== "00000000-0000-0000-0000-000000000000"
            ? userId
            : null,
        updated_at: nowIso,
      },
      { onConflict: "id" },
    );
    if (error) {
      throw new Error(`Failed saving studio settings: ${error.message}`);
    }
  } else {
    await mutateLocalJson<PersistedSettingsDoc, void>(
      LOCAL_SETTINGS_FILE,
      () => ({ config: {}, encryptedSecrets: {}, updatedAt: null }),
      () => ({
        next: {
          config: nextConfig,
          encryptedSecrets: nextEncrypted,
          updatedAt: nowIso,
        },
        result: undefined,
      }),
    );
  }

  return getPublicStudioSettings();
}

// ---------- INBOUND API KEYS (WEBHOOK / AUTOMATION ACCESS) ----------

function toPublicApiKey(row: StoredApiKeyRecord): PublicApiKeyRecord {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: row.scopes,
    isActive: row.isActive,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export async function listInboundApiKeys(): Promise<{
  keys: PublicApiKeyRecord[];
  envFallbackConfigured: boolean;
}> {
  const envFallbackConfigured = Boolean(
    process.env.AI_INGESTION_API_KEY?.trim(),
  );
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("api_keys")
      .select(
        "id, name, key_prefix, scopes, is_active, last_used_at, revoked_at, created_at",
      )
      .order("created_at", { ascending: false });

    if (error && !isSupabaseTableMissing(error, "api_keys")) {
      throw new Error(`Failed loading API keys: ${error.message}`);
    }
    if (!error) {
      return {
        keys: (data ?? []).map((r: any) => ({
          id: String(r.id),
          name: String(r.name),
          keyPrefix: String(r.key_prefix),
          scopes: Array.isArray(r.scopes) ? r.scopes : [],
          isActive: Boolean(r.is_active),
          lastUsedAt: r.last_used_at ?? null,
          revokedAt: r.revoked_at ?? null,
          createdAt: String(r.created_at),
        })),
        envFallbackConfigured,
      };
    }
  }

  const stored = await readLocalJson<StoredApiKeyRecord[]>(
    LOCAL_API_KEYS_FILE,
    () => [],
  );
  return {
    keys: stored
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(toPublicApiKey),
    envFallbackConfigured,
  };
}

export async function createInboundApiKey(params: {
  name: string;
  scopes?: string[];
  createdBy?: string | null;
}): Promise<{ record: PublicApiKeyRecord; rawKey: string }> {
  const cleanName = params.name.trim().slice(0, 80);
  if (!cleanName) throw new Error("API key label is required.");
  const scopes =
    params.scopes && params.scopes.length > 0
      ? params.scopes
      : ["ai:process", "webhook:deqx", "cron:batch"];
  const { rawKey, keyPrefix, keyHash } = generateInboundApiKey();
  const nowIso = new Date().toISOString();

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("api_keys")
      .insert({
        name: cleanName,
        key_prefix: keyPrefix,
        key_hash: keyHash,
        scopes,
        is_active: true,
        created_by:
          params.createdBy &&
          params.createdBy !== "00000000-0000-0000-0000-000000000000"
            ? params.createdBy
            : null,
      })
      .select(
        "id, name, key_prefix, scopes, is_active, last_used_at, revoked_at, created_at",
      )
      .single();
    if (error) throw new Error(`Failed creating API key: ${error.message}`);
    return {
      rawKey,
      record: {
        id: String(data.id),
        name: String(data.name),
        keyPrefix: String(data.key_prefix),
        scopes: Array.isArray(data.scopes) ? data.scopes : scopes,
        isActive: Boolean(data.is_active),
        lastUsedAt: data.last_used_at ?? null,
        revokedAt: data.revoked_at ?? null,
        createdAt: String(data.created_at),
      },
    };
  }

  const rec: StoredApiKeyRecord = {
    id: crypto.randomUUID(),
    name: cleanName,
    keyPrefix,
    keyHash,
    scopes,
    isActive: true,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: nowIso,
  };

  await mutateLocalJson<StoredApiKeyRecord[], void>(
    LOCAL_API_KEYS_FILE,
    () => [],
    (list) => ({ next: [rec, ...list], result: undefined }),
  );

  return { rawKey, record: toPublicApiKey(rec) };
}

export async function revokeInboundApiKey(id: string): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin
      .from("api_keys")
      .update({ is_active: false, revoked_at: nowIso })
      .eq("id", id);
    if (error) throw new Error(`Failed revoking API key: ${error.message}`);
    return true;
  }

  return mutateLocalJson<StoredApiKeyRecord[], boolean>(
    LOCAL_API_KEYS_FILE,
    () => [],
    (list) => {
      let found = false;
      const next = list.map((k) => {
        if (k.id === id) {
          found = true;
          return { ...k, isActive: false, revokedAt: nowIso };
        }
        return k;
      });
      return { next, result: found };
    },
  );
}

export async function deleteInboundApiKey(id: string): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin.from("api_keys").delete().eq("id", id);
    if (error) throw new Error(`Failed deleting API key: ${error.message}`);
    return true;
  }

  return mutateLocalJson<StoredApiKeyRecord[], boolean>(
    LOCAL_API_KEYS_FILE,
    () => [],
    (list) => {
      const next = list.filter((k) => k.id !== id);
      return { next, result: next.length !== list.length };
    },
  );
}

export function apiKeyHasScope(scopes: string[], requiredScope?: string): boolean {
  if (!requiredScope) return true;
  if (scopes.includes("*") || scopes.includes(requiredScope)) return true;
  // Backward compatibility: legacy `ai:process` keys may call read/write ingest endpoints,
  // while `catalog:publish` ALWAYS requires an explicit `catalog:publish` (or `*`) scope.
  if (
    (requiredScope === "ingest:write" || requiredScope === "ingest:read") &&
    scopes.includes("ai:process")
  ) {
    return true;
  }
  return false;
}

export async function verifyInboundApiKey(
  rawToken: string | null | undefined,
  requiredScope?: string,
): Promise<{
  valid: boolean;
  authenticated?: boolean;
  source: "env" | "db" | "cron" | null;
  keyId?: string;
  scopes?: string[];
}> {
  const token = rawToken?.trim();
  if (!token) return { valid: false, authenticated: false, source: null };

  const envKey = process.env.AI_INGESTION_API_KEY?.trim();
  if (envKey && timingSafeEqualStr(token, envKey)) {
    return { valid: true, authenticated: true, source: "env", scopes: ["*"] };
  }

  if (requiredScope === "cron:batch") {
    const runtime = await getResolvedStudioRuntime();
    const cronSecret = runtime.secrets.cronSecret;
    if (cronSecret && timingSafeEqualStr(token, cronSecret)) {
      return { valid: true, authenticated: true, source: "cron", scopes: ["cron:batch"] };
    }
  }

  const candidateHash = hashApiKey(token);
  const nowIso = new Date().toISOString();
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("api_keys")
      .select("id, scopes, is_active")
      .eq("key_hash", candidateHash)
      .eq("is_active", true)
      .maybeSingle();

    if (!error && data?.id) {
      const scopes = Array.isArray(data.scopes) ? (data.scopes as string[]) : [];
      if (apiKeyHasScope(scopes, requiredScope)) {
        void admin
          .from("api_keys")
          .update({ last_used_at: nowIso })
          .eq("id", data.id);
        return {
          valid: true,
          authenticated: true,
          source: "db",
          keyId: String(data.id),
          scopes,
        };
      }
      return {
        valid: false,
        authenticated: true,
        source: "db",
        keyId: String(data.id),
        scopes,
      };
    }
    return { valid: false, authenticated: false, source: null };
  }

  const stored = await readLocalJson<StoredApiKeyRecord[]>(
    LOCAL_API_KEYS_FILE,
    () => [],
  );
  const match = stored.find((k) => k.isActive && timingSafeEqualStr(k.keyHash, candidateHash));
  if (!match) return { valid: false, authenticated: false, source: null };
  if (!apiKeyHasScope(match.scopes, requiredScope)) {
    return {
      valid: false,
      authenticated: true,
      source: "db",
      keyId: match.id,
      scopes: match.scopes,
    };
  }
  await mutateLocalJson<StoredApiKeyRecord[], void>(
    LOCAL_API_KEYS_FILE,
    () => [],
    (list) => ({
      next: list.map((k) => (k.id === match.id ? { ...k, lastUsedAt: nowIso } : k)),
      result: undefined,
    }),
  ).catch(() => undefined);
  return {
    valid: true,
    authenticated: true,
    source: "db",
    keyId: match.id,
    scopes: match.scopes,
  };
}

