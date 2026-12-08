export function formatINR(amount: number | string | null | undefined, currency = "INR"): string {
  const num = typeof amount === "string" ? Number(amount) : Number(amount ?? 0);
  if (!Number.isFinite(num)) return currency === "INR" ? "₹0" : `${currency} 0`;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: currency || "INR",
      maximumFractionDigits: num % 1 === 0 ? 0 : 2,
    }).format(num);
  } catch {
    return `₹${num.toLocaleString("en-IN")}`;
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "—";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

export function resolvePublicImageSrc(
  ref: string | null | undefined,
  cdnBase?: string | null,
): string {
  if (!ref) return "";
  const clean = ref.trim();
  if (!clean) return "";
  if (/^(https?:\/\/|data:|\/)/i.test(clean)) return clean;
  const base = (
    cdnBase ||
    (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_CDN_BASE_URL : "") ||
    ""
  ).replace(/\/+$/, "");
  if (!base) return `/api/media/${clean.replace(/^\/+/, "")}`;
  return `${base}/${clean.replace(/^\/+/, "")}`;
}
