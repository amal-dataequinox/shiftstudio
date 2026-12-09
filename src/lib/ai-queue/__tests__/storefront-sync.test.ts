import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildStorefrontProductUrl,
  syncProductToShiftNStyle,
  upsertProductIntoShiftNStyleDb,
  validatePublicCatalogImageUrls,
  type OutboundCatalogProduct,
  type StorefrontUpsertOptions,
} from "@/lib/ai-queue/storefront-sync.server";
import type { PendingProductRecord } from "@/lib/ai-queue/types";
import { signWebhookPayload } from "@/lib/crypto.server";
import type { ResolvedStudioRuntime } from "@/lib/settings.server";

interface FakeTables {
  categories: Array<Record<string, any>>;
  collections: Array<Record<string, any>>;
  products: Array<Record<string, any>>;
  product_images: Array<Record<string, any>>;
  product_options: Array<Record<string, any>>;
  product_variants: Array<Record<string, any>>;
  product_collections: Array<Record<string, any>>;
  product_faqs: Array<Record<string, any>>;
}

function createFakeShiftNStyleDb(
  seed?: Partial<FakeTables>,
  opts?: { failInsertTable?: keyof FakeTables },
) {
  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}-${idSeq++}`;
  const tables: FakeTables = {
    categories: structuredClone(seed?.categories ?? []),
    collections: structuredClone(seed?.collections ?? []),
    products: structuredClone(seed?.products ?? []),
    product_images: structuredClone(seed?.product_images ?? []),
    product_options: structuredClone(seed?.product_options ?? []),
    product_variants: structuredClone(seed?.product_variants ?? []),
    product_collections: structuredClone(seed?.product_collections ?? []),
    product_faqs: structuredClone(seed?.product_faqs ?? []),
  };

  const deletedVariantIds: string[] = [];
  const productUpdatePayloads: Array<Record<string, any>> = [];

  function makeQuery(tableName: keyof FakeTables) {
    type Predicate = (row: Record<string, any>) => boolean;
    const predicates: Predicate[] = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let mode: "select" | "insert" | "update" | "delete" = "select";
    let payload: any = null;
    let returnSingle: "none" | "single" | "maybeSingle" = "none";

    const execute = async () => {
      const rows = tables[tableName];
      const matches = () => rows.filter((r) => predicates.every((fn) => fn(r)));

      if (mode === "insert") {
        if (opts?.failInsertTable === tableName) {
          return { data: null, error: { message: `Simulated ${tableName} insert failure` } };
        }
        const incoming = Array.isArray(payload) ? payload : [payload];
        const inserted = incoming.map((item) => {
          const row = { id: item.id ?? nextId(tableName.slice(0, 3)), ...structuredClone(item) };
          rows.push(row);
          return structuredClone(row);
        });
        if (returnSingle === "single" || returnSingle === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (mode === "update") {
        if (tableName === "products") {
          productUpdatePayloads.push(structuredClone(payload));
        }
        const matched = matches();
        for (const r of matched) {
          Object.assign(r, structuredClone(payload));
        }
        if (returnSingle === "single" || returnSingle === "maybeSingle") {
          return { data: matched[0] ? structuredClone(matched[0]) : null, error: null };
        }
        return { data: matched.map((m) => structuredClone(m)), error: null };
      }

      if (mode === "delete") {
        const keep: Array<Record<string, any>> = [];
        for (const r of rows) {
          if (predicates.every((fn) => fn(r))) {
            if (tableName === "product_variants" && r.id) {
              deletedVariantIds.push(String(r.id));
            }
          } else {
            keep.push(r);
          }
        }
        tables[tableName] = keep;
        return { data: null, error: null };
      }

      // select
      let res = matches().map((r) => structuredClone(r));
      if (orderCol) {
        const col = orderCol;
        res.sort((a, b) => {
          const av = a[col] ?? 0;
          const bv = b[col] ?? 0;
          if (av < bv) return orderAsc ? -1 : 1;
          if (av > bv) return orderAsc ? 1 : -1;
          return 0;
        });
      }
      if (limitCount !== null) {
        res = res.slice(0, limitCount);
      }
      if (returnSingle === "single") {
        return res[0]
          ? { data: res[0], error: null }
          : { data: null, error: { message: "No rows found" } };
      }
      if (returnSingle === "maybeSingle") {
        return { data: res[0] ?? null, error: null };
      }
      return { data: res, error: null };
    };

    const builder: any = {
      select() {
        return builder;
      },
      insert(val: any) {
        mode = "insert";
        payload = val;
        return builder;
      },
      update(val: any) {
        mode = "update";
        payload = val;
        return builder;
      },
      delete() {
        mode = "delete";
        return builder;
      },
      eq(col: string, val: any) {
        predicates.push((row) => row[col] === val);
        return builder;
      },
      in(col: string, vals: any[]) {
        predicates.push((row) => vals.includes(row[col]));
        return builder;
      },
      filter(expr: string, op: string, val: any) {
        if (expr.includes("->>") && op === "eq") {
          const [jsonCol, key] = expr.split("->>");
          predicates.push((row) => row[jsonCol]?.[key] === val);
        }
        return builder;
      },
      order(col: string, cfg?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = cfg?.ascending !== false;
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      single() {
        returnSingle = "single";
        return execute();
      },
      maybeSingle() {
        returnSingle = "maybeSingle";
        return execute();
      },
      then(resolve: any, reject: any) {
        return execute().then(resolve, reject);
      },
      catch(reject: any) {
        return execute().catch(reject);
      },
    };
    return builder;
  }

  return {
    db: {
      from(tableName: keyof FakeTables) {
        return makeQuery(tableName);
      },
    },
    tables,
    deletedVariantIds,
    productUpdatePayloads,
  };
}

function makeProduct(overrides?: Partial<OutboundCatalogProduct>): OutboundCatalogProduct {
  return {
    id: "local-prod-1",
    slug: "royal-kasavu-set-saree",
    title: "Royal Kasavu Set Saree",
    subtitle: "Handwoven Kerala cotton",
    description: "Classic ivory and gold border kasavu saree.",
    brand: "StepNStyle",
    category_id: "local-cat-uuid",
    category_slug: "set-saree",
    category_name: "Set Saree",
    base_price: 2499,
    compare_at_price: 3200,
    currency: "INR",
    hero_image: "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/hero.png",
    hero_image_url:
      "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/hero.png",
    is_active: true,
    is_featured: false,
    tags: ["kasavu", "festive"],
    attributes: { fabric: "Cotton" },
    meta_title: "Royal Kasavu Set Saree | StepNStyle",
    meta_description: "Shop handwoven Kerala kasavu set saree.",
    images: [
      {
        url: "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/hero.png",
        publicUrl:
          "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/hero.png",
        alt: "Royal Kasavu Set Saree front shot",
        sort_order: 0,
      },
      {
        url: "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/detail.png",
        publicUrl:
          "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/detail.png",
        alt: "Royal Kasavu Set Saree pallu detail",
        sort_order: 1,
      },
    ],
    options: [{ name: "Size", values: ["Free Size"], position: 0 }],
    variants: [
      {
        sku: "SNS-101-FS",
        option_values: { Size: "Free Size" },
        price: null,
        compare_at_price: null,
        stock: 8,
        low_stock_threshold: 3,
        is_active: true,
      },
    ],
    collection_ids: ["local-col-1"],
    collection_slugs: ["set-saree-collections"],
    collections: [{ id: "local-col-1", slug: "set-saree-collections", name: "Set Saree Collections" }],
    faqs: [{ question: "Blouse piece included?", answer: "Yes, running blouse piece.", sort_order: 0 }],
    source_ticket_id: "DQX-101",
    published_at: "2026-12-08T10:00:00.000Z",
    ...overrides,
  };
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const b = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${b}.fakesig`;
}

function makeRuntime(overrides?: {
  config?: Partial<ResolvedStudioRuntime["config"]>;
  secrets?: Partial<ResolvedStudioRuntime["secrets"]>;
}): ResolvedStudioRuntime {
  return {
    config: {
      storeName: "StepNStyle",
      brandName: "StepNStyle",
      storefrontUrl: "https://shiftnstyle.com",
      cdnBaseUrl: "",
      supabaseStorageBucket: "ai-queue-media",
      s3Bucket: "",
      s3Region: "",
      s3Endpoint: "",
      geminiImageModel: "gemini-2.5-flash-image",
      geminiCopyModel: "gemini-2.5-flash",
      geminiValidatorModel: "gemini-2.5-flash",
      geminiTimeoutMs: 120000,
      deqxBaseUrl: "",
      deqxWorkspaceId: "",
      deqxNewStatus: "new",
      deqxAutoImportEnabled: false,
      deqxAutoImportIntervalMinutes: 30,
      deqxPostInternalNoteByDefault: false,
      defaultSceneStyle: "soft-daylight-editorial",
      defaultSecondShotMode: "back",
      defaultGenerateSecondShot: true,
      batchEnabled: false,
      batchScheduleHoursIst: [12, 18],
      batchMaxTicketsPerRun: 10,
      outboundWebhookEnabled: false,
      outboundWebhookUrl: "",
      outboundWebhookEvents: [],
      ingestMaxConcurrency: 2,
      ingestStaleTimeoutMinutes: 5,
      ingestAutoPublishMinQaScore: 80,
      ingestAutoMirrorUrls: true,
      storefrontSyncMode: "disabled",
      storefrontSyncSupabaseUrl: "https://pzphovpmynueemfrbxgh.supabase.co",
      storefrontSyncAdminEmail: "admin@shiftnstyle.com",
      storefrontSyncWebhookUrl: "https://shiftnstyle.com/api/webhooks/shiftstudio",
      storefrontSyncPushDrafts: false,
      storefrontSyncAutoCreateCategory: false,
      storefrontSyncDefaultCategorySlug: "fancy-saree",
      storefrontSyncPreserveStockOnUpdate: true,
      ...(overrides?.config ?? {}),
    } as ResolvedStudioRuntime["config"],
    secrets: {
      geminiApiKey: null,
      openaiApiKey: null,
      deqxUserToken: null,
      deqxApiToken: null,
      s3AccessKeyId: null,
      s3SecretAccessKey: null,
      outboundWebhookSecret: null,
      cronSecret: null,
      storefrontSyncAnonKey: null,
      storefrontSyncAdminPassword: null,
      storefrontSyncServiceKey: null,
      storefrontSyncWebhookSecret: null,
      ...(overrides?.secrets ?? {}),
    },
    secretSources: {} as any,
    updatedAt: null,
  };
}

function makeTicketRecord(overrides?: Partial<PendingProductRecord>): PendingProductRecord {
  return {
    id: "rec-1",
    ticketId: "DQX-101",
    sourceType: "api_push",
    batchRunId: null,
    deqxTicketUuid: null,
    deqxTicketUrl: null,
    status: "APPROVED",
    generationStage: "ready",
    rawImages: [],
    generatedImages: [],
    imagePairs: [],
    productCategory: "set-saree",
    productDraft: null,
    qaSummary: null,
    sourcePayload: {
      deqxSubject: "Royal Kasavu",
      deqxDescription: "",
      deqxBodyText: "",
      deqxPriority: "normal",
      deqxCategoryName: null,
      parsedPrice: 2499,
      parsedQuantity: 8,
      audioUrl: null,
      customInstructions: null,
      postDeqxInternalNote: false,
      existingDeqxNoteDetected: false,
      storefrontSync: null,
    },
    internalNote: "",
    reviewNotes: null,
    errorMessage: null,
    publishMode: "live",
    publishedProductId: "local-prod-1",
    publishedAt: "2026-12-08T10:00:00.000Z",
    deqxSyncStatus: "not_applicable",
    deqxSyncError: null,
    deqxSyncedAt: null,
    createdAt: "2026-12-08T09:00:00.000Z",
    updatedAt: "2026-12-08T10:00:00.000Z",
    ...overrides,
  } as PendingProductRecord;
}

describe("ShiftNStyle storefront sync helpers", () => {
  it("builds normalized storefront product URLs", () => {
    assert.equal(
      buildStorefrontProductUrl("https://shiftnstyle.com/", "royal-kasavu"),
      "https://shiftnstyle.com/products/royal-kasavu",
    );
    assert.equal(buildStorefrontProductUrl("   ", "royal-kasavu"), null);
  });

  it("allows public HTTPS image URLs and rejects local/data/localhost URLs", () => {
    const valid = validatePublicCatalogImageUrls(
      "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/a.png",
      [
        {
          url: "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/a.png",
          publicUrl:
            "https://rvbskgaqilztfztyktku.supabase.co/storage/v1/object/public/ai-queue-media/a.png",
          alt: "Front",
          sort_order: 0,
        },
      ],
    );
    assert.equal(valid.imageUrls.length, 1);

    assert.throws(() =>
      validatePublicCatalogImageUrls("/api/media/local.png", [
        { url: "/api/media/local.png", publicUrl: "/api/media/local.png", alt: "x", sort_order: 0 },
      ]),
    );

    assert.throws(() =>
      validatePublicCatalogImageUrls("http://localhost:3000/api/media/local.png", [
        {
          url: "http://localhost:3000/api/media/local.png",
          publicUrl: "http://localhost:3000/api/media/local.png",
          alt: "x",
          sort_order: 0,
        },
      ]),
    );

    assert.throws(() =>
      validatePublicCatalogImageUrls("data:image/png;base64,AAAA", [
        {
          url: "data:image/png;base64,AAAA",
          publicUrl: "data:image/png;base64,AAAA",
          alt: "x",
          sort_order: 0,
        },
      ]),
    );
  });
});

describe("upsertProductIntoShiftNStyleDb (zero-migration direct sync)", () => {
  const defaultOpts: StorefrontUpsertOptions = {
    autoCreateCategory: false,
    defaultCategorySlug: "fancy-saree",
    preserveStockOnUpdate: true,
    brandName: "StepNStyle",
    storefrontUrl: "https://shiftnstyle.com",
  };

  it("creates product + child rows resolving category & collection by slug", async () => {
    const fake = createFakeShiftNStyleDb({
      categories: [
        { id: "rem-cat-fancy", slug: "fancy-saree", is_active: true, sort_order: 1 },
        { id: "rem-cat-set", slug: "set-saree", is_active: true, sort_order: 2 },
      ],
      collections: [
        { id: "rem-col-set", slug: "set-saree-collections" },
      ],
    });

    const prod = makeProduct({
      collection_slugs: ["set-saree-collections", "non-existent-col"],
      collections: [],
    });

    const res = await upsertProductIntoShiftNStyleDb(fake.db, prod, defaultOpts);

    assert.equal(res.action, "created");
    assert.equal(res.remoteSlug, "royal-kasavu-set-saree");
    assert.equal(res.remoteCategorySlug, "set-saree");
    assert.equal(res.remoteUrl, "https://shiftnstyle.com/products/royal-kasavu-set-saree");
    assert.equal(fake.tables.products.length, 1);
    assert.equal(fake.tables.products[0].category_id, "rem-cat-set");
    assert.equal(fake.tables.products[0].attributes.shiftstudio_ticket_id, "DQX-101");
    assert.equal(fake.tables.products[0].is_featured, false);
    assert.equal(fake.tables.product_images.length, 2);
    assert.equal(fake.tables.product_options.length, 1);
    assert.equal(fake.tables.product_variants.length, 1);
    assert.equal(fake.tables.product_variants[0].sku, "SNS-101-FS");
    assert.equal(fake.tables.product_variants[0].stock, 8);
    assert.equal(fake.tables.product_collections.length, 1);
    assert.equal(fake.tables.product_collections[0].collection_id, "rem-col-set");
    assert.equal(fake.tables.product_faqs.length, 1);
    assert.ok(res.warnings.some((w) => w.includes("non-existent-col")));
  });

  it("falls back to defaultCategorySlug instead of leaving null category_id, or auto-creates when enabled", async () => {
    const fakeFallback = createFakeShiftNStyleDb({
      categories: [{ id: "rem-cat-fancy", slug: "fancy-saree", is_active: true, sort_order: 1 }],
    });
    const resFb = await upsertProductIntoShiftNStyleDb(
      fakeFallback.db,
      makeProduct({ category_slug: "bridal-silk", category_name: "Bridal Silk" }),
      { ...defaultOpts, autoCreateCategory: false },
    );
    assert.equal(resFb.remoteCategorySlug, "fancy-saree");
    assert.equal(fakeFallback.tables.products[0].category_id, "rem-cat-fancy");
    assert.ok(resFb.warnings.some((w) => w.includes("fancy-saree")));

    const fakeAuto = createFakeShiftNStyleDb({
      categories: [{ id: "rem-cat-fancy", slug: "fancy-saree", is_active: true, sort_order: 1 }],
    });
    const resAuto = await upsertProductIntoShiftNStyleDb(
      fakeAuto.db,
      makeProduct({ category_slug: "bridal-silk", category_name: "Bridal Silk" }),
      { ...defaultOpts, autoCreateCategory: true },
    );
    assert.equal(resAuto.remoteCategorySlug, "bridal-silk");
    assert.equal(fakeAuto.tables.categories.length, 2);
  });

  it("matches by attributes->>shiftstudio_ticket_id on re-sync, preserves storefront-owned columns, preserves variant UUIDs & live stock, and soft-deactivates removed variants", async () => {
    const fake = createFakeShiftNStyleDb({
      categories: [{ id: "rem-cat-set", slug: "set-saree", is_active: true, sort_order: 1 }],
      products: [
        {
          id: "rem-prod-existing",
          slug: "royal-kasavu-set-saree",
          title: "Old Title",
          commission_percent: 15,
          is_featured: true,
          rating_avg: 4.9,
          rating_count: 27,
          attributes: { shiftstudio_ticket_id: "DQX-101" },
        },
      ],
      product_variants: [
        {
          id: "var-uuid-keep",
          product_id: "rem-prod-existing",
          sku: "SNS-101-M",
          stock: 2, // Live stock decremented by real storefront orders
          is_active: true,
        },
        {
          id: "var-uuid-removed",
          product_id: "rem-prod-existing",
          sku: "SNS-101-XL",
          stock: 4,
          is_active: true,
        },
      ],
    });

    const res = await upsertProductIntoShiftNStyleDb(
      fake.db,
      makeProduct({
        title: "Updated Kasavu Title",
        variants: [
          {
            sku: "SNS-101-M",
            option_values: { Size: "M" },
            price: 2599,
            compare_at_price: null,
            stock: 10, // Should NOT overwrite live stock=2 when preserveStockOnUpdate is true
            low_stock_threshold: 2,
            is_active: true,
          },
          {
            sku: "SNS-101-L",
            option_values: { Size: "L" },
            price: 2599,
            compare_at_price: null,
            stock: 5,
            low_stock_threshold: 2,
            is_active: true,
          },
        ],
      }),
      { ...defaultOpts, preserveStockOnUpdate: true },
    );

    assert.equal(res.action, "updated");
    assert.equal(res.remoteProductId, "rem-prod-existing");
    assert.equal(fake.deletedVariantIds.length, 0, "must never hard-delete variants");

    // Storefront-owned columns untouched
    const savedProd = fake.tables.products[0];
    assert.equal(savedProd.title, "Updated Kasavu Title");
    assert.equal(savedProd.commission_percent, 15);
    assert.equal(savedProd.is_featured, true);
    assert.equal(savedProd.rating_avg, 4.9);
    assert.equal(savedProd.rating_count, 27);
    assert.equal("commission_percent" in fake.productUpdatePayloads[0], false);
    assert.equal("is_featured" in fake.productUpdatePayloads[0], false);

    // Existing variant UUID preserved and live stock kept
    const keptVar = fake.tables.product_variants.find((v) => v.sku === "SNS-101-M");
    assert.equal(keptVar?.id, "var-uuid-keep");
    assert.equal(keptVar?.stock, 2);
    assert.equal(keptVar?.price, 2599);

    // Removed variant soft-deactivated
    const removedVar = fake.tables.product_variants.find((v) => v.id === "var-uuid-removed");
    assert.equal(removedVar?.is_active, false);

    // New variant added
    const addedVar = fake.tables.product_variants.find((v) => v.sku === "SNS-101-L");
    assert.equal(addedVar?.stock, 5);
    assert.equal(addedVar?.is_active, true);

    // Re-sync with preserveStockOnUpdate=false DOES overwrite stock
    await upsertProductIntoShiftNStyleDb(
      fake.db,
      makeProduct({
        variants: [
          {
            sku: "SNS-101-M",
            option_values: { Size: "M" },
            price: 2599,
            compare_at_price: null,
            stock: 12,
            low_stock_threshold: 2,
            is_active: true,
          },
        ],
      }),
      { ...defaultOpts, preserveStockOnUpdate: false },
    );
    const updatedStockVar = fake.tables.product_variants.find((v) => v.id === "var-uuid-keep");
    assert.equal(updatedStockVar?.stock, 12);
  });

  it("disambiguates colliding slug and SKU belonging to another product", async () => {
    const fake = createFakeShiftNStyleDb({
      categories: [{ id: "rem-cat-set", slug: "set-saree", is_active: true, sort_order: 1 }],
      products: [
        {
          id: "other-prod",
          slug: "royal-kasavu-set-saree",
          title: "Unrelated Manual Product",
          attributes: {},
        },
      ],
      product_variants: [
        {
          id: "other-var",
          product_id: "other-prod",
          sku: "SNS-101-FS",
          stock: 10,
          is_active: true,
        },
      ],
    });

    const res = await upsertProductIntoShiftNStyleDb(fake.db, makeProduct(), defaultOpts);
    assert.equal(res.action, "created");
    assert.equal(res.remoteSlug, "royal-kasavu-set-saree-2");
    assert.equal(fake.tables.products.length, 2);
    const newVar = fake.tables.product_variants.find((v) => v.product_id === res.remoteProductId);
    assert.ok(newVar?.sku.startsWith("SNS-101-FS-"));
    assert.ok(res.warnings.length >= 2);
  });

  it("rolls back freshly inserted parent product row if child insert fails", async () => {
    const fake = createFakeShiftNStyleDb(
      {
        categories: [{ id: "rem-cat-set", slug: "set-saree", is_active: true, sort_order: 1 }],
      },
      { failInsertTable: "product_variants" },
    );

    await assert.rejects(
      () => upsertProductIntoShiftNStyleDb(fake.db, makeProduct(), defaultOpts),
      /Simulated product_variants insert failure/,
    );
    assert.equal(fake.tables.products.length, 0, "fresh parent product must be rolled back");
  });
});

describe("syncProductToShiftNStyle orchestration & safety", () => {
  it("returns previous metadata untouched when mode is disabled", async () => {
    const res = await syncProductToShiftNStyle({
      record: makeTicketRecord(),
      webhookPayload: { product: makeProduct() },
      mode: "live",
      runtime: makeRuntime({ config: { storefrontSyncMode: "disabled" } }),
      deps: { skipAuditLog: true },
    });
    assert.equal(res, null);
  });

  it("skips draft publishes when storefrontSyncPushDrafts is false unless manually triggered", async () => {
    const res = await syncProductToShiftNStyle({
      record: makeTicketRecord({ publishMode: "draft" }),
      webhookPayload: { product: makeProduct({ is_active: false }) },
      mode: "draft",
      runtime: makeRuntime({
        config: {
          storefrontSyncMode: "supabase_admin_auth",
          storefrontSyncPushDrafts: false,
        },
      }),
      deps: { skipAuditLog: true },
    });
    assert.equal(res?.status, "skipped");
    assert.equal(res?.action, "skipped");
    assert.ok(res?.warnings?.[0]?.includes("Draft sync is disabled"));
  });

  it("rejects placeholder anon JWT in supabase_service_role mode without throwing", async () => {
    const anonJwt = makeFakeJwt({ role: "anon", ref: "pzphovpmynueemfrbxgh" });
    const res = await syncProductToShiftNStyle({
      record: makeTicketRecord(),
      webhookPayload: { product: makeProduct() },
      mode: "live",
      runtime: makeRuntime({
        config: { storefrontSyncMode: "supabase_service_role" },
        secrets: { storefrontSyncServiceKey: anonJwt },
      }),
      deps: { skipAuditLog: true },
    });
    assert.equal(res?.status, "failed");
    assert.match(res?.lastError ?? "", /service.?role|anon/i);
  });

  it("signs webhook payload with HMAC-SHA256 and retries once on 503", async () => {
    const secret = "whsec_unit_test_secret_123456";
    let calls = 0;
    let verifiedSignature = false;

    const fakeFetch: typeof fetch = async (_url, init) => {
      calls += 1;
      const bodyStr = String(init?.body ?? "");
      const headers = init?.headers as Record<string, string>;
      verifiedSignature =
        headers["X-ShiftStudio-Signature"] === signWebhookPayload(bodyStr, secret);
      if (calls === 1) {
        return new Response("temporarily unavailable", { status: 503 });
      }
      return new Response(
        JSON.stringify({ productId: "rem-wh-99", slug: "royal-kasavu-set-saree", action: "created" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await syncProductToShiftNStyle({
      record: makeTicketRecord(),
      webhookPayload: { product: makeProduct() },
      mode: "live",
      runtime: makeRuntime({
        config: {
          storefrontSyncMode: "webhook",
          storefrontSyncWebhookUrl: "https://shiftnstyle.com/api/webhooks/shiftstudio",
        },
        secrets: { storefrontSyncWebhookSecret: secret },
      }),
      deps: { fetchImpl: fakeFetch, skipAuditLog: true },
    });

    assert.equal(calls, 2);
    assert.equal(verifiedSignature, true);
    assert.equal(res?.status, "synced");
    assert.equal(res?.action, "created");
    assert.equal(res?.remoteProductId, "rem-wh-99");
    assert.equal(res?.remoteUrl, "https://shiftnstyle.com/products/royal-kasavu-set-saree");
    assert.equal(res?.attempts, 2);
  });

  it("returns structured failed metadata (never throws) when images are local disk paths", async () => {
    const res = await syncProductToShiftNStyle({
      record: makeTicketRecord(),
      webhookPayload: {
        product: makeProduct({
          hero_image: "/api/media/local.png",
          hero_image_url: "/api/media/local.png",
          images: [
            {
              url: "/api/media/local.png",
              publicUrl: "/api/media/local.png",
              alt: "local",
              sort_order: 0,
            },
          ],
        }),
      },
      mode: "live",
      runtime: makeRuntime({
        config: { storefrontSyncMode: "webhook" },
      }),
      deps: {
        fetchImpl: async () => {
          throw new Error("Should not hit network for local /api/media images");
        },
        skipAuditLog: true,
      },
    });

    assert.equal(res?.status, "failed");
    assert.match(res?.lastError ?? "", /https|public|local/i);
  });
});
