import { NextResponse } from "next/server";
import { initManualJobStep } from "@/lib/ai-queue/steps.server";
import { listPendingProducts, loadCatalogRefs } from "@/lib/ai-queue/store.server";
import {
  CreateManualJobInputSchema,
  ListPendingInputSchema,
} from "@/lib/ai-queue/types";
import { jsonError, requireStaff } from "@/lib/supabase/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireStaff(request);
    const { searchParams } = new URL(request.url);
    const parsed = ListPendingInputSchema.parse({
      status: searchParams.get("status") ?? "ALL",
      source: searchParams.get("source") ?? "ALL",
      q: searchParams.get("q") || undefined,
      limit: searchParams.get("limit") ? Number(searchParams.get("limit")) : 60,
      offset: searchParams.get("offset") ? Number(searchParams.get("offset")) : 0,
    });

    const [listing, refs] = await Promise.all([
      listPendingProducts(parsed),
      loadCatalogRefs(),
    ]);

    return NextResponse.json({
      ...listing,
      categories: refs.categories,
      collections: refs.collections,
    });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(request: Request) {
  try {
    await requireStaff(request);
    const body = await request.json();
    const input = CreateManualJobInputSchema.parse(body);
    const res = await initManualJobStep({
      ticketId: input.ticketId,
      title: input.title,
      productCategory: input.productCategory,
      description: input.description,
      rawImageUrls: input.rawImageUrls,
      garmentAttributes: input.garmentAttributes,
      price: input.price,
      quantity: input.quantity,
      sceneStyle: input.sceneStyle,
      secondShotMode: input.secondShotMode,
      customInstructions: input.customInstructions,
      sourceType: input.sourceType,
    });
    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
