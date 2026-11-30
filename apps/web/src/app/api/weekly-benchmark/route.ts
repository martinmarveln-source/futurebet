import { NextResponse } from "next/server";
import sql from "@/app/api/utils/sql";
import { getWeeklyBenchmark } from "@/lib/weeklyBenchmark";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const benchmark = await getWeeklyBenchmark(sql);
    void warmTelegramAlertConfig().catch(() => {});

    return NextResponse.json(
      {
        success: true,
        ...benchmark,
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=900, stale-while-revalidate=1800",
        },
      }
    );
  } catch (error: any) {
    console.error("Weekly benchmark endpoint error:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      severity: outage ? "critical" : "warning",
      title: outage ? "Weekly Benchmark DB Reconnecting" : "Weekly Benchmark Error",
      message: error?.message || String(error || "Unknown benchmark error"),
      path: "/api/weekly-benchmark",
      statusCode: outage ? 503 : 500,
    });

    return NextResponse.json(
      {
        success: false,
        winRate: 0,
        total: 0,
        won: 0,
        lost: 0,
        roiPct: 0,
        peakEdgePct: 0,
        upcomingPicks: 0,
        upcomingVipPicks: 0,
        upcomingSlateMatches: 0,
        topModelHit: null,
        error: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
      },
      {
        status: outage ? 503 : 500,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  }
}
