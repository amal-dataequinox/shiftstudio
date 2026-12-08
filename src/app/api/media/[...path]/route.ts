import fs from "node:fs/promises";
import { NextResponse } from "next/server";
import {
  detectImageMimeFromBytes,
  resolveSafeLocalMediaPath,
} from "@/lib/ai-queue/image-inspect.server";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    const { path: segments } = await context.params;
    if (!Array.isArray(segments) || segments.length === 0) {
      return new NextResponse("Not found", { status: 404 });
    }
    if (segments.some((s) => !s || s === "." || s === ".." || s.includes("\\"))) {
      return new NextResponse("Forbidden", { status: 403 });
    }
    const rel = segments.join("/");
    const filePath = resolveSafeLocalMediaPath(rel);
    const buf = await fs.readFile(filePath);
    const bytes = new Uint8Array(buf);
    const mime = detectImageMimeFromBytes(bytes) ?? "application/octet-stream";
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": mime,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
