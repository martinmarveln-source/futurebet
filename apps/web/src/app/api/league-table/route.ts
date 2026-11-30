// @ts-nocheck
import sql from "@/app/api/utils/sql";
import { auth } from "@/auth";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";

const leagueTableCache = new Map();

async function getCompareAccessSnapshot(userId, email) {
  if (!userId) return null;
  return getUserTierSnapshot(sql, { id: String(userId), email });
}

export async function GET(req) {
  let staleFallbackTable = null;
  try {
    const { searchParams } = new URL(req.url);

    const country = searchParams.get("country") || "";
    const league = searchParams.get("league") || "";
    const isCompareRequest = searchParams.get("compare") === "true";

    // Clean helper for normalization
    const clean = (v) => String(v || "").trim();
    const normalize = (v) => clean(v).toLowerCase().replace(/\s+/g, "-");

    const normCountry = normalize(country);
    const normLeague = normalize(league);

    const LEAGUE_CACHE_TTL = 30 * 60 * 1000; // 30-min server cache to cut DB reads
    const cacheKey = `${normCountry}|${normLeague}`;
    const cachedEntry = leagueTableCache.get(cacheKey);
    if (cachedEntry?.table) {
      staleFallbackTable = cachedEntry.table;
    }

    if (isCompareRequest) {
      const session = await auth();
      const snap = await getCompareAccessSnapshot(session?.user?.id, session?.user?.email);
      if (snap?.isBanned) {
        return createSuspendedResponse();
      }
      const hasAccess = Boolean(snap?.compareAccess);

      if (!session?.user?.id || !hasAccess) {
        return Response.json(
          {
            error: "COMPARE_ACCESS_DENIED",
            message:
              "Team Compare is available on Silver, Premium and Admin plans only.",
          },
          { status: 403 },
        );
      }
    }

    if (cachedEntry && Date.now() - cachedEntry.ts < LEAGUE_CACHE_TTL) {
      return Response.json(
        { success: true, table: cachedEntry.table },
        {
          status: 200,
          headers: {
            "Cache-Control": isCompareRequest
              ? "private, max-age=300"
              : "public, s-maxage=900, stale-while-revalidate=1800",
          },
        },
      );
    }

    const parseMarketRow = (r) => {
      let ms = r.market_stats;
      if (typeof ms === 'string' && ms) {
        try { ms = JSON.parse(ms); } catch (e) {}
      }
      return { ...r, market_stats: ms, winRate: r.win_rate };
    };

    // Push country/league filters to SQL when present instead of pulling all 1,415 rows
    let table = [];
    if (normCountry && normLeague) {
      const rows = await sql`
        SELECT * FROM league_table_cache
        WHERE LOWER(REPLACE(TRIM(country), ' ', '-')) = ${normCountry}
          AND LOWER(REPLACE(TRIM(league), ' ', '-')) = ${normLeague}
      `;
      table = rows.map(parseMarketRow);
    } else if (normLeague) {
      const rows = await sql`
        SELECT * FROM league_table_cache
        WHERE LOWER(REPLACE(TRIM(league), ' ', '-')) = ${normLeague}
      `;
      table = rows.map(parseMarketRow);
    } else {
      const rows = await sql`SELECT * FROM league_table_cache`;
      table = rows.map(parseMarketRow);
    }

    // Sort by points desc, then gd desc
    const sorted = table.sort((a, b) => {
      const ptsA = parseInt(a.pts || 0, 10);
      const ptsB = parseInt(b.pts || 0, 10);
      if (ptsB !== ptsA) return ptsB - ptsA;

      const gdA = parseInt(a.gd || 0, 10);
      const gdB = parseInt(b.gd || 0, 10);
      return gdB - gdA;
    });

    if (leagueTableCache.size >= 80) {
      const firstKey = leagueTableCache.keys().next().value;
      if (firstKey) leagueTableCache.delete(firstKey);
    }
    leagueTableCache.set(cacheKey, { table: sorted, ts: Date.now() });
    void warmTelegramAlertConfig().catch(() => {});

    return Response.json(
      { success: true, table: sorted },
      {
        status: 200,
        headers: {
          "Cache-Control": isCompareRequest
            ? "private, max-age=300"
            : "public, s-maxage=900, stale-while-revalidate=1800",
        },
      },
    );
  } catch (error) {
    console.error("League table error:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      title: outage
        ? "League Table DB Reconnecting"
        : "League Table Endpoint Error",
      message: error?.message || String(error || "Unknown error"),
      path: "/api/league-table",
      statusCode: outage ? 503 : 500,
      details: error?.stack,
    });
    if (staleFallbackTable && Array.isArray(staleFallbackTable) && staleFallbackTable.length > 0) {
      return Response.json(
        { success: true, table: staleFallbackTable, stale: true },
        { status: 200 },
      );
    }
    return Response.json(
      {
        success: false,
        code: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
        error: outage
          ? "League standings are temporarily reconnecting. Please try again shortly."
          : "Failed to fetch table",
      },
      { status: outage ? 503 : 500 },
    );
  }
}
