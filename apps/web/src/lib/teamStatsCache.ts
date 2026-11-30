const TEAM_STATS_CACHE_TTL = 30 * 60 * 1000;
const MAX_TEAM_STATS_ENTRIES = 2000;
const teamStatsCache = new Map<string, { stats: any; ts: number }>();

function normalizeTeamKey(name: unknown): string {
  return String(name ?? "").trim().toLowerCase();
}

function extractTeamNamesFromMatch(m: any): string[] {
  const out: string[] = [];
  const home = normalizeTeamKey(m?.homeTeam ?? m?.home_team);
  const away = normalizeTeamKey(m?.awayTeam ?? m?.away_team);
  if (home) out.push(home);
  if (away) out.push(away);

  if ((!home || !away) && m?.match) {
    const label = String(m.match);
    const parts = label.includes(" vs ")
      ? label.split(/\s+vs\s+/i)
      : label.split(/\s+-\s+/);
    for (const p of parts) {
      const k = normalizeTeamKey(p);
      if (k) out.push(k);
    }
  }
  return out;
}

/**
 * Loads `market_stats` from `league_table_cache` ONLY for the requested teams,
 * backed by a 30-minute per-team in-memory cache to avoid transferring ~1,400+ JSONB rows per request.
 */
export async function getTeamStatsForMatches(
  sql: any,
  matches: any[]
): Promise<Map<string, any>> {
  const result = new Map<string, any>();
  const now = Date.now();
  const missingSet = new Set<string>();

  for (const m of matches || []) {
    for (const key of extractTeamNamesFromMatch(m)) {
      const cached = teamStatsCache.get(key);
      if (cached && now - cached.ts < TEAM_STATS_CACHE_TTL) {
        if (cached.stats) result.set(key, cached.stats);
      } else {
        missingSet.add(key);
      }
    }
  }

  const missingTeams = Array.from(missingSet);
  if (missingTeams.length > 0) {
    const rows = await sql`
      SELECT LOWER(TRIM(team)) AS team_key, market_stats
      FROM league_table_cache
      WHERE market_stats IS NOT NULL
        AND LOWER(TRIM(team)) = ANY(${missingTeams})
    `;

    const loadedTs = Date.now();
    const seenLoaded = new Set<string>();
    for (const row of rows || []) {
      const key = normalizeTeamKey(row?.team_key);
      if (!key || !row?.market_stats) continue;
      let ms = row.market_stats;
      if (typeof ms === "string") {
        try {
          ms = JSON.parse(ms);
        } catch {
          ms = {};
        }
      }
      if (teamStatsCache.size >= MAX_TEAM_STATS_ENTRIES) {
        const firstKey = teamStatsCache.keys().next().value;
        if (firstKey) teamStatsCache.delete(firstKey);
      }
      teamStatsCache.set(key, { stats: ms, ts: loadedTs });
      result.set(key, ms);
      seenLoaded.add(key);
    }

    // Cache negative lookups briefly so missing teams aren't re-queried every request
    for (const key of missingTeams) {
      if (!seenLoaded.has(key)) {
        if (teamStatsCache.size >= MAX_TEAM_STATS_ENTRIES) {
          const firstKey = teamStatsCache.keys().next().value;
          if (firstKey) teamStatsCache.delete(firstKey);
        }
        teamStatsCache.set(key, { stats: null, ts: loadedTs });
      }
    }
  }

  return result;
}
