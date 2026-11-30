"use client";

import FriendlyErrorView from "@/components/FriendlyErrorView";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="antialiased bg-slate-50 dark:bg-[#030712]">
        <FriendlyErrorView error={error} onRetry={reset} fullScreen={true} />
      </body>
    </html>
  );
}
