import { evaluateMarketOutcome, parseFtScore, toSafeDateISO } from "./settlement";

/** Normalize pick/guide strings into Sandbox backtest market codes (HOME/AWAY/DRAW/GG/NG/OV/UN). */
export function normalizeSandboxMarket(pickStr: unknown): string {
  const rawMarket = String(pickStr || "").trim().toUpperCase();
  if (!rawMarket) return "";

  if (rawMarket === "HOME WIN" || rawMarket === "HOME" || rawMarket === "1" || rawMarket.includes("HOME")) {
    return "HOME";
  }
  if (rawMarket === "AWAY WIN" || rawMarket === "AWAY" || rawMarket === "2" || rawMarket.includes("AWAY")) {
    return "AWAY";
  }
  if (rawMarket === "DRAW" || rawMarket === "X" || rawMarket.includes("DRAW")) {
    return "DRAW";
  }
  if (rawMarket === "GG" || rawMarket.includes("BTTS - YES") || rawMarket.includes("BTTS YES") || rawMarket.includes("BOTH TEAMS TO SCORE")) {
    return "GG";
  }
  if (rawMarket === "NG" || rawMarket.includes("BTTS - NO") || rawMarket.includes("BTTS NO") || rawMarket.includes("NOT TO SCORE")) {
    return "NG";
  }
  if (rawMarket.includes("OV") || rawMarket.includes("OVER")) {
    return "OV";
  }
  if (rawMarket.includes("UN") || rawMarket.includes("UNDER")) {
    return "UN";
  }
  return rawMarket;
}

export function evaluateSandboxPick(
  marketCode: string,
  ftScore: unknown
): { isWin: boolean | null; ftResult: "W" | "L" | "D" } {
  const parsed = parseFtScore(ftScore);
  if (!parsed) return { isWin: null, ftResult: "D" };

  const marketToEvalMap: Record<string, { market: string; option: string }> = {
    HOME: { market: "1X2", option: "Home Win" },
    AWAY: { market: "1X2", option: "Away Win" },
    DRAW: { market: "1X2", option: "Draw" },
    GG: { market: "BTTS", option: "Yes" },
    NG: { market: "BTTS", option: "No" },
    OV: { market: "Over 2.5", option: "Yes" },
    UN: { market: "Under 2.5", option: "Yes" },
  };

  const mapped = marketToEvalMap[marketCode];
  if (mapped) {
    const outcome = evaluateMarketOutcome(mapped.market, mapped.option, parsed.raw);
    if (outcome === "won") return { isWin: true, ftResult: "W" };
    if (outcome === "lost") return { isWin: false, ftResult: "L" };
    return { isWin: null, ftResult: "D" };
  }

  // Fallback for direct evaluation of other settled markets (e.g. 1X, X2, O1.5, O3.5)
  const outcome = evaluateMarketOutcome(marketCode, marketCode, parsed.raw);
  if (outcome === "won") return { isWin: true, ftResult: "W" };
  if (outcome === "lost") return { isWin: false, ftResult: "L" };
  return { isWin: null, ftResult: "D" };
}

export async function ensureSandboxArchiveTable(sql: any) {
  await sql`
    CREATE TABLE IF NOT EXISTS sandbox_archive (
      id BIGSERIAL PRIMARY KEY,
      match_date TIMESTAMPTZ,
      home_team TEXT NOT NULL DEFAULT 'Unknown',
      away_team TEXT NOT NULL DEFAULT 'Unknown',
      league TEXT DEFAULT 'Unknown',
      model_chance NUMERIC,
      model_rating NUMERIC,
      algorithm_pick TEXT NOT NULL,
      ft_result TEXT,
      is_win BOOLEAN,
      raw_data JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(match_date, home_team, away_team, algorithm_pick)
    )
  `;
}

/**
 * Sync finalized match outcomes directly from PostgreSQL `matches_cache` into `sandbox_archive`.
 * Uses `NOT EXISTS` to transfer only newly settled matches, eliminating external Google Sheet calls.
 */
export async function syncSandboxFromDatabase(
  sql: any,
  { limit = 1500 }: { limit?: number } = {}
): Promise<{ inserted: number; skipped: number; scanned: number }> {
  await ensureSandboxArchiveTable(sql);

  const settledRows = await sql`
    SELECT
      m.id,
      m.match_date::text AS match_date_str,
      m.home_team,
      m.away_team,
      COALESCE(NULLIF(TRIM(m.country || ' - ' || m.league), ' - '), m.league, 'Unknown') AS league_label,
      m.guide,
      m.tips,
      m.prediction_validation,
      m.chance,
      m.rating,
      COALESCE(
        NULLIF(NULLIF(TRIM(m.ft_score), ''), '#N/A'),
        NULLIF(NULLIF(TRIM(m.raw_data->>'ftScore'), ''), '#N/A'),
        NULLIF(NULLIF(TRIM(m.raw_data->>'ft_score'), ''), '#N/A')
      ) AS effective_ft,
      m.raw_data
    FROM matches_cache m
    WHERE (
      (m.ft_score IS NOT NULL AND TRIM(m.ft_score) != '' AND TRIM(m.ft_score) != '#N/A')
      OR (m.raw_data->>'ftScore' IS NOT NULL AND TRIM(m.raw_data->>'ftScore') != '' AND TRIM(m.raw_data->>'ftScore') != '#N/A')
      OR (m.raw_data->>'ft_score' IS NOT NULL AND TRIM(m.raw_data->>'ft_score') != '' AND TRIM(m.raw_data->>'ft_score') != '#N/A')
    )
    AND NOT EXISTS (
      SELECT 1 FROM sandbox_archive s
      WHERE s.match_date::date = m.match_date
        AND LOWER(TRIM(s.home_team)) = LOWER(TRIM(m.home_team))
        AND LOWER(TRIM(s.away_team)) = LOWER(TRIM(m.away_team))
        AND s.ft_result IN ('W', 'L')
    )
    ORDER BY m.match_date DESC
    LIMIT ${limit}
  `;

  let inserted = 0;
  let skipped = 0;

  const chunkSize = 40;
  for (let i = 0; i < (settledRows || []).length; i += chunkSize) {
    const chunk = settledRows.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (row: any) => {
        const raw = row.raw_data && typeof row.raw_data === "object" ? row.raw_data : {};
        const chance = Number(row.chance ?? raw.chance);
        const rating = Number(row.rating ?? raw.rating);
        const market = normalizeSandboxMarket(
          row.prediction_validation || row.guide || row.tips || raw.predictionValidation || raw.pick || raw.tips
        );
        const { isWin, ftResult } = evaluateSandboxPick(market, row.effective_ft);

        if (
          !market ||
          !Number.isFinite(chance) ||
          !Number.isFinite(rating) ||
          ftResult === "D"
        ) {
          skipped++;
          return;
        }

        const dateISO = toSafeDateISO(row.match_date_str || raw.date);
        const matchDateTs = dateISO ? `${dateISO}T12:00:00.000Z` : null;

        try {
          await sql`
            INSERT INTO sandbox_archive (
              match_date,
              home_team,
              away_team,
              league,
              model_chance,
              model_rating,
              algorithm_pick,
              ft_result,
              is_win,
              raw_data
            ) VALUES (
              ${matchDateTs},
              ${String(row.home_team || "Unknown").trim()},
              ${String(row.away_team || "Unknown").trim()},
              ${String(row.league_label || "Unknown").trim()},
              ${chance},
              ${rating},
              ${market},
              ${ftResult},
              ${isWin},
              ${JSON.stringify({
                source: "matches_cache",
                ftScore: row.effective_ft,
                match_date: dateISO,
                guide: row.guide || raw.pick || "",
              })}
            )
            ON CONFLICT (match_date, home_team, away_team, algorithm_pick)
            DO UPDATE SET
              ft_result = EXCLUDED.ft_result,
              is_win = EXCLUDED.is_win,
              model_chance = EXCLUDED.model_chance,
              model_rating = EXCLUDED.model_rating,
              raw_data = EXCLUDED.raw_data
          `;
          inserted++;
        } catch {
          skipped++;
        }
      })
    );
  }

  return { inserted, skipped, scanned: settledRows?.length || 0 };
}
