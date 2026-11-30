import { resolveTelegramAlertConfig, sendTelegramMessage } from "./telegram";

export interface ErrorAlertPayload {
  source: "server" | "client" | "auth" | "cron";
  severity?: "critical" | "warning" | "info";
  title: string;
  message: string;
  path?: string;
  statusCode?: number;
  details?: string;
  dedupKey?: string;
}

const DEDUP_WINDOW_MS = 10 * 60 * 1000; // 10 minutes per distinct error signature
const HOUR_WINDOW_MS = 60 * 60 * 1000;
export const MAX_ALERTS_PER_HOUR = 12; // Hard ceiling per hour for non-critical alerts
export const MAX_CRITICAL_ALERTS_PER_HOUR = 12; // Separate emergency ceiling for critical outage alerts

const sentHistory = new Map<string, { lastSentAt: number; suppressedCount: number }>();
let hourlyNonCriticalTimestamps: number[] = [];
let hourlyCriticalTimestamps: number[] = [];
let lastCapSummaryAt = 0;

export function resetErrorAlertStateForTests() {
  sentHistory.clear();
  hourlyNonCriticalTimestamps = [];
  hourlyCriticalTimestamps = [];
  lastCapSummaryAt = 0;
}

/** Escape HTML entities safely for Telegram HTML parse mode. */
export function escapeTelegramHtml(input: string): string {
  return String(input || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Scrub sensitive credentials, tokens, connection strings, or session secrets from alert text. */
export function sanitizeAlertText(raw: unknown, maxLen = 500): string {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  s = s
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[REDACTED_DB_URL]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b\d{8,12}:[A-Za-z0-9_-]{25,}\b/g, "[REDACTED_BOT_TOKEN]")
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_API_KEY]")
    .replace(/sk_[a-z]+_[0-9A-Za-z]{16,}/gi, "[REDACTED_KEY]")
    .replace(/(password|secret|token|cookie|authorization)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]");
  if (s.length > maxLen) {
    s = `${s.slice(0, maxLen - 3)}...`;
  }
  return s;
}

/** Detect Neon/Postgres outages, quota caps, or transient DB disconnects cleanly. */
export function isDatabaseOutageError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || "").toLowerCase();
  return (
    msg.includes("exceeded the quota") ||
    msg.includes("http status 402") ||
    msg.includes("neondberror") ||
    msg.includes("no database connection string") ||
    msg.includes("econnrefused") ||
    msg.includes("enotfound") ||
    msg.includes("etimedout") ||
    msg.includes("connection terminated") ||
    msg.includes("too many connections") ||
    msg.includes("service unavailable")
  );
}

/** Detect post-deploy dynamic chunk mismatches in client browsers. */
export function isChunkLoadErrorMessage(msg: unknown): boolean {
  const lower = String(msg ?? "").toLowerCase();
  return (
    lower.includes("failed to load chunk") ||
    lower.includes("chunkloaderror") ||
    lower.includes("loading chunk") ||
    lower.includes("importing a module script failed") ||
    lower.includes("failed to fetch dynamically imported module")
  );
}

/**
 * Sends a deduplicated, credential-scrubbed incident notification to the configured
 * Telegram alert channel / admin chat. Safe to call inside catch blocks (never throws).
 */
export async function reportIssueToTelegram(
  payload: ErrorAlertPayload,
  deps?: {
    getConfig?: () => Promise<{ botToken: string; chatId: string }>;
    sendMessage?: typeof sendTelegramMessage;
    nowMs?: number;
  }
): Promise<{ sent: boolean; reason?: string; capSummarySent?: boolean }> {
  try {
    const now = deps?.nowMs ?? Date.now();
    const cleanTitle = sanitizeAlertText(payload.title || "System Issue", 120);
    const cleanMsg = sanitizeAlertText(payload.message || "Unexpected error", 450);
    const cleanPath = sanitizeAlertText(payload.path || "unknown", 140);
    const cleanDetails = sanitizeAlertText(payload.details || "", 700);
    const severity =
      payload.severity || (isDatabaseOutageError(cleanMsg) ? "critical" : "warning");
    const isCritical = severity === "critical";
    const key =
      payload.dedupKey ||
      `${payload.source}|${cleanTitle}|${cleanMsg.slice(0, 80)}|${cleanPath}`;

    // Deduplicate bursts of the same error within DEDUP_WINDOW_MS
    const prev = sentHistory.get(key);
    if (prev && now - prev.lastSentAt < DEDUP_WINDOW_MS) {
      prev.suppressedCount += 1;
      return { sent: false, reason: "deduplicated" };
    }

    // Prune rolling 1-hour windows separately for critical vs non-critical alerts
    hourlyNonCriticalTimestamps = hourlyNonCriticalTimestamps.filter(
      (ts) => now - ts < HOUR_WINDOW_MS
    );
    hourlyCriticalTimestamps = hourlyCriticalTimestamps.filter(
      (ts) => now - ts < HOUR_WINDOW_MS
    );

    if (isCritical && hourlyCriticalTimestamps.length >= MAX_CRITICAL_ALERTS_PER_HOUR) {
      return { sent: false, reason: "rate_limited" };
    }

    const getConfig = deps?.getConfig || resolveTelegramAlertConfig;
    const { botToken, chatId } = await getConfig();
    if (!botToken || !chatId) {
      return { sent: false, reason: "telegram_not_configured" };
    }

    const sender = deps?.sendMessage || sendTelegramMessage;

    // Critical alerts bypass the non-critical hourly cap; non-critical emits 1 cap-hit summary per hour
    if (!isCritical && hourlyNonCriticalTimestamps.length >= MAX_ALERTS_PER_HOUR) {
      let capSummarySent = false;
      if (!lastCapSummaryAt || now - lastCapSummaryAt >= HOUR_WINDOW_MS) {
        const capNotice = [
          `⚠️ <b>FutureBet Non-Critical Alert Cap Reached (${MAX_ALERTS_PER_HOUR}/hr)</b>`,
          `Further warning/info alerts are muted for the rest of this hour window.`,
          `<b>Latest muted alert:</b> ${escapeTelegramHtml(cleanTitle)} (<code>${escapeTelegramHtml(cleanPath)}</code>)`,
          `Critical DB and outage alerts continue to bypass this cap.`,
        ].join("\n");
        const summaryRes = await sender(botToken, chatId, capNotice, "HTML");
        if (summaryRes.ok) {
          lastCapSummaryAt = now;
          capSummarySent = true;
        }
      }
      return {
        sent: false,
        reason: "rate_limited",
        ...(capSummarySent ? { capSummarySent: true } : {}),
      };
    }

    const suppressedNote =
      prev && prev.suppressedCount > 0
        ? `\n<b>Repeat Count (since last alert):</b> ${prev.suppressedCount}`
        : "";
    const icon = severity === "critical" ? "🚨" : severity === "warning" ? "⚠️" : "ℹ️";
    const watTime = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(now));

    const lines = [
      `${icon} <b>FutureBet Incident Alert</b>`,
      `<b>Source:</b> ${escapeTelegramHtml(payload.source.toUpperCase())}${
        payload.statusCode ? ` (HTTP ${payload.statusCode})` : ""
      }`,
      `<b>Issue:</b> ${escapeTelegramHtml(cleanTitle)}`,
      `<b>Route:</b> <code>${escapeTelegramHtml(cleanPath)}</code>`,
      `<b>Message:</b> ${escapeTelegramHtml(cleanMsg)}`,
      cleanDetails ? `<b>Details:</b> <pre>${escapeTelegramHtml(cleanDetails)}</pre>` : "",
      suppressedNote.trim(),
      `<b>Time (WAT):</b> ${escapeTelegramHtml(watTime)}`,
    ].filter(Boolean);

    const result = await sender(botToken, chatId, lines.join("\n"), "HTML");
    if (result.ok) {
      sentHistory.set(key, { lastSentAt: now, suppressedCount: 0 });
      if (isCritical) {
        hourlyCriticalTimestamps.push(now);
      } else {
        hourlyNonCriticalTimestamps.push(now);
      }
      return { sent: true };
    }
    return { sent: false, reason: result.description || "telegram_send_failed" };
  } catch (err: any) {
    return { sent: false, reason: err?.message || "alert_exception" };
  }
}
