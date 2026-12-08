import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  MAX_IMAGE_BYTES,
  detectImageMimeFromBytes,
  formatUnsupportedImageMessage,
} from "@/lib/ai-queue/image-inspect.server";
import { saveMediaBytes } from "@/lib/storage/media";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    await requireStaff(request);
    const formData = await request.formData();
    const rawFiles = formData.getAll("files");
    const singleFile = formData.get("file");
    const files = [
      ...rawFiles,
      ...(singleFile ? [singleFile] : []),
    ].filter((f): f is File => f instanceof File);

    if (files.length === 0) {
      return NextResponse.json(
        { error: "Provide at least 1 image file (JPEG, PNG, or WebP)." },
        { status: 400 },
      );
    }
    if (files.length > 4) {
      return NextResponse.json(
        { error: "Maximum 4 product images per upload." },
        { status: 400 },
      );
    }

    const groupId = `batch-${crypto.randomBytes(4).toString("hex")}`;
    const uploaded: Array<{
      url: string;
      storedRef: string;
      backend: string;
      mimeType: string;
      bytes: number;
      fileName: string;
    }> = [];

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (file.size === 0) {
        return NextResponse.json(
          { error: `File "${file.name}" is empty.` },
          { status: 400 },
        );
      }
      if (file.size > MAX_IMAGE_BYTES) {
        return NextResponse.json(
          { error: `File "${file.name}" exceeds 20 MB limit.` },
          { status: 413 },
        );
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mimeType = detectImageMimeFromBytes(bytes);
      if (!mimeType) {
        return NextResponse.json(
          { error: formatUnsupportedImageMessage(bytes, file.name, file.type) },
          { status: 415 },
        );
      }
      const saved = await saveMediaBytes({
        folder: "uploads",
        groupId,
        slotLabel: `raw${i + 1}`,
        bytes,
        mimeType,
      });
      uploaded.push({
        url: saved.fetchableUrl,
        storedRef: saved.storedRef,
        backend: saved.backend,
        mimeType,
        bytes: bytes.byteLength,
        fileName: file.name,
      });
    }

    return NextResponse.json({ uploaded });
  } catch (err) {
    return jsonError(err);
  }
}
