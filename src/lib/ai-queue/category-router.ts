import type { ResolvedSceneStyle, SceneStyle } from "./types";

export type CategoryProfileKey =
  | "mens_formal_suit"
  | "mens_dhoti_mundu"
  | "mens_casual_ethnic"
  | "womens_saree"
  | "womens_kurta_ethnic"
  | "womens_western"
  | "default_apparel";

export type ModelGender = "male" | "female" | "neutral";

export type GarmentClass = "suit" | "upper_body" | "saree" | "ethnic_set" | "dresses" | "apparel";

export interface CategoryProfile {
  key: CategoryProfileKey;
  displayName: string;
  gender: ModelGender;
  garmentClass: GarmentClass;
  defaultCategorySlug: string | null;
  defaultSceneStyle: ResolvedSceneStyle;
  resolvedSceneStyle: ResolvedSceneStyle;
  modelId: string;
  modelDescription: string;
  backdropDescription: string;
  lightingDescription: string;
  stylingNotes: string;
  garmentPreservationChecklist: string[];
  aspectRatioHint: "3:4";
  matchedKeywords: string[];
}

export interface SizeProfile {
  rawToken: string | null;
  optionValue: string;
  normalizedLabel: string;
  fitInstruction: string;
}

export const DEFAULT_FLASH_IMAGE_MODEL = "gemini-nano-banana-2.1";
export const DEFAULT_PRO_IMAGE_MODEL = "gemini-3-pro-image";

const KERALA_HERITAGE_BACKDROP =
  "Warm traditional Kerala heritage home interior with editorial catalog aesthetic: carved dark teakwood pillar and vintage cabinet softly out of focus in the background, warm textured cream-beige plaster wall, a lit traditional brass nilavilakku oil lamp on one side, a subtle framed floral artwork, and polished warm cream marble floor — tasteful, refined, and uncluttered with zero modern distractions";

const KERALA_HERITAGE_LIGHTING =
  "Warm natural window-diffused editorial daylight balanced with soft neutral fill directly on the garment so authentic silk luster, zari metallic sheen, cotton slub weave, and exact dye hues remain 100% color-accurate without heavy yellow cast";

const NEUTRAL_STUDIO_BACKDROP =
  "Seamless matte light warm-grey / soft ivory studio cyclorama (#F2F0EC), completely clean and uncluttered, subtle natural floor-to-wall gradient with soft grounded contact shadow beneath the footwear";

const NEUTRAL_STUDIO_LIGHTING =
  "Crisp yet diffused three-point 5500K color-calibrated editorial softbox lighting that defines fabric weave, lapel roll, seam stitching, and exact true-to-life garment color without harsh specular blowout";

function readEnv(key: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env[key]?.trim() || undefined;
}

function applySceneStyle(
  base: Omit<CategoryProfile, "resolvedSceneStyle" | "backdropDescription" | "lightingDescription">,
  sceneStyle: SceneStyle = "auto",
): CategoryProfile {
  const resolved: ResolvedSceneStyle =
    sceneStyle === "auto" ? base.defaultSceneStyle : sceneStyle;
  return {
    ...base,
    resolvedSceneStyle: resolved,
    backdropDescription:
      resolved === "kerala_heritage" ? KERALA_HERITAGE_BACKDROP : NEUTRAL_STUDIO_BACKDROP,
    lightingDescription:
      resolved === "kerala_heritage" ? KERALA_HERITAGE_LIGHTING : NEUTRAL_STUDIO_LIGHTING,
  };
}

export function selectCategoryProfile(
  productCategory: string,
  options?: {
    title?: string;
    attributes?: string[];
    sceneStyle?: SceneStyle;
    modelOverride?: string;
    flashModel?: string;
    proModel?: string;
  },
): CategoryProfile {
  const flashModel =
    options?.flashModel || readEnv("GEMINI_IMAGE_MODEL") || DEFAULT_FLASH_IMAGE_MODEL;
  const proModel =
    options?.proModel || readEnv("GEMINI_IMAGE_MODEL_PRO") || DEFAULT_PRO_IMAGE_MODEL;
  const sceneStyle = options?.sceneStyle ?? "auto";
  const categoryText = productCategory.trim();
  const primaryText = [categoryText, options?.title ?? ""].filter(Boolean).join(" ");
  const broadText = [categoryText, options?.title ?? "", ...(options?.attributes ?? [])]
    .filter(Boolean)
    .join(" ");

  const buildSuit = (matched: string[]) => ({
    key: "mens_formal_suit" as const,
    displayName: "Men's Formal Suit / Tailoring",
    gender: "male" as const,
    garmentClass: "suit" as const,
    defaultCategorySlug: "formal-suits",
    defaultSceneStyle: "neutral_studio" as const,
    modelId: options?.modelOverride || readEnv("AI_MODEL_MENS_SUIT") || proModel,
    modelDescription:
      "Adult South Asian male fashion model (late 20s to early 30s), poised confident expression, well-groomed hair and subtle beard, clean natural skin tone",
    stylingNotes:
      "If only the suit/jacket is supplied without footwear, pair discreetly with understated dark leather formal shoes (derbies/oxfords) and a crisp plain white or neutral inner shirt only when required by the open neckline; never add unsolicited pocket squares, brooches, watches, sunglasses, or ties unless visible in the raw garment photos",
    garmentPreservationChecklist: [
      "Exact lapel geometry (notch, peak, or shawl) and lapel width",
      "Exact button count, button spacing, button stance, and button color/finish",
      "Exact check/stripe/herringbone pattern spacing, grid angle, and alignment across chest, sleeves, waistcoat, and trousers",
      "Exact number of pieces (two-piece vs three-piece with waistcoat) and pocket style",
      "True fabric hue and sheen under calibrated neutral lighting",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const buildDhoti = (matched: string[]) => ({
    key: "mens_dhoti_mundu" as const,
    displayName: "Men's Dhoti / Mundu / Combo",
    gender: "male" as const,
    garmentClass: "ethnic_set" as const,
    defaultCategorySlug: "dhoti-mundu",
    defaultSceneStyle: "kerala_heritage" as const,
    modelId: options?.modelOverride || readEnv("AI_MODEL_MENS_DHOTI") || flashModel,
    modelDescription:
      "Adult South Asian male fashion model (late 20s to early 30s), poised traditional Kerala editorial stance, clean grooming, warm serene expression",
    stylingNotes:
      "Drape the dhoti/mundu neatly full-length around the waist (classic South Indian wrap) so the kara border stripe and any printed artwork remain flat, crisp, and completely visible along the lower hem and vertical edge. If a matching shirt is included in raw photos, dress the model in that exact shirt; otherwise pair with a minimal plain solid white or ivory cotton shirt and simple traditional leather sandals",
    garmentPreservationChecklist: [
      "Exact kara border stripe color, width, and metallic kasavu/contrast trim",
      "Exact printed motif placement, spacing, scale, and colors along border/body",
      "Exact off-white/cream/colored cotton body hue and matte handloom weave",
      "When paired with a shirt in raw photos, exact check/stripe pattern, collar, buttons, and sleeve length",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const buildSaree = (matched: string[], slug = "fancy-saree") => ({
    key: "womens_saree" as const,
    displayName: "Women's Saree / Heritage Drape",
    gender: "female" as const,
    garmentClass: "saree" as const,
    defaultCategorySlug: slug,
    defaultSceneStyle: "kerala_heritage" as const,
    modelId: options?.modelOverride || readEnv("AI_MODEL_SAREE") || proModel,
    modelDescription:
      "Adult South Asian female editorial fashion model (mid-20s to early 30s), graceful relaxed posture, warm serene smile, hair neatly styled in a soft low bun or swept back so neckline, blouse, and pallu border remain fully unobstructed",
    stylingNotes:
      "Classic Nivi saree drape with crisp, evenly stacked waist pleats and an open or neatly pleated shoulder pallu highlighting authentic border and pallu motifs. Use the matching blouse visible in the source photo (or a minimal plain blouse matching the saree's border/body tone if unstitched). Keep traditional jewelry delicate and minimal so 100% of attention stays on the saree weave",
    garmentPreservationChecklist: [
      "Exact body color, dual-tone silk sheen, and contrast border hue",
      "Exact zari border width, kasavu/tissue check scale, temple/korvai edge, and woven motif density",
      "Exact pallu design, stripes, tassels (kuchus), and butta spacing across the body",
      "Authentic fabric stiffness and drape weight (tissue/organza vs Kanjivaram silk vs semi-tussar vs cotton)",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const buildWomensEthnic = (matched: string[], slug = "kurti") => ({
    key: "womens_kurta_ethnic" as const,
    displayName: "Women's Kurta / Salwar / Ethnic Set",
    gender: "female" as const,
    garmentClass: "ethnic_set" as const,
    defaultCategorySlug: slug,
    defaultSceneStyle: "kerala_heritage" as const,
    modelId: options?.modelOverride || readEnv("AI_MODEL_WOMENS_ETHNIC") || flashModel,
    modelDescription:
      "Adult South Asian female fashion model (mid-20s to early 30s), poised graceful stance, soft natural makeup, hair swept back so yoke embroidery and neckline remain completely unobstructed",
    stylingNotes:
      "If unstitched salwar fabric pieces are provided, render them neatly tailored in a classic straight-cut kurta + matching bottom + draped dupatta faithfully using the exact fabric patterns shown. Keep footwear simple neutral flats/juttis and minimal delicate jewelry",
    garmentPreservationChecklist: [
      "Exact neckline cut, placket buttons/tassels, and yoke embroidery placement",
      "Exact sleeve length, cuff trim, side slits, and hemline length",
      "Exact print scale, motif repeat spacing, and contrast borders across kurta, bottom, and dupatta",
      "True matte cotton / linen / rayon / chanderi / silk fabric finish",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const buildMensCasual = (matched: string[], isKurta = false) => ({
    key: "mens_casual_ethnic" as const,
    displayName: isKurta ? "Men's Kurta / Ethnic Wear" : "Men's Apparel / Shirt",
    gender: "male" as const,
    garmentClass: "upper_body" as const,
    defaultCategorySlug: "mens-kurta",
    defaultSceneStyle: (isKurta ? "kerala_heritage" : "neutral_studio") as ResolvedSceneStyle,
    modelId: options?.modelOverride || readEnv("AI_MODEL_MENS_CASUAL") || flashModel,
    modelDescription:
      "Adult South Asian male fashion model (late 20s to early 30s), relaxed upright posture, clean grooming, warm natural expression",
    stylingNotes: isKurta
      ? "Pair the kurta with clean solid off-white/ivory churidar or straight cotton pajama and simple traditional leather sandals; keep focus strictly on the kurta fabric, placket, and detailing"
      : "If only an upper garment is supplied, pair with understated solid neutral tailored trousers/chinos and clean leather shoes; omit extra accessories",
    garmentPreservationChecklist: [
      "Exact collar / mandarin band shape and placket button count",
      "Exact fabric pattern spacing, embroidery, and weave texture",
      "Exact pocket placement, sleeve cuff detail, and hem shape",
      "Accurate color hue and true fabric texture",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const buildWomensWestern = (matched: string[]) => ({
    key: "womens_western" as const,
    displayName: "Women's Contemporary / Western",
    gender: "female" as const,
    garmentClass: "dresses" as const,
    defaultCategorySlug: null,
    defaultSceneStyle: "neutral_studio" as const,
    modelId: options?.modelOverride || readEnv("AI_MODEL_WOMENS_WESTERN") || flashModel,
    modelDescription:
      "Adult South Asian female fashion model (mid-20s to early 30s), modern relaxed lookbook stance, natural expression, hair neatly styled away from collar and shoulders",
    stylingNotes:
      "Minimal neutral footwear and zero extraneous props; keep garment silhouette, seams, and pattern completely unobstructed",
    garmentPreservationChecklist: [
      "Exact silhouette, waist definition, pleating, gathers, and hem length",
      "Exact print, stripe, or check spacing and dye saturation",
      "Exact collar, buttons, zippers, darts, and sleeve volume",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const matchIn = (text: string) => {
    const dhoti = text.match(/\b(dhoti|dothi|dhothi|mundu|veshti|kara\s+print)\b/i);
    if (dhoti) return buildDhoti([dhoti[0]]);

    const suit = text.match(
      /\b(formal\s+suit|(?:3|2|three|two)[- ]?piece\s+(?:formal\s+)?suit|business\s+suit|tuxedo|bandhgala|jodhpuri|sherwani|blazer|waistcoat)\b/i,
    );
    if (suit) return buildSuit([suit[0]]);

    const saree = text.match(
      /\b(saree|sari|kanjivaram|kanchipuram|banarasi|tussar|kasavu|set\s+saree|fancy\s+saree|organza\s+saree|silk\s+saree|paithani|chanderi\s+saree|handloom\s+saree|cotton\s+saree|daily\s+wear\s+saree)\b/i,
    );
    if (saree) {
      let slug = "fancy-saree";
      if (/\b(kanjivaram|kanchipuram)\b/i.test(text)) slug = "kanjivaram-saree";
      else if (/\b(set\s+saree|kasavu|tissue\s+set)\b/i.test(text)) slug = "set-saree";
      else if (/\btussar\b/i.test(text)) slug = "semi-tussar-saree";
      else if (/\bcotton\s+saree\b/i.test(text)) slug = "cotton-saree";
      else if (/\bdaily\s+wear\b/i.test(text)) slug = "daily-wear-saree";
      return buildSaree([saree[0]], slug);
    }

    if (
      /\b(men'?s|male|boy'?s|dennis\s+morton)\b/i.test(text) &&
      /\b(kurth?[ai]|pajama|pyjama|nehru|modi\s+jacket)\b/i.test(text)
    ) {
      return buildMensCasual(["men's kurta"], true);
    }

    const womensEthnic = text.match(
      /\b(unstitched\s+salwar|churidar|salwar|shalwar|anarkali|lehenga|dupatta|patiala|kameez|kurth?i|kurth?a|ethnic\s+set|suit\s+set)\b/i,
    );
    if (womensEthnic) {
      let slug = "kurti";
      if (/\bunstitched\s+salwar\b/i.test(text)) slug = "unstitched-salwar";
      else if (/\bchuridar\b/i.test(text)) slug = "churidar";
      return buildWomensEthnic([womensEthnic[0]], slug);
    }

    const bareSuit = text.match(/\bsuit\b/i);
    if (bareSuit) return buildSuit([bareSuit[0]]);

    const mensCasual = text.match(
      /\b(men'?s|shirt|trouser|pant|chinos|polo|nehru\s+jacket|modi\s+jacket)\b/i,
    );
    if (mensCasual) return buildMensCasual([mensCasual[0]], false);

    const womensWestern = text.match(
      /\b(women'?s|dress|gown|skirt|top|blouse|co-?ord|jumpsuit|kaftan|tunic)\b/i,
    );
    if (womensWestern) return buildWomensWestern([womensWestern[0]]);

    return null;
  };

  const matched = matchIn(categoryText) ?? matchIn(primaryText) ?? matchIn(broadText);
  if (matched) return applySceneStyle(matched, sceneStyle);

  return applySceneStyle(
    {
      key: "default_apparel",
      displayName: "General Apparel",
      gender: "neutral",
      garmentClass: "apparel",
      defaultCategorySlug: null,
      defaultSceneStyle: "neutral_studio",
      modelId: options?.modelOverride || readEnv("AI_MODEL_DEFAULT") || flashModel,
      modelDescription:
        "Adult South Asian fashion model matched naturally to the garment's cut and silhouette, upright posture, neutral expression",
      stylingNotes:
        "Keep styling minimal and unobtrusive so 100% of attention stays on the source garment",
      garmentPreservationChecklist: [
        "Exact colors, print/pattern geometry, and spacing",
        "Exact fasteners, seams, trims, and embroidery placement",
        "Authentic fabric texture and drape weight",
      ],
      aspectRatioHint: "3:4",
      matchedKeywords: [],
    },
    sceneStyle,
  );
}

export function extractSizeProfile(
  attributes: string[],
  gender: ModelGender,
  garmentClass?: GarmentClass,
): SizeProfile {
  const joined = attributes.join(" | ");

  if (/\bunstitched\b/i.test(joined)) {
    return {
      rawToken: "unstitched",
      optionValue: "Unstitched",
      normalizedLabel: "Unstitched fabric tailored to standard medium drape",
      fitInstruction:
        "Show the unstitched fabric pieces neatly tailored and draped on a standard medium-frame model while preserving every printed/woven section accurately.",
    };
  }

  if (/\bfree\s*size\b|\bone\s*size\b/i.test(joined) || garmentClass === "saree") {
    return {
      rawToken: "free size",
      optionValue: "Free Size",
      normalizedLabel: "Free Size",
      fitInstruction:
        "Use a standard average-frame model wearing a graceful, naturally flowing drape with authentic pleats and proportions.",
    };
  }

  const numMatch =
    joined.match(/\b(?:size\s*[:=-]?\s*)(\d{2})(?:\s*(R|S|L|regular|slim|tall))?\b/i) ??
    joined.match(/\b(\d{2})(?:\s*(R|S|L))?\s*(?:size|chest|waist|in|inch)\b/i);

  if (numMatch) {
    const sizeNum = Number.parseInt(numMatch[1], 10);
    const suffix = numMatch[2]?.toUpperCase().slice(0, 1) ?? "";
    const token = `${sizeNum}${suffix}`.trim();
    if (sizeNum >= 32 && sizeNum <= 54) {
      let build: string;
      if (gender === "male") {
        if (sizeNum <= 36) build = "lean/slim male model frame";
        else if (sizeNum <= 40) build = "standard athletic-medium male model frame";
        else if (sizeNum <= 44) build = "broad-shouldered regular-large male model frame";
        else build = "fuller plus-size broad male model frame";
      } else {
        if (sizeNum <= 34) build = "petite/slim female model frame";
        else if (sizeNum <= 38) build = "standard medium female model frame";
        else if (sizeNum <= 42) build = "curvy regular-large female model frame";
        else build = "fuller plus-size female model frame";
      }
      return {
        rawToken: token,
        optionValue: token,
        normalizedLabel: `Size ${token}`,
        fitInstruction: `Fit this size ${token} garment realistically on a ${build} — natural shoulder alignment, crisp drape, no artificial pinching or pulling across buttons/seams.`,
      };
    }
  }

  const alphaMatch = joined.match(
    /\b(?:size\s*[:=-]?\s*)?(XXS|XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL)(?:\s*size)?\b/i,
  );
  if (alphaMatch) {
    const code = alphaMatch[1].toUpperCase();
    const isStrongMatch = /\bsize\b/i.test(alphaMatch[0]) || code.length >= 2;
    if (isStrongMatch) {
      const frameMap: Record<string, string> = {
        XXS: "petite extra-small model frame",
        XS: "slim extra-small model frame",
        S: "slim small model frame",
        M: "standard medium model frame",
        L: "standard athletic/regular large model frame",
        XL: "broader/curvier extra-large model frame",
        XXL: "fuller 2XL model frame",
        "2XL": "fuller 2XL model frame",
        XXXL: "plus-size 3XL model frame",
        "3XL": "plus-size 3XL model frame",
        "4XL": "plus-size 4XL model frame",
      };
      const frame = frameMap[code] ?? "standard medium model frame";
      return {
        rawToken: code,
        optionValue: code,
        normalizedLabel: `Size ${code}`,
        fitInstruction: `Render the size ${code} garment with authentic proportional drape on a ${frame} — comfortable ease across chest, shoulders, waist, and sleeves.`,
      };
    }
  }

  return {
    rawToken: null,
    optionValue: "Free Size",
    normalizedLabel: "Standard tailored fit",
    fitInstruction:
      "Render the garment with authentic, comfortable tailored drape on a standard medium-frame model — crisp shoulder seam alignment and natural fabric folds.",
  };
}
