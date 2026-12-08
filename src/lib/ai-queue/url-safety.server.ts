const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isIPv4Literal(host: string): boolean {
  const m = host.match(IPV4_RE);
  if (!m) return false;
  return m.slice(1).every((part) => {
    const n = Number.parseInt(part, 10);
    return n >= 0 && n <= 255 && String(n) === part;
  });
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isIPv6Literal(host: string): boolean {
  return host.includes(":") && /^[0-9a-f:.]+$/i.test(host);
}

function isPrivateIPv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  if (ip === "::" || ip === "::1") return true;
  if (/^0+:0+:0+:0+:0+:0+:0+:[01]$/.test(ip)) return true;
  if (ip.startsWith("fc") || ip.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(ip)) return true;
  if (ip.startsWith("ff")) return true;
  const mappedPrefix = "::ffff:";
  if (ip.startsWith(mappedPrefix)) {
    const tail = ip.slice(mappedPrefix.length);
    if (isIPv4Literal(tail)) return isPrivateIPv4(tail);
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16);
      const lo = Number.parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIPv4(dotted);
    }
  }
  return false;
}

export class UnsafeImageUrlError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "UnsafeImageUrlError";
  }
}

export function isInternalMediaRef(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  return (
    /^\/api\/media\/[A-Za-z0-9._/-]+$/.test(trimmed) &&
    !trimmed.includes("..") &&
    !trimmed.includes("//")
  );
}

/**
 * Recognizes relative ShiftStudio object-storage keys (used when S3/R2 + CDN base URL is configured)
 * while strictly blocking traversal, query strings, backslashes, or arbitrary prefixes.
 */
export function isManagedStorageKey(rawRef: string): boolean {
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("//") || trimmed.includes("\\")) {
    return false;
  }
  return /^(uploads|ai-queue|products)\/[A-Za-z0-9._/-]+$/.test(trimmed);
}

export function assertSafeImageUrl(
  rawUrl: string,
  allowedHostsEnv = typeof process !== "undefined"
    ? process.env?.AI_ALLOWED_IMAGE_HOSTS
    : undefined,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeImageUrlError(`Invalid image URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== "https:") {
    throw new UnsafeImageUrlError(
      `Image URL must use https:// (got "${parsed.protocol}"): ${rawUrl}`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeImageUrlError(
      `Image URL must not include embedded credentials: ${rawUrl}`,
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new UnsafeImageUrlError(`Blocked internal image host "${host}"`);
  }

  const bareHost = host.replace(/^\[|\]$/g, "");
  if (isIPv4Literal(bareHost) && isPrivateIPv4(bareHost)) {
    throw new UnsafeImageUrlError(`Blocked private IPv4 image host "${bareHost}"`);
  }
  if (isIPv6Literal(bareHost) && isPrivateIPv6(bareHost)) {
    throw new UnsafeImageUrlError(`Blocked private IPv6 image host "${bareHost}"`);
  }

  const allowList = (allowedHostsEnv ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  if (allowList.length > 0) {
    const permitted = allowList.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    );
    if (!permitted) {
      throw new UnsafeImageUrlError(
        `Image host "${host}" is not in AI_ALLOWED_IMAGE_HOSTS allowlist`,
      );
    }
  }

  return parsed;
}
