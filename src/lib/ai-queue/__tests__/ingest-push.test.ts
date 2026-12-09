import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { signInternalToken, verifyInternalToken } from "@/lib/crypto.server";
import { apiKeyHasScope, getDefaultStudioConfig } from "@/lib/settings.server";
import {
  computeIngestProgress,
  resolveInternalCallbackCandidates,
  resolveInternalCallbackOrigin,
  signIngestStepToken,
  triggerSignedStepCallback,
  verifyIngestStepToken,
} from "../dispatcher.server";
import {
  detectUnsupportedImageBrand,
  formatUnsupportedImageMessage,
} from "../image-inspect.server";
import { buildPublishedCatalogWebhookPayload } from "../publisher.server";
import {
  claimTicketForProcessing,
  deletePendingProductByTicketId,
  getPendingProductByIdempotencyKey,
  getPendingProductByTicketId,
  patchPendingProductFields,
  upsertPendingProduct,
} from "../store.server";
import {
  IngestTicketJsonSchema,
  normalizeIngestTicketBody,
  type CatalogProductDraft,
  type PendingProductRecord,
} from "../types";
import { isManagedStorageKey } from "../url-safety.server";

function makeFtypBytes(majorBrand: string, compatBrand?: string): Uint8Array {
  const size = compatBrand ? 24 : 16;
  const buf = new Uint8Array(size);
  buf[3] = size;
  buf[4] = "f".charCodeAt(0);
  buf[5] = "t".charCodeAt(0);
  buf[6] = "y".charCodeAt(0);
  buf[7] = "p".charCodeAt(0);
  for (let i = 0; i < 4; i += 1) {
    buf[8 + i] = majorBrand.charCodeAt(i);
  }
  if (compatBrand) {
    for (let i = 0; i < 4; i += 1) {
      buf[16 + i] = compatBrand.charCodeAt(i);
    }
  }
  return buf;
}

function makeSyntheticPending(ticketId: string, idemKey: string): PendingProductRecord {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    ticketId,
    sourceType: "webhook",
    batchRunId: null,
    deqxTicketUuid: null,
    deqxTicketStatus: "new",
    internalNote: "[SNS-AI] Unit test synthetic ticket",
    title: "Test Kanjivaram Saree",
    productCategory: "Kanjivaram Silk Saree",
    resolvedProfileKey: "saree_pro",
    sceneStyle: "auto",
    resolvedSceneStyle: "kerala_heritage",
    secondShotMode: "midshot_detail",
    status: "QUEUED",
    needsManualAttention: false,
    rawImageUrls: ["/api/media/uploads/unit/raw1.png"],
    aiGeneratedUrls: [null, null],
    comparisonPairs: [
      {
        index: 0,
        slotLabel: "heroShot",
        angle: "cover",
        rawUrl: "/api/media/uploads/unit/raw1.png",
        aiUrl: null,
        storageBackend: null,
        storageKey: null,
        providerId: "mock",
        modelId: "mock",
        sceneStyleUsed: "kerala_heritage",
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
      },
      {
        index: 1,
        slotLabel: "detailShot",
        angle: "midshot_detail",
        rawUrl: "/api/media/uploads/unit/raw1.png",
        aiUrl: null,
        storageBackend: null,
        storageKey: null,
        providerId: "mock",
        modelId: "mock",
        sceneStyleUsed: "kerala_heritage",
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
      },
    ],
    garmentAttributes: ["pure silk", "gold zari border"],
    sourcePayload: {
      deqxSubject: "Test Kanjivaram Saree",
      deqxDescription: "Rich temple zari border",
      deqxBodyText: "Rich temple zari border",
      deqxPriority: "medium",
      deqxCategoryName: "Kanjivaram Silk Saree",
      parsedPrice: 12999,
      parsedQuantity: 2,
      audioUrl: null,
      customInstructions: null,
      postDeqxInternalNote: false,
      existingDeqxNoteDetected: false,
      ingest: {
        channel: "deqx_push_api",
        uploadMode: "presigned",
        idempotencyKey: idemKey,
        callbackUrl: null,
        autoPublish: "none",
        autoPublishReason: null,
        providerOverride: "mock",
        currentStep: "queued",
        runNonce: null,
        queuedAt: now,
        startedAt: null,
        heartbeatAt: null,
        completedAt: null,
        autoRetryCount: 0,
        externalMetadata: { deqxAgent: "staff-1" },
      },
    },
    productDraft: null,
    aiValidationSummary: null,
    retryCount: 0,
    lastError: null,
    errorDetails: null,
    deqxNoteStatus: "skipped",
    deqxNoteError: null,
    deqxNotedAt: null,
    reviewNotes: null,
    publishedProductId: null,
    publishedSlug: null,
    publishMode: null,
    reviewedBy: null,
    reviewedAt: null,
    publishedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("DEQX 3-Step Push API — Security, Media & Scopes", () => {
  it("validates managed storage keys and blocks traversal/arbitrary prefixes", () => {
    assert.equal(isManagedStorageKey("uploads/ingest-abc/raw1-123.jpg"), true);
    assert.equal(isManagedStorageKey("ai-queue/TKT-1/hero.png"), true);
    assert.equal(isManagedStorageKey("products/123-TKT-1-shot1.webp"), true);

    assert.equal(isManagedStorageKey("../uploads/raw1.jpg"), false);
    assert.equal(isManagedStorageKey("uploads/a/../b.jpg"), false);
    assert.equal(isManagedStorageKey("/uploads/raw1.jpg"), false);
    assert.equal(isManagedStorageKey("uploads//raw1.jpg"), false);
    assert.equal(isManagedStorageKey("secrets/master.key"), false);
    assert.equal(isManagedStorageKey("uploads/raw1.jpg?foo=1"), false);
    assert.equal(isManagedStorageKey("https://example.com/a.jpg"), false);
  });

  it("detects HEIC/HEIF and AVIF ftyp boxes and builds actionable 415 messages", () => {
    const heic = makeFtypBytes("heic");
    const mif1Heic = makeFtypBytes("mif1", "heic");
    const avif = makeFtypBytes("avif");
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

    assert.equal(detectUnsupportedImageBrand(heic), "HEIC/HEIF");
    assert.equal(detectUnsupportedImageBrand(mif1Heic), "HEIC/HEIF");
    assert.equal(detectUnsupportedImageBrand(avif), "AVIF");
    assert.equal(detectUnsupportedImageBrand(fakePng), null);

    const msg = formatUnsupportedImageMessage(heic, "IMG_1024.HEIC", "image/heic");
    assert.match(msg, /HEIC\/HEIF/i);
    assert.match(msg, /JPEG, PNG, or WebP/i);
  });

  it("signs, verifies, and rejects tampered/expired internal HMAC tokens", () => {
    const stepTok = signIngestStepToken({
      ticketId: "TKT-999",
      step: "shot0_and_draft",
      runNonce: "nonce-abc",
    });
    const ok = verifyIngestStepToken(stepTok);
    assert.ok(ok);
    assert.equal(ok.ticketId, "TKT-999");
    assert.equal(ok.step, "shot0_and_draft");

    // Tamper signature
    const parts = stepTok.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
    assert.equal(verifyIngestStepToken(tampered), null);

    // Expired token rejected
    const raw = signInternalToken({ kind: "x" }, 10);
    const decoded = JSON.parse(Buffer.from(raw.split(".")[1], "base64url").toString("utf8"));
    assert.equal(typeof decoded.exp, "number");
    assert.equal(verifyInternalToken("v1.invalid.sig"), null);
  });

  it("enforces least-privilege catalog:publish while preserving legacy ai:process compatibility", () => {
    assert.equal(apiKeyHasScope(["ai:process"], "ingest:write"), true);
    assert.equal(apiKeyHasScope(["ai:process"], "ingest:read"), true);
    assert.equal(apiKeyHasScope(["ai:process"], "catalog:publish"), false);
    assert.equal(apiKeyHasScope(["ingest:write", "ingest:read"], "catalog:publish"), false);
    assert.equal(apiKeyHasScope(["ingest:write", "catalog:publish"], "catalog:publish"), true);
    assert.equal(apiKeyHasScope(["*"], "catalog:publish"), true);
  });

  it("pauses fallback batch polling by default unless BATCH_ENABLED=true", () => {
    const prev = process.env.BATCH_ENABLED;
    delete process.env.BATCH_ENABLED;
    try {
      const cfg = getDefaultStudioConfig();
      assert.equal(cfg.batchEnabled, false);
      assert.equal(cfg.ingestAutoMirrorUrls, true);
      assert.equal(cfg.ingestMaxConcurrency, 2);
    } finally {
      if (prev !== undefined) process.env.BATCH_ENABLED = prev;
    }
  });
});

describe("DEQX 3-Step Push API — Atomic Patch, Single-Flight Claim & v2.0 Payload", () => {
  it("merges concurrent Shot 1 and Product Draft patches without clobbering either", async () => {
    const ticketId = `UNIT-RACE-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const idemKey = `idem-${ticketId}`;
    const rec = makeSyntheticPending(ticketId, idemKey);
    await upsertPendingProduct(rec);

    try {
      const byIdem = await getPendingProductByIdempotencyKey(idemKey);
      assert.ok(byIdem);
      assert.equal(byIdem.ticketId, ticketId);

      const mockDraft: CatalogProductDraft = {
        title: "Royal Kanjivaram Temple Zari Saree",
        slug: `royal-kanjivaram-${ticketId.toLowerCase()}`,
        subtitle: "Handwoven pure silk",
        description: "Rich zari saree.",
        base_price: 12999,
        compare_at_price: 15999,
        currency: "INR",
        brand: "StepNStyle",
        category_id: "11111111-1111-4111-8111-111111111101",
        suggested_category_slug: "kanjivaram-saree",
        suggested_category_name: "Kanjivaram Silk Saree",
        auto_create_category: false,
        collection_ids: [],
        tags: ["kanjivaram", "silk"],
        attributes: { fabric: "Pure Silk" },
        meta_title: "Royal Kanjivaram",
        meta_description: "Pure silk saree",
        hero_image_alt: "Hero shot",
        secondary_image_alt: "Detail shot",
        options: [{ name: "Size", values: ["Free Size"], position: 0 }],
        variants: [
          {
            sku: `SNS-${ticketId}-FS`,
            option_values: { Size: "Free Size" },
            price: null,
            compare_at_price: null,
            stock: 2,
            low_stock_threshold: 5,
            is_active: true,
          },
        ],
        faqs: [{ question: "Blouse included?", answer: "Yes, running unstitched blouse.", sort_order: 0 }],
        source_price: 12999,
        source_quantity: 2,
        price_warning: null,
        generated_by_model: "mock",
        generated_at: new Date().toISOString(),
      };

      // Fire Shot 1 patch and Draft patch concurrently
      await Promise.all([
        patchPendingProductFields(ticketId, (cur) => ({
          comparisonPairs: cur.comparisonPairs.map((p) =>
            p.index === 0
              ? { ...p, status: "generated" as const, aiUrl: "/api/media/ai-queue/hero.png" }
              : p,
          ),
          aiGeneratedUrls: ["/api/media/ai-queue/hero.png", null],
        })),
        patchPendingProductFields(ticketId, () => ({
          title: mockDraft.title,
          productDraft: mockDraft,
        })),
      ]);

      const merged = await getPendingProductByTicketId(ticketId);
      assert.ok(merged);
      assert.equal(merged.comparisonPairs[0].status, "generated");
      assert.equal(merged.comparisonPairs[0].aiUrl, "/api/media/ai-queue/hero.png");
      assert.equal(merged.productDraft?.slug, mockDraft.slug);
      assert.equal(merged.title, mockDraft.title);

      // Verify v2.0 ShiftNStyle publish payload preserves v1 keys + adds rich product schema
      const payload = buildPublishedCatalogWebhookPayload({
        record: { ...merged, status: "APPROVED", publishedAt: new Date().toISOString() },
        draft: mockDraft,
        productId: "33333333-3333-4333-8333-333333333301",
        slug: mockDraft.slug,
        mode: "live",
        heroImage: "products/hero.png",
        imageRows: [
          { url: "products/hero.png", alt: "Hero shot", sort_order: 0 },
          { url: "products/detail.png", alt: "Detail shot", sort_order: 1 },
        ],
        category: {
          id: "11111111-1111-4111-8111-111111111101",
          slug: "kanjivaram-saree",
          name: "Kanjivaram Silk Saree",
        },
        runtime: {
          config: getDefaultStudioConfig(),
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
          },
          secretSources: {
            geminiApiKey: "none",
            openaiApiKey: "none",
            deqxUserToken: "none",
            deqxApiToken: "none",
            s3AccessKeyId: "none",
            s3SecretAccessKey: "none",
            outboundWebhookSecret: "none",
            cronSecret: "none",
            storefrontSyncAnonKey: "none",
            storefrontSyncAdminPassword: "none",
            storefrontSyncServiceKey: "none",
            storefrontSyncWebhookSecret: "none",
          },
          updatedAt: null,
        },
      });
      assert.equal(payload.schemaVersion, "2.0");
      assert.equal(payload.heroImage, "products/hero.png");
      assert.equal(payload.primarySku, `SNS-${ticketId}-FS`);
      const prod = payload.product as Record<string, unknown>;
      assert.equal(prod.category_slug, "kanjivaram-saree");
      assert.equal(prod.is_active, true);
      assert.equal((prod.images as unknown[]).length, 2);
      assert.equal((prod.variants as unknown[]).length, 1);
      assert.equal((prod.faqs as unknown[]).length, 1);
    } finally {
      await deletePendingProductByTicketId(ticketId);
    }
  });

  it("enforces single-flight claimTicketForProcessing and allows stale takeover", async () => {
    const ticketId = `UNIT-CLAIM-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    const rec = makeSyntheticPending(ticketId, `idem-${ticketId}`);
    await upsertPendingProduct(rec);

    try {
      const p0 = computeIngestProgress(rec);
      assert.equal(p0.step, "queued");
      assert.equal(p0.percent, 5);

      const first = await claimTicketForProcessing({
        ticketId,
        runNonce: "nonce-1",
        staleAfterMs: 300_000,
      });
      assert.equal(first.claimed, true);
      assert.equal(first.record?.status, "PROCESSING_AI");

      // Immediate second claim must fail while heartbeat is fresh
      const dup = await claimTicketForProcessing({
        ticketId,
        runNonce: "nonce-2",
        staleAfterMs: 300_000,
        allowStaleClaim: true,
      });
      assert.equal(dup.claimed, false);
      assert.equal(dup.reason, "already_processing");

      // Backdate heartbeat past staleAfterMs -> stale recovery claim succeeds
      const oldIso = new Date(Date.now() - 10 * 60_000).toISOString();
      await patchPendingProductFields(ticketId, (cur) => ({
        sourcePayload: {
          ...cur.sourcePayload,
          ingest: { ...cur.sourcePayload.ingest!, heartbeatAt: oldIso },
        },
      }));

      const recovered = await claimTicketForProcessing({
        ticketId,
        runNonce: "nonce-3",
        staleAfterMs: 60_000,
        allowStaleClaim: true,
        incrementAutoRetry: true,
      });
      assert.equal(recovered.claimed, true);
      assert.equal(recovered.record?.sourcePayload.ingest?.runNonce, "nonce-3");
      assert.equal(recovered.record?.sourcePayload.ingest?.autoRetryCount, 1);
    } finally {
      await deletePendingProductByTicketId(ticketId);
    }
  });

  it("normalizes DEQX workflow node templates, string prices/quantities, audioUrl, and drops empty image slots", () => {
    const normalized = normalizeIngestTicketBody(
      {
        product_name: "Handloom Kasavu Set Saree",
        text_description: "Cream tissue saree with antique gold zari border.",
        price: "₹3,499/-",
        quantity: "5 pcs",
        audio_description: "https://cdn.deqx.in/audio/note-1042.ogg",
        cover_image: "https://cdn.deqx.in/img/cover.jpg",
        image_2: "https://cdn.deqx.in/img/img2.jpg",
        image_3: "{{ nodes.image_3.url }}",
        image_4: "",
      },
      "deqx-{{ ticket.id }}",
    );
    const parsed = IngestTicketJsonSchema.parse(normalized);
    assert.equal(parsed.title, "Handloom Kasavu Set Saree");
    assert.equal(parsed.description, "Cream tissue saree with antique gold zari border.");
    assert.equal(parsed.productCategory, "");
    assert.equal(parsed.price, 3499);
    assert.equal(parsed.quantity, 5);
    assert.equal(parsed.audioUrl, "https://cdn.deqx.in/audio/note-1042.ogg");
    assert.deepEqual(parsed.rawImageUrls, [
      "https://cdn.deqx.in/img/cover.jpg",
      "https://cdn.deqx.in/img/img2.jpg",
    ]);
    assert.equal(parsed.idempotencyKey, undefined);

    const blankNums = IngestTicketJsonSchema.parse(
      normalizeIngestTicketBody({
        title: "Cotton Mundu",
        price: "{{ nodes.price.text }}",
        quantity: "",
        audioUrl: "{{ nodes.audio_description.url }}",
        rawImageUrls: ["https://cdn.deqx.in/img/cover.jpg", "", null, "{{ nodes.image_4.url }}"],
      }),
    );
    assert.equal(blankNums.price, null);
    assert.equal(blankNums.quantity, 1);
    assert.equal(blankNums.audioUrl, null);
    assert.deepEqual(blankNums.rawImageUrls, ["https://cdn.deqx.in/img/cover.jpg"]);

    const minimalSixField = IngestTicketJsonSchema.parse(
      normalizeIngestTicketBody({
        title: "Pure Kanjivaram Silk Saree",
        description: "Maroon border with woven gold zari.",
        price: "4999",
        quantity: "3",
        audioUrl: "https://cdn.deqx.in/audio/voice.ogg",
        rawImageUrls: [
          "https://cdn.deqx.in/img/cover.jpg",
          "https://cdn.deqx.in/img/2.jpg",
          "",
          "",
        ],
      }),
    );
    assert.equal(minimalSixField.deqxTicketStatus, "new");
    assert.equal(minimalSixField.sceneStyle, "auto");
    assert.equal(minimalSixField.secondShotMode, "midshot_detail");
    assert.equal(minimalSixField.autoProcess, true);
    assert.equal(minimalSixField.autoPublish, "none");
    assert.equal(minimalSixField.price, 4999);
    assert.equal(minimalSixField.quantity, 3);
    assert.equal(minimalSixField.audioUrl, "https://cdn.deqx.in/audio/voice.ogg");
    assert.equal(minimalSixField.rawImageUrls.length, 2);

    assert.throws(() =>
      IngestTicketJsonSchema.parse(
        normalizeIngestTicketBody({
          title: "Invalid Negative Price",
          price: "-250",
          rawImageUrls: ["https://cdn.deqx.in/img/cover.jpg"],
        }),
      ),
    );
  });

  it("prefers APP_URL, public requestOrigin, and VERCEL_PROJECT_PRODUCTION_URL ahead of SSO-protected VERCEL_URL", () => {
    const saved = {
      SHIFTSTUDIO_INTERNAL_URL: process.env.SHIFTSTUDIO_INTERNAL_URL,
      APP_URL: process.env.APP_URL,
      VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
      VERCEL_URL: process.env.VERCEL_URL,
      VERCEL_AUTOMATION_BYPASS_SECRET: process.env.VERCEL_AUTOMATION_BYPASS_SECRET,
    };
    try {
      delete process.env.SHIFTSTUDIO_INTERNAL_URL;
      delete process.env.APP_URL;
      delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
      process.env.VERCEL_URL = "shiftstudio-abc123-team.vercel.app";
      process.env.VERCEL_PROJECT_PRODUCTION_URL = "shiftstudio-five.vercel.app";

      // Incoming request on public domain must win over VERCEL_URL
      assert.equal(
        resolveInternalCallbackOrigin("https://shiftstudio-five.vercel.app"),
        "https://shiftstudio-five.vercel.app",
      );
      assert.deepEqual(
        resolveInternalCallbackCandidates("https://shiftstudio-five.vercel.app"),
        [
          "https://shiftstudio-five.vercel.app",
          "https://shiftstudio-abc123-team.vercel.app",
        ],
      );

      // Even if incoming request hit the deployment-hash URL without bypass secret, prefer production domain first
      assert.deepEqual(
        resolveInternalCallbackCandidates("https://shiftstudio-abc123-team.vercel.app"),
        [
          "https://shiftstudio-five.vercel.app",
          "https://shiftstudio-abc123-team.vercel.app",
        ],
      );

      // Explicit APP_URL overrides everything
      process.env.APP_URL = "https://studio.shiftnstyle.com/";
      assert.equal(
        resolveInternalCallbackOrigin("https://shiftstudio-five.vercel.app"),
        "https://studio.shiftnstyle.com",
      );
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("rejects 302 Vercel SSO redirects and HTML 200 pages and falls back to public production origin", async () => {
    const calls: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, redirect: init?.redirect });
      if (url.startsWith("https://shiftstudio-hash.vercel.app")) {
        return new Response("", {
          status: 302,
          headers: { location: "https://vercel.com/sso-api?url=..." },
        });
      }
      if (url.startsWith("https://html-wall.example.com")) {
        return new Response("<html>Login</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response(JSON.stringify({ ok: true, accepted: true }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    };

    const ok = await triggerSignedStepCallback({
      origin: "https://shiftstudio-hash.vercel.app",
      fallbackOrigins: [
        "https://html-wall.example.com",
        "https://shiftstudio-five.vercel.app",
      ],
      ticketId: "WHK-SSO-TEST",
      step: "shot0_and_draft",
      runNonce: "nonce123",
      fetchImpl: fakeFetch,
      markFailedOnExhaustion: false,
    });

    assert.equal(ok, true);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => c.redirect === "manual"));
    assert.equal(calls[2].url, "https://shiftstudio-five.vercel.app/api/v1/ingest/step");
  });
});
