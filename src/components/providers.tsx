"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Toaster } from "sonner";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster
        richColors
        position="bottom-right"
        closeButton
        toastOptions={{
          className:
            "!rounded-2xl !border !border-[#dce4f2]/25 !bg-[#0a1529]/95 !text-[#f4f6fb] !shadow-2xl !backdrop-blur-xl !font-sans !text-xs",
        }}
      />
    </QueryClientProvider>
  );
}
