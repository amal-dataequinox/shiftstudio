import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BACKDROP_PRESETS,
  BACKDROP_PRESET_LIST,
  inferGarmentVisualLockFromText,
  mapBackdropPresetToLegacySceneStyle,
  resolveBackdropPreset,
} from "@/lib/ai-queue/backdrop-presets";
import {
  extractSizeProfile,
  selectCategoryProfile,
} from "@/lib/ai-queue/category-router";
import {
  analyzeRawGarmentVisualLock,
  createDeterministicStudioPng,
  generateCatalogImage,
  validateGeneratedCatalogImage,
} from "@/lib/ai-queue/gemini.server";
import {
  detectImageMimeFromBytes,
  parseImageDimensions,
} from "@/lib/ai-queue/image-inspect.server";
import {
  GARMENT_FIDELITY_SYSTEM_INSTRUCTION,
  buildCatalogPrompt,
} from "@/lib/ai-queue/prompt-builder";
import {
  BACKDROP_PRESET_IDS,
  IngestTicketMetadataSchema,
  RESOLVED_BACKDROP_PRESET_IDS,
  type GarmentVisualLock,
} from "@/lib/ai-queue/types";

function makeLock(overrides: Partial<GarmentVisualLock> = {}): GarmentVisualLock {
  return {
    primaryColorName: "Ivory Cream",
    primaryColorHex: "#EFE9DC",
    secondaryColorName: null,
    secondaryColorHex: null,
    borderColorName: "Antique Gold Zari",
    colorLuminance: "very_light",
    colorTemperature: "warm",
    fabricTypeAndFinish: "Sheer silk organza with matte threadwork",
    sheerness: "sheer_organza",
    patternAndMotifs: "Small scalloped pearl border and scattered floral buttas",
    structuralDetails: "Unstitched 5.5m saree with woven pallu tassels",
    hasVisibleBlouseOrInner: false,
    recommendedBlouseNote:
      "Plain modest classic elbow-sleeve ivory cream blouse matching exact body color",
    source: "gemini_vision",
    analyzedAt: "2026-12-08T12:00:00.000Z",
    ...overrides,
  };
}

describe("Curated Editorial Backdrop Presets (Mahalekshmi Silks Reference)", () => {
  it("defines all 10 curated presets with valid DB-safe legacy scene mappings and no landmark/red-lamp artifacts", () => {
    assert.equal(RESOLVED_BACKDROP_PRESET_IDS.length, 10);
    assert.equal(BACKDROP_PRESET_LIST.length, 10);
    assert.equal(BACKDROP_PRESET_IDS[0], "auto");

    for (const preset of BACKDROP_PRESET_LIST) {
      assert.equal(BACKDROP_PRESETS[preset.id].id, preset.id);
      assert.ok(
        preset.legacySceneStyle === "kerala_heritage" ||
          preset.legacySceneStyle === "neutral_studio",
        `Preset ${preset.id} must map to a valid Postgres CHECK constraint scene_style`,
      );
      const mapped = mapBackdropPresetToLegacySceneStyle(preset.id);
      assert.ok(
        mapped === "kerala_heritage" || mapped === "neutral_studio",
        `Mapped sceneStyle for ${preset.id} must stay DB-safe`,
      );
      assert.match(preset.swatches[0], /^#[0-9A-Fa-f]{6}$/);
      assert.match(preset.swatches[1], /^#[0-9A-Fa-f]{6}$/);
      assert.match(preset.lightingDescription, /5400K|5500K|5600K/);
      assert.doesNotMatch(
        preset.backdropDescription.toLowerCase(),
        /eiffel tower|red lampshade|crimson lamp/,
      );
    }

    // Auto maps cleanly to fallback 'auto'
    assert.equal(mapBackdropPresetToLegacySceneStyle("auto"), "auto");
    assert.equal(mapBackdropPresetToLegacySceneStyle(undefined), "auto");
  });

  it("pairs light/sheer organza saree against antique carved teak door for anti-washout contrast", () => {
    const res = resolveBackdropPreset({
      profileKey: "womens_saree",
      categorySlug: "fancy-saree",
      productCategory: "Turkish Organza Saree",
      title: "Pearl White Crushed Organza Saree",
      visualLock: makeLock({
        primaryColorName: "Pearl White",
        primaryColorHex: "#F4F2EE",
        colorLuminance: "very_light",
        sheerness: "sheer_organza",
      }),
    });
    assert.equal(res.preset.id, "antique_teak_door");
  });

  it("pairs Kerala kasavu set saree and men's mundu with dark mossy temple stone", () => {
    const saree = resolveBackdropPreset({
      profileKey: "womens_saree",
      categorySlug: "set-saree",
      productCategory: "Kerala Set Saree",
      title: "Kasavu Tissue Set Saree with Peacock Mural",
      visualLock: makeLock({
        primaryColorName: "Off-White Kasavu",
        primaryColorHex: "#F2EBD9",
        colorLuminance: "very_light",
      }),
    });
    assert.equal(saree.preset.id, "kerala_temple_stone");

    const mundu = resolveBackdropPreset({
      profileKey: "mens_dhoti_mundu",
      categorySlug: "mens-dhoti",
      productCategory: "Men's Cotton Dhoti & Shirt Combo",
      visualLock: makeLock({
        primaryColorName: "Cream White",
        primaryColorHex: "#F4EFE6",
        colorLuminance: "very_light",
      }),
    });
    assert.equal(mundu.preset.id, "kerala_temple_stone");
  });

  it("blocks green-on-green foliage clash and orange/rust-on-brick clash", () => {
    const greenSaree = resolveBackdropPreset({
      profileKey: "womens_saree",
      categorySlug: "cotton-saree",
      productCategory: "Cotton Saree",
      title: "Pastel Pista Green Handloom Cotton Saree",
      visualLock: makeLock({
        primaryColorName: "Pista Green",
        primaryColorHex: "#B7C99E",
        colorLuminance: "light_pastel",
        colorTemperature: "cool",
        sheerness: "opaque",
      }),
    });
    assert.notEqual(greenSaree.preset.id, "garden_daylight_bokeh");

    const oliveSaree = resolveBackdropPreset({
      profileKey: "womens_saree",
      categorySlug: "daily-wear-saree",
      productCategory: "Daily Wear Saree",
      title: "Olive Green Daily Saree",
      visualLock: makeLock({
        primaryColorName: "Olive Green",
        primaryColorHex: "#5D6B3E",
        colorLuminance: "vibrant_rich",
        colorTemperature: "neutral",
        sheerness: "opaque",
      }),
    });
    assert.equal(oliveSaree.preset.id, "nalukettu_courtyard");
    assert.match(oliveSaree.reason.toLowerCase(), /green-on-green/);

    const rustSaree = resolveBackdropPreset({
      profileKey: "womens_saree",
      categorySlug: "fancy-saree",
      productCategory: "Silk Saree",
      title: "Burnt Orange Rust Terracotta Silk Saree",
      visualLock: makeLock({
        primaryColorName: "Burnt Orange Rust",
        primaryColorHex: "#B44C27",
        colorLuminance: "vibrant_rich",
        colorTemperature: "warm",
        sheerness: "opaque",
      }),
    });
    assert.notEqual(rustSaree.preset.id, "heritage_brick_arch");
    assert.equal(rustSaree.preset.id, "nalukettu_courtyard");
  });

  it("pairs cool jewel-tone turquoise lacha with warm heritage brick arch", () => {
    const lacha = resolveBackdropPreset({
      profileKey: "womens_kurta_ethnic",
      categorySlug: "churidar",
      productCategory: "Lehenga / Lacha",
      title: "Turquoise Blue Embroidered Lacha",
      visualLock: makeLock({
        primaryColorName: "Turquoise Blue",
        primaryColorHex: "#1E8799",
        colorLuminance: "vibrant_rich",
        colorTemperature: "cool",
        sheerness: "opaque",
      }),
    });
    assert.equal(lacha.preset.id, "heritage_brick_arch");
  });

  it("pairs ivory kurti with vintage mahogany salon (neutral ivory lampshades), lavender Chanderi churidar with garden bokeh, and black sharara with limestone terrace", () => {
    const ivoryKurti = resolveBackdropPreset({
      profileKey: "womens_kurta_ethnic",
      categorySlug: "womens-kurti",
      productCategory: "Anarkali Kurti",
      title: "Ivory White Embroidered Anarkali Kurti",
      visualLock: makeLock({
        primaryColorName: "Ivory White",
        primaryColorHex: "#F3EFE6",
        colorLuminance: "very_light",
        sheerness: "opaque",
      }),
    });
    assert.equal(ivoryKurti.preset.id, "vintage_mahogany_salon");

    const lavenderChuridar = resolveBackdropPreset({
      profileKey: "womens_kurta_ethnic",
      categorySlug: "churidar",
      productCategory: "Churidar",
      title: "Soft Lavender Chanderi Salwar Set",
      visualLock: makeLock({
        primaryColorName: "Soft Lavender",
        primaryColorHex: "#C9BDD9",
        colorLuminance: "light_pastel",
        colorTemperature: "cool",
        sheerness: "opaque",
      }),
    });
    assert.equal(lavenderChuridar.preset.id, "garden_daylight_bokeh");

    const blackSharara = resolveBackdropPreset({
      profileKey: "womens_kurta_ethnic",
      categorySlug: "churidar",
      productCategory: "Sharara Suit",
      title: "Jet Black Mirror-Work Sharara Set",
      visualLock: makeLock({
        primaryColorName: "Jet Black",
        primaryColorHex: "#17171A",
        colorLuminance: "dark",
        colorTemperature: "neutral",
        sheerness: "opaque",
      }),
    });
    assert.equal(blackSharara.preset.id, "limestone_terrace");
  });

  it("pairs dark navy men's suit with bright marble lobby and cream sherwani with deep twilight marble atrium", () => {
    const navySuit = resolveBackdropPreset({
      profileKey: "mens_formal_suit",
      categorySlug: "formal-suits",
      productCategory: "Men's Formal Suit",
      title: "Midnight Navy Three-Piece Suit",
      visualLock: makeLock({
        primaryColorName: "Midnight Navy",
        primaryColorHex: "#16243E",
        colorLuminance: "dark",
        colorTemperature: "cool",
        sheerness: "opaque",
      }),
    });
    assert.equal(navySuit.preset.id, "luxury_marble_lobby");

    const creamSherwani = resolveBackdropPreset({
      profileKey: "mens_formal_suit",
      categorySlug: "formal-suits",
      productCategory: "Men's Sherwani",
      title: "Ivory Cream Embroidered Wedding Sherwani",
      visualLock: makeLock({
        primaryColorName: "Ivory Cream",
        primaryColorHex: "#F1ECE1",
        colorLuminance: "very_light",
        colorTemperature: "warm",
        sheerness: "opaque",
      }),
    });
    assert.equal(creamSherwani.preset.id, "twilight_marble_atrium");
  });

  it("auto-shifts Clean Studio Cyclorama background to mid-greige #B5AFA6 for white/ivory garments", () => {
    const whiteRes = resolveBackdropPreset({
      profileKey: "womens_saree",
      productCategory: "Fancy Saree",
      backdropPreset: "neutral_studio",
      visualLock: makeLock({
        primaryColorName: "Pure White",
        primaryColorHex: "#FAFAFA",
        colorLuminance: "very_light",
      }),
    });
    assert.equal(whiteRes.preset.id, "neutral_studio");
    assert.match(whiteRes.backdropDescription, /#B5AFA6|greige/i);

    const darkRes = resolveBackdropPreset({
      profileKey: "mens_formal_suit",
      productCategory: "Men's Formal Suit",
      backdropPreset: "neutral_studio",
      visualLock: makeLock({
        primaryColorName: "Charcoal Black",
        primaryColorHex: "#1E1F22",
        colorLuminance: "dark",
      }),
    });
    assert.notEqual(whiteRes.backdropDescription, darkRes.backdropDescription);
  });
});

describe("Category Router & Zero-Drift Prompt Builder", () => {
  it("routes expanded Indian garment categories and enforces modest folded-saree blouse fallback + South Asian model", () => {
    const dhawani = selectCategoryProfile("Dhawani / Half Saree", {
      title: "Royal Purple Silk Dhawani Set",
    });
    assert.equal(dhawani.key, "womens_kurta_ethnic");
    assert.equal(dhawani.resolvedBackdropPreset, "nalukettu_courtyard");
    assert.match(dhawani.modelDescription, /South Asian/i);

    const organza = selectCategoryProfile("Turkish Organza Saree", {
      title: "Ivory White Scallop Organza Saree",
    });
    assert.equal(organza.key, "womens_saree");
    assert.equal(organza.resolvedBackdropPreset, "antique_teak_door");
    assert.match(organza.stylingNotes.toLowerCase(), /elbow|short[- ]sleeve/);
    assert.match(organza.stylingNotes.toLowerCase(), /modest|plain/);
  });

  it("embeds system instruction, IMMUTABLE GARMENT SPECIFICATION, decoupled 5500K lighting, and retry correction block", () => {
    const lock = makeLock({ hasVisibleBlouseOrInner: false });
    const profile = selectCategoryProfile("Organza Saree", {
      title: "Ivory Pearl Organza Saree",
      visualLock: lock,
    });
    const size = extractSizeProfile(["free size"], profile.gender, profile.garmentClass);

    const built = buildCatalogPrompt({
      ticketId: "DEQX-TEST-1",
      title: "Ivory Pearl Organza Saree",
      productCategory: "Organza Saree",
      profile,
      sizeProfile: size,
      garmentAttributes: ["pearl border", "sheer organza"],
      visualLock: lock,
      angle: "cover",
      rawReferenceCount: 2,
      hasShot1ConsistencyAnchor: false,
      fidelityCorrectionReasons: [
        "Border shifted from antique gold to pale silver — restore antique gold zari.",
      ],
    });

    assert.equal(built.systemInstruction, GARMENT_FIDELITY_SYSTEM_INSTRUCTION);
    assert.match(built.systemInstruction, /5400K|5600K/);
    assert.match(built.positivePrompt, /IMMUTABLE GARMENT SPECIFICATION/);
    assert.match(built.positivePrompt, /#EFE9DC/);
    assert.match(built.positivePrompt, /Companion blouse pairing/);
    assert.match(built.positivePrompt, /CRITICAL CORRECTION REQUIRED FROM PREVIOUS ATTEMPT/);
    assert.match(built.positivePrompt, /restore antique gold zari/);
    assert.match(built.negativePrompt.toLowerCase(), /eiffel|landmark|tattoo|handbag/);

    const visibleBlousePrompt = buildCatalogPrompt({
      ticketId: "DEQX-TEST-2",
      title: "Red Silk Saree",
      productCategory: "Kanjivaram Silk Saree",
      profile,
      sizeProfile: size,
      garmentAttributes: [],
      visualLock: makeLock({ hasVisibleBlouseOrInner: true }),
      angle: "cover",
      rawReferenceCount: 1,
      hasShot1ConsistencyAnchor: false,
    });
    assert.match(visibleBlousePrompt.positivePrompt, /Blouse \/ inner piece LOCK: Visible/);
    assert.doesNotMatch(
      visibleBlousePrompt.positivePrompt,
      /CRITICAL CORRECTION REQUIRED FROM PREVIOUS ATTEMPT/,
    );
  });

  it("keeps DEQX 6-field ingest payload backwards-compatible while accepting optional backdropPreset", () => {
    const legacy = IngestTicketMetadataSchema.parse({
      title: "Kerala Kasavu Set Saree",
      description: "Pure cotton gold kasavu",
      price: "1999",
      quantity: "3",
      audioUrl: "https://example.com/audio.ogg",
      rawImageUrls: ["https://example.com/cover.jpg"],
    });
    assert.equal(legacy.backdropPreset, undefined);

    const withPreset = IngestTicketMetadataSchema.parse({
      title: "Kerala Kasavu Set Saree",
      rawImageUrls: ["https://example.com/cover.jpg"],
      backdropPreset: "antique_teak_door",
    });
    assert.equal(withPreset.backdropPreset, "antique_teak_door");
  });

  it("paints distinct deterministic 600x800 mock studio PNGs per backdrop preset", () => {
    const teak = createDeterministicStudioPng({
      seed: "same-seed",
      sceneStyle: "kerala_heritage",
      backdropPreset: "antique_teak_door",
      angle: "cover",
    });
    const marble = createDeterministicStudioPng({
      seed: "same-seed",
      sceneStyle: "neutral_studio",
      backdropPreset: "luxury_marble_lobby",
      angle: "cover",
    });
    assert.equal(detectImageMimeFromBytes(teak), "image/png");
    assert.deepEqual(parseImageDimensions(teak), { width: 600, height: 800 });
    assert.equal(detectImageMimeFromBytes(marble), "image/png");
    assert.notEqual(
      Buffer.from(teak).equals(Buffer.from(marble)),
      true,
      "Different backdrop presets should produce distinct mock PNG palettes",
    );
  });
});

describe("Gemini Visual Lock, Fallback Config & Hard-Fail QA Rules", () => {
  it("falls back to text heuristic in mock mode and parses Gemini Vision JSON lock when live", async () => {
    const mockLock = await analyzeRawGarmentVisualLock({
      provider: "mock",
      productCategory: "Silk Saree",
      title: "Midnight Navy Zari Kanjivaram Silk Saree",
      rawImages: [],
    });
    assert.equal(mockLock.source, "text_heuristic");
    assert.equal(mockLock.colorLuminance, "dark");

    const heuristicDirect = inferGarmentVisualLockFromText({
      title: "Pure White Linen Shirt",
      productCategory: "Men's Shirt",
    });
    assert.equal(heuristicDirect.colorLuminance, "very_light");

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      primaryColorName: "Peacock Teal",
                      primaryColorHex: "#146B78",
                      secondaryColorName: "Antique Gold",
                      secondaryColorHex: "#B89342",
                      borderColorName: "Antique Gold Zari",
                      colorLuminance: "vibrant_rich",
                      colorTemperature: "cool",
                      fabricTypeAndFinish: "Lustrous Kanjivaram mulberry silk",
                      sheerness: "opaque",
                      patternAndMotifs: "Woven diamond checks with temple border",
                      structuralDetails: "Folded saree with unstitched contrast pallu",
                      hasVisibleBlouseOrInner: false,
                      recommendedBlouseNote:
                        "Plain modest classic elbow-sleeve peacock teal silk blouse",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const png = createDeterministicStudioPng({
      seed: "raw-teal",
      sceneStyle: "kerala_heritage",
      angle: "cover",
    });
    const visionLock = await analyzeRawGarmentVisualLock({
      provider: "gemini",
      apiKey: "test-key",
      productCategory: "Kanjivaram Silk Saree",
      title: "Silk Saree",
      rawImages: [{ bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/1.png" }],
      fetchImpl: fakeFetch,
    });
    assert.equal(visionLock.source, "gemini_vision");
    assert.equal(visionLock.primaryColorName, "Peacock Teal");
    assert.equal(visionLock.primaryColorHex, "#146B78");
    assert.equal(visionLock.colorTemperature, "cool");
  });

  it("hard-fails Vision QA when garmentColorMatch, patternPreservation, or fabricTextureMatch fails or colorShiftSeverity is severe", async () => {
    const png = createDeterministicStudioPng({
      seed: "qa-sample",
      sceneStyle: "kerala_heritage",
      backdropPreset: "antique_teak_door",
      angle: "cover",
    });

    const fakeQaFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      score: 86,
                      status: "passed",
                      summary: "Looks sharp overall but saree drifted warmer amber.",
                      colorShiftSeverity: "severe",
                      checks: {
                        anatomyAndLimbs: true,
                        garmentColorMatch: false,
                        patternPreservation: true,
                        structuralDetails: true,
                        fabricTextureMatch: true,
                        noHallucinatedObjects: true,
                        backgroundCleanliness: true,
                        backgroundContrastOk: true,
                      },
                      reasons: ["Warm lamp cast tinted ivory saree yellow."],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const qa = await validateGeneratedCatalogImage({
      provider: "gemini",
      apiKey: "test-key",
      rawImage: { bytes: png, mimeType: "image/png", sourceUrl: "https://example.com/raw.png" },
      generatedBytes: png,
      declaredMimeType: "image/png",
      productCategory: "Organza Saree",
      garmentAttributes: ["ivory white"],
      visualLock: makeLock(),
      angle: "cover",
      sceneStyle: "kerala_heritage",
      backdropPreset: "antique_teak_door",
      fetchImpl: fakeQaFetch,
    });

    assert.equal(qa.status, "failed");
    assert.equal(qa.colorShiftSeverity, "severe");
    assert.equal(qa.checks?.garmentColorMatch, false);
    assert.equal(qa.checks?.backgroundContrastOk, true);
  });

  it("strips unsupported systemInstruction/temperature/imageConfig on Gemini HTTP 400 and retries", async () => {
    const png = createDeterministicStudioPng({
      seed: "gen-sample",
      sceneStyle: "kerala_heritage",
      backdropPreset: "nalukettu_courtyard",
      angle: "cover",
    });
    const seenBodies: Array<Record<string, any>> = [];

    const fakeGenFetch: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      seenBodies.push(parsed);
      if (seenBodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: "Unknown field systemInstruction or temperature" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "image/png",
                      data: Buffer.from(png).toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const result = await generateCatalogImage(
      {
        provider: "gemini",
        apiKey: "test-key",
        ticketId: "DEQX-400",
        modelId: "gemini-3-pro-image",
        angle: "cover",
        sceneStyle: "kerala_heritage",
        backdropPreset: "nalukettu_courtyard",
        aspectRatio: "3:4",
        positivePrompt: "Render exact garment.",
        systemInstruction: GARMENT_FIDELITY_SYSTEM_INSTRUCTION,
        temperature: 0.2,
        primaryImage: {
          bytes: png,
          mimeType: "image/png",
          sourceUrl: "https://example.com/raw.png",
        },
        rawReferenceImages: [],
        fetchImpl: fakeGenFetch,
      },
      AbortSignal.timeout(10000),
    );

    assert.equal(seenBodies.length, 2);
    assert.ok(seenBodies[0].systemInstruction, "First request should send systemInstruction");
    assert.equal(seenBodies[0].generationConfig?.temperature, 0.2);
    assert.equal(seenBodies[1].systemInstruction, undefined);
    assert.equal(seenBodies[1].generationConfig?.temperature, undefined);
    assert.equal(result.mimeType, "image/png");
    assert.ok(result.bytes.byteLength > 1000);
  });
});
