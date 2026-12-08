import type { CategoryProfile, SizeProfile } from "./category-router";
import type { ShotAngle } from "./types";

export interface BuiltPrompt {
  positivePrompt: string;
  negativePrompt: string;
  angleInstruction: string;
}

export interface BuildPromptParams {
  ticketId: string;
  title?: string | null;
  productCategory: string;
  brandName?: string;
  profile: CategoryProfile;
  sizeProfile: SizeProfile;
  garmentAttributes: string[];
  angle: ShotAngle;
  rawReferenceCount: number;
  hasShot1ConsistencyAnchor: boolean;
  customInstructions?: string | null;
}

function getAngleInstruction(angle: ShotAngle, profile: CategoryProfile): string {
  switch (angle) {
    case "cover":
      return profile.garmentClass === "saree"
        ? "SHOT 1 — FULL-LENGTH FRONT HERO VIEW: Head-to-toe vertical editorial portrait, model standing gracefully facing the camera with a slight relaxed weight shift, arms relaxed at sides so the saree body motifs, stacked waist pleats, contrast zari/kasavu border, shoulder pallu, and blouse neckline are completely unobstructed from head to feet."
        : "SHOT 1 — FULL-LENGTH FRONT HERO VIEW: Head-to-toe vertical e-commerce catalog portrait, model facing the camera squarely with relaxed upright posture and arms slightly separated from the torso so lapels, front placket, buttons, pockets, kara/embroidery borders, pattern alignment, and full hemline/footwear are completely unobstructed.";

    case "midshot_detail":
      return profile.garmentClass === "saree"
        ? "SHOT 2 — CLOSER 3/4 MID-LENGTH DETAIL PORTRAIT: Knee-up or mid-thigh-up vertical editorial portrait of the EXACT SAME model in a slightly angled graceful pose inside the EXACT SAME room and lighting as Shot 1. Bring the camera closer so the viewer clearly inspects the fine silk/tissue weave, check/motif pitch, zari border work, pallu drape, and blouse neckline."
        : "SHOT 2 — CLOSER 3/4 MID-LENGTH DETAIL PORTRAIT: Mid-thigh-up or waist-up vertical editorial portrait of the EXACT SAME model in a relaxed slight 3/4 turn inside the EXACT SAME setting and lighting as Shot 1. Bring the camera closer so the viewer clearly sees fabric weave, stitching, collar/lapel roll, buttons, pocket square/embroidery, and border/print texture.";

    case "back":
      return profile.garmentClass === "saree"
        ? "SHOT 2 — FULL-LENGTH REAR VIEW: Head-to-toe vertical rear portrait of the EXACT SAME model in the EXACT SAME room and lighting as Shot 1, showing the back blouse cut/tassels, shoulder pallu flowing gracefully down the back to clearly display the full pallu design and border, and neat rear drape at the hem. Model's head turned slightly in soft 3/4 profile or facing away, hair swept neatly up."
        : "SHOT 2 — FULL-LENGTH REAR VIEW: Head-to-toe straight-on rear catalog portrait of the EXACT SAME model in the EXACT SAME setting and lighting as Shot 1, model facing away from the camera with arms gently relaxed at sides to showcase back shoulder seam, yoke, rear vents, waist fit, and exact pattern continuation.";
  }
}

export function buildCatalogPrompt(params: BuildPromptParams): BuiltPrompt {
  const {
    title,
    productCategory,
    brandName = "StepNStyle",
    profile,
    sizeProfile,
    garmentAttributes,
    angle,
    rawReferenceCount,
    hasShot1ConsistencyAnchor,
    customInstructions,
  } = params;

  const angleInstruction = getAngleInstruction(angle, profile);
  const attributeLines =
    garmentAttributes.length > 0
      ? garmentAttributes.map((attr) => `  - ${attr}`).join("\n")
      : "  - Replicate every visual attribute directly from the provided real product photo(s).";

  const checklistLines = profile.garmentPreservationChecklist
    .map((item) => `  - ${item}`)
    .join("\n");

  const refLines: string[] = [];
  if (rawReferenceCount > 1) {
    refLines.push(
      `You are given ${rawReferenceCount} real product photographs of the EXACT SAME garment (Image 1 is the primary source; Images 2–${rawReferenceCount} are additional angles/close-ups of that same garment). Combine visual details from ALL ${rawReferenceCount} photos to lock exact fabric weave, dye colors, check/print pitch, borders, embroidery, buttons, and trim.`,
    );
  } else {
    refLines.push(
      "You are given 1 real product photograph (Image 1) showing the raw flat-lay/hanger garment to dress onto the model.",
    );
  }

  if (hasShot1ConsistencyAnchor) {
    refLines.push(
      "You are ALSO given the previously approved SHOT 1 on-model image labeled MODEL & SCENE CONSISTENCY ANCHOR. Keep the EXACT SAME human model (same face, hair, skin tone, build, jewelry/footwear) AND the EXACT SAME background interior/backdrop and lighting warmth — only change the camera distance/pose as requested below. Always defer to the raw product photos for true fabric color and fine pattern details.",
    );
  }

  const isHeritage = profile.resolvedSceneStyle === "kerala_heritage";

  const negativePrompt = [
    "altered garment color, hue drift, or oversaturation",
    "changed pattern scale, missing stripes/checks, distorted zari/grid geometry",
    "wrong button count, changed lapel style, invented or removed pockets/embroidery",
    "raw photo bedsheet, shop floor, hanger, plastic clips, store price tags, or mannequin seams",
    "distorted hands, extra or fused fingers, asymmetrical eyes, unnatural limb angles, floating feet",
    "text overlays, watermarks, brand logos, borders, split-screen collage",
    "heavy Instagram filter, tinted color gels, or harsh shadows hiding garment details",
    isHeritage
      ? "cluttered messy room, modern plastic items, television, ceiling fan glare, or people in background"
      : "busy props, furniture, handbags, sunglasses, watches, or distracting studio equipment",
  ].join("; ");

  const cameraLine = isHeritage
    ? "- Camera: 85mm full-frame fashion editorial lens, f/4–f/5.6 (sharp crisp focus across the entire garment fabric with gentle depth-of-field bokeh on the heritage background), natural skin texture, color-accurate garment white balance."
    : "- Camera: 85mm full-frame fashion lookbook lens, f/8 sharpness across the entire garment fabric, natural skin texture, subtle grounded contact shadow under shoes/feet, neutral color-accurate 5500K white balance.";

  const framingLine =
    angle === "midshot_detail"
      ? "- Framing: Centered vertical 3:4 portrait cropped cleanly around the knees or mid-thigh with comfortable headroom above the head, keeping the torso, main pattern, borders, and neckline large and crisp."
      : "- Framing: Centered vertical 3:4 full-length portrait with comfortable headroom above the head and clean margin below the feet so the entire outfit and footwear are never cropped.";

  const sections = [
    `Create ONE single photorealistic, high-resolution e-commerce on-model fashion photograph for ${brandName} (${profile.aspectRatioHint} vertical portrait framing).`,
    "",
    `PRODUCT: ${title ? `${title} — ` : ""}${productCategory} (Catalog Profile: ${profile.displayName}; Scene: ${isHeritage ? "Kerala Heritage Interior" : "Clean Neutral Studio"})`,
    "",
    "REFERENCE INPUTS:",
    ...refLines,
    "Completely remove the raw photo's original background, floor, bedsheet, shop rack, hanger, clips, price tags, or mannequin, and render the garment naturally worn on a real human model.",
    "",
    "CAMERA ANGLE & POSE:",
    angleInstruction,
    "",
    "STRICT GARMENT DETAIL PRESERVATION (CRITICAL — DO NOT REDESIGN OR IMPROVISE):",
    "Extracted garment specifications:",
    attributeLines,
    "Mandatory fidelity checklist:",
    checklistLines,
    "",
    "MODEL & SIZING / DRAPE:",
    `- Subject: ${profile.modelDescription}.`,
    `- Target size (${sizeProfile.normalizedLabel}): ${sizeProfile.fitInstruction}`,
    `- Styling: ${profile.stylingNotes}.`,
    "",
    `SCENE & PHOTOGRAPHY (${brandName} ${isHeritage ? "Kerala Heritage Lookbook" : "Clean Studio Catalog"}):`,
    `- Backdrop: ${profile.backdropDescription}.`,
    `- Lighting: ${profile.lightingDescription}.`,
    cameraLine,
    framingLine,
  ];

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
  };
}
