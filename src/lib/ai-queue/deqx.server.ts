import {
  getResolvedStudioRuntime,
  type ResolvedStudioRuntime,
} from "@/lib/settings.server";
import { DEFAULT_DEDUPE_MARKER, type DeqxNoteStatus } from "./types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|avif)(?:[?#].*)?$/i;
const NON_IMAGE_URL_RE =
  /\.(ogg|mp3|wav|m4a|aac|opus|mp4|mov|webm|pdf|docx?|xlsx?|zip)(?:[?#].*)?$|\/media\/audio\//i;

export class DeqxApiError extends Error {
  readonly statusCode: number;
  readonly errorCode: string | null;
  readonly requiresSignedInUser: boolean;

  constructor(
    message: string,
    options: {
      statusCode: number;
      errorCode?: string | null;
      requiresSignedInUser?: boolean;
    },
  ) {
    super(message);
    this.name = "DeqxApiError";
    this.statusCode = options.statusCode;
    this.errorCode = options.errorCode ?? null;
    this.requiresSignedInUser = Boolean(options.requiresSignedInUser);
  }
}

export interface DeqxConfig {
  baseUrl: string;
  workspaceId: string;
  token: string;
  authMode: string;
  tokenSource: "user_token" | "api_key";
  dedupeMarker: string;
  storefrontUrl: string;
}

export interface DeqxWorkspaceSummary {
  id: string;
  name: string;
  status?: string;
}

export interface DeqxTicketSummary {
  id: string;
  ticket_number: string;
  subject: string;
  description: string | null;
  status: string;
  priority: string;
  category?: { id?: string; name?: string } | null;
  created_at?: string;
  updated_at?: string;
}

export interface DeqxAttachment {
  id: string;
  file_name: string;
  content_type?: string | null;
  download_url?: string | null;
}

export interface DeqxComment {
  id: string;
  comment: string;
  is_internal?: boolean;
  created_at?: string;
}

export interface DeqxTicketBundle {
  ticket: DeqxTicketSummary;
  attachments: DeqxAttachment[];
  comments: DeqxComment[];
}

export interface ParsedDeqxTicket {
  deqxTicketUuid: string;
  ticketId: string;
  subject: string;
  rawDescription: string;
  bodyText: string;
  title: string;
  productCategory: string;
  rawImageUrls: string[];
  garmentAttributes: string[];
  deqxStatus: string;
  deqxPriority: string;
  deqxCategoryName: string | null;
  price: number | null;
  quantity: number | null;
  audioUrl: string | null;
  existingDeqxNoteDetected: boolean;
}

export interface DeqxInternalNoteResult {
  status: DeqxNoteStatus;
  error: string | null;
  notedAt: string | null;
}

export function getDeqxConfigFromRuntime(
  runtime: ResolvedStudioRuntime,
): DeqxConfig | null {
  const userToken = runtime.secrets.deqxUserToken;
  const apiKey = runtime.secrets.deqxApiToken;
  const token = userToken || apiKey;
  if (!token) return null;

  return {
    baseUrl: runtime.config.deqxApiBaseUrl.replace(/\/+$/, ""),
    workspaceId: runtime.config.deqxWorkspaceId.trim(),
    token,
    authMode: runtime.config.deqxAuthHeader || "x-api-key",
    tokenSource: userToken ? "user_token" : "api_key",
    dedupeMarker: runtime.config.dedupeMarker || DEFAULT_DEDUPE_MARKER,
    storefrontUrl: runtime.config.storefrontUrl || "https://shiftnstyle.com",
  };
}

export async function getDeqxConfig(): Promise<DeqxConfig | null> {
  const runtime = await getResolvedStudioRuntime();
  return getDeqxConfigFromRuntime(runtime);
}

/**
 * Decodes JWT `exp` claim so admins get a proactive warning before DEQX_USER_TOKEN expires.
 */
export function inspectDeqxTokenExpiryWarning(cfg: DeqxConfig | null): string | null {
  if (!cfg || cfg.tokenSource !== "user_token") return null;
  const parts = cfg.token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as { exp?: number };
    if (typeof payload.exp !== "number") return null;
    const expiresAtMs = payload.exp * 1000;
    const diffMs = expiresAtMs - Date.now();
    const isoDate = new Date(expiresAtMs).toISOString().slice(0, 10);
    if (diffMs <= 0) {
      return `DEQX_USER_TOKEN expired on ${isoDate}. Rotate via POST /api/v1/auth/login-long-lived in API Keys & Settings.`;
    }
    const daysLeft = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    if (daysLeft <= 14) {
      return `DEQX_USER_TOKEN expires in ${daysLeft} day(s) (${isoDate}). Rotate to a long-lived token via /api/v1/auth/login-long-lived.`;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildDeqxHeaders(cfg: DeqxConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (cfg.workspaceId) {
    headers["x-workspace-id"] = cfg.workspaceId;
  }
  if (cfg.tokenSource === "user_token" || cfg.authMode.toLowerCase() === "bearer") {
    headers.Authorization = `Bearer ${cfg.token}`;
  } else if (cfg.authMode.toLowerCase() === "x-api-key") {
    headers["X-Api-Key"] = cfg.token;
    headers.Authorization = `Bearer ${cfg.token}`;
  } else {
    headers[cfg.authMode] = cfg.token;
  }
  return headers;
}

async function deqxFetchJson<T>(
  cfg: DeqxConfig,
  apiPath: string,
  options?: {
    method?: "GET" | "POST";
    body?: unknown;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
  },
): Promise<T> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const url = `${cfg.baseUrl}${apiPath.startsWith("/") ? apiPath : `/${apiPath}`}`;
  const res = await fetchImpl(url, {
    method: options?.method ?? "GET",
    signal: AbortSignal.timeout(options?.timeoutMs ?? 15000),
    headers: buildDeqxHeaders(cfg),
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const text = await res.text();
  let parsed: {
    message?: string;
    data?: T;
    error?: { error_code?: string };
  } | null = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const msg = parsed?.message || text.slice(0, 260) || res.statusText;
    const requiresSignedInUser = res.status === 401 && /signed-in user/i.test(msg);
    throw new DeqxApiError(`DEQX ${options?.method ?? "GET"} [${res.status}]: ${msg}`, {
      statusCode: res.status,
      errorCode: parsed?.error?.error_code ?? null,
      requiresSignedInUser,
    });
  }

  if (parsed && "data" in parsed && parsed.data !== undefined) {
    return parsed.data as T;
  }
  return parsed as T;
}

export async function resolveDeqxWorkspaceId(
  cfg: DeqxConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ workspaceId: string; workspaceName: string | null }> {
  if (cfg.workspaceId && UUID_RE.test(cfg.workspaceId)) {
    return { workspaceId: cfg.workspaceId, workspaceName: null };
  }
  const workspaces = await deqxFetchJson<DeqxWorkspaceSummary[]>(cfg, "/workspaces/", {
    fetchImpl,
  });
  const list = Array.isArray(workspaces) ? workspaces : [];
  if (!cfg.workspaceId && list.length > 0) {
    return { workspaceId: list[0].id, workspaceName: list[0].name };
  }
  const match = list.find(
    (w) =>
      w.id.toLowerCase() === cfg.workspaceId.toLowerCase() ||
      w.id.toLowerCase().startsWith(cfg.workspaceId.toLowerCase()),
  );
  if (!match) {
    throw new DeqxApiError(
      `Workspace "${cfg.workspaceId || "(unset)"}" was not found for the configured DEQX credential.`,
      { statusCode: 404 },
    );
  }
  return { workspaceId: match.id, workspaceName: match.name };
}

export async function checkDeqxWorkspace(
  runtime?: ResolvedStudioRuntime,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  configured: boolean;
  tokenSource: "user_token" | "api_key" | null;
  workspaceId: string;
  workspaceName: string | null;
  error: string | null;
  tokenExpiryWarning: string | null;
}> {
  const rt = runtime ?? (await getResolvedStudioRuntime());
  const cfg = getDeqxConfigFromRuntime(rt);
  if (!cfg) {
    return {
      configured: false,
      tokenSource: null,
      workspaceId: rt.config.deqxWorkspaceId,
      workspaceName: null,
      error: "DEQX_USER_TOKEN (or DEQX_API_TOKEN) is not configured.",
      tokenExpiryWarning: null,
    };
  }
  const tokenExpiryWarning = inspectDeqxTokenExpiryWarning(cfg);
  try {
    const workspaces = await deqxFetchJson<DeqxWorkspaceSummary[]>(cfg, "/workspaces/", {
      fetchImpl,
      timeoutMs: 10000,
    });
    const list = Array.isArray(workspaces) ? workspaces : [];
    const match = cfg.workspaceId
      ? (list.find(
          (w) =>
            w.id.toLowerCase() === cfg.workspaceId.toLowerCase() ||
            w.id.toLowerCase().startsWith(cfg.workspaceId.toLowerCase()),
        ) ?? list[0])
      : list[0];
    return {
      configured: true,
      tokenSource: cfg.tokenSource,
      workspaceId: match?.id ?? cfg.workspaceId,
      workspaceName: match?.name ?? null,
      error: null,
      tokenExpiryWarning,
    };
  } catch (err) {
    return {
      configured: true,
      tokenSource: cfg.tokenSource,
      workspaceId: cfg.workspaceId,
      workspaceName: null,
      error: err instanceof Error ? err.message : String(err),
      tokenExpiryWarning,
    };
  }
}

export function isNewTicketStatus(status: string | null | undefined): boolean {
  return (status ?? "").trim().toLowerCase() === "new";
}

/**
 * Strictly lists ONLY DEQX tickets with `"status": "new"`.
 */
export async function listNewDeqxTickets(
  params?: {
    search?: string;
    page?: number;
    size?: number;
    runtime?: ResolvedStudioRuntime;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{ items: DeqxTicketSummary[]; workspaceId: string }> {
  const cfg = params?.runtime
    ? getDeqxConfigFromRuntime(params.runtime)
    : await getDeqxConfig();
  if (!cfg) {
    throw new DeqxApiError(
      "DEQX_USER_TOKEN (or DEQX_API_TOKEN) is not configured. Add it in API Keys & Settings.",
      { statusCode: 400 },
    );
  }
  const { workspaceId } = await resolveDeqxWorkspaceId(cfg, fetchImpl);
  const scopedCfg = { ...cfg, workspaceId };

  const qs = new URLSearchParams();
  qs.set("status", "new");
  if (params?.search?.trim()) qs.set("search", params.search.trim());
  qs.set("page", String(params?.page ?? 1));
  qs.set("size", String(params?.size ?? 30));

  const raw = await deqxFetchJson<
    DeqxTicketSummary[] | { items?: DeqxTicketSummary[]; tickets?: DeqxTicketSummary[] }
  >(scopedCfg, `/workspaces/${encodeURIComponent(workspaceId)}/tickets?${qs.toString()}`, {
    fetchImpl,
  });

  const allItems = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.items)
      ? raw.items
      : Array.isArray(raw?.tickets)
        ? raw.tickets
        : [];

  return {
    items: allItems.filter((t) => isNewTicketStatus(t.status)),
    workspaceId,
  };
}

export async function fetchDeqxTicketBundle(
  ticketRef: string,
  options?: { runtime?: ResolvedStudioRuntime; fetchImpl?: typeof fetch },
): Promise<DeqxTicketBundle> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const cfg = options?.runtime
    ? getDeqxConfigFromRuntime(options.runtime)
    : await getDeqxConfig();
  if (!cfg) {
    throw new DeqxApiError(
      "DEQX_USER_TOKEN (or DEQX_API_TOKEN) is not configured.",
      { statusCode: 400 },
    );
  }
  const { workspaceId } = await resolveDeqxWorkspaceId(cfg, fetchImpl);
  const scopedCfg = { ...cfg, workspaceId };
  const cleanRef = ticketRef.trim();

  let ticketUuid = cleanRef;
  if (!UUID_RE.test(cleanRef)) {
    const qs = new URLSearchParams();
    qs.set("search", cleanRef);
    qs.set("page", "1");
    qs.set("size", "20");
    const raw = await deqxFetchJson<
      DeqxTicketSummary[] | { items?: DeqxTicketSummary[]; tickets?: DeqxTicketSummary[] }
    >(scopedCfg, `/workspaces/${encodeURIComponent(workspaceId)}/tickets?${qs.toString()}`, {
      fetchImpl,
    });
    const items = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.items)
        ? raw.items
        : Array.isArray(raw?.tickets)
          ? raw.tickets
          : [];
    const exact = items.find(
      (t) =>
        t.ticket_number?.toLowerCase() === cleanRef.toLowerCase() ||
        t.id.toLowerCase() === cleanRef.toLowerCase(),
    );
    if (!exact) {
      throw new DeqxApiError(
        `Ticket "${cleanRef}" was not found in DEQX workspace ${workspaceId}.`,
        { statusCode: 404 },
      );
    }
    ticketUuid = exact.id;
  }

  const basePath = `/workspaces/${encodeURIComponent(workspaceId)}/tickets/${encodeURIComponent(ticketUuid)}`;

  const [ticket, attachmentsRaw, commentsRaw] = await Promise.all([
    deqxFetchJson<DeqxTicketSummary>(scopedCfg, basePath, { fetchImpl }),
    deqxFetchJson<DeqxAttachment[] | { items?: DeqxAttachment[] }>(
      scopedCfg,
      `${basePath}/attachments`,
      { fetchImpl },
    ).catch(() => [] as DeqxAttachment[]),
    deqxFetchJson<DeqxComment[] | { items?: DeqxComment[] }>(
      scopedCfg,
      `${basePath}/comments?size=50`,
      { fetchImpl },
    ).catch(() => [] as DeqxComment[]),
  ]);

  const attachments = Array.isArray(attachmentsRaw)
    ? attachmentsRaw
    : Array.isArray(attachmentsRaw?.items)
      ? attachmentsRaw.items
      : [];
  const comments = Array.isArray(commentsRaw)
    ? commentsRaw
    : Array.isArray(commentsRaw?.items)
      ? commentsRaw.items
      : [];

  return { ticket, attachments, comments };
}

function isImageAttachment(att: DeqxAttachment): boolean {
  if (att.content_type && /^image\/(jpe?g|png|webp|avif)/i.test(att.content_type)) {
    return true;
  }
  if (att.file_name && IMAGE_EXT_RE.test(att.file_name)) {
    return true;
  }
  if (
    att.download_url &&
    IMAGE_EXT_RE.test(att.download_url) &&
    !NON_IMAGE_URL_RE.test(att.download_url)
  ) {
    return true;
  }
  return false;
}

function isLikelyImageUrl(url: string): boolean {
  if (!url.startsWith("https://")) return false;
  if (NON_IMAGE_URL_RE.test(url)) return false;
  if (IMAGE_EXT_RE.test(url)) return true;
  return /\/media\/image\//i.test(url);
}

export function extractImageUrlsFromMarkdown(text: string): string[] {
  const slotted: Array<{ rank: number; url: string }> = [];
  const bare: string[] = [];

  const cleanedText = text.replace(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi, "");

  const mdRe = /!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/gi;
  let seq = 0;
  for (const m of cleanedText.matchAll(mdRe)) {
    const alt = (m[1] ?? "").trim();
    const url = (m[2] ?? "").replace(/[.,;]+$/, "");
    if (!isLikelyImageUrl(url)) continue;
    let rank = 10 + seq;
    if (/cover|front|main/i.test(alt)) rank = 0;
    else if (/image\s*2|back|rear/i.test(alt)) rank = 1;
    else if (/image\s*3|side/i.test(alt)) rank = 2;
    else if (/image\s*4|detail/i.test(alt)) rank = 3;
    slotted.push({ rank, url });
    seq += 1;
  }
  slotted.sort((a, b) => a.rank - b.rank);

  const urlRe = /https:\/\/[^\s"'<>()|]+/gi;
  for (const m of cleanedText.matchAll(urlRe)) {
    const candidate = m[0].replace(/[.,;]+$/, "");
    if (isLikelyImageUrl(candidate)) {
      bare.push(candidate);
    }
  }

  return [...slotted.map((s) => s.url), ...bare];
}

export function cleanTicketTitle(subject: string, ticketNumber: string): string {
  const stripped = subject
    .replace(/^\s*(?:shift|step)\s*(?:n|&|and)\s*style\s*[-–—:]\s*/i, "")
    .replace(/\.+$/, "")
    .trim();
  return stripped || subject.trim() || ticketNumber || "Untitled Product";
}

export function extractStructuredFieldsFromMarkdown(description: string): {
  price: number | null;
  quantity: number | null;
  audioUrl: string | null;
  bodyText: string;
} {
  const priceMatch = description.match(/^\s*[-*•]?\s*Price\s*[:=-]\s*₹?\s*([\d,]+(?:\.\d+)?)/im);
  const qtyMatch = description.match(/^\s*[-*•]?\s*(?:Quantity|Qty)\s*[:=-]\s*(\d+)/im);
  const audioMatch = description.match(/^\s*[-*•]?\s*Audio\s*[:=-]\s*(https:\/\/\S+)/im);

  const descBlockMatch = description.match(
    /^\s*[-*•]?\s*Description\s*:\s*([\s\S]*?)(?=^\s*[-*•]?\s*(?:Price|Quantity|Qty|Audio(?:\s+Description)?)\s*:|<audio\b|^#{2,}\s*Images|(?![\s\S]))/im,
  );

  const fallbackBody = description
    .replace(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi, "")
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/https?:\/\/\S+/g, "");

  const parsedPrice = priceMatch ? Number(priceMatch[1].replace(/,/g, "")) : null;
  const parsedQty = qtyMatch ? Number.parseInt(qtyMatch[1], 10) : null;

  return {
    price: parsedPrice !== null && Number.isFinite(parsedPrice) ? parsedPrice : null,
    quantity: parsedQty !== null && Number.isFinite(parsedQty) ? parsedQty : null,
    audioUrl: audioMatch ? audioMatch[1].trim() : null,
    bodyText: (descBlockMatch?.[1] ?? fallbackBody)
      .replace(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi, "")
      .trim(),
  };
}

export function inferCategoryFromTicketText(
  subject: string,
  description: string,
  categoryName: string | null,
): string {
  const explicit = description
    .match(/^\s*[-*•]?\s*(?:product\s+)?category\s*[:=-]\s*(.+)$/im)?.[1]
    ?.trim();
  if (explicit && explicit.length >= 2) return explicit;

  const cleanSub = cleanTicketTitle(subject, "");
  const combined = `${categoryName ?? ""} ${cleanSub} ${description}`;

  if (/\b(kanjivaram|kanchipuram)\b/i.test(combined)) return "Kanjivaram Silk Saree";
  if (/\bbanarasi\b/i.test(combined)) return "Banarasi Silk Saree";
  if (/\btussar\b/i.test(combined)) return "Semi Tussar Silk Saree";
  if (/\b(set\s+saree|kasavu|tissue\s+set)\b/i.test(combined)) return "Set Saree";
  if (/\bcotton\s+saree\b/i.test(combined)) return "Cotton Saree";
  if (/\bdaily\s+wear\s+saree\b/i.test(combined)) return "Daily Wear Saree";
  if (/\bsaree|sari\b/i.test(combined)) return "Fancy Saree";
  if (/\bshirt\b.*\b(dhoti|dothi|dhothi|mundu|veshti)\b/i.test(combined)) {
    return "Men's Shirt & Dhoti Combo";
  }
  if (/\b(dhoti|dothi|dhothi|mundu|veshti|kara\s+print)\b/i.test(combined)) {
    return "Men's Cotton Dhoti";
  }
  if (
    /\b(formal\s+suit|(?:3|2|three|two)[- ]?piece\s+(?:formal\s+)?suit|blazer|tuxedo|bandhgala|sherwani|peter\s+england.*suit)\b/i.test(
      combined,
    )
  ) {
    return "Men's Formal Suit";
  }
  if (/\b(men'?s|dennis\s+morton)\b.*\bkurth?[ai]\b/i.test(combined)) {
    return "Men's Kurta";
  }
  if (/\bunstitched\s+salwar\b/i.test(combined)) return "Unstitched Salwar";
  if (/\bchuridar\b/i.test(combined)) return "Churidar";
  if (/\blinen\s+kurth?i\b/i.test(combined)) return "Women's Linen Kurti";
  if (/\b(kurth?i|salwar|anarkali)\b/i.test(combined)) {
    return "Women's Ethnic Kurti";
  }
  if (/\bkurth?a\b/i.test(combined)) {
    return /\bwomen'?s|anarkali|tunic|flared\b/i.test(combined)
      ? "Women's Cotton Kurta"
      : "Men's Kurta";
  }
  if (/\b(shirt|trouser|chinos)\b/i.test(combined)) return "Men's Formal Shirt";
  if (/\b(lehenga|gown|dress)\b/i.test(combined)) return "Women's Dress";

  return categoryName?.trim() || cleanSub || "Apparel";
}

export function parseAttributesFromDescription(
  title: string,
  bodyText: string,
): string[] {
  const attrs: string[] = [];
  const seen = new Set<string>();
  const push = (val: string) => {
    const clean = val
      .replace(/^\*+|\*+$/g, "")
      .replace(/\s+/g, " ")
      .replace(/[:;,.]+$/, "")
      .trim();
    if (!clean || clean.length < 2 || clean.length > 220) return;
    if (/^https?:\/\//i.test(clean)) return;
    if (/^[\d.\s-]+$/.test(clean)) return;
    if (
      /^(?:design\s+and\s+appearance|description|images|overall\s+appearance|fabric\s+and\s+texture|pattern\s+style|body\s+design|border\s+design|blouse\s+type|colour|color|fabric)$/i.test(
        clean.replace(/^\d+\.\s*/, ""),
      )
    ) {
      return;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    attrs.push(clean);
  };

  const lines = bodyText
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^[\s•*-]+/, "")
        .replace(/^\s*\|.*\|\s*$/, "")
        .replace(/^\*+([^*]+)\*+\s*:/, "$1:")
        .trim(),
    )
    .filter(Boolean);

  for (const line of lines) {
    if (
      /^(category|product\s+category|price|mrp|cost|sku|stock|qty|quantity|audio(?:\s+description)?|cover\s*image|image\s*\d+)\s*[:=-]/i.test(
        line,
      )
    ) {
      continue;
    }
    const kv = line.match(
      /^(base\s+colou?r|decorative\s+colou?rs?|colou?r|pattern(?:\s+style)?|fabric|material|brand|size|fit|style|piece|pieces|type|lapel|buttons|sleeves?|neck|neckline|yoke\s+design|bodice|silhouette|border|pallu|weave|occasion|work|embroidery|embellishment|blouse\s+type|details?)\s*[:=-]\s*(.+)$/i,
    );
    if (kv) {
      push(`${kv[1].toLowerCase()}: ${kv[2].trim()}`);
      continue;
    }
    if (line.includes(",") && line.length <= 140 && !line.includes(".")) {
      for (const segment of line.split(",")) push(segment);
    } else {
      push(line.replace(/^\d+\.\s*/, ""));
    }
  }

  if (attrs.length === 0 && title.trim()) push(title.trim());
  return attrs.slice(0, 20);
}

export function hasInternalDedupeComment(
  comments: DeqxComment[],
  marker = DEFAULT_DEDUPE_MARKER,
): boolean {
  return comments.some(
    (c) =>
      (c.comment ?? "").includes(marker) ||
      (c.comment ?? "").includes(DEFAULT_DEDUPE_MARKER),
  );
}

export function parseDeqxTicketBundle(
  bundle: DeqxTicketBundle,
  dedupeMarker = DEFAULT_DEDUPE_MARKER,
): ParsedDeqxTicket {
  const { ticket, attachments, comments } = bundle;
  const rawDescription = ticket.description ?? "";
  const categoryName = ticket.category?.name?.trim() || null;
  const title = cleanTicketTitle(ticket.subject || "", ticket.ticket_number || ticket.id);
  const structured = extractStructuredFieldsFromMarkdown(rawDescription);

  const seenUrls = new Set<string>();
  const rawImageUrls: string[] = [];
  const addUrl = (url: string | null | undefined) => {
    const clean = url?.trim();
    if (!clean || !isLikelyImageUrl(clean)) return;
    if (seenUrls.has(clean) || rawImageUrls.length >= 4) return;
    seenUrls.add(clean);
    rawImageUrls.push(clean);
  };

  const imageAttachments = attachments.filter(isImageAttachment).sort((a, b) => {
    const rank = (name: string) => {
      if (/cover|front|main|^1[._-]/i.test(name)) return 0;
      if (/back|rear|image[-_]?2|^2[._-]/i.test(name)) return 1;
      if (/side|image[-_]?3|^3[._-]/i.test(name)) return 2;
      return 3;
    };
    return rank(a.file_name) - rank(b.file_name);
  });

  for (const att of imageAttachments) addUrl(att.download_url);

  const textBlob = [rawDescription, ...comments.map((c) => c.comment)].join("\n");
  for (const url of extractImageUrlsFromMarkdown(textBlob)) addUrl(url);

  const productCategory = inferCategoryFromTicketText(
    ticket.subject || "",
    rawDescription,
    categoryName,
  );
  const garmentAttributes = parseAttributesFromDescription(title, structured.bodyText);

  return {
    deqxTicketUuid: ticket.id,
    ticketId: ticket.ticket_number || ticket.id,
    subject: ticket.subject || "",
    rawDescription,
    bodyText: structured.bodyText,
    title,
    productCategory,
    rawImageUrls,
    garmentAttributes,
    deqxStatus: ticket.status,
    deqxPriority: ticket.priority,
    deqxCategoryName: categoryName,
    price: structured.price,
    quantity: structured.quantity,
    audioUrl: structured.audioUrl,
    existingDeqxNoteDetected: hasInternalDedupeComment(comments, dedupeMarker),
  };
}

export function buildImportedInternalNote(
  ticketId: string,
  marker = DEFAULT_DEDUPE_MARKER,
): string {
  const dateStr = new Date().toISOString().slice(0, 10);
  return `${marker} Imported ${ticketId} via ShiftStudio on ${dateStr} — internal dedupe note (do not duplicate)`;
}

export function buildPublishedInternalNote(params: {
  ticketId: string;
  slug: string;
  sku: string;
  mode: "live" | "draft";
  marker?: string;
  storefrontUrl?: string;
}): string {
  const marker = params.marker || DEFAULT_DEDUPE_MARKER;
  const dateStr = new Date().toISOString().slice(0, 10);
  const base = (params.storefrontUrl || "https://shiftnstyle.com").replace(/\/+$/, "");
  const label = params.mode === "live" ? "Published live" : "Saved as draft";
  return `${marker} ${label} (${params.ticketId}, SKU: ${params.sku}, ${dateStr}) → ${base}/products/${params.slug}`;
}

/**
 * Posts a strictly internal-only comment (`is_internal: true`) on DEQX for deduplication.
 * NEVER changes DEQX ticket status. Non-blocking: never throws.
 */
export async function postDeqxInternalNote(params: {
  deqxTicketUuid: string | null | undefined;
  note: string;
  runtime?: ResolvedStudioRuntime;
  fetchImpl?: typeof fetch;
}): Promise<DeqxInternalNoteResult> {
  const cfg = params.runtime
    ? getDeqxConfigFromRuntime(params.runtime)
    : await getDeqxConfig();
  if (!cfg) {
    return { status: "skipped", error: "DEQX credentials not configured", notedAt: null };
  }
  const ticketUuid = params.deqxTicketUuid?.trim();
  if (!ticketUuid) {
    return { status: "skipped", error: "Missing DEQX ticket UUID", notedAt: null };
  }
  const fetchImpl = params.fetchImpl ?? fetch;

  try {
    const { workspaceId } = await resolveDeqxWorkspaceId(cfg, fetchImpl);
    const scopedCfg = { ...cfg, workspaceId };
    await deqxFetchJson(
      scopedCfg,
      `/workspaces/${encodeURIComponent(workspaceId)}/tickets/${encodeURIComponent(ticketUuid)}/comments`,
      {
        method: "POST",
        body: { comment: params.note, is_internal: true },
        timeoutMs: 10000,
        fetchImpl,
      },
    );
    return {
      status: "synced",
      error: null,
      notedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
      notedAt: null,
    };
  }
}
