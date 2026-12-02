import { NextResponse } from "next/server";
import { auth } from "@/auth";
import sql from "@/app/api/utils/sql";
import { GET as getMatches } from "../matches/route";
import { isDatabaseOutageError } from "@/lib/errorAlert";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";
import {
  buildOddsFreeTopSlip,
  buildScopeMatchPools,
  buildSlip,
  canUserAccessCuratedTier,
  filterPoolByExcluded,
  getLagosDateISO,
  getMatchDateStr,
  isMatchFinished,
  normalizeExcludedKey,
  regenerateSlipKeepingLegs,
  resolveSlipPresetSpec,
  type PresetLeg,
  type PresetSlip,
} from "@/lib/multiBetEngine";
import {
  addScoreRecord,
  createScoreLookupIndex,
  evaluateMarketOutcome as evaluateLegOutcome,
  findScoreInIndex,
  getTieredStakeForOdds,
  isMatchOverduePostponed,
  MISSED_RESULTS_CSV_URL,
  normMatchName,
  parseFtScore,
  parseQuotedCSV,
  resolveSlipStake,
  toSafeDateISO,
} from "@/lib/settlement";

/* ------------------------------------------------------------------ */
/*  Database Table Guarantee                                          */
/* ------------------------------------------------------------------ */
let historyResponseCache: { data: any; ts: number } | null = null;
const HISTORY_RESPONSE_CACHE_TTL = 5 * 60 * 1000;
const AUTO_SETTLE_COOLDOWN_MS = 5 * 60 * 1000;
let lastHistoryAutoSettleTs = 0;

const presetUserRoleCache = new Map<string, { role: string; ts: number }>();

function invalidatePresetAndHistoryCaches() {
  livePresetsCache.clear();
  historyResponseCache = null;
}

/* ------------------------------------------------------------------ */
/*  Admin Match Exclusions (DB + in-memory fallback)                  */
/* ------------------------------------------------------------------ */
const excludedMatchesCache = new Map<string, Set<string>>();
const adminTrimmedCache = new Map<string, { matches: PresetLeg[]; combinedOdds: number; confidence: number; stake?: number }>();

const LIVE_PRESET_CACHE_TTL = 10 * 60 * 1000; // 10 minutes cache to curb DB egress
interface LivePresetBundle {
  slips: PresetSlip[];
  todayISO: string;
  mondayISO: string;
  sundayISO: string;
  generatedAt: string;
  insufficientTodayMatches: boolean;
  availableTodayCount: number;
  ts: number;
}
const livePresetsCache = new Map<string, LivePresetBundle>();
const livePresetsInflight = new Map<string, Promise<LivePresetBundle | { errorStatus: number; error: string }>>();
let lastBgAutoSettleTs = 0;

async function addExcludedForSlip(slipId: string, matches: string[]) {
  if (!slipId || !matches.length) return;
  const set = excludedMatchesCache.get(slipId) || new Set<string>();
  for (const m of matches) {
    const k = normalizeExcludedKey(m);
    if (k) set.add(k);
  }
  excludedMatchesCache.set(slipId, set);

  if (process.env.DATABASE_URL) {
    try {
      // Ensure schemas handled via /api/db/migrate
      for (const m of matches) {
        const clean = String(m || "").trim();
        if (!clean) continue;
        await sql`
          INSERT INTO curated_excluded_matches (slip_id, match_name)
          VALUES (${slipId}, ${clean})
          ON CONFLICT (slip_id, match_name) DO NOTHING;
        `;
      }
    } catch (err) {
      console.warn("Failed to persist excluded matches:", err);
    }
  }
}

async function getExcludedMapForSlips(slipIds: string[]): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  for (const id of slipIds) {
    const cached = excludedMatchesCache.get(id);
    if (cached) result.set(id, new Set(cached));
  }

  if (process.env.DATABASE_URL && slipIds.length > 0) {
    try {
      // Ensure schemas handled via /api/db/migrate
      const rows = await sql`
        SELECT slip_id, match_name FROM curated_excluded_matches
        WHERE slip_id = ANY(${slipIds});
      `;
      if (rows && rows.length > 0) {
        for (const r of rows) {
          const set = result.get(r.slip_id) || new Set<string>();
          const k = normalizeExcludedKey(r.match_name);
          if (k) set.add(k);
          result.set(r.slip_id, set);
        }
      }
    } catch (err) {
      console.warn("Failed to load excluded matches:", err);
    }
  }
  return result;
}


/* ------------------------------------------------------------------ */
/*  Persistence & Auto-Settlement Engine                              */
/* ------------------------------------------------------------------ */
async function persistCuratedSlips(
  slips: PresetSlip[],
  scope: string,
  dateISO: string,
  weekRange: { mondayISO: string; sundayISO: string }
) {
  try {
    // Schema managed via /api/db/migrate
    for (const slip of slips) {
      if (!slip.matches || slip.matches.length === 0) continue;
      const slipRecordId = `${slip.id}_${scope}_${slip.id === "longshot_1000x" ? weekRange.mondayISO : dateISO}`;
      const stake = resolveSlipStake(slip.combinedOdds, slip.stake);
      const effectiveMultiplier = slip.combinedOdds > 1 ? slip.combinedOdds : 1;
      const potentialWin = Number(slip.potentialWin || Math.round(stake * effectiveMultiplier));

      const [existing] = await sql`
        SELECT id, status, matches, admin_trimmed FROM curated_multi_bet_history WHERE id = ${slipRecordId} LIMIT 1
      `;

      if (!existing) {
        await sql`
          INSERT INTO curated_multi_bet_history (
            id, preset_tier, scope, title, target_odds, combined_odds, confidence, stake, potential_win, status, matches, created_date, created_at, updated_at
          ) VALUES (
            ${slipRecordId},
            ${slip.targetOdds},
            ${scope},
            ${slip.title},
            ${slip.targetOdds},
            ${slip.combinedOdds},
            ${slip.confidence},
            ${stake},
            ${potentialWin},
            'pending',
            ${JSON.stringify(slip.matches)},
            ${dateISO},
            NOW(),
            NOW()
          )
        `;
      } else if (existing.status === "pending" && !existing.admin_trimmed) {
        // Merge with any existing scores so we never wipe evaluated results
        let currentMatches: any[] = [];
        try {
          currentMatches = Array.isArray(existing.matches) ? existing.matches : JSON.parse(existing.matches || "[]");
        } catch {}

        const merged = slip.matches.map((newLeg) => {
          const matchExisting = currentMatches.find((cm) => normMatchName(cm.match) === normMatchName(newLeg.match));
          if (matchExisting?.ftScore || matchExisting?.status) {
            return {
              ...newLeg,
              ftScore: matchExisting.ftScore || newLeg.ftScore,
              status: matchExisting.status || newLeg.status,
            };
          }
          return newLeg;
        });

        await sql`
          UPDATE curated_multi_bet_history
          SET combined_odds = ${slip.combinedOdds},
              confidence = ${slip.confidence},
              potential_win = ${potentialWin},
              matches = ${JSON.stringify(merged)},
              updated_at = NOW()
          WHERE id = ${slipRecordId}
        `;
      }
    }
  } catch (err) {
    console.warn("Could not persist curated slips:", err);
  }
}

async function autoSettlePendingSlips() {
  try {
    // Schema managed via /api/db/migrate
    const slipsToCheck = await sql`
      SELECT * FROM curated_multi_bet_history
      WHERE status = 'pending' 
         OR created_date >= ((NOW() AT TIME ZONE 'Africa/Lagos')::date - INTERVAL '15 days')
      ORDER BY created_date DESC, created_at DESC
      LIMIT 100
    `;

    if (!slipsToCheck || slipsToCheck.length === 0) return;

    // 1. Fetch finished matches from matches_cache across verified full-time score fields ONLY (NEVER cScore / predicted scores!)
    const finishedMatches = await sql`
      SELECT 
        match_date::text as match_date_str,
        home_team, 
        away_team, 
        match_label, 
        COALESCE(
          NULLIF(TRIM(ft_score), ''),
          NULLIF(TRIM(raw_data->>'ftScore'), ''),
          NULLIF(TRIM(raw_data->>'ft_score'), '')
        ) as score
      FROM matches_cache
      WHERE match_date <= (NOW() AT TIME ZONE 'Africa/Lagos')::date
        AND match_date >= ((NOW() AT TIME ZONE 'Africa/Lagos')::date - INTERVAL '45 days')
        AND (
          (ft_score IS NOT NULL AND TRIM(ft_score) != '')
          OR (raw_data->>'ftScore' IS NOT NULL AND TRIM(raw_data->>'ftScore') != '')
          OR (raw_data->>'ft_score' IS NOT NULL AND TRIM(raw_data->>'ft_score') != '')
        )
      ORDER BY match_date DESC NULLS LAST
      LIMIT 1500
    `;

    // 2. Fetch settled matches from user_performance_tracking
    let trackingMatches: any[] = [];
    try {
      trackingMatches = await sql`
        SELECT match_name, match_date::text as match_date_str, actual_result as score
        FROM user_performance_tracking
        WHERE actual_result IS NOT NULL 
          AND TRIM(actual_result) != '' 
          AND actual_result NOT LIKE 'TICKET:%'
        ORDER BY id DESC
        LIMIT 300
      `;
    } catch {}

    const scoreIndex = createScoreLookupIndex();

    for (const fm of finishedMatches || []) {
      addScoreRecord(scoreIndex, {
        date: fm.match_date_str,
        home: fm.home_team,
        away: fm.away_team,
        label: fm.match_label,
        score: fm.score,
      });
    }

    for (const tm of trackingMatches || []) {
      addScoreRecord(scoreIndex, {
        date: tm.match_date_str,
        label: tm.match_name,
        score: tm.score,
      });
    }

    // Google Sheets live fallback function for any missed scores (quote-aware & date-guarded)
    let sheetFetched = false;
    async function fetchMissedResultsSheet() {
      if (sheetFetched) return;
      sheetFetched = true;
      try {
        const res = await fetch(MISSED_RESULTS_CSV_URL, { cache: "no-store" });
        if (!res.ok) return;
        const text = await res.text();
        const sheetRows = parseQuotedCSV(text);

        for (const row of sheetRows) {
          const score = (row.ft_score || "").trim();
          if (!score || !/^\d+\s*[:\-]\s*\d+$/.test(score)) continue;
          const h = (row.home_team || "").trim();
          const a = (row.away_team || "").trim();
          const lbl = (row.match_label || (h && a ? `${h} - ${a}` : "")).trim();
          const d = toSafeDateISO(row.match_date);
          if (h && a) {
            addScoreRecord(scoreIndex, { date: d, home: h, away: a, label: lbl, score });

            // Date-guarded backfill into matches_cache so future fixtures are never polluted
            if (d) {
              sql`
                UPDATE matches_cache 
                SET ft_score = ${score}, synced_at = NOW()
                WHERE match_date = ${d}::date
                  AND home_team = ${h}
                  AND away_team = ${a}
                  AND (ft_score IS NULL OR ft_score = '')
              `.catch(() => {});
            }
          }
        }
      } catch (sheetErr) {
        console.warn("Could not fetch missed_Results fallback:", sheetErr);
      }
    }

    function findScoreForMatch(matchString: string, legDate = ""): string | null {
      return findScoreInIndex(scoreIndex, matchString, legDate, 1);
    }

    for (const slip of slipsToCheck) {
      let legs: PresetLeg[] = [];
      try {
        legs = Array.isArray(slip.matches) ? slip.matches : JSON.parse(slip.matches);
      } catch {
        continue;
      }
      if (!legs.length) continue;

      let anyLost = false;
      let wonLegsCount = 0;
      let pendingLegsCount = 0;
      let postponedLegsCount = 0;
      let legsModified = false;
      let activeOdds = 1.0;

      for (const leg of legs) {
        const legDate = getMatchDateStr(leg);
        const legTime = String(leg.time || "").trim();
        const legOdds = Number(leg.odds || 0) > 1 ? Number(leg.odds) : 1.0;

        // 1. If match is NOT finished (future date or kickoff hasn't completed), it CANNOT have an FT score!
        if (!isMatchFinished(legDate, legTime)) {
          if (leg.status !== "pending" || leg.ftScore) {
            leg.status = "pending";
            leg.ftScore = null;
            legsModified = true;
          }
          pendingLegsCount++;
          activeOdds *= legOdds;
          continue;
        }

        // 2. If match is finished, check for verified FT score matching BOTH teams and date:
        let ftScore = findScoreForMatch(leg.match, legDate);

        // If not found in DB caches, attempt live Google Sheet lookup
        if (!ftScore) {
          await fetchMissedResultsSheet();
          ftScore = findScoreForMatch(leg.match, legDate);
        }

        if (ftScore) {
          const outcome = evaluateLegOutcome(leg.selectedMarket, leg.selectedOption, ftScore);
          if (leg.ftScore !== ftScore || leg.status !== outcome) {
            leg.ftScore = ftScore;
            leg.status = outcome;
            legsModified = true;
          }
          if (outcome === "lost") {
            anyLost = true;
            activeOdds *= legOdds;
          } else if (outcome === "won") {
            wonLegsCount++;
            activeOdds *= legOdds;
          } else {
            pendingLegsCount++;
            activeOdds *= legOdds;
          }
        } else if (isMatchOverduePostponed(legDate, legTime, 48)) {
          // Any match without official outcome >= 48 hours after scheduled kickoff is declared Postponed (1.00x void)
          if (leg.status !== "postponed" || leg.ftScore) {
            leg.status = "postponed";
            leg.ftScore = null;
            legsModified = true;
          }
          postponedLegsCount++;
        } else {
          // Finished date within 48h window, official score not yet published
          if (leg.status !== "pending" || leg.ftScore) {
            leg.status = "pending";
            leg.ftScore = null;
            legsModified = true;
          }
          pendingLegsCount++;
          activeOdds *= legOdds;
        }
      }

      let newStatus: "pending" | "won" | "lost" | "postponed" = "pending";
      if (anyLost) {
        newStatus = "lost";
      } else if (pendingLegsCount === 0 && wonLegsCount > 0) {
        newStatus = "won";
      } else if (pendingLegsCount === 0 && postponedLegsCount === legs.length) {
        newStatus = "postponed";
      }

      const rawCombined = Number(slip.combined_odds || 0);
      const nextCombinedOdds =
        postponedLegsCount > 0 && rawCombined > 1.05
          ? Number(activeOdds.toFixed(2))
          : rawCombined;
      const nextStake = resolveSlipStake(nextCombinedOdds, slip.stake);
      const nextPotentialWin = Math.round(nextStake * (nextCombinedOdds > 1 ? nextCombinedOdds : 1));

      if (
        newStatus !== slip.status ||
        legsModified ||
        (postponedLegsCount > 0 && Math.abs(nextCombinedOdds - rawCombined) >= 0.01)
      ) {
        const settledDateVal =
          newStatus !== "pending"
            ? (slip.settled_date ? toSafeDateISO(slip.settled_date) : getLagosDateISO(0))
            : null;

        await sql`
          UPDATE curated_multi_bet_history
          SET status = ${newStatus},
              matches = ${JSON.stringify(legs)},
              combined_odds = ${nextCombinedOdds},
              stake = ${nextStake},
              potential_win = ${nextPotentialWin},
              settled_date = ${settledDateVal},
              updated_at = NOW()
          WHERE id = ${slip.id}
        `;
      }
    }
  } catch (err) {
    console.warn("Error in autoSettlePendingSlips:", err);
  }
}


export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const scope = (searchParams.get("scope") || "today").toLowerCase(); // "today" | "weekend" | "weekly"

    // 1. Resolve User Tier (via centralized cache, immediately invalidated on upgrades/downgrades)
    let userTier: "free" | "silver" | "premium" | "admin" = "free";
    try {
      const session = await auth();
      const userId = session?.user?.id;
      const userEmail = session?.user?.email;
      if (userId || userEmail) {
        const snap = await getUserTierSnapshot(sql, { id: userId, email: userEmail });
        if (snap.isBanned) {
          return createSuspendedResponse();
        }
        if (snap.isAdmin) userTier = "admin";
        else if (snap.isPremium || snap.isPro) userTier = "premium";
        else if (snap.isSilver) userTier = "silver";
      }
    } catch (authErr) {
      console.warn("Could not resolve user session in multi-bet-presets:", authErr);
    }

    const canAccessSilverTier = userTier === "silver" || userTier === "premium" || userTier === "admin";
    const canAccessPremiumTier = userTier === "premium" || userTier === "admin";
    const canAccessTracking = canAccessPremiumTier;

    // Check if client is requesting tracked history & outcomes
    if (searchParams.get("history") === "true") {
      if (!canAccessTracking) {
        // Strict gating early-exit before querying history/settlement tables
        return NextResponse.json(
          {
            success: true,
            locked: true,
            userTier,
            reason: "Curated multi-bet outcomes, leg-by-leg FT verification, and settlement audits are exclusively available to Pro and Admin members.",
            summary: null,
            history: [],
          },
          { headers: { "Cache-Control": "private, no-store" } }
        );
      }

      const now = Date.now();
      if (historyResponseCache && now - historyResponseCache.ts < HISTORY_RESPONSE_CACHE_TTL) {
        return NextResponse.json(
          {
            ...historyResponseCache.data,
            userTier,
          },
          { headers: { "Cache-Control": "private, no-store" } }
        );
      }

      // Schema managed via /api/db/migrate; exclude any legacy seed rows from real track-record stats
      if (now - lastHistoryAutoSettleTs >= AUTO_SETTLE_COOLDOWN_MS) {
        lastHistoryAutoSettleTs = now;
        await autoSettlePendingSlips();
      }

      const historyRows = await sql`
        SELECT * FROM curated_multi_bet_history
        WHERE id NOT IN ('banker_2x_seed_01', 'value_3x_seed_02', 'multi_5x_seed_03', 'banker_2x_seed_04')
        ORDER BY created_date DESC, created_at DESC
        LIMIT 60
      `;

      const totalSlips = historyRows.length;
      const wonCount = historyRows.filter((r) => r.status === "won").length;
      const lostCount = historyRows.filter((r) => r.status === "lost").length;
      const pendingCount = historyRows.filter((r) => r.status === "pending").length;
      const postponedCount = historyRows.filter((r) => r.status === "postponed").length;
      const settledCount = wonCount + lostCount;
      const strikeRate = settledCount > 0 ? Math.round((wonCount / settledCount) * 100) : 0;

      let totalStake = 0;
      let totalReturn = 0;
      for (const r of historyRows) {
        const odds = Number(r.combined_odds || 2.0);
        const stake = resolveSlipStake(odds, r.stake);
        if (r.status === "won") {
          totalStake += stake;
          totalReturn += stake * (odds > 0 ? odds : 1);
        } else if (r.status === "lost") {
          totalStake += stake;
        }
      }
      const netProfit = Math.round(totalReturn - totalStake);
      const roiPct = totalStake > 0 ? Math.round((netProfit / totalStake) * 100) : 0;

      const summary = {
        totalTracked: totalSlips,
        totalSettled: settledCount,
        wonCount,
        lostCount,
        pendingCount,
        postponedCount,
        strikeRate: `${strikeRate}%`,
        roi: roiPct >= 0 ? `+${roiPct}%` : `${roiPct}%`,
        netProfitNaira: netProfit,
      };

      if (!canAccessTracking) {
        // Strict gating: outcomes, stats, and matches withheld for Free & Silver tiers
        return NextResponse.json({
          success: true,
          locked: true,
          userTier,
          reason: "Curated multi-bet outcomes, leg-by-leg FT verification, and settlement audits are exclusively available to Pro and Admin members.",
          summary: null,
          history: [],
        });
      }

      const responsePayload = {
        success: true,
        locked: false,
        userTier,
        summary,
        history: historyRows.map((r) => {
          let parsedMatches: any[] = [];
          try {
            if (Array.isArray(r.matches)) {
              parsedMatches = r.matches;
            } else if (typeof r.matches === "string") {
              parsedMatches = JSON.parse(r.matches);
            } else if (r.matches && typeof r.matches === "object") {
              parsedMatches = Object.values(r.matches);
            }
          } catch {
            parsedMatches = [];
          }

          const combined = Number(r.combined_odds) || 0;
          const resolvedStake = resolveSlipStake(combined, r.stake);
          const resolvedPotentialWin = Math.round(resolvedStake * (combined > 1 ? combined : 1));

          return {
            id: r.id,
            presetTier: r.preset_tier,
            scope: r.scope,
            title: r.title,
            targetOdds: r.target_odds,
            combinedOdds: combined,
            confidence: Number(r.confidence) || 0,
            stake: resolvedStake,
            potentialWin: resolvedPotentialWin,
            status: r.status,
            createdDate: toSafeDateISO(r.created_date),
            settledDate: r.settled_date ? toSafeDateISO(r.settled_date) : null,
            bookingCodes: r.booking_codes || {},
            matches: parsedMatches,
          };
        }),
      };
      historyResponseCache = { data: responsePayload, ts: Date.now() };
      return NextResponse.json(responsePayload, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const forceRefresh = searchParams.get("refresh") === "true";
    const todayISO = getLagosDateISO(0);
    const cacheKey = `${scope}|${todayISO}`;

    const buildFreshBundle = async (): Promise<LivePresetBundle | { errorStatus: number; error: string }> => {
      // 2. Fetch Live Matches
      const mockReq = new Request(req.url.replace("/multi-bet-presets", "/matches"));
      const matchesRes = await getMatches(mockReq);
      if (!matchesRes.ok) {
        return { errorStatus: 500, error: "Could not fetch match data." };
      }

      const payload = await matchesRes.json();
      const allMatches: any[] = payload.matches || [];

      if (!allMatches.length) {
        return { errorStatus: 404, error: "No matches available currently." };
      }

      // 3. Strict Date & Time Filtering by Scope (shared with regenerate engine)
      const {
        day15ISO,
        day30ISO,
        mondayISO,
        sundayISO,
        weekendSunISO,
        todayMatches,
        insufficientTodayMatches,
        candidateWeekend,
        candidate7Day,
        candidate15Day,
        finalMarathonPool,
        activePool,
      } = buildScopeMatchPools(allMatches, scope);

    // ==================================================================
    // SECTION A: MULTI-HORIZON PROGRESSIVE JACKPOT ACCUMULATORS
    // Spreads from minimum of 1,000x up to 5,000x+ to 10,000x+ across 4 horizons:
    // 1. Weekend Mega Longshot: 1,000x - 1,500x (Min ₦1,000,000 return)
    // 2. 7-Day Syndicate Acca: 2,000x - 2,800x (Min ₦2,000,000 return)
    // 3. 15-Day Fortnight Builder: 3,500x - 4,800x (Min ₦3,500,000 return)
    // 4. 15+ Days Ultra Marathon: 5,000x - 10,000x+ (Min ₦5,000,000 return)
    // ==================================================================
    const allSlipIdsForExclusion = [
      `jackpot_weekend_1000x_${scope}_${todayISO}`,
      `jackpot_7day_1000x_${scope}_${todayISO}`,
      `jackpot_15day_1000x_${scope}_${todayISO}`,
      `jackpot_marathon_1000x_${scope}_${todayISO}`,
      `banker_2x_${scope}_${todayISO}`,
      `value_3x_${scope}_${todayISO}`,
      `multi_5x_${scope}_${todayISO}`,
      `multiplier_5x_${scope}_${todayISO}`,
      `mega_10x_${scope}_${todayISO}`,
      `today_top_picks_15_${scope}_${todayISO}`,
    ];
    const excludedMap = await getExcludedMapForSlips(allSlipIdsForExclusion);

    const jackpotUsageMap = new Map<string, number>();
    const jackpotMarketsMap = new Map<string, Set<string>>();

    // 1. Weekend 1,000x+ Mega Jackpot (Friday >= 17:00 through Sunday)
    const poolWeekend1000x = filterPoolByExcluded(candidateWeekend, `jackpot_weekend_1000x_${scope}_${todayISO}`, excludedMap);
    const legsWeekend1000x = buildSlip(poolWeekend1000x, 1000.0, 1600.0, ["safe", "medium", "aggressive"], 13, 17, 2, weekendSunISO, jackpotUsageMap, 2, jackpotMarketsMap);
    const oddsWeekend1000x = legsWeekend1000x.reduce((acc, leg) => acc * leg.odds, 1.0);
    const finalOddsWeekend1000x = Number(Math.max(1000.0, oddsWeekend1000x).toFixed(2));
    const stakeWeekend1000x = getTieredStakeForOdds(finalOddsWeekend1000x);
    const winWeekend1000x = Math.round(stakeWeekend1000x * finalOddsWeekend1000x);
    const confWeekend1000x = legsWeekend1000x.length > 0
      ? Math.round(legsWeekend1000x.reduce((acc, l) => acc + l.confidence, 0) / legsWeekend1000x.length)
      : 72;

    // 2. 7-Day 2,000x+ Syndicate Acca (Monday to Sunday)
    const pool7Day1000x = filterPoolByExcluded(candidate7Day, `jackpot_7day_1000x_${scope}_${todayISO}`, excludedMap);
    const legs7Day1000x = buildSlip(pool7Day1000x, 2000.0, 2800.0, ["safe", "medium", "aggressive"], 15, 19, 2, sundayISO, jackpotUsageMap, 2, jackpotMarketsMap);
    const odds7Day1000x = legs7Day1000x.reduce((acc, leg) => acc * leg.odds, 1.0);
    const finalOdds7Day1000x = Number(Math.max(2000.0, odds7Day1000x).toFixed(2));
    const stake7Day1000x = getTieredStakeForOdds(finalOdds7Day1000x);
    const win7Day1000x = Math.round(stake7Day1000x * finalOdds7Day1000x);
    const conf7Day1000x = legs7Day1000x.length > 0
      ? Math.round(legs7Day1000x.reduce((acc, l) => acc + l.confidence, 0) / legs7Day1000x.length)
      : 70;

    // 3. 15-Day 3,500x+ Fortnight Builder (Next 15 days)
    const pool15Day1000x = filterPoolByExcluded(candidate15Day, `jackpot_15day_1000x_${scope}_${todayISO}`, excludedMap);
    const legs15Day1000x = buildSlip(pool15Day1000x, 3500.0, 4800.0, ["safe", "medium", "aggressive"], 16, 21, 3, day15ISO, jackpotUsageMap, 2, jackpotMarketsMap);
    const odds15Day1000x = legs15Day1000x.reduce((acc, leg) => acc * leg.odds, 1.0);
    const finalOdds15Day1000x = Number(Math.max(3500.0, odds15Day1000x).toFixed(2));
    const stake15Day1000x = getTieredStakeForOdds(finalOdds15Day1000x);
    const win15Day1000x = Math.round(stake15Day1000x * finalOdds15Day1000x);
    const conf15Day1000x = legs15Day1000x.length > 0
      ? Math.round(legs15Day1000x.reduce((acc, l) => acc + l.confidence, 0) / legs15Day1000x.length)
      : 68;

    // 4. 15+ Days 5,000x+ Ultra Marathon (16 to 30 days maximum calendar cap)
    const poolMarathon1000x = filterPoolByExcluded(finalMarathonPool, `jackpot_marathon_1000x_${scope}_${todayISO}`, excludedMap);
    const legsMarathon1000x = buildSlip(poolMarathon1000x, 5000.0, 12000.0, ["safe", "medium", "aggressive"], 18, 23, 3, day30ISO, jackpotUsageMap, 2, jackpotMarketsMap);
    const oddsMarathon1000x = legsMarathon1000x.reduce((acc, leg) => acc * leg.odds, 1.0);
    const finalOddsMarathon1000x = Number(Math.max(5000.0, oddsMarathon1000x).toFixed(2));
    const stakeMarathon1000x = getTieredStakeForOdds(finalOddsMarathon1000x);
    const winMarathon1000x = Math.round(stakeMarathon1000x * finalOddsMarathon1000x);
    const confMarathon1000x = legsMarathon1000x.length > 0
      ? Math.round(legsMarathon1000x.reduce((acc, l) => acc + l.confidence, 0) / legsMarathon1000x.length)
      : 66;

    const jackpotSlips: PresetSlip[] = [
      {
        id: "jackpot_weekend_1000x",
        title: "Weekend 1,000x+ Mega Longshot",
        badge: "WEEKEND 1,000x+",
        tierTag: `₦${stakeWeekend1000x.toLocaleString()} STAKE → ₦${Math.round(winWeekend1000x / 1000).toLocaleString()}K+`,
        minTierRequired: "premium",
        isLocked: !canAccessPremiumTier,
        targetOdds: "1000+",
        combinedOdds: finalOddsWeekend1000x,
        matchesCount: legsWeekend1000x.length,
        confidence: confWeekend1000x,
        stake: stakeWeekend1000x,
        potentialWin: winWeekend1000x,
        resetInfo: "Friday (>= 17:00 WAT) through Sunday 23:59 • Weekend Round",
        description: `Fast-turnaround syndicate weekend accumulator calibrated for bankroll-safe ₦${stakeWeekend1000x.toLocaleString()} stakes across Friday evening, Saturday, and Sunday fixtures.`,
        matches: canAccessPremiumTier ? legsWeekend1000x : [],
      },
      {
        id: "jackpot_7day_1000x",
        title: "7-Day 2,000x+ Syndicate Acca",
        badge: "7-DAY 2,000x+",
        tierTag: `₦${stake7Day1000x.toLocaleString()} STAKE → ₦${Math.round(win7Day1000x / 1000).toLocaleString()}K+`,
        minTierRequired: "premium",
        isLocked: !canAccessPremiumTier,
        targetOdds: "2000+",
        combinedOdds: finalOdds7Day1000x,
        matchesCount: legs7Day1000x.length,
        confidence: conf7Day1000x,
        stake: stake7Day1000x,
        potentialWin: win7Day1000x,
        resetInfo: `Runs Mon (${mondayISO}) – Sun (${sundayISO}) • Resets Monday 00:00`,
        description: `Full-week algorithmic accumulator spanning domestic league and midweek fixtures at a disciplined ₦${stake7Day1000x.toLocaleString()} micro-stake targeting 2,000x+ returns.`,
        matches: canAccessPremiumTier ? legs7Day1000x : [],
      },
      {
        id: "jackpot_15day_1000x",
        title: "15-Day 3,500x+ Fortnight Builder",
        badge: "15-DAY 3,500x+",
        tierTag: `₦${stake15Day1000x.toLocaleString()} STAKE → ₦${Math.round(win15Day1000x / 1000).toLocaleString()}K+`,
        minTierRequired: "premium",
        isLocked: !canAccessPremiumTier,
        targetOdds: "3500+",
        combinedOdds: finalOdds15Day1000x,
        matchesCount: legs15Day1000x.length,
        confidence: conf15Day1000x,
        stake: stake15Day1000x,
        potentialWin: win15Day1000x,
        resetInfo: `Next 15-Day Forward Schedule (${todayISO} – ${day15ISO})`,
        description: `Fortnightly compounding accumulator pairing conservative multi-signal consensus legs with a disciplined ₦${stake15Day1000x.toLocaleString()} stake targeting 3,500x+ returns.`,
        matches: canAccessPremiumTier ? legs15Day1000x : [],
      },
      {
        id: "jackpot_marathon_1000x",
        title: "15+ Days 5,000x+ Ultra Marathon",
        badge: "15+ DAYS 5,000x+",
        tierTag: `₦${stakeMarathon1000x.toLocaleString()} STAKE → ₦${Math.round(winMarathon1000x / 1000).toLocaleString()}K+`,
        minTierRequired: "premium",
        isLocked: !canAccessPremiumTier,
        targetOdds: "5000+",
        combinedOdds: finalOddsMarathon1000x,
        matchesCount: legsMarathon1000x.length,
        confidence: confMarathon1000x,
        stake: stakeMarathon1000x,
        potentialWin: winMarathon1000x,
        resetInfo: `Forward Calendar Schedule (${day15ISO} – ${day30ISO}) • Capped at Next 30 Days Top`,
        description: `Deep forward schedule lottery slip using a low-risk ₦${stakeMarathon1000x.toLocaleString()} micro-stake within a strict 30-day window targeting 5,000x+ payouts.`,
        matches: canAccessPremiumTier ? legsMarathon1000x : [],
      },
    ];

    // ==================================================================
    // SECTION B: STANDARD ODDS TIERS (2+, 3+, 5+, 10+)
    // Uses standardUsageMap + standardMarketsMap to eliminate cross-slip contamination
    // ==================================================================
    const standardUsageMap = new Map<string, number>();
    const standardMarketsMap = new Map<string, Set<string>>();

    // Seed usage/markets from any already-persisted/admin-trimmed sibling slips for this scope/date
    const siblingStandardIds = ["banker_2x", "value_3x", "multi_5x", "mega_10x"].map(
      (id) => `${id}_${scope}_${todayISO}`
    );
    const seedSiblingLegs = (legs: PresetLeg[]) => {
      for (const leg of legs) {
        const mk = normalizeExcludedKey(leg.match);
        const mkt = String(leg.selectedMarket || "").trim().toLowerCase();
        if (!mk || !mkt) continue;
        const normMkt =
          mkt === "o/u 1.5" || mkt === "over/under 1.5"
            ? "over 1.5"
            : mkt === "o/u 2.5" || mkt === "over/under 2.5"
            ? "over 2.5"
            : mkt === "o/u 3.5" || mkt === "over/under 3.5"
            ? "over 3.5"
            : mkt;
        standardUsageMap.set(mk, (standardUsageMap.get(mk) || 0) + 1);
        const s = standardMarketsMap.get(mk) || new Set<string>();
        s.add(normMkt);
        standardMarketsMap.set(mk, s);
      }
    };
    for (const sidKey of siblingStandardIds) {
      const cachedTrim = adminTrimmedCache.get(sidKey);
      if (cachedTrim?.matches?.length) seedSiblingLegs(cachedTrim.matches);
    }
    if (process.env.DATABASE_URL) {
      try {
        const trimmedRows = await sql`
          SELECT matches FROM curated_multi_bet_history
          WHERE id = ANY(${siblingStandardIds}) AND admin_trimmed = true;
        `;
        for (const r of trimmedRows || []) {
          const parsed = Array.isArray(r.matches) ? r.matches : JSON.parse(r.matches || "[]");
          if (Array.isArray(parsed)) seedSiblingLegs(parsed);
        }
      } catch (e) {}
    }

    const pool2x = filterPoolByExcluded(activePool, `banker_2x_${scope}_${todayISO}`, excludedMap);
    const legs2x = buildSlip(pool2x, 2.0, 2.45, ["safe"], 2, 3, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds2x = Number(legs2x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake2x = getTieredStakeForOdds(odds2x);
    const conf2x = legs2x.length > 0 ? Math.round(legs2x.reduce((acc, l) => acc + l.confidence, 0) / legs2x.length) : 84;

    const pool3x = filterPoolByExcluded(activePool, `value_3x_${scope}_${todayISO}`, excludedMap);
    const legs3x = buildSlip(pool3x, 3.0, 3.85, ["safe", "medium"], 3, 5, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds3x = Number(legs3x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake3x = getTieredStakeForOdds(odds3x);
    const conf3x = legs3x.length > 0 ? Math.round(legs3x.reduce((acc, l) => acc + l.confidence, 0) / legs3x.length) : 74;

    const pool5x = filterPoolByExcluded(activePool, `multi_5x_${scope}_${todayISO}`, excludedMap);
    const legs5x = buildSlip(pool5x, 5.0, 6.75, ["safe", "medium", "aggressive"], 4, 7, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds5x = Number(legs5x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake5x = getTieredStakeForOdds(odds5x);
    const conf5x = legs5x.length > 0 ? Math.round(legs5x.reduce((acc, l) => acc + l.confidence, 0) / legs5x.length) : 58;

    const pool10x = filterPoolByExcluded(activePool, `mega_10x_${scope}_${todayISO}`, excludedMap);
    const legs10x = buildSlip(pool10x, 10.0, 14.50, ["safe", "medium", "aggressive"], 6, 10, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds10x = Number(legs10x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake10x = getTieredStakeForOdds(odds10x);
    const conf10x = legs10x.length > 0 ? Math.round(legs10x.reduce((acc, l) => acc + l.confidence, 0) / legs10x.length) : 45;

    // Dedicated Today Odds-Free Statistical Top 5-15 Slip (strictly todayMatches, ignores missing bookie odds)
    const poolTop15 = filterPoolByExcluded(todayMatches, `today_top_picks_15_${scope}_${todayISO}`, excludedMap);
    const legsTodayTop15 = scope === "today" ? buildOddsFreeTopSlip(poolTop15, 15, 65) : [];
    const oddsTodayTop15 = Number(legsTodayTop15.reduce((acc, leg) => acc * (leg.odds > 1 ? leg.odds : 1.0), 1.0).toFixed(2));
    const stakeTodayTop15 = getTieredStakeForOdds(oddsTodayTop15);
    const confTodayTop15 = legsTodayTop15.length > 0
      ? Math.round(legsTodayTop15.reduce((acc, l) => acc + l.confidence, 0) / legsTodayTop15.length)
      : 75;

    const standardSlips: PresetSlip[] = [
      {
        id: "banker_2x",
        title: scope === "weekend" ? "Weekend Banker Double" : "Daily Banker Double",
        badge: "2+ ODDS",
        tierTag: "ULTRA SAFE • FREE ACCESS",
        minTierRequired: "free",
        isLocked: false,
        targetOdds: "2+",
        combinedOdds: odds2x,
        matchesCount: legs2x.length,
        confidence: conf2x,
        stake: stake2x,
        potentialWin: Math.round(stake2x * (odds2x > 1 ? odds2x : 1)),
        description: "Highest probability mathematical banker selections. Designed for conservative capital compounding.",
        matches: legs2x,
      },
      {
        id: "value_3x",
        title: scope === "weekend" ? "Weekend Value Treble" : "Daily Value Treble",
        badge: "3+ ODDS",
        tierTag: "HIGH VALUE",
        minTierRequired: "silver",
        isLocked: !canAccessSilverTier,
        targetOdds: "3+",
        combinedOdds: odds3x,
        matchesCount: legs3x.length,
        confidence: conf3x,
        stake: stake3x,
        potentialWin: Math.round(stake3x * (odds3x > 1 ? odds3x : 1)),
        description: "Calibrated 3-way high-conviction value plays with substantial positive market expectancy.",
        matches: canAccessSilverTier ? legs3x : [],
      },
      {
        id: "multi_5x",
        title: scope === "weekend" ? "Weekend 5x Multiplier" : "Daily 5x Multiplier",
        badge: "5+ ODDS",
        tierTag: "AGGRESSIVE EDGE",
        minTierRequired: "premium",
        isLocked: !canAccessPremiumTier,
        targetOdds: "5+",
        combinedOdds: odds5x,
        matchesCount: legs5x.length,
        confidence: conf5x,
        stake: stake5x,
        potentialWin: Math.round(stake5x * (odds5x > 1 ? odds5x : 1)),
        description: "Diversified 4 to 6-leg multiplier targeting asymmetric bookmaker pricing errors.",
        matches: canAccessPremiumTier ? legs5x : [],
      },
      {
        id: "mega_10x",
        title: scope === "weekend" ? "Weekend 10x Mega Accumulator" : "Daily 10x Mega Accumulator",
        badge: "10+ ODDS",
        tierTag: "HIGH YIELD ACCA",
        minTierRequired: "premium",
        isLocked: !canAccessPremiumTier,
        targetOdds: "10+",
        combinedOdds: odds10x,
        matchesCount: legs10x.length,
        confidence: conf10x,
        stake: stake10x,
        potentialWin: Math.round(stake10x * (odds10x > 1 ? odds10x : 1)),
        description: "Elite 6 to 8-match syndicate slip spanning Europe's top leagues with high-return potential.",
        matches: canAccessPremiumTier ? legs10x : [],
      },
      ...(scope === "today"
        ? [
            {
              id: "today_top_picks_15",
              title: "Daily Top 5–15 Statistical Picks",
              badge: "TOP QUANT 5–15",
              tierTag: "STATS ONLY • ODDS-FREE",
              minTierRequired: "silver" as const,
              isLocked: !canAccessSilverTier,
              targetOdds: "STATS",
              isOddsFree: true,
              combinedOdds: oddsTodayTop15,
              matchesCount: legsTodayTop15.length,
              confidence: confTodayTop15,
              stake: stakeTodayTop15,
              potentialWin: Math.round(stakeTodayTop15 * (oddsTodayTop15 > 1 ? oddsTodayTop15 : 1)),
              description:
                "Selects the top 5–15 statistically strongest matches of today using Poisson xG, table positions, motivation, form, H2H, and major league priority — regardless of market odds availability.",
              matches: canAccessSilverTier ? legsTodayTop15 : [],
            },
          ]
        : []),
    ];

    // DECIDE WHICH SLIPS TO RETURN BASED ON SCOPE
    // - "jackpot" | "weekly" | "jackpots": EXCLUSIVELY returns the 4 ₦1,000,000+ Jackpot Accumulators!
    // - "weekend": Returns the 4 standard weekend slips (Fri 17:00 through Sun)
    // - "today": Returns the 4 standard daily slips + Today Odds-Free Top 5-15 Slip
    const activeSlips = (scope === "jackpot" || scope === "weekly" || scope === "jackpots")
      ? jackpotSlips
      : standardSlips;

    // Persist full tickets into curated_multi_bet_history for outcome tracking
    const slipsToPersist = (scope === "jackpot" || scope === "weekly" || scope === "jackpots")
      ? [
          { ...jackpotSlips[0], matches: legsWeekend1000x },
          { ...jackpotSlips[1], matches: legs7Day1000x },
          { ...jackpotSlips[2], matches: legs15Day1000x },
          { ...jackpotSlips[3], matches: legsMarathon1000x },
        ]
      : [
          { ...standardSlips[0], matches: legs2x },
          { ...standardSlips[1], matches: legs3x },
          { ...standardSlips[2], matches: legs5x },
          { ...standardSlips[3], matches: legs10x },
          ...(scope === "today" && standardSlips[4]
            ? [{ ...standardSlips[4], matches: legsTodayTop15 }]
            : []),
        ];

    persistCuratedSlips(slipsToPersist, scope, todayISO, { mondayISO, sundayISO }).catch((e) =>
      console.warn("Slip persistence background error:", e)
    );

      return {
        slips: slipsToPersist,
        todayISO,
        mondayISO,
        sundayISO,
        generatedAt: new Date().toISOString(),
        insufficientTodayMatches: insufficientTodayMatches || false,
        availableTodayCount: todayMatches.length,
        ts: Date.now(),
      };
    };

    let bundle: LivePresetBundle;
    const cachedBundle = !forceRefresh ? livePresetsCache.get(cacheKey) : undefined;
    if (cachedBundle && Date.now() - cachedBundle.ts < LIVE_PRESET_CACHE_TTL) {
      bundle = cachedBundle;
    } else {
      let inflight = !forceRefresh ? livePresetsInflight.get(cacheKey) : undefined;
      if (!inflight) {
        inflight = buildFreshBundle().then((res) => {
          if (!("errorStatus" in res)) {
            livePresetsCache.set(cacheKey, res);
          }
          return res;
        }).finally(() => {
          livePresetsInflight.delete(cacheKey);
        });
        livePresetsInflight.set(cacheKey, inflight);
      }
      const res = await inflight;
      if ("errorStatus" in res) {
        return NextResponse.json({ error: res.error }, { status: res.errorStatus });
      }
      bundle = res;
    }

    const { mondayISO, sundayISO } = bundle;

    // Run background auto-settlement continuously (throttled to avoid redundant DB scans on rapid clicks)
    if (Date.now() - lastBgAutoSettleTs > LIVE_PRESET_CACHE_TTL) {
      lastBgAutoSettleTs = Date.now();
      autoSettlePendingSlips().catch((e) =>
        console.warn("Auto-settle background error:", e)
      );
    }

    // Attach slipId, any pre-existing verified booking_codes, and any admin-trimmed overrides,
    // and enforce user-tier redaction AFTER reading shared cache (redact matches AND bookingCodes on locked slips).
    const activeSlips = bundle.slips.map((s) => {
      const hasAccess = canUserAccessCuratedTier(s.minTierRequired, userTier);
      return {
        ...s,
        isLocked: !hasAccess,
        matches: hasAccess ? s.matches : [],
      };
    });

    const slipRecordIds = activeSlips.map(
      (s) => `${s.id}_${scope}_${s.id === "longshot_1000x" ? mondayISO : todayISO}`
    );
    let dbCodesMap: Record<string, any> = {};
    let dbTrimmedMap: Record<string, { matches: PresetLeg[]; combinedOdds: number; confidence: number; stake?: number }> = {};
    if (process.env.DATABASE_URL) {
      try {
        const codeRows = await sql`
          SELECT id, booking_codes, matches, combined_odds, confidence, stake, admin_trimmed FROM curated_multi_bet_history 
          WHERE id = ANY(${slipRecordIds});
        `;
        if (codeRows && codeRows.length > 0) {
          for (const r of codeRows) {
            dbCodesMap[r.id] = r.booking_codes || {};
            if (r.admin_trimmed) {
              const parsed = Array.isArray(r.matches) ? r.matches : JSON.parse(r.matches || "[]");
              dbTrimmedMap[r.id] = {
                matches: parsed,
                combinedOdds: Number(r.combined_odds || 1),
                confidence: Number(r.confidence || 70),
                stake: Number(r.stake || 0) || undefined,
              };
            }
          }
        }
      } catch (e) {}
    }

    const enhancedSlips = activeSlips.map((s) => {
      const recId = `${s.id}_${scope}_${s.id === "longshot_1000x" ? mondayISO : todayISO}`;
      const visibleCodes = s.isLocked ? {} : (dbCodesMap[recId] || {});
      const trimmed = dbTrimmedMap[recId] || adminTrimmedCache.get(recId);
      if (trimmed) {
        const stakeVal = resolveSlipStake(trimmed.combinedOdds, trimmed.stake ?? s.stake);
        return {
          ...s,
          slipId: recId,
          bookingCodes: visibleCodes,
          combinedOdds: trimmed.combinedOdds,
          matchesCount: trimmed.matches.length,
          confidence: trimmed.confidence,
          stake: stakeVal,
          potentialWin: Math.round(stakeVal * (trimmed.combinedOdds > 1 ? trimmed.combinedOdds : 1)),
          matches: s.isLocked ? [] : trimmed.matches,
        };
      }
      return {
        ...s,
        slipId: recId,
        bookingCodes: visibleCodes,
      };
    });

    return NextResponse.json(
      {
        success: true,
        scope,
        todayDate: todayISO,
        weekRange: { mondayISO, sundayISO },
        generatedAt: bundle.generatedAt,
        userTier,
        slips: enhancedSlips,
        // Issue 1: Surfaces clearly when today's match pool is thin – never use tomorrow's fixtures
        insufficientTodayMatches: bundle.insufficientTodayMatches,
        availableTodayCount: bundle.availableTodayCount,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error: any) {
    console.error("Multi-Bet Presets GET error:", error);
    return NextResponse.json({ error: error.message || "Failed to generate preset multi-bets" }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/*  POST: 1-Click Track in Personal Portfolio (Pro / Admin Only)      */
/* ------------------------------------------------------------------ */
export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const tierSnap = await getUserTierSnapshot(sql, {
      id: session.user.id,
      email: session.user.email,
    });
    if (tierSnap.isBanned) {
      return createSuspendedResponse();
    }
    const role = tierSnap.role;
    const isProOrAdmin = tierSnap.isPremium;

    if (!isProOrAdmin) {
      return NextResponse.json(
        { error: "1-Click tracking into your performance portfolio is a Pro feature. Please upgrade to Pro." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const {
      action,
      slipId,
      stake,
      matches: payloadMatches,
      combinedOdds,
      title,
      targetOdds,
      scope: reqScope,
      excludedMatches,
      matchName,
      matchNames,
      legIndex,
      ftScore,
      forceStatus,
    } = body;

    if (action === "resettled_all_pending") {
      if (!tierSnap.isAdmin) {
        return NextResponse.json({ error: "Admin access required to re-settle slips." }, { status: 403 });
      }
      invalidatePresetAndHistoryCaches();
      await autoSettlePendingSlips();
      return NextResponse.json({
        success: true,
        message: "All pending slips re-evaluated against official FT scores.",
      });
    }

    if (action === "manual_settle_leg") {
      if (role !== "admin") {
        return NextResponse.json({ error: "Admin access required to manually settle legs." }, { status: 403 });
      }
      const sid = String(slipId || "");
      if (!sid) {
        return NextResponse.json({ error: "slipId is required." }, { status: 400 });
      }

      const rawScore = ftScore !== undefined && ftScore !== null ? String(ftScore).trim() : "";
      let normalizedScore: string | null = null;
      if (rawScore) {
        const parsed = parseFtScore(rawScore);
        if (!parsed) {
          return NextResponse.json({ error: "Invalid FT score format. Use e.g. 2-1." }, { status: 400 });
        }
        normalizedScore = `${parsed.hg}-${parsed.ag}`;
      }

      // Schema managed via /api/db/migrate
      const [slipRow] = await sql`SELECT * FROM curated_multi_bet_history WHERE id = ${sid} LIMIT 1`;
      if (!slipRow) {
        return NextResponse.json({ error: "Slip not found." }, { status: 404 });
      }

      const legs: PresetLeg[] = Array.isArray(slipRow.matches) ? slipRow.matches : JSON.parse(slipRow.matches || "[]");
      let updated = false;
      const targetKey = normalizeExcludedKey(String(matchName || ""));

      for (let i = 0; i < legs.length; i++) {
        const isTarget =
          (typeof legIndex === "number" && i === legIndex) ||
          (targetKey && normalizeExcludedKey(legs[i].match) === targetKey);
        if (!isTarget) continue;

        if (forceStatus && ["won", "lost", "pending", "postponed"].includes(String(forceStatus))) {
          legs[i].status = forceStatus;
          if (forceStatus === "pending" || forceStatus === "postponed") legs[i].ftScore = null;
          else if (normalizedScore) legs[i].ftScore = normalizedScore;
        } else if (normalizedScore) {
          legs[i].ftScore = normalizedScore;
          legs[i].status = evaluateLegOutcome(legs[i].selectedMarket, legs[i].selectedOption, normalizedScore);
        }
        updated = true;
        break;
      }

      if (!updated) {
        return NextResponse.json({ error: "Target match leg not found in slip." }, { status: 404 });
      }

      const anyLost = legs.some((l) => l.status === "lost");
      const anyPending = legs.some((l) => !l.status || l.status === "pending");
      const wonCount = legs.filter((l) => l.status === "won").length;
      const postponedCount = legs.filter((l) => l.status === "postponed").length;
      const newStatus: "pending" | "won" | "lost" | "postponed" = anyLost
        ? "lost"
        : !anyPending && wonCount > 0
        ? "won"
        : !anyPending && postponedCount === legs.length && legs.length > 0
        ? "postponed"
        : "pending";
      const settledDateVal =
        newStatus !== "pending"
          ? (slipRow.settled_date ? toSafeDateISO(slipRow.settled_date) : getLagosDateISO(0))
          : null;

      const activeLegsOdds = Number(
        legs
          .filter((l) => l.status !== "postponed")
          .reduce((acc, l) => acc * (Number(l.odds || 0) > 1 ? Number(l.odds) : 1.0), 1.0)
          .toFixed(2)
      );
      const effectiveCombinedOdds =
        postponedCount > 0 && Number(slipRow.combined_odds || 0) > 1.05
          ? activeLegsOdds
          : Number(slipRow.combined_odds || activeLegsOdds);
      const effectiveStake = resolveSlipStake(effectiveCombinedOdds, slipRow.stake);
      const effectivePotentialWin = Math.round(effectiveStake * (effectiveCombinedOdds > 1 ? effectiveCombinedOdds : 1));

      await sql`
        UPDATE curated_multi_bet_history
        SET matches = ${JSON.stringify(legs)},
            combined_odds = ${effectiveCombinedOdds},
            stake = ${effectiveStake},
            potential_win = ${effectivePotentialWin},
            status = ${newStatus},
            settled_date = ${settledDateVal},
            updated_at = NOW()
        WHERE id = ${sid}
      `;

      return NextResponse.json({
        success: true,
        slipStatus: newStatus,
        message: normalizedScore
          ? `Settled ${matchName || "leg"} with FT ${normalizedScore} (Slip: ${newStatus.toUpperCase()}).`
          : `Updated leg status (Slip: ${newStatus.toUpperCase()}).`,
      });
    }

    if (action === "regenerate_slip") {
      if (role !== "admin") {
        return NextResponse.json({ error: "Admin access required to regenerate slips." }, { status: 403 });
      }
      if (!slipId || !Array.isArray(excludedMatches) || excludedMatches.length === 0) {
        return NextResponse.json({ error: "slipId and excludedMatches are required." }, { status: 400 });
      }
      const sid = String(slipId);
      const excludedNames = excludedMatches.map(String).filter(Boolean);
      await addExcludedForSlip(sid, excludedNames);

      const excludedMap = await getExcludedMapForSlips([sid]);
      const allExcludedKeys = excludedMap.get(sid) || new Set<string>(excludedNames.map(normalizeExcludedKey));

      let slipRow: Record<string, any> | null = null;
      if (process.env.DATABASE_URL) {
        const rows = await sql`SELECT * FROM curated_multi_bet_history WHERE id = ${sid} LIMIT 1`;
        slipRow = rows?.[0] || null;
      }

      let dbLegs: PresetLeg[] = [];
      if (slipRow) {
        dbLegs = Array.isArray(slipRow.matches) ? slipRow.matches : JSON.parse(slipRow.matches || "[]");
      }
      const clientLegs: PresetLeg[] = Array.isArray(payloadMatches) ? payloadMatches : [];
      const justExcludedSet = new Set(excludedNames.map(normalizeExcludedKey));
      const dbHasExcluded = dbLegs.some((l) => justExcludedSet.has(normalizeExcludedKey(l.match)));
      const originalLegs = dbHasExcluded ? dbLegs : clientLegs.length > 0 ? clientLegs : dbLegs;

      const effectiveScope =
        reqScope ||
        (sid.includes("_weekend_") ? "weekend" : sid.includes("_jackpot_") ? "jackpot" : "today");

      const mockReq = new Request(req.url.replace("/multi-bet-presets", "/matches"));
      const matchesRes = await getMatches(mockReq);
      if (!matchesRes.ok) {
        return NextResponse.json(
          { error: "Could not fetch match pool to find replacement selections." },
          { status: 500 }
        );
      }
      const matchPayload = await matchesRes.json();
      const allMatches: any[] = matchPayload.matches || [];
      const pools = buildScopeMatchPools(allMatches, effectiveScope);
      const presetSpec = resolveSlipPresetSpec(sid, effectiveScope, pools);

      if (!presetSpec) {
        return NextResponse.json({ error: `Unrecognized slip preset '${sid}'.` }, { status: 400 });
      }

      const poolByKey: Record<typeof presetSpec.poolKey, any[]> = {
        today: pools.todayMatches,
        weekend: pools.candidateWeekend,
        sevenDay: pools.candidate7Day,
        fifteenDay: pools.candidate15Day,
        marathon: pools.finalMarathonPool,
      };
      const slipPool = poolByKey[presetSpec.poolKey] || pools.todayMatches;

      const siblingMarketsMap = new Map<string, Set<string>>();
      const addSiblingLegs = (legs: PresetLeg[]) => {
        for (const leg of legs) {
          const mk = normalizeExcludedKey(leg.match);
          const mkt = String(leg.selectedMarket || "").trim().toLowerCase();
          if (!mk || !mkt) continue;
          const normMkt =
            mkt === "o/u 1.5" || mkt === "over/under 1.5"
              ? "over 1.5"
              : mkt === "o/u 2.5" || mkt === "over/under 2.5"
              ? "over 2.5"
              : mkt === "o/u 3.5" || mkt === "over/under 3.5"
              ? "over 3.5"
              : mkt;
          const s = siblingMarketsMap.get(mk) || new Set<string>();
          s.add(normMkt);
          siblingMarketsMap.set(mk, s);
        }
      };
      const cachedScopeBundle = livePresetsCache.get(effectiveScope);
      if (cachedScopeBundle?.slips) {
        for (const s of cachedScopeBundle.slips) {
          const sRecId = `${s.id}_${effectiveScope}_${s.id === "longshot_1000x" ? cachedScopeBundle.mondayISO : cachedScopeBundle.todayISO}`;
          if (sRecId !== sid && Array.isArray(s.matches)) addSiblingLegs(s.matches);
        }
      }
      if (process.env.DATABASE_URL) {
        try {
          const todayLagos = getLagosDateISO(0);
          const siblingIds = ["banker_2x", "value_3x", "multi_5x", "mega_10x"]
            .map((id) => `${id}_${effectiveScope}_${todayLagos}`)
            .filter((id) => id !== sid);
          if (siblingIds.length > 0) {
            const sibRows = await sql`
              SELECT matches FROM curated_multi_bet_history WHERE id = ANY(${siblingIds});
            `;
            for (const r of sibRows || []) {
              const parsed = Array.isArray(r.matches) ? r.matches : JSON.parse(r.matches || "[]");
              if (Array.isArray(parsed)) addSiblingLegs(parsed);
            }
          }
        } catch (e) {}
      }

      const regenerated = regenerateSlipKeepingLegs({
        originalLegs,
        excludedMatches: excludedNames,
        allExcludedKeys,
        availableMatches: slipPool,
        presetSpec,
        existingStake: slipRow?.stake ?? stake,
        globalMatchMarketsMap: siblingMarketsMap,
      });

      if (regenerated.matches.length === 0) {
        adminTrimmedCache.delete(sid);
        invalidatePresetAndHistoryCaches();
        if (slipRow && process.env.DATABASE_URL) {
          await sql`DELETE FROM curated_multi_bet_history WHERE id = ${sid}`;
        }
        return NextResponse.json({
          success: true,
          deletedSlip: true,
          slipId: sid,
          replacedCount: 0,
          requestedCount: regenerated.requestedCount,
          message: "Excluded match(es) removed; no eligible replacements remain in this window.",
        });
      }

      const updatedLegs = regenerated.matches;
      const anyLost = updatedLegs.some((l) => l.status === "lost");
      const anyPending = updatedLegs.some((l) => !l.status || l.status === "pending");
      const wonCount = updatedLegs.filter((l) => l.status === "won").length;
      const newStatus = anyLost
        ? "lost"
        : !anyPending && wonCount > 0
        ? "won"
        : !anyPending && updatedLegs.every((l) => l.status === "postponed")
        ? "postponed"
        : "pending";
      const settledDateVal =
        newStatus !== "pending"
          ? slipRow?.settled_date
            ? toSafeDateISO(slipRow.settled_date)
            : getLagosDateISO(0)
          : null;

      adminTrimmedCache.set(sid, {
        matches: updatedLegs,
        combinedOdds: regenerated.combinedOdds,
        confidence: regenerated.confidence,
        stake: regenerated.stake,
      });
      invalidatePresetAndHistoryCaches();

      if (process.env.DATABASE_URL) {
        try {
          const rowPresetTier = String(slipRow?.preset_tier || presetSpec.targetOddsLabel || targetOdds || "2+");
          const rowScope = String(slipRow?.scope || effectiveScope);
          const rowTitle = String(slipRow?.title || presetSpec.title || title || sid);
          const rowTargetOdds = String(slipRow?.target_odds || presetSpec.targetOddsLabel || targetOdds || "2+");
          const rowCreatedDate = slipRow?.created_date ? toSafeDateISO(slipRow.created_date) : pools.todayISO;

          await sql`
            INSERT INTO curated_multi_bet_history (
              id, preset_tier, scope, title, target_odds, combined_odds, confidence, stake, potential_win, status, matches, created_date, settled_date, admin_trimmed, created_at, updated_at
            ) VALUES (
              ${sid},
              ${rowPresetTier},
              ${rowScope},
              ${rowTitle},
              ${rowTargetOdds},
              ${regenerated.combinedOdds},
              ${regenerated.confidence},
              ${regenerated.stake},
              ${regenerated.potentialWin},
              ${newStatus},
              ${JSON.stringify(updatedLegs)},
              ${rowCreatedDate},
              ${settledDateVal},
              TRUE,
              NOW(),
              NOW()
            )
            ON CONFLICT (id) DO UPDATE SET
              matches = EXCLUDED.matches,
              combined_odds = EXCLUDED.combined_odds,
              confidence = EXCLUDED.confidence,
              stake = EXCLUDED.stake,
              potential_win = EXCLUDED.potential_win,
              status = EXCLUDED.status,
              settled_date = EXCLUDED.settled_date,
              admin_trimmed = TRUE,
              updated_at = NOW();
          `;
        } catch (err) {
          console.warn("Failed to persist regenerated slip:", err);
        }
      }

      const msg =
        regenerated.replacedCount === regenerated.requestedCount
          ? `Replaced ${regenerated.replacedCount} match${regenerated.replacedCount > 1 ? "es" : ""} with new selection${regenerated.replacedCount > 1 ? "s" : ""} (${regenerated.combinedOdds}x).`
          : regenerated.replacedCount > 0
          ? `Replaced ${regenerated.replacedCount} of ${regenerated.requestedCount} match(es); no further eligible fixtures remain in this window.`
          : `Excluded ${regenerated.requestedCount} match(es), but no other eligible fixtures remain in this window to replace them.`;

      return NextResponse.json({
        success: true,
        slipId: sid,
        replacedCount: regenerated.replacedCount,
        requestedCount: regenerated.requestedCount,
        exhausted: regenerated.exhausted,
        updatedSlip: {
          slipId: sid,
          matches: updatedLegs,
          matchesCount: updatedLegs.length,
          combinedOdds: regenerated.combinedOdds,
          confidence: regenerated.confidence,
          stake: regenerated.stake,
          potentialWin: regenerated.potentialWin,
        },
        message: msg,
      });
    }

    if (action === "remove_match_from_slip") {
      if (role !== "admin") {
        return NextResponse.json({ error: "Admin access required to remove matches from slips." }, { status: 403 });
      }
      const sid = String(slipId || "");
      const namesToRemove: string[] = Array.isArray(matchNames)
        ? matchNames.map(String).filter(Boolean)
        : matchName
        ? [String(matchName)]
        : [];
      if (!sid || namesToRemove.length === 0) {
        return NextResponse.json({ error: "slipId and matchName(s) are required." }, { status: 400 });
      }

      await addExcludedForSlip(sid, namesToRemove);
      const removeKeys = new Set(namesToRemove.map(normalizeExcludedKey));

      // Schema managed via /api/db/migrate
      const [slipRow] = await sql`SELECT * FROM curated_multi_bet_history WHERE id = ${sid} LIMIT 1`;

      let currentLegs: PresetLeg[] = [];
      let rowStake = Number(stake || 1000);
      if (slipRow) {
        currentLegs = Array.isArray(slipRow.matches) ? slipRow.matches : JSON.parse(slipRow.matches || "[]");
        rowStake = Number(slipRow.stake || rowStake);
      } else if (Array.isArray(payloadMatches)) {
        currentLegs = payloadMatches;
      }

      const remaining = currentLegs.filter((leg) => !removeKeys.has(normalizeExcludedKey(leg.match)));

      if (remaining.length === 0) {
        adminTrimmedCache.delete(sid);
        if (slipRow) {
          await sql`DELETE FROM curated_multi_bet_history WHERE id = ${sid}`;
        }
        return NextResponse.json({
          success: true,
          deletedSlip: true,
          message: "All matches removed; slip deleted.",
        });
      }

      const newOdds = Number(
        remaining
          .filter((l) => l.status !== "postponed")
          .reduce((acc, l) => acc * (Number(l.odds || 0) > 1 ? Number(l.odds) : 1), 1)
          .toFixed(2)
      );
      const newConf = Math.round(remaining.reduce((acc, l) => acc + Number(l.confidence || 70), 0) / remaining.length);
      rowStake = resolveSlipStake(newOdds, slipRow?.stake ?? stake);
      const newPotentialWin = Math.round(rowStake * (newOdds > 1 ? newOdds : 1));

      const anyLost = remaining.some((l) => l.status === "lost");
      const anyPending = remaining.some((l) => !l.status || l.status === "pending");
      const wonRem = remaining.filter((l) => l.status === "won").length;
      const newStatus = anyLost
        ? "lost"
        : !anyPending && wonRem > 0
        ? "won"
        : !anyPending && remaining.every((l) => l.status === "postponed")
        ? "postponed"
        : "pending";
      const settledDateVal =
        newStatus !== "pending"
          ? (slipRow?.settled_date ? toSafeDateISO(slipRow.settled_date) : getLagosDateISO(0))
          : null;

      adminTrimmedCache.set(sid, { matches: remaining, combinedOdds: newOdds, confidence: newConf, stake: rowStake });
      invalidatePresetAndHistoryCaches();

      if (slipRow) {
        await sql`
          UPDATE curated_multi_bet_history
          SET matches = ${JSON.stringify(remaining)},
              combined_odds = ${newOdds},
              stake = ${rowStake},
              confidence = ${newConf},
              potential_win = ${newPotentialWin},
              status = ${newStatus},
              settled_date = ${settledDateVal},
              admin_trimmed = TRUE,
              updated_at = NOW()
          WHERE id = ${sid}
        `;
      }

      return NextResponse.json({
        success: true,
        remainingCount: remaining.length,
        combinedOdds: newOdds,
        message: `Removed ${namesToRemove.length} match(es) from slip. Odds updated to ${newOdds}x.`,
      });
    }

    if (action === "delete_slip") {
      if (role !== "admin") {
        return NextResponse.json({ error: "Admin access required to delete slips." }, { status: 403 });
      }
      const sid = String(slipId || "");
      if (!sid) {
        return NextResponse.json({ error: "slipId is required." }, { status: 400 });
      }
      adminTrimmedCache.delete(sid);
      invalidatePresetAndHistoryCaches();
      // Schema managed via /api/db/migrate
      await sql`DELETE FROM curated_multi_bet_history WHERE id = ${sid}`;
      return NextResponse.json({ success: true, message: "Slip deleted." });
    }

    if (action === "track_personal") {
      // Schema managed via /api/db/migrate

      // Retrieve slip legs either from DB or direct payload
      let legs: PresetLeg[] = [];
      let totalOdds = Number(combinedOdds || 0);

      const [slipRow] = await sql`
        SELECT * FROM curated_multi_bet_history WHERE id = ${slipId} LIMIT 1
      `;

      if (slipRow) {
        legs = Array.isArray(slipRow.matches) ? slipRow.matches : JSON.parse(slipRow.matches);
        totalOdds = Number(slipRow.combined_odds || totalOdds);
      } else if (Array.isArray(payloadMatches) && payloadMatches.length > 0) {
        legs = payloadMatches;
      }

      if (!legs.length) {
        return NextResponse.json({ error: "Slip matches not found to track." }, { status: 404 });
      }

      if (!totalOdds || totalOdds <= 1) {
        const activeLegsProduct = legs
          .filter((l) => l.status !== "postponed")
          .reduce((acc, l) => acc * (Number(l.odds || 0) > 1 ? Number(l.odds) : 1.0), 1.0);
        totalOdds = Number(activeLegsProduct.toFixed(2));
      }

      const ticketStake = resolveSlipStake(totalOdds, slipRow?.stake ?? stake);
      const ticketCode = `CURATED-${Date.now().toString(36).toUpperCase()}`;

      // Insert legs into user_performance_tracking
      for (const leg of legs) {
        const predictionLabel = `${leg.selectedMarket} - ${leg.selectedOption}`;
        const legOdds = Number(leg.odds || 0) > 1 ? Number(leg.odds) : 1.0;
        await sql`
          INSERT INTO user_performance_tracking (
            user_id,
            match_name,
            league,
            prediction,
            status,
            match_date,
            ticket_code,
            ticket_is_shared,
            ticket_total_odds,
            ticket_stake,
            selection_odds
          ) VALUES (
            ${session.user.id},
            ${leg.match},
            ${leg.league},
            ${predictionLabel},
            ${leg.status || "pending"},
            ${leg.date || getLagosDateISO(0)},
            ${ticketCode},
            false,
            ${totalOdds},
            ${ticketStake},
            ${legOdds}
          )
        `;
      }

      return NextResponse.json({
        success: true,
        message: `Slip successfully logged into your Personal Portfolio as Ticket ${ticketCode}!`,
        ticketCode,
      });
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error: any) {
    console.error("POST multi-bet-presets error:", error);
    return NextResponse.json({ error: error.message || "Failed to track ticket" }, { status: 500 });
  }
}
