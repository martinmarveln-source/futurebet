import { NextResponse } from "next/server";
import sql from "../../../utils/sql";
import { auth } from "@/auth";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";

const LEAGUE_STATS_CACHE_TTL = 15 * 60 * 1000;
const leagueStatsCache = new Map<string, { overview: any; last_updated: any; ts: number }>();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ leagueId: string }> }
) {
  try {
    const sessionResponse = await auth();
    const tierSnap = sessionResponse?.user
      ? await getUserTierSnapshot(sql, {
          id: sessionResponse.user.id,
          email: sessionResponse.user.email,
        })
      : null;
    if (tierSnap?.isBanned) {
      return createSuspendedResponse();
    }
    const isPremium = Boolean(tierSnap?.isPremium);

    const { leagueId } = await params;
    const { searchParams } = new URL(request.url);
    const season = searchParams.get('season') || '2026/27';
    const decodedLeagueId = decodeURIComponent(leagueId);
    const cacheKey = `${decodedLeagueId.toLowerCase().trim()}|${season}`;
    const cached = leagueStatsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < LEAGUE_STATS_CACHE_TTL) {
      return NextResponse.json(
        {
          success: true,
          isPremium,
          league: decodedLeagueId,
          season,
          last_updated: cached.last_updated,
          overview: cached.overview,
        },
        { headers: { "Cache-Control": "private, max-age=300" } }
      );
    }

    // Project only the 8 market_stats keys needed instead of transferring full JSONB
    const teamRows = await sql`
      SELECT
        gp,
        gs,
        gc,
        updated_at,
        market_stats->>'BTTS_ALL' AS btts_all,
        market_stats->>'O15_ALL' AS o15_all,
        market_stats->>'O25_ALL' AS o25_all,
        market_stats->>'O35_ALL' AS o35_all,
        market_stats->>'CS_ALL' AS cs_all,
        market_stats->>'FTS_ALL' AS fts_all,
        market_stats->>'Home_Win' AS home_win,
        market_stats->>'XG_ALL' AS xg_all
      FROM league_table_cache
      WHERE REPLACE(LOWER(league), ' ', '-') = REPLACE(LOWER(${decodedLeagueId}), ' ', '-')
        AND market_stats IS NOT NULL
    `;

    if (!teamRows || teamRows.length === 0) {
      return NextResponse.json({
        success: true,
        isPremium,
        league: decodedLeagueId,
        season,
        last_updated: teamRows[0]?.updated_at || null,
      overview: {
          matches_played: 0, goals_per_game: "0.00",
          btts_percent: "0.0", over_15_percent: "0.0",
          over_25_percent: "0.0", over_35_percent: "0.0",
          clean_sheet_percent: "0.0", fts_percent: "0.0",
          home_win_percent: "0.0", avg_xg: "0.00"
        }
      });
    }

    // Safe percent parser: handles "65", "0.65", "65%" → always returns 0-100
    const parsePct = (v: any): number | null => {
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const n = parseFloat(String(v).replace(/%/g, "").trim());
      if (!isFinite(n)) return null;
      // If stored as decimal fraction (0.0–1.0), multiply by 100
      return n > 0 && n <= 1.0 ? n * 100 : n;
    };

    const parseNum = (v: any): number | null => {
      const n = parseFloat(String(v ?? ""));
      return isFinite(n) ? n : null;
    };

    let totalGp = 0, totalGs = 0, totalGc = 0;
    const bttsVals: number[] = [];
    const o15Vals: number[]  = [];
    const o25Vals: number[]  = [];
    const o35Vals: number[]  = [];
    const csVals: number[]   = [];
    const ftsVals: number[]  = [];
    const hwVals: number[]   = [];
    const xgVals: number[]   = [];

    for (const row of teamRows) {
      totalGp += parseInt(String(row.gp || "0"), 10) || 0;
      totalGs += parseInt(String(row.gs || "0"), 10) || 0;
      totalGc += parseInt(String(row.gc || "0"), 10) || 0;

      const push = (arr: number[], val: number | null) => { if (val !== null) arr.push(val); };
      push(bttsVals, parsePct(row.btts_all));
      push(o15Vals,  parsePct(row.o15_all));
      push(o25Vals,  parsePct(row.o25_all));
      push(o35Vals,  parsePct(row.o35_all));
      push(csVals,   parsePct(row.cs_all));
      push(ftsVals,  parsePct(row.fts_all));
      push(hwVals,   parsePct(row.home_win));
      push(xgVals,   parseNum(row.xg_all));
    }

    const avg = (arr: number[]) =>
      arr.length > 0 ? (arr.reduce((a, b) => a + b, 0) / arr.length) : 0;

    // Estimate goals/game from totals (each team record includes home + away = league matches)
    // total GP across teams = sum of each team's games played (each match counted twice)
    const matchesPlayed = totalGp > 0 ? Math.round(totalGp / 2) : 0;
    const goalsPerGame  = matchesPlayed > 0 ? ((totalGs + totalGc) / 2 / matchesPlayed) : 0;

    void warmTelegramAlertConfig().catch(() => {});

    const overview = {
      matches_played: matchesPlayed,
      goals_per_game: goalsPerGame.toFixed(2),
      btts_percent: avg(bttsVals).toFixed(1),
      over_15_percent: avg(o15Vals).toFixed(1),
      over_25_percent: avg(o25Vals).toFixed(1),
      over_35_percent: avg(o35Vals).toFixed(1),
      clean_sheet_percent: avg(csVals).toFixed(1),
      fts_percent: avg(ftsVals).toFixed(1),
      home_win_percent: avg(hwVals).toFixed(1),
      avg_xg: avg(xgVals).toFixed(2),
    };

    if (leagueStatsCache.size >= 150) {
      const firstKey = leagueStatsCache.keys().next().value;
      if (firstKey) leagueStatsCache.delete(firstKey);
    }
    leagueStatsCache.set(cacheKey, {
      overview,
      last_updated: teamRows[0]?.updated_at || null,
      ts: Date.now(),
    });

    return NextResponse.json(
      {
        success: true,
        isPremium,
        league: decodedLeagueId,
        season,
        last_updated: teamRows[0]?.updated_at || null,
        overview,
      },
      { headers: { "Cache-Control": "private, max-age=300" } }
    );

  } catch (error: any) {
    console.error("League stats error:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      title: outage ? "League Stats DB Reconnecting" : "League Stats Endpoint Error",
      message: error?.message || String(error || "Unknown error"),
      path: "/api/stats/league",
      statusCode: outage ? 503 : 500,
      details: error?.stack,
    });
    return NextResponse.json(
      {
        success: false,
        code: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
        error: outage
          ? "League statistics are temporarily reconnecting. Please try again shortly."
          : "Failed to fetch league stats.",
      },
      { status: outage ? 503 : 500 }
    );
  }
}
