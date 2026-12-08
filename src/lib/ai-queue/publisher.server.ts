import crypto from "node:crypto";
import {
  getResolvedStudioRuntime,
  type ResolvedStudioRuntime,
} from "@/lib/settings.server";
import { promoteImageForCatalog, resolveFetchableMediaRef } from "@/lib/storage/media";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { dispatchLifecycleWebhook } from "@/lib/webhooks.server";
import {
  buildPublishedInternalNote,
  postDeqxInternalNote,
  type DeqxInternalNoteResult,
} from "./deqx.server";
import {
  createOrFindLocalCategory,
  ensureUniqueProductSlug,
  listPublishedProducts,
  loadCatalogRefs,
  patchPendingProductFields,
  saveLocalPublishedProduct,
  upsertPendingProduct,
} from "./store.server";
import { syncProductToShiftNStyle } from "./storefront-sync.server";
import {
  CatalogProductDraftSchema,
  slugifyText,
  type CatalogProductDraft,
  type ImageComparisonPair,
  type PendingProductRecord,
  type PublishedProductRecord,
  type StorefrontSyncMeta,
} from "./types";

export interface PublishProductResult {
  alreadyPublished: boolean;
  productId: string;
  slug: string;
  mode: "live" | "draft";
  storefrontPath: string;
  heroImage: string;
  galleryImages: string[];
  createdCategory: { id: string; slug: string; name: string } | null;
  deqxNote: DeqxInternalNoteResult | null;
  storefrontSync: StorefrontSyncMeta | null;
  record: PendingProductRecord;
}

export function resolveSelectedCatalogImages(
  pairs: ImageComparisonPair[],
): Array<{ index: number; sourceRef: string; kind: "ai" | "raw" }> {
  const ordered = [...pairs].sort((a, b) => a.index - b.index);
  const selected: Array<{ index: number; sourceRef: string; kind: "ai" | "raw" }> = [];
  for (const p of ordered) {
    if (p.selectedForCatalog === "exclude") continue;
    if (p.selectedForCatalog === "ai" && p.aiUrl) {
      selected.push({ index: p.index, sourceRef: p.aiUrl, kind: "ai" });
    } else if (p.selectedForCatalog === "raw" && p.rawUrl) {
      selected.push({ index: p.index, sourceRef: p.rawUrl, kind: "raw" });
    }
  }
  return selected;
}

async function resolveOrCreateSupabaseCategory(
  db: any,
  draft: CatalogProductDraft,
  brandName: string,
): Promise<{
  categoryId: string | null;
  createdCategory: { id: string; slug: string; name: string } | null;
}> {
  if (draft.category_id) {
    return { categoryId: draft.category_id, createdCategory: null };
  }
  if (!draft.auto_create_category || !draft.suggested_category_name?.trim()) {
    return { categoryId: null, createdCategory: null };
  }

  const targetSlug = slugifyText(
    draft.suggested_category_slug || draft.suggested_category_name,
  );
  const targetName = draft.suggested_category_name.trim().slice(0, 120);

  const { data: existing } = await db
    .from("categories")
    .select("id, slug, name")
    .eq("slug", targetSlug)
    .maybeSingle();
  if (existing?.id) {
    return { categoryId: String(existing.id), createdCategory: null };
  }

  const { data: inserted, error } = await db
    .from("categories")
    .insert({
      slug: targetSlug,
      name: targetName,
      description: `${targetName} curated collection at ${brandName}.`,
      is_active: true,
      sort_order: 95,
      meta_title: `${targetName} | ${brandName}`,
      meta_description: `Shop ${targetName} at ${brandName}.`,
    })
    .select("id, slug, name")
    .single();

  if (error) {
    throw new Error(`Failed to auto-create category "${targetName}": ${error.message}`);
  }
  return {
    categoryId: String(inserted.id),
    createdCategory: {
      id: String(inserted.id),
      slug: String(inserted.slug),
      name: String(inserted.name),
    },
  };
}

/**
 * Idempotently publishes an approved AI queue ticket into ShiftStudio's independent
 * shiftnstyle-compatible catalog (`products`, `product_images`, `product_options`,
 * `product_variants`, `product_collections`, `product_faqs`) — supporting both
 * Supabase PostgreSQL (with compensating rollback) and persistent local `.data/catalog.json`.
 */
export async function publishPendingProduct(params: {
  record: PendingProductRecord;
  reviewerUserId: string;
  mode: "live" | "draft";
  draftOverride?: CatalogProductDraft;
  internalNoteOverride?: string;
  postDeqxNoteFlag?: boolean;
  allowRepublish?: boolean;
  deps?: {
    promoteImage?: typeof promoteImageForCatalog;
    ensureSlug?: typeof ensureUniqueProductSlug;
    savePending?: typeof upsertPendingProduct;
    postDeqxNote?: typeof postDeqxInternalNote;
    syncStorefront?: typeof syncProductToShiftNStyle;
    supabaseDb?: any;
  };
}): Promise<PublishProductResult> {
  const runtime = await getResolvedStudioRuntime();
  const { record, reviewerUserId, mode } = params;
  const promoteImage = params.deps?.promoteImage ?? promoteImageForCatalog;
  const ensureSlug = params.deps?.ensureSlug ?? ensureUniqueProductSlug;
  const savePending = params.deps?.savePending ?? upsertPendingProduct;
  const postNote = params.deps?.postDeqxNote ?? postDeqxInternalNote;
  const syncStorefront = params.deps?.syncStorefront ?? syncProductToShiftNStyle;

  // Idempotency guard
  if (record.publishedProductId && !params.allowRepublish) {
    const slug =
      record.publishedSlug || record.productDraft?.slug || slugifyText(record.ticketId);
    return {
      alreadyPublished: true,
      productId: record.publishedProductId,
      slug,
      mode: record.publishMode ?? mode,
      storefrontPath: `/products/${slug}`,
      heroImage: record.comparisonPairs[0]?.aiUrl ?? record.rawImageUrls[0] ?? "",
      galleryImages: [],
      createdCategory: null,
      deqxNote: null,
      storefrontSync: record.sourcePayload?.storefrontSync ?? null,
      record,
    };
  }

  const rawDraft = params.draftOverride ?? record.productDraft;
  if (!rawDraft) {
    throw new Error(
      "Product details draft has not been generated yet. Generate details first.",
    );
  }

  const draft = CatalogProductDraftSchema.parse(rawDraft);
  if (!(draft.base_price > 0)) {
    throw new Error(`Base price (${draft.currency}) must be greater than 0 before publishing.`);
  }
  if (!draft.variants.some((v) => v.is_active)) {
    throw new Error("At least one active variant (with SKU & stock) is required.");
  }

  const selectedImages = resolveSelectedCatalogImages(record.comparisonPairs);
  if (selectedImages.length === 0) {
    throw new Error("Select at least one image (AI or Raw) before publishing.");
  }

  const promotedRefs: string[] = [];
  for (let i = 0; i < selectedImages.length; i += 1) {
    const ref = await promoteImage({
      ticketId: record.ticketId,
      slotIndex: i,
      sourceRef: selectedImages[i].sourceRef,
      runtime,
    });
    promotedRefs.push(ref);
  }

  const heroImage = promotedRefs[0];
  const isUpdate = Boolean(record.publishedProductId && params.allowRepublish);
  const uniqueSlug = await ensureSlug(
    draft.slug,
    isUpdate ? record.publishedProductId : null,
  );
  const nowIso = new Date().toISOString();

  const imageRows = promotedRefs.map((url, idx) => ({
    url,
    alt:
      idx === 0
        ? draft.hero_image_alt?.trim() || `${draft.title} — full-length view`
        : idx === 1
          ? draft.secondary_image_alt?.trim() || `${draft.title} — detail view`
          : `${draft.title} — view ${idx + 1}`,
    sort_order: idx,
  }));

  const db = params.deps?.supabaseDb !== undefined ? params.deps.supabaseDb : getSupabaseAdminClient();
  let productId = record.publishedProductId ?? "";
  let categoryId: string | null = draft.category_id ?? null;
  let createdCategory: { id: string; slug: string; name: string } | null = null;

  if (db) {
    const catRes = await resolveOrCreateSupabaseCategory(
      db,
      draft,
      runtime.config.brandName,
    );
    categoryId = catRes.categoryId;
    createdCategory = catRes.createdCategory;

    const productPayload = {
      slug: uniqueSlug,
      title: draft.title.trim(),
      subtitle: draft.subtitle?.trim() || null,
      description: draft.description.trim() || null,
      category_id: categoryId,
      brand: draft.brand?.trim() || runtime.config.brandName,
      base_price: draft.base_price,
      compare_at_price:
        draft.compare_at_price && draft.compare_at_price > 0
          ? draft.compare_at_price
          : null,
      currency: draft.currency || runtime.config.defaultCurrency,
      hero_image: heroImage,
      tags: draft.tags ?? [],
      attributes: draft.attributes ?? {},
      is_active: mode === "live",
      is_featured: false,
      meta_title: draft.meta_title?.trim() || null,
      meta_description: draft.meta_description?.trim() || null,
    };

    let createdFreshProduct = false;
    if (isUpdate && productId) {
      const { error: updErr } = await db
        .from("products")
        .update(productPayload)
        .eq("id", productId);
      if (updErr) throw new Error(`Failed to update product: ${updErr.message}`);
      await Promise.all([
        db.from("product_images").delete().eq("product_id", productId),
        db.from("product_options").delete().eq("product_id", productId),
        db.from("product_variants").delete().eq("product_id", productId),
        db.from("product_collections").delete().eq("product_id", productId),
        db.from("product_faqs").delete().eq("product_id", productId),
      ]);
    } else {
      const { data: insertedProduct, error: insErr } = await db
        .from("products")
        .insert(productPayload)
        .select("id")
        .single();
      if (insErr || !insertedProduct?.id) {
        throw new Error(`Failed to create product: ${insErr?.message ?? "unknown error"}`);
      }
      productId = String(insertedProduct.id);
      createdFreshProduct = true;
    }

    try {
      const { error: imgErr } = await db
        .from("product_images")
        .insert(imageRows.map((r) => ({ ...r, product_id: productId })));
      if (imgErr) throw new Error(`product_images insert failed: ${imgErr.message}`);

      if (draft.options.length > 0) {
        const { error: optErr } = await db.from("product_options").insert(
          draft.options.map((opt, idx) => ({
            product_id: productId,
            name: opt.name.trim(),
            values: opt.values.map((v) => v.trim()).filter(Boolean),
            position: typeof opt.position === "number" ? opt.position : idx,
          })),
        );
        if (optErr) throw new Error(`product_options insert failed: ${optErr.message}`);
      }

      const { error: varErr } = await db.from("product_variants").insert(
        draft.variants.map((v) => ({
          product_id: productId,
          sku: v.sku.trim(),
          option_values: v.option_values ?? {},
          price: v.price !== null && v.price !== undefined ? v.price : null,
          compare_at_price:
            v.compare_at_price !== null && v.compare_at_price !== undefined
              ? v.compare_at_price
              : null,
          stock: Math.max(0, Math.floor(v.stock)),
          low_stock_threshold: Math.max(0, Math.floor(v.low_stock_threshold ?? 5)),
          is_active: v.is_active !== false,
        })),
      );
      if (varErr) throw new Error(`product_variants insert failed: ${varErr.message}`);

      if (draft.collection_ids?.length) {
        const { error: colErr } = await db.from("product_collections").insert(
          draft.collection_ids.map((collection_id) => ({
            product_id: productId,
            collection_id,
          })),
        );
        if (colErr) throw new Error(`product_collections insert failed: ${colErr.message}`);
      }

      if (draft.faqs?.length) {
        const { error: faqErr } = await db.from("product_faqs").insert(
          draft.faqs.map((faq, idx) => ({
            product_id: productId,
            question: faq.question.trim(),
            answer: faq.answer.trim(),
            sort_order: typeof faq.sort_order === "number" ? faq.sort_order : idx,
          })),
        );
        if (faqErr) throw new Error(`product_faqs insert failed: ${faqErr.message}`);
      }
    } catch (childErr) {
      if (createdFreshProduct && productId) {
        await db.from("products").delete().eq("id", productId);
      }
      throw childErr;
    }
  } else {
    // Persistent local JSON catalog (`.data/catalog.json`)
    if (!categoryId && draft.auto_create_category && draft.suggested_category_name?.trim()) {
      const catRes = await createOrFindLocalCategory(
        draft.suggested_category_slug || draft.suggested_category_name,
        draft.suggested_category_name,
      );
      categoryId = catRes.categoryId;
      createdCategory = catRes.created;
    }
    productId = isUpdate && productId ? productId : crypto.randomUUID();
    const localProd: PublishedProductRecord = {
      id: productId,
      slug: uniqueSlug,
      title: draft.title.trim(),
      subtitle: draft.subtitle?.trim() || null,
      description: draft.description.trim() || null,
      brand: draft.brand?.trim() || runtime.config.brandName,
      category_id: categoryId,
      base_price: draft.base_price,
      compare_at_price:
        draft.compare_at_price && draft.compare_at_price > 0
          ? draft.compare_at_price
          : null,
      currency: draft.currency || runtime.config.defaultCurrency,
      hero_image: heroImage,
      tags: draft.tags ?? [],
      attributes: draft.attributes ?? {},
      meta_title: draft.meta_title?.trim() || null,
      meta_description: draft.meta_description?.trim() || null,
      is_active: mode === "live",
      is_featured: false,
      images: imageRows,
      options: draft.options,
      variants: draft.variants,
      collection_ids: draft.collection_ids ?? [],
      faqs: draft.faqs ?? [],
      source_ticket_id: record.ticketId,
      created_at: record.publishedAt ?? nowIso,
      updated_at: nowIso,
    };
    await saveLocalPublishedProduct(localProd);
  }

  const primarySku = draft.variants[0]?.sku ?? record.ticketId;
  const autoPublishedNote = buildPublishedInternalNote({
    ticketId: record.ticketId,
    slug: uniqueSlug,
    sku: primarySku,
    mode,
    marker: runtime.config.dedupeMarker,
    storefrontUrl: runtime.config.storefrontUrl,
  });
  const finalInternalNote = params.internalNoteOverride?.trim()
    ? params.internalNoteOverride.trim().includes(uniqueSlug)
      ? params.internalNoteOverride.trim()
      : `${params.internalNoteOverride.trim()} | ${autoPublishedNote}`
    : autoPublishedNote;

  let deqxNote: DeqxInternalNoteResult | null = null;
  if (params.postDeqxNoteFlag !== false && record.deqxTicketUuid) {
    deqxNote = await postNote({
      deqxTicketUuid: record.deqxTicketUuid,
      note: autoPublishedNote,
      runtime,
    });
  }

  const updatedDraft: CatalogProductDraft = {
    ...draft,
    slug: uniqueSlug,
    category_id: categoryId,
    auto_create_category: false,
  };

  const savedRecord = await savePending({
    ...record,
    title: updatedDraft.title,
    status: "APPROVED",
    needsManualAttention: false,
    internalNote: finalInternalNote,
    productDraft: updatedDraft,
    publishedProductId: productId,
    publishedSlug: uniqueSlug,
    publishMode: mode,
    reviewedBy: reviewerUserId,
    reviewedAt: nowIso,
    publishedAt: nowIso,
    deqxNoteStatus: deqxNote ? deqxNote.status : record.deqxNoteStatus,
    deqxNoteError: deqxNote ? deqxNote.error : record.deqxNoteError,
    deqxNotedAt: deqxNote?.notedAt ?? record.deqxNotedAt,
    updatedAt: nowIso,
  });

  const { categories, collections } = await loadCatalogRefs().catch(() => ({
    categories: [],
    collections: [],
  }));
  const matchedCat =
    createdCategory ??
    (categoryId ? categories.find((c) => c.id === categoryId) ?? null : null);

  const webhookPayload = buildPublishedCatalogWebhookPayload({
    record: savedRecord,
    draft: updatedDraft,
    productId,
    slug: uniqueSlug,
    mode,
    heroImage,
    imageRows,
    category: matchedCat,
    collections,
    runtime,
  });

  // Step 3: Non-fatal direct/webhook push to live ShiftNStyle (local commit stays durable on failure)
  let storefrontSync: StorefrontSyncMeta | null =
    savedRecord.sourcePayload?.storefrontSync ?? null;
  let finalRecord = savedRecord;

  const shouldRunSync =
    runtime.config.storefrontSyncMode !== "disabled" ||
    Boolean(params.deps?.syncStorefront);
  if (shouldRunSync) {
    try {
      storefrontSync = await syncStorefront({
        record: savedRecord,
        webhookPayload,
        mode,
        runtime,
      });
    } catch (syncErr) {
      const nowAttempt = new Date().toISOString();
      storefrontSync = {
        mode: runtime.config.storefrontSyncMode,
        status: "failed",
        action: "skipped",
        remoteProductId: storefrontSync?.remoteProductId ?? null,
        remoteSlug: storefrontSync?.remoteSlug ?? null,
        remoteUrl: storefrontSync?.remoteUrl ?? null,
        remoteCategorySlug: storefrontSync?.remoteCategorySlug ?? null,
        syncedIsActive: storefrontSync?.syncedIsActive ?? null,
        attempts: (storefrontSync?.attempts ?? 0) + 1,
        httpStatus: null,
        lastSyncedAt: storefrontSync?.lastSyncedAt ?? null,
        lastAttemptAt: nowAttempt,
        lastError: syncErr instanceof Error ? syncErr.message : String(syncErr),
      };
    }

    if (storefrontSync) {
      if (params.deps?.savePending) {
        finalRecord = await savePending({
          ...savedRecord,
          sourcePayload: {
            ...savedRecord.sourcePayload,
            storefrontSync,
          },
        });
      } else {
        finalRecord = await patchPendingProductFields(savedRecord.ticketId, (cur) => ({
          sourcePayload: {
            ...cur.sourcePayload,
            storefrontSync,
          },
        })).catch(() => ({
          ...savedRecord,
          sourcePayload: {
            ...savedRecord.sourcePayload,
            storefrontSync,
          },
        }));
      }
    }
  }

  const sameAsStorefrontWebhook =
    runtime.config.storefrontSyncMode === "webhook" &&
    Boolean(runtime.config.storefrontSyncWebhookUrl.trim()) &&
    runtime.config.outboundWebhookUrl.trim() ===
      runtime.config.storefrontSyncWebhookUrl.trim();

  if (!sameAsStorefrontWebhook) {
    await dispatchLifecycleWebhook({
      event: mode === "live" ? "ticket.published_live" : "ticket.published_draft",
      callbackUrl: record.sourcePayload?.ingest?.callbackUrl,
      payload: webhookPayload,
    });
  } else if (record.sourcePayload?.ingest?.callbackUrl?.trim()) {
    const cb = record.sourcePayload.ingest.callbackUrl.trim();
    if (cb !== runtime.config.storefrontSyncWebhookUrl.trim()) {
      await dispatchLifecycleWebhook({
        event: mode === "live" ? "ticket.published_live" : "ticket.published_draft",
        callbackUrl: cb,
        payload: webhookPayload,
      });
    }
  }

  return {
    alreadyPublished: false,
    productId,
    slug: uniqueSlug,
    mode,
    storefrontPath: `/products/${uniqueSlug}`,
    heroImage,
    galleryImages: promotedRefs,
    createdCategory,
    deqxNote,
    storefrontSync,
    record: finalRecord,
  };
}

/**
 * Rebuilds the canonical `schemaVersion: "2.0"` ShiftNStyle payload for an already APPROVED ticket.
 * Shared by `POST /api/ai-queue/tickets/[ticketId]/storefront-sync` and `GET /api/v1/ingest/products/[ticketId]`.
 */
export async function buildPublishedPayloadForTicketRecord(
  record: PendingProductRecord,
  runtime?: ResolvedStudioRuntime,
): Promise<{
  payload: Record<string, unknown>;
  mode: "live" | "draft";
  slug: string;
}> {
  if (!record.publishedProductId || !record.productDraft) {
    throw new Error(`Ticket "${record.ticketId}" has not been published yet.`);
  }
  const rt = runtime ?? (await getResolvedStudioRuntime());
  const [{ categories, collections }, publishedList] = await Promise.all([
    loadCatalogRefs().catch(() => ({ categories: [], collections: [] })),
    listPublishedProducts({ active: "all" }).catch(() => []),
  ]);

  const published = publishedList.find(
    (p) =>
      p.id === record.publishedProductId ||
      (record.publishedSlug && p.slug === record.publishedSlug),
  );
  const draft = record.productDraft;
  const categoryId = published?.category_id ?? draft.category_id ?? null;
  const matchedCat = categoryId
    ? categories.find((c) => c.id === categoryId) ?? null
    : null;

  const imageRows =
    published?.images && published.images.length > 0
      ? published.images.map((img, idx) => ({
          url: img.url,
          alt: img.alt ?? `${draft.title} — view ${idx + 1}`,
          sort_order: typeof img.sort_order === "number" ? img.sort_order : idx,
        }))
      : resolveSelectedCatalogImages(record.comparisonPairs).map((sel, idx) => ({
          url: sel.sourceRef,
          alt:
            idx === 0
              ? draft.hero_image_alt?.trim() || `${draft.title} — full-length view`
              : idx === 1
                ? draft.secondary_image_alt?.trim() || `${draft.title} — detail view`
                : `${draft.title} — view ${idx + 1}`,
          sort_order: idx,
        }));

  const heroImage =
    published?.hero_image ?? imageRows[0]?.url ?? record.rawImageUrls[0] ?? "";
  const slug = published?.slug ?? record.publishedSlug ?? draft.slug;
  const mode: "live" | "draft" =
    published !== undefined
      ? published.is_active
        ? "live"
        : "draft"
      : (record.publishMode ?? "draft");

  const payload = buildPublishedCatalogWebhookPayload({
    record,
    draft,
    productId: record.publishedProductId,
    slug,
    mode,
    heroImage,
    imageRows,
    category: matchedCat,
    collections,
    runtime: rt,
  });

  return { payload, mode, slug };
}

/**
 * Builds the enriched `schemaVersion: "2.0"` ShiftNStyle catalog payload emitted on
 * `ticket.published_live` / `ticket.published_draft` webhooks, direct storefront sync, and
 * `GET /api/v1/ingest/products/[ticketId]`, while preserving all `v1` top-level keys.
 */
export function buildPublishedCatalogWebhookPayload(params: {
  record: PendingProductRecord;
  draft: CatalogProductDraft;
  productId: string;
  slug: string;
  mode: "live" | "draft";
  heroImage: string;
  imageRows: Array<{ url: string; alt: string; sort_order: number }>;
  category?: { id: string; slug: string; name: string } | null;
  collections?: Array<{ id: string; slug: string; name: string }>;
  runtime: ResolvedStudioRuntime;
}): Record<string, unknown> {
  const {
    record,
    draft,
    productId,
    slug,
    mode,
    heroImage,
    imageRows,
    category,
    collections = [],
    runtime,
  } = params;
  const primarySku = draft.variants[0]?.sku ?? record.ticketId;
  const promotedRefs = imageRows.map((img) => img.url);
  const storefrontBase = runtime.config.storefrontUrl.replace(/\/+$/, "");

  const collectionIds = Array.isArray(draft.collection_ids) ? draft.collection_ids : [];
  const colById = new Map(collections.map((c) => [c.id, c]));
  const resolvedCollections = collectionIds
    .map((id) => colById.get(id))
    .filter((c): c is { id: string; slug: string; name: string } => Boolean(c))
    .map((c) => ({ id: c.id, slug: c.slug, name: c.name }));
  const collectionSlugs = Array.from(new Set(resolvedCollections.map((c) => c.slug)));

  const attributesWithLink: Record<string, string> = {
    ...(draft.attributes ?? {}),
    shiftstudio_ticket_id: record.ticketId,
  };

  return {
    // v1 backward-compatible top-level summary fields
    schemaVersion: "2.0",
    ticketId: record.ticketId,
    deqxTicketUuid: record.deqxTicketUuid,
    sourceType: record.sourceType,
    productId,
    slug,
    title: draft.title.trim(),
    base_price: draft.base_price,
    currency: draft.currency || runtime.config.defaultCurrency,
    heroImage,
    galleryImages: promotedRefs,
    primarySku,
    mode,
    storefrontPath: `/products/${slug}`,
    storefrontUrl: storefrontBase ? `${storefrontBase}/products/${slug}` : null,
    // v2 complete 1:1 shiftnstyle catalog object
    product: {
      id: productId,
      target_product_id: record.sourcePayload?.storefrontSync?.remoteProductId ?? null,
      slug,
      title: draft.title.trim(),
      subtitle: draft.subtitle?.trim() || null,
      description: draft.description.trim() || null,
      brand: draft.brand?.trim() || runtime.config.brandName,
      category_id: category?.id ?? draft.category_id ?? null,
      category_slug:
        category?.slug ??
        draft.suggested_category_slug ??
        (record.productCategory ? slugifyText(record.productCategory) : null),
      category_name: category?.name ?? draft.suggested_category_name ?? record.productCategory,
      base_price: draft.base_price,
      compare_at_price:
        draft.compare_at_price && draft.compare_at_price > 0
          ? draft.compare_at_price
          : null,
      currency: draft.currency || runtime.config.defaultCurrency,
      hero_image: heroImage,
      hero_image_url: resolveFetchableMediaRef(heroImage, runtime),
      is_active: mode === "live",
      is_featured: false,
      tags: draft.tags ?? [],
      attributes: attributesWithLink,
      meta_title: draft.meta_title?.trim() || null,
      meta_description: draft.meta_description?.trim() || null,
      images: imageRows.map((img) => ({
        url: img.url,
        publicUrl: resolveFetchableMediaRef(img.url, runtime),
        alt: img.alt,
        sort_order: img.sort_order,
      })),
      options: (draft.options ?? []).map((opt, idx) => ({
        name: opt.name.trim(),
        values: opt.values,
        position: typeof opt.position === "number" ? opt.position : idx,
      })),
      variants: draft.variants.map((v) => ({
        sku: v.sku.trim(),
        option_values: v.option_values ?? {},
        price: v.price !== null && v.price !== undefined ? v.price : null,
        compare_at_price:
          v.compare_at_price !== null && v.compare_at_price !== undefined
            ? v.compare_at_price
            : null,
        stock: Math.max(0, Math.floor(v.stock)),
        low_stock_threshold: Math.max(0, Math.floor(v.low_stock_threshold ?? 5)),
        is_active: v.is_active !== false,
      })),
      collection_ids: collectionIds,
      collection_slugs: collectionSlugs,
      collections: resolvedCollections,
      faqs: (draft.faqs ?? []).map((faq, idx) => ({
        question: faq.question.trim(),
        answer: faq.answer.trim(),
        sort_order: typeof faq.sort_order === "number" ? faq.sort_order : idx,
      })),
      source_ticket_id: record.ticketId,
      published_at: record.publishedAt ?? new Date().toISOString(),
    },
    syncOptions: {
      autoCreateCategory: runtime.config.storefrontSyncAutoCreateCategory,
      defaultCategorySlug: runtime.config.storefrontSyncDefaultCategorySlug,
      preserveStockOnUpdate: runtime.config.storefrontSyncPreserveStockOnUpdate,
    },
    externalMetadata: record.sourcePayload?.ingest?.externalMetadata ?? null,
  };
}

