import { after, NextResponse } from "next/server";
import {
  INTERNAL_STEP_HEADER,
  executeIngestStep,
  resolveInternalCallbackOrigin,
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
 * Runs ONE stage (`shot0_and_draft` -> `shot1` -> `finalize`) and chains the next via `after()`.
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

    const result = await executeIngestStep({
      ticketId: input.ticketId,
      step: input.step,
      runNonce: input.runNonce,
    });

    if (result.status === "executed" && result.nextStep) {
      const origin = resolveInternalCallbackOrigin(getRequestOrigin(request));
      const nextStep = result.nextStep;
      after(async () => {
        await triggerSignedStepCallback({
          origin,
          ticketId: input.ticketId,
          step: nextStep,
          runNonce: input.runNonce,
        });
      });
    }

    return NextResponse.json({
      ok: true,
      ticketId: input.ticketId,
      step: input.step,
      status: result.status,
      reason: result.reason ?? null,
      nextStep: result.nextStep,
      recordStatus: result.record?.status ?? null,
    });
  } catch (err) {
    return jsonError(err);
  }
}
