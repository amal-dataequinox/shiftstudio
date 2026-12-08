import crypto from "node:crypto";
import { mutateLocalJson, readLocalJson } from "@/lib/storage/local-db";
import {
  detectDbBackend,
  getSupabaseAdminClient,
  isSupabaseTableMissing,
} from "@/lib/supabase/server";
import {
  slugifyText,
  type CatalogCategoryRef,
  type CatalogCollectionRef,
  type CatalogProductDraft,
  type ErrorDetailEntry,
  type ImageComparisonPair,
  type PendingProductRecord,
  type PendingProductStatus,
  type PublishedProductRecord,
  type ResolvedSceneStyle,
  type SceneStyle,
  type SecondShotMode,
  type SourcePayloadMeta,
  type TicketSourceType,
  type ValidationSummary,
} from "./types";

const LOCAL_PENDING_FILE = "pending-products.json";
const LOCAL_CATALOG_FILE = "catalog.json";

interface LocalCatalogDoc {
  categories: CatalogCategoryRef[];
  collections: CatalogCollectionRef[];
  products: PublishedProductRecord[];
}

function createDefaultLocalCatalog(): LocalCatalogDoc {
  return {
    categories: [
      { id: "11111111-1111-4111-8111-111111111101", slug: "kanjivaram-saree", name: "Kanjivaram Silk Saree", is_active: true },
      { id: "11111111-1111-4111-8111-111111111102", slug: "semi-tussar-saree", name: "Semi Tussar Saree", is_active: true },
      { id: "11111111-1111-4111-8111-111111111103", slug: "set-saree", name: "Set Saree", is_active: true },
      { id: "11111111-1111-4111-8111-111111111104", slug: "fancy-saree", name: "Fancy Saree", is_active: true },
      { id: "11111111-1111-4111-8111-111111111105", slug: "cotton-saree", name: "Cotton Saree", is_active: true },
      { id: "11111111-1111-4111-8111-111111111106", slug: "daily-wear-saree", name: "Daily Wear Saree", is_active: true },
      { id: "11111111-1111-4111-8111-111111111107", slug: "kurti", name: "Kurti", is_active: true },
      { id: "11111111-1111-4111-8111-111111111108", slug: "churidar", name: "Churidar", is_active: true },
      { id: "11111111-1111-4111-8111-111111111109", slug: "unstitched-salwar", name: "Unstitched Salwar", is_active: true },
      { id: "11111111-1111-4111-8111-111111111110", slug: "formal-suits", name: "Formal Suits", is_active: true },
      { id: "11111111-1111-4111-8111-111111111111", slug: "mens-kurta", name: "Men's Kurta", is_active: true },
      { id: "11111111-1111-4111-8111-111111111112", slug: "dhoti-mundu", name: "Dhoti & Mundu", is_active: true },
    ],
    collections: [
      { id: "22222222-2222-4222-8222-222222222201", slug: "new-arrivals", name: "New Arrivals" },
      { id: "22222222-2222-4222-8222-222222222202", slug: "festive-edit", name: "Festive Edit" },
      { id: "22222222-2222-4222-8222-222222222203", slug: "wedding-bridal", name: "Wedding & Bridal" },
      { id: "22222222-2222-4222-8222-222222222204", slug: "formal-tailoring", name: "Formal Tailoring" },
    ],
    products: [],
  };
}

const DEFAULT_SOURCE_PAYLOAD: SourcePayloadMeta = {
  deqxSubject: "",
  deqxDescription: "",
  deqxBodyText: "",
  deqxPriority: "medium",
  deqxCategoryName: null,
  parsedPrice: null,
  parsedQuantity: null,
  audioUrl: null,
  customInstructions: null,
  postDeqxInternalNote: true,
  existingDeqxNoteDetected: false,
};

function rowToPendingRecord(row: any): PendingProductRecord {
  const sp =
    row.source_payload && typeof row.source_payload === "object"
      ? { ...DEFAULT_SOURCE_PAYLOAD, ...row.source_payload }
      : { ...DEFAULT_SOURCE_PAYLOAD };

  return {
    id: String(row.id),
    ticketId: String(row.ticket_id),
    sourceType: (row.source_type as TicketSourceType) ?? "deqx",
    batchRunId: row.batch_run_id ?? null,
    deqxTicketUuid: row.deqx_ticket_uuid ?? null,
    deqxTicketStatus: row.deqx_ticket_status ?? "new",
    internalNote: row.internal_note ?? "",
    title: row.title ?? null,
    productCategory: String(row.product_category ?? "Apparel"),
    resolvedProfileKey: row.resolved_profile_key ?? null,
    sceneStyle: (row.scene_style as SceneStyle) ?? "auto",
    resolvedSceneStyle: (row.resolved_scene_style as ResolvedSceneStyle) ?? "neutral_studio",
    secondShotMode: (row.second_shot_mode as SecondShotMode) ?? "midshot_detail",
    status: (row.status as PendingProductStatus) ?? "QUEUED",
    needsManualAttention: Boolean(row.needs_manual_attention),
    rawImageUrls: Array.isArray(row.raw_image_urls) ? row.raw_image_urls : [],
    aiGeneratedUrls: Array.isArray(row.ai_generated_urls) ? row.ai_generated_urls : [],
    comparisonPairs: Array.isArray(row.comparison_pairs)
      ? (row.comparison_pairs as ImageComparisonPair[])
      : [],
    garmentAttributes: Array.isArray(row.garment_attributes) ? row.garment_attributes : [],
    sourcePayload: sp,
    productDraft: (row.product_draft as CatalogProductDraft | null) ?? null,
    aiValidationSummary: (row.ai_validation_summary as ValidationSummary | null) ?? null,
    retryCount: Number(row.retry_count ?? 0),
    lastError: row.last_error ?? null,
    errorDetails: Array.isArray(row.error_details)
      ? (row.error_details as ErrorDetailEntry[])
      : null,
    deqxNoteStatus: row.deqx_note_status ?? "skipped",
    deqxNoteError: row.deqx_note_error ?? null,
    deqxNotedAt: row.deqx_noted_at ?? null,
    reviewNotes: row.review_notes ?? null,
    publishedProductId: row.published_product_id ?? null,
    publishedSlug: row.published_slug ?? null,
    publishMode: row.publish_mode ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    publishedAt: row.published_at ?? null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function pendingRecordToRow(rec: PendingProductRecord): Record<string, unknown> {
  return {
    id: rec.id,
    ticket_id: rec.ticketId,
    source_type: rec.sourceType,
    batch_run_id: rec.batchRunId,
    deqx_ticket_uuid: rec.deqxTicketUuid,
    deqx_ticket_status: rec.deqxTicketStatus,
    internal_note: rec.internalNote,
    title: rec.title,
    product_category: rec.productCategory,
    resolved_profile_key: rec.resolvedProfileKey,
    scene_style: rec.sceneStyle,
    resolved_scene_style: rec.resolvedSceneStyle,
    second_shot_mode: rec.secondShotMode,
    status: rec.status,
    needs_manual_attention: rec.needsManualAttention,
    raw_image_urls: rec.rawImageUrls,
    ai_generated_urls: rec.aiGeneratedUrls,
    comparison_pairs: rec.comparisonPairs,
    garment_attributes: rec.garmentAttributes,
    source_payload: rec.sourcePayload,
    product_draft: rec.productDraft,
    ai_validation_summary: rec.aiValidationSummary,
    retry_count: rec.retryCount,
    last_error: rec.lastError,
    error_details: rec.errorDetails,
    deqx_note_status: rec.deqxNoteStatus,
    deqx_note_error: rec.deqxNoteError,
    deqx_noted_at: rec.deqxNotedAt,
    review_notes: rec.reviewNotes,
    published_product_id: rec.publishedProductId,
    published_slug: rec.publishedSlug,
    publish_mode: rec.publishMode,
    reviewed_by:
      rec.reviewedBy &&
      rec.reviewedBy !== "00000000-0000-0000-0000-000000000000" &&
      /^[0-9a-f-]{36}$/i.test(rec.reviewedBy)
        ? rec.reviewedBy
        : null,
    reviewed_at: rec.reviewedAt,
    published_at: rec.publishedAt,
  };
}

export type QueueStatusCounts = Record<
  PendingProductStatus | "ALL" | "NEEDS_ATTENTION",
  number
>;

export function computeQueueCounts(all: PendingProductRecord[]): QueueStatusCounts {
  const counts: QueueStatusCounts = {
    ALL: all.length,
    NEEDS_ATTENTION: 0,
    QUEUED: 0,
    PROCESSING_AI: 0,
    READY_FOR_REVIEW: 0,
    ERROR_AI_GENERATION: 0,
    APPROVED: 0,
    REJECTED: 0,
  };
  for (const item of all) {
    counts[item.status] += 1;
    if (
      item.needsManualAttention &&
      item.status !== "APPROVED" &&
      item.status !== "REJECTED"
    ) {
      counts.NEEDS_ATTENTION += 1;
    }
  }
  return counts;
}

export async function checkPendingProductsMigration(): Promise<{
  ready: boolean;
  error: string | null;
}> {
  if (detectDbBackend() === "local") {
    return { ready: true, error: null };
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return { ready: true, error: null };
  const { error } = await admin
    .from("pending_products")
    .select("id", { count: "exact", head: true });
  if (!error) return { ready: true, error: null };
  if (isSupabaseTableMissing(error, "pending_products")) {
    return {
      ready: false,
      error:
        "Table public.pending_products does not exist yet. Run supabase/migrations/001_shiftstudio_schema.sql on your new Supabase database.",
    };
  }
  return { ready: false, error: error.message };
}

export async function listPendingProducts(filter?: {
  status?: PendingProductStatus | "ALL" | "NEEDS_ATTENTION";
  source?: TicketSourceType | "ALL";
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  items: PendingProductRecord[];
  total: number;
  counts: QueueStatusCounts;
  migrationMissing?: boolean;
}> {
  const admin = getSupabaseAdminClient();
  let all: PendingProductRecord[] = [];

  if (admin) {
    const { data, error } = await admin
      .from("pending_products")
      .select("*")
      .order("updated_at", { ascending: false })
      .limit(500);
    if (error) {
      if (isSupabaseTableMissing(error, "pending_products")) {
        return {
          items: [],
          total: 0,
          counts: computeQueueCounts([]),
          migrationMissing: true,
        };
      }
      throw new Error(`Failed loading pending_products: ${error.message}`);
    }
    all = (data ?? []).map(rowToPendingRecord);
  } else {
    const rows = await readLocalJson<PendingProductRecord[]>(
      LOCAL_PENDING_FILE,
      () => [],
    );
    all = rows
      .map((r) => ({ ...r, sourceType: r.sourceType ?? "deqx", batchRunId: r.batchRunId ?? null }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  const counts = computeQueueCounts(all);

  let filtered = all;
  const status = filter?.status ?? "ALL";
  if (status === "NEEDS_ATTENTION") {
    filtered = filtered.filter(
      (i) => i.needsManualAttention && i.status !== "APPROVED" && i.status !== "REJECTED",
    );
  } else if (status === "PROCESSING_AI") {
    filtered = filtered.filter(
      (i) => i.status === "PROCESSING_AI" || i.status === "QUEUED",
    );
  } else if (status !== "ALL") {
    filtered = filtered.filter((i) => i.status === status);
  }

  const source = filter?.source ?? "ALL";
  if (source !== "ALL") {
    filtered = filtered.filter((i) => i.sourceType === source);
  }

  const q = filter?.q?.trim().toLowerCase();
  if (q) {
    filtered = filtered.filter((i) => {
      const hay = [
        i.ticketId,
        i.title ?? "",
        i.productCategory,
        i.internalNote,
        i.reviewNotes ?? "",
        i.productDraft?.slug ?? "",
        ...(i.productDraft?.variants.map((v) => v.sku) ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }

  const offset = Math.max(0, filter?.offset ?? 0);
  const limit = Math.min(200, Math.max(1, filter?.limit ?? 60));

  return {
    items: filtered.slice(offset, offset + limit),
    total: filtered.length,
    counts,
  };
}

export async function getAllPendingProductsForMetrics(): Promise<PendingProductRecord[]> {
  const res = await listPendingProducts({ status: "ALL", limit: 200, offset: 0 });
  return res.items;
}

export async function getPendingProductByTicketId(
  ticketId: string,
): Promise<PendingProductRecord | null> {
  const clean = ticketId.trim();
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("pending_products")
      .select("*")
      .eq("ticket_id", clean)
      .maybeSingle();
    if (error && !isSupabaseTableMissing(error, "pending_products")) {
      throw new Error(`Failed reading ticket "${clean}": ${error.message}`);
    }
    return data ? rowToPendingRecord(data) : null;
  }

  const rows = await readLocalJson<PendingProductRecord[]>(
    LOCAL_PENDING_FILE,
    () => [],
  );
  const found = rows.find((r) => r.ticketId.toLowerCase() === clean.toLowerCase());
  return found ?? null;
}

export async function getPendingProductByDeqxUuid(
  deqxTicketUuid: string | null | undefined,
): Promise<PendingProductRecord | null> {
  const clean = deqxTicketUuid?.trim();
  if (!clean) return null;
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("pending_products")
      .select("*")
      .eq("deqx_ticket_uuid", clean)
      .maybeSingle();
    if (error && !isSupabaseTableMissing(error, "pending_products")) {
      throw new Error(`Failed checking DEQX UUID "${clean}": ${error.message}`);
    }
    return data ? rowToPendingRecord(data) : null;
  }

  const rows = await readLocalJson<PendingProductRecord[]>(
    LOCAL_PENDING_FILE,
    () => [],
  );
  return (
    rows.find(
      (r) => r.deqxTicketUuid && r.deqxTicketUuid.toLowerCase() === clean.toLowerCase(),
    ) ?? null
  );
}

export async function getPendingProductByPublishedProductId(
  productId: string | null | undefined,
): Promise<PendingProductRecord | null> {
  const clean = productId?.trim();
  if (!clean) return null;
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("pending_products")
      .select("*")
      .eq("published_product_id", clean)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error && !isSupabaseTableMissing(error, "pending_products")) {
      throw new Error(`Failed loading ticket for product "${clean}": ${error.message}`);
    }
    return data ? rowToPendingRecord(data) : null;
  }

  const rows = await readLocalJson<PendingProductRecord[]>(
    LOCAL_PENDING_FILE,
    () => [],
  );
  return rows.find((r) => r.publishedProductId === clean) ?? null;
}

export async function listStorefrontSyncByProductId(): Promise<
  Map<
    string,
    {
      ticketId: string;
      storefrontSync: PendingProductRecord["sourcePayload"]["storefrontSync"];
    }
  >
> {
  const map = new Map<
    string,
    {
      ticketId: string;
      storefrontSync: PendingProductRecord["sourcePayload"]["storefrontSync"];
    }
  >();
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("pending_products")
      .select("ticket_id, published_product_id, source_payload")
      .not("published_product_id", "is", null)
      .order("updated_at", { ascending: false })
      .limit(400);
    if (!error && Array.isArray(data)) {
      for (const row of data as Array<{
        ticket_id: string;
        published_product_id: string | null;
        source_payload: Record<string, unknown> | null;
      }>) {
        if (!row.published_product_id || map.has(row.published_product_id)) continue;
        const sync =
          (row.source_payload?.storefrontSync as
            | PendingProductRecord["sourcePayload"]["storefrontSync"]
            | undefined) ?? null;
        map.set(String(row.published_product_id), {
          ticketId: String(row.ticket_id),
          storefrontSync: sync,
        });
      }
    }
    return map;
  }

  const rows = await readLocalJson<PendingProductRecord[]>(
    LOCAL_PENDING_FILE,
    () => [],
  );
  for (const r of rows) {
    if (r.publishedProductId && !map.has(r.publishedProductId)) {
      map.set(r.publishedProductId, {
        ticketId: r.ticketId,
        storefrontSync: r.sourcePayload?.storefrontSync ?? null,
      });
    }
  }
  return map;
}

export async function upsertPendingProduct(
  record: PendingProductRecord,
): Promise<PendingProductRecord> {
  const nowIso = new Date().toISOString();
  const stamped: PendingProductRecord = { ...record, updatedAt: nowIso };
  const admin = getSupabaseAdminClient();
  if (admin) {
    const row = pendingRecordToRow(stamped);
    const { data, error } = await admin
      .from("pending_products")
      .upsert(row, { onConflict: "ticket_id" })
      .select("*")
      .single();
    if (error) throw new Error(`Failed saving queue ticket: ${error.message}`);
    return rowToPendingRecord(data);
  }

  return mutateLocalJson<PendingProductRecord[], PendingProductRecord>(
    LOCAL_PENDING_FILE,
    () => [],
    (rows) => {
      const idx = rows.findIndex(
        (r) =>
          r.ticketId.toLowerCase() === stamped.ticketId.toLowerCase() ||
          (stamped.deqxTicketUuid &&
            r.deqxTicketUuid?.toLowerCase() === stamped.deqxTicketUuid.toLowerCase()),
      );
      const next = [...rows];
      if (idx >= 0) next[idx] = stamped;
      else next.unshift(stamped);
      return { next, result: stamped };
    },
  );
}

const RECORD_TO_COLUMN_MAP: Partial<Record<keyof PendingProductRecord, string>> = {
  sourceType: "source_type",
  batchRunId: "batch_run_id",
  deqxTicketUuid: "deqx_ticket_uuid",
  deqxTicketStatus: "deqx_ticket_status",
  internalNote: "internal_note",
  title: "title",
  productCategory: "product_category",
  resolvedProfileKey: "resolved_profile_key",
  sceneStyle: "scene_style",
  resolvedSceneStyle: "resolved_scene_style",
  secondShotMode: "second_shot_mode",
  status: "status",
  needsManualAttention: "needs_manual_attention",
  rawImageUrls: "raw_image_urls",
  aiGeneratedUrls: "ai_generated_urls",
  comparisonPairs: "comparison_pairs",
  garmentAttributes: "garment_attributes",
  sourcePayload: "source_payload",
  productDraft: "product_draft",
  aiValidationSummary: "ai_validation_summary",
  retryCount: "retry_count",
  lastError: "last_error",
  errorDetails: "error_details",
  deqxNoteStatus: "deqx_note_status",
  deqxNoteError: "deqx_note_error",
  deqxNotedAt: "deqx_noted_at",
  reviewNotes: "review_notes",
  publishedProductId: "published_product_id",
  publishedSlug: "published_slug",
  publishMode: "publish_mode",
  reviewedBy: "reviewed_by",
  reviewedAt: "reviewed_at",
  publishedAt: "published_at",
};

/**
 * Looks up an existing queue ticket by its `source_payload.ingest.idempotencyKey`.
 */
export async function getPendingProductByIdempotencyKey(
  idempotencyKey: string | null | undefined,
): Promise<PendingProductRecord | null> {
  const clean = idempotencyKey?.trim();
  if (!clean) return null;

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("pending_products")
      .select("*")
      .eq("source_payload->ingest->>idempotencyKey", clean)
      .maybeSingle();
    if (error && !isSupabaseTableMissing(error, "pending_products")) {
      throw new Error(`Failed checking idempotency key: ${error.message}`);
    }
    return data ? rowToPendingRecord(data) : null;
  }

  const rows = await readLocalJson<PendingProductRecord[]>(
    LOCAL_PENDING_FILE,
    () => [],
  );
  return rows.find((r) => r.sourcePayload?.ingest?.idempotencyKey === clean) ?? null;
}

/**
 * Concurrency-safe partial patcher for `pending_products`.
 * - In local JSON mode, executes `buildPatch(latest)` inside the per-file serialized write queue so
 *   concurrent Shot 1 and Product Draft steps NEVER clobber each other's fields.
 * - In Supabase mode, issues a column-scoped `UPDATE` containing ONLY the keys returned by `buildPatch`
 *   so parallel steps targeting disjoint columns (`comparison_pairs` vs `product_draft`) stay isolated.
 */
export async function patchPendingProductFields(
  ticketId: string,
  buildPatch: (current: PendingProductRecord) => Partial<PendingProductRecord>,
): Promise<PendingProductRecord> {
  const clean = ticketId.trim();
  const admin = getSupabaseAdminClient();
  if (admin) {
    const current = await getPendingProductByTicketId(clean);
    if (!current) {
      throw new Error(`Queue ticket "${clean}" was not found.`);
    }
    const patch = buildPatch(current);
    const nowIso = new Date().toISOString();
    const updateCols: Record<string, unknown> = { updated_at: nowIso };
    for (const [key, value] of Object.entries(patch) as Array<
      [keyof PendingProductRecord, unknown]
    >) {
      if (value === undefined) continue;
      const col = RECORD_TO_COLUMN_MAP[key];
      if (!col) continue;
      updateCols[col] = value;
    }
    const { data, error } = await admin
      .from("pending_products")
      .update(updateCols)
      .eq("ticket_id", current.ticketId)
      .select("*")
      .single();
    if (error) {
      throw new Error(`Failed patching queue ticket "${clean}": ${error.message}`);
    }
    return rowToPendingRecord(data);
  }

  return mutateLocalJson<PendingProductRecord[], PendingProductRecord>(
    LOCAL_PENDING_FILE,
    () => [],
    (rows) => {
      const idx = rows.findIndex(
        (r) => r.ticketId.toLowerCase() === clean.toLowerCase(),
      );
      if (idx < 0) {
        throw new Error(`Queue ticket "${clean}" was not found.`);
      }
      const current = rows[idx];
      const patch = buildPatch(current);
      const merged: PendingProductRecord = {
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      const next = [...rows];
      next[idx] = merged;
      return { next, result: merged };
    },
  );
}

/**
 * Atomically claims a `QUEUED` ticket (or a stale `PROCESSING_AI` ticket whose heartbeat has expired)
 * to prevent duplicate Gemini generation across concurrent `after()`, worker, and sweeper triggers.
 */
export async function claimTicketForProcessing(params: {
  ticketId: string;
  runNonce: string;
  staleAfterMs: number;
  allowStaleClaim?: boolean;
  incrementAutoRetry?: boolean;
}): Promise<{ claimed: boolean; record: PendingProductRecord | null; reason?: string }> {
  const clean = params.ticketId.trim();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const staleCutoffMs = now - Math.max(30_000, params.staleAfterMs);

  const isStale = (rec: PendingProductRecord): boolean => {
    const hb = rec.sourcePayload?.ingest?.heartbeatAt ?? rec.updatedAt;
    const ts = Date.parse(hb);
    return !Number.isFinite(ts) || ts <= staleCutoffMs;
  };

  const applyClaim = (rec: PendingProductRecord): PendingProductRecord => {
    const prevIngest = rec.sourcePayload.ingest;
    return {
      ...rec,
      status: "PROCESSING_AI",
      sourcePayload: {
        ...rec.sourcePayload,
        ingest: {
          channel: prevIngest?.channel ?? "deqx_push_api",
          uploadMode: prevIngest?.uploadMode ?? "url_direct",
          idempotencyKey: prevIngest?.idempotencyKey ?? null,
          callbackUrl: prevIngest?.callbackUrl ?? null,
          autoPublish: prevIngest?.autoPublish ?? "none",
          autoPublishReason: prevIngest?.autoPublishReason ?? null,
          providerOverride: prevIngest?.providerOverride ?? null,
          currentStep: "shot0_and_draft",
          runNonce: params.runNonce,
          queuedAt: prevIngest?.queuedAt ?? rec.createdAt,
          startedAt: prevIngest?.startedAt ?? nowIso,
          heartbeatAt: nowIso,
          completedAt: null,
          autoRetryCount:
            (prevIngest?.autoRetryCount ?? 0) + (params.incrementAutoRetry ? 1 : 0),
          externalMetadata: prevIngest?.externalMetadata ?? null,
        },
      },
      updatedAt: nowIso,
    };
  };

  const admin = getSupabaseAdminClient();
  if (admin) {
    const existing = await getPendingProductByTicketId(clean);
    if (!existing) return { claimed: false, record: null, reason: "not_found" };

    const canClaimQueued = existing.status === "QUEUED";
    const canClaimStale =
      existing.status === "PROCESSING_AI" &&
      Boolean(params.allowStaleClaim) &&
      isStale(existing);

    if (!canClaimQueued && !canClaimStale) {
      return {
        claimed: false,
        record: existing,
        reason:
          existing.status === "PROCESSING_AI"
            ? "already_processing"
            : `status_${existing.status.toLowerCase()}`,
      };
    }

    const claimedDoc = applyClaim(existing);
    const { data, error } = await admin
      .from("pending_products")
      .update({
        status: "PROCESSING_AI",
        source_payload: claimedDoc.sourcePayload,
        updated_at: nowIso,
      })
      .eq("ticket_id", existing.ticketId)
      .eq("status", existing.status)
      .eq("updated_at", existing.updatedAt)
      .select("*")
      .maybeSingle();

    if (error) {
      throw new Error(`Failed claiming ticket "${clean}": ${error.message}`);
    }
    if (!data) {
      const latest = await getPendingProductByTicketId(clean);
      return { claimed: false, record: latest, reason: "lost_claim_race" };
    }
    return { claimed: true, record: rowToPendingRecord(data) };
  }

  return mutateLocalJson<
    PendingProductRecord[],
    { claimed: boolean; record: PendingProductRecord | null; reason?: string }
  >(
    LOCAL_PENDING_FILE,
    () => [],
    (rows) => {
      const idx = rows.findIndex(
        (r) => r.ticketId.toLowerCase() === clean.toLowerCase(),
      );
      if (idx < 0) {
        return { next: rows, result: { claimed: false, record: null, reason: "not_found" } };
      }
      const existing = rows[idx];
      const canClaimQueued = existing.status === "QUEUED";
      const canClaimStale =
        existing.status === "PROCESSING_AI" &&
        Boolean(params.allowStaleClaim) &&
        isStale(existing);
      if (!canClaimQueued && !canClaimStale) {
        return {
          next: rows,
          result: {
            claimed: false,
            record: existing,
            reason:
              existing.status === "PROCESSING_AI"
                ? "already_processing"
                : `status_${existing.status.toLowerCase()}`,
          },
        };
      }
      const claimedDoc = applyClaim(existing);
      const next = [...rows];
      next[idx] = claimedDoc;
      return { next, result: { claimed: true, record: claimedDoc } };
    },
  );
}

/**
 * Lists `QUEUED` tickets (older than `minQueueAgeMs`) and stale `PROCESSING_AI` tickets
 * whose heartbeat exceeded `staleAfterMs`, ordered oldest-first for FIFO recovery.
 */
export async function listRecoverableIngestTickets(params: {
  staleAfterMs: number;
  minQueueAgeMs?: number;
  limit?: number;
}): Promise<{
  queued: PendingProductRecord[];
  stale: PendingProductRecord[];
  processingActiveCount: number;
}> {
  const now = Date.now();
  const minQueueAge = Math.max(0, params.minQueueAgeMs ?? 5_000);
  const staleAfter = Math.max(30_000, params.staleAfterMs);
  const limit = Math.min(100, Math.max(1, params.limit ?? 25));

  const res = await listPendingProducts({ status: "PROCESSING_AI", limit: 200 });
  const queued: PendingProductRecord[] = [];
  const stale: PendingProductRecord[] = [];
  let processingActiveCount = 0;

  // Sort oldest-first
  const sorted = [...res.items].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const rec of sorted) {
    if (rec.status === "QUEUED") {
      const qTs = Date.parse(rec.sourcePayload?.ingest?.queuedAt ?? rec.updatedAt);
      if (!Number.isFinite(qTs) || now - qTs >= minQueueAge) {
        if (queued.length < limit) queued.push(rec);
      }
    } else if (rec.status === "PROCESSING_AI") {
      const hb = Date.parse(rec.sourcePayload?.ingest?.heartbeatAt ?? rec.updatedAt);
      if (!Number.isFinite(hb) || now - hb >= staleAfter) {
        if (stale.length < limit) stale.push(rec);
      } else {
        processingActiveCount += 1;
      }
    }
  }
  return { queued, stale, processingActiveCount };
}

export async function deletePendingProductByTicketId(ticketId: string): Promise<boolean> {
  const clean = ticketId.trim();
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin
      .from("pending_products")
      .delete()
      .eq("ticket_id", clean);
    if (error) throw new Error(`Failed deleting queue ticket: ${error.message}`);
    return true;
  }

  return mutateLocalJson<PendingProductRecord[], boolean>(
    LOCAL_PENDING_FILE,
    () => [],
    (rows) => {
      const next = rows.filter(
        (r) => r.ticketId.toLowerCase() !== clean.toLowerCase(),
      );
      return { next, result: next.length !== rows.length };
    },
  );
}

export async function getImportedTicketLookup(): Promise<{
  byTicketId: Map<
    string,
    { status: PendingProductStatus; publishedSlug: string | null; internalNote: string }
  >;
  byUuid: Map<
    string,
    { status: PendingProductStatus; publishedSlug: string | null; internalNote: string }
  >;
}> {
  const byTicketId = new Map<
    string,
    { status: PendingProductStatus; publishedSlug: string | null; internalNote: string }
  >();
  const byUuid = new Map<
    string,
    { status: PendingProductStatus; publishedSlug: string | null; internalNote: string }
  >();

  const res = await listPendingProducts({ status: "ALL", limit: 200 });
  for (const rec of res.items) {
    const info = {
      status: rec.status,
      publishedSlug: rec.publishedSlug,
      internalNote: rec.internalNote,
    };
    byTicketId.set(rec.ticketId.toLowerCase(), info);
    if (rec.deqxTicketUuid) {
      byUuid.set(rec.deqxTicketUuid.toLowerCase(), info);
    }
  }
  return { byTicketId, byUuid };
}

// ---------- INDEPENDENT CATALOG (CATEGORIES / COLLECTIONS / PRODUCTS) ----------

export async function loadCatalogRefs(): Promise<{
  categories: CatalogCategoryRef[];
  collections: CatalogCollectionRef[];
}> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const [catRes, colRes] = await Promise.all([
      admin
        .from("categories")
        .select("id, slug, name, is_active")
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true }),
      admin
        .from("collections")
        .select("id, slug, name")
        .order("name", { ascending: true }),
    ]);
    if (!catRes.error && !colRes.error) {
      return {
        categories: (catRes.data ?? []).map((c: any) => ({
          id: String(c.id),
          slug: String(c.slug),
          name: String(c.name),
          is_active: Boolean(c.is_active),
        })),
        collections: (colRes.data ?? []).map((c: any) => ({
          id: String(c.id),
          slug: String(c.slug),
          name: String(c.name),
        })),
      };
    }
  }

  const local = await readLocalJson<LocalCatalogDoc>(
    LOCAL_CATALOG_FILE,
    createDefaultLocalCatalog,
  );
  return { categories: local.categories, collections: local.collections };
}

export async function ensureUniqueProductSlug(
  desiredSlug: string,
  excludeProductId?: string | null,
): Promise<string> {
  const base = slugifyText(desiredSlug);
  const admin = getSupabaseAdminClient();

  if (admin) {
    const { data } = await admin
      .from("products")
      .select("id, slug")
      .ilike("slug", `${base}%`)
      .limit(40);
    const taken = new Set(
      (data ?? [])
        .filter((r: any) => !excludeProductId || String(r.id) !== excludeProductId)
        .map((r: any) => String(r.slug).toLowerCase()),
    );
    if (!taken.has(base)) return base;
    for (let i = 2; i < 100; i += 1) {
      const candidate = `${base}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
    return `${base}-${Date.now().toString(36).slice(-4)}`;
  }

  const local = await readLocalJson<LocalCatalogDoc>(
    LOCAL_CATALOG_FILE,
    createDefaultLocalCatalog,
  );
  const taken = new Set(
    local.products
      .filter((p) => !excludeProductId || p.id !== excludeProductId)
      .map((p) => p.slug.toLowerCase()),
  );
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

export async function createOrFindLocalCategory(
  slug: string,
  name: string,
): Promise<{ categoryId: string; created: { id: string; slug: string; name: string } | null }> {
  const targetSlug = slugifyText(slug || name);
  const targetName = name.trim().slice(0, 120);
  return mutateLocalJson<
    LocalCatalogDoc,
    { categoryId: string; created: { id: string; slug: string; name: string } | null }
  >(LOCAL_CATALOG_FILE, createDefaultLocalCatalog, (doc) => {
    const existing = doc.categories.find(
      (c) => c.slug.toLowerCase() === targetSlug.toLowerCase(),
    );
    if (existing) {
      return { next: doc, result: { categoryId: existing.id, created: null } };
    }
    const created: CatalogCategoryRef = {
      id: crypto.randomUUID(),
      slug: targetSlug,
      name: targetName,
      is_active: true,
    };
    return {
      next: { ...doc, categories: [...doc.categories, created] },
      result: { categoryId: created.id, created },
    };
  });
}

export async function upsertCatalogTaxonomyBySlug(params: {
  categories: Array<{
    slug: string;
    name: string;
    description?: string | null;
    sort_order?: number | null;
    is_active?: boolean;
  }>;
  collections: Array<{
    slug: string;
    name: string;
    description?: string | null;
    is_active?: boolean;
  }>;
}): Promise<{ categoriesSynced: number; collectionsSynced: number }> {
  const cleanCats = params.categories
    .map((c) => ({
      slug: slugifyText(c.slug || c.name),
      name: c.name.trim().slice(0, 120),
      description: c.description?.trim() || null,
      sort_order: typeof c.sort_order === "number" ? c.sort_order : 50,
      is_active: c.is_active !== false,
    }))
    .filter((c) => c.slug && c.name);

  const cleanCols = params.collections
    .map((c) => ({
      slug: slugifyText(c.slug || c.name),
      name: c.name.trim().slice(0, 120),
      description: c.description?.trim() || null,
      is_active: c.is_active !== false,
    }))
    .filter((c) => c.slug && c.name);

  const admin = getSupabaseAdminClient();
  if (admin) {
    if (cleanCats.length > 0) {
      const { error } = await admin
        .from("categories")
        .upsert(cleanCats, { onConflict: "slug" });
      if (error && !isSupabaseTableMissing(error, "categories")) {
        throw new Error(`Failed syncing categories: ${error.message}`);
      }
    }
    if (cleanCols.length > 0) {
      const { error } = await admin
        .from("collections")
        .upsert(cleanCols, { onConflict: "slug" });
      if (error && !isSupabaseTableMissing(error, "collections")) {
        throw new Error(`Failed syncing collections: ${error.message}`);
      }
    }
    return {
      categoriesSynced: cleanCats.length,
      collectionsSynced: cleanCols.length,
    };
  }

  return mutateLocalJson<
    LocalCatalogDoc,
    { categoriesSynced: number; collectionsSynced: number }
  >(LOCAL_CATALOG_FILE, createDefaultLocalCatalog, (doc) => {
    const nextCats = [...doc.categories];
    for (const c of cleanCats) {
      const idx = nextCats.findIndex(
        (x) => x.slug.toLowerCase() === c.slug.toLowerCase(),
      );
      if (idx >= 0) {
        nextCats[idx] = { ...nextCats[idx], name: c.name, is_active: c.is_active };
      } else {
        nextCats.push({
          id: crypto.randomUUID(),
          slug: c.slug,
          name: c.name,
          is_active: c.is_active,
        });
      }
    }

    const nextCols = [...doc.collections];
    for (const c of cleanCols) {
      const idx = nextCols.findIndex(
        (x) => x.slug.toLowerCase() === c.slug.toLowerCase(),
      );
      if (idx >= 0) {
        nextCols[idx] = { ...nextCols[idx], name: c.name };
      } else {
        nextCols.push({
          id: crypto.randomUUID(),
          slug: c.slug,
          name: c.name,
        });
      }
    }

    return {
      next: { ...doc, categories: nextCats, collections: nextCols },
      result: {
        categoriesSynced: cleanCats.length,
        collectionsSynced: cleanCols.length,
      },
    };
  });
}

export async function saveLocalPublishedProduct(
  product: PublishedProductRecord,
): Promise<PublishedProductRecord> {
  return mutateLocalJson<LocalCatalogDoc, PublishedProductRecord>(
    LOCAL_CATALOG_FILE,
    createDefaultLocalCatalog,
    (doc) => {
      const idx = doc.products.findIndex((p) => p.id === product.id);
      const nextProducts = [...doc.products];
      if (idx >= 0) nextProducts[idx] = product;
      else nextProducts.unshift(product);
      return { next: { ...doc, products: nextProducts }, result: product };
    },
  );
}

export async function listPublishedProducts(filter?: {
  q?: string;
  active?: "all" | "live" | "draft";
}): Promise<PublishedProductRecord[]> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const [prodRes, catRes] = await Promise.all([
      admin
        .from("products")
        .select(
          "*, product_images(url, alt, sort_order), product_options(name, values, position), product_variants(sku, option_values, price, compare_at_price, stock, low_stock_threshold, is_active), product_collections(collection_id), product_faqs(question, answer, sort_order)",
        )
        .order("updated_at", { ascending: false })
        .limit(200),
      admin.from("categories").select("id, name"),
    ]);
    if (prodRes.error) {
      if (isSupabaseTableMissing(prodRes.error, "products")) return [];
      throw new Error(`Failed listing products: ${prodRes.error.message}`);
    }
    const catMap = new Map(
      (catRes.data ?? []).map((c: any) => [String(c.id), String(c.name)]),
    );
    let rows: PublishedProductRecord[] = (prodRes.data ?? []).map((p: any) => ({
      id: String(p.id),
      slug: String(p.slug),
      title: String(p.title),
      subtitle: p.subtitle ?? null,
      description: p.description ?? null,
      brand: p.brand ?? null,
      category_id: p.category_id ?? null,
      category_name: p.category_id ? (catMap.get(String(p.category_id)) ?? null) : null,
      base_price: Number(p.base_price ?? 0),
      compare_at_price:
        p.compare_at_price !== null && p.compare_at_price !== undefined
          ? Number(p.compare_at_price)
          : null,
      currency: String(p.currency ?? "INR"),
      hero_image: p.hero_image ?? null,
      tags: Array.isArray(p.tags) ? p.tags : [],
      attributes: (p.attributes as Record<string, string>) ?? {},
      meta_title: p.meta_title ?? null,
      meta_description: p.meta_description ?? null,
      is_active: Boolean(p.is_active),
      is_featured: Boolean(p.is_featured),
      images: (Array.isArray(p.product_images) ? p.product_images : []).sort(
        (a: any, b: any) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0),
      ),
      options: Array.isArray(p.product_options) ? p.product_options : [],
      variants: Array.isArray(p.product_variants) ? p.product_variants : [],
      collection_ids: (Array.isArray(p.product_collections)
        ? p.product_collections
        : []
      ).map((c: any) => String(c.collection_id)),
      faqs: Array.isArray(p.product_faqs) ? p.product_faqs : [],
      created_at: String(p.created_at),
      updated_at: String(p.updated_at),
    }));

    if (filter?.active === "live") rows = rows.filter((r) => r.is_active);
    if (filter?.active === "draft") rows = rows.filter((r) => !r.is_active);
    if (filter?.q?.trim()) {
      const q = filter.q.trim().toLowerCase();
      rows = rows.filter((r) =>
        [r.title, r.slug, r.brand ?? "", r.category_name ?? "", ...r.variants.map((v) => v.sku)]
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
    }
    return rows;
  }

  const local = await readLocalJson<LocalCatalogDoc>(
    LOCAL_CATALOG_FILE,
    createDefaultLocalCatalog,
  );
  const catMap = new Map(local.categories.map((c) => [c.id, c.name]));
  let rows = local.products
    .map((p) => ({
      ...p,
      category_name: p.category_id ? (catMap.get(p.category_id) ?? null) : null,
    }))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

  if (filter?.active === "live") rows = rows.filter((r) => r.is_active);
  if (filter?.active === "draft") rows = rows.filter((r) => !r.is_active);
  if (filter?.q?.trim()) {
    const q = filter.q.trim().toLowerCase();
    rows = rows.filter((r) =>
      [r.title, r.slug, r.brand ?? "", r.category_name ?? "", ...r.variants.map((v) => v.sku)]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }
  return rows;
}

export async function togglePublishedProductActive(
  productId: string,
  isActive: boolean,
): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin
      .from("products")
      .update({ is_active: isActive })
      .eq("id", productId);
    if (error) throw new Error(`Failed updating product: ${error.message}`);
    return true;
  }
  return mutateLocalJson<LocalCatalogDoc, boolean>(
    LOCAL_CATALOG_FILE,
    createDefaultLocalCatalog,
    (doc) => {
      let found = false;
      const next = doc.products.map((p) => {
        if (p.id === productId) {
          found = true;
          return { ...p, is_active: isActive, updated_at: new Date().toISOString() };
        }
        return p;
      });
      return { next: { ...doc, products: next }, result: found };
    },
  );
}

export async function deletePublishedProduct(productId: string): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { error } = await admin.from("products").delete().eq("id", productId);
    if (error) throw new Error(`Failed deleting product: ${error.message}`);
    return true;
  }
  return mutateLocalJson<LocalCatalogDoc, boolean>(
    LOCAL_CATALOG_FILE,
    createDefaultLocalCatalog,
    (doc) => {
      const next = doc.products.filter((p) => p.id !== productId);
      return { next: { ...doc, products: next }, result: next.length !== doc.products.length };
    },
  );
}
