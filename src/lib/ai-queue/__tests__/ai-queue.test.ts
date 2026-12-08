import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractSizeProfile,
  selectCategoryProfile,
} from "@/lib/ai-queue/category-router";
import { computeNextScheduledRuns } from "@/lib/ai-queue/batch.server";
import {
  cleanTicketTitle,
  extractImageUrlsFromMarkdown,
  extractStructuredFieldsFromMarkdown,
  inspectDeqxTokenExpiryWarning,
  isNewTicketStatus,
  parseDeqxTicketBundle,
} from "@/lib/ai-queue/deqx.server";
import {
  createDeterministicStudioPng,
  sanitizeProductDraft,
} from "@/lib/ai-queue/gemini.server";
import {
  detectImageMimeFromBytes,
  parseImageDimensions,
} from "@/lib/ai-queue/image-inspect.server";
import { buildCatalogPrompt } from "@/lib/ai-queue/prompt-builder";
import { resolveSelectedCatalogImages } from "@/lib/ai-queue/publisher.server";
import {
  ProviderRequestError,
  withExponentialRetry,
} from "@/lib/ai-queue/retry.server";
import {
  buildDeterministicSku,
  buildValidationSummary,
  slugifyText,
} from "@/lib/ai-queue/types";
import {
  UnsafeImageUrlError,
  assertSafeImageUrl,
  isInternalMediaRef,
} from "@/lib/ai-queue/url-safety.server";
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  signWebhookPayload,
} from "@/lib/crypto.server";

describe("ShiftStudio Category Router & Size Extraction", () => {
  it("routes formal suit to male pro model + neutral_studio", () => {
    const profile = selectCategoryProfile("Men's Formal Suit", {
      flashModel: "gemini-nano-banana-2.1",
      proModel: "gemini-3-pro-image",
    });
    assert.equal(profile.key, "mens_formal_suit");
    assert.equal(profile.gender, "male");
    assert.equal(profile.resolvedSceneStyle, "neutral_studio");
    assert.equal(profile.modelId, "gemini-3-pro-image");
  });

  it("routes kasavu set saree to female pro model + kerala_heritage", () => {
    const profile = selectCategoryProfile("Kerala Set Saree");
    assert.equal(profile.key, "womens_saree");
    assert.equal(profile.defaultCategorySlug, "set-saree");
    assert.equal(profile.resolvedSceneStyle, "kerala_heritage");
  });

  it("routes dhoti/mundu before generic mens casual", () => {
    const profile = selectCategoryProfile("Men's Cotton Dhoti & Shirt Combo");
    assert.equal(profile.key, "mens_dhoti_mundu");
    assert.equal(profile.resolvedSceneStyle, "kerala_heritage");
  });

  it("respects manual sceneStyle override", () => {
    const profile = selectCategoryProfile("Fancy Saree", {
      sceneStyle: "neutral_studio",
    });
    assert.equal(profile.resolvedSceneStyle, "neutral_studio");
  });

  it("extracts numeric, alpha, unstitched, and free sizes", () => {
    assert.equal(extractSizeProfile(["40 size", "cotton"], "male").optionValue, "40");
    assert.equal(extractSizeProfile(["size XL"], "female").optionValue, "XL");
    assert.equal(extractSizeProfile(["Unstitched salwar set"], "female").optionValue, "Unstitched");
    assert.equal(extractSizeProfile([], "female", "saree").optionValue, "Free Size");
  });
});

describe("DEQX Markdown Parsing & Strict Status Filtering", () => {
  it("accepts only status='new'", () => {
    assert.equal(isNewTicketStatus("new"), true);
    assert.equal(isNewTicketStatus(" NEW "), true);
    assert.equal(isNewTicketStatus("open"), false);
    assert.equal(isNewTicketStatus("resolved"), false);
  });

  it("strips audio blocks and non-image URLs while ranking cover first", () => {
    const md = `
- Description: Soft blue checkered 3-piece suit, 40 size
- Price: ₹4,599
- Quantity: 3
- Audio: https://cdn.example.com/media/audio/note.ogg
<audio controls><source src="https://cdn.example.com/voice.mp3" /></audio>
![image 2 back](https://cdn.example.com/back.jpg)
![cover front](https://cdn.example.com/front.jpg)
https://cdn.example.com/manual.pdf
`;
    const urls = extractImageUrlsFromMarkdown(md);
    assert.equal(urls[0], "https://cdn.example.com/front.jpg");
    assert.equal(urls[1], "https://cdn.example.com/back.jpg");
    assert.equal(urls.some((u) => u.endsWith(".ogg") || u.endsWith(".mp3") || u.endsWith(".pdf")), false);

    const fields = extractStructuredFieldsFromMarkdown(md);
    assert.equal(fields.price, 4599);
    assert.equal(fields.quantity, 3);
    assert.equal(fields.audioUrl, "https://cdn.example.com/media/audio/note.ogg");
  });

  it("strips brand prefixes from ticket titles & detects existing dedupe note", () => {
    assert.equal(cleanTicketTitle("Step N Style - Tissue Set Saree.", "TKT-1"), "Tissue Set Saree");
    assert.equal(cleanTicketTitle("Shift & Style: Formal Suit", "TKT-2"), "Formal Suit");

    const parsed = parseDeqxTicketBundle({
      ticket: {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        ticket_number: "TKT-1234",
        subject: "Shift N Style - Kanjivaram Silk Saree",
        description: "- Price: 8500\n- Quantity: 2\n![cover](https://cdn.example.com/saree.jpg)",
        status: "new",
        priority: "high",
      },
      attachments: [],
      comments: [{ id: "c1", comment: "[SNS-AI] Imported TKT-1234", is_internal: true }],
    });
    assert.equal(parsed.existingDeqxNoteDetected, true);
    assert.equal(parsed.price, 8500);
    assert.equal(parsed.quantity, 2);
  });

  it("warns proactively on near-expiring DEQX user JWT", () => {
    const exp = Math.floor(Date.now() / 1000) + 5 * 86400;
    const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
    const warning = inspectDeqxTokenExpiryWarning({
      baseUrl: "https://api.example.com",
      workspaceId: "ws",
      token: `hdr.${payload}.sig`,
      authMode: "bearer",
      tokenSource: "user_token",
      dedupeMarker: "[SNS-AI]",
      storefrontUrl: "https://shiftnstyle.com",
    });
    assert.ok(warning && warning.includes("expires in"));
  });
});

describe("Mock PNG, Draft Sanitizer, Prompt Builder & SSRF", () => {
  it("generates a valid 600x800 PNG passing binary inspection", () => {
    const png = createDeterministicStudioPng({
      seed: "TKT-TEST",
      sceneStyle: "kerala_heritage",
      angle: "cover",
    });
    assert.equal(detectImageMimeFromBytes(png), "image/png");
    assert.deepEqual(parseImageDimensions(png), { width: 600, height: 800 });
  });

  it("never invents price/stock in sanitizeProductDraft and builds deterministic SKU", () => {
    const profile = selectCategoryProfile("Formal Suit");
    const size = extractSizeProfile(["size 42"], "male");
    const draft = sanitizeProductDraft(
      {
        title: "Step N Style - Navy 3-Piece Suit.",
        description: "Crisp tailored suit in soft cotton blend for weddings and business.",
        hero_image_alt: "Navy suit on a hanger in store",
      },
      {
        ticketId: "TKT-AB12CD",
        fallbackTitle: "Navy Suit",
        fallbackDescription: "",
        parsedPrice: null,
        parsedQuantity: 4,
        brandName: "StepNStyle",
        skuPrefix: "SNS",
        profile,
        sizeProfile: size,
        categories: [{ id: "11111111-1111-4111-8111-111111111110", slug: "formal-suits", name: "Formal Suits", is_active: true }],
        collections: [],
        modelUsed: "mock",
      },
    );
    assert.equal(draft.base_price, 0);
    assert.ok(draft.price_warning);
    assert.equal(draft.variants[0].stock, 4);
    assert.equal(draft.variants[0].sku, "SNS-AB12CD-42");
    assert.equal(draft.slug, "navy-3-piece-suit");
    assert.ok(!/hanger/i.test(draft.hero_image_alt ?? ""));
    assert.equal(slugifyText("Set Saree & Blouse"), "set-saree-and-blouse");
    assert.equal(buildDeterministicSku("MAN-9F8E7D", "XL", "SST"), "SST-9F8E7D-XL");
  });

  it("includes Shot 1 anchor instructions in Shot 2 prompt", () => {
    const profile = selectCategoryProfile("Set Saree");
    const built = buildCatalogPrompt({
      ticketId: "TKT-1",
      title: "Tissue Set Saree",
      productCategory: "Set Saree",
      brandName: "StepNStyle",
      profile,
      sizeProfile: extractSizeProfile([], "female", "saree"),
      garmentAttributes: ["gold kasavu border"],
      angle: "midshot_detail",
      rawReferenceCount: 2,
      hasShot1ConsistencyAnchor: true,
    });
    assert.ok(built.positivePrompt.includes("MODEL & SCENE CONSISTENCY ANCHOR"));
    assert.ok(built.positivePrompt.includes("StepNStyle"));
  });

  it("blocks private IPv4/IPv6/non-HTTPS URLs and allows safe internal media paths", () => {
    assert.throws(() => assertSafeImageUrl("http://example.com/a.jpg"), UnsafeImageUrlError);
    assert.throws(() => assertSafeImageUrl("https://127.0.0.1/a.jpg"), UnsafeImageUrlError);
    assert.throws(() => assertSafeImageUrl("https://169.254.169.254/latest"), UnsafeImageUrlError);
    assert.throws(() => assertSafeImageUrl("https://192.168.1.5/a.jpg"), UnsafeImageUrlError);
    assert.equal(assertSafeImageUrl("https://cdn.example.com/dress.jpg").hostname, "cdn.example.com");
    assert.equal(isInternalMediaRef("/api/media/uploads/abc/raw1.png"), true);
    assert.equal(isInternalMediaRef("/api/media/../../etc/passwd"), false);
  });
});

describe("Retry, Batch Schedule, Crypto & Validation Summary", () => {
  it("retries retryable errors and fails fast on non-retryable 400", async () => {
    let calls = 0;
    const res = await withExponentialRetry(
      async () => {
        calls += 1;
        if (calls < 2) throw new ProviderRequestError("rate limit", { statusCode: 429, retryable: true });
        return "ok";
      },
      { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5, sleep: async () => undefined },
    );
    assert.equal(res.value, "ok");
    assert.equal(res.attempts, 2);

    let fastCalls = 0;
    await assert.rejects(() =>
      withExponentialRetry(
        async () => {
          fastCalls += 1;
          throw new ProviderRequestError("bad request", { statusCode: 400, retryable: false });
        },
        { maxRetries: 3, sleep: async () => undefined },
      ),
    );
    assert.equal(fastCalls, 1);
  });

  it("computes 2 upcoming twice-daily batch slots", () => {
    const runs = computeNextScheduledRuns(
      ["09:00", "21:00"],
      "Asia/Kolkata",
      new Date("2026-12-07T02:00:00Z"), // 07:30 IST
    );
    assert.equal(runs.length, 2);
    assert.equal(runs[0].slot, "2026-12-07@09:00");
    assert.equal(runs[1].slot, "2026-12-07@21:00");
  });

  it("encrypts/decrypts API keys, masks secrets, and signs webhooks", () => {
    const enc = encryptSecret("sk-test-secret-123456");
    assert.ok(enc.startsWith("v1:"));
    assert.equal(decryptSecret(enc), "sk-test-secret-123456");
    assert.equal(maskSecret("sk-test-secret-123456"), "sk-t••••••••3456");
    assert.ok(signWebhookPayload('{"ok":true}', "whsec_abc").startsWith("sha256="));
  });

  it("computes validation summary & ordered catalog image selections", () => {
    const basePair = {
      slotLabel: "heroShot" as const,
      angle: "cover" as const,
      rawUrl: "https://cdn.example.com/r1.jpg",
      aiUrl: "/api/media/ai-queue/t/h.png",
      storageBackend: "local-disk" as const,
      storageKey: "ai-queue/t/h.png",
      providerId: "mock" as const,
      modelId: "mock",
      sceneStyleUsed: "neutral_studio" as const,
      usedShot1Anchor: false,
      promptUsed: null,
      negativePromptUsed: null,
      referenceUrlsUsed: [],
      modelNotes: null,
      status: "generated" as const,
      validation: {
        status: "passed" as const,
        score: 90,
        criticalFailure: false,
        summary: "ok",
        reasons: [],
        checks: null,
        validatorModel: "mock",
        mimeType: "image/png",
        bytes: 4000,
        dimensions: { width: 600, height: 800 },
        checkedAt: new Date().toISOString(),
      },
      selectedForCatalog: "ai" as const,
      attempts: 1,
      attemptLogs: [],
      durationMs: 120,
      errorMessage: null,
      generatedAt: new Date().toISOString(),
    };
    const pairs = [
      { ...basePair, index: 0 },
      { ...basePair, index: 1, slotLabel: "detailShot" as const, selectedForCatalog: "raw" as const },
    ];
    const summary = buildValidationSummary(pairs);
    assert.equal(summary.overallPassed, true);
    assert.equal(summary.averageScore, 90);

    const selected = resolveSelectedCatalogImages(pairs);
    assert.equal(selected[0].kind, "ai");
    assert.equal(selected[1].kind, "raw");
  });
});
