import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "@/components/providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "ShiftStudio — AI Catalog & Admin Console",
  description:
    "Standalone AI product photography automation, review queue, twice-daily DEQX batch scheduler, and API key console for StepNStyle.",
  robots: { index: false, follow: false },
};

const THEME_INIT_SCRIPT = `(function(){try{var s=window.localStorage.getItem("shiftstudio-theme");if(s==="light"){document.documentElement.classList.remove("dark");}else{document.documentElement.classList.add("dark");}}catch(e){document.documentElement.classList.add("dark");}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen aurora-canvas text-foreground font-sans antialiased selection:bg-[#0b1933]/15 dark:selection:bg-[#f1f4f9]/25 selection:text-foreground">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
