import { Suspense } from "react";
import { AiQueueClient } from "@/components/admin/ai-queue/AiQueueClient";

export const dynamic = "force-dynamic";

export default function AiQueuePage() {
  return (
    <Suspense
      fallback={
        <div className="py-16 text-center text-sm text-muted-foreground">
          Loading AI Product Queue…
        </div>
      }
    >
      <AiQueueClient />
    </Suspense>
  );
}
