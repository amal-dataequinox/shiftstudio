export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startInternalBatchScheduler }, { startInternalIngestSweeper }] =
      await Promise.all([
        import("@/lib/ai-queue/batch.server"),
        import("@/lib/ai-queue/dispatcher.server"),
      ]);
    startInternalIngestSweeper();
    startInternalBatchScheduler();
  }
}
