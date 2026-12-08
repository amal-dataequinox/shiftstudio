import fs from "node:fs/promises";
import path from "node:path";

const writeQueues = new Map<string, Promise<unknown>>();

export function getLocalDataDir(): string {
  return path.join(process.cwd(), ".data");
}

export function getLocalFilePath(filename: string): string {
  return path.join(getLocalDataDir(), filename);
}

/**
 * Serializes mutations per filename so concurrent Next.js API calls never clobber JSON writes.
 */
export function enqueueFileOp<T>(filename: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(filename) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  writeQueues.set(filename, next.catch(() => undefined));
  return next;
}

export async function readLocalJson<T>(filename: string, fallback: () => T): Promise<T> {
  const filePath = getLocalFilePath(filename);
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch (err: any) {
    if (err?.code === "ENOENT") {
      return fallback();
    }
    console.warn(`[ShiftStudio local-db] Failed parsing ${filename}, using fallback:`, err);
    return fallback();
  }
}

export async function writeLocalJson<T>(filename: string, data: T): Promise<void> {
  const dir = getLocalDataDir();
  const filePath = path.join(dir, filename);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(tmpPath, filePath);
}

export async function mutateLocalJson<T, R>(
  filename: string,
  fallback: () => T,
  mutator: (current: T) => Promise<{ next: T; result: R }> | { next: T; result: R },
): Promise<R> {
  return enqueueFileOp(filename, async () => {
    const current = await readLocalJson(filename, fallback);
    const { next, result } = await mutator(current);
    await writeLocalJson(filename, next);
    return result;
  });
}
