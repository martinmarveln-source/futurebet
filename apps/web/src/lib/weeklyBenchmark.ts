import { evaluateMarketOutcome } from "@/lib/settlement";

export interface TopModelHit {
  match: string;
  prediction: string;
  odds: number;
  ftScore: string;
}

export interface WeeklyBenchmarkData {
  source: "vip_picks" | "sandbox_archive" | "empty";
  winRate: number;
  total: number;
  won: number;
  lost: number;
  roiPct: number;
  peakEdgePct: number;
  upcomingPicks: number;
  upcomingVipPicks: number;
  upcomingSlateMatches: number;
  topModelHit: TopModelHit | null;
  evaluatedWindowDays: number;
  updatedAt: string;
}

export interface StatsCoverageCounts {
  countries: number;
  leagues: number;
  teams: number;
}

const BENCHMARK_CACHE_TTL = 30 * 60 * 1000; // 30 minutes to minimize Neon egress
const COVERAGE_CACHE_TTL = 30 * 60 * 1000;

let benchmarkCache: {
  data: WeeklyBenchmarkData | null;
  ts: number;
  inflight: Promise<WeeklyBenchmarkData> | null;
} = { data: null, ts: 0, inflight: null };

let coverageCache: {
  data: StatsCoverageCounts | null;
  ts: number;
} = { data: null, ts: 0 };

export function resetWeeklyBenchmarkCacheForTests() {
  benchmarkCache = { data: null, ts: 0, inflight: null };
  coverageCache = { data: null, ts: 0 };
}

/**
 * Computes benchmark win rate, 1-unit flat ROI, peak +EV edge, and top winning pick
 * strictly from settled/upcoming DB records (never hardcoded numbers).
 */
export function computeWeeklyBenchmarkFromRows(params: {
  vipSettledRows: Array<{
    match?: string | null;
    home_team?: string | null;
    away_team?: string | null;
    market?: string | null;
    selection?: string | null;
    odds?: number | string | null;
    ft_score?: string | null;
  }>;
  sandboxSettledRows?: Array<{
    ft_result?: string | null;
    odds?: number | string | null;
  }>;
  upcomingVipRows?: Array<{
    odds?: number | string | null;
    chance_percent?: number | string | null;
  }>;
  upcomingSlateMatchesCount?: number;
}): WeeklyBenchmarkData {
  const {
    vipSettledRows = [],
    sandboxSettledRows = [],
    upcomingVipRows = [],
    upcomingSlateMatchesCount = 0,
  } = params;

  let won = 0;
  let lost = 0;
  let stakedUnits = 0;
  let returnUnits = 0;
  let topModelHit: TopModelHit | null = null;
  let source: WeeklyBenchmarkData["source"] = "empty";

  for (const row of vipSettledRows) {
    const market = String(row.market || "");
    const selection = String(row.selection || "");
    const ftScore = String(row.ft_score || "");
    if (!ftScore) continue;

    const outcome = evaluateMarketOutcome(market, selection, ftScore);
    const oddsNum = Number(row.odds);
    const hasOdds = Number.isFinite(oddsNum) && oddsNum > 1.01;

    if (outcome === "won") {
      won++;
      if (hasOdds) {
        stakedUnits += 1;
        returnUnits += oddsNum;
        if (!topModelHit || oddsNum > topModelHit.odds) {
          topModelHit = {
            match:
              row.match ||
              (row.home_team && row.away_team
                ? `${row.home_team} vs ${row.away_team}`
                : "VIP Match"),
            prediction: `${market} - ${selection}`,
            odds: oddsNum,
            ftScore,
          };
        }
      }
    } else if (outcome === "lost") {
      lost++;
      if (hasOdds) {
        stakedUnits += 1;
      }
    }
  }

  if (won + lost > 0) {
    source = "vip_picks";
  } else if (sandboxSettledRows.length > 0) {
    for (const sb of sandboxSettledRows) {
      const r = String(sb.ft_result || "").toUpperCase();
      if (r === "W") won++;
      else if (r === "L") lost++;
    }
    if (won + lost > 0) {
      source = "sandbox_archive";
    }
  }

  const total = won + lost;
  const winRate = total > 0 ? Math.round((won / total) * 100) : 0;
  const roiPct =
    stakedUnits > 0
      ? Number((((returnUnits - stakedUnits) / stakedUnits) * 100).toFixed(1))
      : 0;

  let peakEdgePct = 0;
  for (const up of upcomingVipRows) {
    const probRaw = Number(up.chance_percent);
    const oddsNum = Number(up.odds);
    if (!Number.isFinite(probRaw) || !Number.isFinite(oddsNum) || oddsNum <= 1.01) {
      continue;
    }
    const prob = probRaw <= 1 ? probRaw : probRaw / 100;
    const edgePct = Number(((prob * oddsNum - 1) * 100).toFixed(1));
    if (edgePct > peakEdgePct && edgePct <= 250) {
      peakEdgePct = edgePct;
    }
  }

  const upcomingVipPicks = upcomingVipRows.length;
  const upcomingSlateMatches = Math.max(0, Number(upcomingSlateMatchesCount) || 0);
  const upcomingPicks =
    upcomingVipPicks > 0 ? upcomingVipPicks : upcomingSlateMatches;

  return {
    source,
    winRate,
    total,
    won,
    lost,
    roiPct,
    peakEdgePct,
    upcomingPicks,
    upcomingVipPicks,
    upcomingSlateMatches,
    topModelHit,
    evaluatedWindowDays: 7,
    updatedAt: new Date().toISOString(),
  };
}

export async function getWeeklyBenchmark(sql: any): Promise<WeeklyBenchmarkData> {
  const now = Date.now();
  if (benchmarkCache.data && now - benchmarkCache.ts < BENCHMARK_CACHE_TTL) {
    return benchmarkCache.data;
  }
  if (benchmarkCache.inflight) {
    return benchmarkCache.inflight;
  }

  const promise = (async (): Promise<WeeklyBenchmarkData> => {
    const [vipSettledRows, upcomingVipRows, slateCountRows] = await Promise.all([
      sql`
        SELECT
          v.match,
          v.market,
          v.selection,
          v.odds,
          m.ft_score,
          m.home_team,
          m.away_team
        FROM vip_picks v
        INNER JOIN matches_cache m ON v.match_id = m.id::VARCHAR
        WHERE v.match_date::date >= (CURRENT_DATE - INTERVAL '7 days')::date
          AND v.match_date::date <= CURRENT_DATE
          AND m.ft_score IS NOT NULL
          AND m.ft_score != ''
      `.catch(() => []),
      sql`
        SELECT odds, chance_percent
        FROM vip_picks
        WHERE match_date::date >= CURRENT_DATE
          AND match_date::date <= (CURRENT_DATE + INTERVAL '3 days')::date
      `.catch(() => []),
      sql`
        SELECT COUNT(*)::int AS cnt
        FROM matches_cache
        WHERE match_date >= CURRENT_DATE
          AND match_date <= (CURRENT_DATE + INTERVAL '3 days')::date
          AND chance >= 62
          AND rating >= 55
      `.catch(() => [{ cnt: 0 }]),
    ]);

    let sandboxSettledRows: any[] = [];
    if (!vipSettledRows || vipSettledRows.length === 0) {
      sandboxSettledRows = await sql`
        SELECT ft_result
        FROM sandbox_archive
        WHERE match_date >= (CURRENT_DATE - INTERVAL '7 days')
          AND match_date <= NOW()
          AND ft_result IN ('W', 'L')
          AND model_chance >= 62
        ORDER BY match_date DESC
        LIMIT 250
      `.catch(() => []);
    }

    const result = computeWeeklyBenchmarkFromRows({
      vipSettledRows: vipSettledRows || [],
      sandboxSettledRows,
      upcomingVipRows: upcomingVipRows || [],
      upcomingSlateMatchesCount: Number(slateCountRows?.[0]?.cnt || 0),
    });

    benchmarkCache.data = result;
    benchmarkCache.ts = Date.now();
    return result;
  })();

  benchmarkCache.inflight = promise;
  try {
    return await promise;
  } finally {
    if (benchmarkCache.inflight === promise) {
      benchmarkCache.inflight = null;
    }
  }
}

export async function getStatsCoverageCounts(sql: any): Promise<StatsCoverageCounts> {
  const now = Date.now();
  if (coverageCache.data && now - coverageCache.ts < COVERAGE_CACHE_TTL) {
    return coverageCache.data;
  }

  try {
    const [row] = await sql`
      SELECT
        COUNT(DISTINCT country)::int AS countries,
        COUNT(DISTINCT (country || '|' || league))::int AS leagues,
        COUNT(*)::int AS teams
      FROM league_table_cache
    `;
    const data: StatsCoverageCounts = {
      countries: Number(row?.countries || 0),
      leagues: Number(row?.leagues || 0),
      teams: Number(row?.teams || 0),
    };
    if (data.leagues > 0 || data.teams > 0) {
      coverageCache = { data, ts: now };
    }
    return data;
  } catch {
    return coverageCache.data || { countries: 0, leagues: 0, teams: 0 };
  }
}
