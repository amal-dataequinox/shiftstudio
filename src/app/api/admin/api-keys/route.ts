import { NextResponse } from "next/server";
import { z } from "zod";
import {
  API_KEY_SCOPES,
  createInboundApiKey,
  listInboundApiKeys,
} from "@/lib/settings.server";
import { jsonError, requireAdmin } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

const CreateKeySchema = z.object({
  name: z.string().trim().min(2, "Provide a label").max(80),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).optional(),
});

export async function GET(request: Request) {
  try {
    await requireAdmin(request);
    const data = await listInboundApiKeys();
    return NextResponse.json(data);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAdmin(request);
    const input = CreateKeySchema.parse(await request.json());
    const created = await createInboundApiKey({
      name: input.name,
      scopes: input.scopes,
      createdBy: auth.userId,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
