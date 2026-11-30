import { NextResponse } from "next/server";
import sql from "../../utils/sql";
import { auth } from "@/auth";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";

// ─── helpers ─────────────────────────────────────────────────────────────────

const parsePct = (v: any): number => {
  const n = parseFloat(String(v ?? "0").replace(/%/, ""));
  if (isNaN(n)) return 0;
  return n <= 1.0 ? n * 100 : n;
};

const INSIGHTS_BASE_TTL = 30 * 60 * 1000;
const INSIGHTS_RESP_TTL = 15 * 60 * 1000;
const MAX_RESP_CACHE_ENTRIES = 40;

let baseDataCache: {
  today: string;
  teams: any[];
  oddsMap: Map<string, any>;
  ts: number;
  inflight: Promise<{ today: string; teams: any[]; oddsMap: Map<string, any> }> | null;
} = { today: "", teams: [], oddsMap: new Map(), ts: 0, inflight: null };

const insightsRespCache = new Map<string, { payload: any; ts: number }>();

async function loadInsightsBaseData(today: string) {
  const [rows, upcomingMatches] = await Promise.all([
    sql`SELECT country, league, team, gp, gs, gc, pts, gd, sn, win_rate, market_stats FROM league_table_cache`,
    sql`
      SELECT
        home_team,
        away_team,
        raw_data->>'homeOdds' AS home_odds,
        raw_data->>'drawOdds' AS draw_odds,
        raw_data->>'awayOdds' AS away_odds,
        raw_data->>'o15Odds' AS o15_odds,
        raw_data->>'u15Odds' AS u15_odds,
        raw_data->>'o25Odds' AS o25_odds,
        raw_data->>'u25Odds' AS u25_odds,
        raw_data->>'o35Odds' AS o35_odds,
        raw_data->>'u35Odds' AS u35_odds,
        raw_data->>'o45Odds' AS o45_odds,
        raw_data->>'u45Odds' AS u45_odds,
        raw_data->>'bttsYesOdds' AS btts_yes_odds,
        raw_data->>'bttsNoOdds' AS btts_no_odds
      FROM matches_cache
      WHERE match_date >= ${today}::date AND raw_data IS NOT NULL
      ORDER BY match_date ASC
    `,
  ]);

  const teams = rows.map((r: any) => {
    let ms = r.market_stats;
    if (typeof ms === "string" && ms) { try { ms = JSON.parse(ms); } catch (_) {} }
    return { ...r, market_stats: ms || {} };
  });

  const oddsMap = new Map<string, any>();
  for (const m of upcomingMatches) {
    const key = `${m.home_team?.trim().toLowerCase()}|${m.away_team?.trim().toLowerCase()}`;
    if (!oddsMap.has(key)) {
      oddsMap.set(key, {
        homeOdds: m.home_odds,
        drawOdds: m.draw_odds,
        awayOdds: m.away_odds,
        o15Odds: m.o15_odds,
        u15Odds: m.u15_odds,
        o25Odds: m.o25_odds,
        u25Odds: m.u25_odds,
        o35Odds: m.o35_odds,
        u35Odds: m.u35_odds,
        o45Odds: m.o45_odds,
        u45Odds: m.u45_odds,
        bttsYesOdds: m.btts_yes_odds,
        bttsNoOdds: m.btts_no_odds,
      });
    }
  }

  return { today, teams, oddsMap };
}

/** Pick whichever of home/away next game is soonest. Returns null if neither has data. */
function pickSoonestGame(
  hOpponent: string, hDate: string,
  aOpponent: string, aDate: string
): { opponent: string; date: string; isHome: boolean } | null {
  const hValid = !!(hOpponent && hDate);
  const aValid = !!(aOpponent && aDate);
  if (!hValid && !aValid) return null;
  if (hValid && !aValid) return { opponent: hOpponent, date: hDate, isHome: true };
  if (!hValid && aValid) return { opponent: aOpponent, date: aDate, isHome: false };
  return hDate <= aDate
    ? { opponent: hOpponent, date: hDate, isHome: true }
    : { opponent: aOpponent, date: aDate, isHome: false };
}

/** Deterministic confidence score 0-100. No AI. */
function calcConfidence(teamGp: number, teamStat: number, oppGp: number): number {
  const sampleScore    = Math.min(teamGp / 20, 1) * 35;
  const signalScore    = (Math.abs(teamStat - 50) / 50) * 35;
  const oppSampleScore = Math.min(oppGp / 20, 1) * 30;
  return Math.round(Math.min(100, sampleScore + signalScore + oppSampleScore));
}

// ─── route ───────────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  try {
    const sessionResponse = await auth();
    const user = sessionResponse?.user;
    const snap = user
      ? await getUserTierSnapshot(sql, { id: user.id, email: user.email })
      : null;
    if (snap?.isBanned) {
      return createSuspendedResponse();
    }
    if (!snap?.isPremium) {
      return NextResponse.json(
        { success: false, error: "premium_required" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } }
      );
    }

    const { searchParams } = new URL(request.url);
    const minGames  = parseInt(searchParams.get("minGames") || "4", 10);
    const split     = searchParams.get("split")     || "overall";
    const startDate = searchParams.get("startDate") || "";
    const endDate   = searchParams.get("endDate")   || "";
    const minPrediction = parseInt(searchParams.get("minPrediction") || "0", 10);
    const minConfidence = parseInt(searchParams.get("minConfidence") || "0", 10);
    const minOdds = parseFloat(searchParams.get("minOdds") || "0");
    const showWithOddsOnly = searchParams.get("showWithOddsOnly") === "true";

    const today = new Date().toISOString().split("T")[0];
    const respKey = `${today}|${minGames}|${split}|${startDate}|${endDate}|${minPrediction}|${minConfidence}|${minOdds}|${showWithOddsOnly}`;
    const now = Date.now();
    const cachedResp = insightsRespCache.get(respKey);
    if (cachedResp && now - cachedResp.ts < INSIGHTS_RESP_TTL) {
      return NextResponse.json(cachedResp.payload, {
        headers: { "Cache-Control": "private, max-age=300" },
      });
    }

    // 1 & 2. Cached base team & odds snapshots (reduces repeated full-table Neon reads on filter changes)
    let baseData: { today: string; teams: any[]; oddsMap: Map<string, any> };
    if (baseDataCache.today === today && baseDataCache.teams.length > 0 && now - baseDataCache.ts < INSIGHTS_BASE_TTL) {
      baseData = { today: baseDataCache.today, teams: baseDataCache.teams, oddsMap: baseDataCache.oddsMap };
    } else {
      if (!baseDataCache.inflight) {
        baseDataCache.inflight = loadInsightsBaseData(today).then((d) => {
          baseDataCache.today = d.today;
          baseDataCache.teams = d.teams;
          baseDataCache.oddsMap = d.oddsMap;
          baseDataCache.ts = Date.now();
          return d;
        }).finally(() => {
          baseDataCache.inflight = null;
        });
      }
      baseData = await baseDataCache.inflight;
    }
    const { teams, oddsMap } = baseData;

    // 3. Optional date filter using sheet next-match dates
    let dateFilterTeamSet: Set<string> | null = null;
    if (startDate || endDate) {
      const start = startDate || today;
      const end   = endDate   || "2099-12-31";
      dateFilterTeamSet = new Set<string>();
      for (const t of teams) {
        const ms    = t.market_stats;
        const hDate = ms.Next_H_Game_Date || "";
        const aDate = ms.Next_A_Game_Date || "";
        const inRange = (d: string) => d && d >= start && d <= end;
        if (inRange(hDate) || inRange(aDate)) {
          dateFilterTeamSet.add(`${t.team?.trim().toLowerCase()}|${t.league?.trim().toLowerCase()}`);
        }
      }
    }

    // 4. Stat helpers
    const keySuffix  = split === "home" ? "_HOME" : split === "away" ? "_AWAY" : "_ALL";
    const getStat    = (t: any, base: string) => parsePct(t.market_stats[`${base}${keySuffix}`]);
    const getInverse = (t: any, base: string) => 100 - parsePct(t.market_stats[`${base}${keySuffix}`]);
    const getGp      = (t: any) =>
      split === "home" ? parseInt(t.market_stats.GP_HOME || "0", 10) || 0 :
      split === "away" ? parseInt(t.market_stats.GP_AWAY || "0", 10) || 0 :
      parseInt(t.gp || "0", 10) || 0;

    // 5. Filter valid teams
    const validTeams = teams.filter((t: any) => {
      if (getGp(t) < minGames) return false;
      if (dateFilterTeamSet) {
        const key = `${t.team?.trim().toLowerCase()}|${t.league?.trim().toLowerCase()}`;
        if (!dateFilterTeamSet.has(key)) return false;
      }
      return true;
    });

    // 6. Build top-15 for teams
    const teamDict = new Map<string, any>();
    for (const t of teams) {
      teamDict.set(t.team?.trim().toLowerCase(), t);
    }
    const getTop15 = (
      getValue:    (t: any) => number,
      isAsc:       boolean = false,
      gpOverride?: (t: any) => number,
      marketKey?:  string,
      baseStatKey?: string
    ) => {
      const mapped = validTeams.map((t: any) => {
        const ms = t.market_stats;

        const nextMatch = pickSoonestGame(
          ms.NEXT_H_Game_Against || "", ms.Next_H_Game_Date    || "",
          ms.NEXT_A_Game_Against || "", ms.Next_A_Game_Date    || ""
        );
        const nextHomeFixture = ms.NEXT_H_Game_Against
          ? { opponent: ms.NEXT_H_Game_Against, date: ms.Next_H_Game_Date || "" } : null;
        const nextAwayFixture = ms.NEXT_A_Game_Against
          ? { opponent: ms.NEXT_A_Game_Against, date: ms.Next_A_Game_Date || "" } : null;

        let opponentStatValue: number | null = null;
        let opponentGp: number | null        = null;
        let prediction: number | null        = null;
        let confidence: number | null        = null;
        let odds: any                        = null;
        let nextOpponent: string | null      = null;
        let nextDate: string | null          = null;
        let isHome                           = false;

        if (nextMatch) {
          nextOpponent = nextMatch.opponent;
          nextDate     = nextMatch.date;
          isHome       = nextMatch.isHome;
          const oppName    = nextOpponent.trim().toLowerCase();
          const oppTeamObj: any = teamDict.get(oppName);

          if (oppTeamObj && baseStatKey) {
            let tVal = NaN, oVal = NaN, calcPred = true;

            if (baseStatKey === "Home_Win" || baseStatKey === "Worst_Home") {
              if (!isHome) calcPred = false;
              else { tVal = parsePct(ms.Home_Win); oVal = parsePct(oppTeamObj.market_stats.AWAY_LOST); }
            } else if (baseStatKey === "Away_Win" || baseStatKey === "Worst_Away") {
              if (isHome) calcPred = false;
              else { tVal = parsePct(ms.Away_Win); oVal = parsePct(oppTeamObj.market_stats.HOME_LOST); }
            } else if (baseStatKey === "HOME_DRAW") {
              if (!isHome) calcPred = false;
              else { tVal = parsePct(ms.HOME_DRAW); oVal = parsePct(oppTeamObj.market_stats.AWAY_DRAW); }
            } else if (baseStatKey === "AWAY_DRAW") {
              if (isHome) calcPred = false;
              else { tVal = parsePct(ms.AWAY_DRAW); oVal = parsePct(oppTeamObj.market_stats.HOME_DRAW); }
            } else if (baseStatKey.includes("HGS")) {
              if (!isHome) calcPred = false;
              else {
                const ok = baseStatKey.replace("HGS", "AGC");
                tVal = parsePct(ms[baseStatKey] ?? ms[baseStatKey.replace("_15","_1.5")]);
                oVal = parsePct(oppTeamObj.market_stats[ok] ?? oppTeamObj.market_stats[ok.replace("_15","_1.5")]);
              }
            } else if (baseStatKey.includes("HGC")) {
              if (!isHome) calcPred = false;
              else {
                const ok = baseStatKey.replace("HGC", "AGS");
                tVal = parsePct(ms[baseStatKey] ?? ms[baseStatKey.replace("_15","_1.5")]);
                oVal = parsePct(oppTeamObj.market_stats[ok] ?? oppTeamObj.market_stats[ok.replace("_15","_1.5")]);
              }
            } else if (baseStatKey.includes("AGS")) {
              if (isHome) calcPred = false;
              else {
                const ok = baseStatKey.replace("AGS", "HGC");
                tVal = parsePct(ms[baseStatKey] ?? ms[baseStatKey.replace("_15","_1.5")]);
                oVal = parsePct(oppTeamObj.market_stats[ok] ?? oppTeamObj.market_stats[ok.replace("_15","_1.5")]);
              }
            } else if (baseStatKey.includes("AGC")) {
              if (isHome) calcPred = false;
              else {
                const ok = baseStatKey.replace("AGC", "HGS");
                tVal = parsePct(ms[baseStatKey] ?? ms[baseStatKey.replace("_15","_1.5")]);
                oVal = parsePct(oppTeamObj.market_stats[ok] ?? oppTeamObj.market_stats[ok.replace("_15","_1.5")]);
              }
            } else if (baseStatKey === "FTS" || baseStatKey === "CS") {
              const tv = split === "overall" ? "_ALL" : isHome ? "_HOME" : "_AWAY";
              const ov = split === "overall" ? "_ALL" : isHome ? "_AWAY" : "_HOME";
              if (baseStatKey === "FTS") {
                tVal = parsePct(ms[`FTS${tv}`]); oVal = parsePct(oppTeamObj.market_stats[`CS${ov}`]);
              } else {
                tVal = parsePct(ms[`CS${tv}`]); oVal = parsePct(oppTeamObj.market_stats[`FTS${ov}`]);
              }
              if (marketKey?.startsWith("N")) { tVal = 100 - tVal; oVal = 100 - oVal; }
            } else {
              const tv   = split === "overall" ? "_ALL" : isHome ? "_HOME" : "_AWAY";
              const ov   = split === "overall" ? "_ALL" : isHome ? "_AWAY" : "_HOME";
              const rawT = parsePct(ms[`${baseStatKey}${tv}`]);
              const rawO = parsePct(oppTeamObj.market_stats[`${baseStatKey}${ov}`]);
              const inv  = marketKey?.startsWith("U") || marketKey?.startsWith("N");
              if (marketKey && marketKey.match(/^[OU]\d5$/) && (!baseStatKey || (!baseStatKey.includes("HG") && !baseStatKey.includes("AG")))) {
                const tFts = parsePct(ms[`FTS${tv}`]);
                const oFts = parsePct(oppTeamObj.market_stats[`FTS${ov}`]);
                const tCs = parsePct(ms[`CS${tv}`]);
                const oCs = parsePct(oppTeamObj.market_stats[`CS${ov}`]);
                if (!inv) {
                  tVal = (rawT + (100 - tFts)) / 2;
                  oVal = (rawO + (100 - oFts)) / 2;
                } else {
                  tVal = ((100 - rawT) + tCs) / 2;
                  oVal = ((100 - rawO) + oCs) / 2;
                }
              } else if (marketKey === "BTTS" || marketKey === "NBTTS") {
                const tFts = parsePct(ms[`FTS${tv}`]);
                const oFts = parsePct(oppTeamObj.market_stats[`FTS${ov}`]);
                const tCs = parsePct(ms[`CS${tv}`]);
                const oCs = parsePct(oppTeamObj.market_stats[`CS${ov}`]);
                
                const tScorePotential = ((100 - tFts) + (100 - oCs)) / 2;
                const oScorePotential = ((100 - oFts) + (100 - tCs)) / 2;
                
                if (marketKey === "BTTS") {
                  tVal = (rawT + tScorePotential) / 2;
                  oVal = (rawO + oScorePotential) / 2;
                } else {
                  tVal = ((100 - rawT) + (100 - tScorePotential)) / 2;
                  oVal = ((100 - rawO) + (100 - oScorePotential)) / 2;
                }
              } else {
                tVal = inv ? 100 - rawT : rawT;
                oVal = inv ? 100 - rawO : rawO;
              }
            }

            if (calcPred && !isNaN(tVal) && !isNaN(oVal)) {
              opponentStatValue = oVal;
              prediction        = (tVal + oVal) / 2;
              const tGp  = gpOverride ? gpOverride(t) : getGp(t);
              const oGp  = parseInt(oppTeamObj.market_stats[isHome ? "GP_AWAY" : "GP_HOME"] || "0", 10) || 0;
              opponentGp = oGp;
              confidence = calcConfidence(tGp, tVal, oGp);
            } else {
              opponentStatValue = NaN;
              prediction        = NaN;
            }

            if (marketKey) {
              const hLc = isHome ? t.team?.trim().toLowerCase() : oppName;
              const aLc = isHome ? oppName : t.team?.trim().toLowerCase();
              const ro  = oddsMap.get(`${hLc}|${aLc}`) || {};
              if (marketKey === "BTTS") odds = ro.bttsYesOdds || ro.bttsOdds;
              else if (marketKey === "NBTTS") odds = ro.bttsNoOdds;
              else if (marketKey === "O15") odds = ro.o15Odds;
              else if (marketKey === "U15") odds = ro.u15Odds;
              else if (marketKey === "O25") odds = ro.o25Odds;
              else if (marketKey === "U25") odds = ro.u25Odds;
              else if (marketKey === "O35") odds = ro.o35Odds;
              else if (marketKey === "U35") odds = ro.u35Odds;
              else if (marketKey === "O45") odds = ro.o45Odds;
              else if (marketKey === "U45") odds = ro.u45Odds;
              else if (marketKey === "HOME_WIN") odds = ro.homeOdds;
              else if (marketKey === "AWAY_WIN") odds = ro.awayOdds;
              else if (marketKey === "DRAW") odds = ro.drawOdds;
            }
          }
        }

        // Derive trend from form string
        const formStr = String(t.market_stats.Overall_Form || t.market_stats.Home_Form || t.market_stats.Away_Form || '').toUpperCase();
        const trend = formStr.split('').filter(c => c === 'W' || c === 'L' || c === 'D').slice(0, 5).map(c => c === 'W' ? 1 : c === 'D' ? 0.5 : 0);
        // If trend has fewer than 3 points, pad with the current value proxy
        while (trend.length < 3) trend.unshift(trend[0] ?? 0.5);

        return {
          team: t.team, league: t.league, country: t.country,
          value: getValue(t),
          gp: gpOverride ? gpOverride(t) : getGp(t),
          nextOpponent, nextDate, isHome,
          nextHomeFixture, nextAwayFixture,
          opponentStatValue, opponentGp, prediction, confidence, odds,
          trend,
        };
      });

      const filtered = mapped.filter((item: any) => {
        if (item.gp < minGames) {
          return false;
        }
        if (showWithOddsOnly || minOdds > 1.0) {
          const oddsVal = parseFloat(item.odds);
          const threshold = minOdds > 1.0 ? minOdds : 1.0001; // 1.0001 to ensure odds > 1.0 when "Has Odds" is selected
          if (!item.odds || isNaN(oddsVal) || oddsVal < threshold) {
            return false;
          }
        }
        if (minPrediction > 0) {
          if (item.prediction == null || isNaN(item.prediction) || Math.round(item.prediction) < minPrediction) {
            return false;
          }
        }
        if (minConfidence > 0) {
          if (item.confidence == null || item.confidence < minConfidence) {
            return false;
          }
        }
        return true;
      });

      filtered.sort((a: any, b: any) => isAsc ? a.value - b.value : b.value - a.value);

      return filtered.slice(0, 15);
    };

    // 7. Team data
    const gpHome = (t: any) => parseInt(t.market_stats.GP_HOME || "0", 10) || 0;
    const gpAway = (t: any) => parseInt(t.market_stats.GP_AWAY || "0", 10) || 0;

    const teamData = {
      btts:       getTop15(t => getStat(t,"BTTS"),    false, undefined, "BTTS",  "BTTS"),
      nbtts:      getTop15(t => getInverse(t,"BTTS"), false, undefined, "NBTTS", "BTTS"),
      o15:        getTop15(t => getStat(t,"O15"),     false, undefined, "O15",   "O15"),
      u15:        getTop15(t => getInverse(t,"O15"),  false, undefined, "U15",   "O15"),
      o25:        getTop15(t => getStat(t,"O25"),     false, undefined, "O25",   "O25"),
      u25:        getTop15(t => getInverse(t,"O25"),  false, undefined, "U25",   "O25"),
      o35:        getTop15(t => getStat(t,"O35"),     false, undefined, "O35",   "O35"),
      u35:        getTop15(t => getInverse(t,"O35"),  false, undefined, "U35",   "O35"),
      o45:        getTop15(t => getStat(t,"O45"),     false, undefined, "O45",   "O45"),
      u45:        getTop15(t => getInverse(t,"O45"),  false, undefined, "U45",   "O45"),
      fts:        getTop15(t => getStat(t,"FTS"),     false, undefined, undefined, "FTS"),
      nfts:       getTop15(t => getInverse(t,"FTS"),  false, undefined, undefined, "FTS"),
      cleanSheet: getTop15(t => getStat(t,"CS"),      false, undefined, undefined, "CS"),
      bestHome:   getTop15(t => parsePct(t.market_stats.Home_Win), false, gpHome, "HOME_WIN", "Home_Win"),
      worstHome:  getTop15(t => parsePct(t.market_stats.Home_Win), true,  gpHome, "AWAY_WIN", "Worst_Home"),
      bestAway:   getTop15(t => parsePct(t.market_stats.Away_Win), false, gpAway, "AWAY_WIN", "Away_Win"),
      worstAway:  getTop15(t => parsePct(t.market_stats.Away_Win), true,  gpAway, "HOME_WIN", "Worst_Away"),
      homeDraw:   getTop15(t => parsePct(t.market_stats.HOME_DRAW), false, gpHome, "DRAW", "HOME_DRAW"),
      awayDraw:   getTop15(t => parsePct(t.market_stats.AWAY_DRAW), false, gpAway, "DRAW", "AWAY_DRAW"),
      hgsO15:     getTop15(t => parsePct(t.market_stats.HGS_Over_15 ?? t.market_stats["HGS_Over_1.5"]), false, gpHome, "O15", "HGS_Over_15"),
      hgcO15:     getTop15(t => parsePct(t.market_stats.HGC_Over_15 ?? t.market_stats["HGC_Over_1.5"]), false, gpHome, "O15", "HGC_Over_15"),
      agsO15:     getTop15(t => parsePct(t.market_stats.AGS_Over_15 ?? t.market_stats["AGS_Over_1.5"]), false, gpAway, "O15", "AGS_Over_15"),
      agcO15:     getTop15(t => parsePct(t.market_stats.AGC_Over_15 ?? t.market_stats["AGC_Over_1.5"]), false, gpAway, "O15", "AGC_Over_15"),
    };

    // 8. League data
    const leaguesMap: Record<string, any[]> = {};
    validTeams.forEach((t: any) => {
      if (!leaguesMap[t.league]) leaguesMap[t.league] = [];
      leaguesMap[t.league].push(t);
    });
    const validLeagues = Object.entries(leaguesMap)
      .filter(([_, lTeams]) => lTeams.length >= 4)
      .map(([leagueName, lTeams]: [string, any[]]) => {
        const avg = (fn: (t: any) => number) => lTeams.reduce((s, t) => s + fn(t), 0) / lTeams.length;
        return {
          league: leagueName, country: lTeams[0].country, teamsCount: lTeams.length,
          gp: Math.floor(lTeams.reduce((s, t) => s + getGp(t), 0) / 2),
          btts: avg(t => getStat(t,"BTTS")),      nbtts: avg(t => getInverse(t,"BTTS")),
          o15:  avg(t => getStat(t,"O15")),        u15:   avg(t => getInverse(t,"O15")),
          o25:  avg(t => getStat(t,"O25")),        u25:   avg(t => getInverse(t,"O25")),
          o35:  avg(t => getStat(t,"O35")),        u35:   avg(t => getInverse(t,"O35")),
          o45:  avg(t => getStat(t,"O45")),        u45:   avg(t => getInverse(t,"O45")),
          fts:  avg(t => getStat(t,"FTS")),        nfts:  avg(t => getInverse(t,"FTS")),
          cleanSheet: avg(t => getStat(t,"CS")),
          hgsO15: avg(t => parsePct(t.market_stats.HGS_Over_15 ?? t.market_stats["HGS_Over_1.5"])),
          hgcO15: avg(t => parsePct(t.market_stats.HGC_Over_15 ?? t.market_stats["HGC_Over_1.5"])),
          agsO15: avg(t => parsePct(t.market_stats.AGS_Over_15 ?? t.market_stats["AGS_Over_1.5"])),
          agcO15: avg(t => parsePct(t.market_stats.AGC_Over_15 ?? t.market_stats["AGC_Over_1.5"])),
          homeDraw: avg(t => parsePct(t.market_stats.HOME_DRAW)),
          awayDraw: avg(t => parsePct(t.market_stats.AWAY_DRAW)),
          bestHome: avg(t => parsePct(t.market_stats.Home_Win)),
          bestAway: avg(t => parsePct(t.market_stats.Away_Win)),
        };
      });

    const top15L = (key: string, asc = false) =>
      [...validLeagues].sort((a,b) => asc ? (a as any)[key]-(b as any)[key] : (b as any)[key]-(a as any)[key])
        .slice(0,15).map(l => ({ team: l.league, league: l.league, country: l.country, value: (l as any)[key], gp: l.gp }));

    const leagueData = {
      btts: top15L("btts"),   nbtts: top15L("nbtts"),
      o15:  top15L("o15"),    u15:   top15L("u15"),
      o25:  top15L("o25"),    u25:   top15L("u25"),
      o35:  top15L("o35"),    u35:   top15L("u35"),
      o45:  top15L("o45"),    u45:   top15L("u45"),
      fts:  top15L("fts"),    nfts:  top15L("nfts"),
      cleanSheet: top15L("cleanSheet"),
      hgsO15: top15L("hgsO15"), hgcO15: top15L("hgcO15"),
      agsO15: top15L("agsO15"), agcO15: top15L("agcO15"),
      homeDraw: top15L("homeDraw"), awayDraw: top15L("awayDraw"),
      bestHome: top15L("bestHome"), bestAway: top15L("bestAway"),
    };

    const resultPayload = { success: true, data: { team: teamData, league: leagueData } };
    if (insightsRespCache.size >= MAX_RESP_CACHE_ENTRIES) {
      const oldestKey = insightsRespCache.keys().next().value;
      if (oldestKey) insightsRespCache.delete(oldestKey);
    }
    insightsRespCache.set(respKey, { payload: resultPayload, ts: Date.now() });

    void warmTelegramAlertConfig().catch(() => {});

    return NextResponse.json(resultPayload, {
      headers: { "Cache-Control": "private, max-age=300" },
    });
  } catch (error: any) {
    console.error("Insights error:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      title: outage ? "Insights DB Reconnecting" : "Insights Endpoint Error",
      message: error?.message || String(error || "Unknown error"),
      path: "/api/stats/insights",
      statusCode: outage ? 503 : 500,
      details: error?.stack,
    });
    return NextResponse.json(
      {
        success: false,
        code: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
        error: outage
          ? "Insights engine is temporarily reconnecting. Please try again shortly."
          : "Failed to compute insights.",
      },
      { status: outage ? 503 : 500 }
    );
  }
}
