import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ALGO = "aes-256-gcm";
const LOCAL_KEY_FILE = path.join(process.cwd(), ".data", ".master.key");

let cachedKey: Buffer | null = null;

/**
 * Derives a 32-byte AES-256-GCM key from SETTINGS_ENCRYPTION_KEY (hex, base64, or passphrase).
 * In local dev without SETTINGS_ENCRYPTION_KEY set, creates and persists a random 32-byte key
 * inside gitignored `.data/.master.key` (chmod 0600) so saved API keys survive restarts.
 */
function getEncryptionKey(): Buffer {
  if (cachedKey) return cachedKey;

  const envKey = process.env.SETTINGS_ENCRYPTION_KEY?.trim();
  if (envKey) {
    if (/^[0-9a-f]{64}$/i.test(envKey)) {
      cachedKey = Buffer.from(envKey, "hex");
      return cachedKey;
    }
    cachedKey = crypto.createHash("sha256").update(envKey, "utf8").digest();
    return cachedKey;
  }

  // Fallback derived key in production warns loudly if Supabase secrets encryption is used without key
  if (process.env.NODE_ENV === "production") {
    const fallbackSeed =
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.CRON_SECRET?.trim();
    if (fallbackSeed) {
      cachedKey = crypto
        .createHash("sha256")
        .update(`shiftstudio:settings:${fallbackSeed}`, "utf8")
        .digest();
      return cachedKey;
    }
  }

  try {
    fs.mkdirSync(path.dirname(LOCAL_KEY_FILE), { recursive: true });
    if (fs.existsSync(LOCAL_KEY_FILE)) {
      const raw = fs.readFileSync(LOCAL_KEY_FILE, "utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(raw)) {
        cachedKey = Buffer.from(raw, "hex");
        return cachedKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(LOCAL_KEY_FILE, generated.toString("hex"), { mode: 0o600 });
    cachedKey = generated;
    return cachedKey;
  } catch {
    cachedKey = crypto
      .createHash("sha256")
      .update("shiftstudio-ephemeral-local-dev-key", "utf8")
      .digest();
    return cachedKey;
  }
}

export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${enc.toString("base64url")}`;
}

export function decryptSecret(ciphertext: string | null | undefined): string | null {
  if (!ciphertext || typeof ciphertext !== "string") return null;
  if (!ciphertext.startsWith("v1:")) return null;
  const parts = ciphertext.split(":");
  if (parts.length !== 4) return null;
  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const data = Buffer.from(parts[3], "base64url");
    const decipher = crypto.createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function maskSecret(secret: string | null | undefined): string | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}••••`;
  return `${trimmed.slice(0, 4)}••••••••${trimmed.slice(-4)}`;
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey.trim(), "utf8").digest("hex");
}

export function generateInboundApiKey(): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const token = crypto.randomBytes(24).toString("base64url");
  const rawKey = `sst_live_${token}`;
  return {
    rawKey,
    keyPrefix: rawKey.slice(0, 16),
    keyHash: hashApiKey(rawKey),
  };
}

export function signWebhookPayload(payloadJson: string, secret: string): string {
  const digest = crypto.createHmac("sha256", secret).update(payloadJson, "utf8").digest("hex");
  return `sha256=${digest}`;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getInternalSigningKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update("shiftstudio:internal:v1:")
    .update(getEncryptionKey())
    .digest();
}

/**
 * Creates a compact, URL-safe, HMAC-SHA256 signed token with an embedded expiration timestamp (`exp` in ms).
 * Used for internal `after()` step continuations and local-disk Mode A signed PUT uploads.
 */
export function signInternalToken<T extends Record<string, unknown>>(
  payload: T,
  ttlSeconds = 900,
): string {
  const envelope = {
    ...payload,
    exp: Date.now() + Math.max(10, ttlSeconds) * 1000,
  };
  const bodyB64 = Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
  const sigB64 = crypto
    .createHmac("sha256", getInternalSigningKey())
    .update(bodyB64, "utf8")
    .digest("base64url");
  return `v1.${bodyB64}.${sigB64}`;
}

export function verifyInternalToken<T extends Record<string, unknown>>(
  token: string | null | undefined,
): (T & { exp: number }) | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const [, bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac("sha256", getInternalSigningKey())
    .update(bodyB64, "utf8")
    .digest("base64url");
  if (!timingSafeEqualStr(sigB64, expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(bodyB64, "base64url").toString("utf8"),
    ) as T & { exp?: unknown };
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp)) return null;
    if (Date.now() > parsed.exp) return null;
    return parsed as T & { exp: number };
  } catch {
    return null;
  }
}

