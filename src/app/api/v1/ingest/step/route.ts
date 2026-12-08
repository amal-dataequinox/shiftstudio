import { after, NextResponse } from "next/server";
import {
  INTERNAL_STEP_HEADER,
  executeIngestStep,
  resolveInternalCallbackCandidates,
  triggerSignedStepCallback,
  verifyIngestStepToken,
} from "@/lib/ai-queue/dispatcher.server";
import { IngestStepBodySchema } from "@/lib/ai-queue/types";
import { jsonError } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

function getRequestOrigin(request: Request): string {
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (() => {
      try {
        return new URL(request.url).protocol.replace(":", "");
      } catch {
        return "http";
      }
    })();
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim() ||
    (() => {
      try {
        return new URL(request.url).host;
      } catch {
        return "localhost:3000";
      }
    })();
  return `${proto}://${host}`;
}

/**
 * Internal bounded pipeline step executor for serverless / Vercel `after()` chaining.
 * Protected strictly by a short-lived HMAC-SHA256 `X-ShiftStudio-Internal-Token` header.
 *
 * Returns `202 Accepted` immediately after validating the HMAC signature so the caller's
 * `after()` handoff completes in ~100ms instead of blocking for the full Gemini runtime.
 * Each stage (`shot0_and_draft` -> `shot1` -> `finalize`) gets its own fresh `maxDuration`.
 * Pass `?sync=true` to await step execution synchronously (useful for manual diagnostics).
 */
export async function POST(request: Request) {
  try {
    const token = request.headers.get(INTERNAL_STEP_HEADER);
    const claims = verifyIngestStepToken(token);
    if (!claims) {
      return NextResponse.json(
        { error: "Unauthorized: Invalid or expired internal step token." },
        { status: 401 },
      );
    }

    const body = await request.json();
    const input = IngestStepBodySchema.parse(body);

    if (
      claims.ticketId !== input.ticketId ||
      claims.step !== input.step ||
      claims.runNonce !== input.runNonce
    ) {
      return NextResponse.json(
        { error: "Forbidden: Internal step token claims do not match payload." },
        { status: 403 },
      );
    }

    const candidates = resolveInternalCallbackCandidates(getRequestOrigin(request));
    const [primaryOrigin, ...fallbackOrigins] = candidates;

    const runAndChain = async () => {
      const result = await executeIngestStep({
        ticketId: input.ticketId,
        step: input.step,
        runNonce: input.runNonce,
      });

      if (result.status === "executed" && result.nextStep) {
        await triggerSignedStepCallback({
          origin: primaryOrigin,
          fallbackOrigins,
          ticketId: input.ticketId,
          step: result.nextStep,
          runNonce: input.runNonce,
        });
      }
      return result;
    };

    const syncMode = (() => {
      try {
        return new URL(request.url).searchParams.get("sync") === "true";
      } catch {
        return false;
      }
    })();

    if (syncMode) {
      const result = await runAndChain();
      return NextResponse.json({
        ok: true,
        accepted: true,
        ticketId: input.ticketId,
        step: input.step,
        status: result.status,
        reason: result.reason ?? null,
        nextStep: result.nextStep,
        recordStatus: result.record?.status ?? null,
      });
    }

    after(async () => {
      try {
        await runAndChain();
      } catch (bgErr) {
        console.error(
          `[ShiftStudio Ingest] Uncaught after() error on step=${input.step} ticket=${input.ticketId}:`,
          bgErr instanceof Error ? bgErr.message : String(bgErr),
        );
      }
    });

    return NextResponse.json(
      {
        ok: true,
        accepted: true,
        ticketId: input.ticketId,
        step: input.step,
      },
      { status: 202 },
    );
  } catch (err) {
    return jsonError(err);
  }
}
