import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_OPENAI_FLASH_IMAGE_MODEL,
  DEFAULT_OPENAI_PRO_IMAGE_MODEL,
  extractSizeProfile,
  selectCategoryProfile,
} from "@/lib/ai-queue/category-router";
import { createDeterministicStudioPng } from "@/lib/ai-queue/gemini.server";
import {
  analyzeRawGarmentVisualLockOpenAi,
  generateOpenAiCatalogImage,
  generateProductDraftOpenAi,
  testOpenAiConnection,
  validateGeneratedCatalogImageOpenAi,
} from "@/lib/ai-queue/openai.server";
import { ProviderRequestError } from "@/lib/ai-queue/retry.server";
import { resolveVisionProvider } from "@/lib/ai-queue/steps.server";
import { getDefaultStudioConfig } from "@/lib/settings.server";

describe("OpenAI GPT Image 2.6 & Vision Provider", () => {
  it("routes sarees/suits to gpt-image-2.6-sunburst (Pro) and kurtis/dhotis to gpt-image-2.6-flare (Standard)", () => {
    const saree = selectCategoryProfile("Cotton Silk Saree", {
      title: "Blush Pink Floral Applique Saree",
      provider: "openai",
    });
    assert.equal(saree.modelId, DEFAULT_OPENAI_PRO_IMAGE_MODEL);

    const suit = selectCategoryProfile("Men's Formal Suit", {
      title: "Midnight Navy 3-Piece Suit",
      provider: "openai",
    });
    assert.equal(suit.modelId, DEFAULT_OPENAI_PRO_IMAGE_MODEL);

    const kurti = selectCategoryProfile("Women's Kurti", {
      title: "Lavender Chanderi Kurti",
      provider: "openai",
    });
    assert.equal(kurti.modelId, DEFAULT_OPENAI_FLASH_IMAGE_MODEL);

    const custom = selectCategoryProfile("Cotton Saree", {
      provider: "openai",
      openaiProModel: "gpt-image-2.5-sunburst",
    });
    assert.equal(custom.modelId, "gpt-image-2.5-sunburst");
  });

  it("resolves Hybrid Auto vision provider accurately across key combinations", () => {
    const baseConfig = getDefaultStudioConfig();

    // Auto + both keys -> Gemini Flash (fast & near-free)
    assert.equal(
      resolveVisionProvider("openai", {
        config: { ...baseConfig, aiVisionProvider: "auto" },
        secrets: {
          geminiApiKey: "AIza-test",
          openaiApiKey: "sk-test",
        } as any,
      }),
      "gemini",
    );

    // Auto + OpenAI key only -> OpenAI Vision fallback
    assert.equal(
      resolveVisionProvider("openai", {
        config: { ...baseConfig, aiVisionProvider: "auto" },
        secrets: {
          geminiApiKey: "",
          openaiApiKey: "sk-test",
        } as any,
      }),
      "openai",
    );

    // Explicit "openai" preference -> OpenAI Vision even when Gemini key exists
    assert.equal(
      resolveVisionProvider("openai", {
        config: { ...baseConfig, aiVisionProvider: "openai" },
        secrets: {
          geminiApiKey: "AIza-test",
          openaiApiKey: "sk-test",
        } as any,
      }),
      "openai",
    );

    // Mock image provider always stays mock
    assert.equal(
      resolveVisionProvider("mock", {
        config: { ...baseConfig, aiVisionProvider: "openai" },
        secrets: { geminiApiKey: "AIza-test", openaiApiKey: "sk-test" } as any,
      }),
      "mock",
    );
  });

  it("constructs multipart/form-data with multiple image[] blobs, 1024x1536 size, high quality, and decodes b64_json", async () => {
    const png = createDeterministicStudioPng({
      seed: "openai-saree",
      sceneStyle: "kerala_heritage",
      backdropPreset: "antique_teak_door",
      angle: "cover",
    });

    let capturedUrl = "";
    let capturedAuth = "";
    let capturedForm: FormData | undefined;

    const fakeFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
      capturedForm = init?.body as FormData;
      return new Response(
        JSON.stringify({
          data: [
            {
              b64_json: Buffer.from(png).toString("base64"),
              revised_prompt: "Editorial saree portrait preserving pastel blush pink",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await generateOpenAiCatalogImage(
      {
        apiKey: "sk-test-1234",
        ticketId: "WHK-42B8F0AE",
        modelId: "gpt-image-2.6-sunburst",
        angle: "cover",
        quality: "high",
        editPrompt: "Preserve exact muted blush pink cotton saree and pale aqua border.",
        primaryImage: {
          bytes: png,
          mimeType: "image/png",
          sourceUrl: "https://example.com/raw1.png",
        },
        rawReferenceImages: [
          {
            bytes: png,
            mimeType: "image/png",
            sourceUrl: "https://example.com/raw2.png",
          },
        ],
        shot1ConsistencyAnchor: {
          bytes: png,
          mimeType: "image/png",
          sourceUrl: "https://example.com/shot1.png",
        },
        fetchImpl: fakeFetch,
      },
      AbortSignal.timeout(10000),
    );

    assert.equal(capturedUrl, "https://api.openai.com/v1/images/edits");
    assert.equal(capturedAuth, "Bearer sk-test-1234");
    const sentForm = capturedForm as FormData | undefined;
    assert.ok(sentForm instanceof FormData);
    assert.equal(sentForm.get("model"), "gpt-image-2.6-sunburst");
    assert.equal(sentForm.get("size"), "1024x1536");
    assert.equal(sentForm.get("quality"), "high");
    assert.equal(sentForm.get("output_format"), "jpeg");
    const uploadedBlobs = sentForm.getAll("image[]");
    assert.equal(uploadedBlobs.length, 3, "Should upload primary + aux raw + Shot 1 anchor");
    assert.match(String(sentForm.get("prompt")), /ATTACHED IMAGE ORDER/);

    assert.equal(result.providerId, "openai");
    assert.equal(result.modelId, "gpt-image-2.6-sunburst");
    assert.equal(result.mimeType, "image/png");
    assert.ok(result.bytes.byteLength > 1000);
  });

  it("retries OpenAI HTTP 400 after stripping unsupported output_format / image[] parameters", async () => {
    const png = createDeterministicStudioPng({
      seed: "openai-400",
      sceneStyle: "neutral_studio",
      angle: "cover",
    });
    const seenForms: FormData[] = [];

    const fakeFetch: typeof fetch = async (_url, init) => {
      seenForms.push(init?.body as FormData);
      if (seenForms.length === 1) {
        return new Response(
          JSON.stringify({
            error: { message: "Unknown parameter: 'output_format' and 'image[]'" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ b64_json: Buffer.from(png).toString("base64") }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await generateOpenAiCatalogImage(
      {
        apiKey: "sk-test",
        ticketId: "WHK-400",
        modelId: "gpt-image-2.6-flare",
        angle: "cover",
        editPrompt: "Preserve exact shirt.",
        primaryImage: { bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/1.png" },
        rawReferenceImages: [],
        fetchImpl: fakeFetch,
      },
      AbortSignal.timeout(10000),
    );

    assert.equal(seenForms.length, 2);
    assert.equal(seenForms[0].get("output_format"), "jpeg");
    assert.equal(seenForms[0].getAll("image[]").length, 1);
    assert.equal(seenForms[1].get("output_format"), null);
    assert.equal(seenForms[1].getAll("image").length, 1);
    assert.equal(result.providerId, "openai");
  });

  it("maps HTTP 429 to retryable ProviderRequestError with Retry-After and HTTP 401 to non-retryable", async () => {
    const png = createDeterministicStudioPng({
      seed: "openai-err",
      sceneStyle: "neutral_studio",
      angle: "cover",
    });

    await assert.rejects(
      () =>
        generateOpenAiCatalogImage(
          {
            apiKey: "sk-test",
            ticketId: "WHK-429",
            modelId: "gpt-image-2.6-sunburst",
            angle: "cover",
            editPrompt: "Test rate limit.",
            primaryImage: { bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/1.png" },
            rawReferenceImages: [],
            fetchImpl: async () =>
              new Response(
                JSON.stringify({ error: { message: "Rate limit exceeded" } }),
                { status: 429, headers: { "retry-after": "3", "content-type": "application/json" } },
              ),
          },
          AbortSignal.timeout(10000),
        ),
      (err: unknown) => {
        assert.ok(err instanceof ProviderRequestError);
        assert.equal(err.statusCode, 429);
        assert.equal(err.retryable, true);
        assert.equal(err.retryAfterMs, 3000);
        return true;
      },
    );

    await assert.rejects(
      () =>
        generateOpenAiCatalogImage(
          {
            apiKey: "sk-bad",
            ticketId: "WHK-401",
            modelId: "gpt-image-2.6-sunburst",
            angle: "cover",
            editPrompt: "Test auth error.",
            primaryImage: { bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/1.png" },
            rawReferenceImages: [],
            fetchImpl: async () =>
              new Response(
                JSON.stringify({ error: { message: "Invalid API key" } }),
                { status: 401, headers: { "content-type": "application/json" } },
              ),
          },
          AbortSignal.timeout(10000),
        ),
      (err: unknown) => {
        assert.ok(err instanceof ProviderRequestError);
        assert.equal(err.statusCode, 401);
        assert.equal(err.retryable, false);
        return true;
      },
    );
  });

  it("supports OpenAI Vision fallback for Stage 0 Visual Lock, Vision QA, Product Draft, and connection test", async () => {
    const png = createDeterministicStudioPng({
      seed: "openai-vision",
      sceneStyle: "kerala_heritage",
      backdropPreset: "antique_teak_door",
      angle: "cover",
    });

    const lock = await analyzeRawGarmentVisualLockOpenAi({
      apiKey: "sk-test",
      productCategory: "Cotton Silk Saree",
      title: "Blush Pink Floral Applique Saree",
      rawImages: [{ bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/1.png" }],
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    primaryColorName: "Muted Blush Pink",
                    primaryColorHex: "#E2C2C9",
                    secondaryColorName: "Pale Aqua",
                    secondaryColorHex: "#C2E0E3",
                    borderColorName: "Pale Aqua Border",
                    colorLuminance: "light_pastel",
                    colorSaturation: "muted_pastel",
                    colorTemperature: "warm",
                    fabricTypeAndFinish: "Matte sheer cotton cotta",
                    sheerness: "semi_sheer",
                    patternAndMotifs: "Sparse flat white floral appliqué",
                    motifReliefAndDensity: "flat sparse appliqué — NOT 3D lace",
                    structuralDetails: "Folded cotton saree",
                    hasVisibleBlouseOrInner: false,
                    recommendedBlouseNote: "Plain solid matte blush pink blouse",
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.equal(lock.source, "openai_vision");
    assert.equal(lock.colorSaturation, "muted_pastel");

    const qa = await validateGeneratedCatalogImageOpenAi({
      apiKey: "sk-test",
      rawImage: { bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/raw.png" },
      generatedBytes: png,
      declaredMimeType: "image/png",
      productCategory: "Cotton Silk Saree",
      garmentAttributes: ["muted blush pink"],
      visualLock: lock,
      angle: "cover",
      sceneStyle: "kerala_heritage",
      backdropPreset: "antique_teak_door",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    score: 93,
                    criticalFailure: false,
                    colorShiftSeverity: "none",
                    summary: "Exact pastel blush pink and pale aqua border preserved cleanly.",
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
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.equal(qa.status, "passed");
    assert.equal(qa.score, 93);
    assert.equal(qa.validatorModel, "gpt-4.1-mini");

    const catUuid = "11111111-1111-4111-8111-111111111101";
    const colUuid = "22222222-2222-4222-8222-222222222201";
    const profile = selectCategoryProfile("Cotton Silk Saree", { provider: "openai" });
    const draft = await generateProductDraftOpenAi({
      apiKey: "sk-test",
      ticketId: "WHK-42B8F0AE",
      title: "Pink Floral Applique Cotton Silk Saree",
      productCategory: "Cotton Silk Saree",
      bodyText: "Soft pastel pink cotton saree with pale aqua border.",
      garmentAttributes: ["muted blush pink", "pale aqua border"],
      parsedPrice: 1299,
      parsedQuantity: 4,
      rawImages: [{ bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/1.png" }],
      profile,
      sizeProfile: extractSizeProfile(["free size"], profile.gender, profile.garmentClass),
      categories: [{ id: catUuid, slug: "cotton-saree", name: "Cotton Saree", is_active: true }],
      collections: [{ id: colUuid, slug: "new-arrivals", name: "New Arrivals" }],
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: "Blush Pink Floral Applique Cotton Saree with Aqua Border",
                    subtitle: "Handcrafted Pastel Cotton Edit",
                    description:
                      "Soft muted blush pink cotton saree featuring delicate sparse white floral appliqués and a subtle pale aqua border.",
                    brand: "StepNStyle",
                    category_slug: "cotton-saree",
                    collection_slugs: ["new-arrivals"],
                    tags: ["cotton saree", "pastel pink", "floral applique", "aqua border", "daily wear"],
                    attributes: { color: "Blush Pink", fabric: "Cotton Silk" },
                    meta_title: "Blush Pink Floral Applique Cotton Saree | StepNStyle",
                    meta_description:
                      "Shop the Blush Pink Floral Applique Cotton Saree with pale aqua border at StepNStyle.",
                    hero_image_alt: "Model wearing blush pink floral applique cotton saree",
                    secondary_image_alt: "Detail view of floral applique cotton saree border",
                    size_values: ["Free Size"],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    assert.equal(draft.generated_by_model, "gpt-4.1-mini");
    assert.equal(draft.category_id, catUuid);
    assert.equal(draft.base_price, 1299);

    const connOk = await testOpenAiConnection(
      "sk-test",
      "gpt-image-2.6-sunburst",
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-4.1-mini" },
              { id: "gpt-image-2.6-flare" },
              { id: "gpt-image-2.6-sunburst" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    assert.equal(connOk.ok, true);
    assert.match(connOk.message, /gpt-image-2\.6-sunburst/);
    assert.deepEqual(connOk.availableImageModels, [
      "gpt-image-2.6-flare",
      "gpt-image-2.6-sunburst",
    ]);
  });
});
