import {
  inferGarmentVisualLockFromText,
  resolveBackdropPreset,
} from "./backdrop-presets";
import type {
  BackdropPresetId,
  GarmentVisualLock,
  ResolvedBackdropPresetId,
  ResolvedSceneStyle,
  SceneStyle,
} from "./types";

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
  resolvedBackdropPreset: ResolvedBackdropPresetId;
  backdropDisplayName: string;
  backdropReason: string;
  backdropSwatches: [string, string];
  backdropNegativeHints: string[];
  cameraDescription: string;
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

function readEnv(key: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env[key]?.trim() || undefined;
}

type BaseProfileInput = Omit<
  CategoryProfile,
  | "resolvedSceneStyle"
  | "resolvedBackdropPreset"
  | "backdropDisplayName"
  | "backdropReason"
  | "backdropSwatches"
  | "backdropNegativeHints"
  | "cameraDescription"
  | "backdropDescription"
  | "lightingDescription"
>;

function applyBackdropPreset(
  base: BaseProfileInput,
  ctx: {
    productCategory: string;
    title?: string;
    attributes?: string[];
    sceneStyle?: SceneStyle;
    backdropPreset?: BackdropPresetId;
    visualLock?: GarmentVisualLock | null;
  },
): CategoryProfile {
  const lock =
    ctx.visualLock ??
    inferGarmentVisualLockFromText({
      title: ctx.title,
      productCategory: ctx.productCategory,
      attributes: ctx.attributes,
    });

  const resolved = resolveBackdropPreset({
    profileKey: base.key,
    categorySlug: base.defaultCategorySlug,
    productCategory: ctx.productCategory,
    title: ctx.title,
    attributes: ctx.attributes,
    visualLock: lock,
    backdropPreset: ctx.backdropPreset,
    legacySceneStyle: ctx.sceneStyle ?? "auto",
  });

  // Preserve exact legacy scene_style semantics if caller forced kerala_heritage or neutral_studio
  const legacySceneStyle: ResolvedSceneStyle =
    !ctx.backdropPreset || ctx.backdropPreset === "auto"
      ? ctx.sceneStyle && ctx.sceneStyle !== "auto"
        ? ctx.sceneStyle
        : resolved.legacySceneStyle
      : resolved.legacySceneStyle;

  return {
    ...base,
    resolvedSceneStyle: legacySceneStyle,
    resolvedBackdropPreset: resolved.preset.id,
    backdropDisplayName: resolved.preset.label,
    backdropReason: resolved.reason,
    backdropSwatches: resolved.preset.swatches,
    backdropNegativeHints: resolved.preset.negativeHints,
    cameraDescription: resolved.preset.cameraDescription,
    backdropDescription: resolved.backdropDescription,
    lightingDescription: resolved.preset.lightingDescription,
  };
}

export function selectCategoryProfile(
  productCategory: string,
  options?: {
    title?: string;
    attributes?: string[];
    sceneStyle?: SceneStyle;
    backdropPreset?: BackdropPresetId;
    visualLock?: GarmentVisualLock | null;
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
  const backdropPreset = options?.backdropPreset;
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
      "Adult South Asian male fashion model (late 20s to early 30s), poised confident expression, well-groomed hair and neat subtle beard, natural unretouched skin tone, zero visible tattoos",
    stylingNotes:
      "If only the suit/jacket/sherwani is supplied without footwear, pair discreetly with understated classic dark leather formal shoes (or plain ivory/gold mojaris for sherwanis) and a crisp plain white or neutral inner shirt only when required by an open neckline. Never add unsolicited pocket squares, brooches, beaded necklaces, watches, sunglasses, or ties unless explicitly visible in the raw garment photos",
    garmentPreservationChecklist: [
      "Exact lapel or bandhgala collar geometry (notch, peak, shawl, or mandarin) and width",
      "Exact button count, button spacing, button stance, and button color/metallic finish",
      "Exact jacquard/check/stripe/herringbone weave pattern, embroidery placement, and alignment across chest, sleeves, waistcoat, and trousers",
      "Exact number of pieces (two-piece vs three-piece with waistcoat) and pocket style",
      "True fabric hue and sheen under calibrated 5500K neutral lighting (keep navy clearly navy, black rich with visible weave texture)",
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
      "Adult South Asian male fashion model (late 20s to early 30s), poised traditional Kerala editorial stance, clean grooming, warm serene expression, zero visible tattoos",
    stylingNotes:
      "Drape the dhoti/mundu neatly full-length around the waist (classic South Indian wrap) so the kara border stripe and any printed artwork remain flat, crisp, and completely visible along the lower hem and vertical edge. If a matching shirt is included in raw photos, dress the model in that exact shirt; otherwise pair with a minimal plain solid unembellished ivory or white cotton shirt and simple traditional leather sandals. Keep hands empty (no foreground props)",
    garmentPreservationChecklist: [
      "Exact kara border stripe color, width, and metallic kasavu/contrast trim",
      "Exact printed motif placement, spacing, scale, and colors along border and body",
      "Exact off-white/unbleached cream/colored cotton body hue and matte handloom slub weave",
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
      "Adult South Asian female editorial fashion model (mid-20s to early 30s), graceful relaxed posture, warm serene smile, hair neatly styled in a soft low bun or swept cleanly back so neckline, blouse, and pallu border remain fully unobstructed, natural skin texture, zero visible tattoos",
    stylingNotes:
      "Classic Nivi saree drape with crisp, evenly stacked waist pleats and an open or neatly pleated shoulder pallu highlighting the full border and pallu motifs. BLOUSE RULE: If a matching blouse piece or stitched blouse is visible in the raw photo(s), reproduce that exact blouse fabric, color, sleeve length, and neckline. If raw photos only show a folded saree with NO visible stitched blouse, pair strictly with a tasteful, modest, plain unembellished classic short-sleeve or elbow-sleeve round/boat-neck blouse in solid fabric color-matched to the saree's border or body tone (never invent heavy designer lace, spaghetti straps, or heavily embroidered blouses that mislead shoppers). Keep jewelry delicate and minimal (small classic jhumkas/studs, slim bangles) and hands completely empty (zero bouquets, handbags, or props blocking the saree)",
    garmentPreservationChecklist: [
      "Exact body dye color, undertone, dual-tone silk sheen, and contrast border hue (zero hue drift or yellow/green/red cast)",
      "Exact zari/kasavu border width, stripe count, tissue check scale, scalloped/temple/korvai edge, and woven or applique motif density",
      "Exact pallu design, stripes, peacock/floral/geometric motifs, tassels (kuchus), and butta spacing across the body",
      "Authentic fabric weight, drape stiffness, and opacity/sheerness (translucent sheer organza/net cotta vs crisp cotton handloom vs glossy Kanjivaram silk vs textured semi-tussar)",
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
      "Adult South Asian female fashion model (mid-20s to early 30s), poised graceful stance, soft natural makeup, hair swept cleanly back so yoke embroidery and neckline remain completely unobstructed, zero visible tattoos",
    stylingNotes:
      "If stitched garment photos are provided, keep the EXACT neckline shape, sleeve length, slit height, hemline, bottom silhouette (straight pant, churidar, palazzo, flared sharara, pleated lehenga/dhawani skirt), and dupatta drape. If unstitched salwar fabric pieces are provided, render them neatly tailored in a classic straight-cut elbow/three-quarter-sleeve kurta + matching bottom + gracefully draped dupatta faithfully using the exact fabric pieces shown without adding extra embroidery. Pair with simple understated neutral sandals/juttis, minimal delicate earrings, and empty hands (zero handbags, sunglasses, or props covering fabric)",
    garmentPreservationChecklist: [
      "Exact neckline cut, collar band, placket buttons/tassels, and yoke embroidery placement and density",
      "Exact sleeve length (never turn sleeved garments sleeveless), cuff trim, side slits, flare volume, and hemline border",
      "Exact print scale, motif repeat spacing, zari/mirror/sequin/thread work, and contrast borders across top, bottom, and dupatta",
      "True fabric finish and luster (matte cotton / linen / rayon / semi-sheer chanderi / flowing georgette / rich Banarasi silk)",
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
      "Adult South Asian male fashion model (late 20s to early 30s), relaxed upright posture, clean grooming, warm natural expression, zero visible tattoos",
    stylingNotes: isKurta
      ? "Pair the kurta with clean solid unembellished off-white/ivory churidar or straight cotton pyjama (unless exact bottom is shown in raw photos) and simple traditional dark leather mojaris/sandals; never add unsolicited necklaces, watches, brooches, or scarves"
      : "If only an upper garment/shirt is supplied, pair with understated solid neutral tailored trousers/chinos and clean leather shoes; keep exact sleeve length (half vs full), collar, and buttons; omit watches, sunglasses, and accessories",
    garmentPreservationChecklist: [
      "Exact collar / mandarin band shape and placket button count & spacing",
      "Exact fabric pattern spacing, jacquard/print scale, embroidery, and weave texture",
      "Exact pocket placement, sleeve length, cuff detail, and hem shape",
      "Accurate true-to-life dye color hue and matte/subtle sheen fabric texture",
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
      "Adult South Asian female fashion model (mid-20s to early 30s), modern relaxed editorial stance, warm natural expression, hair neatly styled away from collar and shoulders, zero visible tattoos",
    stylingNotes:
      "Minimal understated neutral footwear and ZERO extraneous props (no handbags, purses, sunglasses, luggage, watches, or bouquets); preserve exact garment silhouette, neckline, sleeve length, seams, lace, and print completely unobstructed",
    garmentPreservationChecklist: [
      "Exact silhouette, waist definition, pleating, lace appliqué, gathers, and hem length",
      "Exact print, geometric/floral medallion spacing, stripe/check alignment, and dye saturation",
      "Exact collar/neckline, sleeve length & transparency, buttons, zippers, darts, and sleeve volume",
      "Authentic fabric texture (modal silk, lace, satin, cotton, linen, georgette, tulle)",
    ],
    aspectRatioHint: "3:4" as const,
    matchedKeywords: matched,
  });

  const matchIn = (text: string) => {
    const setMundu = text.match(/\b(set\s+mundu|mundum\s+neriyathum)\b/i);
    if (setMundu) return buildSaree([setMundu[0]], "set-saree");

    const dhoti = text.match(/\b(dhoti|dothi|dhothi|mundu|veshti|kara\s+print)\b/i);
    if (dhoti) return buildDhoti([dhoti[0]]);

    const suit = text.match(
      /\b(formal\s+suit|(?:3|2|three|two)[- ]?piece\s+(?:formal\s+)?suit|business\s+suit|tuxedo|bandhgala|jodhpuri|sherwani|blazer|waistcoat|men'?s\s+suit)\b/i,
    );
    if (suit) return buildSuit([suit[0]]);

    const halfSaree = text.match(/\b(dhawani|dhavani|half[- ]?saree|pattu\s+pavadai)\b/i);
    if (halfSaree) return buildWomensEthnic([halfSaree[0]], "kurti");

    const saree = text.match(
      /\b(saree|sari|kanjivaram|kanchipuram|banarasi|tussar|kasavu|set\s+saree|fancy\s+saree|organza\s+saree|turkish\s+organza|crushed\s+organza|net\s+cotta|tissue\s+saree|art\s+silk\s+saree|ready\s*to\s*wear\s+saree|silk\s+saree|paithani|chanderi\s+saree|handloom\s+saree|cotton\s+saree|daily\s+wear\s+saree|kota\s+saree)\b/i,
    );
    if (saree) {
      let slug = "fancy-saree";
      if (/\b(kanjivaram|kanchipuram)\b/i.test(text)) slug = "kanjivaram-saree";
      else if (/\b(set\s+saree|kasavu|tissue\s+set|kerala\s+saree)\b/i.test(text)) slug = "set-saree";
      else if (/\btussar\b/i.test(text)) slug = "semi-tussar-saree";
      else if (/\bcotton\s+saree\b/i.test(text)) slug = "cotton-saree";
      else if (/\bdaily\s+wear\b/i.test(text)) slug = "daily-wear-saree";
      return buildSaree([saree[0]], slug);
    }

    if (
      /\b(men'?s|male|boy'?s|dennis\s+morton|indo[- ]?western)\b/i.test(text) &&
      /\b(kurth?[ai]|pajama|pyjama|nehru|modi\s+jacket)\b/i.test(text)
    ) {
      return buildMensCasual(["men's kurta"], true);
    }

    const womensEthnic = text.match(
      /\b(unstitched\s+salwar|churidar|salwar|shalwar|anarkali|sharara|gharara|dhawani|dhavani|half[- ]?saree|lacha|lehenga|crop\s*top\s*(?:&|and)\s*skirt|dupatta|patiala|kameez|kurth?i|kurth?a|chanderi|ethnic\s+set|suit\s+set)\b/i,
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
      /\b(women'?s|bridal\s+gown|ball\s+gown|lace\s+gown|frock|dress|gown|skirt|top|blouse|co-?ord|jumpsuit|kaftan|tunic)\b/i,
    );
    if (womensWestern) return buildWomensWestern([womensWestern[0]]);

    return null;
  };

  const backdropCtx = {
    productCategory: categoryText,
    title: options?.title,
    attributes: options?.attributes,
    sceneStyle,
    backdropPreset,
    visualLock: options?.visualLock,
  };

  const matched = matchIn(categoryText) ?? matchIn(primaryText) ?? matchIn(broadText);
  if (matched) return applyBackdropPreset(matched, backdropCtx);

  return applyBackdropPreset(
    {
      key: "default_apparel",
      displayName: "General Apparel",
      gender: "neutral",
      garmentClass: "apparel",
      defaultCategorySlug: null,
      defaultSceneStyle: "neutral_studio",
      modelId: options?.modelOverride || readEnv("AI_MODEL_DEFAULT") || flashModel,
      modelDescription:
        "Adult South Asian fashion model matched naturally to the garment's cut and silhouette, upright posture, neutral natural expression, zero visible tattoos",
      stylingNotes:
        "Keep styling minimal and unobtrusive with empty hands (no handbags, sunglasses, watches, or props) so 100% of attention stays on the source garment",
      garmentPreservationChecklist: [
        "Exact dye colors, print/pattern geometry, and spacing",
        "Exact fasteners, seams, sleeve length, trims, and embroidery placement",
        "Authentic fabric texture, opacity, and drape weight",
      ],
      aspectRatioHint: "3:4",
      matchedKeywords: [],
    },
    backdropCtx,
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
