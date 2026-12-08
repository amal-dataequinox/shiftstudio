import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { signWebhookPayload } from "@/lib/crypto.server";
import {
  getResolvedStudioRuntime,
  type ResolvedStudioRuntime,
} from "@/lib/settings.server";
import { isGenuineServiceRoleKey } from "@/lib/supabase/server";
import { recordWebhookDelivery } from "@/lib/webhooks.server";
import { upsertCatalogTaxonomyBySlug } from "./store.server";
import {
  slugifyText,
  type PendingProductRecord,
  type StorefrontSyncAction,
  type StorefrontSyncMeta,
  type StorefrontSyncMode,
} from "./types";
import { assertSafeImageUrl } from "./url-safety.server";

export interface OutboundCatalogImage {
  url: string;
  publicUrl: string;
  alt: string;
  sort_order: number;
}

export interface OutboundCatalogVariant {
  sku: string;
  option_values: Record<string, string>;
  price: number | null;
  compare_at_price: number | null;
  stock: number;
  low_stock_threshold: number;
  is_active: boolean;
}

export interface OutboundCatalogProduct {
  id: string;
  target_product_id?: string | null;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  brand: string | null;
  category_id: string | null;
  category_slug: string | null;
  category_name: string | null;
  base_price: number;
  compare_at_price: number | null;
  currency: string;
  hero_image: string;
  hero_image_url: string;
  is_active: boolean;
  is_featured: boolean;
  tags: string[];
  attributes: Record<string, string>;
  meta_title: string | null;
  meta_description: string | null;
  images: OutboundCatalogImage[];
  options: Array<{ name: string; values: string[]; position: number }>;
  variants: OutboundCatalogVariant[];
  collection_ids: string[];
  collection_slugs?: string[];
  collections?: Array<{ id: string; slug: string; name: string }>;
  faqs: Array<{ question: string; answer: string; sort_order: number }>;
  source_ticket_id: string;
  published_at: string;
}

export interface StorefrontUpsertOptions {
  autoCreateCategory: boolean;
  defaultCategorySlug?: string;
  preserveStockOnUpdate: boolean;
  brandName: string;
  storefrontUrl: string;
  targetProductId?: string | null;
}

export interface StorefrontUpsertResult {
  action: "created" | "updated";
  remoteProductId: string;
  remoteSlug: string;
  remoteUrl: string | null;
  remoteCategorySlug: string | null;
  warnings: string[];
}

interface CachedAuthSession {
  accessToken: string;
  expiresAtMs: number;
  userId: string;
}

const sessionCache = new Map<string, CachedAuthSession>();

export function clearShiftNStyleSessionCache(): void {
  sessionCache.clear();
}

function sessionCacheKey(
  url: string,
  anonKey: string,
  email: string,
  password: string,
): string {
  return crypto
    .createHash("sha256")
    .update(`${url}|${anonKey}|${email.toLowerCase()}|${password}`, "utf8")
    .digest("hex");
}

export function buildStorefrontProductUrl(
  storefrontUrl: string | null | undefined,
  slug: string,
): string | null {
  const base = (storefrontUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return null;
  return `${base}/products/${slug}`;
}

function isLocalhostHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "[::1]"
  );
}

/**
 * Ensures every catalog image pushed to remote ShiftNStyle is a public absolute `https://` URL.
 * Blocks local dev `/api/media/...`, `localhost`, and inline `data:` URLs that would break on live storefronts.
 */
export function validatePublicCatalogImageUrls(
  heroUrl: string,
  images: Array<{ url: string; publicUrl?: string; alt: string; sort_order: number }>,
): { heroPublicUrl: string; imageUrls: Array<{ url: string; alt: string; sort_order: number }> } {
  const checkOne = (raw: string | undefined, label: string): string => {
    const clean = (raw ?? "").trim();
    if (!clean) {
      throw new Error(`Storefront sync blocked: ${label} image URL is empty.`);
    }
    if (/^data:/i.test(clean)) {
      throw new Error(`Storefront sync blocked: ${label} cannot be an inline data: URL.`);
    }
    if (clean.startsWith("/")) {
      throw new Error(
        `Storefront sync blocked: ${label} uses a local relative path ("${clean.slice(0, 60)}"). Publish from Supabase Storage or S3/CloudFront so shiftnstyle.com can load it.`,
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(clean);
    } catch {
      throw new Error(
        `Storefront sync blocked: ${label} is not a valid absolute URL ("${clean.slice(0, 60)}").`,
      );
    }
    if (parsed.protocol !== "https:") {
      throw new Error(
        `Storefront sync blocked: ${label} must use https:// (got "${parsed.protocol}").`,
      );
    }
    if (isLocalhostHost(parsed.hostname)) {
      throw new Error(
        `Storefront sync blocked: ${label} points to localhost ("${parsed.hostname}"), which shiftnstyle.com cannot load.`,
      );
    }
    return parsed.toString();
  };

  const heroPublicUrl = checkOne(heroUrl, "hero");
  const imageUrls = images.map((img, idx) => ({
    url: checkOne(img.publicUrl || img.url, `gallery image #${idx + 1}`),
    alt: img.alt,
    sort_order: typeof img.sort_order === "number" ? img.sort_order : idx,
  }));

  if (imageUrls.length === 0) {
    imageUrls.push({ url: heroPublicUrl, alt: "Product image", sort_order: 0 });
  }

  return { heroPublicUrl, imageUrls };
}

function validateRemoteSupabaseUrl(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/\/+$/, "");
  if (!clean) {
    throw new Error("ShiftNStyle Supabase URL is not configured.");
  }
  const allowLocalHttp =
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean);
  if (!allowLocalHttp) {
    assertSafeImageUrl(`${clean}/rest/v1/`, "");
  }
  return clean;
}

function isJwtExpiredError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /jwt expired|invalid jwt|token is expired|401|pgrst301/i.test(msg);
}

async function createShiftNStyleSupabaseClient(
  runtime: ResolvedStudioRuntime,
  opts?: { forceFreshAuth?: boolean },
): Promise<{ client: any; userId: string | null; email: string | null; url: string }> {
  const mode = runtime.config.storefrontSyncMode;
  const url = validateRemoteSupabaseUrl(runtime.config.storefrontSyncSupabaseUrl);

  if (mode === "supabase_service_role") {
    const serviceKey = runtime.secrets.storefrontSyncServiceKey?.trim() ?? "";
    if (!serviceKey) {
      throw new Error(
        "ShiftNStyle Service Role key is missing. Add it in Settings or switch to Admin/Staff Login mode.",
      );
    }
    if (!isGenuineServiceRoleKey(serviceKey)) {
      throw new Error(
        "The configured ShiftNStyle key is NOT a genuine service_role / sb_secret_ key (it appears to be an anon/publishable key). Switch to 'Direct Supabase — Admin/Staff Login' mode for zero-code Lovable Cloud sync.",
      );
    }
    const client = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    return { client, userId: null, email: null, url };
  }

  if (mode === "supabase_admin_auth") {
    const anonKey = runtime.secrets.storefrontSyncAnonKey?.trim() ?? "";
    const email = runtime.config.storefrontSyncAdminEmail?.trim() ?? "";
    const password = runtime.secrets.storefrontSyncAdminPassword ?? "";

    if (!anonKey) {
      throw new Error("ShiftNStyle Supabase Publishable / Anon key is missing.");
    }
    if (!email || !password) {
      throw new Error(
        "ShiftNStyle admin/staff email and password are required for Direct Supabase Login sync.",
      );
    }

    const cacheKey = sessionCacheKey(url, anonKey, email, password);
    const cached = !opts?.forceFreshAuth ? sessionCache.get(cacheKey) : undefined;
    let accessToken = "";
    let userId = "";

    if (cached && cached.expiresAtMs > Date.now() + 60_000) {
      accessToken = cached.accessToken;
      userId = cached.userId;
    } else {
      const authClient = createClient(url, anonKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      });
      const { data, error } = await authClient.auth.signInWithPassword({
        email,
        password,
      });
      if (error || !data?.session?.access_token || !data?.user?.id) {
        sessionCache.delete(cacheKey);
        throw new Error(
          `ShiftNStyle sign-in failed for "${email}": ${error?.message ?? "invalid credentials"}`,
        );
      }
      accessToken = data.session.access_token;
      userId = data.user.id;
      const expiresAtMs = data.session.expires_at
        ? data.session.expires_at * 1000
        : Date.now() + 45 * 60_000;
      sessionCache.set(cacheKey, { accessToken, expiresAtMs, userId });
    }

    const authedClient = createClient(url, anonKey, {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    return { client: authedClient, userId, email, url };
  }

  throw new Error(`Mode "${mode}" does not use a direct Supabase client.`);
}

async function resolveRemoteCategory(
  db: any,
  product: OutboundCatalogProduct,
  opts: StorefrontUpsertOptions,
  warnings: string[],
): Promise<{ id: string | null; slug: string | null }> {
  const desiredSlug = slugifyText(
    product.category_slug || product.category_name || "",
  );
  const desiredName = (product.category_name || product.category_slug || "")
    .trim()
    .slice(0, 120);

  if (desiredSlug && desiredSlug !== "product") {
    const { data: exact, error } = await db
      .from("categories")
      .select("id, slug")
      .eq("slug", desiredSlug)
      .maybeSingle();
    if (error) {
      throw new Error(`ShiftNStyle category lookup failed: ${error.message}`);
    }
    if (exact?.id) {
      return { id: String(exact.id), slug: String(exact.slug) };
    }

    if (opts.autoCreateCategory && desiredName) {
      const { data: created, error: insErr } = await db
        .from("categories")
        .insert({
          slug: desiredSlug,
          name: desiredName,
          description: `${desiredName} curated collection at ${opts.brandName}.`,
          is_active: true,
          sort_order: 95,
          meta_title: `${desiredName} | ${opts.brandName}`,
          meta_description: `Shop ${desiredName} at ${opts.brandName}.`,
        })
        .select("id, slug")
        .single();
      if (!insErr && created?.id) {
        return { id: String(created.id), slug: String(created.slug) };
      }
      // Race-safe fallback: re-select if created concurrently
      const { data: retry } = await db
        .from("categories")
        .select("id, slug")
        .eq("slug", desiredSlug)
        .maybeSingle();
      if (retry?.id) {
        return { id: String(retry.id), slug: String(retry.slug) };
      }
      warnings.push(
        `Could not auto-create category "${desiredName}" (${insErr?.message ?? "unknown"}); using fallback category.`,
      );
    }
  }

  const fallbackSlug = slugifyText(opts.defaultCategorySlug || "");
  if (fallbackSlug && fallbackSlug !== "product") {
    const { data: fb } = await db
      .from("categories")
      .select("id, slug")
      .eq("slug", fallbackSlug)
      .maybeSingle();
    if (fb?.id) {
      if (desiredSlug && desiredSlug !== fallbackSlug) {
        warnings.push(
          `Category "${desiredSlug}" not found on ShiftNStyle; assigned fallback "${fb.slug}" so product stays visible on /shop.`,
        );
      }
      return { id: String(fb.id), slug: String(fb.slug) };
    }
  }

  const { data: firstActive } = await db
    .from("categories")
    .select("id, slug")
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .limit(1);
  if (Array.isArray(firstActive) && firstActive[0]?.id) {
    warnings.push(
      `Assigned first active category "${firstActive[0].slug}" so product stays visible in ShiftNStyle's inner-joined storefront query.`,
    );
    return {
      id: String(firstActive[0].id),
      slug: String(firstActive[0].slug),
    };
  }

  warnings.push(
    "No active category exists on ShiftNStyle; product saved with null category_id (will be hidden on /shop until assigned a category).",
  );
  return { id: null, slug: null };
}

async function resolveUniqueRemoteSlug(
  db: any,
  desiredSlug: string,
  ticketId: string,
  existingProductId: string | null,
  warnings: string[],
): Promise<string> {
  const base = slugifyText(desiredSlug || ticketId);
  const shortTicket = ticketId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(-6) || "sns";

  const isFree = async (candidate: string): Promise<boolean> => {
    const { data, error } = await db
      .from("products")
      .select("id")
      .eq("slug", candidate)
      .maybeSingle();
    if (error) throw new Error(`Slug availability check failed: ${error.message}`);
    if (!data?.id) return true;
    return Boolean(existingProductId && String(data.id) === existingProductId);
  };

  if (await isFree(base)) return base;

  for (let i = 2; i <= 12; i += 1) {
    const candidate = `${base.slice(0, 134)}-${i}`;
    if (await isFree(candidate)) {
      warnings.push(
        `Slug "${base}" already belongs to another product on ShiftNStyle; synced as "${candidate}".`,
      );
      return candidate;
    }
  }

  const fallback = `${base.slice(0, 126)}-${shortTicket}-${Date.now().toString(36).slice(-3)}`;
  warnings.push(
    `Slug "${base}" already belongs to another product on ShiftNStyle; synced as "${fallback}".`,
  );
  return fallback;
}

async function resolveUniqueRemoteSku(
  db: any,
  desiredSku: string,
  remoteProductId: string,
  ticketId: string,
  warnings: string[],
): Promise<string> {
  const clean = desiredSku.trim() || `${ticketId}-V1`;
  const shortTicket = ticketId
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(-4) || "SNS";

  const isAvailable = async (candidate: string): Promise<boolean> => {
    const { data, error } = await db
      .from("product_variants")
      .select("id, product_id")
      .eq("sku", candidate)
      .maybeSingle();
    if (error) throw new Error(`SKU uniqueness check failed: ${error.message}`);
    if (!data?.id) return true;
    return String(data.product_id) === remoteProductId;
  };

  if (await isAvailable(clean)) return clean;

  const tagged = `${clean}-${shortTicket}`;
  if (await isAvailable(tagged)) {
    warnings.push(`SKU "${clean}" collided on ShiftNStyle; saved as "${tagged}".`);
    return tagged;
  }

  for (let i = 2; i <= 10; i += 1) {
    const candidate = `${tagged}-${i}`;
    if (await isAvailable(candidate)) {
      warnings.push(`SKU "${clean}" collided on ShiftNStyle; saved as "${candidate}".`);
      return candidate;
    }
  }

  const unique = `${tagged}-${Date.now().toString(36).toUpperCase().slice(-3)}`;
  warnings.push(`SKU "${clean}" collided on ShiftNStyle; saved as "${unique}".`);
  return unique;
}

/**
 * Pure, FK-safe upsert of a ShiftStudio v2.0 catalog product into ShiftNStyle's Supabase DB.
 * - Resolves categories & collections by slug (never relies on cross-DB UUID equality).
 * - Preserves storefront-owned fields (`commission_percent`, `is_featured`, `rating_avg`, `rating_count`).
 * - Upserts `product_variants` by `sku` (preserving UUIDs for `cart_items`/`order_items`/`stock_movements`)
 *   and soft-deactivates removed variants instead of hard-deleting.
 * - Preserves live ShiftNStyle variant `stock` on update when `preserveStockOnUpdate` is enabled.
 * - Rolls back freshly created parent `products` row if any child insert fails.
 */
export async function upsertProductIntoShiftNStyleDb(
  db: any,
  product: OutboundCatalogProduct,
  opts: StorefrontUpsertOptions,
): Promise<StorefrontUpsertResult> {
  const warnings: string[] = [];
  const { heroPublicUrl, imageUrls } = validatePublicCatalogImageUrls(
    product.hero_image_url || product.hero_image,
    product.images ?? [],
  );

  const ticketId = product.source_ticket_id.trim();
  const category = await resolveRemoteCategory(db, product, opts, warnings);

  // Locate existing remote product deterministically without altering ShiftNStyle's schema
  let existingRow: { id: string; slug: string; attributes: Record<string, unknown> | null } | null =
    null;
  const preferredTargetId = opts.targetProductId || product.target_product_id || null;

  if (preferredTargetId) {
    const { data } = await db
      .from("products")
      .select("id, slug, attributes")
      .eq("id", preferredTargetId)
      .maybeSingle();
    if (data?.id) {
      existingRow = {
        id: String(data.id),
        slug: String(data.slug),
        attributes: (data.attributes as Record<string, unknown> | null) ?? null,
      };
    }
  }

  if (!existingRow && ticketId) {
    const { data } = await db
      .from("products")
      .select("id, slug, attributes")
      .filter("attributes->>shiftstudio_ticket_id", "eq", ticketId)
      .maybeSingle();
    if (data?.id) {
      existingRow = {
        id: String(data.id),
        slug: String(data.slug),
        attributes: (data.attributes as Record<string, unknown> | null) ?? null,
      };
    }
  }

  if (!existingRow && product.slug) {
    const { data } = await db
      .from("products")
      .select("id, slug, attributes")
      .eq("slug", slugifyText(product.slug))
      .maybeSingle();
    if (data?.id) {
      const attrs = (data.attributes as Record<string, unknown> | null) ?? null;
      if (attrs?.shiftstudio_ticket_id === ticketId) {
        existingRow = {
          id: String(data.id),
          slug: String(data.slug),
          attributes: attrs,
        };
      }
    }
  }

  const remoteSlug = await resolveUniqueRemoteSlug(
    db,
    product.slug || product.title,
    ticketId,
    existingRow?.id ?? null,
    warnings,
  );

  const mergedAttributes: Record<string, string> = {
    ...(product.attributes ?? {}),
    shiftstudio_ticket_id: ticketId,
  };

  // Omit storefront-owned columns (`commission_percent`, `is_featured`, `rating_avg`, `rating_count`)
  // from updates so manual merchandising edits on shiftnstyle.com are preserved.
  const sharedFields = {
    slug: remoteSlug,
    title: product.title.trim(),
    subtitle: product.subtitle?.trim() || null,
    description: product.description?.trim() || null,
    brand: product.brand?.trim() || opts.brandName,
    category_id: category.id,
    base_price: product.base_price,
    compare_at_price:
      product.compare_at_price && product.compare_at_price > 0
        ? product.compare_at_price
        : null,
    currency: product.currency || "INR",
    hero_image: heroPublicUrl,
    tags: Array.isArray(product.tags) ? product.tags : [],
    attributes: mergedAttributes,
    meta_title: product.meta_title?.trim() || null,
    meta_description: product.meta_description?.trim() || null,
    is_active: Boolean(product.is_active),
  };

  let remoteProductId = existingRow?.id ?? "";
  let createdFresh = false;

  if (existingRow) {
    const { error: updErr } = await db
      .from("products")
      .update(sharedFields)
      .eq("id", existingRow.id);
    if (updErr) {
      throw new Error(`Failed updating product on ShiftNStyle: ${updErr.message}`);
    }
    remoteProductId = existingRow.id;
  } else {
    const { data: inserted, error: insErr } = await db
      .from("products")
      .insert({ ...sharedFields, is_featured: false })
      .select("id")
      .single();
    if (insErr || !inserted?.id) {
      throw new Error(
        `Failed creating product on ShiftNStyle: ${insErr?.message ?? "unknown error"}`,
      );
    }
    remoteProductId = String(inserted.id);
    createdFresh = true;
  }

  try {
    // 1. Replace product_images, product_options, product_collections, product_faqs on update
    if (!createdFresh) {
      const delResults = await Promise.all([
        db.from("product_images").delete().eq("product_id", remoteProductId),
        db.from("product_options").delete().eq("product_id", remoteProductId),
        db.from("product_collections").delete().eq("product_id", remoteProductId),
        db.from("product_faqs").delete().eq("product_id", remoteProductId),
      ]);
      for (const r of delResults) {
        if (r?.error) {
          throw new Error(`Failed refreshing child rows: ${r.error.message}`);
        }
      }
    }

    const { error: imgErr } = await db.from("product_images").insert(
      imageUrls.map((img, idx) => ({
        product_id: remoteProductId,
        url: img.url,
        alt: img.alt,
        sort_order: typeof img.sort_order === "number" ? img.sort_order : idx,
      })),
    );
    if (imgErr) throw new Error(`product_images sync failed: ${imgErr.message}`);

    if (product.options?.length) {
      const { error: optErr } = await db.from("product_options").insert(
        product.options.map((opt, idx) => ({
          product_id: remoteProductId,
          name: opt.name.trim(),
          values: opt.values.map((v) => v.trim()).filter(Boolean),
          position: typeof opt.position === "number" ? opt.position : idx,
        })),
      );
      if (optErr) throw new Error(`product_options sync failed: ${optErr.message}`);
    }

    // 2. FK-safe variant upsert by SKU (preserves variant UUIDs for cart/orders/stock_movements)
    const existingVarRes = createdFresh
      ? { data: [], error: null }
      : await db
          .from("product_variants")
          .select("id, sku, stock, is_active")
          .eq("product_id", remoteProductId);
    if (existingVarRes.error) {
      throw new Error(
        `Failed reading existing ShiftNStyle variants: ${existingVarRes.error.message}`,
      );
    }

    const existingVars: Array<{
      id: string;
      sku: string | null;
      stock: number;
      is_active: boolean;
    }> = Array.isArray(existingVarRes.data) ? existingVarRes.data : [];

    const existingBySku = new Map<string, (typeof existingVars)[number]>();
    for (const v of existingVars) {
      if (v.sku?.trim()) existingBySku.set(v.sku.trim().toLowerCase(), v);
    }

    const touchedIds = new Set<string>();
    for (let i = 0; i < product.variants.length; i += 1) {
      const incoming = product.variants[i];
      const rawSku = incoming.sku.trim() || `${ticketId}-V${i + 1}`;
      const match = existingBySku.get(rawSku.toLowerCase());

      if (match) {
        touchedIds.add(match.id);
        const updateRow: Record<string, unknown> = {
          option_values: incoming.option_values ?? {},
          price: incoming.price !== null && incoming.price !== undefined ? incoming.price : null,
          compare_at_price:
            incoming.compare_at_price !== null && incoming.compare_at_price !== undefined
              ? incoming.compare_at_price
              : null,
          low_stock_threshold: Math.max(0, Math.floor(incoming.low_stock_threshold ?? 5)),
          is_active: incoming.is_active !== false,
        };
        if (!opts.preserveStockOnUpdate) {
          updateRow.stock = Math.max(0, Math.floor(incoming.stock));
        }
        const { error: vUpdErr } = await db
          .from("product_variants")
          .update(updateRow)
          .eq("id", match.id);
        if (vUpdErr) {
          throw new Error(`product_variants update failed (${rawSku}): ${vUpdErr.message}`);
        }
      } else {
        const safeSku = await resolveUniqueRemoteSku(
          db,
          rawSku,
          remoteProductId,
          ticketId,
          warnings,
        );
        const { data: insertedVar, error: vInsErr } = await db
          .from("product_variants")
          .insert({
            product_id: remoteProductId,
            sku: safeSku,
            option_values: incoming.option_values ?? {},
            price:
              incoming.price !== null && incoming.price !== undefined
                ? incoming.price
                : null,
            compare_at_price:
              incoming.compare_at_price !== null && incoming.compare_at_price !== undefined
                ? incoming.compare_at_price
                : null,
            stock: Math.max(0, Math.floor(incoming.stock)),
            low_stock_threshold: Math.max(0, Math.floor(incoming.low_stock_threshold ?? 5)),
            is_active: incoming.is_active !== false,
          })
          .select("id")
          .single();
        if (vInsErr) {
          throw new Error(`product_variants insert failed (${safeSku}): ${vInsErr.message}`);
        }
        if (insertedVar?.id) touchedIds.add(String(insertedVar.id));
      }
    }

    // Soft-deactivate removed variants rather than deleting them (FK safety for existing orders/carts)
    for (const prev of existingVars) {
      if (!touchedIds.has(prev.id) && prev.is_active) {
        const { error: deactErr } = await db
          .from("product_variants")
          .update({ is_active: false })
          .eq("id", prev.id);
        if (deactErr) {
          warnings.push(
            `Could not deactivate removed variant "${prev.sku ?? prev.id}": ${deactErr.message}`,
          );
        }
      }
    }

    // 3. Resolve collections strictly by slug
    const wantedColSlugs = Array.from(
      new Set(
        [
          ...(product.collection_slugs ?? []),
          ...(product.collections ?? []).map((c) => c.slug),
        ]
          .map((s) => slugifyText(s))
          .filter((s) => Boolean(s) && s !== "product"),
      ),
    );
    if (wantedColSlugs.length > 0) {
      const { data: remoteCols, error: colLookupErr } = await db
        .from("collections")
        .select("id, slug")
        .in("slug", wantedColSlugs);
      if (colLookupErr) {
        throw new Error(`collections lookup failed: ${colLookupErr.message}`);
      }
      const matchedCols: Array<{ id: string; slug: string }> = Array.isArray(remoteCols)
        ? remoteCols.map((c: any) => ({ id: String(c.id), slug: String(c.slug) }))
        : [];
      const foundSet = new Set(matchedCols.map((c) => c.slug));
      const missing = wantedColSlugs.filter((s) => !foundSet.has(s));
      if (missing.length > 0) {
        warnings.push(
          `Skipped collection slug(s) not found on ShiftNStyle: ${missing.join(", ")} (click 'Pull Categories & Collections' in Settings to match live collections).`,
        );
      }
      if (matchedCols.length > 0) {
        const { error: colInsErr } = await db.from("product_collections").insert(
          matchedCols.map((c, idx) => ({
            product_id: remoteProductId,
            collection_id: c.id,
            sort_order: idx,
          })),
        );
        if (colInsErr) {
          throw new Error(`product_collections sync failed: ${colInsErr.message}`);
        }
      }
    }

    // 4. Insert product FAQs
    if (product.faqs?.length) {
      const { error: faqErr } = await db.from("product_faqs").insert(
        product.faqs.map((faq, idx) => ({
          product_id: remoteProductId,
          question: faq.question.trim(),
          answer: faq.answer.trim(),
          sort_order: typeof faq.sort_order === "number" ? faq.sort_order : idx,
        })),
      );
      if (faqErr) throw new Error(`product_faqs sync failed: ${faqErr.message}`);
    }
  } catch (childErr) {
    if (createdFresh && remoteProductId) {
      await db.from("products").delete().eq("id", remoteProductId).catch(() => undefined);
    }
    throw childErr;
  }

  return {
    action: createdFresh ? "created" : "updated",
    remoteProductId,
    remoteSlug,
    remoteUrl: buildStorefrontProductUrl(opts.storefrontUrl, remoteSlug),
    remoteCategorySlug: category.slug,
    warnings,
  };
}

async function sendSignedStorefrontWebhook(params: {
  event: "ticket.published_live" | "ticket.published_draft" | "ticket.status_updated" | "webhook.test";
  payload: Record<string, unknown>;
  runtime: ResolvedStudioRuntime;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  status: number | null;
  body: Record<string, unknown> | null;
  snippet: string | null;
  error: string | null;
  attempts: number;
  durationMs: number;
  deliveryId: string;
}> {
  const { event, payload, runtime } = params;
  const fetchFn = params.fetchImpl ?? fetch;
  const targetUrl = runtime.config.storefrontSyncWebhookUrl.trim();
  if (!targetUrl) {
    throw new Error("ShiftNStyle webhook URL is not configured.");
  }
  const allowLocalHttp =
    process.env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(targetUrl);
  if (!allowLocalHttp) {
    assertSafeImageUrl(targetUrl, "");
  }

  const deliveryId = crypto.randomUUID();
  const envelope = {
    id: deliveryId,
    event,
    source: "ShiftStudio",
    store: runtime.config.storeName,
    timestamp: new Date().toISOString(),
    data: payload,
  };
  const rawBody = JSON.stringify(envelope);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "ShiftStudio-StorefrontSync/2.0",
    "X-ShiftStudio-Event": event,
    "X-ShiftStudio-Delivery": deliveryId,
  };
  const secret = runtime.secrets.storefrontSyncWebhookSecret?.trim();
  if (secret) {
    headers["X-ShiftStudio-Signature"] = signWebhookPayload(rawBody, secret);
  }

  const maxAttempts = event === "webhook.test" ? 1 : 2;
  const startedAt = Date.now();
  let lastStatus: number | null = null;
  let lastSnippet: string | null = null;
  let lastErr: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchFn(targetUrl, {
        method: "POST",
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(15_000),
      });
      lastStatus = res.status;
      const text = await res.text();
      lastSnippet = text.slice(0, 300) || null;
      let parsedBody: Record<string, unknown> | null = null;
      try {
        const json = JSON.parse(text);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          parsedBody = json as Record<string, unknown>;
        }
      } catch {
        parsedBody = null;
      }

      if (res.ok) {
        return {
          ok: true,
          status: res.status,
          body: parsedBody,
          snippet: lastSnippet,
          error: null,
          attempts: attempt,
          durationMs: Date.now() - startedAt,
          deliveryId,
        };
      }

      lastErr =
        (typeof parsedBody?.error === "string" && parsedBody.error) ||
        `HTTP ${res.status}${lastSnippet ? `: ${lastSnippet.slice(0, 140)}` : ""}`;

      // Fail fast on 4xx (except 429 rate-limit)
      if (res.status < 500 && res.status !== 429) {
        return {
          ok: false,
          status: res.status,
          body: parsedBody,
          snippet: lastSnippet,
          error: lastErr,
          attempts: attempt,
          durationMs: Date.now() - startedAt,
          deliveryId,
        };
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }

  return {
    ok: false,
    status: lastStatus,
    body: null,
    snippet: lastSnippet,
    error: lastErr ?? "ShiftNStyle webhook delivery failed.",
    attempts: maxAttempts,
    durationMs: Date.now() - startedAt,
    deliveryId,
  };
}

/**
 * Syncs an approved ShiftStudio product to live `https://shiftnstyle.com` using the configured mode.
 * Never throws — returns a structured `StorefrontSyncMeta` so local publish always stays committed.
 */
export async function syncProductToShiftNStyle(params: {
  record: PendingProductRecord;
  webhookPayload: Record<string, unknown>;
  mode: "live" | "draft";
  runtime?: ResolvedStudioRuntime;
  forceOverwriteStock?: boolean;
  isManualTrigger?: boolean;
  deps?: {
    fetchImpl?: typeof fetch;
    skipAuditLog?: boolean;
  };
}): Promise<StorefrontSyncMeta | null> {
  const runtime = params.runtime ?? (await getResolvedStudioRuntime());
  const syncMode: StorefrontSyncMode = runtime.config.storefrontSyncMode;
  const prev = params.record.sourcePayload?.storefrontSync ?? null;
  const nowIso = new Date().toISOString();

  if (syncMode === "disabled") {
    return prev;
  }

  if (
    params.mode === "draft" &&
    !runtime.config.storefrontSyncPushDrafts &&
    !params.isManualTrigger
  ) {
    return {
      mode: syncMode,
      status: "skipped",
      action: "skipped",
      remoteProductId: prev?.remoteProductId ?? null,
      remoteSlug: prev?.remoteSlug ?? null,
      remoteUrl: prev?.remoteUrl ?? null,
      remoteCategorySlug: prev?.remoteCategorySlug ?? null,
      syncedIsActive: prev?.syncedIsActive ?? null,
      attempts: prev?.attempts ?? 0,
      httpStatus: null,
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      lastAttemptAt: nowIso,
      lastError: null,
      warnings: ["Draft sync is disabled in Settings (use 'Push to ShiftNStyle' to push manually)."],
    };
  }

  const product = params.webhookPayload.product as OutboundCatalogProduct | undefined;
  if (!product) {
    return {
      mode: syncMode,
      status: "failed",
      action: "skipped",
      remoteProductId: prev?.remoteProductId ?? null,
      remoteSlug: prev?.remoteSlug ?? null,
      remoteUrl: prev?.remoteUrl ?? null,
      remoteCategorySlug: prev?.remoteCategorySlug ?? null,
      syncedIsActive: prev?.syncedIsActive ?? null,
      attempts: (prev?.attempts ?? 0) + 1,
      httpStatus: null,
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      lastAttemptAt: nowIso,
      lastError: "Missing v2.0 product object in publish payload.",
    };
  }

  const startedAt = Date.now();
  const eventName =
    params.mode === "live" ? "ticket.published_live" : "ticket.published_draft";
  const targetLabel =
    syncMode === "webhook"
      ? runtime.config.storefrontSyncWebhookUrl
      : `${runtime.config.storefrontSyncSupabaseUrl} (${syncMode})`;

  try {
    if (syncMode === "webhook") {
      // Pre-flight guard before pushing over network
      validatePublicCatalogImageUrls(
        product.hero_image_url || product.hero_image,
        product.images ?? [],
      );
      const res = await sendSignedStorefrontWebhook({
        event: eventName,
        payload: params.webhookPayload,
        runtime,
        fetchImpl: params.deps?.fetchImpl,
      });

      if (!params.deps?.skipAuditLog) {
        await recordWebhookDelivery({
          id: res.deliveryId,
          eventType: `shiftnstyle.${eventName}`,
          targetUrl: targetLabel,
          httpStatus: res.status,
          ok: res.ok,
          durationMs: res.durationMs,
          payloadSummary: {
            ticketId: params.record.ticketId,
            slug: product.slug,
            mode: params.mode,
            syncMode,
          },
          responseSnippet: res.snippet,
          error: res.error,
          deliveredAt: nowIso,
        });
      }

      if (!res.ok) {
        return {
          mode: syncMode,
          status: "failed",
          action: "skipped",
          remoteProductId: prev?.remoteProductId ?? null,
          remoteSlug: prev?.remoteSlug ?? null,
          remoteUrl: prev?.remoteUrl ?? null,
          remoteCategorySlug: prev?.remoteCategorySlug ?? null,
          syncedIsActive: prev?.syncedIsActive ?? null,
          attempts: (prev?.attempts ?? 0) + res.attempts,
          httpStatus: res.status,
          lastSyncedAt: prev?.lastSyncedAt ?? null,
          lastAttemptAt: nowIso,
          lastError: res.error ?? "Webhook sync failed.",
        };
      }

      const remoteProductId =
        typeof res.body?.productId === "string"
          ? res.body.productId
          : (prev?.remoteProductId ?? null);
      const remoteSlug =
        typeof res.body?.slug === "string" ? res.body.slug : product.slug;
      const action: StorefrontSyncAction =
        res.body?.action === "updated" ? "updated" : "created";

      return {
        mode: syncMode,
        status: "synced",
        action,
        remoteProductId,
        remoteSlug,
        remoteUrl: buildStorefrontProductUrl(runtime.config.storefrontUrl, remoteSlug),
        remoteCategorySlug: product.category_slug ?? null,
        syncedIsActive: params.mode === "live",
        attempts: (prev?.attempts ?? 0) + res.attempts,
        httpStatus: res.status,
        lastSyncedAt: nowIso,
        lastAttemptAt: nowIso,
        lastError: null,
      };
    }

    // Direct Supabase sync (`supabase_admin_auth` or `supabase_service_role`)
    const upsertOpts: StorefrontUpsertOptions = {
      autoCreateCategory: runtime.config.storefrontSyncAutoCreateCategory,
      defaultCategorySlug: runtime.config.storefrontSyncDefaultCategorySlug,
      preserveStockOnUpdate: params.forceOverwriteStock
        ? false
        : runtime.config.storefrontSyncPreserveStockOnUpdate,
      brandName: runtime.config.brandName,
      storefrontUrl: runtime.config.storefrontUrl,
      targetProductId: prev?.remoteProductId ?? null,
    };

    let result: StorefrontUpsertResult;
    let attemptCount = 1;
    try {
      const { client } = await createShiftNStyleSupabaseClient(runtime);
      result = await upsertProductIntoShiftNStyleDb(client, product, upsertOpts);
    } catch (firstErr) {
      if (syncMode === "supabase_admin_auth" && isJwtExpiredError(firstErr)) {
        attemptCount = 2;
        const { client } = await createShiftNStyleSupabaseClient(runtime, {
          forceFreshAuth: true,
        });
        result = await upsertProductIntoShiftNStyleDb(client, product, upsertOpts);
      } else {
        throw firstErr;
      }
    }

    if (!params.deps?.skipAuditLog) {
      await recordWebhookDelivery({
        id: crypto.randomUUID(),
        eventType: `shiftnstyle.${result.action}`,
        targetUrl: targetLabel,
        httpStatus: 200,
        ok: true,
        durationMs: Date.now() - startedAt,
        payloadSummary: {
          ticketId: params.record.ticketId,
          remoteProductId: result.remoteProductId,
          remoteSlug: result.remoteSlug,
          mode: params.mode,
          syncMode,
          warnings: result.warnings,
        },
        responseSnippet: `${result.action} ${result.remoteSlug} (${result.remoteProductId})`,
        error: null,
        deliveredAt: nowIso,
      });
    }

    return {
      mode: syncMode,
      status: "synced",
      action: result.action,
      remoteProductId: result.remoteProductId,
      remoteSlug: result.remoteSlug,
      remoteUrl: result.remoteUrl,
      remoteCategorySlug: result.remoteCategorySlug,
      syncedIsActive: params.mode === "live",
      attempts: (prev?.attempts ?? 0) + attemptCount,
      httpStatus: 200,
      lastSyncedAt: nowIso,
      lastAttemptAt: nowIso,
      lastError: null,
      warnings: result.warnings.length > 0 ? result.warnings : undefined,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!params.deps?.skipAuditLog) {
      await recordWebhookDelivery({
        id: crypto.randomUUID(),
        eventType: `shiftnstyle.${eventName}`,
        targetUrl: targetLabel,
        httpStatus: null,
        ok: false,
        durationMs: Date.now() - startedAt,
        payloadSummary: {
          ticketId: params.record.ticketId,
          slug: product.slug,
          mode: params.mode,
          syncMode,
        },
        responseSnippet: null,
        error: message,
        deliveredAt: nowIso,
      });
    }

    return {
      mode: syncMode,
      status: "failed",
      action: "skipped",
      remoteProductId: prev?.remoteProductId ?? null,
      remoteSlug: prev?.remoteSlug ?? null,
      remoteUrl: prev?.remoteUrl ?? null,
      remoteCategorySlug: prev?.remoteCategorySlug ?? null,
      syncedIsActive: prev?.syncedIsActive ?? null,
      attempts: (prev?.attempts ?? 0) + 1,
      httpStatus: null,
      lastSyncedAt: prev?.lastSyncedAt ?? null,
      lastAttemptAt: nowIso,
      lastError: message,
    };
  }
}

/**
 * Propagates Live <-> Draft toggles (or soft-deactivate on local delete) to ShiftNStyle.
 * Never hard-deletes remote products so order/cart foreign keys remain intact.
 */
export async function syncProductStatusToShiftNStyle(params: {
  ticketRecord: PendingProductRecord;
  isActive: boolean;
  deactivateOnly?: boolean;
  runtime?: ResolvedStudioRuntime;
}): Promise<StorefrontSyncMeta | null> {
  const runtime = params.runtime ?? (await getResolvedStudioRuntime());
  const syncMode = runtime.config.storefrontSyncMode;
  const prev = params.ticketRecord.sourcePayload?.storefrontSync ?? null;
  if (syncMode === "disabled" || !prev?.remoteProductId) {
    return prev;
  }

  const nowIso = new Date().toISOString();
  const startedAt = Date.now();
  const action: StorefrontSyncAction = params.deactivateOnly
    ? "deactivated"
    : "toggled";
  const targetLabel =
    syncMode === "webhook"
      ? runtime.config.storefrontSyncWebhookUrl
      : `${runtime.config.storefrontSyncSupabaseUrl} (${syncMode})`;

  try {
    if (syncMode === "webhook") {
      const res = await sendSignedStorefrontWebhook({
        event: "ticket.status_updated",
        payload: {
          schemaVersion: "2.0",
          ticketId: params.ticketRecord.ticketId,
          remoteProductId: prev.remoteProductId,
          slug: prev.remoteSlug ?? params.ticketRecord.publishedSlug,
          is_active: params.isActive,
          action,
        },
        runtime,
      });
      await recordWebhookDelivery({
        id: res.deliveryId,
        eventType: "shiftnstyle.status_updated",
        targetUrl: targetLabel,
        httpStatus: res.status,
        ok: res.ok,
        durationMs: res.durationMs,
        payloadSummary: {
          ticketId: params.ticketRecord.ticketId,
          remoteProductId: prev.remoteProductId,
          is_active: params.isActive,
          action,
        },
        responseSnippet: res.snippet,
        error: res.error,
        deliveredAt: nowIso,
      });
      if (!res.ok) throw new Error(res.error ?? "Status webhook failed.");
    } else {
      const runUpdate = async (forceFreshAuth = false) => {
        const { client } = await createShiftNStyleSupabaseClient(runtime, {
          forceFreshAuth,
        });
        const { error } = await client
          .from("products")
          .update({ is_active: Boolean(params.isActive) })
          .eq("id", prev.remoteProductId);
        if (error) throw new Error(error.message);
      };
      try {
        await runUpdate(false);
      } catch (err) {
        if (syncMode === "supabase_admin_auth" && isJwtExpiredError(err)) {
          await runUpdate(true);
        } else {
          throw err;
        }
      }
      await recordWebhookDelivery({
        id: crypto.randomUUID(),
        eventType: "shiftnstyle.status_updated",
        targetUrl: targetLabel,
        httpStatus: 200,
        ok: true,
        durationMs: Date.now() - startedAt,
        payloadSummary: {
          ticketId: params.ticketRecord.ticketId,
          remoteProductId: prev.remoteProductId,
          is_active: params.isActive,
          action,
        },
        responseSnippet: `is_active=${params.isActive}`,
        error: null,
        deliveredAt: nowIso,
      });
    }

    return {
      ...prev,
      mode: syncMode,
      status: "synced",
      action,
      syncedIsActive: params.isActive,
      attempts: (prev.attempts ?? 0) + 1,
      httpStatus: 200,
      lastSyncedAt: nowIso,
      lastAttemptAt: nowIso,
      lastError: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordWebhookDelivery({
      id: crypto.randomUUID(),
      eventType: "shiftnstyle.status_updated",
      targetUrl: targetLabel,
      httpStatus: null,
      ok: false,
      durationMs: Date.now() - startedAt,
      payloadSummary: {
        ticketId: params.ticketRecord.ticketId,
        remoteProductId: prev.remoteProductId,
        is_active: params.isActive,
        action,
      },
      responseSnippet: null,
      error: message,
      deliveredAt: nowIso,
    });

    return {
      ...prev,
      mode: syncMode,
      status: "failed",
      attempts: (prev.attempts ?? 0) + 1,
      lastAttemptAt: nowIso,
      lastError: message,
    };
  }
}

/**
 * Read-only health check for ShiftNStyle Storefront Sync.
 * Verifies authentication + `admin`/`staff` RLS role + live catalog counts without writing rows.
 */
export async function testShiftNStyleConnection(
  runtime?: ResolvedStudioRuntime,
): Promise<{
  ok: boolean;
  mode: StorefrontSyncMode;
  message: string;
  roles?: string[];
  categoriesCount?: number;
  collectionsCount?: number;
  productsCount?: number;
  httpStatus?: number | null;
  durationMs?: number;
}> {
  const rt = runtime ?? (await getResolvedStudioRuntime());
  const mode = rt.config.storefrontSyncMode;

  if (mode === "disabled") {
    return {
      ok: false,
      mode,
      message:
        "ShiftNStyle sync is currently Disabled. Choose a sync mode, save your credentials, and test again.",
    };
  }

  const startedAt = Date.now();
  try {
    if (mode === "webhook") {
      const res = await sendSignedStorefrontWebhook({
        event: "webhook.test",
        payload: { message: "ShiftStudio -> ShiftNStyle connection test ping." },
        runtime: rt,
      });
      return {
        ok: res.ok,
        mode,
        httpStatus: res.status,
        durationMs: res.durationMs,
        message: res.ok
          ? `Webhook reachable (HTTP ${res.status} in ${res.durationMs}ms).`
          : `Webhook failed: ${res.error ?? `HTTP ${res.status}`}`,
      };
    }

    const { client, userId, email, url } = await createShiftNStyleSupabaseClient(rt, {
      forceFreshAuth: true,
    });

    let roles: string[] = [];
    if (mode === "supabase_admin_auth" && userId) {
      const { data: roleRows, error: roleErr } = await client
        .from("user_roles")
        .select("role")
        .eq("user_id", userId);
      if (roleErr) {
        return {
          ok: false,
          mode,
          durationMs: Date.now() - startedAt,
          message: `Signed in as ${email}, but could not verify role in user_roles: ${roleErr.message}`,
        };
      }
      roles = (roleRows ?? []).map((r: any) => String(r.role));
      if (!roles.includes("admin") && !roles.includes("staff")) {
        return {
          ok: false,
          mode,
          roles,
          durationMs: Date.now() - startedAt,
          message: `Signed in as ${email}, but this account lacks 'admin' or 'staff' role on ShiftNStyle (found: ${roles.length ? roles.join(", ") : "none"}). Assign 'staff' or 'admin' role in shiftnstyle.com admin first.`,
        };
      }
    }

    const [catRes, colRes, prodRes] = await Promise.all([
      client.from("categories").select("id", { count: "exact", head: true }),
      client.from("collections").select("id", { count: "exact", head: true }),
      client.from("products").select("id", { count: "exact", head: true }),
    ]);

    const firstErr = catRes.error || colRes.error || prodRes.error;
    if (firstErr) {
      throw new Error(`Catalog read failed: ${firstErr.message}`);
    }

    const host = new URL(url).host;
    const roleText =
      mode === "supabase_admin_auth"
        ? `as ${email} (${roles.join("/")})`
        : "via service_role";

    return {
      ok: true,
      mode,
      roles: roles.length ? roles : undefined,
      categoriesCount: catRes.count ?? 0,
      collectionsCount: colRes.count ?? 0,
      productsCount: prodRes.count ?? 0,
      durationMs: Date.now() - startedAt,
      message: `Connected to ${host} ${roleText} · ${catRes.count ?? 0} categories · ${colRes.count ?? 0} collections · ${prodRes.count ?? 0} products.`,
    };
  } catch (err) {
    return {
      ok: false,
      mode,
      durationMs: Date.now() - startedAt,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Pulls live active categories & collections from ShiftNStyle and upserts them into ShiftStudio by slug.
 */
export async function pullShiftNStyleTaxonomy(
  runtime?: ResolvedStudioRuntime,
): Promise<{
  ok: boolean;
  categoriesSynced: number;
  collectionsSynced: number;
  categories: Array<{ slug: string; name: string }>;
  collections: Array<{ slug: string; name: string }>;
}> {
  const rt = runtime ?? (await getResolvedStudioRuntime());
  const url = validateRemoteSupabaseUrl(rt.config.storefrontSyncSupabaseUrl);
  const mode = rt.config.storefrontSyncMode;

  let client: any;
  if (mode === "supabase_admin_auth" || mode === "supabase_service_role") {
    client = (await createShiftNStyleSupabaseClient(rt)).client;
  } else {
    const anonKey = rt.secrets.storefrontSyncAnonKey?.trim();
    if (!anonKey) {
      throw new Error(
        "Configure ShiftNStyle Supabase URL and Publishable/Anon key before pulling taxonomy.",
      );
    }
    client = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }

  const [catRes, colRes] = await Promise.all([
    client
      .from("categories")
      .select("slug, name, description, sort_order, is_active")
      .order("sort_order", { ascending: true }),
    client
      .from("collections")
      .select("slug, name, description, is_active")
      .order("name", { ascending: true }),
  ]);

  if (catRes.error) {
    throw new Error(`Failed reading ShiftNStyle categories: ${catRes.error.message}`);
  }
  if (colRes.error) {
    throw new Error(`Failed reading ShiftNStyle collections: ${colRes.error.message}`);
  }

  const categories = (catRes.data ?? []).map((c: any) => ({
    slug: String(c.slug),
    name: String(c.name),
    description: c.description ?? null,
    sort_order: typeof c.sort_order === "number" ? c.sort_order : 50,
    is_active: c.is_active !== false,
  }));
  const collections = (colRes.data ?? []).map((c: any) => ({
    slug: String(c.slug),
    name: String(c.name),
    description: c.description ?? null,
    is_active: c.is_active !== false,
  }));

  const synced = await upsertCatalogTaxonomyBySlug({ categories, collections });

  return {
    ok: true,
    ...synced,
    categories: categories.map((c: { slug: string; name: string }) => ({
      slug: c.slug,
      name: c.name,
    })),
    collections: collections.map((c: { slug: string; name: string }) => ({
      slug: c.slug,
      name: c.name,
    })),
  };
}
