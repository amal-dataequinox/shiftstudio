import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  checkDeqxWorkspace,
  listNewDeqxTickets,
} from "@/lib/ai-queue/deqx.server";
import { testGeminiConnection } from "@/lib/ai-queue/gemini.server";
import { testOpenAiConnection } from "@/lib/ai-queue/openai.server";
import { testShiftNStyleConnection } from "@/lib/ai-queue/storefront-sync.server";
import { getResolvedStudioRuntime } from "@/lib/settings.server";
import { jsonError, requireAdmin } from "@/lib/supabase/auth";
import { dispatchOutboundWebhook } from "@/lib/webhooks.server";

export const dynamic = "force-dynamic";

const TestSchema = z.object({
  target: z.enum(["gemini", "openai", "deqx", "s3", "webhook", "shiftnstyle"]),
  urlOverride: z.string().trim().max(500).optional(),
});

export async function POST(request: Request) {
  try {
    await requireAdmin(request);
    const { target, urlOverride } = TestSchema.parse(await request.json());
    const runtime = await getResolvedStudioRuntime();

    if (target === "gemini") {
      if (!runtime.secrets.geminiApiKey) {
        return NextResponse.json({
          ok: false,
          message: "GEMINI_API_KEY is not configured yet. Save a key first.",
        });
      }
      const res = await testGeminiConnection(
        runtime.secrets.geminiApiKey,
        runtime.config.geminiValidatorModel,
      );
      return NextResponse.json(res);
    }

    if (target === "openai") {
      if (!runtime.secrets.openaiApiKey) {
        return NextResponse.json({
          ok: false,
          message: "OPENAI_API_KEY is not configured yet. Save a key first.",
        });
      }
      const res = await testOpenAiConnection(
        runtime.secrets.openaiApiKey,
        runtime.config.openaiImageModelPro,
      );
      return NextResponse.json(res);
    }

    if (target === "deqx") {
      const check = await checkDeqxWorkspace(runtime);
      if (!check.configured || check.error) {
        return NextResponse.json({
          ok: false,
          message: check.error || "DEQX credentials not configured.",
          tokenExpiryWarning: check.tokenExpiryWarning,
        });
      }
      let newCount: number | null = null;
      let ticketsError: string | null = null;
      try {
        const list = await listNewDeqxTickets({ page: 1, size: 50, runtime });
        newCount = list.items.length;
      } catch (err) {
        ticketsError = err instanceof Error ? err.message : String(err);
      }
      if (ticketsError) {
        return NextResponse.json({
          ok: false,
          message: `Workspace "${check.workspaceName || check.workspaceId}" reachable, but /tickets failed — ${ticketsError}`,
          workspaceId: check.workspaceId,
          workspaceName: check.workspaceName,
          newCount: null,
          tokenExpiryWarning: check.tokenExpiryWarning,
        });
      }
      return NextResponse.json({
        ok: true,
        message: `Connected to DEQX workspace "${check.workspaceName || check.workspaceId}" — ${newCount ?? 0} status="new" ticket(s) visible.`,
        workspaceId: check.workspaceId,
        workspaceName: check.workspaceName,
        newCount,
        tokenExpiryWarning: check.tokenExpiryWarning,
      });
    }

    if (target === "s3") {
      if (
        !runtime.config.s3Bucket ||
        !runtime.config.s3Region ||
        !runtime.secrets.s3AccessKeyId ||
        !runtime.secrets.s3SecretAccessKey
      ) {
        return NextResponse.json({
          ok: false,
          message:
            "Missing S3 bucket, region, access key, or secret key. Currently falling back to local/Supabase storage.",
        });
      }
      try {
        const client = new S3Client({
          region: runtime.config.s3Region,
          credentials: {
            accessKeyId: runtime.secrets.s3AccessKeyId,
            secretAccessKey: runtime.secrets.s3SecretAccessKey,
          },
          ...(runtime.config.s3Endpoint
            ? { endpoint: runtime.config.s3Endpoint, forcePathStyle: true }
            : {}),
        });
        await client.send(new HeadBucketCommand({ Bucket: runtime.config.s3Bucket }));
        return NextResponse.json({
          ok: true,
          message: `S3 bucket "${runtime.config.s3Bucket}" (${runtime.config.s3Region}) is reachable.`,
        });
      } catch (err) {
        return NextResponse.json({
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (target === "shiftnstyle") {
      const res = await testShiftNStyleConnection(runtime);
      return NextResponse.json(res);
    }

    // Outbound webhook test ping
    const delivery = await dispatchOutboundWebhook({
      event: "webhook.test",
      forceSend: true,
      urlOverride: urlOverride || undefined,
      payload: {
        message: "Hello from ShiftStudio webhook test ping.",
        storeName: runtime.config.storeName,
      },
    });
    return NextResponse.json({
      ok: Boolean(delivery?.ok),
      message: delivery?.ok
        ? `Webhook delivered (HTTP ${delivery.httpStatus}, ${delivery.durationMs}ms).`
        : `Webhook failed: ${delivery?.error ?? "unknown error"}`,
      delivery,
    });
  } catch (err) {
    return jsonError(err);
  }
}
