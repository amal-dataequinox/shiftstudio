import type { CategoryProfile, SizeProfile } from "./category-router";
import type { GarmentVisualLock, ShotAngle } from "./types";

export const GARMENT_FIDELITY_SYSTEM_INSTRUCTION = [
  "You are a precision commercial fashion catalog photographer specializing in South Asian luxury textiles (silk sarees, Kerala kasavu, organza, salwar sets, kurtis, lehengas, and tailored menswear).",
  "ABSOLUTE RULE #1 — IMMUTABLE GARMENT FIDELITY: Never alter, recolor, tint, lighten, darken, oversaturate, redesign, simplify, or embellish the garment shown in the reference product photograph(s). Treat the raw product photo pixels as ground-truth fabric, dye hue, weave sheen, sheerness, stripe/check pitch, border width, embroidery motif, print layout, neckline, sleeve length, and hemline.",
  "ABSOLUTE RULE #2 — DECOUPLED LIGHTING: Even inside rich heritage or moody architectural backdrops, keep calibrated neutral 5400K–5600K diffused key lighting directly on the garment so ZERO yellow/amber, red, blue, or green ambient light shifts the true fabric colors.",
  "ABSOLUTE RULE #3 — CLEAN CATALOG PRESENTATION: Always dress an authentic adult South Asian model with zero tattoos, zero handbags/purses, zero sunglasses, zero watches, zero cars, zero famous landmarks, and empty hands so nothing covers the dress design.",
].join(" ");

export interface BuiltPrompt {
  positivePrompt: string;
  negativePrompt: string;
  angleInstruction: string;
  systemInstruction: string;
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
        ? "SHOT 1 — FULL-LENGTH FRONT HERO VIEW: Head-to-toe vertical editorial portrait, model standing gracefully facing the camera with a slight relaxed weight shift, arms gently relaxed and hands empty so the saree body motifs, stacked waist pleats, contrast zari/kasavu border, shoulder pallu, and blouse neckline are 100% unobstructed from head to feet."
        : "SHOT 1 — FULL-LENGTH FRONT HERO VIEW: Head-to-toe vertical e-commerce catalog portrait, model facing the camera squarely with relaxed upright posture and arms slightly separated from the torso (hands empty) so lapels/neckline, front placket, yoke embroidery, buttons, pockets, kara borders, pattern alignment, and full hemline/footwear are 100% unobstructed.";

    case "midshot_detail":
      return profile.garmentClass === "saree"
        ? "SHOT 2 — CLOSER 3/4 MID-LENGTH DETAIL PORTRAIT: Knee-up or mid-thigh-up vertical editorial portrait of the EXACT SAME model in a slightly angled graceful pose inside the EXACT SAME architectural scene and lighting as Shot 1. Bring the camera closer so the shopper clearly inspects the fine silk/organza/cotton weave, exact dye shade, check/motif pitch, zari border work, pallu drape, and blouse neckline."
        : "SHOT 2 — CLOSER 3/4 MID-LENGTH DETAIL PORTRAIT: Mid-thigh-up or waist-up vertical editorial portrait of the EXACT SAME model in a relaxed slight 3/4 turn inside the EXACT SAME setting and lighting as Shot 1. Bring the camera closer so the shopper clearly inspects fabric weave, stitching, embroidery threadwork, collar/lapel roll, buttons, and border/print texture.";

    case "back":
      return profile.garmentClass === "saree"
        ? "SHOT 2 — FULL-LENGTH REAR VIEW: Head-to-toe vertical rear portrait of the EXACT SAME model in the EXACT SAME architectural scene and lighting as Shot 1, showing the back blouse cut, shoulder pallu flowing gracefully down the back to clearly display the full pallu design, motifs, tassels, and border, and neat rear drape at the hem. Model's head turned slightly in soft 3/4 profile or facing away, hair swept neatly up."
        : "SHOT 2 — FULL-LENGTH REAR VIEW: Head-to-toe straight-on rear catalog portrait of the EXACT SAME model in the EXACT SAME setting and lighting as Shot 1, model facing away from the camera with arms gently relaxed at sides to showcase back shoulder seam, yoke, rear vents, waist fit, and exact pattern continuation.";
  }
}

function buildVisualLockLines(lock: GarmentVisualLock | null | undefined): string[] {
  if (!lock) return [];
  const lines: string[] = [
    `  - Primary body color LOCK: ${lock.primaryColorName} (reference target ${lock.primaryColorHex}; luminance=${lock.colorLuminance}, temperature=${lock.colorTemperature}) — match EXACT raw-photo hue, value, and saturation; DO NOT shift lighter, darker, warmer, or cooler.`,
  ];
  if (lock.secondaryColorName) {
    lines.push(
      `  - Secondary / accent color LOCK: ${lock.secondaryColorName}${lock.secondaryColorHex ? ` (${lock.secondaryColorHex})` : ""} — keep exact contrast ratio vs body color.`,
    );
  }
  if (lock.borderColorName) {
    lines.push(
      `  - Border / zari / trim color LOCK: ${lock.borderColorName} — do NOT change gold to silver, copper to bright yellow, or recolor contrast borders.`,
    );
  }
  lines.push(
    `  - Fabric weave & finish LOCK: ${lock.fabricTypeAndFinish} (opacity: ${lock.sheerness.replace(/_/g, " ")}) — DO NOT convert matte cotton/linen into glossy satin, DO NOT turn sheer organza/net opaque, and preserve real slub/jacquard/embroidered relief.`,
    `  - Design / pattern / motif LOCK: ${lock.patternAndMotifs}`,
    `  - Construction / cut LOCK: ${lock.structuralDetails}`,
  );
  if (lock.hasVisibleBlouseOrInner) {
    lines.push(
      "  - Blouse / inner piece LOCK: Visible in the raw photo(s) — reproduce its EXACT color, fabric, sleeve length, and neckline without improvising.",
    );
  } else if (lock.recommendedBlouseNote) {
    lines.push(`  - Companion blouse pairing (folded saree fallback): ${lock.recommendedBlouseNote}`);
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
      ? garmentAttributes.map((attr) => `  - ${attr}`).join("\n")
      : "  - Replicate every visual attribute directly from the provided real product photo(s).";

  const visualLockLines = buildVisualLockLines(visualLock);

  const checklistLines = profile.garmentPreservationChecklist
    .map((item) => `  - ${item}`)
    .join("\n");

  const refLines: string[] = [];
  if (rawReferenceCount > 1) {
    refLines.push(
      `You are given ${rawReferenceCount} real product photographs of the EXACT SAME garment (Image 1 is the primary source; Images 2–${rawReferenceCount} are additional angles/close-ups of that same garment). Combine visual details from ALL ${rawReferenceCount} photos as strict ground truth for exact fabric weave, dye colors, check/print pitch, borders, embroidery, buttons, and trim.`,
    );
  } else {
    refLines.push(
      "You are given 1 real product photograph (Image 1) showing the raw flat-lay/folded/mannequin/hanger garment. Treat Image 1's textile pixels as strict ground truth when draping onto the model.",
    );
  }

  if (hasShot1ConsistencyAnchor) {
    refLines.push(
      "You are ALSO given the previously approved SHOT 1 on-model image labeled MODEL & SCENE CONSISTENCY ANCHOR. Keep the EXACT SAME human model (same face, hair, skin tone, build, minimal jewelry, footwear) AND the EXACT SAME background architecture, surface colors, and lighting — only change the camera distance/pose as requested below. ALWAYS defer to the RAW product photos (Images 1–N) for true fabric color, weave, and fine motif accuracy so zero drift compounds between shots.",
    );
  }

  const negativePrompt = [
    "altered garment color, hue drift, darkened/lightened dye, oversaturation, or desaturated faded fabric",
    "yellow, amber, red, blue, or green ambient light cast tinting the garment",
    "changed fabric texture (turning matte cotton shiny/satin, turning sheer organza opaque, smoothing away handloom slub or embroidery relief)",
    "changed pattern scale, simplified/hallucinated zari borders, missing stripes/checks, altered motif shapes, invented prints, or missing embroidery",
    "altered garment cut (turning sleeved dress sleeveless, shortened hem/sleeves, plunged neckline, wrong button count, invented lace/ruffles)",
    "raw photo bedsheet, shop floor, hanger, plastic clips, store price tags, folding boards, or mannequin neck/stand",
    "chest tattoos, arm tattoos, handbags, purses, luggage, sunglasses, wristwatches, cars, or foreground flower bouquets blocking the dress",
    "Eiffel Tower, famous tourist monuments, readable storefront signs, brand logos, text overlays, watermarks, borders, or split-screen collage",
    "distorted hands, extra or fused fingers, asymmetrical eyes, unnatural limb angles, floating feet",
    "heavy Instagram filter, vintage sepia wash, teal-orange LUT, vignette, or harsh shadows burying dark garment folds",
    ...profile.backdropNegativeHints,
  ].join("; ");

  const framingLine =
    angle === "midshot_detail"
      ? "- Framing: Centered vertical 3:4 portrait cropped cleanly around the knees or mid-thigh with comfortable headroom above the head, keeping the torso, main motifs, borders, embroidery, and neckline large, flat, and razor sharp."
      : "- Framing: Centered vertical 3:4 full-length portrait with comfortable headroom above the head and clean margin below the feet so the entire outfit, hem border, pallu end, and footwear are never cropped.";

  const sections = [
    `Create ONE single photorealistic, high-resolution luxury e-commerce on-model fashion photograph for ${brandName} (${profile.aspectRatioHint} vertical portrait framing).`,
    "",
    `PRODUCT: ${title ? `${title} — ` : ""}${productCategory} (Profile: ${profile.displayName}; Backdrop Preset: ${profile.backdropDisplayName})`,
    "",
    "REFERENCE INPUTS:",
    ...refLines,
    "Completely remove the raw photo's original background, white cutout, floor, bedsheet, shop rack, hanger, clips, price tags, or mannequin, and render the EXACT SAME garment naturally worn on a real adult human model.",
    "",
    "CAMERA ANGLE & POSE:",
    angleInstruction,
    "",
    "IMMUTABLE GARMENT SPECIFICATION (CRITICAL — DO NOT ALTER COLOR, DESIGN, OR FABRIC):",
    "Do NOT recolor, do NOT tint, do NOT redesign motifs, do NOT swap fabric finish, and do NOT simplify border/embroidery work.",
    ...(visualLockLines.length > 0 ? visualLockLines : []),
    "Extracted product attributes:",
    attributeLines,
    "Mandatory fidelity checklist:",
    checklistLines,
    "",
    "MODEL & SIZING / DRAPE:",
    `- Subject: ${profile.modelDescription}.`,
    `- Target size (${sizeProfile.normalizedLabel}): ${sizeProfile.fitInstruction}`,
    `- Styling & blouse fidelity: ${profile.stylingNotes}.`,
    "",
    `SCENE, CONTRAST & PHOTOGRAPHY (${profile.backdropDisplayName}):`,
    `- Contrast rationale: ${profile.backdropReason}`,
    `- Backdrop: ${profile.backdropDescription}`,
    `- Lighting (DECOUPLED COLOR-ACCURATE KEY): ${profile.lightingDescription}`,
    `- Camera: ${profile.cameraDescription}`,
    framingLine,
  ];

  if (fidelityCorrectionReasons && fidelityCorrectionReasons.length > 0) {
    sections.push(
      "",
      "CRITICAL CORRECTION REQUIRED FROM PREVIOUS ATTEMPT (FIX EVERY ITEM BELOW):",
      ...fidelityCorrectionReasons.map((r) => `  - FIX: ${r}`),
      "Match the RAW source product photo(s) strictly on color hue, fabric sheen, weave, motifs, border geometry, and garment cut.",
    );
  }

  if (customInstructions?.trim()) {
    sections.push("", "ADDITIONAL ADMIN INSTRUCTIONS:", customInstructions.trim());
  }

  sections.push(
    "",
    "AVOID (STRICT NEGATIVE CONSTRAINTS):",
    negativePrompt,
    "",
    "Return the generated catalog photograph directly as the image output.",
  );

  return {
    positivePrompt: sections.join("\n"),
    negativePrompt,
    angleInstruction,
    systemInstruction: GARMENT_FIDELITY_SYSTEM_INSTRUCTION,
  };
}
