import { NextResponse } from "next/server";
import sql from "../utils/sql";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";

const LIVE_ODDS_CACHE_TTL = 15 * 60 * 1000;
let liveOddsCache: { data: any; ts: number } | null = null;

export async function GET() {
  try {
    const now = Date.now();
    if (liveOddsCache && now - liveOddsCache.ts < LIVE_ODDS_CACHE_TTL) {
      return NextResponse.json(liveOddsCache.data, {
        headers: {
          "Cache-Control": "public, s-maxage=900, stale-while-revalidate=1800",
        },
      });
    }

    const rows = await sql`SELECT raw_data FROM live_odds_cache LIMIT 1`;
    
    if (rows.length === 0) {
      return NextResponse.json([]);
    }

    const archiveData = rows[0].raw_data || [];
    liveOddsCache = { data: archiveData, ts: Date.now() };

    // Use proper cache-control for Railway/CDN caching
    return NextResponse.json(archiveData, {
      headers: {
        "Cache-Control": "public, s-maxage=900, stale-while-revalidate=1800",
      },
    });
  } catch (error: any) {
    console.error("Live odds fetch error:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      title: outage ? "Live Odds DB Reconnecting" : "Live Odds Fetch Error",
      message: error?.message || String(error || "Live odds query error"),
      path: "/api/live-odds",
      statusCode: outage ? 503 : 500,
    });
    if (liveOddsCache?.data) {
      return NextResponse.json(liveOddsCache.data, {
        headers: { "Cache-Control": "public, s-maxage=120" },
      });
    }
    return NextResponse.json(
      {
        error: outage
          ? "Live odds feed is temporarily reconnecting. Please retry shortly."
          : "Unable to load live odds right now.",
        code: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
      },
      { status: outage ? 503 : 500 }
    );
  }
}
