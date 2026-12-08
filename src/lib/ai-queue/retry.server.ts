import type { AttemptLogEntry } from "./types";

export class ProviderRequestError extends Error {
  readonly statusCode: number | null;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;

  constructor(
    message: string,
    options?: {
      statusCode?: number | null;
      retryable?: boolean;
      retryAfterMs?: number | null;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options?.cause });
    this.name = "ProviderRequestError";
    this.statusCode = options?.statusCode ?? null;
    this.retryable = options?.retryable ?? true;
    this.retryAfterMs = options?.retryAfterMs ?? null;
  }
}

export class RetryExhaustedError extends Error {
  readonly attempts: number;
  readonly statusCode: number | null;
  readonly attemptLogs: AttemptLogEntry[];
  readonly totalDurationMs: number;

  constructor(
    message: string,
    params: {
      attempts: number;
      statusCode: number | null;
      attemptLogs: AttemptLogEntry[];
      totalDurationMs: number;
      cause?: unknown;
    },
  ) {
    super(message, { cause: params.cause });
    this.name = "RetryExhaustedError";
    this.attempts = params.attempts;
    this.statusCode = params.statusCode;
    this.attemptLogs = params.attemptLogs;
    this.totalDurationMs = params.totalDurationMs;
  }
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  jitter?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

export interface RetryResult<T> {
  value: T;
  attempts: number;
  attemptLogs: AttemptLogEntry[];
  totalDurationMs: number;
}

export function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyError(err: unknown): {
  message: string;
  statusCode: number | null;
  retryable: boolean;
  retryAfterMs: number | null;
} {
  if (err instanceof ProviderRequestError) {
    return {
      message: err.message,
      statusCode: err.statusCode,
      retryable: err.retryable,
      retryAfterMs: err.retryAfterMs,
    };
  }
  if (err instanceof Error) {
    const isAbort =
      err.name === "AbortError" ||
      err.name === "TimeoutError" ||
      /timed?\s*out|aborted/i.test(err.message);
    return {
      message: isAbort ? `Request timed out (${err.message})` : err.message,
      statusCode: isAbort ? 408 : null,
      retryable: true,
      retryAfterMs: null,
    };
  }
  return {
    message: String(err),
    statusCode: null,
    retryable: true,
    retryAfterMs: null,
  };
}

export async function withExponentialRetry<T>(
  operation: (signal: AbortSignal, attempt: number) => Promise<T>,
  options?: RetryOptions,
): Promise<RetryResult<T>> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 2);
  const baseDelayMs = options?.baseDelayMs ?? 1500;
  const maxDelayMs = options?.maxDelayMs ?? 8000;
  const timeoutMs = options?.timeoutMs ?? 55000;
  const useJitter = options?.jitter ?? true;
  const sleep = options?.sleep ?? defaultSleep;

  const attemptLogs: AttemptLogEntry[] = [];
  const startedAt = Date.now();
  let lastError: unknown;
  let lastStatus: number | null = null;
  let lastMessage = "Unknown error";

  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    const attemptStart = Date.now();
    const controller = new AbortController();
    const timer =
      timeoutMs > 0
        ? setTimeout(
            () => controller.abort(new Error(`Exceeded attempt timeout of ${timeoutMs}ms`)),
            timeoutMs,
          )
        : null;

    try {
      const value = await operation(controller.signal, attempt);
      if (timer) clearTimeout(timer);
      return {
        value,
        attempts: attempt,
        attemptLogs,
        totalDurationMs: Date.now() - startedAt,
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      const classified = classifyError(err);
      lastError = err;
      lastStatus = classified.statusCode;
      lastMessage = classified.message;

      attemptLogs.push({
        attempt,
        statusCode: classified.statusCode,
        retryable: classified.retryable,
        durationMs: Date.now() - attemptStart,
        error: classified.message,
        timestamp: new Date().toISOString(),
      });

      const hasMore = attempt <= maxRetries;
      if (!classified.retryable || !hasMore) {
        break;
      }

      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const baseWait =
        classified.retryAfterMs !== null
          ? Math.min(maxDelayMs, Math.max(expDelay, classified.retryAfterMs))
          : expDelay;
      const delayMs = useJitter
        ? Math.round(baseWait * (0.8 + Math.random() * 0.4))
        : baseWait;
      await sleep(delayMs);
    }
  }

  throw new RetryExhaustedError(lastMessage, {
    attempts: attemptLogs.length,
    statusCode: lastStatus,
    attemptLogs,
    totalDurationMs: Date.now() - startedAt,
    cause: lastError,
  });
}
