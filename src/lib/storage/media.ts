import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  MAX_IMAGE_BYTES,
  detectImageMimeFromBytes,
  extensionForMime,
  fetchSafeImageSource,
  formatUnsupportedImageMessage,
  getLocalMediaRoot,
  normalizeImageMime,
} from "@/lib/ai-queue/image-inspect.server";
import { ProviderRequestError } from "@/lib/ai-queue/retry.server";
import { isInternalMediaRef, isManagedStorageKey } from "@/lib/ai-queue/url-safety.server";
import { signInternalToken } from "@/lib/crypto.server";
import {
  getResolvedStudioRuntime,
  type ResolvedStudioRuntime,
} from "@/lib/settings.server";
import { detectDbBackend, getSupabaseAdminClient } from "@/lib/supabase/server";

export type MediaBackendKind = "s3" | "supabase-storage" | "local-disk";

export interface StoredMediaResult {
  backend: MediaBackendKind;
  storageKey: string;
  /**
   * Value stored in `pending_products` / `products`:
   *  - `s3`: relative key (`ai-queue/...` or `products/...`) if `cdnBaseUrl` is set, else full S3 URL.
   *  - `supabase-storage`: full public HTTPS URL.
   *  - `local-disk`: `/api/media/<objectKey>`.
   */
  storedRef: string;
  /** Ref/URL readable by `fetchSafeImageSource()`. */
  fetchableUrl: string;
}

export function detectActiveMediaBackend(
  runtime: ResolvedStudioRuntime,
): MediaBackendKind {
  if (
    runtime.config.s3Bucket &&
    runtime.config.s3Region &&
    runtime.secrets.s3AccessKeyId &&
    runtime.secrets.s3SecretAccessKey
  ) {
    return "s3";
  }
  if (detectDbBackend() === "supabase" && getSupabaseAdminClient()) {
    return "supabase-storage";
  }
  return "local-disk";
}

function sanitizeSegment(raw: string): string {
  return (
    raw
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/\.{2,}/g, "_")
      .replace(/^_+|_+$/g, "") || "item"
  );
}

export function resolveFetchableMediaRef(
  ref: string,
  runtime: ResolvedStudioRuntime,
): string {
  const clean = ref.trim();
  if (/^https?:\/\//i.test(clean) || clean.startsWith("/api/media/")) {
    return clean;
  }
  const cdn = runtime.config.cdnBaseUrl.replace(/\/+$/, "");
  if (cdn) {
    return `${cdn}/${clean.replace(/^\/+/, "")}`;
  }
  if (runtime.config.s3Bucket && runtime.config.s3Region) {
    if (runtime.config.s3Endpoint) {
      return `${runtime.config.s3Endpoint.replace(/\/+$/, "")}/${runtime.config.s3Bucket}/${clean.replace(/^\/+/, "")}`;
    }
    return `https://${runtime.config.s3Bucket}.s3.${runtime.config.s3Region}.amazonaws.com/${clean.replace(/^\/+/, "")}`;
  }
  return `/api/media/${clean.replace(/^\/+/, "")}`;
}

async function uploadToS3(
  runtime: ResolvedStudioRuntime,
  objectKey: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<StoredMediaResult> {
  const bucket = runtime.config.s3Bucket;
  const region = runtime.config.s3Region;
  const endpoint = runtime.config.s3Endpoint || undefined;

  const client = new S3Client({
    region,
    credentials: {
      accessKeyId: runtime.secrets.s3AccessKeyId!,
      secretAccessKey: runtime.secrets.s3SecretAccessKey!,
    },
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  });

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Body: Buffer.from(bytes),
      ContentType: mimeType,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );

  const fetchableUrl = resolveFetchableMediaRef(objectKey, runtime);
  const storedRef = runtime.config.cdnBaseUrl ? objectKey : fetchableUrl;

  return {
    backend: "s3",
    storageKey: objectKey,
    storedRef,
    fetchableUrl,
  };
}

async function uploadToSupabaseBucket(
  runtime: ResolvedStudioRuntime,
  objectKey: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<StoredMediaResult> {
  const admin = getSupabaseAdminClient();
  if (!admin) {
    throw new Error("Supabase Storage requires SUPABASE_SERVICE_ROLE_KEY.");
  }
  const bucket = runtime.config.supabaseStorageBucket || "ai-queue-media";
  const { error } = await admin.storage.from(bucket).upload(objectKey, bytes, {
    contentType: mimeType,
    cacheControl: "31536000",
    upsert: true,
  });
  if (error) {
    throw new Error(
      `Supabase storage upload failed on bucket "${bucket}": ${error.message}`,
    );
  }
  const { data } = admin.storage.from(bucket).getPublicUrl(objectKey);
  const publicUrl = data?.publicUrl;
  if (!publicUrl) {
    throw new Error(`Could not obtain public URL from bucket "${bucket}".`);
  }
  return {
    backend: "supabase-storage",
    storageKey: objectKey,
    storedRef: publicUrl,
    fetchableUrl: publicUrl,
  };
}

async function uploadToLocalDisk(
  objectKey: string,
  bytes: Uint8Array,
): Promise<StoredMediaResult> {
  const root = path.resolve(getLocalMediaRoot());
  const fullPath = path.resolve(root, objectKey);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error("Invalid storage object key.");
  }
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, bytes);
  const publicPath = `/api/media/${objectKey}`;
  return {
    backend: "local-disk",
    storageKey: objectKey,
    storedRef: publicPath,
    fetchableUrl: publicPath,
  };
}

export async function saveMediaBytes(params: {
  folder: "ai-queue" | "uploads" | "products";
  groupId: string;
  slotLabel: string;
  bytes: Uint8Array;
  mimeType: string;
  runtime?: ResolvedStudioRuntime;
}): Promise<StoredMediaResult> {
  const runtime = params.runtime ?? (await getResolvedStudioRuntime());
  const safeGroup = sanitizeSegment(params.groupId);
  const safeSlot = sanitizeSegment(params.slotLabel);
  const ext = extensionForMime(params.mimeType);
  const objectKey =
    params.folder === "products"
      ? `products/${Date.now()}-${safeGroup}-${safeSlot}.${ext}`
      : `${params.folder}/${safeGroup}/${safeSlot}-${Date.now()}.${ext}`;

  const backend = detectActiveMediaBackend(runtime);
  if (backend === "s3") {
    return uploadToS3(runtime, objectKey, params.bytes, params.mimeType);
  }
  if (backend === "supabase-storage") {
    return uploadToSupabaseBucket(runtime, objectKey, params.bytes, params.mimeType);
  }
  return uploadToLocalDisk(objectKey, params.bytes);
}

/**
 * Promotes an approved AI or raw image into the `products/` folder matching
 * shiftnstyle's convention (`products/<timestamp>-<ticket>-shot<N>.<ext>`).
 * In remote Supabase mode, rejects `/api/media/` or localhost URLs unless promoted to S3/Supabase.
 */
export async function promoteImageForCatalog(params: {
  ticketId: string;
  slotIndex: number;
  sourceRef: string;
  runtime?: ResolvedStudioRuntime;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const runtime = params.runtime ?? (await getResolvedStudioRuntime());
  const clean = params.sourceRef.trim();
  if (!clean) {
    throw new Error(`Image slot ${params.slotIndex + 1} has an empty URL.`);
  }
  if (/^data:/i.test(clean)) {
    throw new Error("Cannot publish inline data: URLs to the catalog.");
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)/i.test(clean)) {
    throw new Error(`Cannot publish localhost URL ("${clean.slice(0, 60)}").`);
  }

  // Already promoted under `products/`
  if (/^products\/[A-Za-z0-9._/-]+$/i.test(clean)) {
    return clean;
  }

  const fetchRef = resolveFetchableMediaRef(clean, runtime);
  const loaded = await fetchSafeImageSource(
    fetchRef,
    AbortSignal.timeout(25000),
    params.fetchImpl,
  );

  const stored = await saveMediaBytes({
    folder: "products",
    groupId: params.ticketId,
    slotLabel: `shot${params.slotIndex + 1}`,
    bytes: loaded.bytes,
    mimeType: loaded.mimeType,
    runtime,
  });

  if (detectDbBackend() === "supabase" && stored.backend === "local-disk") {
    throw new Error(
      "Configure AWS S3/R2 or Supabase Storage bucket before publishing to a remote Supabase database.",
    );
  }

  return stored.storedRef;
}

export interface PresignedUploadTarget {
  slot: number;
  backend: MediaBackendKind;
  method: "PUT";
  uploadUrl: string;
  storageKey: string;
  storedRef: string;
  fetchableUrl: string;
  contentType: string;
  headers: Record<string, string>;
  expiresInSeconds: number;
}

export interface LocalUploadTokenPayload extends Record<string, unknown> {
  kind: "local_upload";
  storageKey: string;
  contentType: string;
  maxBytes: number;
}

/**
 * Generates a short-lived direct `PUT` upload target across S3/R2, Supabase Storage, or local disk
 * so DEQX (or its client uploader) can push raw garment images without hitting Vercel's 4.5 MB body limit.
 */
export async function createPresignedUploadTarget(params: {
  sessionId: string;
  slot: number;
  contentType: string;
  fileName?: string;
  origin: string;
  expiresInSeconds?: number;
  runtime?: ResolvedStudioRuntime;
}): Promise<PresignedUploadTarget> {
  const runtime = params.runtime ?? (await getResolvedStudioRuntime());
  const normalizedMime = normalizeImageMime(params.contentType);
  if (!normalizedMime) {
    throw new ProviderRequestError(
      formatUnsupportedImageMessage(new Uint8Array(0), params.fileName, params.contentType),
      { statusCode: 415, retryable: false },
    );
  }

  const expiresInSeconds = Math.min(1800, Math.max(60, params.expiresInSeconds ?? 600));
  const safeSession = sanitizeSegment(params.sessionId);
  const rand = crypto.randomBytes(3).toString("hex");
  const ext = extensionForMime(normalizedMime);
  const storageKey = `uploads/ingest-${safeSession}/raw${params.slot}-${Date.now()}-${rand}.${ext}`;
  const backend = detectActiveMediaBackend(runtime);

  if (backend === "s3") {
    const bucket = runtime.config.s3Bucket;
    const region = runtime.config.s3Region;
    const endpoint = runtime.config.s3Endpoint || undefined;
    const client = new S3Client({
      region,
      credentials: {
        accessKeyId: runtime.secrets.s3AccessKeyId!,
        secretAccessKey: runtime.secrets.s3SecretAccessKey!,
      },
      ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    });
    const cmd = new PutObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      ContentType: normalizedMime,
      CacheControl: "public, max-age=31536000, immutable",
    });
    const uploadUrl = await getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
    const fetchableUrl = resolveFetchableMediaRef(storageKey, runtime);
    const storedRef = runtime.config.cdnBaseUrl ? storageKey : fetchableUrl;
    return {
      slot: params.slot,
      backend: "s3",
      method: "PUT",
      uploadUrl,
      storageKey,
      storedRef,
      fetchableUrl,
      contentType: normalizedMime,
      headers: { "Content-Type": normalizedMime },
      expiresInSeconds,
    };
  }

  if (backend === "supabase-storage") {
    const admin = getSupabaseAdminClient();
    if (!admin) {
      throw new Error("Supabase Storage requires SUPABASE_SERVICE_ROLE_KEY.");
    }
    const bucket = runtime.config.supabaseStorageBucket || "ai-queue-media";
    const { data, error } = await admin.storage
      .from(bucket)
      .createSignedUploadUrl(storageKey);
    if (error || !data?.signedUrl) {
      throw new Error(
        `Failed creating Supabase signed upload URL on "${bucket}": ${error?.message ?? "unknown error"}`,
      );
    }
    const { data: pub } = admin.storage.from(bucket).getPublicUrl(storageKey);
    const publicUrl = pub?.publicUrl || storageKey;
    return {
      slot: params.slot,
      backend: "supabase-storage",
      method: "PUT",
      uploadUrl: data.signedUrl,
      storageKey,
      storedRef: publicUrl,
      fetchableUrl: publicUrl,
      contentType: normalizedMime,
      headers: {
        "Content-Type": normalizedMime,
        "x-upsert": "true",
      },
      expiresInSeconds,
    };
  }

  // Local disk fallback: HMAC-signed PUT endpoint matching Mode A 3-call contract on localhost / VPS
  const token = signInternalToken<LocalUploadTokenPayload>(
    {
      kind: "local_upload",
      storageKey,
      contentType: normalizedMime,
      maxBytes: MAX_IMAGE_BYTES,
    },
    expiresInSeconds,
  );
  const cleanOrigin = params.origin.replace(/\/+$/, "");
  const publicPath = `/api/media/${storageKey}`;
  return {
    slot: params.slot,
    backend: "local-disk",
    method: "PUT",
    uploadUrl: `${cleanOrigin}/api/v1/ingest/upload?token=${encodeURIComponent(token)}`,
    storageKey,
    storedRef: publicPath,
    fetchableUrl: publicPath,
    contentType: normalizedMime,
    headers: { "Content-Type": normalizedMime },
    expiresInSeconds,
  };
}

/**
 * Writes raw image bytes to a pre-validated local-disk object key under `uploads/`.
 */
export async function saveLocalUploadAtExactKey(
  storageKey: string,
  bytes: Uint8Array,
): Promise<StoredMediaResult> {
  if (!isManagedStorageKey(storageKey) || !storageKey.startsWith("uploads/")) {
    throw new ProviderRequestError("Invalid upload storageKey.", {
      statusCode: 400,
      retryable: false,
    });
  }
  if (bytes.byteLength === 0) {
    throw new ProviderRequestError("Uploaded image file is empty.", {
      statusCode: 400,
      retryable: false,
    });
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new ProviderRequestError(
      `Uploaded image exceeds ${MAX_IMAGE_BYTES / (1024 * 1024)} MB limit.`,
      { statusCode: 413, retryable: false },
    );
  }
  const detected = detectImageMimeFromBytes(bytes);
  if (!detected) {
    throw new ProviderRequestError(formatUnsupportedImageMessage(bytes), {
      statusCode: 415,
      retryable: false,
    });
  }
  return uploadToLocalDisk(storageKey, bytes);
}

/**
 * Verifies a Mode A committed storage key / ref exists and passes JPEG/PNG/WebP magic-byte checks,
 * returning the canonical `storedRef` to persist in `pending_products.raw_image_urls`.
 */
export async function verifyStoredUploadRef(
  rawRef: string,
  runtime?: ResolvedStudioRuntime,
  fetchImpl: typeof fetch = fetch,
): Promise<{ storedRef: string; fetchableUrl: string; mimeType: string; bytes: number }> {
  const rt = runtime ?? (await getResolvedStudioRuntime());
  const clean = rawRef.trim();
  const isKey = isManagedStorageKey(clean);
  const isLocal = isInternalMediaRef(clean);
  if (!isKey && !isLocal) {
    throw new ProviderRequestError(
      `Invalid uploaded storage reference "${clean.slice(0, 80)}". Expected a storageKey (uploads/...) or /api/media/... path.`,
      { statusCode: 400, retryable: false },
    );
  }
  const normalizedKey = isLocal ? clean.replace(/^\/api\/media\//, "") : clean;
  if (!normalizedKey.startsWith("uploads/")) {
    throw new ProviderRequestError(
      `Uploaded storageKey must reside under "uploads/" (got "${normalizedKey.slice(0, 60)}").`,
      { statusCode: 400, retryable: false },
    );
  }

  const backend = detectActiveMediaBackend(rt);
  const fetchableUrl =
    backend === "local-disk"
      ? `/api/media/${normalizedKey}`
      : resolveFetchableMediaRef(normalizedKey, rt);

  const loaded = await fetchSafeImageSource(
    fetchableUrl,
    AbortSignal.timeout(15000),
    fetchImpl,
  );
  const storedRef =
    backend === "local-disk"
      ? `/api/media/${normalizedKey}`
      : backend === "s3" && rt.config.cdnBaseUrl
        ? normalizedKey
        : fetchableUrl;

  return {
    storedRef,
    fetchableUrl,
    mimeType: loaded.mimeType,
    bytes: loaded.bytes.byteLength,
  };
}

/**
 * Downloads a remote HTTPS image (with SSRF checks & magic-byte validation) and pins it
 * inside ShiftStudio's managed `uploads/` storage so temporary DEQX CDN links never expire mid-pipeline.
 */
export async function mirrorRemoteImageToStorage(params: {
  url: string;
  groupId: string;
  slotLabel: string;
  runtime?: ResolvedStudioRuntime;
  fetchImpl?: typeof fetch;
}): Promise<StoredMediaResult> {
  const runtime = params.runtime ?? (await getResolvedStudioRuntime());
  const loaded = await fetchSafeImageSource(
    params.url,
    AbortSignal.timeout(20000),
    params.fetchImpl,
  );
  return saveMediaBytes({
    folder: "uploads",
    groupId: params.groupId,
    slotLabel: params.slotLabel,
    bytes: loaded.bytes,
    mimeType: loaded.mimeType,
    runtime,
  });
}

