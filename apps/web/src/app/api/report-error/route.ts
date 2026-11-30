import { NextResponse } from "next/server";
import {
  isChunkLoadErrorMessage,
  isDatabaseOutageError,
  reportIssueToTelegram,
  sanitizeAlertText,
} from "@/lib/errorAlert";

export const dynamic = "force-dynamic";

const CLIENT_RATE_WINDOW_MS = 60 * 1000;
const MAX_REPORTS_PER_MIN = 15;
let recentReports: number[] = [];

export async function POST(request: Request) {
  try {
    const now = Date.now();
    recentReports = recentReports.filter((t) => now - t < CLIENT_RATE_WINDOW_MS);
    if (recentReports.length >= MAX_REPORTS_PER_MIN) {
      return NextResponse.json({ ok: true, throttled: true });
    }

    // Reject obvious cross-site abuse when Origin header disagrees with Host
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    if (origin && host) {
      try {
        const oHost = new URL(origin).host;
        if (oHost && oHost !== host) {
          return NextResponse.json({ ok: false }, { status: 403 });
        }
      } catch {
        // ignore unparseable origin
      }
    }

    const body = await request.json().catch(() => ({}));
    const rawMsg = sanitizeAlertText(body?.message || "Client error", 450);
    const rawPath = sanitizeAlertText(body?.path || "/", 120);
    const rawTitle = sanitizeAlertText(body?.title || "Frontend Error", 120);
    const rawDetails = sanitizeAlertText(body?.details || "", 600);
    const statusCode = Number.isFinite(Number(body?.statusCode)) ? Number(body.statusCode) : undefined;

    if (!rawMsg) {
      return NextResponse.json({ ok: false }, { status: 400 });
    }

    recentReports.push(now);

    const severity = isDatabaseOutageError(rawMsg)
      ? "critical"
      : isChunkLoadErrorMessage(rawMsg)
      ? "info"
      : "warning";

    const res = await reportIssueToTelegram({
      source: "client",
      severity,
      title: rawTitle,
      message: rawMsg,
      path: rawPath,
      statusCode,
      details: rawDetails,
      dedupKey: `client|${rawTitle}|${rawMsg.slice(0, 60)}`,
    });

    return NextResponse.json({ ok: true, notified: res.sent });
  } catch {
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}
