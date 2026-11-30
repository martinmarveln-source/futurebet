"use client";

import FriendlyErrorView from "@/components/FriendlyErrorView";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <FriendlyErrorView error={error} onRetry={reset} fullScreen={true} />;
}
