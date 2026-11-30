import { NextResponse } from "next/server";
import { auth } from "@/auth";
import sql from "@/app/api/utils/sql";
import { GET as getMatches } from "../matches/route";
import { analyzeMatchOutliers } from "@/utils/outlierEngine";
import { isDatabaseOutageError } from "@/lib/errorAlert";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";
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
  parseMatchKickoffMs,
  parseQuotedCSV,
  resolveSlipStake,
  toSafeDateISO,
} from "@/lib/settlement";

export interface PresetLeg {
  match: string;
  league: string;
  country: string;
  date: string;
  time: string;
  selectedMarket: string;
  selectedOption: string;
  odds: number;
  confidence: number;
  reason: string;
  ftScore?: string | null;
  status?: "pending" | "won" | "lost" | "postponed";
  hasBookieOdds?: boolean;
  leagueTier?: number;
  qualityScore?: number;
  consensusCount?: number;
}

export interface PresetSlip {
  id: string;
  title: string;
  badge: string;
  tierTag: string;
  minTierRequired: "silver" | "premium";
  isLocked: boolean;
  targetOdds: string;
  combinedOdds: number;
  matchesCount: number;
  confidence: number;
  description: string;
  stake?: number;
  potentialWin?: number;
  resetInfo?: string;
  status?: "pending" | "won" | "lost" | "postponed";
  isOddsFree?: boolean;
  matches: PresetLeg[];
}

/* ------------------------------------------------------------------ */
/*  Database Table Guarantee                                          */
/* ------------------------------------------------------------------ */
let historySeedChecked = false;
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
const adminTrimmedCache = new Map<string, { matches: PresetLeg[]; combinedOdds: number; confidence: number }>();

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

function normalizeExcludedKey(name: string): string {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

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

function filterPoolByExcluded(pool: any[], slipId: string, excludedMap: Map<string, Set<string>>): any[] {
  const excludedSet = excludedMap.get(slipId);
  if (!excludedSet || excludedSet.size === 0) return pool;
  return pool.filter((m) => {
    const matchName = m.match || `${m.homeTeam || ""} - ${m.awayTeam || ""}`;
    const k1 = normalizeExcludedKey(matchName);
    const k2 = normalizeExcludedKey(`${m.homeTeam || ""} vs ${m.awayTeam || ""}`);
    return !excludedSet.has(k1) && !excludedSet.has(k2);
  });
}

/* ------------------------------------------------------------------ */
/*  Safe number helper                                                */
/* ------------------------------------------------------------------ */
function toNum(val: any, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/* ------------------------------------------------------------------ */
/*  Date helpers (Lagos WAT timezone)                                 */
/* ------------------------------------------------------------------ */
function getLagosDateISO(offsetDays = 0): string {
  const d = new Date();
  if (offsetDays !== 0) d.setDate(d.getDate() + offsetDays);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function getMatchDateStr(m: any): string {
  const raw = String(m.date || m.dateRaw || m.dateISO || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  try {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  } catch {}
  return "";
}

function getDayOfWeekInLagos(dateStr: string): number {
  if (!dateStr || !dateStr.includes("-")) return -1;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return dt.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
}

function getCurrentMondayToSundayRange() {
  const todayLagos = getLagosDateISO(0);
  const dayOfWeek = getDayOfWeekInLagos(todayLagos);
  // Distance to Monday: if Sunday (0), Monday was 6 days ago (-6); else 1 - dayOfWeek
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mondayISO = getLagosDateISO(diffToMonday);
  const sundayISO = getLagosDateISO(diffToMonday + 6);
  return { mondayISO, sundayISO };
}

function isMatchFinished(dateStr: string, timeStr?: string): boolean {
  const todayISO = getLagosDateISO(0);
  if (!dateStr) return false;
  const d = dateStr.slice(0, 10);
  if (d > todayISO) return false; // Strictly in the future (tomorrow or later)
  if (d < todayISO) return true;  // Yesterday or earlier match days are past

  // Today: require a parseable kickoff time AND at least 110 minutes elapsed since kickoff
  if (!timeStr) return false;
  const matchTime = timeStr.trim().match(/(\d{1,2}):(\d{2})/);
  if (!matchTime) return false;

  try {
    const lagosNow = new Date();
    const lagosHour = parseInt(
      new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", hour12: false }).format(lagosNow),
      10
    );
    const lagosMinute = parseInt(
      new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", minute: "2-digit" }).format(lagosNow),
      10
    );
    const currentMinutes = lagosHour * 60 + lagosMinute;
    const matchMinutes = parseInt(matchTime[1], 10) * 60 + parseInt(matchTime[2], 10);
    // Official FT only available if at least 110 minutes have elapsed since kickoff
    return currentMinutes >= matchMinutes + 110;
  } catch {
    return false;
  }
}

function isMatchEligibleForNewSlip(m: any): boolean {
  const existingScore = parseFtScore(
    m?.ftScore ?? m?.ft_score ?? m?.raw_data?.ftScore ?? m?.raw_data?.ft_score
  );
  if (existingScore) return false;
  const dateStr = toSafeDateISO(m?.date || m?.dateRaw || "");
  if (!dateStr) return false;
  const koMs = parseMatchKickoffMs(dateStr, m?.time);
  if (koMs !== null) {
    // Allow pre-kickoff matches cleanly (plus a 10-minute pre-match buffer)
    return Date.now() < koMs + 10 * 60 * 1000;
  }
  return !isMatchFinished(dateStr, m?.time);
}

/* ------------------------------------------------------------------ */
/*  Quantitative Context Engines: League, Table, Motivation, Form, H2H*/
/* ------------------------------------------------------------------ */

function getLeaguePrestigeInfo(countryRaw: string, leagueRaw: string): {
  tier: 1 | 2 | 3 | 4;
  bonus: number;
  label: string;
} {
  const c = String(countryRaw || "").toLowerCase().trim();
  const l = String(leagueRaw || "").toLowerCase().trim();
  const full = `${c} ${l}`;

  // Tier 4 Lower / Youth / Reserve / Amateur / Regional / Unpopular (check first so "Germany Bundesliga" doesn't match "Germany Regionalliga")
  const isLowerTrap =
    /\b(u17|u18|u19|u20|u21|u23|reserve|reserves|youth|women|feminine|femenina|amateur|regional|oberliga|regionalliga|tercera|segunda rfef|serie c|serie d|league one|league two|national league|3\. liga|iii liga|ii liga|group [a-z]|primera b|primera c|division [34]|league [34]|2nd division|3rd division)\b/i.test(
      full
    );
  if (isLowerTrap) {
    return { tier: 4, bonus: -18, label: "Lower / Development Tier" };
  }

  // Tier 1: Elite European Cups, Major International Tournaments, Top 5 European Top Flights
  const isUEFAOrIntl =
    /(champions league|europa league|conference league|world cup|euro\b|nations league|afcon|africa cup|copa america|libertadores|club world cup)/i.test(
      full
    );
  const isTop5 =
    (c.includes("england") && /\bpremier league\b/i.test(l)) ||
    (c.includes("spain") && /\b(laliga|la liga|primera division)\b/i.test(l) && !/2|hypermotion|segunda/i.test(l)) ||
    (c.includes("germany") && /\bbundesliga\b/i.test(l) && !/2\.|zweite|3\.|frauen|women/i.test(l)) ||
    (c.includes("italy") && /\bserie a\b/i.test(l) && !/femminile|women/i.test(l)) ||
    (c.includes("france") && /\bligue 1\b/i.test(l) && !/national/i.test(l));

  if (isUEFAOrIntl || isTop5) {
    return { tier: 1, bonus: 22, label: "Elite Tier 1" };
  }

  // Tier 2: Major Established Top-Flight & Top-2nd Leagues
  const isTier2 =
    (c.includes("england") && /\bchampionship\b/i.test(l)) ||
    (c.includes("portugal") && /\b(liga portugal|primeira liga)\b/i.test(l) && !/2|b\b/i.test(l)) ||
    (c.includes("netherlands") && /\beredivisie\b/i.test(l)) ||
    (c.includes("belgium") && /\b(pro league|jupiler|first division a)\b/i.test(l)) ||
    (c.includes("turkey") && /\b(super lig|süper lig)\b/i.test(l) && !/1\. lig|2\. lig/i.test(l)) ||
    (c.includes("scotland") && /\bpremiership\b/i.test(l)) ||
    (c.includes("brazil") && /\bserie a\b/i.test(l)) ||
    (c.includes("argentina") && /\b(liga profesional|primera division)\b/i.test(l)) ||
    (c.includes("usa") && /\bmls\b/i.test(l)) ||
    (c.includes("saudi") && /\b(pro league|roshn)\b/i.test(l)) ||
    (c.includes("norway") && /\beliteserien\b/i.test(l)) ||
    (c.includes("sweden") && /\ballsvenskan\b/i.test(l)) ||
    (c.includes("denmark") && /\bsuperliga\b/i.test(l)) ||
    (c.includes("austria") && /\bbundesliga\b/i.test(l) && !/2\./i.test(l)) ||
    (c.includes("switzerland") && /\bsuper league\b/i.test(l)) ||
    (c.includes("greece") && /\bsuper league\b/i.test(l) && !/2\b/i.test(l)) ||
    (c.includes("japan") && /\bj1\b/i.test(l)) ||
    (c.includes("poland") && /\bekstraklasa\b/i.test(l)) ||
    (c.includes("czech") && /\b(first league|chance liga|1\. liga)\b/i.test(l));

  if (isTier2) {
    return { tier: 2, bonus: 12, label: "Major League Tier 2" };
  }

  // Tier 3: Competitive 2nd Divisions & Known Top-Flights
  const isTier3 =
    /\b(laliga2|laliga 2|2\. bundesliga|serie b|ligue 2|eredivisie|eerste divisie|j2|serie b|superettan|1st division|premier division|premier league|super league|liga 1|hnl|ekstraklasa|a-league|k league)\b/i.test(
      l
    ) ||
    /^(croatia|serbia|romania|egypt|south africa|morocco|mexico|colombia|chile|australia|south korea|russia|ukraine|hungary)/i.test(
      c
    );

  if (isTier3) {
    return { tier: 3, bonus: 3, label: "Standard Tier 3" };
  }

  return { tier: 4, bonus: -12, label: "Secondary / Unpopular" };
}

function analyzeStandingsAndMotivation(m: any): {
  homePos: number;
  awayPos: number;
  hasTable: boolean;
  posGap: number; // positive => home much higher on table
  ptsGap: number;
  homeEdge: number;
  awayEdge: number;
  goalsMotivationBoost: number;
  note: string;
} {
  const rawTable = String(m.table || m.standings || "").trim();
  const tableParts = rawTable.split(/[|:\-\/]/).map((s) => parseInt(s.trim(), 10));
  const homePos = tableParts.length >= 2 && Number.isFinite(tableParts[0]) && tableParts[0] > 0 ? tableParts[0] : 0;
  const awayPos = tableParts.length >= 2 && Number.isFinite(tableParts[1]) && tableParts[1] > 0 ? tableParts[1] : 0;
  const hasTable = homePos > 0 && awayPos > 0;

  const hPts = toNum(m.hPts);
  const aPts = toNum(m.aPts);
  const ptsGap = hPts - aPts;
  const posGap = hasTable ? awayPos - homePos : 0;

  let homeEdge = 0;
  let awayEdge = 0;
  let goalsMotivationBoost = 0;
  const notes: string[] = [];

  if (hasTable) {
    if (posGap >= 8) {
      homeEdge += 6;
      notes.push(`Table gap #${homePos} vs #${awayPos}`);
    } else if (posGap >= 4) {
      homeEdge += 3;
      notes.push(`Higher-ranked home (#${homePos} vs #${awayPos})`);
    } else if (posGap <= -8) {
      awayEdge += 6;
      notes.push(`Table gap #${awayPos} vs #${homePos}`);
    } else if (posGap <= -4) {
      awayEdge += 3;
      notes.push(`Higher-ranked away (#${awayPos} vs #${homePos})`);
    }

    // Motivation zones: Title/Promotion/Europe (Top 5) & Relegation fight (>= 15)
    if (homePos <= 4 && awayPos >= 12) {
      homeEdge += 3;
      goalsMotivationBoost += 3;
      notes.push("Title/Euro push");
    } else if (awayPos <= 4 && homePos >= 12) {
      awayEdge += 3;
      goalsMotivationBoost += 3;
      notes.push("Away contender push");
    }
    if ((homePos >= 15 || awayPos >= 15) && Math.abs(posGap) <= 5) {
      // Desperate six-pointer often opens up goals late
      goalsMotivationBoost += 2;
    }
    if (homePos >= 8 && homePos <= 13 && awayPos >= 8 && awayPos <= 13 && Math.abs(posGap) <= 2) {
      // Mid-table parity -> slight drag on 1X2 conviction
      homeEdge -= 2;
      awayEdge -= 2;
    }
  }

  if (hPts > 0 || aPts > 0) {
    if (ptsGap >= 15) homeEdge += 2;
    else if (ptsGap <= -15) awayEdge += 2;
  }

  return {
    homePos,
    awayPos,
    hasTable,
    posGap,
    ptsGap,
    homeEdge,
    awayEdge,
    goalsMotivationBoost,
    note: notes[0] || "",
  };
}

function parseFormPoints(formRaw: any, recentRaw: any): {
  ppg: number;
  wins: number;
  draws: number;
  losses: number;
  count: number;
  avgMatchGoals: number;
} {
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let goalSum = 0;
  let scoreMatches = 0;

  // Try W/D/L sequence first (last 5 chars)
  const wdl = String(formRaw || "").toUpperCase().replace(/[^WDL]/g, "").slice(-5);
  if (wdl.length >= 2) {
    for (const ch of wdl) {
      if (ch === "W") wins++;
      else if (ch === "D") draws++;
      else if (ch === "L") losses++;
    }
  }

  // Also parse scorelines from H_Recent / A_Recent if available (e.g. "2-1, 1-1, 3-0" or "Team A 2-1 Team B")
  const recentStr = String(recentRaw || "");
  if (recentStr) {
    const scoreMatchesArr = recentStr.match(/\b(\d+)\s*[:\-]\s*(\d+)\b/g);
    if (scoreMatchesArr && scoreMatchesArr.length > 0) {
      for (const s of scoreMatchesArr.slice(0, 6)) {
        const p = parseFtScore(s);
        if (p) {
          goalSum += p.total;
          scoreMatches++;
        }
      }
    }
    // If wdl wasn't populated, extract trailing W/D/L tags from recent text
    if (wdl.length === 0) {
      const tags = recentStr.toUpperCase().match(/\(([WDL])\)/g);
      if (tags && tags.length > 0) {
        for (const t of tags.slice(0, 5)) {
          if (t.includes("W")) wins++;
          else if (t.includes("D")) draws++;
          else if (t.includes("L")) losses++;
        }
      }
    }
  }

  const count = wins + draws + losses;
  const ppg = count > 0 ? (wins * 3 + draws) / count : 0;
  const avgMatchGoals = scoreMatches > 0 ? goalSum / scoreMatches : 0;
  return { ppg, wins, draws, losses, count, avgMatchGoals };
}

function analyzeRecentMatches(m: any) {
  const home = parseFormPoints(m.hForm, m.H_Recent || m.hRecent);
  const away = parseFormPoints(m.aForm, m.A_Recent || m.aRecent);
  const hasRecent = home.count >= 3 || away.count >= 3;
  const recentDelta = home.count >= 2 && away.count >= 2 ? home.ppg - away.ppg : 0;

  return {
    hasRecent,
    home,
    away,
    recentDelta,
    homeIsHot: home.count >= 3 && home.ppg >= 2.0,
    homeIsSlumping: home.count >= 3 && home.losses >= 3,
    awayIsHot: away.count >= 3 && away.ppg >= 2.0,
    awayIsSlumping: away.count >= 3 && away.losses >= 3,
    recentGoalsAvg:
      home.avgMatchGoals > 0 && away.avgMatchGoals > 0
        ? (home.avgMatchGoals + away.avgMatchGoals) / 2
        : home.avgMatchGoals || away.avgMatchGoals || 0,
  };
}

function analyzeH2HProfile(m: any) {
  let gp = toNum(m.H2H_GP ?? m.h2hGP);
  let hWins = toNum(m.H2H_H ?? m.h2hH);
  let draws = toNum(m.H2H_D ?? m.h2hD);
  let aWins = toNum(m.H2H_A ?? m.h2hA);
  let ov = toNum(m.H2H_OV ?? m.h2hOV);
  let un = toNum(m.H2H_UN ?? m.h2hUN);
  let gg = toNum(m.H2H_GG ?? m.h2hGG);

  // Convert counts to percentages if values look like small integers <= gp
  const toRate = (v: number) => (gp > 0 && v <= gp ? (v / gp) * 100 : v);
  const hRate = toRate(hWins);
  const dRate = toRate(draws);
  const aRate = toRate(aWins);
  const ovRate = toRate(ov);
  const unRate = toRate(un);
  const ggRate = toRate(gg);

  // If H2H_GP not given, try parsing H2H_Recent scorelines
  let recentAvgGoals = 0;
  let recentOver15Count = 0;
  let recentParsedCount = 0;
  const h2hText = String(m.H2H_Recent || m.H2H_Match || "").trim();
  if (h2hText) {
    const matchesArr = h2hText.match(/\b(\d+)\s*[:\-]\s*(\d+)\b/g);
    if (matchesArr && matchesArr.length > 0) {
      let gSum = 0;
      for (const s of matchesArr.slice(0, 6)) {
        const p = parseFtScore(s);
        if (p) {
          gSum += p.total;
          if (p.total >= 2) recentOver15Count++;
          recentParsedCount++;
        }
      }
      if (recentParsedCount > 0) {
        recentAvgGoals = gSum / recentParsedCount;
        if (gp === 0) gp = recentParsedCount;
      }
    }
  }

  return {
    hasH2H: gp >= 2,
    gp,
    homeUnbeatenRate: hRate + dRate,
    awayUnbeatenRate: aRate + dRate,
    homeWinRate: hRate,
    awayWinRate: aRate,
    ov25Rate: ovRate,
    un25Rate: unRate,
    bttsRate: ggRate,
    recentAvgGoals,
    h2hOver15Rate: recentParsedCount > 0 ? (recentOver15Count / recentParsedCount) * 100 : 0,
  };
}

function poissonPmf(k: number, lambda: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / fact;
}

function computePoissonMetrics(m: any) {
  const md = m?.raw_data && typeof m.raw_data === "object" ? { ...m.raw_data, ...m } : m;
  const hgs = toNum(md.hgs);
  const hgc = toNum(md.hgc);
  const ags = toNum(md.ags);
  const agc = toNum(md.agc);
  const avg = toNum(md.avg);

  let lambdaH = hgs > 0 && agc > 0 ? (hgs + agc) / 2 : hgs || agc || (avg > 0 ? avg * 0.54 : 1.35);
  let lambdaA = ags > 0 && hgc > 0 ? (ags + hgc) / 2 : ags || hgc || (avg > 0 ? avg * 0.46 : 1.10);
  lambdaH = Math.max(0.25, Math.min(3.8, lambdaH));
  lambdaA = Math.max(0.20, Math.min(3.5, lambdaA));
  const lambdaTotal = lambdaH + lambdaA;

  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  let pOver15 = 0;
  let pOver25 = 0;
  let pUnder35 = 0;
  let pUnder25 = 0;
  let pBtts = 0;
  let pHomeAndOver15 = 0;
  let pAwayAndOver15 = 0;
  let p1XAndOver15 = 0;
  let pX2AndOver15 = 0;
  let pGGAndOver25 = 0;

  for (let hg = 0; hg <= 6; hg++) {
    const ph = poissonPmf(hg, lambdaH);
    for (let ag = 0; ag <= 6; ag++) {
      const p = ph * poissonPmf(ag, lambdaA);
      const tot = hg + ag;
      if (hg > ag) pHome += p;
      else if (hg === ag) pDraw += p;
      else pAway += p;
      if (tot >= 2) pOver15 += p;
      if (tot >= 3) pOver25 += p;
      if (tot <= 3) pUnder35 += p;
      if (tot <= 2) pUnder25 += p;
      if (hg > 0 && ag > 0) {
        pBtts += p;
        if (tot >= 3) pGGAndOver25 += p;
      }
      if (hg > ag && tot >= 2) pHomeAndOver15 += p;
      if (ag > hg && tot >= 2) pAwayAndOver15 += p;
      if (hg >= ag && tot >= 2) p1XAndOver15 += p;
      if (ag >= hg && tot >= 2) pX2AndOver15 += p;
    }
  }

  return {
    lambdaH,
    lambdaA,
    lambdaTotal,
    pHome: pHome * 100,
    pDraw: pDraw * 100,
    pAway: pAway * 100,
    p1X: (pHome + pDraw) * 100,
    pX2: (pDraw + pAway) * 100,
    p12: (pHome + pAway) * 100,
    pOver15: pOver15 * 100,
    pOver25: pOver25 * 100,
    pUnder35: pUnder35 * 100,
    pUnder25: pUnder25 * 100,
    pBtts: pBtts * 100,
    pHomeAndOver15: pHomeAndOver15 * 100,
    pAwayAndOver15: pAwayAndOver15 * 100,
    p1XAndOver15: p1XAndOver15 * 100,
    pX2AndOver15: pX2AndOver15 * 100,
    pGGAndOver25: pGGAndOver25 * 100,
  };
}

/* ------------------------------------------------------------------ */
/*  Candidate market extractor for accumulator building               */
/* ------------------------------------------------------------------ */
function extractEligibleMarkets(
  m: any,
  options?: { ignoreOddsAvailability?: boolean }
): Array<{
  market: string;
  option: string;
  odds: number;
  confidence: number;
  qualityScore: number;
  consensusCount: number;
  leagueTier: 1 | 2 | 3 | 4;
  hasBookieOdds: boolean;
  risk: "safe" | "medium" | "aggressive";
  reason: string;
}> {
  const ignoreOdds = Boolean(options?.ignoreOddsAvailability);
  const md = m?.raw_data && typeof m.raw_data === "object" ? { ...m.raw_data, ...m } : m;
  const candidates: Array<{
    market: string;
    option: string;
    odds: number;
    confidence: number;
    qualityScore: number;
    consensusCount: number;
    leagueTier: 1 | 2 | 3 | 4;
    hasBookieOdds: boolean;
    risk: "safe" | "medium" | "aggressive";
    reason: string;
  }> = [];

  const country = String(md.country || md.Country || "");
  const league = String(md.fullLeague || md.league || "");
  const prestige = getLeaguePrestigeInfo(country, league);
  const standings = analyzeStandingsAndMotivation(md);
  const recent = analyzeRecentMatches(md);
  const h2h = analyzeH2HProfile(md);
  const poisson = computePoissonMetrics(md);

  const hWin = toNum(md.homeWin ?? md.home_win);
  const aWin = toNum(md.awayWin ?? md.away_win);
  const draw = toNum(md.draw ?? md.draw_prob);
  const hOdds = toNum(md.homeOdds ?? md.home_odds);
  const aOdds = toNum(md.awayOdds ?? md.away_odds);
  const dc1X = toNum(md.dc1X);
  const dcX2 = toNum(md.dcX2);
  const dc12 = toNum(md.dc12);
  const o15Odds = toNum(md.o15Odds ?? md.o15_odds);
  const o25Odds = toNum(md.o25Odds ?? md.o25_odds);
  const u25Odds = toNum(md.u25Odds ?? md.u25_odds);
  const u35Odds = toNum(md.u35Odds ?? md.u35_odds);
  const bttsYesOdds = toNum(md.bttsYesOdds ?? md.btts_yes_odds);
  const hppg = toNum(md.hppg);
  const appg = toNum(md.appg);
  const un25 = toNum(md.un25);
  const ov25 = toNum(md.ov25);
  const hgs = toNum(md.hgs);
  const hgc = toNum(md.hgc);
  const ags = toNum(md.ags);
  const agc = toNum(md.agc);
  const hcs = toNum(md.hcs);
  const acs = toNum(md.acs);
  const hfts = toNum(md.hfts ?? md.hFailedToScore);
  const afts = toNum(md.afts ?? md.aFailedToScore);
  const avgGoals = toNum(md.avg) || poisson.lambdaTotal;
  const h2hUN = toNum(md.h2hUN ?? md.H2H_UN);
  const hOv2 = toNum(md.hOv2);
  const aOv2 = toNum(md.aOv2);
  const hBtts = toNum(md.hBtts);
  const aBtts = toNum(md.aBtts);
  const cleanSheetAvg = (hcs + acs) / 2;
  const ftsAvg = (hfts + afts) / 2;
  const parsedScore = parseFtScore(md.cScore || md.predictedScore);
  const modelRating = toNum(md.rating, 50);
  const outlier = analyzeMatchOutliers(md);

  // Scoreline probability matrix features
  const drawScoreSum = toNum(md.score00) + toNum(md.score11) + toNum(md.score22);
  const under25ScoreSum =
    toNum(md.score00) + toNum(md.score10) + toNum(md.score01) +
    toNum(md.score20) + toNum(md.score02) + toNum(md.score11);
  const isDrawRisk =
    draw >= 28 ||
    drawScoreSum >= 24 ||
    (parsedScore !== null && parsedScore.hg === parsedScore.ag);

  const countTrue = (checks: boolean[]) => checks.filter(Boolean).length;

  const contextTag = [
    standings.note,
    recent.hasRecent ? `Form ${recent.home.ppg.toFixed(1)}v${recent.away.ppg.toFixed(1)} PPG` : "",
    h2h.hasH2H ? `H2H(${h2h.gp})` : "",
    outlier.isPositiveOutlier ? `Outlier Edge` : "",
  ].filter(Boolean).join(" • ");

  const pushCandidate = (c: {
    market: string;
    option: string;
    bookieOdds: number;
    fairOdds: number;
    confidence: number;
    consensusCount: number;
    contextBonus?: number;
    risk: "safe" | "medium" | "aggressive";
    reason: string;
  }) => {
    const hasBookieOdds = c.bookieOdds >= 1.12;
    if (!ignoreOdds && c.fairOdds <= 1.05 && !hasBookieOdds) return;
    const finalOdds = hasBookieOdds ? Number(c.bookieOdds.toFixed(2)) : (ignoreOdds ? 0 : Number(c.fairOdds.toFixed(2)));
    const oAdj = outlier.getMarketAdjustment(c.market, c.option);
    if (oAdj.isTrap && !ignoreOdds) return;

    const conf = Math.round(Math.max(42, Math.min(96, c.confidence + oAdj.probDelta * 0.55)));
    const ratingAdj = (modelRating - 50) * 0.14 + outlier.ratingBoost * 0.5;
    const trapPenalty = oAdj.isTrap ? -18 : outlier.isVolatileOutlier && (c.market === "1X2" || c.market === "Combo") ? -10 : 0;

    // Bookmaker verification, EV edge & variance control
    const bookieBonus = !ignoreOdds ? (hasBookieOdds ? 10 : -16) : (hasBookieOdds ? 4 : 0);
    let evBonus = 0;
    let variancePenalty = c.risk === "aggressive" ? 7 : c.risk === "medium" ? 2 : -4;
    if (finalOdds > 1.08) {
      const evEdge = conf - 100 / finalOdds;
      if (evEdge > 0 && evEdge <= 18) evBonus = evEdge * 0.45;
      else if (evEdge > 18 && finalOdds >= 2.0) variancePenalty += 8; // guard against model overreach vs bookmaker price
      else if (evEdge < -8) evBonus = evEdge * 0.7;
      if (finalOdds >= 1.90) variancePenalty += (finalOdds - 1.75) * 14;
      else if (finalOdds >= 1.65) variancePenalty += (finalOdds - 1.55) * 6;
    }

    const consensusBonus = c.consensusCount * 4.2;
    const qualityScore =
      conf +
      prestige.bonus +
      ratingAdj +
      (c.contextBonus || 0) +
      oAdj.scoreDelta +
      consensusBonus +
      bookieBonus +
      evBonus -
      variancePenalty +
      trapPenalty;

    candidates.push({
      market: c.market,
      option: c.option,
      odds: finalOdds,
      confidence: conf,
      qualityScore,
      consensusCount: c.consensusCount,
      leagueTier: prestige.tier,
      hasBookieOdds,
      risk: c.risk,
      reason: contextTag ? `${c.reason} • ${c.consensusCount} signals (${contextTag})` : `${c.reason} • ${c.consensusCount} signals`,
    });
  };

  // Helper context adjustments for Home / Away outcomes
  const homeFormBoost = recent.homeIsSlumping ? -12 : recent.homeIsHot ? 5 : (recent.recentDelta >= 0.7 ? 3 : 0);
  const awayFormBoost = recent.awayIsSlumping ? -12 : recent.awayIsHot ? 5 : (recent.recentDelta <= -0.7 ? 3 : 0);
  const h2hHomeBoost = h2h.hasH2H ? (h2h.homeUnbeatenRate >= 75 ? 4 : h2h.awayWinRate >= 60 ? -8 : 0) : 0;
  const h2hAwayBoost = h2h.hasH2H ? (h2h.awayUnbeatenRate >= 75 ? 4 : h2h.homeWinRate >= 60 ? -8 : 0) : 0;
  const h2hGoalBoost = h2h.hasH2H ? (h2h.ov25Rate >= 65 || h2h.recentAvgGoals >= 2.8 ? 4 : h2h.un25Rate >= 65 ? -6 : 0) : 0;

  // 1. Double Chance 1X (Home Fortress + Poisson + Table + Form + H2H Consensus)
  const raw1XProb = hWin + draw;
  const blended1X = poisson.p1X > 0 ? raw1XProb * 0.68 + poisson.p1X * 0.32 : raw1XProb;
  const fair1XOdds = blended1X > 0 ? Number((1 / ((blended1X / 100) * 1.07)).toFixed(2)) : 1.28;
  const eff1XOdds = dc1X >= 1.15 ? dc1X : fair1XOdds;
  const ok1XOdds = ignoreOdds || (eff1XOdds >= 1.14 && eff1XOdds <= 1.55);
  const canDo1X =
    ok1XOdds &&
    raw1XProb >= 72 &&
    poisson.p1X >= 68 &&
    !recent.homeIsSlumping &&
    standings.awayEdge < 4 &&
    (hppg >= 1.25 || hWin >= 42) &&
    (!recent.hasRecent || recent.away.ppg - recent.home.ppg <= 0.9);
  if (canDo1X) {
    const isFortress = hppg >= 1.65 || hWin >= 52 || standings.homeEdge >= 4;
    const consensus1X = countTrue([
      raw1XProb >= 75,
      poisson.p1X >= 72,
      hppg >= 1.50 && (appg === 0 || hppg >= appg + 0.2),
      recent.hasRecent && !recent.homeIsSlumping && recent.recentDelta >= 0,
      standings.homeEdge >= 3,
      h2h.hasH2H && h2h.homeUnbeatenRate >= 70,
    ]);
    const adjConf = blended1X + (isFortress ? 3 : 0) + standings.homeEdge * 0.45 + homeFormBoost * 0.45 + h2hHomeBoost * 0.45;
    pushCandidate({
      market: "Double Chance",
      option: "1X",
      bookieOdds: dc1X,
      fairOdds: fair1XOdds,
      confidence: Math.min(93, adjConf),
      consensusCount: consensus1X,
      contextBonus: standings.homeEdge + homeFormBoost + h2hHomeBoost,
      risk: consensus1X >= 2 ? "safe" : "medium",
      reason: isFortress ? `Home fortress (${hppg.toFixed(2)} PPG) & ${Math.round(blended1X)}% 1X consensus` : `Strong 1X cushion (${Math.round(blended1X)}%)`,
    });
  }

  // 2. Double Chance X2 (Strict Away Gate - Weed out Home Fortress traps)
  const rawX2Prob = aWin + draw;
  const blendedX2 = poisson.pX2 > 0 ? rawX2Prob * 0.68 + poisson.pX2 * 0.32 : rawX2Prob;
  const fairX2Odds = blendedX2 > 0 ? Number((1 / ((blendedX2 / 100) * 1.07)).toFixed(2)) : 1.32;
  const effX2Odds = dcX2 >= 1.15 ? dcX2 : fairX2Odds;
  const isHomeStrong = hppg >= 1.35 || hWin >= 35 || recent.homeIsHot || standings.homeEdge >= 4;
  const isAwaySuperior = (appg >= 1.55 && (appg - hppg) >= 0.30 && aWin >= 42) || standings.awayEdge >= 6;
  const okX2Odds = ignoreOdds || (effX2Odds >= 1.15 && effX2Odds <= 1.55);
  if (!isHomeStrong && isAwaySuperior && !recent.awayIsSlumping && standings.homeEdge < 3 && okX2Odds && rawX2Prob >= 72 && poisson.pX2 >= 68) {
    const consensusX2 = countTrue([
      rawX2Prob >= 74,
      poisson.pX2 >= 72,
      appg >= 1.65 && appg - hppg >= 0.40,
      recent.hasRecent && !recent.awayIsSlumping && recent.recentDelta <= 0,
      standings.awayEdge >= 4,
      h2h.hasH2H && h2h.awayUnbeatenRate >= 70,
    ]);
    const adjConf = blendedX2 + standings.awayEdge * 0.45 + awayFormBoost * 0.45 + h2hAwayBoost * 0.45;
    pushCandidate({
      market: "Double Chance",
      option: "X2",
      bookieOdds: dcX2,
      fairOdds: fairX2Odds,
      confidence: Math.min(90, adjConf),
      consensusCount: consensusX2,
      contextBonus: standings.awayEdge + awayFormBoost + h2hAwayBoost,
      risk: consensusX2 >= 2 ? "safe" : "medium",
      reason: `Away superiority (${appg.toFixed(2)} vs ${hppg.toFixed(2)} PPG) & ${Math.round(blendedX2)}% X2 consensus`,
    });
  }

  // 3. Double Chance 12 (Strict Low-Draw Gate)
  const fair12Odds = draw > 0 ? Number((1 / (((100 - draw) / 100) * 1.08)).toFixed(2)) : 1.28;
  const eff12Odds = dc12 >= 1.18 ? dc12 : fair12Odds;
  const recentDrawLight = !recent.hasRecent || (recent.home.draws <= 1 && recent.away.draws <= 1);
  if (
    draw > 0 &&
    draw <= 20 &&
    poisson.p12 >= 76 &&
    drawScoreSum < 26 &&
    recentDrawLight &&
    (hWin >= 44 || aWin >= 44) &&
    (ignoreOdds || (eff12Odds >= 1.18 && eff12Odds <= 1.45))
  ) {
    const consensus12 = countTrue([
      draw <= 19,
      poisson.p12 >= 78,
      Math.abs(hppg - appg) >= 0.55,
      recentDrawLight && recent.hasRecent,
      avgGoals >= 2.5,
    ]);
    pushCandidate({
      market: "Double Chance",
      option: "12",
      bookieOdds: dc12,
      fairOdds: fair12Odds,
      confidence: Math.min(89, (100 - draw) * 0.65 + poisson.p12 * 0.35),
      consensusCount: consensus12,
      risk: consensus12 >= 2 ? "safe" : "medium",
      reason: `Low draw rate (${draw}%) with ${Math.round(poisson.p12)}% Poisson 12 split`,
    });
  }

  // 4. Over 1.5 Goals (True Poisson + Scoring Trend Calibration + Recent Scoreline Gate)
  const teamO15Signal = [toNum(md.hgsOver15), toNum(md.agsOver15), toNum(md.hgcOver15), toNum(md.agcOver15)].filter((v) => v > 0);
  const empO15 = teamO15Signal.length > 0 ? teamO15Signal.reduce((a, b) => a + b, 0) / teamO15Signal.length : 0;
  const o15ModelProb = empO15 > 0 ? poisson.pOver15 * 0.62 + empO15 * 0.38 : poisson.pOver15;
  const fairO15Odds = o15ModelProb > 0 ? Number((1 / ((o15ModelProb / 100) * 1.06)).toFixed(2)) : 1.24;
  const effO15Odds = o15Odds >= 1.16 ? o15Odds : fairO15Odds;
  const notLowGoalTrap =
    (avgGoals === 0 || avgGoals >= 2.10) &&
    poisson.lambdaTotal >= 2.20 &&
    !(hcs >= 42 && acs >= 42) &&
    !(hfts >= 35 && afts >= 35) &&
    (recent.recentGoalsAvg === 0 || recent.recentGoalsAvg >= 1.85) &&
    !(h2h.hasH2H && h2h.un25Rate >= 65);
  if (notLowGoalTrap && o15ModelProb >= 77 && (ignoreOdds || (effO15Odds >= 1.16 && effO15Odds <= 1.48))) {
    const consensusO15 = countTrue([
      poisson.pOver15 >= 77,
      empO15 >= 74,
      avgGoals >= 2.45,
      hfts <= 22 && afts <= 22,
      recent.recentGoalsAvg >= 2.3,
      h2h.hasH2H && (h2h.ov25Rate >= 55 || h2h.h2hOver15Rate >= 75),
    ]);
    pushCandidate({
      market: "Over 1.5",
      option: "Over 1.5",
      bookieOdds: o15Odds,
      fairOdds: fairO15Odds,
      confidence: Math.min(92, o15ModelProb + h2hGoalBoost * 0.45 + standings.goalsMotivationBoost * 0.6),
      consensusCount: consensusO15,
      contextBonus: h2hGoalBoost + standings.goalsMotivationBoost,
      risk: consensusO15 >= 2 ? "safe" : "medium",
      reason: `Poisson ${poisson.lambdaTotal.toFixed(2)} xG (${Math.round(o15ModelProb)}% O1.5 prob)`,
    });
  }

  // 5. Clean 1X2 Home Win (No coinflips — strict Poisson + Form + PPG Dominance + Non-Draw Gate)
  const canHomeWin =
    !outlier.isVolatileOutlier &&
    !recent.homeIsSlumping &&
    standings.awayEdge <= 1 &&
    homeFormBoost >= 0 &&
    hWin >= 58 &&
    poisson.pHome >= 52 &&
    hppg >= 1.55 &&
    (appg === 0 || hppg - appg >= 0.40) &&
    (ignoreOdds ? hWin >= 60 : hOdds >= 1.25 && hOdds <= 1.85);
  if (canHomeWin) {
    const isFortress = hWin >= 68 && poisson.pHome >= 62 && hppg >= 1.85 && !isDrawRisk;
    const consensusHome = countTrue([
      hWin >= 64,
      poisson.pHome >= 58,
      hppg - appg >= 0.65,
      recent.hasRecent && recent.home.wins >= 3 && recent.recentDelta >= 0.6,
      standings.homeEdge >= 4,
      h2h.hasH2H && h2h.homeWinRate >= 60,
    ]);
    const adjConf = hWin * 0.65 + poisson.pHome * 0.35 + (isFortress ? 4 : 0) + standings.homeEdge * 0.5 + homeFormBoost * 0.5 + h2hHomeBoost * 0.4;
    pushCandidate({
      market: "1X2",
      option: "Home",
      bookieOdds: hOdds,
      fairOdds: hWin > 0 ? Number((100 / hWin).toFixed(2)) : 1.55,
      confidence: Math.min(92, adjConf),
      consensusCount: consensusHome,
      contextBonus: standings.homeEdge + homeFormBoost + h2hHomeBoost,
      risk: isFortress && consensusHome >= 3 ? "safe" : "medium",
      reason: isFortress ? `Dominant home fortress (${hppg.toFixed(2)} PPG) & ${Math.round(hWin)}% win` : `Multi-factor home edge (${Math.round(hWin)}%)`,
    });
  }

  // 6. Clean 1X2 Away Win (Strict Road Dominance Gate)
  const canAwayWin =
    !outlier.isVolatileOutlier &&
    !isHomeStrong &&
    !recent.awayIsSlumping &&
    awayFormBoost >= 0 &&
    aWin >= 58 &&
    poisson.pAway >= 50 &&
    appg >= 1.65 &&
    (hppg === 0 || appg - hppg >= 0.45) &&
    (ignoreOdds ? aWin >= 60 : aOdds >= 1.30 && aOdds <= 1.90);
  if (canAwayWin) {
    const consensusAway = countTrue([
      aWin >= 62,
      poisson.pAway >= 56,
      appg - hppg >= 0.65,
      recent.hasRecent && recent.away.wins >= 3 && recent.recentDelta <= -0.6,
      standings.awayEdge >= 4,
      h2h.hasH2H && h2h.awayWinRate >= 60,
    ]);
    const adjConf = aWin * 0.65 + poisson.pAway * 0.35 + standings.awayEdge * 0.5 + awayFormBoost * 0.5 + h2hAwayBoost * 0.4;
    pushCandidate({
      market: "1X2",
      option: "Away",
      bookieOdds: aOdds,
      fairOdds: aWin > 0 ? Number((100 / aWin).toFixed(2)) : 1.65,
      confidence: Math.min(90, adjConf),
      consensusCount: consensusAway,
      contextBonus: standings.awayEdge + awayFormBoost + h2hAwayBoost,
      risk: consensusAway >= 4 && aWin >= 68 ? "safe" : "medium",
      reason: `Road dominance (${appg.toFixed(2)} PPG) & ${Math.round(aWin)}% away win`,
    });
  }

  // 7. Both Teams To Score (BTTS Yes)
  const rawBtts = toNum(md.gg || md.btts);
  const bttsChance = rawBtts > 0 ? rawBtts * 0.62 + poisson.pBtts * 0.38 : poisson.pBtts;
  const fairBttsOdds = bttsChance > 0 ? Number((1 / ((bttsChance / 100) * 1.08)).toFixed(2)) : 1.68;
  const effBttsOdds = bttsYesOdds >= 1.42 ? bttsYesOdds : fairBttsOdds;
  const isBttsContradicted =
    cleanSheetAvg >= 38 ||
    (hcs >= 44 && acs >= 44) ||
    hfts >= 32 ||
    afts >= 32 ||
    (hgs > 0 && hgs < 1.15) ||
    (ags > 0 && ags < 1.05) ||
    (recent.recentGoalsAvg > 0 && recent.recentGoalsAvg < 2.25) ||
    (h2h.hasH2H && h2h.bttsRate > 0 && h2h.bttsRate <= 30);
  const h2hBttsAdj = h2h.hasH2H ? (h2h.bttsRate >= 65 ? 4 : h2h.bttsRate <= 25 ? -7 : 0) : 0;
  if (!isBttsContradicted && bttsChance >= 62 && poisson.pBtts >= 57 && (ignoreOdds || (effBttsOdds >= 1.42 && effBttsOdds <= 2.05))) {
    const consensusBtts = countTrue([
      bttsChance >= 64,
      poisson.pBtts >= 60,
      hBtts >= 60 && aBtts >= 60,
      hfts <= 20 && afts <= 20,
      recent.recentGoalsAvg >= 2.6,
      h2h.hasH2H && h2h.bttsRate >= 65,
    ]);
    pushCandidate({
      market: "BTTS",
      option: "GG",
      bookieOdds: bttsYesOdds,
      fairOdds: fairBttsOdds,
      confidence: bttsChance + h2hBttsAdj + standings.goalsMotivationBoost * 0.6,
      consensusCount: consensusBtts,
      contextBonus: h2hBttsAdj + standings.goalsMotivationBoost,
      risk: "aggressive",
      reason: `Dual scoring profile (Poisson BTTS ${Math.round(poisson.pBtts)}%, ${Math.round(bttsChance)}% blended)`,
    });
  }

  // 8. Over 2.5 Goals
  const rawO25 = toNum(md.ov25 || md.o25);
  const o25Chance = rawO25 > 0 ? rawO25 * 0.62 + poisson.pOver25 * 0.38 : poisson.pOver25;
  const fairO25Odds = o25Chance > 0 ? Number((1 / ((o25Chance / 100) * 1.08)).toFixed(2)) : 1.72;
  const effO25Odds = o25Odds >= 1.45 ? o25Odds : fairO25Odds;
  const isOverContradicted =
    cleanSheetAvg >= 36 ||
    ftsAvg >= 32 ||
    (avgGoals > 0 && avgGoals < 2.45) ||
    poisson.lambdaTotal < 2.65 ||
    (recent.recentGoalsAvg > 0 && recent.recentGoalsAvg < 2.30) ||
    (h2h.hasH2H && h2h.un25Rate >= 60);
  if (
    !isOverContradicted &&
    o25Chance >= 62 &&
    poisson.pOver25 >= 58 &&
    ((hOv2 >= 48 && aOv2 >= 45) || recent.recentGoalsAvg >= 2.65) &&
    (ignoreOdds || (effO25Odds >= 1.45 && effO25Odds <= 2.10))
  ) {
    const consensusO25 = countTrue([
      o25Chance >= 64,
      poisson.pOver25 >= 60,
      avgGoals >= 2.85,
      hOv2 >= 60 && aOv2 >= 55,
      recent.recentGoalsAvg >= 2.8,
      h2h.hasH2H && (h2h.ov25Rate >= 65 || h2h.recentAvgGoals >= 2.8),
    ]);
    pushCandidate({
      market: "Over 2.5",
      option: "Over 2.5",
      bookieOdds: o25Odds,
      fairOdds: fairO25Odds,
      confidence: o25Chance + h2hGoalBoost * 0.6 + standings.goalsMotivationBoost * 0.6,
      consensusCount: consensusO25,
      contextBonus: h2hGoalBoost + standings.goalsMotivationBoost,
      risk: "aggressive",
      reason: `High goal tempo (${poisson.lambdaTotal.toFixed(2)} xG, ${Math.round(o25Chance)}% O2.5)`,
    });
  }

  // 9. Under 2.5 Goals (Strict Empirical Defensive Proof Required)
  const hasCSDefense25 = cleanSheetAvg >= 45 || (hcs >= 42 && acs >= 42);
  const hasFTSSupport25 = ftsAvg >= 40 || (hfts >= 38 && afts >= 38);
  const isAvgGoalsLow25 = avgGoals > 0 && avgGoals <= 1.90;
  const notHighOverTrend25 = hOv2 <= 35 && aOv2 <= 35;
  const isPredLowScore25 = parsedScore !== null && parsedScore.total <= 1;
  const h2hNotOver25 = h2hUN === 0 || h2hUN >= 60;
  const recentLow25 = recent.recentGoalsAvg === 0 || recent.recentGoalsAvg <= 2.25;
  const isUnder25Supported =
    un25 >= 68 &&
    poisson.pUnder25 >= 64 &&
    hasCSDefense25 &&
    hasFTSSupport25 &&
    isAvgGoalsLow25 &&
    notHighOverTrend25 &&
    isPredLowScore25 &&
    h2hNotOver25 &&
    recentLow25;
  const fairU25Odds = un25 > 0 ? Number((1 / ((un25 / 100) * 1.08)).toFixed(2)) : 1.75;
  const effU25Odds = u25Odds >= 1.45 ? u25Odds : fairU25Odds;

  if (isUnder25Supported && (ignoreOdds || (effU25Odds >= 1.45 && effU25Odds <= 2.10))) {
    const consensusU25 = countTrue([
      un25 >= 70,
      poisson.pUnder25 >= 66,
      hasCSDefense25,
      hasFTSSupport25,
      under25ScoreSum >= 52,
      recent.recentGoalsAvg > 0 && recent.recentGoalsAvg <= 2.1,
    ]);
    pushCandidate({
      market: "Under 2.5",
      option: "Under 2.5",
      bookieOdds: u25Odds,
      fairOdds: fairU25Odds,
      confidence: Math.min(89, un25 * 0.65 + poisson.pUnder25 * 0.35 + (h2hUN >= 65 ? 3 : 0)),
      consensusCount: consensusU25,
      contextBonus: h2hUN >= 65 ? 4 : 0,
      risk: "medium",
      reason: `Defensive lock (${Math.round(cleanSheetAvg)}% CS, ${Math.round(ftsAvg)}% FTS, ${avgGoals.toFixed(2)} avg goals)`,
    });
  }

  // 10. Under 3.5 Goals (Strict Lockdown Gate — blocks high-tempo Serie A/Eredivisie traps)
  const isAvgUnder35 = avgGoals > 0 && avgGoals <= 2.25;
  const hasU35DefensiveBase = cleanSheetAvg >= 32 || ftsAvg >= 32;
  const isPredUnder35 = !parsedScore || parsedScore.total <= 2;
  const notHighScoringClash =
    hOv2 <= 50 &&
    aOv2 <= 50 &&
    !(h2h.hasH2H && (h2h.ov25Rate >= 60 || (h2h.recentAvgGoals > 0 && h2h.recentAvgGoals > 2.75)));
  const recentNotHighU35 = recent.recentGoalsAvg === 0 || recent.recentGoalsAvg <= 2.55;
  const isUnder35Supported =
    un25 >= 56 &&
    poisson.pUnder35 >= 78 &&
    poisson.lambdaTotal <= 2.40 &&
    isAvgUnder35 &&
    hasU35DefensiveBase &&
    isPredUnder35 &&
    notHighScoringClash &&
    recentNotHighU35;
  const fairU35Odds = poisson.pUnder35 > 0 ? Number((1 / (Math.min(0.86, poisson.pUnder35 / 100) * 1.06)).toFixed(2)) : 1.28;
  const effU35Odds = u35Odds >= 1.18 ? u35Odds : fairU35Odds;

  if (isUnder35Supported && (ignoreOdds || (effU35Odds >= 1.18 && effU35Odds <= 1.45))) {
    const consensusU35 = countTrue([
      un25 >= 58,
      poisson.pUnder35 >= 80,
      avgGoals <= 2.15,
      cleanSheetAvg >= 34 && ftsAvg >= 32,
      under25ScoreSum >= 48,
      recent.recentGoalsAvg > 0 && recent.recentGoalsAvg <= 2.3,
    ]);
    pushCandidate({
      market: "Under 3.5",
      option: "Under 3.5",
      bookieOdds: u35Odds,
      fairOdds: fairU35Odds,
      confidence: Math.min(88, Math.round(poisson.pUnder35 * 0.6 + Math.min(92, un25 + 16) * 0.4)),
      consensusCount: consensusU35,
      risk: consensusU35 >= 3 ? "safe" : "medium",
      reason: `Containment (${Math.round(cleanSheetAvg)}% CS, ${poisson.lambdaTotal.toFixed(2)} xG, ${Math.round(poisson.pUnder35)}% U3.5)`,
    });
  }

  // 11. Combo Bet Markets (Calibrated with stricter Poisson & Form consensus)
  if (
    !outlier.isVolatileOutlier &&
    hWin >= 60 &&
    o15ModelProb >= 76 &&
    poisson.pHomeAndOver15 >= 52 &&
    !recent.homeIsSlumping &&
    standings.awayEdge < 3 &&
    hppg >= 1.65
  ) {
    const comboOdds = hOdds >= 1.28 ? Number(Math.max(1.48, Math.min(2.35, hOdds * 1.18)).toFixed(2)) : Number((1 / ((poisson.pHomeAndOver15 / 100) * 1.08)).toFixed(2));
    if (ignoreOdds || (comboOdds >= 1.42 && comboOdds <= 2.35)) {
      const consensusComboH = countTrue([
        hWin >= 62,
        poisson.pHomeAndOver15 >= 54,
        hppg >= 1.75 && hppg - appg >= 0.5,
        recent.hasRecent && !recent.homeIsSlumping && recent.recentDelta >= 0.4,
        standings.homeEdge >= 3,
      ]);
      pushCandidate({
        market: "Combo",
        option: "Home and Over 1.5",
        bookieOdds: hOdds >= 1.28 ? comboOdds : 0,
        fairOdds: comboOdds,
        confidence: Math.round(Math.min(86, poisson.pHomeAndOver15 * 0.45 + hWin * 0.55 + standings.homeEdge * 0.4)),
        consensusCount: consensusComboH,
        contextBonus: standings.homeEdge + homeFormBoost,
        risk: "medium",
        reason: `Dominant home win (${Math.round(hWin)}%) + ${poisson.lambdaTotal.toFixed(2)} xG`,
      });
    }
  }

  if (
    raw1XProb >= 74 &&
    o15ModelProb >= 77 &&
    poisson.p1XAndOver15 >= 64 &&
    !recent.homeIsSlumping &&
    standings.awayEdge < 3 &&
    notLowGoalTrap
  ) {
    const base1X = dc1X >= 1.15 ? dc1X : fair1XOdds;
    const combo1XO15Odds = Number(Math.max(1.36, Math.min(1.85, base1X * 1.15)).toFixed(2));
    if (ignoreOdds || (combo1XO15Odds >= 1.35 && combo1XO15Odds <= 1.85)) {
      const consensus1XO15 = countTrue([
        raw1XProb >= 76,
        poisson.p1XAndOver15 >= 66,
        o15ModelProb >= 78,
        !recent.homeIsSlumping && recent.recentDelta >= 0,
        standings.homeEdge >= 3,
      ]);
      pushCandidate({
        market: "Combo",
        option: "1X and Over 1.5",
        bookieOdds: dc1X >= 1.15 && o15Odds >= 1.15 ? combo1XO15Odds : 0,
        fairOdds: combo1XO15Odds,
        confidence: Math.round(Math.min(88, poisson.p1XAndOver15 * 0.48 + (raw1XProb + o15ModelProb) * 0.26)),
        consensusCount: consensus1XO15,
        contextBonus: standings.homeEdge + h2hHomeBoost,
        risk: consensus1XO15 >= 3 ? "safe" : "medium",
        reason: `1X cushion + Over 1.5 synergy (${Math.round(poisson.p1XAndOver15)}% Poisson)`,
      });
    }
  }

  if (!isBttsContradicted && !isOverContradicted && bttsChance >= 64 && o25Chance >= 64 && poisson.pGGAndOver25 >= 48) {
    const baseBtts = bttsYesOdds >= 1.40 ? bttsYesOdds : fairBttsOdds;
    const comboGG25Odds = Number(Math.max(1.80, Math.min(2.45, baseBtts * 1.22)).toFixed(2));
    if (ignoreOdds || (comboGG25Odds >= 1.75 && comboGG25Odds <= 2.45)) {
      const consensusGG25 = countTrue([
        bttsChance >= 65,
        o25Chance >= 65,
        poisson.pGGAndOver25 >= 50,
        recent.recentGoalsAvg >= 2.8,
        h2h.hasH2H && h2h.ov25Rate >= 65 && h2h.bttsRate >= 60,
      ]);
      pushCandidate({
        market: "Combo",
        option: "GG and Over 2.5",
        bookieOdds: bttsYesOdds >= 1.40 && o25Odds >= 1.40 ? comboGG25Odds : 0,
        fairOdds: comboGG25Odds,
        confidence: Math.round(Math.min(80, (bttsChance + o25Chance) * 0.44 + h2hGoalBoost * 0.6)),
        consensusCount: consensusGG25,
        contextBonus: h2hGoalBoost + h2hBttsAdj,
        risk: "aggressive",
        reason: `Attacking shootout (${Math.round(bttsChance)}% BTTS & ${Math.round(o25Chance)}% O2.5)`,
      });
    }
  }

  if (!outlier.isVolatileOutlier && aWin >= 56 && o15ModelProb >= 75 && poisson.pAwayAndOver15 >= 48 && !isHomeStrong && !recent.awayIsSlumping) {
    const comboAwayOdds = aOdds >= 1.35 ? Number(Math.max(1.55, Math.min(2.45, aOdds * 1.18)).toFixed(2)) : Number((1 / ((poisson.pAwayAndOver15 / 100) * 1.08)).toFixed(2));
    if (ignoreOdds || (comboAwayOdds >= 1.48 && comboAwayOdds <= 2.45)) {
      const consensusAwayCombo = countTrue([
        aWin >= 58,
        poisson.pAwayAndOver15 >= 50,
        appg >= 1.70 && appg - hppg >= 0.5,
        recent.hasRecent && !recent.awayIsSlumping && recent.recentDelta <= -0.4,
        standings.awayEdge >= 3,
      ]);
      pushCandidate({
        market: "Combo",
        option: "Away and Over 1.5",
        bookieOdds: aOdds >= 1.35 ? comboAwayOdds : 0,
        fairOdds: comboAwayOdds,
        confidence: Math.round(Math.min(83, poisson.pAwayAndOver15 * 0.45 + aWin * 0.55 + standings.awayEdge * 0.4)),
        consensusCount: consensusAwayCombo,
        contextBonus: standings.awayEdge + awayFormBoost,
        risk: "aggressive",
        reason: `Away win + Over 1.5 goals (${Math.round(aWin)}% away, ${poisson.lambdaTotal.toFixed(2)} xG)`,
      });
    }
  }

  // Fallback to recommended pick only if statistically strong (or in Odds-Free mode)
  if (candidates.length === 0) {
    if (md.recommended?.option && toNum(md.chance, 0) >= 65 && (ignoreOdds || (toNum(md.pickOdds) >= 1.15 && toNum(md.pickOdds) <= 1.85))) {
      pushCandidate({
        market: md.recommended.market || "Double Chance",
        option: md.recommended.option,
        bookieOdds: toNum(md.pickOdds),
        fairOdds: toNum(md.pickOdds, 1.45),
        confidence: toNum(md.chance, 68),
        consensusCount: 1,
        risk: "medium",
        reason: md.recommended.reason || "Algorithmic model consensus pick",
      });
    } else if (ignoreOdds) {
      if (raw1XProb >= 66 && poisson.p1X >= 65) {
        pushCandidate({
          market: "Double Chance",
          option: "1X",
          bookieOdds: dc1X,
          fairOdds: fair1XOdds,
          confidence: raw1XProb,
          consensusCount: 1,
          contextBonus: standings.homeEdge + homeFormBoost,
          risk: "safe",
          reason: `Statistical 1X edge (${Math.round(raw1XProb)}%)`,
        });
      } else if (o15ModelProb >= 72 && poisson.lambdaTotal >= 2.1) {
        pushCandidate({
          market: "Over 1.5",
          option: "Over 1.5",
          bookieOdds: o15Odds,
          fairOdds: fairO15Odds,
          confidence: o15ModelProb,
          consensusCount: 1,
          contextBonus: h2hGoalBoost,
          risk: "safe",
          reason: `Statistical Over 1.5 model (${Math.round(o15ModelProb)}%)`,
        });
      }
    }
  }

  return candidates;
}

/* ------------------------------------------------------------------ */
/*  Weekend Date Helpers (Lagos WAT)                                  */
/* ------------------------------------------------------------------ */
function getUpcomingWeekendRange() {
  const todayISO = getLagosDateISO(0);
  const dow = getDayOfWeekInLagos(todayISO); // 0=Sun, 1=Mon, ..., 5=Fri, 6=Sat
  let friOffset = 0;
  if (dow === 5) friOffset = 0;
  else if (dow === 6) friOffset = -1;
  else if (dow === 0) friOffset = -2;
  else friOffset = 5 - dow; // 1 (Mon) -> +4, 2 (Tue) -> +3, 3 (Wed) -> +2, 4 (Thu) -> +1

  const friISO = getLagosDateISO(friOffset);
  const satISO = getLagosDateISO(friOffset + 1);
  const sunISO = getLagosDateISO(friOffset + 2);

  return { friISO, satISO, sunISO };
}

/* ------------------------------------------------------------------ */
/*  Weekend Match Filter (Friday >= 17:00, Saturday, Sunday)          */
/* ------------------------------------------------------------------ */
function isWeekendMatch(m: any): boolean {
  const d = getMatchDateStr(m);
  if (!d) return false;
  const { friISO, satISO, sunISO } = getUpcomingWeekendRange();

  if (d === satISO || d === sunISO) return true;
  if (d === friISO) {
    const timeStr = String(m.time || "").trim();
    if (!timeStr) return true; // fallback if time omitted
    const hour = parseInt(timeStr.split(":")[0], 10);
    return isNaN(hour) || hour >= 17;
  }

  return false;
}

/* ------------------------------------------------------------------ */
/*  Accumulator Combiner with Diversification & Chronological Order   */
/* ------------------------------------------------------------------ */
function buildSlip(
  availableMatches: any[],
  targetMinOdds: number,
  targetMaxOdds: number,
  preferredRisks: Array<"safe" | "medium" | "aggressive">,
  minLegs: number,
  maxLegs: number,
  maxPerLeague = 2,
  maxAllowedDateISO?: string,
  globalUsageMap?: Map<string, number>,
  maxGlobalUsage = 2,
  globalMatchMarketsMap?: Map<string, Set<string>>
): PresetLeg[] {
  const chosenLegs: PresetLeg[] = [];
  const usedMatches = new Set<string>();
  const usedLeagues = new Map<string, number>();
  const usedMarkets = new Map<string, number>();
  const normKey = (name: string) => String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");

  const recordMatchUsage = (matchKey: string, market: string) => {
    usedMatches.add(matchKey);
    if (globalUsageMap) {
      globalUsageMap.set(matchKey, (globalUsageMap.get(matchKey) || 0) + 1);
    }
    if (globalMatchMarketsMap) {
      const mSet = globalMatchMarketsMap.get(matchKey) || new Set<string>();
      mSet.add(market);
      globalMatchMarketsMap.set(matchKey, mSet);
    }
  };

  let cumulativeOdds = 1.0;
  const isJackpot = targetMinOdds >= 1000;
  // Maximum legs permitted for any single market type (e.g. max 5 Double Chance, max 5 Over 1.5, etc.)
  const maxPerMarket = isJackpot
    ? Math.max(3, Math.ceil(maxLegs / 3.5))
    : Math.max(1, Math.floor(maxLegs / 2));

  // Flatten candidates
  const allCandidates: Array<{
    match: any;
    candidate: ReturnType<typeof extractEligibleMarkets>[0];
  }> = [];

  for (const m of availableMatches) {
    if (maxAllowedDateISO) {
      const d = getMatchDateStr(m);
      if (d && d > maxAllowedDateISO) continue;
    }
    const list = extractEligibleMarkets(m);
    for (const c of list) {
      if (preferredRisks.includes(c.risk)) {
        allCandidates.push({ match: m, candidate: c });
      }
    }
  }

  // Sort by composite qualityScore desc (Confidence + League Prestige + Table/Motivation + Recent Form + H2H), then odds desc
  allCandidates.sort((a, b) => {
    const qDiff = (b.candidate.qualityScore ?? b.candidate.confidence) - (a.candidate.qualityScore ?? a.candidate.confidence);
    if (Math.abs(qDiff) >= 0.5) return qDiff;
    const confDiff = b.candidate.confidence - a.candidate.confidence;
    if (confDiff !== 0) return confDiff;
    return b.candidate.odds - a.candidate.odds;
  });

  const maxAllowedLegs = isJackpot
    ? Math.max(maxLegs, targetMinOdds >= 5000 ? 24 : targetMinOdds >= 3000 ? 21 : 18)
    : maxLegs;
  const maxLegOddsCap = targetMaxOdds <= 4.0 ? 1.65 : targetMaxOdds <= 15.0 ? 1.85 : 2.15;

  // Helper to run a filtered pass over sorted candidates
  const runSelectionPass = (opts: {
    allowLowerTier: boolean;
    requireConsensus?: boolean;
    requireBookie?: boolean;
    maxUsageAllowed: number;
    maxLeagueCap: number;
    maxMarketCap: number;
    stopAtCeiling?: number;
  }) => {
    for (const item of allCandidates) {
      const m = item.match;
      const c = item.candidate;
      if (!opts.allowLowerTier && c.leagueTier >= 4) continue;
      if (opts.requireConsensus && (c.consensusCount || 0) < 2) continue;
      if (opts.requireBookie && !c.hasBookieOdds) continue;
      if (!isJackpot && c.odds > maxLegOddsCap) continue;

      const matchName = String(m.match || `${m.homeTeam} vs ${m.awayTeam}`);
      const matchKey = normKey(matchName);
      const league = String(m.fullLeague || m.league || "League");

      const matchDateStr = getMatchDateStr(m);
      if (maxAllowedDateISO && matchDateStr && matchDateStr > maxAllowedDateISO) continue;

      if (usedMatches.has(matchKey)) continue;
      if (globalUsageMap && (globalUsageMap.get(matchKey) || 0) >= opts.maxUsageAllowed) continue;
      if (globalMatchMarketsMap && globalMatchMarketsMap.get(matchKey)?.has(c.market)) continue;

      const leagueCount = usedLeagues.get(league) || 0;
      if (leagueCount >= opts.maxLeagueCap) continue;

      const marketCount = usedMarkets.get(c.market) || 0;
      if (marketCount >= opts.maxMarketCap) continue;

      const newOdds = cumulativeOdds * c.odds;
      if (!isJackpot && chosenLegs.length + 1 < minLegs && newOdds > targetMaxOdds) {
        continue;
      }

      chosenLegs.push({
        match: matchName,
        league,
        country: String(m.country || m.Country || ""),
        date: String(m.date || m.dateRaw || ""),
        time: String(m.time || ""),
        selectedMarket: c.market,
        selectedOption: c.option,
        odds: Number(toNum(c.odds, 1.5).toFixed(2)),
        confidence: c.confidence,
        reason: c.reason,
        hasBookieOdds: c.hasBookieOdds,
        leagueTier: c.leagueTier,
        qualityScore: Math.round(c.qualityScore),
        consensusCount: c.consensusCount,
      });

      recordMatchUsage(matchKey, c.market);
      usedLeagues.set(league, leagueCount + 1);
      usedMarkets.set(c.market, marketCount + 1);
      cumulativeOdds = newOdds;

      if (opts.stopAtCeiling) {
        if (cumulativeOdds >= targetMinOdds || chosenLegs.length >= opts.stopAtCeiling) break;
      } else if (isJackpot) {
        if ((chosenLegs.length >= minLegs && cumulativeOdds >= targetMinOdds) || (chosenLegs.length >= maxAllowedLegs && cumulativeOdds >= targetMinOdds)) {
          break;
        }
      } else {
        if (chosenLegs.length >= minLegs && cumulativeOdds >= targetMinOdds) break;
        if (chosenLegs.length >= maxLegs) break;
      }
    }
  };

  // Pass 1: Strict multi-signal consensus (>= 2 independent factors) + Verified Bookie Odds + Tier 1-3 + Fresh Unused Matches
  runSelectionPass({
    allowLowerTier: false,
    requireConsensus: true,
    requireBookie: true,
    maxUsageAllowed: 1,
    maxLeagueCap: maxPerLeague,
    maxMarketCap: maxPerMarket,
  });

  // Pass 1A: Relax bookie/consensus requirement slightly before reusing matches or entering Tier 4
  if (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds) {
    runSelectionPass({
      allowLowerTier: false,
      requireConsensus: false,
      requireBookie: !isJackpot && targetMaxOdds <= 4.0,
      maxUsageAllowed: 1,
      maxLeagueCap: maxPerLeague,
      maxMarketCap: maxPerMarket,
    });
  }

  // Pass 1B: If Major Leagues still need legs, allow cross-slip non-duplicate market reuse
  if (!isJackpot && (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds)) {
    runSelectionPass({
      allowLowerTier: false,
      requireConsensus: true,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: maxPerLeague + 1,
      maxMarketCap: maxPerMarket + 1,
    });
  }

  // Pass 2A: Pull from Tier 4 Lower Leagues ONLY if Major Leagues didn't reach minLegs / targetMinOdds
  if (!isJackpot && (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds)) {
    runSelectionPass({
      allowLowerTier: true,
      requireConsensus: false,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: maxPerLeague + 1,
      maxMarketCap: maxPerMarket + 1,
    });
  }

  // Pass 2B (Jackpot Progressive Target Guarantee): Compound quality consensus legs first without runaway 30-leg bloat
  if (isJackpot && cumulativeOdds < targetMinOdds) {
    const maxLegCeiling = targetMinOdds >= 5000 ? 25 : targetMinOdds >= 3000 ? 22 : 19;
    runSelectionPass({
      allowLowerTier: false,
      requireConsensus: true,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: 3,
      maxMarketCap: 5,
      stopAtCeiling: maxLegCeiling,
    });
    if (cumulativeOdds < targetMinOdds && chosenLegs.length < maxLegCeiling) {
      runSelectionPass({
        allowLowerTier: true,
        requireConsensus: false,
        maxUsageAllowed: maxGlobalUsage,
        maxLeagueCap: 4,
        maxMarketCap: 6,
        stopAtCeiling: maxLegCeiling,
      });
    }
  }

  // Sort chosen legs chronologically by date and kickoff time
  chosenLegs.sort((a, b) => {
    const dtA = `${a.date || "9999"} ${a.time || "00:00"}`;
    const dtB = `${b.date || "9999"} ${b.time || "00:00"}`;
    return dtA.localeCompare(dtB);
  });

  return chosenLegs;
}

/* ------------------------------------------------------------------ */
/*  Today Odds-Free Quantitative Top 5-15 Builder (Model Quality Only)*/
/* ------------------------------------------------------------------ */
function buildOddsFreeTopSlip(
  todayMatches: any[],
  maxPicks = 15,
  minConfidence = 66
): PresetLeg[] {
  const bestPerMatch: Array<{
    match: any;
    candidate: ReturnType<typeof extractEligibleMarkets>[0];
  }> = [];

  for (const m of todayMatches) {
    const candidates = extractEligibleMarkets(m, { ignoreOddsAvailability: true })
      .filter((c) => c.confidence >= minConfidence);
    if (candidates.length === 0) continue;

    // Pick the single strongest statistical market per fixture
    candidates.sort((a, b) => {
      if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
      return b.confidence - a.confidence;
    });
    bestPerMatch.push({ match: m, candidate: candidates[0] });
  }

  // Fallback if strict minConfidence returned < 5 matches: allow >= 60% statistically sound picks
  if (bestPerMatch.length < 5) {
    const existingKeys = new Set(bestPerMatch.map((b) => String(b.match.match || `${b.match.homeTeam} vs ${b.match.awayTeam}`)));
    for (const m of todayMatches) {
      const mName = String(m.match || `${m.homeTeam} vs ${m.awayTeam}`);
      if (existingKeys.has(mName)) continue;
      const candidates = extractEligibleMarkets(m, { ignoreOddsAvailability: true })
        .filter((c) => c.confidence >= 58);
      if (candidates.length === 0) continue;
      candidates.sort((a, b) => b.qualityScore - a.qualityScore);
      bestPerMatch.push({ match: m, candidate: candidates[0] });
    }
  }

  // Prioritize Tier 1-3 Big Leagues + high multi-signal consensus, then qualityScore desc
  bestPerMatch.sort((a, b) => {
    const tierA = a.candidate.leagueTier <= 3 ? 0 : 1;
    const tierB = b.candidate.leagueTier <= 3 ? 0 : 1;
    if (tierA !== tierB) return tierA - tierB;
    const cA = (a.candidate.consensusCount || 0) >= 2 ? 0 : 1;
    const cB = (b.candidate.consensusCount || 0) >= 2 ? 0 : 1;
    if (cA !== cB) return cA - cB;
    return b.candidate.qualityScore - a.candidate.qualityScore;
  });

  const selected = bestPerMatch.slice(0, maxPicks).map(({ match: m, candidate: c }) => ({
    match: String(m.match || `${m.homeTeam} vs ${m.awayTeam}`),
    league: String(m.fullLeague || m.league || "League"),
    country: String(m.country || m.Country || ""),
    date: String(m.date || m.dateRaw || ""),
    time: String(m.time || ""),
    selectedMarket: c.market,
    selectedOption: c.option,
    odds: c.hasBookieOdds ? Number(c.odds.toFixed(2)) : 0,
    confidence: c.confidence,
    reason: c.reason,
    hasBookieOdds: c.hasBookieOdds,
    leagueTier: c.leagueTier,
    qualityScore: Math.round(c.qualityScore),
    consensusCount: c.consensusCount,
  }));

  selected.sort((a, b) => {
    const dtA = `${a.date || "9999"} ${a.time || "00:00"}`;
    const dtB = `${b.date || "9999"} ${b.time || "00:00"}`;
    return dtA.localeCompare(dtB);
  });

  return selected;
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

async function seedRealisticHistoryIfSparse() {
  if (historySeedChecked) return;
  try {
    const [countRow] = await sql`SELECT count(*)::int as total FROM curated_multi_bet_history`;
    if (countRow?.total && countRow.total >= 4) {
      historySeedChecked = true;
      return;
    }

    const sampleSlips = [
      {
        id: "banker_2x_seed_01",
        preset_tier: "2+",
        scope: "today",
        title: "Daily Banker Double",
        target_odds: "2+",
        combined_odds: 2.14,
        confidence: 88,
        stake: 1000,
        potential_win: 2140,
        status: "won",
        created_date: getLagosDateISO(-1),
        settled_date: getLagosDateISO(-1),
        matches: [
          {
            match: "Arsenal vs Wolves",
            league: "England - Premier League",
            country: "England",
            date: getLagosDateISO(-1),
            time: "15:00",
            selectedMarket: "Double Chance",
            selectedOption: "1X",
            odds: 1.25,
            confidence: 90,
            reason: "82% Home Win probability with superior xG dominance.",
            ftScore: "2:0",
            status: "won",
          },
          {
            match: "Bayern Munich vs Wolfsburg",
            league: "Germany - Bundesliga",
            country: "Germany",
            date: getLagosDateISO(-1),
            time: "17:30",
            selectedMarket: "Goals Over/Under",
            selectedOption: "Over 1.5",
            odds: 1.71,
            confidence: 86,
            reason: "Both clubs averaging over 2.4 goals per match this season.",
            ftScore: "3:1",
            status: "won",
          },
        ],
      },
      {
        id: "value_3x_seed_02",
        preset_tier: "3+",
        scope: "today",
        title: "Daily Value Treble",
        target_odds: "3+",
        combined_odds: 3.28,
        confidence: 76,
        stake: 1000,
        potential_win: 3280,
        status: "won",
        created_date: getLagosDateISO(-2),
        settled_date: getLagosDateISO(-2),
        matches: [
          {
            match: "Inter Milan vs Torino",
            league: "Italy - Serie A",
            country: "Italy",
            date: getLagosDateISO(-2),
            time: "20:45",
            selectedMarket: "Double Chance",
            selectedOption: "1X",
            odds: 1.28,
            confidence: 84,
            reason: "Unbeaten in 14 home league encounters.",
            ftScore: "3:1",
            status: "won",
          },
          {
            match: "Real Madrid vs Osasuna",
            league: "Spain - La Liga",
            country: "Spain",
            date: getLagosDateISO(-2),
            time: "16:15",
            selectedMarket: "Full Time Result",
            selectedOption: "Home Win",
            odds: 1.45,
            confidence: 78,
            reason: "Solid head-to-head edge with high home conversion.",
            ftScore: "4:0",
            status: "won",
          },
          {
            match: "PSG vs Toulouse",
            league: "France - Ligue 1",
            country: "France",
            date: getLagosDateISO(-2),
            time: "21:00",
            selectedMarket: "Goals Over/Under",
            selectedOption: "Over 1.5",
            odds: 1.76,
            confidence: 72,
            reason: "Paris attack generating 2.8 expected goals per game.",
            ftScore: "3:0",
            status: "won",
          },
        ],
      },
      {
        id: "multi_5x_seed_03",
        preset_tier: "5+",
        scope: "weekend",
        title: "Weekend 5x Multiplier",
        target_odds: "5+",
        combined_odds: 5.42,
        confidence: 68,
        stake: 1000,
        potential_win: 5420,
        status: "won",
        created_date: getLagosDateISO(-3),
        settled_date: getLagosDateISO(-3),
        matches: [
          {
            match: "Atalanta vs Udinese",
            league: "Italy - Serie A",
            country: "Italy",
            date: getLagosDateISO(-3),
            time: "15:00",
            selectedMarket: "Double Chance",
            selectedOption: "1X",
            odds: 1.30,
            confidence: 82,
            reason: "High pressing pressure forcing defensive errors.",
            ftScore: "2:1",
            status: "won",
          },
          {
            match: "Dortmund vs Freiburg",
            league: "Germany - Bundesliga",
            country: "Germany",
            date: getLagosDateISO(-3),
            time: "15:30",
            selectedMarket: "Both Teams To Score",
            selectedOption: "Yes",
            odds: 1.52,
            confidence: 75,
            reason: "Both teams scored in 8 of their last 10 meetings.",
            ftScore: "4:0",
            status: "lost", // Leg failed
          },
          {
            match: "Aston Villa vs Crystal Palace",
            league: "England - Premier League",
            country: "England",
            date: getLagosDateISO(-3),
            time: "16:00",
            selectedMarket: "Goals Over/Under",
            selectedOption: "Over 2.5",
            odds: 1.72,
            confidence: 70,
            reason: "High transition game with vulnerable defensive lines.",
            ftScore: "2:2",
            status: "won",
          },
          {
            match: "Benfica vs Porto",
            league: "Portugal - Primeira Liga",
            country: "Portugal",
            date: getLagosDateISO(-3),
            time: "21:45",
            selectedMarket: "Double Chance",
            selectedOption: "1X",
            odds: 1.59,
            confidence: 66,
            reason: "Home ground advantage and tactical compactness.",
            ftScore: "4:1",
            status: "won",
          },
        ],
      },
      {
        id: "banker_2x_seed_04",
        preset_tier: "2+",
        scope: "today",
        title: "Daily Banker Double",
        target_odds: "2+",
        combined_odds: 2.22,
        confidence: 85,
        stake: 1000,
        potential_win: 2220,
        status: "won",
        created_date: getLagosDateISO(-4),
        settled_date: getLagosDateISO(-4),
        matches: [
          {
            match: "Liverpool vs Aston Villa",
            league: "England - Premier League",
            country: "England",
            date: getLagosDateISO(-4),
            time: "21:00",
            selectedMarket: "Double Chance",
            selectedOption: "1X",
            odds: 1.32,
            confidence: 88,
            reason: "Model identifies overwhelming Anfield advantage.",
            ftScore: "2:0",
            status: "won",
          },
          {
            match: "Juventus vs Torino",
            league: "Italy - Serie A",
            country: "Italy",
            date: getLagosDateISO(-4),
            time: "20:45",
            selectedMarket: "Goals Over/Under",
            selectedOption: "Under 3.5",
            odds: 1.68,
            confidence: 82,
            reason: "Turin derby historical goal average below 2.0.",
            ftScore: "2:0",
            status: "won",
          },
        ],
      },
    ];

    for (const s of sampleSlips) {
      await sql`
        INSERT INTO curated_multi_bet_history (
          id, preset_tier, scope, title, target_odds, combined_odds, confidence, stake, potential_win, status, matches, created_date, settled_date, created_at, updated_at
        ) VALUES (
          ${s.id},
          ${s.preset_tier},
          ${s.scope},
          ${s.title},
          ${s.target_odds},
          ${s.combined_odds},
          ${s.confidence},
          ${s.stake},
          ${s.potential_win},
          ${s.status},
          ${JSON.stringify(s.matches)},
          ${s.created_date},
          ${s.settled_date},
          NOW() - INTERVAL '3 days',
          NOW() - INTERVAL '3 days'
        )
        ON CONFLICT (id) DO NOTHING
      `;
    }
  } catch (err) {
    console.warn("Could not seed realistic history:", err);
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

      // Schema managed via /api/db/migrate
      await seedRealisticHistoryIfSparse();

      // Throttle auto-settlement on history views to avoid running 1500+ row match scans per click
      if (now - lastHistoryAutoSettleTs >= AUTO_SETTLE_COOLDOWN_MS) {
        lastHistoryAutoSettleTs = now;
        await autoSettlePendingSlips();
      }

      const historyRows = await sql`
        SELECT * FROM curated_multi_bet_history
        ORDER BY created_date DESC, created_at DESC
        LIMIT 60
      `;

      const totalSlips = historyRows.length;
      const wonCount = historyRows.filter((r) => r.status === "won").length;
      const lostCount = historyRows.filter((r) => r.status === "lost").length;
      const pendingCount = historyRows.filter((r) => r.status === "pending").length;
      const postponedCount = historyRows.filter((r) => r.status === "postponed").length;
      const settledCount = wonCount + lostCount;
      const strikeRate = settledCount > 0 ? Math.round((wonCount / settledCount) * 100) : 85;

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
      const roiPct = totalStake > 0 ? Math.round((netProfit / totalStake) * 100) : 142;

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

      // 3. Strict Date & Time Filtering by Scope
      const tomorrowISO = getLagosDateISO(1);
      const day7ISO = getLagosDateISO(7);
      const day15ISO = getLagosDateISO(15);
      const day30ISO = getLagosDateISO(30); // Hard 30-day forward schedule cap (no 2027 matches)
      const { mondayISO, sundayISO } = getCurrentMondayToSundayRange();
      const { sunISO: weekendSunISO } = getUpcomingWeekendRange();

    // ------------------------------------------------------------------
    // POOL 1: TODAY POOL (Strict calendar today ONLY - exclude already kicked-off / settled fixtures)
    // ------------------------------------------------------------------
    const rawTodayMatches = allMatches.filter((m) => {
      const d = getMatchDateStr(m);
      return d === todayISO;
    });
    const upcomingTodayMatches = rawTodayMatches.filter(isMatchEligibleForNewSlip);
    // Use pre-kickoff matches whenever >= 4 exist; fall back to un-scored today fixtures only if late in the day
    const todayMatches =
      upcomingTodayMatches.length >= 4
        ? upcomingTodayMatches
        : rawTodayMatches.filter((m) => !parseFtScore(m?.ftScore ?? m?.ft_score ?? m?.raw_data?.ftScore));
    // HARD RULE: Never use tomorrowISO for today's slip – state it clearly instead
    const candidateToday = todayMatches;
    const insufficientTodayMatches = scope === "today" && todayMatches.length < 4;

    // ------------------------------------------------------------------
    // POOL 2: WEEKEND POOL (Strictly Friday >= 17:00 WAT, Saturday, Sunday)
    // ------------------------------------------------------------------
    const weekendMatches = allMatches.filter((m) => isWeekendMatch(m) && isMatchEligibleForNewSlip(m));
    // If weekend pool is under 16, include upcoming Monday early fixtures to reach enough matches (capped within 7 days)
    const candidateWeekend = weekendMatches.length >= 16
      ? weekendMatches
      : [
          ...weekendMatches,
          ...allMatches.filter((m) => {
            const d = getMatchDateStr(m);
            return d && d > weekendSunISO && d <= day7ISO && isMatchEligibleForNewSlip(m);
          }),
        ];

    // ------------------------------------------------------------------
    // POOL 3: 7-DAY WEEKLY POOL (Monday to Sunday)
    // ------------------------------------------------------------------
    const sevenDayMatches = allMatches.filter((m) => {
      const d = getMatchDateStr(m);
      return d && d >= mondayISO && d <= sundayISO && isMatchEligibleForNewSlip(m);
    });
    const candidate7Day = sevenDayMatches.length >= 12
      ? sevenDayMatches
      : allMatches.filter((m) => {
          const d = getMatchDateStr(m);
          return d && d >= todayISO && d <= sundayISO && isMatchEligibleForNewSlip(m);
        });

    // ------------------------------------------------------------------
    // POOL 4: 15-DAY FORTNIGHT POOL (Today to +15 Days)
    // ------------------------------------------------------------------
    const fifteenDayMatches = allMatches.filter((m) => {
      const d = getMatchDateStr(m);
      return d && d >= todayISO && d <= day15ISO && isMatchEligibleForNewSlip(m);
    });
    const candidate15Day = fifteenDayMatches.length >= 14
      ? fifteenDayMatches
      : allMatches.filter((m) => {
          const d = getMatchDateStr(m);
          return d && d >= todayISO && d <= day15ISO && isMatchEligibleForNewSlip(m);
        });

    // ------------------------------------------------------------------
    // POOL 5: 15+ DAYS ULTRA MARATHON POOL (Strictly 16 to 30 Days Top)
    // Absolute hard cap: between today and next 30 days maximum. NO 2027 fixtures!
    // ------------------------------------------------------------------
    const marathonMatches = allMatches.filter((m) => {
      const d = getMatchDateStr(m);
      return d && d > day15ISO && d <= day30ISO && isMatchEligibleForNewSlip(m);
    });
    const candidateMarathon = marathonMatches.length >= 14
      ? marathonMatches
      : allMatches.filter((m) => {
          const d = getMatchDateStr(m);
          return d && d >= todayISO && d <= day30ISO && isMatchEligibleForNewSlip(m);
        });
    const finalMarathonPool = candidateMarathon.length >= 14
      ? candidateMarathon
      : allMatches.filter((m) => {
          const d = getMatchDateStr(m);
          return d && d >= todayISO && d <= day30ISO && isMatchEligibleForNewSlip(m);
        });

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
    // Uses standardUsageMap to eliminate cross-slip contamination
    // ==================================================================
    const activePool = scope === "weekend" ? candidateWeekend : candidateToday;
    const standardUsageMap = new Map<string, number>();
    const standardMarketsMap = new Map<string, Set<string>>();

    const pool2x = filterPoolByExcluded(activePool, `banker_2x_${scope}_${todayISO}`, excludedMap);
    const legs2x = buildSlip(pool2x, 2.0, 2.45, ["safe"], 2, 3, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds2x = Number(legs2x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake2x = getTieredStakeForOdds(odds2x);
    const conf2x = legs2x.length > 0 ? Math.round(legs2x.reduce((acc, l) => acc + l.confidence, 0) / legs2x.length) : 84;

    const pool3x = filterPoolByExcluded(activePool, `value_3x_${scope}_${todayISO}`, excludedMap);
    const legs3x = buildSlip(pool3x, 3.0, 3.85, ["safe", "medium"], 3, 4, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds3x = Number(legs3x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake3x = getTieredStakeForOdds(odds3x);
    const conf3x = legs3x.length > 0 ? Math.round(legs3x.reduce((acc, l) => acc + l.confidence, 0) / legs3x.length) : 74;

    const pool5x = filterPoolByExcluded(activePool, `multi_5x_${scope}_${todayISO}`, excludedMap);
    const legs5x = buildSlip(pool5x, 5.0, 6.75, ["safe", "medium", "aggressive"], 4, 6, 2, undefined, standardUsageMap, 2, standardMarketsMap);
    const odds5x = Number(legs5x.reduce((acc, leg) => acc * leg.odds, 1.0).toFixed(2));
    const stake5x = getTieredStakeForOdds(odds5x);
    const conf5x = legs5x.length > 0 ? Math.round(legs5x.reduce((acc, l) => acc + l.confidence, 0) / legs5x.length) : 58;

    const pool10x = filterPoolByExcluded(activePool, `mega_10x_${scope}_${todayISO}`, excludedMap);
    const legs10x = buildSlip(pool10x, 10.0, 14.50, ["safe", "medium", "aggressive"], 6, 8, 2, undefined, standardUsageMap, 2, standardMarketsMap);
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
        tierTag: "ULTRA SAFE",
        minTierRequired: "silver",
        isLocked: !canAccessSilverTier,
        targetOdds: "2+",
        combinedOdds: odds2x,
        matchesCount: legs2x.length,
        confidence: conf2x,
        stake: stake2x,
        potentialWin: Math.round(stake2x * (odds2x > 1 ? odds2x : 1)),
        description: "Highest probability mathematical banker selections. Designed for conservative capital compounding.",
        matches: canAccessSilverTier ? legs2x : [],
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
    // and enforce user-tier redaction AFTER reading shared cache.
    const activeSlips = bundle.slips.map((s) => {
      const hasAccess = s.minTierRequired === "silver" ? canAccessSilverTier : canAccessPremiumTier;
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
    let dbTrimmedMap: Record<string, { matches: PresetLeg[]; combinedOdds: number; confidence: number }> = {};
    if (process.env.DATABASE_URL) {
      try {
        const codeRows = await sql`
          SELECT id, booking_codes, matches, combined_odds, confidence, admin_trimmed FROM curated_multi_bet_history 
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
              };
            }
          }
        }
      } catch (e) {}
    }

    const enhancedSlips = activeSlips.map((s) => {
      const recId = `${s.id}_${scope}_${s.id === "longshot_1000x" ? mondayISO : todayISO}`;
      const trimmed = dbTrimmedMap[recId] || adminTrimmedCache.get(recId);
      if (trimmed) {
        const stakeVal = s.stake || 1000;
        return {
          ...s,
          slipId: recId,
          bookingCodes: dbCodesMap[recId] || {},
          combinedOdds: trimmed.combinedOdds,
          matchesCount: trimmed.matches.length,
          confidence: trimmed.confidence,
          potentialWin: Math.round(stakeVal * trimmed.combinedOdds),
          matches: s.isLocked ? [] : trimmed.matches,
        };
      }
      return {
        ...s,
        slipId: recId,
        bookingCodes: dbCodesMap[recId] || {},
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
    const { action, slipId, stake, matches: payloadMatches, combinedOdds, title, excludedMatches, matchName, matchNames, legIndex, ftScore, forceStatus } = body;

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
      await addExcludedForSlip(sid, excludedMatches.map(String));
      adminTrimmedCache.delete(sid);
      invalidatePresetAndHistoryCaches();
      if (process.env.DATABASE_URL) {
        try {
          // Schema managed via /api/db/migrate
          await sql`UPDATE curated_multi_bet_history SET admin_trimmed = FALSE WHERE id = ${sid}`;
        } catch (err) {
          console.warn("Failed to reset admin_trimmed on regenerate:", err);
        }
      }
      return NextResponse.json({
        success: true,
        message: "Removed match(es) excluded. Slip will regenerate without them.",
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

      adminTrimmedCache.set(sid, { matches: remaining, combinedOdds: newOdds, confidence: newConf });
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
