import type { CategoryProfile, SizeProfile } from "./category-router";
import type { GarmentVisualLock, ShotAngle } from "./types";

export const GARMENT_FIDELITY_SYSTEM_INSTRUCTION = [
  "You are a precision commercial fashion catalog photographer.",
  "RULE #1 — PIXEL-EXACT GARMENT FIDELITY: Copy the garment from the raw product photo(s) identically. Never recolor, tint, lighten, darken, oversaturate muted pastels, alter fabric sheen/opacity, change border width, add unshown motifs, or convert flat prints/appliqués into 3D lace.",
  "RULE #2 — NEUTRAL 5500K GARMENT KEY LIGHT: Keep calibrated neutral white diffused light on the dress so backdrop colors never cast yellow, amber, red, blue, or green onto the fabric.",
  "RULE #3 — CLEAN CATALOG PRESENTATION: Dress an adult South Asian model with empty hands, zero tattoos, zero handbags, zero sunglasses, zero watches, and zero foreground props covering the outfit.",
].join(" ");

export interface BuiltPrompt {
  positivePrompt: string;
  negativePrompt: string;
  angleInstruction: string;
  systemInstruction: string;
  /** Concise single-block prompt with fidelity header + image index guide for OpenAI /v1/images/edits */
  editPrompt: string;
}

export interface BuildPromptParams {
  ticketId: string;
  title?: string | null;
  productCategory: string;
  brandName?: string;
  profile: CategoryProfile;
  sizeProfile: SizeProfile;
  garmentAttributes: string[];
  visualLock?: GarmentVisualLock | null;
  angle: ShotAngle;
  rawReferenceCount: number;
  hasShot1ConsistencyAnchor: boolean;
  customInstructions?: string | null;
  fidelityCorrectionReasons?: string[];
}

function getAngleInstruction(angle: ShotAngle, profile: CategoryProfile): string {
  switch (angle) {
    case "cover":
      return profile.garmentClass === "saree"
        ? "SHOT 1 — FULL-LENGTH FRONT HERO: Head-to-toe vertical portrait, model facing camera with relaxed posture and empty hands so the saree body motifs, stacked waist pleats, exact border, shoulder pallu, and blouse neckline are 100% unobstructed."
        : "SHOT 1 — FULL-LENGTH FRONT HERO: Head-to-toe vertical catalog portrait, model facing camera squarely with arms slightly relaxed and empty hands so neckline, placket, front surface details, borders, pattern alignment, and full hemline are 100% unobstructed.";

    case "midshot_detail":
      return profile.garmentClass === "saree"
        ? "SHOT 2 — CLOSER 3/4 DETAIL PORTRAIT: Knee-up or mid-thigh-up vertical portrait of the SAME model in a slight graceful angle inside the SAME scene and lighting as Shot 1, bringing the camera closer to inspect the exact fabric weave, dye shade, motif relief/spacing, border edge, pallu drape, and blouse."
        : "SHOT 2 — CLOSER 3/4 DETAIL PORTRAIT: Mid-thigh-up or waist-up vertical portrait of the SAME model in a relaxed 3/4 turn inside the SAME scene and lighting as Shot 1, clearly showing fabric weave, stitching, surface work, collar/neckline, closures, and border/print texture.";

    case "back":
      return profile.garmentClass === "saree"
        ? "SHOT 2 — FULL-LENGTH REAR VIEW: Head-to-toe vertical rear portrait of the SAME model in the SAME scene and lighting as Shot 1, hair neatly swept up, displaying the back blouse cut and shoulder pallu flowing down the back with its exact border and motifs."
        : "SHOT 2 — FULL-LENGTH REAR VIEW: Head-to-toe rear catalog portrait of the SAME model in the SAME scene and lighting as Shot 1, model facing away with arms relaxed to show back seams, yoke, vents, waist fit, and pattern continuation.";
  }
}

function isMutedPastelLock(lock: GarmentVisualLock | null | undefined): boolean {
  if (!lock) return false;
  return (
    lock.colorSaturation === "muted_pastel" ||
    lock.colorLuminance === "very_light" ||
    lock.colorLuminance === "light_pastel"
  );
}

function buildVisualLockLines(
  lock: GarmentVisualLock | null | undefined,
  garmentClass: CategoryProfile["garmentClass"],
): string[] {
  if (!lock) return [];
  const satLabel = lock.colorSaturation ?? (isMutedPastelLock(lock) ? "muted_pastel" : "soft_medium");
  const lines: string[] = [
    `- Body color LOCK: ${lock.primaryColorName} (target ${lock.primaryColorHex}; luminance=${lock.colorLuminance}, saturation=${satLabel}, temp=${lock.colorTemperature}). Match exact raw-photo hue, brightness, and chroma.`,
  ];

  if (isMutedPastelLock(lock)) {
    lines.push(
      "- ANTI-OVERSATURATION LOCK (CRITICAL): This garment has a soft/muted pastel dye. Preserve its exact delicate low-chroma softness — NEVER intensify dusty/blush pink into bright bubblegum/coral pink, NEVER push pale mint/aqua into vivid/neon cyan, and NEVER apply heavy editorial contrast or saturation boost.",
    );
  }

  if (lock.secondaryColorName) {
    lines.push(
      `- Secondary / accent color LOCK: ${lock.secondaryColorName}${lock.secondaryColorHex ? ` (${lock.secondaryColorHex})` : ""} — match exact raw-photo lightness & saturation.`,
    );
  }
  if (lock.borderColorName) {
    lines.push(
      `- Border / trim color LOCK: ${lock.borderColorName} — match exact width, tone, and finish without recoloring or brightening.`,
    );
  }
  lines.push(
    `- Fabric weave & finish LOCK: ${lock.fabricTypeAndFinish} (opacity: ${lock.sheerness.replace(/_/g, " ")}) — keep matte fabrics matte, sheer fabrics sheer, and preserve authentic slub/weave texture.`,
    `- Pattern & motifs LOCK: ${lock.patternAndMotifs}`,
  );
  if (lock.motifReliefAndDensity) {
    lines.push(
      `- Motif relief & spacing LOCK (CRITICAL): ${lock.motifReliefAndDensity}. Reproduce ONLY the exact flatness/relief, motif scale, and sparse vs. dense spacing shown in the raw photo(s) — NEVER tile, multiply, enlarge, or convert flat patchwork/print into raised 3D lace.`,
    );
  }
  lines.push(`- Cut & structure LOCK: ${lock.structuralDetails}`);

  if (lock.hasVisibleBlouseOrInner) {
    lines.push(
      "- Blouse / inner piece LOCK: Visible in raw photo(s) — copy its exact fabric, color, sleeve length, and neckline.",
    );
  } else if (garmentClass === "saree") {
    const blouseHint = lock.recommendedBlouseNote?.trim()
      ? lock.recommendedBlouseNote.trim()
      : `100% plain solid unpatterned matte elbow-sleeve or short-sleeve round-neck blouse matched quietly to ${lock.primaryColorName}`;
    lines.push(
      `- Folded-saree blouse fallback (STRICT): No blouse is shown in the raw photos. Pair ONLY with a 100% PLAIN, SOLID, UNPATTERNED, UNEMBELLISHED matte modest blouse (${blouseHint}) — ZERO floral print, ZERO motifs, ZERO brocade, ZERO lace, ZERO appliqué on the blouse.`,
    );
  } else if (lock.recommendedBlouseNote) {
    lines.push(`- Companion inner pairing: ${lock.recommendedBlouseNote}`);
  }
  return lines;
}

export function buildCatalogPrompt(params: BuildPromptParams): BuiltPrompt {
  const {
    title,
    productCategory,
    brandName = "StepNStyle",
    profile,
    sizeProfile,
    garmentAttributes,
    visualLock,
    angle,
    rawReferenceCount,
    hasShot1ConsistencyAnchor,
    customInstructions,
    fidelityCorrectionReasons,
  } = params;

  const angleInstruction = getAngleInstruction(angle, profile);
  const attributeLines =
    garmentAttributes.length > 0
      ? garmentAttributes.slice(0, 12).map((attr) => `- ${attr}`).join("\n")
      : "- Copy every visual detail directly from the raw product photo(s).";

  const visualLockLines = buildVisualLockLines(visualLock, profile.garmentClass);

  const checklistLines = profile.garmentPreservationChecklist
    .map((item) => `- ${item}`)
    .join("\n");

  const refLines: string[] = [];
  if (rawReferenceCount > 1) {
    refLines.push(
      `Images 1–${rawReferenceCount} are real photographs of the EXACT SAME garment (Image 1 = primary view; Images 2–${rawReferenceCount} = additional angles/close-ups). Treat their pixels as strict ground truth for dye hue, saturation, fabric finish, motif relief, spacing, and border width.`,
    );
  } else {
    refLines.push(
      "Image 1 is the real product photograph of the raw garment. Treat Image 1's pixels as strict ground truth for dye hue, saturation, fabric finish, motif relief, spacing, and border width.",
    );
  }

  if (hasShot1ConsistencyAnchor) {
    const anchorIdx = rawReferenceCount + 1;
    refLines.push(
      `Image ${anchorIdx} is the SHOT 1 MODEL & SCENE CONSISTENCY ANCHOR. Keep the EXACT SAME model (face, hair, skin tone, jewelry, footwear) and SAME backdrop/lighting while changing ONLY the camera framing/pose. Always defer to raw Images 1–${rawReferenceCount} for exact garment colors, motifs, and weave.`,
    );
  }

  const negativePrompt = [
    "altered garment hue, oversaturated pastels (e.g., muted blush turned bright bubblegum/coral pink, pale mint turned neon cyan), darkened/lightened dye, or color cast from backdrop",
    "changed fabric finish (matte cotton turned glossy satin, sheer weave turned opaque, flat print/appliqué turned into raised 3D floral lace)",
    "multiplied/tiled motifs, invented all-over embroidery, wrong border width, missing stripes/checks, altered cut/sleeves/neckline, or patterned/embroidered blouse invented for a folded saree",
    "raw photo bedsheet, shop floor, hanger, clips, price tags, folding boards, or mannequin",
    "tattoos, handbags, purses, sunglasses, wristwatches, cars, or props blocking the dress",
    "Eiffel Tower, famous monuments, readable signs, brand logos, text overlays, watermarks, borders, or split-screen collage",
    "distorted hands, extra fingers, unnatural anatomy, floating feet, heavy Instagram filter, sepia wash, or vignette",
    ...profile.backdropNegativeHints,
  ].join("; ");

  const framingLine =
    angle === "midshot_detail"
      ? "- Framing: Centered vertical 3:4 portrait cropped cleanly around the knees or mid-thigh with comfortable headroom, keeping motifs, borders, weave, and neckline razor sharp."
      : "- Framing: Centered vertical 3:4 full-length portrait with headroom above the head and clean margin below the feet so the full outfit and hem are never cropped.";

  const sections = [
    `Create ONE photorealistic vertical ${profile.aspectRatioHint} luxury e-commerce on-model fashion photograph for ${brandName}.`,
    `PRODUCT: ${title ? `${title} — ` : ""}${productCategory} (${profile.displayName} | ${profile.backdropDisplayName})`,
    "",
    "REFERENCE IMAGES:",
    ...refLines,
    "Remove the raw background, floor, bedsheet, rack, hanger, tags, or mannequin completely and drape this exact garment naturally onto the model.",
    "",
    "SHOT & POSE:",
    angleInstruction,
    "",
    "GARMENT FIDELITY LOCK (RAW PIXELS ARE GROUND TRUTH):",
    ...(visualLockLines.length > 0 ? visualLockLines : []),
    "Product metadata:",
    attributeLines,
    "Fidelity checks:",
    checklistLines,
    "",
    "MODEL & STYLING:",
    `- Model: ${profile.modelDescription}.`,
    `- Size (${sizeProfile.normalizedLabel}): ${sizeProfile.fitInstruction}`,
    `- Styling: ${profile.stylingNotes}.`,
    "",
    `BACKDROP & LIGHTING (${profile.backdropDisplayName}):`,
    `- Contrast rationale: ${profile.backdropReason}`,
    `- Scene: ${profile.backdropDescription}`,
    `- Lighting: ${profile.lightingDescription}`,
    `- Camera: ${profile.cameraDescription}`,
    framingLine,
  ];

  if (fidelityCorrectionReasons && fidelityCorrectionReasons.length > 0) {
    sections.push(
      "",
      "CRITICAL FIXES REQUIRED FROM PREVIOUS ATTEMPT (MUST RESOLVE EVERY ITEM):",
      ...fidelityCorrectionReasons.map((r) => `- FIX: ${r}`),
    );
  }

  if (customInstructions?.trim()) {
    sections.push("", "ADMIN NOTES:", customInstructions.trim());
  }

  sections.push("", "STRICTLY AVOID:", negativePrompt);

  const positivePrompt = sections.join("\n");
  const editPrompt = [
    "CRITICAL DIRECTIVES:",
    GARMENT_FIDELITY_SYSTEM_INSTRUCTION,
    "",
    positivePrompt,
  ].join("\n");

  return {
    positivePrompt,
    negativePrompt,
    angleInstruction,
    systemInstruction: GARMENT_FIDELITY_SYSTEM_INSTRUCTION,
    editPrompt,
  };
}

