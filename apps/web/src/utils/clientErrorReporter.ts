"use client";

const reportedClientKeys = new Map<string, number>();
const CLIENT_REPORT_DEDUP_MS = 3 * 60 * 1000;
const CHUNK_RELOAD_KEY = "fb_chunk_reload_ts";

export function isChunkError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "").toLowerCase();
  const name = String((err as any)?.name || "").toLowerCase();
  return (
    name === "chunkloaderror" ||
    msg.includes("failed to load chunk") ||
    msg.includes("loading chunk") ||
    msg.includes("importing a module script failed") ||
    msg.includes("failed to fetch dynamically imported module")
  );
}

export function isServiceOutageError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "").toLowerCase();
  return (
    msg.includes("service_unavailable") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("exceeded the quota") ||
    msg.includes("http status 402") ||
    msg.includes("failed to fetch matches") ||
    msg.includes("failed to fetch user permissions") ||
    msg.includes("failed to fetch archive data") ||
    msg.includes("failed to fetch table") ||
    msg.includes("internal server error") ||
    msg.includes("network error") ||
    msg.includes("failed to fetch")
  );
}

export function getFriendlyErrorCopy(err: unknown): {
  title: string;
  description: string;
  isChunk: boolean;
  isOutage: boolean;
} {
  const isChunk = isChunkError(err);
  const isOutage = isServiceOutageError(err);

  if (isChunk) {
    return {
      title: "Updating App Version",
      description:
        "A newer FutureBet update was just deployed. We're refreshing the page cleanly for you — your betslip remains safe.",
      isChunk: true,
      isOutage: false,
    };
  }

  if (isOutage) {
    return {
      title: "Live Feed Reconnecting",
      description:
        "Our data server is temporarily busy or refreshing live statistics. Our team has been automatically notified — please retry in a moment.",
      isChunk: false,
      isOutage: true,
    };
  }

  return {
    title: "Temporary Display Hiccup",
    description:
      "This section encountered an unexpected display state. Our engineering team has been notified automatically, and your betslip and account remain safe.",
    isChunk: false,
    isOutage: false,
  };
}

/**
 * Automatically reloads once when a post-deploy dynamic chunk fails to load,
 * protected by a 45-second sessionStorage cooldown to avoid reload loops.
 */
export function attemptChunkAutoReload(err: unknown): boolean {
  if (typeof window === "undefined" || !isChunkError(err)) return false;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
    if (Date.now() - last < 45 * 1000) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * Sends a deduplicated client incident report to `/api/report-error` (which alerts Telegram).
 * Safe to call anywhere on the client; never throws or blocks UI.
 */
export function reportClientIssue(params: {
  title: string;
  message: string;
  details?: string;
  statusCode?: number;
}) {
  if (typeof window === "undefined") return;
  try {
    const key = `${params.title}|${String(params.message || "").slice(0, 60)}`;
    const now = Date.now();
    const prev = reportedClientKeys.get(key) || 0;
    if (now - prev < CLIENT_REPORT_DEDUP_MS) return;
    reportedClientKeys.set(key, now);

    fetch("/api/report-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        title: params.title,
        message: params.message,
        path: window.location?.pathname || "/",
        statusCode: params.statusCode,
        details: params.details || "",
      }),
    }).catch(() => {});
  } catch {
    // ignore client reporting failures
  }
}
