import fs from "node:fs/promises";
import path from "node:path";
import { ProviderRequestError, isRetryableHttpStatus } from "./retry.server";
import type { ImageDimensions } from "./types";
import { assertSafeImageUrl, isInternalMediaRef } from "./url-safety.server";

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MIN_GENERATED_IMAGE_BYTES = 1024; // 1 KB minimum sanity check

export interface LoadedImage {
  bytes: Uint8Array;
  mimeType: string;
  sourceUrl: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function base64ToBytes(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64.replace(/\s+/g, ""), "base64"));
}

export function normalizeImageMime(rawMime: string | null | undefined): string {
  const clean = (rawMime ?? "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpg") return "image/jpeg";
  if (clean === "image/jpeg" || clean === "image/png" || clean === "image/webp") {
    return clean;
  }
  return "";
}

export function detectImageMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

const HEIC_BRANDS = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "hevm",
  "hevs",
  "mif1",
  "msf1",
]);

const AVIF_BRANDS = new Set(["avif", "avis"]);

/**
 * Inspects ISO Base Media File Format (`ftyp`) headers to detect common unsupported mobile formats
 * (iPhone HEIC/HEIF and AVIF) so callers get an explicit, actionable HTTP 415 conversion error.
 */
export function detectUnsupportedImageBrand(
  bytes: Uint8Array,
): "HEIC/HEIF" | "AVIF" | null {
  if (bytes.length < 12) return null;
  const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  if (boxType !== "ftyp") return null;

  const majorBrand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
  if (HEIC_BRANDS.has(majorBrand)) return "HEIC/HEIF";
  if (AVIF_BRANDS.has(majorBrand)) return "AVIF";

  // Check compatible brands inside the ftyp box (starting at byte 16, 4 bytes each)
  const boxSize = Math.min(
    bytes.length,
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0,
  );
  for (let offset = 16; offset + 4 <= Math.min(boxSize, 64); offset += 4) {
    const brand = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3],
    ).toLowerCase();
    if (HEIC_BRANDS.has(brand)) return "HEIC/HEIF";
    if (AVIF_BRANDS.has(brand)) return "AVIF";
  }
  return null;
}

export function formatUnsupportedImageMessage(
  bytes: Uint8Array,
  label?: string,
  declaredMime?: string | null,
): string {
  const prefix = label ? `File "${label}"` : "Image";
  const detectedBrand = detectUnsupportedImageBrand(bytes);
  const lowerDeclared = (declaredMime ?? "").toLowerCase();

  if (
    detectedBrand === "HEIC/HEIF" ||
    lowerDeclared.includes("heic") ||
    lowerDeclared.includes("heif")
  ) {
    return `${prefix} is HEIC/HEIF (iPhone camera format), which is not supported directly. Convert to JPEG, PNG, or WebP before uploading.`;
  }
  if (detectedBrand === "AVIF" || lowerDeclared.includes("avif")) {
    return `${prefix} is AVIF, which is not supported directly. Convert to JPEG, PNG, or WebP before uploading.`;
  }
  return `${prefix} must be a valid JPEG, PNG, or WebP image${declaredMime ? ` (received "${declaredMime}")` : ""}.`;
}

export function parseImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mime = detectImageMimeFromBytes(bytes);

  if (mime === "image/png" && bytes.length >= 24) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > bytes.length) break;
      const segmentLength = view.getUint16(offset, false);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segmentLength >= 7) {
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segmentLength;
    }
    return null;
  }

  if (mime === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return { width, height };
    }
  }

  return null;
}

export function extensionForMime(mimeType: string): string {
  switch (normalizeImageMime(mimeType)) {
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      return "jpg";
  }
}

export function getLocalMediaRoot(): string {
  return path.join(process.cwd(), ".data", "media");
}

export function resolveSafeLocalMediaPath(relativeKey: string): string {
  const root = path.resolve(getLocalMediaRoot());
  const clean = relativeKey.replace(/^\/api\/media\/?/, "").replace(/^\/+/, "");
  const resolved = path.resolve(root, clean);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new ProviderRequestError("Invalid local media path.", {
      statusCode: 400,
      retryable: false,
    });
  }
  return resolved;
}

/**
 * Loads either a locally uploaded image (`/api/media/...`), a `data:` image URL (explicitly checked),
 * or a remote HTTPS image after SSRF validation (following up to 3 redirects).
 */
export async function fetchSafeImageSource(
  rawUrl: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<LoadedImage> {
  const trimmed = rawUrl.trim();

  if (isInternalMediaRef(trimmed)) {
    const filePath = resolveSafeLocalMediaPath(trimmed);
    let buf: Buffer;
    try {
      buf = await fs.readFile(filePath);
    } catch {
      throw new ProviderRequestError(`Local uploaded image not found: ${trimmed}`, {
        statusCode: 404,
        retryable: false,
      });
    }
    const bytes = new Uint8Array(buf);
    const mimeType = detectImageMimeFromBytes(bytes);
    if (!mimeType) {
      throw new ProviderRequestError(formatUnsupportedImageMessage(bytes, trimmed), {
        statusCode: 415,
        retryable: false,
      });
    }
    return { bytes, mimeType, sourceUrl: trimmed };
  }

  let currentUrl = assertSafeImageUrl(trimmed).toString();

  for (let hop = 0; hop <= 3; hop += 1) {
    const res = await fetchImpl(currentUrl, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: { Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8" },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === 3) {
        throw new ProviderRequestError(
          `Image URL returned too many redirects or empty Location: ${rawUrl}`,
          { statusCode: res.status, retryable: false },
        );
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertSafeImageUrl(nextUrl).toString();
      continue;
    }

    if (!res.ok) {
      throw new ProviderRequestError(
        `Failed to fetch remote image (${res.status}) from ${currentUrl}`,
        { statusCode: res.status, retryable: isRetryableHttpStatus(res.status) },
      );
    }

    const declaredLength = Number(res.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_BYTES) {
      throw new ProviderRequestError(
        `Remote image exceeds ${MAX_IMAGE_BYTES / (1024 * 1024)}MB limit`,
        { statusCode: 413, retryable: false },
      );
    }

    const arrayBuffer = await res.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.byteLength === 0) {
      throw new ProviderRequestError(`Remote image is empty: ${currentUrl}`, {
        statusCode: 422,
        retryable: false,
      });
    }
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new ProviderRequestError(
        `Remote image exceeds ${MAX_IMAGE_BYTES / (1024 * 1024)}MB limit`,
        { statusCode: 413, retryable: false },
      );
    }

    const detected = detectImageMimeFromBytes(bytes);
    const headerMime = normalizeImageMime(res.headers.get("content-type"));
    const mimeType = detected ?? headerMime;
    if (!mimeType) {
      throw new ProviderRequestError(
        formatUnsupportedImageMessage(bytes, undefined, res.headers.get("content-type")),
        { statusCode: 415, retryable: false },
      );
    }

    return { bytes, mimeType, sourceUrl: rawUrl };
  }

  throw new ProviderRequestError(`Unreachable redirect failure for ${rawUrl}`, {
    statusCode: 400,
    retryable: false,
  });
}
