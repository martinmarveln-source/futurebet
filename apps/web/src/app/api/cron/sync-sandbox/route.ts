import { NextResponse } from "next/server";
import sql from "../../utils/sql";
import { syncSandboxFromDatabase } from "@/lib/sandboxSync";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { recordCronHeartbeat } from "@/lib/cronHeartbeat";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const authHeader = request.headers.get("Authorization") || request.headers.get("authorization");
  const secret = searchParams.get("secret") || authHeader?.replace(/^Bearer\s+/i, "");

  if (secret !== process.env.CRON_SECRET && authHeader !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { inserted, skipped, scanned } = await syncSandboxFromDatabase(sql);
    await recordCronHeartbeat(
      sql,
      "sync-sandbox",
      `scanned=${scanned}, inserted=${inserted}, skipped=${skipped}`
    );
    return NextResponse.json({
      success: true,
      source: "database(matches_cache)",
      scanned,
      inserted,
      skipped,
      message: `Synced ${inserted} settled database outcomes into sandbox_archive (scanned ${scanned}).`,
    });
  } catch (error: any) {
    console.error("Sync sandbox error:", error);
    void reportIssueToTelegram({
      source: "cron",
      title: isDatabaseOutageError(error)
        ? "Sync Sandbox Cron DB Reconnecting"
        : "Sync Sandbox Cron Failed",
      message: error?.message || String(error || "Unknown error"),
      path: "/api/cron/sync-sandbox",
      statusCode: 500,
      details: error?.stack,
    });
    return NextResponse.json(
      { error: "Failed to sync sandbox archive", details: error?.message },
      { status: 500 }
    );
  }
}
