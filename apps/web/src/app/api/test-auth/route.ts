import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await auth();
    return NextResponse.json({ session });
  } catch (err: any) {
    const rawMsg = err?.message || String(err || "Session check failed");
    const outage =
      isDatabaseOutageError(err) ||
      rawMsg.toLowerCase().includes("failed to get session");

    void reportIssueToTelegram({
      source: "auth",
      severity: outage ? "critical" : "warning",
      title: outage ? "Session Check DB Reconnecting" : "Session Check Error",
      message: rawMsg,
      path: "/api/test-auth",
      statusCode: outage ? 503 : 500,
    });

    return NextResponse.json(
      {
        session: null,
        code: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
        error: outage
          ? "Session service is temporarily reconnecting. Please try again shortly."
          : "Unable to verify session right now.",
      },
      { status: outage ? 503 : 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
