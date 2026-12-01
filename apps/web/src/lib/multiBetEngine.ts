import { analyzeMatchOutliers } from "@/utils/outlierEngine";
import { parseFtScore, parseMatchKickoffMs, resolveSlipStake, toSafeDateISO } from "@/lib/settlement";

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

export type CuratedRequiredTier = "free" | "silver" | "premium";
export type CuratedUserTier = "free" | "silver" | "premium" | "admin";

export interface PresetSlip {
  id: string;
  slipId?: string;
  title: string;
  badge: string;
  tierTag: string;
  minTierRequired: CuratedRequiredTier;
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

export function getRequiredTierForCuratedSlip(slipIdOrBase: string): CuratedRequiredTier {
  const id = String(slipIdOrBase || "").toLowerCase();
  if (id === "banker_2x" || id.startsWith("banker_2x_")) return "free";
  if (
    id === "value_3x" ||
    id.startsWith("value_3x_") ||
    id === "today_top_picks_15" ||
    id.startsWith("today_top_picks_15_")
  ) {
    return "silver";
  }
  if (
    id === "multi_5x" ||
    id.startsWith("multi_5x_") ||
    id === "multiplier_5x" ||
    id.startsWith("multiplier_5x_") ||
    id === "mega_10x" ||
    id.startsWith("mega_10x_") ||
    id.startsWith("jackpot_") ||
    id.startsWith("longshot_")
  ) {
    return "premium";
  }
  return "free";
}

export function isCuratedSlipId(slipIdOrCode: string): boolean {
  const id = String(slipIdOrCode || "").toLowerCase();
  return (
    id.startsWith("banker_2x") ||
    id.startsWith("value_3x") ||
    id.startsWith("today_top_picks_15") ||
    id.startsWith("multi_5x") ||
    id.startsWith("multiplier_5x") ||
    id.startsWith("mega_10x") ||
    id.startsWith("jackpot_") ||
    id.startsWith("longshot_")
  );
}

export function canUserAccessCuratedTier(
  requiredTier: CuratedRequiredTier,
  userTier: CuratedUserTier
): boolean {
  if (requiredTier === "free") return true;
  if (requiredTier === "silver") {
    return userTier === "silver" || userTier === "premium" || userTier === "admin";
  }
  return userTier === "premium" || userTier === "admin";
}

export type RiskLevel = "safe" | "medium" | "aggressive";

export interface MarketCandidate {
  market: string;
  option: string;
  odds: number;
  confidence: number;
  qualityScore: number;
  consensusCount: number;
  leagueTier: 1 | 2 | 3 | 4;
  hasBookieOdds: boolean;
  risk: RiskLevel;
  reason: string;
}

export interface SlipPresetSpec {
  id: string;
  poolKey: "today" | "weekend" | "sevenDay" | "fifteenDay" | "marathon";
  preferredRisks: RiskLevel[];
  targetMinOdds: number;
  targetMaxOdds: number;
  minLegs: number;
  maxLegs: number;
  maxPerLeague: number;
  maxGlobalUsage: number;
  maxAllowedDateISO?: string;
  isOddsFree?: boolean;
  minConfidence?: number;
  title?: string;
  targetOddsLabel?: string;
}

/* ------------------------------------------------------------------ */
/*  Safe Normalization & Date Helpers (Lagos WAT)                     */
/* ------------------------------------------------------------------ */

export function normalizeExcludedKey(name: string): string {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function filterPoolByExcluded(
  pool: any[],
  slipId: string,
  excludedMap: Map<string, Set<string>>
): any[] {
  const excludedSet = excludedMap.get(slipId);
  if (!excludedSet || excludedSet.size === 0) return pool;
  return pool.filter((m) => {
    const matchName = m.match || `${m.homeTeam || ""} - ${m.awayTeam || ""}`;
    const k1 = normalizeExcludedKey(matchName);
    const k2 = normalizeExcludedKey(`${m.homeTeam || ""} vs ${m.awayTeam || ""}`);
    return !excludedSet.has(k1) && !excludedSet.has(k2);
  });
}

export function toNum(val: any, fallback = 0): number {
  if (val === null || val === undefined || val === "") return fallback;
  const cleaned = typeof val === "string" ? val.replace(/%/g, "").trim() : val;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

/** Normalize rate fields that may arrive as 0..1 decimals or 0..100 percentages. */
export function pctNum(val: any): number {
  const n = toNum(val, 0);
  if (n <= 0) return 0;
  return n <= 1 ? n * 100 : n;
}

/** Normalize home/away W-D-L venue splits whether stored as counts, decimals, or percentages. */
function normalizeSplitRates(winRaw: any, drawRaw: any, lostRaw: any): { win: number; draw: number; lost: number } {
  const wRaw = toNum(winRaw, 0);
  const dRaw = toNum(drawRaw, 0);
  const lRaw = toNum(lostRaw, 0);
  const total = wRaw + dRaw + lRaw;
  if (total <= 0) return { win: 0, draw: 0, lost: 0 };
  if (total <= 1.05) {
    return { win: wRaw * 100, draw: dRaw * 100, lost: lRaw * 100 };
  }
  if (total <= 45) {
    return {
      win: (wRaw / total) * 100,
      draw: (dRaw / total) * 100,
      lost: (lRaw / total) * 100,
    };
  }
  return { win: wRaw, draw: dRaw, lost: lRaw };
}

export function getLagosDateISO(offsetDays = 0): string {
  const d = new Date();
  if (offsetDays !== 0) d.setDate(d.getDate() + offsetDays);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function getMatchDateStr(m: any): string {
  const raw = String(m.date || m.dateRaw || m.dateISO || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  try {
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  } catch {}
  return "";
}

export function getDayOfWeekInLagos(dateStr: string): number {
  if (!dateStr || !dateStr.includes("-")) return -1;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return dt.getUTCDay();
}

export function getCurrentMondayToSundayRange() {
  const todayLagos = getLagosDateISO(0);
  const dayOfWeek = getDayOfWeekInLagos(todayLagos);
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mondayISO = getLagosDateISO(diffToMonday);
  const sundayISO = getLagosDateISO(diffToMonday + 6);
  return { mondayISO, sundayISO };
}

export function getUpcomingWeekendRange() {
  const todayISO = getLagosDateISO(0);
  const dow = getDayOfWeekInLagos(todayISO);
  let friOffset = 0;
  if (dow === 5) friOffset = 0;
  else if (dow === 6) friOffset = -1;
  else if (dow === 0) friOffset = -2;
  else friOffset = 5 - dow;

  const friISO = getLagosDateISO(friOffset);
  const satISO = getLagosDateISO(friOffset + 1);
  const sunISO = getLagosDateISO(friOffset + 2);
  return { friISO, satISO, sunISO };
}

export function isMatchFinished(dateStr: string, timeStr?: string): boolean {
  const todayISO = getLagosDateISO(0);
  if (!dateStr) return false;
  const d = dateStr.slice(0, 10);
  if (d > todayISO) return false;
  if (d < todayISO) return true;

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
    return currentMinutes >= matchMinutes + 110;
  } catch {
    return false;
  }
}

export function isMatchEligibleForNewSlip(m: any): boolean {
  const existingScore = parseFtScore(
    m?.ftScore ?? m?.ft_score ?? m?.raw_data?.ftScore ?? m?.raw_data?.ft_score
  );
  if (existingScore) return false;
  const dateStr = toSafeDateISO(m?.date || m?.dateRaw || "");
  if (!dateStr) return false;
  const koMs = parseMatchKickoffMs(dateStr, m?.time);
  if (koMs !== null) {
    return Date.now() < koMs + 10 * 60 * 1000;
  }
  return !isMatchFinished(dateStr, m?.time);
}

export function isWeekendMatch(m: any): boolean {
  const d = getMatchDateStr(m);
  if (!d) return false;
  const { friISO, satISO, sunISO } = getUpcomingWeekendRange();

  if (d === satISO || d === sunISO) return true;
  if (d === friISO) {
    const timeStr = String(m.time || "").trim();
    if (!timeStr) return true;
    const hour = parseInt(timeStr.split(":")[0], 10);
    return isNaN(hour) || hour >= 17;
  }
  return false;
}

export function buildScopeMatchPools(allMatches: any[], scope: string) {
  const todayISO = getLagosDateISO(0);
  const day7ISO = getLagosDateISO(7);
  const day15ISO = getLagosDateISO(15);
  const day30ISO = getLagosDateISO(30);
  const { mondayISO, sundayISO } = getCurrentMondayToSundayRange();
  const { sunISO: weekendSunISO } = getUpcomingWeekendRange();

  const rawTodayMatches = allMatches.filter((m) => getMatchDateStr(m) === todayISO);
  const upcomingTodayMatches = rawTodayMatches.filter(isMatchEligibleForNewSlip);
  const todayMatches =
    upcomingTodayMatches.length >= 4
      ? upcomingTodayMatches
      : rawTodayMatches.filter((m) => !parseFtScore(m?.ftScore ?? m?.ft_score ?? m?.raw_data?.ftScore));
  const insufficientTodayMatches = scope === "today" && todayMatches.length < 4;

  const weekendMatches = allMatches.filter((m) => isWeekendMatch(m) && isMatchEligibleForNewSlip(m));
  const candidateWeekend =
    weekendMatches.length >= 16
      ? weekendMatches
      : [
          ...weekendMatches,
          ...allMatches.filter((m) => {
            const d = getMatchDateStr(m);
            return d && d > weekendSunISO && d <= day7ISO && isMatchEligibleForNewSlip(m);
          }),
        ];

  const sevenDayMatches = allMatches.filter((m) => {
    const d = getMatchDateStr(m);
    return d && d >= mondayISO && d <= sundayISO && isMatchEligibleForNewSlip(m);
  });
  const candidate7Day =
    sevenDayMatches.length >= 12
      ? sevenDayMatches
      : allMatches.filter((m) => {
          const d = getMatchDateStr(m);
          return d && d >= todayISO && d <= sundayISO && isMatchEligibleForNewSlip(m);
        });

  const candidate15Day = allMatches.filter((m) => {
    const d = getMatchDateStr(m);
    return d && d >= todayISO && d <= day15ISO && isMatchEligibleForNewSlip(m);
  });

  const marathonMatches = allMatches.filter((m) => {
    const d = getMatchDateStr(m);
    return d && d > day15ISO && d <= day30ISO && isMatchEligibleForNewSlip(m);
  });
  const finalMarathonPool =
    marathonMatches.length >= 14
      ? marathonMatches
      : allMatches.filter((m) => {
          const d = getMatchDateStr(m);
          return d && d >= todayISO && d <= day30ISO && isMatchEligibleForNewSlip(m);
        });

  return {
    todayISO,
    day7ISO,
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
    activePool: scope === "weekend" ? candidateWeekend : todayMatches,
  };
}

export function resolveSlipPresetSpec(
  slipIdOrBase: string,
  scope: string,
  pools: ReturnType<typeof buildScopeMatchPools>
): SlipPresetSpec | null {
  const raw = String(slipIdOrBase || "");
  let baseId = raw;
  const knownBases = [
    "jackpot_weekend_1000x",
    "jackpot_7day_1000x",
    "jackpot_15day_1000x",
    "jackpot_marathon_1000x",
    "today_top_picks_15",
    "banker_2x",
    "value_3x",
    "multi_5x",
    "multiplier_5x",
    "mega_10x",
  ];
  for (const b of knownBases) {
    if (raw === b || raw.startsWith(`${b}_`)) {
      baseId = b === "multiplier_5x" ? "multi_5x" : b;
      break;
    }
  }

  switch (baseId) {
    case "jackpot_weekend_1000x":
      return {
        id: "jackpot_weekend_1000x",
        poolKey: "weekend",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 1000.0,
        targetMaxOdds: 1600.0,
        minLegs: 13,
        maxLegs: 17,
        maxPerLeague: 2,
        maxGlobalUsage: 2,
        maxAllowedDateISO: pools.weekendSunISO,
        title: "Weekend 1,000x+ Mega Longshot",
        targetOddsLabel: "1000+",
      };
    case "jackpot_7day_1000x":
      return {
        id: "jackpot_7day_1000x",
        poolKey: "sevenDay",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 2000.0,
        targetMaxOdds: 2800.0,
        minLegs: 15,
        maxLegs: 19,
        maxPerLeague: 2,
        maxGlobalUsage: 2,
        maxAllowedDateISO: pools.sundayISO,
        title: "7-Day 2,000x+ Syndicate Acca",
        targetOddsLabel: "2000+",
      };
    case "jackpot_15day_1000x":
      return {
        id: "jackpot_15day_1000x",
        poolKey: "fifteenDay",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 3500.0,
        targetMaxOdds: 4800.0,
        minLegs: 16,
        maxLegs: 21,
        maxPerLeague: 3,
        maxGlobalUsage: 2,
        maxAllowedDateISO: pools.day15ISO,
        title: "15-Day 3,500x+ Fortnight Builder",
        targetOddsLabel: "3500+",
      };
    case "jackpot_marathon_1000x":
      return {
        id: "jackpot_marathon_1000x",
        poolKey: "marathon",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 5000.0,
        targetMaxOdds: 12000.0,
        minLegs: 18,
        maxLegs: 23,
        maxPerLeague: 3,
        maxGlobalUsage: 2,
        maxAllowedDateISO: pools.day30ISO,
        title: "15+ Days 5,000x+ Ultra Marathon",
        targetOddsLabel: "5000+",
      };
    case "banker_2x":
      return {
        id: "banker_2x",
        poolKey: scope === "weekend" ? "weekend" : "today",
        preferredRisks: ["safe"],
        targetMinOdds: 2.0,
        targetMaxOdds: 2.45,
        minLegs: 2,
        maxLegs: 3,
        maxPerLeague: 2,
        maxGlobalUsage: 2,
        title: scope === "weekend" ? "Weekend Banker Double" : "Daily Banker Double",
        targetOddsLabel: "2+",
      };
    case "value_3x":
      return {
        id: "value_3x",
        poolKey: scope === "weekend" ? "weekend" : "today",
        preferredRisks: ["safe", "medium"],
        targetMinOdds: 3.0,
        targetMaxOdds: 3.85,
        minLegs: 3,
        maxLegs: 4,
        maxPerLeague: 2,
        maxGlobalUsage: 2,
        title: scope === "weekend" ? "Weekend Value Treble" : "Daily Value Treble",
        targetOddsLabel: "3+",
      };
    case "multi_5x":
      return {
        id: "multi_5x",
        poolKey: scope === "weekend" ? "weekend" : "today",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 5.0,
        targetMaxOdds: 6.75,
        minLegs: 4,
        maxLegs: 6,
        maxPerLeague: 2,
        maxGlobalUsage: 2,
        title: scope === "weekend" ? "Weekend 5x Multiplier" : "Daily 5x Multiplier",
        targetOddsLabel: "5+",
      };
    case "mega_10x":
      return {
        id: "mega_10x",
        poolKey: scope === "weekend" ? "weekend" : "today",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 10.0,
        targetMaxOdds: 14.5,
        minLegs: 6,
        maxLegs: 8,
        maxPerLeague: 2,
        maxGlobalUsage: 2,
        title: scope === "weekend" ? "Weekend 10x Mega Accumulator" : "Daily 10x Mega Accumulator",
        targetOddsLabel: "10+",
      };
    case "today_top_picks_15":
      return {
        id: "today_top_picks_15",
        poolKey: "today",
        preferredRisks: ["safe", "medium", "aggressive"],
        targetMinOdds: 1.0,
        targetMaxOdds: 100.0,
        minLegs: 5,
        maxLegs: 15,
        maxPerLeague: 3,
        maxGlobalUsage: 3,
        isOddsFree: true,
        minConfidence: 65,
        title: "Daily Top 5–15 Statistical Picks",
        targetOddsLabel: "STATS",
      };
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Quantitative Context Engines: League, Table, Motivation, Form, H2H*/
/* ------------------------------------------------------------------ */

export function getLeaguePrestigeInfo(
  countryRaw: string,
  leagueRaw: string
): { tier: 1 | 2 | 3 | 4; bonus: number; label: string } {
  const c = String(countryRaw || "").toLowerCase().trim();
  const l = String(leagueRaw || "").toLowerCase().trim();
  const full = `${c} ${l}`;

  const isLowerTrap =
    /\b(u17|u18|u19|u20|u21|u23|reserve|reserves|youth|women|feminine|femenina|amateur|regional|oberliga|regionalliga|tercera|segunda rfef|serie c|serie d|league one|league two|national league|3\. liga|iii liga|ii liga|group [a-z]|primera b|primera c|division [34]|league [34]|2nd division|3rd division)\b/i.test(
      full
    );
  if (isLowerTrap) {
    return { tier: 4, bonus: -18, label: "Lower / Development Tier" };
  }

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

export function analyzeStandingsAndMotivation(m: any) {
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
      goalsMotivationBoost += 2;
    }
    if (homePos >= 8 && homePos <= 13 && awayPos >= 8 && awayPos <= 13 && Math.abs(posGap) <= 2) {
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

export function parseFormPoints(formRaw: any, recentRaw: any) {
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let goalSum = 0;
  let scoreMatches = 0;

  const wdl = String(formRaw || "").toUpperCase().replace(/[^WDL]/g, "").slice(-5);
  if (wdl.length >= 2) {
    for (const ch of wdl) {
      if (ch === "W") wins++;
      else if (ch === "D") draws++;
      else if (ch === "L") losses++;
    }
  }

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

export function analyzeRecentMatches(m: any) {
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

export function analyzeH2HProfile(m: any) {
  let gp = toNum(m.H2H_GP ?? m.h2hGP);
  const hWins = toNum(m.H2H_H ?? m.h2hH);
  const draws = toNum(m.H2H_D ?? m.h2hD);
  const aWins = toNum(m.H2H_A ?? m.h2hA);
  const ov = toNum(m.H2H_OV ?? m.h2hOV);
  const un = toNum(m.H2H_UN ?? m.h2hUN);
  const gg = toNum(m.H2H_GG ?? m.h2hGG);
  const ng = toNum(m.H2H_NG ?? m.h2hNG);

  const toRate = (v: number) => (gp > 0 && v <= gp ? (v / gp) * 100 : v);
  const hRate = toRate(hWins);
  const dRate = toRate(draws);
  const aRate = toRate(aWins);
  const ovRate = toRate(ov);
  const unRate = toRate(un);
  const ggRate = toRate(gg);
  const ngRate = ng > 0 ? toRate(ng) : ggRate > 0 ? Math.max(0, 100 - ggRate) : 0;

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
    bttsNoRate: ngRate,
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

export function computePoissonMetrics(m: any) {
  const md = m?.raw_data && typeof m.raw_data === "object" ? { ...m.raw_data, ...m } : m;
  const hgs = toNum(md.hgs);
  const hgc = toNum(md.hgc);
  const ags = toNum(md.ags);
  const agc = toNum(md.agc);
  const avg = toNum(md.avg);

  let lambdaH = hgs > 0 && agc > 0 ? (hgs + agc) / 2 : hgs || agc || (avg > 0 ? avg * 0.54 : 1.35);
  let lambdaA = ags > 0 && hgc > 0 ? (ags + hgc) / 2 : ags || hgc || (avg > 0 ? avg * 0.46 : 1.1);
  lambdaH = Math.max(0.25, Math.min(3.8, lambdaH));
  lambdaA = Math.max(0.2, Math.min(3.5, lambdaA));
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
    pBttsNo: (1 - pBtts) * 100,
    pHomeAndOver15: pHomeAndOver15 * 100,
    pAwayAndOver15: pAwayAndOver15 * 100,
    p1XAndOver15: p1XAndOver15 * 100,
    pX2AndOver15: pX2AndOver15 * 100,
    pGGAndOver25: pGGAndOver25 * 100,
  };
}

/* ------------------------------------------------------------------ */
/*  Candidate Market Extractor (Tightened Multi-Factor + Bookie Sync) */
/* ------------------------------------------------------------------ */

export function extractEligibleMarkets(
  m: any,
  options?: { ignoreOddsAvailability?: boolean }
): MarketCandidate[] {
  const ignoreOdds = Boolean(options?.ignoreOddsAvailability);
  const md = m?.raw_data && typeof m.raw_data === "object" ? { ...m.raw_data, ...m } : m;
  const candidates: MarketCandidate[] = [];

  const country = String(md.country || md.Country || "");
  const league = String(md.fullLeague || md.league || "");
  const prestige = getLeaguePrestigeInfo(country, league);
  const standings = analyzeStandingsAndMotivation(md);
  const recent = analyzeRecentMatches(md);
  const h2h = analyzeH2HProfile(md);
  const poisson = computePoissonMetrics(md);

  const hWin = pctNum(md.homeWin ?? md.home_win);
  const aWin = pctNum(md.awayWin ?? md.away_win);
  const draw = pctNum(md.draw ?? md.draw_prob);

  const homeVenue = normalizeSplitRates(md.hWin, md.hDraw, md.hLost);
  const awayVenue = normalizeSplitRates(md.aWin, md.aDraw, md.aLost);
  const hGrp = String(md.hGrp || "").trim().toUpperCase();
  const aGrp = String(md.aGrp || "").trim().toUpperCase();
  const isBothLowGroup = (hGrp === "D" || hGrp === "E") && (aGrp === "D" || aGrp === "E");
  const hasLowGroup = isBothLowGroup || hGrp === "D" || hGrp === "E" || aGrp === "D" || aGrp === "E";
  const groupPenalty = isBothLowGroup ? -8 : hasLowGroup ? -2 : 0;

  const hOdds = toNum(md.homeOdds ?? md.home_odds);
  const aOdds = toNum(md.awayOdds ?? md.away_odds);
  const dc1X = toNum(md.dc1X ?? md.dc1x);
  const dcX2 = toNum(md.dcX2 ?? md.dcx2);
  const dc12 = toNum(md.dc12);
  const o15Odds = toNum(md.o15Odds ?? md.o15_odds);
  const o25Odds = toNum(md.o25Odds ?? md.o25_odds);
  const u25Odds = toNum(md.u25Odds ?? md.u25_odds);
  const u35Odds = toNum(md.u35Odds ?? md.u35_odds);
  const bttsYesOdds = toNum(md.bttsYesOdds ?? md.btts_yes_odds);
  const bttsNoOdds = toNum(md.bttsNoOdds ?? md.btts_no_odds);

  const hppg = toNum(md.hppg);
  const appg = toNum(md.appg);
  const un25 = pctNum(md.un25);
  const ov25 = pctNum(md.ov25 || md.o25);
  const hgs = toNum(md.hgs);
  const hgc = toNum(md.hgc);
  const ags = toNum(md.ags);
  const agc = toNum(md.agc);
  const hcs = pctNum(md.hcs);
  const acs = pctNum(md.acs);
  const hfts = pctNum(md.hfts ?? md.hFailedToScore);
  const afts = pctNum(md.afts ?? md.aFailedToScore);
  const avgGoals = toNum(md.avg) || poisson.lambdaTotal;
  const h2hUN = toNum(md.h2hUN ?? md.H2H_UN);
  const hOv2 = pctNum(md.hOv2);
  const aOv2 = pctNum(md.aOv2);
  const hBtts = pctNum(md.hBtts);
  const aBtts = pctNum(md.aBtts);
  const cleanSheetAvg = (hcs + acs) / 2;
  const ftsAvg = (hfts + afts) / 2;
  const parsedScore = parseFtScore(md.cScore || md.predictedScore);
  const modelRating = toNum(md.rating, 50);
  const outlier = analyzeMatchOutliers(md);

  const drawScoreSum = toNum(md.score00) + toNum(md.score11) + toNum(md.score22);
  const under25ScoreSum =
    toNum(md.score00) +
    toNum(md.score10) +
    toNum(md.score01) +
    toNum(md.score20) +
    toNum(md.score02) +
    toNum(md.score11);
  const ngScoreSum =
    toNum(md.score00) +
    toNum(md.score10) +
    toNum(md.score20) +
    toNum(md.score01) +
    toNum(md.score02);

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
  ]
    .filter(Boolean)
    .join(" • ");

  const pushCandidate = (c: {
    market: string;
    option: string;
    bookieOdds: number;
    fairOdds: number;
    confidence: number;
    consensusCount: number;
    contextBonus?: number;
    risk: RiskLevel;
    reason: string;
  }) => {
    const hasBookieOdds = c.bookieOdds >= 1.12;
    if (!ignoreOdds && c.fairOdds <= 1.05 && !hasBookieOdds) return;
    const finalOdds = hasBookieOdds
      ? Number(c.bookieOdds.toFixed(2))
      : ignoreOdds
      ? 0
      : Number(c.fairOdds.toFixed(2));
    const oAdj = outlier.getMarketAdjustment(c.market, c.option);
    if (oAdj.isTrap && !ignoreOdds) return;

    const conf = Math.round(Math.max(42, Math.min(96, c.confidence + oAdj.probDelta * 0.55)));
    const ratingAdj = (modelRating - 50) * 0.14 + outlier.ratingBoost * 0.5;
    const trapPenalty =
      oAdj.isTrap
        ? -18
        : outlier.isVolatileOutlier && (c.market === "1X2" || c.market === "Combo")
        ? -10
        : 0;

    const bookieBonus = !ignoreOdds ? (hasBookieOdds ? 10 : -16) : hasBookieOdds ? 4 : 0;
    let evBonus = 0;
    let variancePenalty = c.risk === "aggressive" ? 7 : c.risk === "medium" ? 2 : -4;
    if (finalOdds > 1.08) {
      const evEdge = conf - 100 / finalOdds;
      if (evEdge > 0 && evEdge <= 18) evBonus = evEdge * 0.45;
      else if (evEdge > 18 && finalOdds >= 1.75) variancePenalty += 8;
      else if (evEdge < -8) evBonus = evEdge * 0.7;
      if (finalOdds >= 1.9) variancePenalty += (finalOdds - 1.75) * 14;
      else if (finalOdds >= 1.65) variancePenalty += (finalOdds - 1.55) * 6;
    }

    const consensusBonus = c.consensusCount * 4.2;
    const qualityScore =
      conf +
      prestige.bonus +
      ratingAdj +
      groupPenalty +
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
      reason: contextTag
        ? `${c.reason} • ${c.consensusCount} signals (${contextTag})`
        : `${c.reason} • ${c.consensusCount} signals`,
    });
  };

  const homeFormBoost = recent.homeIsSlumping ? -12 : recent.homeIsHot ? 5 : recent.recentDelta >= 0.7 ? 3 : 0;
  const awayFormBoost = recent.awayIsSlumping ? -12 : recent.awayIsHot ? 5 : recent.recentDelta <= -0.7 ? 3 : 0;
  const h2hHomeBoost = h2h.hasH2H ? (h2h.homeUnbeatenRate >= 75 ? 4 : h2h.awayWinRate >= 60 ? -8 : 0) : 0;
  const h2hAwayBoost = h2h.hasH2H ? (h2h.awayUnbeatenRate >= 75 ? 4 : h2h.homeWinRate >= 60 ? -8 : 0) : 0;
  const h2hGoalBoost = h2h.hasH2H ? (h2h.ov25Rate >= 65 || h2h.recentAvgGoals >= 2.8 ? 4 : h2h.un25Rate >= 65 ? -6 : 0) : 0;

  // 1. Double Chance 1X
  const raw1XProb = hWin + draw;
  const blended1X = poisson.p1X > 0 ? raw1XProb * 0.68 + poisson.p1X * 0.32 : raw1XProb;
  const fair1XOdds = blended1X > 0 ? Number((1 / ((blended1X / 100) * 1.07)).toFixed(2)) : 1.28;
  const eff1XOdds = dc1X >= 1.15 ? dc1X : fair1XOdds;
  const ok1XOdds = ignoreOdds || (eff1XOdds >= 1.14 && eff1XOdds <= 1.55);
  const venueHomeNotWeak = homeVenue.lost === 0 || homeVenue.lost <= 38;
  const canDo1X =
    ok1XOdds &&
    raw1XProb >= 72 &&
    poisson.p1X >= 68 &&
    !recent.homeIsSlumping &&
    standings.awayEdge < 4 &&
    venueHomeNotWeak &&
    (hppg >= 1.25 || hWin >= 42) &&
    (!recent.hasRecent || recent.away.ppg - recent.home.ppg <= 0.9);
  if (canDo1X) {
    const isFortress = hppg >= 1.65 || hWin >= 52 || standings.homeEdge >= 4;
    const consensus1X = countTrue([
      raw1XProb >= 75,
      poisson.p1X >= 72,
      hppg >= 1.5 && (appg === 0 || hppg >= appg + 0.2),
      recent.hasRecent && !recent.homeIsSlumping && recent.recentDelta >= 0,
      standings.homeEdge >= 3,
      h2h.hasH2H && h2h.homeUnbeatenRate >= 70,
      homeVenue.win > 0 && homeVenue.lost <= 25,
    ]);
    const adjConf =
      blended1X +
      (isFortress ? 3 : 0) +
      standings.homeEdge * 0.45 +
      homeFormBoost * 0.45 +
      h2hHomeBoost * 0.45;
    pushCandidate({
      market: "Double Chance",
      option: "1X",
      bookieOdds: dc1X,
      fairOdds: fair1XOdds,
      confidence: Math.min(93, adjConf),
      consensusCount: consensus1X,
      contextBonus: standings.homeEdge + homeFormBoost + h2hHomeBoost,
      risk: consensus1X >= 2 ? "safe" : "medium",
      reason: isFortress
        ? `Home fortress (${hppg.toFixed(2)} PPG) & ${Math.round(blended1X)}% 1X consensus`
        : `Strong 1X cushion (${Math.round(blended1X)}%)`,
    });
  }

  // 2. Double Chance X2
  const rawX2Prob = aWin + draw;
  const blendedX2 = poisson.pX2 > 0 ? rawX2Prob * 0.68 + poisson.pX2 * 0.32 : rawX2Prob;
  const fairX2Odds = blendedX2 > 0 ? Number((1 / ((blendedX2 / 100) * 1.07)).toFixed(2)) : 1.32;
  const effX2Odds = dcX2 >= 1.15 ? dcX2 : fairX2Odds;
  const isHomeStrong = hppg >= 1.35 || hWin >= 35 || recent.homeIsHot || standings.homeEdge >= 4;
  const isAwaySuperior = (appg >= 1.55 && appg - hppg >= 0.3 && aWin >= 42) || standings.awayEdge >= 6;
  const okX2Odds = ignoreOdds || (effX2Odds >= 1.15 && effX2Odds <= 1.55);
  const venueAwayNotWeak = awayVenue.lost === 0 || awayVenue.lost <= 38;
  if (
    !isHomeStrong &&
    isAwaySuperior &&
    !recent.awayIsSlumping &&
    standings.homeEdge < 3 &&
    venueAwayNotWeak &&
    okX2Odds &&
    rawX2Prob >= 72 &&
    poisson.pX2 >= 68
  ) {
    const consensusX2 = countTrue([
      rawX2Prob >= 74,
      poisson.pX2 >= 72,
      appg >= 1.65 && appg - hppg >= 0.4,
      recent.hasRecent && !recent.awayIsSlumping && recent.recentDelta <= 0,
      standings.awayEdge >= 4,
      h2h.hasH2H && h2h.awayUnbeatenRate >= 70,
      awayVenue.win > 0 && awayVenue.lost <= 25,
    ]);
    const adjConf =
      blendedX2 + standings.awayEdge * 0.45 + awayFormBoost * 0.45 + h2hAwayBoost * 0.45;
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

  // 3. Double Chance 12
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

  // 4. Over 1.5 Goals
  const teamO15Signal = [toNum(md.hgsOver15), toNum(md.agsOver15), toNum(md.hgcOver15), toNum(md.agcOver15)]
    .map((v) => (v > 0 && v <= 1 ? v * 100 : v))
    .filter((v) => v > 0);
  const empO15 = teamO15Signal.length > 0 ? teamO15Signal.reduce((a, b) => a + b, 0) / teamO15Signal.length : 0;
  const o15ModelProb = empO15 > 0 ? poisson.pOver15 * 0.62 + empO15 * 0.38 : poisson.pOver15;
  const fairO15Odds = o15ModelProb > 0 ? Number((1 / ((o15ModelProb / 100) * 1.06)).toFixed(2)) : 1.24;
  const effO15Odds = o15Odds >= 1.16 ? o15Odds : fairO15Odds;
  const notLowGoalTrap =
    (avgGoals === 0 || avgGoals >= 2.1) &&
    poisson.lambdaTotal >= 2.2 &&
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

  // 5. Clean 1X2 Home Win (Blocked on high draw-risk or poor home venue loss record)
  const canHomeWin =
    !outlier.isVolatileOutlier &&
    !isDrawRisk &&
    !(homeVenue.lost >= 40) &&
    (!isBothLowGroup || hWin >= 68) &&
    !recent.homeIsSlumping &&
    standings.awayEdge <= 1 &&
    homeFormBoost >= 0 &&
    hWin >= 58 &&
    poisson.pHome >= 52 &&
    hppg >= 1.55 &&
    (appg === 0 || hppg - appg >= 0.4) &&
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
      homeVenue.win >= 55 && (awayVenue.lost === 0 || awayVenue.lost >= 45),
    ]);
    const adjConf =
      hWin * 0.65 +
      poisson.pHome * 0.35 +
      (isFortress ? 4 : 0) +
      standings.homeEdge * 0.5 +
      homeFormBoost * 0.5 +
      h2hHomeBoost * 0.4;
    pushCandidate({
      market: "1X2",
      option: "Home",
      bookieOdds: hOdds,
      fairOdds: hWin > 0 ? Number((100 / hWin).toFixed(2)) : 1.55,
      confidence: Math.min(92, adjConf),
      consensusCount: consensusHome,
      contextBonus: standings.homeEdge + homeFormBoost + h2hHomeBoost,
      risk: isFortress && consensusHome >= 3 ? "safe" : "medium",
      reason: isFortress
        ? `Dominant home fortress (${hppg.toFixed(2)} PPG) & ${Math.round(hWin)}% win`
        : `Multi-factor home edge (${Math.round(hWin)}%)`,
    });
  }

  // 6. Clean 1X2 Away Win (Blocked on high draw-risk or poor away venue loss record)
  const canAwayWin =
    !outlier.isVolatileOutlier &&
    !isDrawRisk &&
    !(awayVenue.lost >= 40) &&
    (!isBothLowGroup || aWin >= 65) &&
    !isHomeStrong &&
    !recent.awayIsSlumping &&
    awayFormBoost >= 0 &&
    aWin >= 58 &&
    poisson.pAway >= 50 &&
    appg >= 1.65 &&
    (hppg === 0 || appg - hppg >= 0.45) &&
    (ignoreOdds ? aWin >= 60 : aOdds >= 1.3 && aOdds <= 1.9);
  if (canAwayWin) {
    const consensusAway = countTrue([
      aWin >= 62,
      poisson.pAway >= 56,
      appg - hppg >= 0.65,
      recent.hasRecent && recent.away.wins >= 3 && recent.recentDelta <= -0.6,
      standings.awayEdge >= 4,
      h2h.hasH2H && h2h.awayWinRate >= 60,
      awayVenue.win >= 50 && (homeVenue.lost === 0 || homeVenue.lost >= 45),
    ]);
    const adjConf =
      aWin * 0.65 +
      poisson.pAway * 0.35 +
      standings.awayEdge * 0.5 +
      awayFormBoost * 0.5 +
      h2hAwayBoost * 0.4;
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

  // 7. Both Teams To Score (BTTS Yes) with predicted scoreline contradiction guard
  const rawBtts = pctNum(md.gg || md.btts);
  const bttsChance = rawBtts > 0 ? rawBtts * 0.62 + poisson.pBtts * 0.38 : poisson.pBtts;
  const fairBttsOdds = bttsChance > 0 ? Number((1 / ((bttsChance / 100) * 1.08)).toFixed(2)) : 1.68;
  const effBttsOdds = bttsYesOdds >= 1.42 ? bttsYesOdds : fairBttsOdds;
  const isScoreBttsShutoutLow =
    parsedScore !== null && parsedScore.total <= 1 && (parsedScore.hg === 0 || parsedScore.ag === 0);
  const scoreBttsPenalty =
    parsedScore !== null && (parsedScore.hg === 0 || parsedScore.ag === 0) ? -6 : 0;
  const isBttsContradicted =
    isScoreBttsShutoutLow ||
    cleanSheetAvg >= 38 ||
    (hcs >= 44 && acs >= 44) ||
    hfts >= 32 ||
    afts >= 32 ||
    (hgs > 0 && hgs < 1.15) ||
    (ags > 0 && ags < 1.05) ||
    (recent.recentGoalsAvg > 0 && recent.recentGoalsAvg < 2.25) ||
    (h2h.hasH2H && h2h.bttsRate > 0 && h2h.bttsRate <= 30);
  const h2hBttsAdj = h2h.hasH2H ? (h2h.bttsRate >= 65 ? 4 : h2h.bttsRate <= 25 ? -7 : 0) : 0;
  if (
    !isBttsContradicted &&
    bttsChance >= 62 &&
    poisson.pBtts >= 57 &&
    (ignoreOdds || (effBttsOdds >= 1.42 && effBttsOdds <= 2.05))
  ) {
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
      contextBonus: h2hBttsAdj + standings.goalsMotivationBoost + scoreBttsPenalty,
      risk: "aggressive",
      reason: `Dual scoring profile (Poisson BTTS ${Math.round(poisson.pBtts)}%, ${Math.round(bttsChance)}% blended)`,
    });
  }

  // 7B. Both Teams To Score - No (NG) on Defensive Shutout Profiles
  const rawNg = pctNum(md.ng);
  const ngChance =
    rawNg > 0
      ? rawNg * 0.62 + poisson.pBttsNo * 0.38
      : rawBtts > 0
      ? (100 - rawBtts) * 0.55 + poisson.pBttsNo * 0.45
      : poisson.pBttsNo;
  const fairNgOdds = ngChance > 0 ? Number((1 / ((ngChance / 100) * 1.08)).toFixed(2)) : 1.72;
  const effNgOdds = bttsNoOdds >= 1.42 ? bttsNoOdds : fairNgOdds;
  const isNgScoreSupported =
    !parsedScore || parsedScore.hg === 0 || parsedScore.ag === 0;
  const hasNgLock =
    (hcs >= 38 || acs >= 38) &&
    (hfts >= 34 || afts >= 34) &&
    (hcs + afts >= 76 || acs + hfts >= 76);
  const isNgContradicted =
    (hBtts > 52 && aBtts > 52) ||
    (recent.recentGoalsAvg > 0 && recent.recentGoalsAvg >= 2.6) ||
    (h2h.hasH2H && h2h.bttsRate >= 55) ||
    (avgGoals > 0 && avgGoals >= 2.55);
  if (
    !isNgContradicted &&
    hasNgLock &&
    isNgScoreSupported &&
    ngChance >= 62 &&
    poisson.pBttsNo >= 62 &&
    (ignoreOdds || (effNgOdds >= 1.42 && effNgOdds <= 2.1))
  ) {
    const consensusNG = countTrue([
      ngChance >= 64,
      poisson.pBttsNo >= 64,
      cleanSheetAvg >= 38,
      ftsAvg >= 34,
      ngScoreSum >= 44,
      h2h.hasH2H && (h2h.bttsNoRate >= 60 || (h2h.bttsRate > 0 && h2h.bttsRate <= 35)),
    ]);
    pushCandidate({
      market: "BTTS",
      option: "NG",
      bookieOdds: bttsNoOdds,
      fairOdds: fairNgOdds,
      confidence: Math.min(88, ngChance + (h2h.hasH2H && h2h.bttsNoRate >= 65 ? 3 : 0)),
      consensusCount: consensusNG,
      contextBonus: h2h.hasH2H && h2h.bttsNoRate >= 65 ? 3 : 0,
      risk: consensusNG >= 3 ? "medium" : "aggressive",
      reason: `Shutout lock (${Math.round(cleanSheetAvg)}% CS, ${Math.round(ftsAvg)}% FTS, ${Math.round(ngChance)}% NG)`,
    });
  }

  // 8. Over 2.5 Goals with cScore contradiction guard
  const o25Chance = ov25 > 0 ? ov25 * 0.62 + poisson.pOver25 * 0.38 : poisson.pOver25;
  const fairO25Odds = o25Chance > 0 ? Number((1 / ((o25Chance / 100) * 1.08)).toFixed(2)) : 1.72;
  const effO25Odds = o25Odds >= 1.45 ? o25Odds : fairO25Odds;
  const scoreOverContradicted = parsedScore !== null && parsedScore.total <= 1;
  const scoreOverPenalty = parsedScore !== null && parsedScore.total === 2 ? -4 : 0;
  const isOverContradicted =
    scoreOverContradicted ||
    cleanSheetAvg >= 36 ||
    ftsAvg >= 32 ||
    (avgGoals > 0 && avgGoals < 2.45) ||
    poisson.lambdaTotal < 2.65 ||
    (recent.recentGoalsAvg > 0 && recent.recentGoalsAvg < 2.3) ||
    (h2h.hasH2H && h2h.un25Rate >= 60);
  if (
    !isOverContradicted &&
    o25Chance >= 62 &&
    poisson.pOver25 >= 58 &&
    ((hOv2 >= 48 && aOv2 >= 45) || recent.recentGoalsAvg >= 2.65) &&
    (ignoreOdds || (effO25Odds >= 1.45 && effO25Odds <= 2.1))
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
      contextBonus: h2hGoalBoost + standings.goalsMotivationBoost + scoreOverPenalty,
      risk: "aggressive",
      reason: `High goal tempo (${poisson.lambdaTotal.toFixed(2)} xG, ${Math.round(o25Chance)}% O2.5)`,
    });
  }

  // 9. Under 2.5 Goals
  const hasCSDefense25 = cleanSheetAvg >= 45 || (hcs >= 42 && acs >= 42);
  const hasFTSSupport25 = ftsAvg >= 40 || (hfts >= 38 && afts >= 38);
  const isAvgGoalsLow25 = avgGoals > 0 && avgGoals <= 1.9;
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

  if (isUnder25Supported && (ignoreOdds || (effU25Odds >= 1.45 && effU25Odds <= 2.1))) {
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

  // 10. Under 3.5 Goals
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
    poisson.lambdaTotal <= 2.4 &&
    isAvgUnder35 &&
    hasU35DefensiveBase &&
    isPredUnder35 &&
    notHighScoringClash &&
    recentNotHighU35;
  const fairU35Odds =
    poisson.pUnder35 > 0 ? Number((1 / (Math.min(0.86, poisson.pUnder35 / 100) * 1.06)).toFixed(2)) : 1.28;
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

  // 11. Combo Bet Markets
  if (
    !outlier.isVolatileOutlier &&
    !isDrawRisk &&
    hWin >= 60 &&
    o15ModelProb >= 76 &&
    poisson.pHomeAndOver15 >= 52 &&
    !recent.homeIsSlumping &&
    standings.awayEdge < 3 &&
    hppg >= 1.65
  ) {
    const comboOdds =
      hOdds >= 1.28
        ? Number(Math.max(1.48, Math.min(2.35, hOdds * 1.18)).toFixed(2))
        : Number((1 / ((poisson.pHomeAndOver15 / 100) * 1.08)).toFixed(2));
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
        confidence: Math.round(
          Math.min(86, poisson.pHomeAndOver15 * 0.45 + hWin * 0.55 + standings.homeEdge * 0.4)
        ),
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
        confidence: Math.round(
          Math.min(88, poisson.p1XAndOver15 * 0.48 + (raw1XProb + o15ModelProb) * 0.26)
        ),
        consensusCount: consensus1XO15,
        contextBonus: standings.homeEdge + h2hHomeBoost,
        risk: consensus1XO15 >= 3 ? "safe" : "medium",
        reason: `1X cushion + Over 1.5 synergy (${Math.round(poisson.p1XAndOver15)}% Poisson)`,
      });
    }
  }

  if (
    !isBttsContradicted &&
    !isOverContradicted &&
    bttsChance >= 64 &&
    o25Chance >= 64 &&
    poisson.pGGAndOver25 >= 48
  ) {
    const baseBtts = bttsYesOdds >= 1.4 ? bttsYesOdds : fairBttsOdds;
    const comboGG25Odds = Number(Math.max(1.8, Math.min(2.45, baseBtts * 1.22)).toFixed(2));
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
        bookieOdds: bttsYesOdds >= 1.4 && o25Odds >= 1.4 ? comboGG25Odds : 0,
        fairOdds: comboGG25Odds,
        confidence: Math.round(
          Math.min(80, (bttsChance + o25Chance) * 0.44 + h2hGoalBoost * 0.6)
        ),
        consensusCount: consensusGG25,
        contextBonus: h2hGoalBoost + h2hBttsAdj,
        risk: "aggressive",
        reason: `Attacking shootout (${Math.round(bttsChance)}% BTTS & ${Math.round(o25Chance)}% O2.5)`,
      });
    }
  }

  if (
    !outlier.isVolatileOutlier &&
    !isDrawRisk &&
    aWin >= 56 &&
    o15ModelProb >= 75 &&
    poisson.pAwayAndOver15 >= 48 &&
    !isHomeStrong &&
    !recent.awayIsSlumping
  ) {
    const comboAwayOdds =
      aOdds >= 1.35
        ? Number(Math.max(1.55, Math.min(2.45, aOdds * 1.18)).toFixed(2))
        : Number((1 / ((poisson.pAwayAndOver15 / 100) * 1.08)).toFixed(2));
    if (ignoreOdds || (comboAwayOdds >= 1.48 && comboAwayOdds <= 2.45)) {
      const consensusAwayCombo = countTrue([
        aWin >= 58,
        poisson.pAwayAndOver15 >= 50,
        appg >= 1.7 && appg - hppg >= 0.5,
        recent.hasRecent && !recent.awayIsSlumping && recent.recentDelta <= -0.4,
        standings.awayEdge >= 3,
      ]);
      pushCandidate({
        market: "Combo",
        option: "Away and Over 1.5",
        bookieOdds: aOdds >= 1.35 ? comboAwayOdds : 0,
        fairOdds: comboAwayOdds,
        confidence: Math.round(
          Math.min(83, poisson.pAwayAndOver15 * 0.45 + aWin * 0.55 + standings.awayEdge * 0.4)
        ),
        consensusCount: consensusAwayCombo,
        contextBonus: standings.awayEdge + awayFormBoost,
        risk: "aggressive",
        reason: `Away win + Over 1.5 goals (${Math.round(aWin)}% away, ${poisson.lambdaTotal.toFixed(2)} xG)`,
      });
    }
  }

  // Fallback to recommended pick if nothing in strict matrix matched
  if (candidates.length === 0) {
    if (
      md.recommended?.option &&
      toNum(md.chance, 0) >= 65 &&
      (ignoreOdds || (toNum(md.pickOdds) >= 1.15 && toNum(md.pickOdds) <= 1.85))
    ) {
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
/*  Accumulator Combiner & Odds-Free Builder                          */
/* ------------------------------------------------------------------ */

function toPresetLeg(m: any, c: MarketCandidate, matchName: string, league: string): PresetLeg {
  return {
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
  };
}

export function buildSlip(
  availableMatches: any[],
  targetMinOdds: number,
  targetMaxOdds: number,
  preferredRisks: RiskLevel[],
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
  const maxPerMarket = isJackpot
    ? Math.max(3, Math.ceil(maxLegs / 3.5))
    : Math.max(1, Math.floor(maxLegs / 2));

  const allCandidates: Array<{ match: any; candidate: MarketCandidate }> = [];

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

  const runSelectionPass = (opts: {
    allowLowerTier: boolean;
    requireConsensus?: boolean;
    requireBookie?: boolean;
    maxUsageAllowed: number;
    maxLeagueCap: number;
    maxMarketCap: number;
    minQualityScore?: number;
    enforceMaxOdds?: boolean;
    stopAtCeiling?: number;
  }) => {
    for (const item of allCandidates) {
      const m = item.match;
      const c = item.candidate;
      if (!opts.allowLowerTier && c.leagueTier >= 4) continue;
      if (opts.requireConsensus && (c.consensusCount || 0) < 2) continue;
      if (opts.requireBookie && !c.hasBookieOdds) continue;
      if (opts.minQualityScore !== undefined && c.qualityScore < opts.minQualityScore) continue;
      if (!isJackpot && c.odds > maxLegOddsCap) continue;

      const matchName = String(m.match || `${m.homeTeam} vs ${m.awayTeam}`);
      const matchKey = normalizeExcludedKey(matchName);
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
      if (opts.enforceMaxOdds !== false) {
        if (!isJackpot && chosenLegs.length + 1 < minLegs && newOdds > targetMaxOdds) {
          continue;
        }
        if (
          !isJackpot &&
          chosenLegs.length + 1 >= minLegs &&
          newOdds > targetMaxOdds * 1.15 &&
          cumulativeOdds >= targetMinOdds * 0.85
        ) {
          continue;
        }
      }

      chosenLegs.push(toPresetLeg(m, c, matchName, league));
      recordMatchUsage(matchKey, c.market);
      usedLeagues.set(league, leagueCount + 1);
      usedMarkets.set(c.market, marketCount + 1);
      cumulativeOdds = newOdds;

      if (opts.stopAtCeiling) {
        if (cumulativeOdds >= targetMinOdds || chosenLegs.length >= opts.stopAtCeiling) break;
      } else if (isJackpot) {
        if (
          (chosenLegs.length >= minLegs && cumulativeOdds >= targetMinOdds) ||
          (chosenLegs.length >= maxAllowedLegs && cumulativeOdds >= targetMinOdds)
        ) {
          break;
        }
      } else {
        if (chosenLegs.length >= minLegs && cumulativeOdds >= targetMinOdds) break;
        if (chosenLegs.length >= maxLegs) break;
      }
    }
  };

  // Pass 1: Tier 1-3 + >=2 signals + Verified Bookie Odds + Fresh Unused Match + Quality Floor
  runSelectionPass({
    allowLowerTier: false,
    requireConsensus: true,
    requireBookie: true,
    maxUsageAllowed: 1,
    maxLeagueCap: maxPerLeague,
    maxMarketCap: maxPerMarket,
    minQualityScore: isJackpot ? 56 : 62,
  });

  // Pass 1A: Cross-slip high-consensus Tier 1-3 reuse (different market) BEFORE relaxing consensus
  if (!isJackpot && (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds)) {
    runSelectionPass({
      allowLowerTier: false,
      requireConsensus: true,
      requireBookie: true,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: maxPerLeague + 1,
      maxMarketCap: maxPerMarket + 1,
      minQualityScore: 60,
    });
  }

  // Pass 1B: Tier 1-3 with Verified Bookie Odds, relaxed consensus
  if (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds) {
    runSelectionPass({
      allowLowerTier: false,
      requireConsensus: false,
      requireBookie: true,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: maxPerLeague + 1,
      maxMarketCap: maxPerMarket + 1,
      minQualityScore: isJackpot ? 54 : 58,
    });
  }

  // Pass 2A: Tier 4 only when consensus >= 2 and Verified Bookie Odds
  if (!isJackpot && (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds)) {
    runSelectionPass({
      allowLowerTier: true,
      requireConsensus: true,
      requireBookie: true,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: maxPerLeague + 1,
      maxMarketCap: maxPerMarket + 1,
      minQualityScore: 60,
    });
  }

  // Pass 2B: Emergency pool fallback (only if still below minimum target / leg count)
  if (!isJackpot && (chosenLegs.length < minLegs || cumulativeOdds < targetMinOdds)) {
    runSelectionPass({
      allowLowerTier: true,
      requireConsensus: false,
      requireBookie: targetMaxOdds <= 4.0,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: maxPerLeague + 2,
      maxMarketCap: maxPerMarket + 2,
      enforceMaxOdds: false,
    });
  }

  if (isJackpot && cumulativeOdds < targetMinOdds) {
    const maxLegCeiling = targetMinOdds >= 5000 ? 25 : targetMinOdds >= 3000 ? 22 : 19;
    runSelectionPass({
      allowLowerTier: false,
      requireConsensus: true,
      requireBookie: true,
      maxUsageAllowed: maxGlobalUsage,
      maxLeagueCap: 3,
      maxMarketCap: 5,
      stopAtCeiling: maxLegCeiling,
    });
    if (cumulativeOdds < targetMinOdds && chosenLegs.length < maxLegCeiling) {
      runSelectionPass({
        allowLowerTier: true,
        requireConsensus: false,
        requireBookie: false,
        maxUsageAllowed: maxGlobalUsage,
        maxLeagueCap: 4,
        maxMarketCap: 6,
        stopAtCeiling: maxLegCeiling,
        enforceMaxOdds: false,
      });
    }
  }

  chosenLegs.sort((a, b) => {
    const dtA = `${a.date || "9999"} ${a.time || "00:00"}`;
    const dtB = `${b.date || "9999"} ${b.time || "00:00"}`;
    return dtA.localeCompare(dtB);
  });

  return chosenLegs;
}

export function buildOddsFreeTopSlip(
  todayMatches: any[],
  maxPicks = 15,
  minConfidence = 65
): PresetLeg[] {
  const bestPerMatch: Array<{ match: any; candidate: MarketCandidate }> = [];

  for (const m of todayMatches) {
    const candidates = extractEligibleMarkets(m, { ignoreOddsAvailability: true }).filter(
      (c) => c.confidence >= minConfidence
    );
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => {
      if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
      return b.confidence - a.confidence;
    });
    bestPerMatch.push({ match: m, candidate: candidates[0] });
  }

  if (bestPerMatch.length < 5) {
    const existingKeys = new Set(
      bestPerMatch.map((b) => normalizeExcludedKey(String(b.match.match || `${b.match.homeTeam} vs ${b.match.awayTeam}`)))
    );
    for (const m of todayMatches) {
      const mName = String(m.match || `${m.homeTeam} vs ${m.awayTeam}`);
      if (existingKeys.has(normalizeExcludedKey(mName))) continue;
      const candidates = extractEligibleMarkets(m, { ignoreOddsAvailability: true }).filter(
        (c) => c.confidence >= 58
      );
      if (candidates.length === 0) continue;
      candidates.sort((a, b) => b.qualityScore - a.qualityScore);
      bestPerMatch.push({ match: m, candidate: candidates[0] });
    }
  }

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
/*  1-for-1 Match Replacement Regenerator (Locks Non-Stroked Legs)    */
/* ------------------------------------------------------------------ */

export interface RegenerateSlipParams {
  originalLegs: PresetLeg[];
  excludedMatches: string[];
  allExcludedKeys: Set<string>;
  availableMatches: any[];
  presetSpec: SlipPresetSpec;
  existingStake?: number;
}

export interface RegenerateSlipResult {
  matches: PresetLeg[];
  combinedOdds: number;
  confidence: number;
  stake: number;
  potentialWin: number;
  replacedCount: number;
  requestedCount: number;
  replacements: PresetLeg[];
  exhausted: boolean;
}

export function regenerateSlipKeepingLegs(params: RegenerateSlipParams): RegenerateSlipResult {
  const {
    originalLegs,
    excludedMatches,
    allExcludedKeys,
    availableMatches,
    presetSpec,
    existingStake,
  } = params;

  const justExcludedKeys = new Set(excludedMatches.map(normalizeExcludedKey).filter(Boolean));
  const combinedExcluded = new Set<string>(allExcludedKeys);
  for (const k of justExcludedKeys) combinedExcluded.add(k);

  const removedIndices: number[] = [];
  const keptLegs: PresetLeg[] = [];
  const usedMatchKeys = new Set<string>();
  const usedLeagues = new Map<string, number>();

  originalLegs.forEach((leg, idx) => {
    const k = normalizeExcludedKey(leg.match);
    if (justExcludedKeys.has(k)) {
      removedIndices.push(idx);
    } else {
      keptLegs.push(leg);
      if (k) usedMatchKeys.add(k);
      const lg = String(leg.league || "League");
      usedLeagues.set(lg, (usedLeagues.get(lg) || 0) + 1);
    }
  });

  const requestedCount = removedIndices.length > 0 ? removedIndices.length : justExcludedKeys.size;
  const maxAllowedDateISO = presetSpec.maxAllowedDateISO;
  const isJackpot = presetSpec.targetMinOdds >= 1000;
  const isOddsFree = Boolean(presetSpec.isOddsFree);
  const maxLegOddsCap =
    presetSpec.targetMaxOdds <= 4.0 ? 1.65 : presetSpec.targetMaxOdds <= 15.0 ? 1.85 : 2.15;

  const eligiblePool = availableMatches.filter((m) => {
    if (maxAllowedDateISO) {
      const d = getMatchDateStr(m);
      if (d && d > maxAllowedDateISO) return false;
    }
    const matchName = String(m.match || `${m.homeTeam || ""} vs ${m.awayTeam || ""}`);
    const k1 = normalizeExcludedKey(matchName);
    const k2 = normalizeExcludedKey(`${m.homeTeam || ""} - ${m.awayTeam || ""}`);
    const k3 = normalizeExcludedKey(`${m.homeTeam || ""} vs ${m.awayTeam || ""}`);
    if ((k1 && (combinedExcluded.has(k1) || usedMatchKeys.has(k1))) ||
        (k2 && (combinedExcluded.has(k2) || usedMatchKeys.has(k2))) ||
        (k3 && (combinedExcluded.has(k3) || usedMatchKeys.has(k3)))) {
      return false;
    }
    return true;
  });

  const replacements: PresetLeg[] = [];

  if (isOddsFree) {
    const candidateRows: Array<{ match: any; candidate: MarketCandidate }> = [];
    for (const m of eligiblePool) {
      const list = extractEligibleMarkets(m, { ignoreOddsAvailability: true });
      if (list.length === 0) continue;
      list.sort((a, b) => {
        if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
        return b.confidence - a.confidence;
      });
      candidateRows.push({ match: m, candidate: list[0] });
    }

    candidateRows.sort((a, b) => {
      const tierA = a.candidate.leagueTier <= 3 ? 0 : 1;
      const tierB = b.candidate.leagueTier <= 3 ? 0 : 1;
      if (tierA !== tierB) return tierA - tierB;
      const cA = (a.candidate.consensusCount || 0) >= 2 ? 0 : 1;
      const cB = (b.candidate.consensusCount || 0) >= 2 ? 0 : 1;
      if (cA !== cB) return cA - cB;
      return b.candidate.qualityScore - a.candidate.qualityScore;
    });

    const passes: Array<{ maxTier: number; minConf: number; reqConsensus: boolean }> = [
      { maxTier: 3, minConf: presetSpec.minConfidence ?? 65, reqConsensus: true },
      { maxTier: 3, minConf: presetSpec.minConfidence ?? 65, reqConsensus: false },
      { maxTier: 4, minConf: 58, reqConsensus: false },
      { maxTier: 4, minConf: 0, reqConsensus: false },
    ];

    for (const pass of passes) {
      if (replacements.length >= requestedCount) break;
      for (const { match: m, candidate: c } of candidateRows) {
        if (replacements.length >= requestedCount) break;
        const matchName = String(m.match || `${m.homeTeam} vs ${m.awayTeam}`);
        const matchKey = normalizeExcludedKey(matchName);
        if (usedMatchKeys.has(matchKey)) continue;
        if (c.leagueTier > pass.maxTier) continue;
        if (c.confidence < pass.minConf) continue;
        if (pass.reqConsensus && c.consensusCount < 2) continue;

        usedMatchKeys.add(matchKey);
        const leg = toPresetLeg(m, c, matchName, String(m.fullLeague || m.league || "League"));
        leg.odds = c.hasBookieOdds ? leg.odds : 0;
        replacements.push(leg);
      }
    }
  } else {
    const strictCandidates: Array<{ match: any; candidate: MarketCandidate }> = [];
    const fallbackCandidates: Array<{ match: any; candidate: MarketCandidate }> = [];

    for (const m of eligiblePool) {
      for (const c of extractEligibleMarkets(m, { ignoreOddsAvailability: false })) {
        strictCandidates.push({ match: m, candidate: c });
      }
      for (const c of extractEligibleMarkets(m, { ignoreOddsAvailability: true })) {
        fallbackCandidates.push({ match: m, candidate: c });
      }
    }

    const byQuality = (a: { candidate: MarketCandidate }, b: { candidate: MarketCandidate }) => {
      const qDiff = (b.candidate.qualityScore ?? b.candidate.confidence) - (a.candidate.qualityScore ?? a.candidate.confidence);
      if (Math.abs(qDiff) >= 0.5) return qDiff;
      const confDiff = b.candidate.confidence - a.candidate.confidence;
      if (confDiff !== 0) return confDiff;
      return b.candidate.odds - a.candidate.odds;
    };
    strictCandidates.sort(byQuality);
    fallbackCandidates.sort(byQuality);

    const runReplacePass = (
      pool: Array<{ match: any; candidate: MarketCandidate }>,
      opts: {
        strictRisk: boolean;
        allowLowerTier: boolean;
        requireConsensus: boolean;
        requireBookie: boolean;
        maxLeagueCap: number;
        respectOddsCap: boolean;
      }
    ) => {
      for (const { match: m, candidate: c } of pool) {
        if (replacements.length >= requestedCount) break;
        if (opts.strictRisk && !presetSpec.preferredRisks.includes(c.risk)) continue;
        if (!opts.allowLowerTier && c.leagueTier >= 4) continue;
        if (opts.requireConsensus && (c.consensusCount || 0) < 2) continue;
        if (opts.requireBookie && !c.hasBookieOdds) continue;
        if (opts.respectOddsCap && !isJackpot && c.odds > maxLegOddsCap) continue;

        const matchName = String(m.match || `${m.homeTeam} vs ${m.awayTeam}`);
        const matchKey = normalizeExcludedKey(matchName);
        if (!matchKey || usedMatchKeys.has(matchKey)) continue;

        const league = String(m.fullLeague || m.league || "League");
        const lgCount = usedLeagues.get(league) || 0;
        if (lgCount >= opts.maxLeagueCap) continue;

        usedMatchKeys.add(matchKey);
        usedLeagues.set(league, lgCount + 1);
        const leg = toPresetLeg(m, c, matchName, league);
        if (!leg.odds || leg.odds <= 1) {
          leg.odds = Number(Math.max(1.16, 100 / Math.max(45, c.confidence)).toFixed(2));
        }
        replacements.push(leg);
      }
    };

    runReplacePass(strictCandidates, {
      strictRisk: true,
      allowLowerTier: false,
      requireConsensus: true,
      requireBookie: true,
      maxLeagueCap: presetSpec.maxPerLeague,
      respectOddsCap: true,
    });
    if (replacements.length < requestedCount) {
      runReplacePass(strictCandidates, {
        strictRisk: true,
        allowLowerTier: false,
        requireConsensus: false,
        requireBookie: true,
        maxLeagueCap: presetSpec.maxPerLeague + 1,
        respectOddsCap: true,
      });
    }
    if (replacements.length < requestedCount) {
      runReplacePass(strictCandidates, {
        strictRisk: false,
        allowLowerTier: false,
        requireConsensus: false,
        requireBookie: true,
        maxLeagueCap: presetSpec.maxPerLeague + 2,
        respectOddsCap: false,
      });
    }
    if (replacements.length < requestedCount) {
      runReplacePass(strictCandidates, {
        strictRisk: false,
        allowLowerTier: true,
        requireConsensus: false,
        requireBookie: true,
        maxLeagueCap: presetSpec.maxPerLeague + 3,
        respectOddsCap: false,
      });
    }
    if (replacements.length < requestedCount) {
      runReplacePass(strictCandidates, {
        strictRisk: false,
        allowLowerTier: true,
        requireConsensus: false,
        requireBookie: false,
        maxLeagueCap: presetSpec.maxPerLeague + 3,
        respectOddsCap: false,
      });
    }
    if (replacements.length < requestedCount) {
      runReplacePass(fallbackCandidates, {
        strictRisk: false,
        allowLowerTier: true,
        requireConsensus: false,
        requireBookie: false,
        maxLeagueCap: presetSpec.maxPerLeague + 4,
        respectOddsCap: false,
      });
    }
  }

  // Reconstruct exact slot positions: kept legs stay locked in place, removed slots get replacements 1-for-1
  let repIdx = 0;
  const finalMatches: PresetLeg[] = [];
  if (removedIndices.length > 0) {
    for (let i = 0; i < originalLegs.length; i++) {
      if (removedIndices.includes(i)) {
        if (repIdx < replacements.length) {
          finalMatches.push(replacements[repIdx++]);
        }
      } else {
        finalMatches.push(originalLegs[i]);
      }
    }
  } else {
    finalMatches.push(...keptLegs, ...replacements);
  }

  const rawProduct = finalMatches
    .filter((l) => l.status !== "postponed")
    .reduce((acc, l) => acc * (Number(l.odds || 0) > 1 ? Number(l.odds) : 1), 1);
  const newOdds = Number(rawProduct.toFixed(2));
  const newConf =
    finalMatches.length > 0
      ? Math.round(finalMatches.reduce((acc, l) => acc + Number(l.confidence || 70), 0) / finalMatches.length)
      : 70;
  const stake = resolveSlipStake(newOdds, existingStake);
  const potentialWin = Math.round(stake * (newOdds > 1 ? newOdds : 1));

  return {
    matches: finalMatches,
    combinedOdds: newOdds,
    confidence: newConf,
    stake,
    potentialWin,
    replacedCount: replacements.length,
    requestedCount,
    replacements,
    exhausted: replacements.length < requestedCount,
  };
}
