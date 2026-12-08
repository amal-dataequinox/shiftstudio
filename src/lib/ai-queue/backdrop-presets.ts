import type {
  BackdropPresetId,
  GarmentColorLuminance,
  GarmentColorTemperature,
  GarmentSheerness,
  GarmentVisualLock,
  ResolvedBackdropPresetId,
  ResolvedSceneStyle,
  SceneStyle,
} from "./types";

export interface BackdropPresetSpec {
  id: ResolvedBackdropPresetId;
  label: string;
  shortLabel: string;
  tagline: string;
  /** Two representative surface colors [primaryWall, secondaryFloorOrAccent] for UI swatch dots */
  swatches: [string, string];
  /** Dark/mid/light classification of the immediate area behind the model's torso */
  backdropTone: "dark" | "balanced" | "light";
  /** Backwards-compatible Postgres CHECK column value on pending_products */
  legacySceneStyle: ResolvedSceneStyle;
  /** Prompt backdrop description (white/light variants can optionally refine cyclorama tone) */
  backdropDescription: string;
  /** Alternate description when garment is very light / white (used by neutral_studio) */
  lightGarmentBackdropDescription?: string;
  /** Decoupled subject lighting guaranteeing zero color cast on the garment */
  lightingDescription: string;
  /** Camera aperture / bokeh tuning */
  cameraDescription: string;
  /** QA rubric explaining what a clean, intentional version of this backdrop looks like */
  qaRubric: string;
  /** Extra negative constraints tailored to this scene */
  negativeHints: string[];
  /** Representative mock PNG palette [wallR, wallG, wallB, floorR, floorG, floorB, accentR, accentG, accentB] */
  mockRgb: {
    wall: [number, number, number];
    floor: [number, number, number];
    accent: [number, number, number];
  };
}

const SUBJECT_KEY_LIGHT_ISOLATION =
  "Decouple background ambiance from the garment: illuminate the model and dress directly with calibrated neutral 5400K–5600K diffused front/side softbox-equivalent daylight (CRI 95+). Keep ZERO colored ambient spill, ZERO yellow/amber lamp tint, ZERO red bounce light, ZERO green foliage color cast, and ZERO film/Instagram color-grading LUT on the garment fabric so whites stay crisp true white/ivory, gold zari stays exact gold, and every dye hue matches the raw product photo 1:1.";

export const BACKDROP_PRESETS: Record<ResolvedBackdropPresetId, BackdropPresetSpec> = {
  antique_teak_door: {
    id: "antique_teak_door",
    label: "Antique Carved Teakwood",
    shortLabel: "Antique Teak",
    tagline: "Dark carved heritage wood door — ideal for white, ivory, pastel & sheer organza",
    swatches: ["#3A2416", "#1C140F"],
    backdropTone: "dark",
    legacySceneStyle: "kerala_heritage",
    backdropDescription:
      "Deep aged antique South Indian carved dark teakwood and walnut heritage door panels (#241A13 to #4E2F1A) with matte black wrought-iron studs and ring hardware (#1A1A1A), subtle vintage carved wooden framing pushed softly out of focus behind the model, and a dark muted grey slate stone floor or subtly patterned dark charcoal-slate antique rug (#2B3036) below. Completely uncluttered so delicate sheer organza borders, white pearl embroidery, and scalloped edges stand out with razor-sharp contrast.",
    lightingDescription: `Soft directional natural veranda daylight across the foreground with gentle falloff into the deep dark teakwood behind. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame editorial portrait lens, f/4–f/5.6 (tack-sharp focus across every thread, sequin, pearl, and border of the garment; gentle natural bokeh on the carved wood behind), authentic skin texture, color-calibrated neutral white balance.",
    qaRubric:
      "Intentional deep dark antique carved teakwood heritage door with dark slate/rug floor IS the desired high-contrast backdrop — mark backgroundCleanliness=true if refined, clean, and raw shop clutter/hanger/bedsheet is completely removed.",
    negativeHints: [
      "light beige or white wall washing out sheer/white fabric",
      "modern door handles, plastic switches, shiny orange varnish glare, or clutter",
    ],
    mockRgb: { wall: [56, 36, 24], floor: [48, 52, 58], accent: [28, 22, 18] },
  },

  kerala_temple_stone: {
    id: "kerala_temple_stone",
    label: "Kerala Temple Stone & Moss",
    shortLabel: "Temple Stone",
    tagline: "Dark mossy granite steps & deep greenery — ideal for kasavu & cream cotton",
    swatches: ["#262A20", "#384E2D"],
    backdropTone: "dark",
    legacySceneStyle: "kerala_heritage",
    backdropDescription:
      "Serene traditional Kerala heritage courtyard path and weathered dark mossy granite/laterite stone wall or carved temple steps (#1E2019 to #3E3C2F), damp matte dark slate stone ground below, and softly blurred deep tropical forest-green Kerala canopy foliage (#1F341C to #3C5730) recessed far behind. Tasteful, refined, uncluttered outdoor heritage atmosphere where cream/ivory cotton kasavu, gold stripes, and red/green temple borders pop effortlessly.",
    lightingDescription: `Even, overcast/open-shade diffused Kerala morning daylight (soft, shadow-gentle, zero harsh sun patches or blown highlights). ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame editorial fashion lens, f/3.5–f/4.5 (crisp focus across the entire garment weave and kasavu zari border; creamy shallow depth-of-field bokeh on the mossy stone and distant forest foliage), natural skin tone, zero green color cast on cream cotton.",
    qaRubric:
      "Intentional weathered dark Kerala granite/laterite mossy stone and softly blurred deep tropical greenery IS the desired heritage backdrop — mark backgroundCleanliness=true if natural, uncluttered, free of people/litter, and raw shop background is completely removed.",
    negativeHints: [
      "green color cast reflecting onto white or cream cotton",
      "harsh dappled sunlight spots across the garment, tourists, signboards, plastic items, or power lines",
    ],
    mockRgb: { wall: [38, 46, 32], floor: [44, 43, 38], accent: [58, 82, 46] },
  },

  nalukettu_courtyard: {
    id: "nalukettu_courtyard",
    label: "Nalukettu Heritage Doorway",
    shortLabel: "Nalukettu",
    tagline: "Weathered cream plaster + dark wood doorway — ideal for Kanchipuram, Banarasi & silk",
    swatches: ["#C2B498", "#2B211A"],
    backdropTone: "balanced",
    legacySceneStyle: "kerala_heritage",
    backdropDescription:
      "Authentic traditional Kerala Nalukettu / Chettinad heritage courtyard doorway: symmetrical weathered warm cream-ochre lime plaster walls (#B9A889 to #CBBFA3) framing tall dark antique carved teakwood doorway pillars (#2B211A), a deeply shadowed quiet inner wooden veranda directly behind the doorway opening, softly blurred traditional terracotta tiled sloping courtyard roof in the upper background, and aged matte grey-brown granite threshold steps beneath the model's feet.",
    lightingDescription: `Soft open-shade natural courtyard daylight coming evenly from the front-side so rich silk luster, dual-tone Kanjivaram sheen, Banarasi brocade, and antique gold zari read with crisp clarity. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame fashion editorial lens, f/4–f/5.6 (razor-sharp across entire saree/dress silhouette, pleats, and zari border; tasteful architectural bokeh on the inner veranda and tiled roof), color-accurate neutral white balance.",
    qaRubric:
      "Intentional traditional Nalukettu weathered cream lime-plaster doorway with dark carved teak pillars and blurred tiled roof IS the desired heritage backdrop — mark backgroundCleanliness=true if refined, symmetrical, uncluttered, and raw background is gone.",
    negativeHints: [
      "yellow/sepia vintage filter shifting silk dye hue",
      "modern electrical wires, plastic chairs, ceiling fans, people, or messy debris",
    ],
    mockRgb: { wall: [188, 174, 146], floor: [110, 102, 88], accent: [44, 34, 26] },
  },

  heritage_brick_arch: {
    id: "heritage_brick_arch",
    label: "Heritage Brick & Terracotta",
    shortLabel: "Brick Arch",
    tagline: "Warm rustic brick & dark arch — complements turquoise, teal, blue & emerald",
    swatches: ["#835C41", "#20150E"],
    backdropTone: "balanced",
    legacySceneStyle: "kerala_heritage",
    backdropDescription:
      "Refined warm heritage courtyard parlor with exposed weathered warm sandstone/brick walls (#7C563B to #8E6548), a tall recessed dark shadowed antique wooden archway directly behind the model (#1A120C) for crisp silhouette separation, a small arched wall niche holding one understated matte antique brass vessel off to the side, softly blurred classic dark carved wooden chair far in the background, and matte rustic terracotta square-tiled flooring (#9A694B) with muted stone grout.",
    lightingDescription: `Balanced front-diffused daylight isolating cool teal/blue/emerald silks and silver/gold embroidery from the warm earthy masonry. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame lookbook lens, f/4–f/5.6 (crisp edge-to-edge garment detail and embroidery focus; gentle natural blur on the rear brick wall and wooden chairs), neutral color-calibrated white balance.",
    qaRubric:
      "Intentional warm weathered heritage brick/sandstone interior with dark wooden archway and terracotta tiled floor IS the desired backdrop — mark backgroundCleanliness=true if uncluttered and raw photo background/clutter is completely gone.",
    negativeHints: [
      "warm orange ambient bounce tinting cool blue, teal, silver, or white embroidery",
      "busy wall decor clutter, bright neon lights, modern furniture, or foreground objects blocking hem",
    ],
    mockRgb: { wall: [128, 90, 62], floor: [152, 105, 75], accent: [30, 20, 14] },
  },

  vintage_mahogany_salon: {
    id: "vintage_mahogany_salon",
    label: "Vintage Heritage Lounge",
    shortLabel: "Heritage Lounge",
    tagline: "Moody dark walnut parlor & soft ivory lamp glow — ideal for kurtis & evening wear",
    swatches: ["#1F1711", "#6D4123"],
    backdropTone: "dark",
    legacySceneStyle: "kerala_heritage",
    backdropDescription:
      "Upscale moody vintage heritage boutique salon: deep dark walnut and mahogany wood-panelled background (#16120E to #281E17) recessed in soft bokeh, polished warm natural hardwood flooring (#63391E) with gentle grounded shadow beneath the model's footwear, and subtly defocused antique carved wooden side table on one edge topped with a classic brass table lamp using a NEUTRAL WARM-IVORY / PARCHMENT LINEN SHADE (#E6D3B3 soft muted glow — strictly NO red, pink, or colored lamp shades).",
    lightingDescription: `Clean neutral editorial front key light separating the entire model and garment sharply from the rich dark parlor interior. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame fashion portrait lens, f/3.5–f/4.5 (sharp, crisp thread-level focus across the entire kurti/dress/saree; creamy bokeh on the dark wood parlor and distant ivory-shaded lamp), neutral color-accurate skin and fabric tones.",
    qaRubric:
      "Intentional dark moody mahogany heritage salon interior with warm polished wood floor and softly blurred ivory-shaded lamp IS the desired backdrop — mark backgroundCleanliness=true if clean, refined, free of colored lighting cast, and raw photo background is gone.",
    negativeHints: [
      "red, crimson, magenta, or colored lamp shades casting tinted glow onto the garment",
      "orange/amber tungsten wash turning white/ivory fabric yellow",
      "foreground chairs or tables overlapping or cropping the garment hem",
    ],
    mockRgb: { wall: [28, 22, 18], floor: [102, 60, 32], accent: [222, 202, 168] },
  },

  garden_daylight_bokeh: {
    id: "garden_daylight_bokeh",
    label: "Natural Garden Daylight",
    shortLabel: "Garden Bokeh",
    tagline: "Soft shaded tree bark & creamy sunlit foliage — ideal for pastel daily wear",
    swatches: ["#667844", "#8F9F6D"],
    backdropTone: "balanced",
    legacySceneStyle: "kerala_heritage",
    backdropDescription:
      "Tranquil shaded Kerala botanical courtyard edge: natural textured weathered tree trunk or muted matte stone veranda column subtly framing one far side of the composition (not blocking the garment), paired with creamy out-of-focus soft sage and muted olive garden foliage bokeh (#5C6E3B to #8A9964) illuminated by gentle background daylight, over clean matte natural grey-beige stone garden paving below.",
    lightingDescription: `Clean open-shade natural outdoor daylight from an unobstructed bright sky above/front, giving crisp true-to-life pastel tones (lavender, blush, coral, peach, ivory, sky blue) without harsh sun flare. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame outdoor editorial portrait lens, f/2.8–f/4 (sharp crisp focus across the entire dress/kurti/saree; silky out-of-focus natural garden bokeh behind), authentic natural skin tone, zero green bounce cast.",
    qaRubric:
      "Intentional soft-bokeh natural garden foliage and subtle tree bark/stone edge IS the desired outdoor editorial backdrop — mark backgroundCleanliness=true if serene, clean, uncluttered, free of distractions, and raw photo background is completely gone.",
    negativeHints: [
      "green foliage reflection tinting skin or pastel fabric",
      "harsh blown-out sun patches, branches crossing in front of the garment, lawn clutter, hoses, or bystanders",
    ],
    mockRgb: { wall: [102, 120, 68], floor: [152, 148, 138], accent: [88, 72, 54] },
  },

  limestone_terrace: {
    id: "limestone_terrace",
    label: "Neutral Limestone Terrace",
    shortLabel: "Limestone",
    tagline: "Pale neutral stone balustrade & overcast sky — ideal for black, red, wine & dark tones",
    swatches: ["#C8C1B6", "#D4D8DD"],
    backdropTone: "light",
    legacySceneStyle: "neutral_studio",
    backdropDescription:
      "Clean timeless pale warm-grey carved limestone architectural terrace balustrade and wide matte stone steps (#C4BCB0 to #D3CDC3), opening onto a softly blurred distant neutral architectural horizon under a bright, even overcast pale-grey sky (#D5D8DC). Strictly generic timeless elegance with zero recognizable famous tourist landmarks, monuments, or crowds — pure neutral luminance so jet black, deep maroon, crimson red, navy, dark green, and antique gold embroidery read with museum-grade color accuracy.",
    lightingDescription: `Ultra-even natural overcast daylight (5600K–5800K — the most color-accurate natural lighting for red, black, maroon, and metallic gold embroidery, revealing full fabric texture in dark folds with zero crushed shadows). ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame fashion lookbook lens, f/4.5–f/5.6 (tack-sharp focus across the entire outfit, embroidery, and flowing hem; smooth soft blur on the distant horizon), crisp black shadow detail, neutral true-to-life white balance.",
    qaRubric:
      "Intentional pale neutral limestone architectural terrace with blurred horizon under overcast sky IS the desired editorial backdrop — mark backgroundCleanliness=true if clean, uncluttered, free of people/landmarks, and raw background is gone.",
    negativeHints: [
      "Eiffel Tower, Taj Mahal, famous monuments, tourists, cars, street signs, or café clutter",
      "crushed pure-black shadows losing fabric drape folds",
    ],
    mockRgb: { wall: [210, 214, 219], floor: [196, 189, 178], accent: [176, 169, 158] },
  },

  luxury_marble_lobby: {
    id: "luxury_marble_lobby",
    label: "Luxury Travertine Marble",
    shortLabel: "Marble Lobby",
    tagline: "Warm beige travertine pillars & marble floor — ideal for dark suits, blazers & kurtas",
    swatches: ["#C5B6A4", "#8D7D6D"],
    backdropTone: "light",
    legacySceneStyle: "neutral_studio",
    backdropDescription:
      "Bright upscale contemporary luxury hotel lobby / architectural gallery: smooth matte warm beige-taupe travertine marble architectural columns and paneled walls (#B9A896 to #8E7E6E), polished cream-taupe veined marble floor (#D4C8B8) with natural subtle reflection and grounded contact shadow beneath footwear, soft recessed ceiling cove light, and extremely understated softly blurred minimalist lounge seating far off to the side. Clean light-to-mid tone keeps dark navy, jet black, charcoal, deep purple, and dark green tailoring sharply separated.",
    lightingDescription: `Crisp, balanced diffused architectural daylight fill keeping dark navy distinctly navy (never muddy black) and black jacquard/wool textured with clear lapel roll and button sheen. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame menswear & luxury lookbook lens, f/5.6 (crisp head-to-toe focus across shoulders, lapels, weave, trousers, and shoes; smooth architectural depth blur on the lobby columns), accurate neutral 5500K white balance.",
    qaRubric:
      "Intentional upscale beige travertine marble hotel lobby/gallery with polished marble floor IS the desired luxury backdrop — mark backgroundCleanliness=true if uncluttered, free of people/signage/readable shop logos, and raw background is removed.",
    negativeHints: [
      "readable brand/storefront signage, text, mall logos, or glowing neon letters in background",
      "people walking behind, reception desks, luggage carts, or dark corners burying navy/black suit edges",
    ],
    mockRgb: { wall: [194, 179, 161], floor: [212, 200, 184], accent: [142, 126, 110] },
  },

  twilight_marble_atrium: {
    id: "twilight_marble_atrium",
    label: "Twilight Grand Atrium",
    shortLabel: "Twilight Atrium",
    tagline: "Deep twilight-blue glass & marble floor — ideal for cream/white sherwanis & partywear",
    swatches: ["#142E54", "#D8D0C5"],
    backdropTone: "dark",
    legacySceneStyle: "neutral_studio",
    backdropDescription:
      "Grand contemporary luxury evening banquet atrium: tall symmetrical floor-to-ceiling architectural glass windows showing a serene deep twilight-blue evening sky (#11284A to #1D3961) directly behind the model's head, shoulders, and torso for crisp contrast against white, cream, ivory, pistachio, or pastel outfits; polished pale ivory-veined marble floor (#D8D0C5) with slim dark-navy border inlay runner framing the walkway; muted champagne drapes at far outer edges and a softly blurred warm crystal chandelier high near the upper ceiling.",
    lightingDescription: `Clean neutral front editorial beauty key light isolating pale ivory/white/pastel silk & embroidery sharply against the deep twilight-blue window backdrop behind. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame luxury editorial lens, f/4–f/5.6 (razor-sharp focus across garment embroidery, buttons, collar, and drape; refined soft bokeh on the twilight windows and high chandelier), zero blue or amber spill on the outfit.",
    qaRubric:
      "Intentional grand luxury evening marble atrium with deep twilight-blue floor-to-ceiling windows and high blurred chandelier IS the desired backdrop — mark backgroundCleanliness=true if symmetrical, refined, uncluttered, and raw background is removed.",
    negativeHints: [
      "blue evening tint or yellow chandelier wash shifting cream/white/pistachio fabric colors",
      "harsh runway red/purple club lights, crowd faces, catering tables, or event signage",
    ],
    mockRgb: { wall: [22, 46, 84], floor: [214, 206, 194], accent: [204, 178, 128] },
  },

  neutral_studio: {
    id: "neutral_studio",
    label: "Clean Studio Cyclorama",
    shortLabel: "Clean Studio",
    tagline: "Minimal seamless matte sweep — auto-adapts to mid-greige for white/ivory dresses",
    swatches: ["#ECEAE5", "#B5AFA6"],
    backdropTone: "light",
    legacySceneStyle: "neutral_studio",
    backdropDescription:
      "Seamless matte light warm-grey / soft alabaster studio cyclorama (#ECEAE5), completely clean and distraction-free with a smooth natural floor-to-wall gradient and a soft grounded contact shadow beneath the footwear.",
    lightGarmentBackdropDescription:
      "Seamless matte mid-tone warm greige / stone studio cyclorama (#B5AFA6 — noticeably darker than pure white/ivory so white, ivory, cream, champagne, and pale pastel garment edges, lace, and sheer borders stay sharply separated with zero white-on-white washout), completely uncluttered with soft grounded contact shadow beneath footwear.",
    lightingDescription: `Crisp, diffused three-point 5500K color-calibrated commercial studio softbox lighting defining exact fabric weave, stitching, embroidery relief, and true-to-life garment color without specular blowout. ${SUBJECT_KEY_LIGHT_ISOLATION}`,
    cameraDescription:
      "85mm full-frame commercial catalog lens, f/8 sharpness across the entire garment from neckline to hem, natural skin texture, calibrated 5500K neutral white balance.",
    qaRubric:
      "Clean uncluttered seamless matte neutral studio cyclorama (soft alabaster-grey, or mid-warm greige for white/cream garments) IS the desired backdrop — mark backgroundCleanliness=true if raw shop clutter/hanger/floor is completely gone and garment edges have crisp contrast.",
    negativeHints: [
      "busy props, furniture, handbags, sunglasses, watches, visible light stands, or studio seams",
      "pure white #FFFFFF blown-out background washing out light/ivory garment edges",
    ],
    mockRgb: { wall: [236, 234, 229], floor: [218, 215, 209], accent: [181, 175, 166] },
  },
};

export const BACKDROP_PRESET_LIST: BackdropPresetSpec[] = [
  BACKDROP_PRESETS.antique_teak_door,
  BACKDROP_PRESETS.kerala_temple_stone,
  BACKDROP_PRESETS.nalukettu_courtyard,
  BACKDROP_PRESETS.heritage_brick_arch,
  BACKDROP_PRESETS.vintage_mahogany_salon,
  BACKDROP_PRESETS.garden_daylight_bokeh,
  BACKDROP_PRESETS.limestone_terrace,
  BACKDROP_PRESETS.luxury_marble_lobby,
  BACKDROP_PRESETS.twilight_marble_atrium,
  BACKDROP_PRESETS.neutral_studio,
];

export function getBackdropPresetSpec(
  id: ResolvedBackdropPresetId | null | undefined,
): BackdropPresetSpec {
  if (id && id in BACKDROP_PRESETS) {
    return BACKDROP_PRESETS[id];
  }
  return BACKDROP_PRESETS.nalukettu_courtyard;
}

export function getBackdropDisplayLabel(
  id: BackdropPresetId | null | undefined,
  fallbackSceneStyle?: ResolvedSceneStyle | null,
): string {
  if (id === "auto") return "Smart Auto (Editorial)";
  if (id && id in BACKDROP_PRESETS) {
    return BACKDROP_PRESETS[id as ResolvedBackdropPresetId].label;
  }
  return fallbackSceneStyle === "neutral_studio"
    ? BACKDROP_PRESETS.neutral_studio.label
    : BACKDROP_PRESETS.nalukettu_courtyard.label;
}

export function mapBackdropPresetToLegacySceneStyle(
  preset: BackdropPresetId | undefined,
  fallback: SceneStyle = "auto",
): SceneStyle {
  if (!preset || preset === "auto") return fallback;
  if (preset in BACKDROP_PRESETS) {
    return BACKDROP_PRESETS[preset as ResolvedBackdropPresetId].legacySceneStyle;
  }
  return fallback;
}

export function isLightGarmentLuminance(
  luminance: GarmentColorLuminance | null | undefined,
): boolean {
  return luminance === "very_light" || luminance === "light_pastel";
}

function hasColorKeyword(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

/**
 * Zero-latency deterministic heuristic visual lock extracted from product title,
 * category, and text attributes when Gemini Vision pre-analysis is unavailable,
 * in mock mode, or timed out.
 */
export function inferGarmentVisualLockFromText(params: {
  title?: string | null;
  productCategory?: string | null;
  attributes?: string[];
  description?: string | null;
}): GarmentVisualLock {
  const combined = [
    params.title ?? "",
    params.productCategory ?? "",
    ...(params.attributes ?? []),
    (params.description ?? "").slice(0, 600),
  ]
    .join(" ")
    .toLowerCase();

  let primaryColorName = "original source garment color";
  let primaryColorHex = "#808080";
  let colorLuminance: GarmentColorLuminance = "mid_tone";
  let colorTemperature: GarmentColorTemperature = "neutral";

  const colorRules: Array<{
    re: RegExp;
    name: string;
    hex: string;
    lum: GarmentColorLuminance;
    temp: GarmentColorTemperature;
  }> = [
    { re: /\b(pure\s+white|snow\s+white|bridal\s+white|milk\s+white|white)\b/, name: "crisp white", hex: "#F5F4F0", lum: "very_light", temp: "neutral" },
    { re: /\b(off[- ]?white|ivory|ecru|pearl)\b/, name: "ivory off-white", hex: "#F1ECE0", lum: "very_light", temp: "warm" },
    { re: /\b(kasavu|set\s+saree|set\s+mundu|cream|kora)\b/, name: "unbleached cream ivory", hex: "#EFE6D0", lum: "very_light", temp: "warm" },
    { re: /\b(champagne|light\s+gold|pale\s+gold|beige|sand|oatmeal)\b/, name: "champagne beige", hex: "#E2D5BE", lum: "light_pastel", temp: "warm" },
    { re: /\b(powder\s+blue|mist\s+blue|ice\s+blue|sky\s+blue|baby\s+blue|pastel\s+blue)\b/, name: "soft powder blue", hex: "#BFD4E4", lum: "light_pastel", temp: "cool" },
    { re: /\b(lavender|lilac|soft\s+purple|pastel\s+purple|mauve\s+pastel)\b/, name: "soft lavender", hex: "#C8BED8", lum: "light_pastel", temp: "cool" },
    { re: /\b(mint|pista|pistachio|pastel\s+green|seafoam|sage\s+green)\b/, name: "pastel mint green", hex: "#C4D8C2", lum: "light_pastel", temp: "cool" },
    { re: /\b(blush|baby\s+pink|pastel\s+pink|powder\s+pink|onion\s+pink|dusty\s+rose|rose\s+pink)\b/, name: "soft blush pink", hex: "#E5C2C8", lum: "light_pastel", temp: "warm" },
    { re: /\b(peach|coral\s+peach|pastel\s+yellow|butter\s+yellow|lemon)\b/, name: "soft pastel peach", hex: "#F0CCB8", lum: "light_pastel", temp: "warm" },
    { re: /\b(jet\s+black|pitch\s+black|black|onyx|ebony)\b/, name: "jet black", hex: "#1B1B1D", lum: "dark", temp: "neutral" },
    { re: /\b(navy|midnight\s+blue|dark\s+blue|indigo)\b/, name: "deep navy blue", hex: "#1B2A4A", lum: "dark", temp: "cool" },
    { re: /\b(charcoal|dark\s+grey|dark\s+gray|slate\s+grey|graphite)\b/, name: "charcoal grey", hex: "#36393F", lum: "dark", temp: "neutral" },
    { re: /\b(deep\s+plum|plum|eggplant|aubergine|royal\s+purple|dark\s+purple|purple|violet|wine|burgundy)\b/, name: "deep royal purple / wine", hex: "#442246", lum: "dark", temp: "cool" },
    { re: /\b(maroon|oxblood|deep\s+red|dark\s+red)\b/, name: "deep maroon", hex: "#5C1B24", lum: "dark", temp: "warm" },
    { re: /\b(dark\s+green|bottle\s+green|forest\s+green|hunter\s+green|rama\s+green)\b/, name: "deep bottle green", hex: "#1F4230", lum: "dark", temp: "cool" },
    { re: /\b(dark\s+brown|chocolate|espresso|coffee\s+brown)\b/, name: "dark espresso brown", hex: "#3D271D", lum: "dark", temp: "warm" },
    { re: /\b(turquoise|peacock\s+blue|teal|aqua|cyan|cerulean)\b/, name: "rich turquoise teal", hex: "#1C7E88", lum: "vibrant_rich", temp: "cool" },
    { re: /\b(royal\s+blue|sapphire|cobalt|electric\s+blue|blue)\b/, name: "royal sapphire blue", hex: "#23498E", lum: "vibrant_rich", temp: "cool" },
    { re: /\b(emerald|jade\s+green)\b/, name: "emerald green", hex: "#1D7856", lum: "vibrant_rich", temp: "cool" },
    { re: /\b(olive|mehendi|mehndi|moss\s+green|parrot\s+green|green)\b/, name: "olive green", hex: "#5B6E2A", lum: "mid_tone", temp: "warm" },
    { re: /\b(rani\s+pink|magenta|hot\s+pink|fuchsia|bright\s+pink|pink)\b/, name: "vibrant rani pink", hex: "#C82563", lum: "vibrant_rich", temp: "warm" },
    { re: /\b(scarlet|crimson|sindoor|bridal\s+red|rich\s+red|bright\s+red|red)\b/, name: "rich scarlet red", hex: "#B51E28", lum: "vibrant_rich", temp: "warm" },
    { re: /\b(burnt\s+orange|rust|terracotta|copper|tangerine|orange)\b/, name: "burnt rust orange", hex: "#B85224", lum: "vibrant_rich", temp: "warm" },
    { re: /\b(mustard|haldi|turmeric|golden\s+yellow|marigold|yellow|gold)\b/, name: "mustard golden yellow", hex: "#C79628", lum: "vibrant_rich", temp: "warm" },
    { re: /\b(mauve|rose\s+gold|grey|gray|silver|taupe)\b/, name: "muted mauve / neutral", hex: "#8E7A82", lum: "mid_tone", temp: "neutral" },
  ];

  for (const rule of colorRules) {
    if (rule.re.test(combined)) {
      primaryColorName = rule.name;
      primaryColorHex = rule.hex;
      colorLuminance = rule.lum;
      colorTemperature = rule.temp;
      break;
    }
  }

  // Sheerness & fabric finish heuristic
  let sheerness: GarmentSheerness = "opaque";
  let fabricTypeAndFinish = "exact authentic weave, weight, and sheen visible in the raw source photo";
  if (/\b(organza|net\s+cotta|kota\s+doria|sheer|tulle|net\s+saree|lace\s+net)\b/.test(combined)) {
    sheerness = "sheer_organza";
    fabricTypeAndFinish = "crisp translucent sheer organza / net weave with delicate structure";
  } else if (/\b(tissue|chiffon|georgette|supernet|chanderi)\b/.test(combined)) {
    sheerness = "semi_sheer";
    fabricTypeAndFinish = "lightweight flowing semi-sheer tissue / georgette / chanderi finish";
  } else if (/\b(kanjivaram|kanchipuram|banarasi|mulberry|pure\s+silk|art\s+silk|jacquard|brocade)\b/.test(combined)) {
    fabricTypeAndFinish = "rich handwoven silk with subtle natural luster and woven zari border";
  } else if (/\b(tussar|semi[- ]?tussar|raw\s+silk|modal\s+silk|cotton\s+silk)\b/.test(combined)) {
    fabricTypeAndFinish = "textured semi-tussar / silk-cotton slub weave with soft muted sheen";
  } else if (/\b(cotton|handloom|khadi|linen|mulmul|mundu|dhoti)\b/.test(combined)) {
    fabricTypeAndFinish = "breathable matte handloom cotton / linen with authentic crisp slub texture";
  }

  return {
    primaryColorName,
    primaryColorHex,
    secondaryColorName: null,
    secondaryColorHex: null,
    borderColorName: null,
    colorLuminance,
    colorTemperature,
    fabricTypeAndFinish,
    sheerness,
    patternAndMotifs:
      "Replicate every woven motif, print, applique, stripe, check, embroidery cluster, and border detail identically from the raw photo(s).",
    structuralDetails:
      "Preserve exact cut, neckline, sleeve length, buttons, placket, slits, hem border, and tassels visible in the raw photo(s).",
    hasVisibleBlouseOrInner: false,
    recommendedBlouseNote: null,
    source: "text_heuristic",
    analyzedAt: new Date().toISOString(),
  };
}

export interface ResolveBackdropParams {
  profileKey:
    | "mens_formal_suit"
    | "mens_dhoti_mundu"
    | "mens_casual_ethnic"
    | "womens_saree"
    | "womens_kurta_ethnic"
    | "womens_western"
    | "default_apparel";
  categorySlug?: string | null;
  productCategory?: string | null;
  title?: string | null;
  attributes?: string[];
  visualLock: GarmentVisualLock;
  /** Explicit new-style preset override (takes priority over sceneStyle) */
  backdropPreset?: BackdropPresetId;
  /** Legacy 3-way sceneStyle fallback for backwards-compatible callers */
  legacySceneStyle?: SceneStyle;
}

export interface ResolvedBackdropResult {
  preset: BackdropPresetSpec;
  reason: string;
  legacySceneStyle: ResolvedSceneStyle;
  backdropDescription: string;
}

function formatResult(
  presetId: ResolvedBackdropPresetId,
  reason: string,
  luminance: GarmentColorLuminance,
): ResolvedBackdropResult {
  const preset = BACKDROP_PRESETS[presetId];
  const backdropDescription =
    isLightGarmentLuminance(luminance) && preset.lightGarmentBackdropDescription
      ? preset.lightGarmentBackdropDescription
      : preset.backdropDescription;
  return {
    preset,
    reason,
    legacySceneStyle: preset.legacySceneStyle,
    backdropDescription,
  };
}

/**
 * Selects the optimal Mahalekshmi-Silks-inspired editorial backdrop based on
 * garment category, detected color luminance & temperature, sheerness, and
 * strict anti-clash rules (no white-on-white, no dark-on-dark, no green-on-green,
 * no orange-on-terracotta-brick).
 */
export function resolveBackdropPreset(
  params: ResolveBackdropParams,
): ResolvedBackdropResult {
  const { visualLock, profileKey } = params;
  const lum = visualLock.colorLuminance;
  const temp = visualLock.colorTemperature;
  const isLight = isLightGarmentLuminance(lum);
  const isDark = lum === "dark";

  // 1. Explicit manual backdrop preset override
  if (
    params.backdropPreset &&
    params.backdropPreset !== "auto" &&
    params.backdropPreset in BACKDROP_PRESETS
  ) {
    const id = params.backdropPreset as ResolvedBackdropPresetId;
    const note =
      id === "neutral_studio" && isLight
        ? "Manual Clean Studio override (auto-shifted sweep to mid-greige #B5AFA6 for white/light garment contrast)."
        : `Manual backdrop selection (${BACKDROP_PRESETS[id].label}).`;
    return formatResult(id, note, lum);
  }

  // 2. Explicit legacy `neutral_studio` override
  if (params.legacySceneStyle === "neutral_studio") {
    const note = isLight
      ? "Clean Studio Cyclorama (auto-shifted to mid-greige #B5AFA6 so light fabric edges pop)."
      : "Clean Studio Cyclorama selected.";
    return formatResult("neutral_studio", note, lum);
  }

  const text = [
    params.categorySlug ?? "",
    params.productCategory ?? "",
    params.title ?? "",
    ...(params.attributes ?? []),
    visualLock.primaryColorName,
    visualLock.secondaryColorName ?? "",
    visualLock.borderColorName ?? "",
    visualLock.fabricTypeAndFinish,
  ]
    .join(" ")
    .toLowerCase();

  // Anti-clash color detectors (combine visual lock names + source text)
  const colorText = `${visualLock.primaryColorName} ${visualLock.secondaryColorName ?? ""}`.toLowerCase();
  const isGreenGarment = hasColorKeyword(
    colorText,
    /\b(green|olive|emerald|mint|pista|pistachio|sage|mehendi|mehndi|moss|jade|rama)\b/,
  );
  const isOrangeBrownGarment = hasColorKeyword(
    colorText,
    /\b(orange|rust|terracotta|copper|brick|brown|chocolate|tan|caramel)\b/,
  );
  const isCoolJewelGarment =
    !isLight &&
    !isOrangeBrownGarment &&
    hasColorKeyword(
      colorText,
      /\b(turquoise|teal|peacock|aqua|cyan|royal\s+blue|sapphire|cobalt|blue|emerald)\b/,
    );
  const isRedPinkGarment = hasColorKeyword(
    colorText,
    /\b(red|scarlet|crimson|maroon|wine|burgundy|rani|magenta|fuchsia|pink|coral)\b/,
  );

  // Force heritage-only pool if caller explicitly requested legacy `kerala_heritage`
  const forceHeritagePool = params.legacySceneStyle === "kerala_heritage";

  // 3. Men's Dhoti / Mundu
  if (profileKey === "mens_dhoti_mundu") {
    return formatResult(
      "kerala_temple_stone",
      "Kerala handloom mundu/dhoti paired with dark mossy temple stone & deep greenery for crisp cream/kasavu contrast.",
      lum,
    );
  }

  // 4. Men's Formal Suits, Tuxedos, Blazers & Sherwanis
  if (profileKey === "mens_formal_suit") {
    const isSherwani = /\b(sherwani|bandhgala|jodhpuri|indo[- ]?western)\b/.test(text);
    if (forceHeritagePool) {
      return formatResult(
        isLight ? "antique_teak_door" : "nalukettu_courtyard",
        "Heritage interior matched to formal menswear luminance.",
        lum,
      );
    }
    if (isLight) {
      return formatResult(
        "twilight_marble_atrium",
        `Light/cream ${isSherwani ? "sherwani" : "suit"} (${visualLock.primaryColorName}) paired with deep twilight-blue atrium glass for sharp shoulder separation.`,
        lum,
      );
    }
    return formatResult(
      "luxury_marble_lobby",
      `Dark/tailored ${isSherwani ? "sherwani" : "suit"} (${visualLock.primaryColorName}) paired with bright warm travertine marble lobby so dark hues stay distinct.`,
      lum,
    );
  }

  // 5. Men's Kurta / Indo-Western / Casual Shirts
  if (profileKey === "mens_casual_ethnic") {
    const isEthnicKurta = /\b(kurth?[ai]|pyjama|pajama|nehru|modi|sherwani|indo[- ]?western|jacquard|festive)\b/.test(text);
    if (isEthnicKurta) {
      if (isLight) {
        return formatResult(
          forceHeritagePool ? "antique_teak_door" : "twilight_marble_atrium",
          `Light men's kurta (${visualLock.primaryColorName}) framed against dark contrasting architectural depth.`,
          lum,
        );
      }
      return formatResult(
        forceHeritagePool ? "nalukettu_courtyard" : "luxury_marble_lobby",
        `Rich/dark men's kurta (${visualLock.primaryColorName}) lifted against bright warm travertine marble.`,
        lum,
      );
    }
    if (forceHeritagePool) {
      return formatResult(
        "nalukettu_courtyard",
        "Heritage courtyard framing for men's shirt.",
        lum,
      );
    }
    return formatResult(
      isDark ? "limestone_terrace" : "neutral_studio",
      isDark
        ? `Dark men's shirt (${visualLock.primaryColorName}) set on neutral limestone terrace for true color fidelity.`
        : "Clean seamless studio cyclorama for everyday men's casualwear (auto-toned for light fabrics).",
      lum,
    );
  }

  // 6. Women's Sarees (largest category on shiftnstyle.com & mahalekshmisilks.com)
  if (profileKey === "womens_saree") {
    const isKeralaSet =
      params.categorySlug === "set-saree" ||
      /\b(set\s+saree|set\s+mundu|kasavu|kerala\s+saree|mural|onam)\b/.test(text);
    const isOrganzaOrSheer =
      visualLock.sheerness === "sheer_organza" ||
      /\b(organza|net\s+cotta|kota|tissue|net\s+saree|pearl\s+embroidered|crushed\s+organza|turkish\s+organza)\b/.test(
        text,
      );
    const isReadyToWearParty = /\b(ready\s*to\s*wear|pre[- ]?draped|cocktail|party\s*wear\s*saree|sequin\s*saree)\b/.test(
      text,
    );
    const isHeritageSilk =
      params.categorySlug === "kanjivaram-saree" ||
      params.categorySlug === "semi-tussar-saree" ||
      /\b(kanjivaram|kanchipuram|banarasi|paithani|tussar|bridal\s+silk|art\s+silk|korvai)\b/.test(
        text,
      );
    const isCottonOrDaily =
      params.categorySlug === "cotton-saree" ||
      params.categorySlug === "daily-wear-saree" ||
      /\b(cotton\s+saree|daily\s+wear|handloom|linen\s+saree|mulmul)\b/.test(text);

    if (isKeralaSet) {
      return formatResult(
        "kerala_temple_stone",
        "Kerala kasavu / set saree paired with dark mossy temple stone & deep greenery (anti-washout contrast for cream cotton & gold border).",
        lum,
      );
    }
    if (isReadyToWearParty && isLight && !forceHeritagePool) {
      return formatResult(
        "twilight_marble_atrium",
        `Pastel/light ready-to-wear saree (${visualLock.primaryColorName}) framed against deep twilight-blue evening atrium.`,
        lum,
      );
    }
    if (isOrganzaOrSheer && isLight) {
      return formatResult(
        "antique_teak_door",
        `Light/sheer ${visualLock.primaryColorName} organza/tissue saree paired with deep antique carved teakwood so translucent embroidery & borders pop sharply.`,
        lum,
      );
    }
    if (isLight) {
      if (isCottonOrDaily && !isGreenGarment && lum === "light_pastel") {
        return formatResult(
          "garden_daylight_bokeh",
          `Pastel cotton/daily saree (${visualLock.primaryColorName}) paired with soft natural shaded garden bokeh.`,
          lum,
        );
      }
      return formatResult(
        "antique_teak_door",
        `Light/ivory/pastel saree (${visualLock.primaryColorName}) placed against dark carved teakwood to prevent beige-on-beige washout.`,
        lum,
      );
    }
    if (isDark) {
      return formatResult(
        isHeritageSilk || forceHeritagePool ? "nalukettu_courtyard" : "limestone_terrace",
        `Dark saree (${visualLock.primaryColorName}) set against light neutral ${isHeritageSilk || forceHeritagePool ? "Nalukettu cream plaster" : "overcast limestone"} so fold depth & zari stay sharp.`,
        lum,
      );
    }
    if (isCoolJewelGarment && !isGreenGarment) {
      return formatResult(
        "heritage_brick_arch",
        `Cool jewel-tone saree (${visualLock.primaryColorName}) paired with complementary warm heritage brick & dark recessed archway.`,
        lum,
      );
    }
    if (isCottonOrDaily && !isGreenGarment && temp !== "warm") {
      return formatResult(
        "garden_daylight_bokeh",
        `Daily/cotton saree (${visualLock.primaryColorName}) under shaded natural garden daylight.`,
        lum,
      );
    }
    // Rich warm heritage silks, olive green (blocked from green foliage), burnt orange (blocked from brick), rani pink, mustard
    return formatResult(
      "nalukettu_courtyard",
      isGreenGarment
        ? `Green saree (${visualLock.primaryColorName}) routed to Nalukettu doorway (avoids green-on-green foliage clash).`
        : isOrangeBrownGarment
          ? `Warm rust/orange saree (${visualLock.primaryColorName}) routed to Nalukettu doorway (avoids tone-on-tone brick clash).`
          : `Vibrant/silk saree (${visualLock.primaryColorName}) framed in balanced Nalukettu weathered cream plaster & dark teak doorway.`,
      lum,
    );
  }

  // 7. Women's Ethnic Sets (Kurti, Anarkali, Churidar, Unstitched Salwar, Sharara, Dhawani, Lacha, Lehenga)
  if (profileKey === "womens_kurta_ethnic") {
    const isDhawani = /\b(dhawani|dhavani|half[- ]?saree|pattu\s+pavadai)\b/.test(text);
    const isLehengaLacha = /\b(lehenga|lacha|ghagra|chaniya|crop\s*top\s*(?:&|and)\s*skirt)\b/.test(text);
    const isSharara = /\b(sharara|gharara|palazzo\s+suit)\b/.test(text);
    const isChanderiOrDailySalwar =
      params.categorySlug === "unstitched-salwar" ||
      params.categorySlug === "churidar" ||
      /\b(chanderi|unstitched|cotton\s+salwar|daily\s+wear|churidar)\b/.test(text);

    if (isDhawani) {
      return formatResult(
        "nalukettu_courtyard",
        `Traditional dhawani / half-saree (${visualLock.primaryColorName}) framed in classic Nalukettu weathered cream plaster & dark teak doorway.`,
        lum,
      );
    }
    if (isSharara && !forceHeritagePool) {
      if (isLight) {
        return formatResult(
          "vintage_mahogany_salon",
          `Light sharara set (${visualLock.primaryColorName}) separated against dark walnut heritage lounge.`,
          lum,
        );
      }
      return formatResult(
        "limestone_terrace",
        `Rich/dark sharara set (${visualLock.primaryColorName}) set on pale neutral overcast limestone terrace for crisp embroidery fidelity.`,
        lum,
      );
    }
    if (isLehengaLacha) {
      if (isCoolJewelGarment && !isOrangeBrownGarment) {
        return formatResult(
          "heritage_brick_arch",
          `Cool jewel-tone lehenga/lacha (${visualLock.primaryColorName}) paired with complementary warm heritage brick & dark archway.`,
          lum,
        );
      }
      if (isLight) {
        return formatResult(
          "antique_teak_door",
          `Light lehenga/lacha (${visualLock.primaryColorName}) framed against dark carved teakwood for crisp border separation.`,
          lum,
        );
      }
      return formatResult(
        "nalukettu_courtyard",
        `Festive lehenga/lacha (${visualLock.primaryColorName}) framed in balanced Nalukettu courtyard doorway.`,
        lum,
      );
    }
    if (isLight) {
      if (isChanderiOrDailySalwar && !isGreenGarment && lum === "light_pastel") {
        return formatResult(
          "garden_daylight_bokeh",
          `Soft pastel ${params.categorySlug || "churidar/salwar"} (${visualLock.primaryColorName}) under shaded natural garden bokeh.`,
          lum,
        );
      }
      return formatResult(
        "vintage_mahogany_salon",
        `Light/ivory kurti or ethnic set (${visualLock.primaryColorName}) contrasted cleanly against moody dark walnut heritage lounge (neutral ivory lamp shades).`,
        lum,
      );
    }
    if (isDark) {
      return formatResult(
        forceHeritagePool ? "nalukettu_courtyard" : "limestone_terrace",
        `Dark ethnic set (${visualLock.primaryColorName}) lifted against pale neutral ${forceHeritagePool ? "Nalukettu plaster" : "overcast limestone terrace"}.`,
        lum,
      );
    }
    if (isCoolJewelGarment && !isGreenGarment) {
      return formatResult(
        "heritage_brick_arch",
        `Cool jewel-tone ethnic set (${visualLock.primaryColorName}) paired with complementary warm rustic brick courtyard.`,
        lum,
      );
    }
    if (isRedPinkGarment) {
      return formatResult(
        forceHeritagePool ? "vintage_mahogany_salon" : "limestone_terrace",
        `Vibrant red/pink ethnic set (${visualLock.primaryColorName}) on color-neutral backdrop (zero tinted ambient spill).`,
        lum,
      );
    }
    if (!isGreenGarment && isChanderiOrDailySalwar) {
      return formatResult(
        "garden_daylight_bokeh",
        `Daytime salwar/churidar (${visualLock.primaryColorName}) paired with soft natural garden daylight bokeh.`,
        lum,
      );
    }
    return formatResult(
      "nalukettu_courtyard",
      isGreenGarment
        ? `Green ethnic wear (${visualLock.primaryColorName}) routed to Nalukettu doorway (avoids green-on-green foliage clash).`
        : `Ethnic set (${visualLock.primaryColorName}) framed in balanced Nalukettu heritage doorway.`,
      lum,
    );
  }

  // 8. Women's Contemporary / Western / Kaftan / Bridal Gown
  if (profileKey === "womens_western") {
    const isBridalGown = /\b(bridal|wedding\s+gown|ball\s+gown|evening\s+gown|lace\s+gown)\b/.test(text);
    if (forceHeritagePool) {
      return formatResult(
        isLight ? "antique_teak_door" : "nalukettu_courtyard",
        "Heritage backdrop matched to dress luminance.",
        lum,
      );
    }
    if (isBridalGown && isLight) {
      return formatResult(
        "twilight_marble_atrium",
        `White/ivory bridal gown (${visualLock.primaryColorName}) set against deep twilight-blue atrium windows so delicate lace pops.`,
        lum,
      );
    }
    if (isLight) {
      return formatResult(
        "vintage_mahogany_salon",
        `Light/pastel dress (${visualLock.primaryColorName}) separated against dark walnut salon interior.`,
        lum,
      );
    }
    if (isDark) {
      return formatResult(
        "limestone_terrace",
        `Dark kaftan/dress (${visualLock.primaryColorName}) photographed on pale neutral overcast limestone terrace.`,
        lum,
      );
    }
    return formatResult(
      "luxury_marble_lobby",
      `Contemporary dress (${visualLock.primaryColorName}) framed in warm neutral travertine marble gallery.`,
      lum,
    );
  }

  // 9. General Apparel Fallback
  if (forceHeritagePool) {
    return formatResult(
      isLight ? "antique_teak_door" : "nalukettu_courtyard",
      "Heritage doorway backdrop matched to garment tone.",
      lum,
    );
  }
  return formatResult(
    isDark ? "limestone_terrace" : "neutral_studio",
    isLight
      ? "Clean Studio Cyclorama auto-toned to mid-greige (#B5AFA6) for light garment separation."
      : isDark
        ? "Neutral overcast limestone terrace for dark garment detail separation."
        : "Clean seamless neutral studio cyclorama.",
    lum,
  );
}
