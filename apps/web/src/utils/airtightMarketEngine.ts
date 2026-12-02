/**
 * Unified Airtight Double Chance & Over 1.5 Engine
 *
 * Centralizes ISO-date-safe recent-match & H2H parsing, Empirical Bayes
 * venue-split shrinkage from league_table_cache, Dixon-Coles bivariate Poisson
 * probabilities, and de-vigged bookmaker market guards.
 */

export interface RecentMatchStats {
  count: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  ppg: number;
  weightedPpg: number;
  unbeatenRate: number;
  winRate: number;
  drawRate: number;
  lossRate: number;
  recentGF: number;
  recentGA: number;
  cleanSheetRate: number;
  ftsRate: number;
  scored1PlusRate: number;
  matchOver15Rate: number;
  matchOver25Rate: number;
  recent10Or00Count: number;
  last2Points: number;
  last2Losses: number;
  formString: string;
  source: "recent" | "form" | "none";
}

export interface H2HProfile {
  gp: number;
  parsedCount: number;
  hasH2H: boolean;
  homeWinRate: number;
  drawRate: number;
  awayWinRate: number;
  ov25Rate: number;
  un25Rate: number;
  ov15Rate: number;
  ggRate: number;
  avgGoals: number;
  lowGrindCount: number;
}

export interface DixonColesResult {
  lambdaH: number;
  lambdaA: number;
  lambdaTotal: number;
  pHome: number;
  pDraw: number;
  pAway: number;
  p1X: number;
  pX2: number;
  p12: number;
  pOver15: number;
  pUnder15: number;
  pOver25: number;
  pUnder25: number;
  pUnder35: number;
  pBtts: number;
  p1XAndOver15: number;
  pX2AndOver15: number;
  pHomeAndOver15: number;
  pAwayAndOver15: number;
  score00Mass: number;
  lowGrindMass: number;
}

export interface DeViggedMarket {
  homeOdds: number;
  drawOdds: number;
  awayOdds: number;
  dc1XOdds: number;
  dcX2Odds: number;
  dc12Odds: number;
  o15Odds: number;
  u15Odds: number;
  o25Odds: number;
  u25Odds: number;
  impliedHome: number;
  impliedDraw: number;
  impliedAway: number;
  implied1X: number;
  impliedX2: number;
  implied12: number;
  impliedO15: number;
}

export interface AirtightDCEvaluation {
  option: "1X" | "X2" | "12";
  calibratedProb: number;
  rawModelProb: number;
  poissonProb: number;
  fairOdds: number;
  bookieOdds: number;
  impliedProb: number;
  hasBookieOdds: boolean;
  consensusCount: number;
  trapFlags: string[];
  isTrap: boolean;
  isSafeAirtight: boolean;
  isValueEligible: boolean;
  reasons: string[];
  ppgGap: number;
  rankGap: number;
}

export interface AirtightO15Evaluation {
  calibratedProb: number;
  poissonProb: number;
  empiricalO15Prob: number;
  recentO15Prob: number;
  fairOdds: number;
  bookieOdds: number;
  impliedProb: number;
  hasBookieOdds: boolean;
  consensusCount: number;
  trapFlags: string[];
  isTrap: boolean;
  isSafeAirtight: boolean;
  isValueEligible: boolean;
  reasons: string[];
}

export interface AirtightComboEvaluation {
  option: "1X and Over 1.5" | "X2 and Over 1.5";
  calibratedProb: number;
  fairOdds: number;
  consensusCount: number;
  isSafeAirtight: boolean;
  trapFlags: string[];
  reasons: string[];
}

const RECENCY_WEIGHTS = [1.0, 0.85, 0.7, 0.55, 0.4, 0.3];

export function toNum(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === "") return fallback;
  const cleaned = typeof val === "string" ? val.replace(/[%]/g, "").trim() : val;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

export function toPct(val: unknown, fallback = 0): number {
  const n = toNum(val, fallback);
  if (n > 0 && n <= 1) return Math.min(100, Math.max(0, n * 100));
  return Math.min(100, Math.max(0, n));
}

export function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function shrinkRate(ratePct: number, gp: number, priorPct: number, k = 6): number {
  if (gp <= 0 || ratePct <= 0) return priorPct;
  return (gp * ratePct + k * priorPct) / (gp + k);
}

function getMatchObj(m: any): any {
  if (!m || typeof m !== "object") return {};
  return m.raw_data && typeof m.raw_data === "object" ? { ...m.raw_data, ...m } : m;
}

function normName(name: unknown): string {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nameMatches(candidate: string, target: string): boolean {
  const a = normName(candidate);
  const b = normName(target);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 4 && b.includes(a)) return true;
  if (b.length >= 4 && a.includes(b)) return true;
  const aTokens = a.split(" ").filter((t) => t.length >= 3);
  const bTokens = b.split(" ").filter((t) => t.length >= 3);
  return aTokens.some((t) => bTokens.includes(t));
}

function parseSingleFixtureToken(
  token: string,
  targetTeam: string,
  fallbackIsHome: boolean
): { gf: number; ga: number; outcome: "W" | "D" | "L" } | null {
  const trimmed = token.trim();
  if (!trimmed || trimmed.startsWith("1899-12-30")) return null;

  // Strip leading ISO date (YYYY-MM-DD) so date digits can never be parsed as scores
  const noDate = trimmed.replace(/^\d{4}-\d{2}-\d{2}\s*/, "").trim();
  if (!noDate) return null;

  const scoreMatch = noDate.match(/(\d{1,2})\s*:\s*(\d{1,2})\s*(?:\(([WDL])\))?\s*$/i);
  if (!scoreMatch) return null;

  const leftGoals = Number(scoreMatch[1]);
  const rightGoals = Number(scoreMatch[2]);
  if (!Number.isFinite(leftGoals) || !Number.isFinite(rightGoals)) return null;

  const matchupPart = noDate.slice(0, scoreMatch.index).trim();
  let teamIsHome = fallbackIsHome;

  if (matchupPart.includes(" - ")) {
    const parts = matchupPart.split(" - ");
    const homePart = parts[0]?.trim() || "";
    const awayPart = parts.slice(1).join(" - ").trim();
    if (targetTeam) {
      const matchesHome = nameMatches(homePart, targetTeam);
      const matchesAway = nameMatches(awayPart, targetTeam);
      if (matchesHome && !matchesAway) teamIsHome = true;
      else if (matchesAway && !matchesHome) teamIsHome = false;
    }
  }

  const gf = teamIsHome ? leftGoals : rightGoals;
  const ga = teamIsHome ? rightGoals : leftGoals;
  const outcome: "W" | "D" | "L" = gf > ga ? "W" : gf < ga ? "L" : "D";
  return { gf, ga, outcome };
}

/**
 * Parses comma-separated recent matches ("YYYY-MM-DD Home - Away H : A") newest-first.
 * Preserves index order and never matches ISO date numbers as goals.
 */
export function parseRecentMatchHistory(
  recentRaw: unknown,
  formRaw: unknown,
  teamName: string,
  isHomePerspective: boolean
): RecentMatchStats {
  const empty: RecentMatchStats = {
    count: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    points: 0,
    ppg: 0,
    weightedPpg: 0,
    unbeatenRate: 0,
    winRate: 0,
    drawRate: 0,
    lossRate: 0,
    recentGF: 0,
    recentGA: 0,
    cleanSheetRate: 0,
    ftsRate: 0,
    scored1PlusRate: 0,
    matchOver15Rate: 0,
    matchOver25Rate: 0,
    recent10Or00Count: 0,
    last2Points: 0,
    last2Losses: 0,
    formString: "",
    source: "none",
  };

  const recentStr = String(recentRaw || "").trim();
  const parsedItems: Array<{ gf: number; ga: number; outcome: "W" | "D" | "L" }> = [];

  if (recentStr) {
    const parts = recentStr.split(",");
    for (const part of parts) {
      if (parsedItems.length >= 6) break;
      const parsed = parseSingleFixtureToken(part, teamName, isHomePerspective);
      if (parsed) parsedItems.push(parsed);
    }
  }

  if (parsedItems.length > 0) {
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let points = 0;
    let weightedPoints = 0;
    let weightSum = 0;
    let weightedGF = 0;
    let weightedGA = 0;
    let cs = 0;
    let fts = 0;
    let o15 = 0;
    let o25 = 0;
    let lowGrind = 0;
    let last2Points = 0;
    let last2Losses = 0;
    const chars: string[] = [];

    parsedItems.forEach((item, idx) => {
      const w = RECENCY_WEIGHTS[idx] ?? 0.3;
      const tot = item.gf + item.ga;
      const pts = item.outcome === "W" ? 3 : item.outcome === "D" ? 1 : 0;
      if (item.outcome === "W") wins++;
      else if (item.outcome === "D") draws++;
      else losses++;

      points += pts;
      weightedPoints += pts * w;
      weightedGF += item.gf * w;
      weightedGA += item.ga * w;
      weightSum += w;

      if (item.ga === 0) cs++;
      if (item.gf === 0) fts++;
      if (tot >= 2) o15++;
      if (tot >= 3) o25++;
      if (tot <= 1) lowGrind++;
      if (idx < 2) {
        last2Points += pts;
        if (item.outcome === "L") last2Losses++;
      }
      if (idx < 5) chars.push(item.outcome);
    });

    const n = parsedItems.length;
    return {
      count: n,
      wins,
      draws,
      losses,
      points,
      ppg: points / n,
      weightedPpg: weightSum > 0 ? weightedPoints / weightSum : points / n,
      unbeatenRate: ((wins + draws) / n) * 100,
      winRate: (wins / n) * 100,
      drawRate: (draws / n) * 100,
      lossRate: (losses / n) * 100,
      recentGF: weightSum > 0 ? weightedGF / weightSum : 0,
      recentGA: weightSum > 0 ? weightedGA / weightSum : 0,
      cleanSheetRate: (cs / n) * 100,
      ftsRate: (fts / n) * 100,
      scored1PlusRate: ((n - fts) / n) * 100,
      matchOver15Rate: (o15 / n) * 100,
      matchOver25Rate: (o25 / n) * 100,
      recent10Or00Count: lowGrind,
      last2Points,
      last2Losses,
      formString: chars.join(""),
      source: "recent",
    };
  }

  // Fallback to W/D/L form string when H_Recent / A_Recent is absent
  const wdl = String(formRaw || "")
    .toUpperCase()
    .replace(/[^WDL]/g, "")
    .slice(-5);
  if (!wdl) return empty;

  // Sheet form strings (e.g. WDWWL) are typically chronological; treat rightmost as most recent
  const newestFirst = wdl.split("").reverse();
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let points = 0;
  let weightedPoints = 0;
  let weightSum = 0;
  let last2Points = 0;
  let last2Losses = 0;

  newestFirst.forEach((ch, idx) => {
    const w = RECENCY_WEIGHTS[idx] ?? 0.3;
    const pts = ch === "W" ? 3 : ch === "D" ? 1 : 0;
    if (ch === "W") wins++;
    else if (ch === "D") draws++;
    else losses++;
    points += pts;
    weightedPoints += pts * w;
    weightSum += w;
    if (idx < 2) {
      last2Points += pts;
      if (ch === "L") last2Losses++;
    }
  });

  const n = newestFirst.length;
  return {
    ...empty,
    count: n,
    wins,
    draws,
    losses,
    points,
    ppg: points / n,
    weightedPpg: weightSum > 0 ? weightedPoints / weightSum : points / n,
    unbeatenRate: ((wins + draws) / n) * 100,
    winRate: (wins / n) * 100,
    drawRate: (draws / n) * 100,
    lossRate: (losses / n) * 100,
    last2Points,
    last2Losses,
    formString: wdl,
    source: "form",
  };
}

/**
 * Safely parses H2H history and summary fields across both uppercase (H2H_*) and lowercase (h2h*) keys.
 */
export function parseH2HMatchHistory(m: any): H2HProfile {
  const md = getMatchObj(m);
  const homeTeam = String(md.home || md.home_team || "");
  const h2hText = String(md.H2H_Recent ?? md.h2hRecent ?? "").trim();

  let parsedCount = 0;
  let homeWins = 0;
  let draws = 0;
  let awayWins = 0;
  let o15 = 0;
  let o25 = 0;
  let gg = 0;
  let goalSum = 0;
  let lowGrindCount = 0;

  if (h2hText) {
    const parts = h2hText.split(",");
    for (const part of parts) {
      const parsed = parseSingleFixtureToken(part, homeTeam, true);
      if (!parsed) continue;
      parsedCount++;
      const tot = parsed.gf + parsed.ga;
      goalSum += tot;
      if (parsed.outcome === "W") homeWins++;
      else if (parsed.outcome === "D") draws++;
      else awayWins++;
      if (tot >= 2) o15++;
      if (tot >= 3) o25++;
      if (parsed.gf > 0 && parsed.ga > 0) gg++;
      if (tot <= 1) lowGrindCount++;
    }
  }

  const rawGP = toNum(md.H2H_GP ?? md.h2hGP);
  const gp = Math.max(rawGP, parsedCount);

  const normSummary = (rawVal: unknown): number => {
    const v = toNum(rawVal);
    if (v <= 0) return 0;
    if (v > 0 && v < 1) return v * 100;
    if (rawGP >= 2 && v <= rawGP) return (v / rawGP) * 100;
    if (v === 1) return 100;
    return clamp(v, 0, 100);
  };

  const sumH = normSummary(md.H2H_H ?? md.h2hH);
  const sumD = normSummary(md.H2H_D ?? md.h2hD);
  const sumA = normSummary(md.H2H_A ?? md.h2hA);
  const sumOV = normSummary(md.H2H_OV ?? md.h2hOV);
  const sumUN = normSummary(md.H2H_UN ?? md.h2hUN);
  const sumGG = normSummary(md.H2H_GG ?? md.h2hGG);

  const homeWinRate = parsedCount > 0 ? (homeWins / parsedCount) * 100 : sumH;
  const drawRate = parsedCount > 0 ? (draws / parsedCount) * 100 : sumD;
  const awayWinRate = parsedCount > 0 ? (awayWins / parsedCount) * 100 : sumA;
  const ov25Rate = parsedCount > 0 ? (o25 / parsedCount) * 100 : sumOV;
  const un25Rate = parsedCount > 0 ? 100 - ov25Rate : sumUN > 0 ? sumUN : ov25Rate > 0 ? 100 - ov25Rate : 0;
  const ov15Rate = parsedCount > 0 ? (o15 / parsedCount) * 100 : ov25Rate > 0 ? Math.min(95, ov25Rate + 22) : 0;
  const ggRate = parsedCount > 0 ? (gg / parsedCount) * 100 : sumGG;

  return {
    gp,
    parsedCount,
    hasH2H: gp >= 2 || parsedCount >= 2,
    homeWinRate,
    drawRate,
    awayWinRate,
    ov25Rate,
    un25Rate,
    ov15Rate,
    ggRate,
    avgGoals: parsedCount > 0 ? goalSum / parsedCount : 0,
    lowGrindCount,
  };
}

function poissonPmf(lambda: number, k: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / fact;
}

/**
 * Dixon-Coles bivariate Poisson model (rho = -0.10) blending venue season rates,
 * xG when available, and recency-weighted recent matches played.
 */
export function computeDixonColesModel(
  m: any,
  recentHome?: RecentMatchStats,
  recentAway?: RecentMatchStats
): DixonColesResult {
  const md = getMatchObj(m);
  const hs = md.homeTeamStats || null;
  const as = md.awayTeamStats || null;

  const rHome =
    recentHome ||
    parseRecentMatchHistory(
      md.H_Recent ?? md.hRecent ?? md.h_recent,
      md.hForm ?? hs?.Home_Form ?? hs?.Overall_Form,
      String(md.home || md.home_team || ""),
      true
    );
  const rAway =
    recentAway ||
    parseRecentMatchHistory(
      md.A_Recent ?? md.aRecent ?? md.a_recent,
      md.aForm ?? as?.Away_Form ?? as?.Overall_Form,
      String(md.away || md.away_team || ""),
      false
    );

  const hgs = toNum(md.hgs, toNum(hs?.GS_HOME));
  const hgc = toNum(md.hgc, toNum(hs?.GC_HOME));
  const ags = toNum(md.ags, toNum(as?.GS_AWAY));
  const agc = toNum(md.agc, toNum(as?.GC_AWAY));
  const xgH = toNum(hs?.XG_HOME ?? hs?.XG);
  const xgaH = toNum(hs?.XGA_HOME ?? hs?.XGA);
  const xgA = toNum(as?.XG_AWAY ?? as?.XG);
  const xgaA = toNum(as?.XGA_AWAY ?? as?.XGA);
  const avg = toNum(md.avg);

  const baseAttackH = xgH > 0 && hgs > 0 ? hgs * 0.65 + xgH * 0.35 : hgs || xgH;
  const baseDefA = xgaA > 0 && agc > 0 ? agc * 0.65 + xgaA * 0.35 : agc || xgaA;
  const baseAttackA = xgA > 0 && ags > 0 ? ags * 0.65 + xgA * 0.35 : ags || xgA;
  const baseDefH = xgaH > 0 && hgc > 0 ? hgc * 0.65 + xgaH * 0.35 : hgc || xgaH;

  let lambdaH =
    baseAttackH > 0 && baseDefA > 0
      ? (baseAttackH + baseDefA) / 2
      : baseAttackH || baseDefA || (avg > 0 ? avg * 0.54 : 1.32);
  let lambdaA =
    baseAttackA > 0 && baseDefH > 0
      ? (baseAttackA + baseDefH) / 2
      : baseAttackA || baseDefH || (avg > 0 ? avg * 0.46 : 1.05);

  if (rHome.source === "recent" && rHome.count >= 3 && rAway.source === "recent" && rAway.count >= 3) {
    const recentLambdaH = (rHome.recentGF + rAway.recentGA) / 2;
    const recentLambdaA = (rAway.recentGF + rHome.recentGA) / 2;
    lambdaH = lambdaH * 0.65 + recentLambdaH * 0.35;
    lambdaA = lambdaA * 0.65 + recentLambdaA * 0.35;
  }

  // FTS / CS dampening for grind-heavy matchups
  const hfts = toPct(md.hfts ?? hs?.FTS_HOME);
  const afts = toPct(md.afts ?? as?.FTS_AWAY);
  const hcs = toPct(md.hcs ?? hs?.CS_HOME);
  const acs = toPct(md.acs ?? as?.CS_AWAY);
  if (hfts >= 40 && acs >= 35) lambdaH *= 0.92;
  if (afts >= 40 && hcs >= 35) lambdaA *= 0.92;

  lambdaH = clamp(lambdaH, 0.28, 3.8);
  lambdaA = clamp(lambdaA, 0.22, 3.4);

  const rho = -0.1;
  const maxG = 7;
  let pHome = 0;
  let pDraw = 0;
  let pAway = 0;
  let pOver15 = 0;
  let pOver25 = 0;
  let pUnder35 = 0;
  let pBtts = 0;
  let p1XAndOver15 = 0;
  let pX2AndOver15 = 0;
  let pHomeAndOver15 = 0;
  let pAwayAndOver15 = 0;
  let score00Mass = 0;
  let lowGrindMass = 0;
  let normSum = 0;

  const grid: number[][] = [];
  for (let h = 0; h <= maxG; h++) {
    grid[h] = [];
    const ph = poissonPmf(lambdaH, h);
    for (let a = 0; a <= maxG; a++) {
      let tau = 1;
      if (h === 0 && a === 0) tau = 1 - lambdaH * lambdaA * rho;
      else if (h === 0 && a === 1) tau = 1 + lambdaH * rho;
      else if (h === 1 && a === 0) tau = 1 + lambdaA * rho;
      else if (h === 1 && a === 1) tau = 1 - rho;
      const p = Math.max(0, ph * poissonPmf(lambdaA, a) * tau);
      grid[h][a] = p;
      normSum += p;
    }
  }

  const invNorm = normSum > 0 ? 1 / normSum : 1;
  for (let h = 0; h <= maxG; h++) {
    for (let a = 0; a <= maxG; a++) {
      const p = grid[h][a] * invNorm;
      const tot = h + a;
      if (h > a) pHome += p;
      else if (h === a) pDraw += p;
      else pAway += p;

      if (tot >= 2) pOver15 += p;
      if (tot >= 3) pOver25 += p;
      if (tot <= 3) pUnder35 += p;
      if (h >= 1 && a >= 1) pBtts += p;
      if (h >= a && tot >= 2) p1XAndOver15 += p;
      if (a >= h && tot >= 2) pX2AndOver15 += p;
      if (h > a && tot >= 2) pHomeAndOver15 += p;
      if (a > h && tot >= 2) pAwayAndOver15 += p;
      if (h === 0 && a === 0) score00Mass += p;
      if (tot <= 1) lowGrindMass += p;
    }
  }

  return {
    lambdaH,
    lambdaA,
    lambdaTotal: lambdaH + lambdaA,
    pHome: pHome * 100,
    pDraw: pDraw * 100,
    pAway: pAway * 100,
    p1X: (pHome + pDraw) * 100,
    pX2: (pAway + pDraw) * 100,
    p12: (pHome + pAway) * 100,
    pOver15: pOver15 * 100,
    pUnder15: (1 - pOver15) * 100,
    pOver25: pOver25 * 100,
    pUnder25: (1 - pOver25) * 100,
    pUnder35: pUnder35 * 100,
    pBtts: pBtts * 100,
    p1XAndOver15: p1XAndOver15 * 100,
    pX2AndOver15: pX2AndOver15 * 100,
    pHomeAndOver15: pHomeAndOver15 * 100,
    pAwayAndOver15: pAwayAndOver15 * 100,
    score00Mass: score00Mass * 100,
    lowGrindMass: lowGrindMass * 100,
  };
}

export function computeDeViggedMarket(m: any): DeViggedMarket {
  const md = getMatchObj(m);
  const homeOdds = toNum(md.homeOdds ?? md.home_odds);
  const drawOdds = toNum(md.drawOdds ?? md.draw_odds);
  const awayOdds = toNum(md.awayOdds ?? md.away_odds);
  const o15Odds = toNum(md.o15Odds ?? md.o15_odds);
  const u15Odds = toNum(md.u15Odds ?? md.u15_odds);
  const o25Odds = toNum(md.o25Odds ?? md.o25_odds);
  const u25Odds = toNum(md.u25Odds ?? md.u25_odds);

  const valid1X2 = homeOdds > 1.01 && drawOdds > 1.01 && awayOdds > 1.01;
  let impliedHome = 0;
  let impliedDraw = 0;
  let impliedAway = 0;
  if (valid1X2) {
    const rawSum = 1 / homeOdds + 1 / drawOdds + 1 / awayOdds;
    impliedHome = (1 / homeOdds / rawSum) * 100;
    impliedDraw = (1 / drawOdds / rawSum) * 100;
    impliedAway = (1 / awayOdds / rawSum) * 100;
  }

  const rawDc1X = toNum(md.dc1X ?? md.dc_1x);
  const rawDcX2 = toNum(md.dcX2 ?? md.dc_x2);
  const rawDc12 = toNum(md.dc12 ?? md.dc_12);

  const dc1XOdds =
    rawDc1X > 1.01
      ? rawDc1X
      : valid1X2
      ? Number((1 / (1 / homeOdds + 1 / drawOdds)).toFixed(2))
      : 0;
  const dcX2Odds =
    rawDcX2 > 1.01
      ? rawDcX2
      : valid1X2
      ? Number((1 / (1 / drawOdds + 1 / awayOdds)).toFixed(2))
      : 0;
  const dc12Odds =
    rawDc12 > 1.01
      ? rawDc12
      : valid1X2
      ? Number((1 / (1 / homeOdds + 1 / awayOdds)).toFixed(2))
      : 0;

  const implied1X = valid1X2
    ? impliedHome + impliedDraw
    : dc1XOdds > 1.01
    ? (1 / dc1XOdds / 1.06) * 100
    : 0;
  const impliedX2 = valid1X2
    ? impliedAway + impliedDraw
    : dcX2Odds > 1.01
    ? (1 / dcX2Odds / 1.06) * 100
    : 0;
  const implied12 = valid1X2
    ? impliedHome + impliedAway
    : dc12Odds > 1.01
    ? (1 / dc12Odds / 1.06) * 100
    : 0;

  let impliedO15 = 0;
  if (o15Odds > 1.01 && u15Odds > 1.01) {
    const sum = 1 / o15Odds + 1 / u15Odds;
    impliedO15 = (1 / o15Odds / sum) * 100;
  } else if (o15Odds > 1.01) {
    impliedO15 = (1 / o15Odds / 1.06) * 100;
  }

  return {
    homeOdds,
    drawOdds,
    awayOdds,
    dc1XOdds,
    dcX2Odds,
    dc12Odds,
    o15Odds,
    u15Odds,
    o25Odds,
    u25Odds,
    impliedHome,
    impliedDraw,
    impliedAway,
    implied1X,
    impliedX2,
    implied12,
    impliedO15,
  };
}

function parseRankPair(tableRaw: unknown): { homeRank: number; awayRank: number } {
  const parts = String(tableRaw || "").split("|");
  const homeRank = toNum(parts[0]);
  const awayRank = toNum(parts[1]);
  return { homeRank, awayRank };
}

function getVenueRates(m: any) {
  const md = getMatchObj(m);
  const hs = md.homeTeamStats || null;
  const as = md.awayTeamStats || null;

  const gpHome = toNum(hs?.GP_HOME ?? hs?.GP);
  const gpAway = toNum(as?.GP_AWAY ?? as?.GP);

  const rawHomeWin = toPct(md.hWin ?? hs?.Home_Win);
  const rawHomeDraw = toPct(md.hDraw ?? hs?.HOME_DRAW);
  const rawHomeLost = toPct(md.hLost ?? hs?.HOME_LOST);
  const rawAwayWin = toPct(md.aWin ?? as?.Away_Win);
  const rawAwayDraw = toPct(md.aDraw ?? as?.AWAY_DRAW);
  const rawAwayLost = toPct(md.aLost ?? as?.AWAY_LOST);

  // Shrink venue percentages toward neutral priors when GP is small
  const homeWin = shrinkRate(rawHomeWin, gpHome || 8, 42, 6);
  const homeLost = shrinkRate(rawHomeLost, gpHome || 8, 30, 6);
  const homeUnbeaten = rawHomeWin + rawHomeDraw > 0 ? shrinkRate(rawHomeWin + rawHomeDraw, gpHome || 8, 70, 6) : 100 - homeLost;

  const awayWin = shrinkRate(rawAwayWin, gpAway || 8, 28, 6);
  const awayLost = shrinkRate(rawAwayLost, gpAway || 8, 44, 6);
  const awayUnbeaten = rawAwayWin + rawAwayDraw > 0 ? shrinkRate(rawAwayWin + rawAwayDraw, gpAway || 8, 56, 6) : 100 - awayLost;

  const hppg = toNum(md.hppg) || toNum(hs?.PPG_Home) || toNum(hs?.PPG);
  const appg = toNum(md.appg) || toNum(as?.PPG_Away) || toNum(as?.PPG);

  return {
    gpHome,
    gpAway,
    homeWin,
    homeLost,
    homeUnbeaten,
    awayWin,
    awayLost,
    awayUnbeaten,
    hppg,
    appg,
    hs,
    as,
  };
}

/**
 * Evaluates Double Chance ("1X", "X2", "12") with strict opponent threat ceilings,
 * recent match form checks, venue-split rates, H2H safety, and bookmaker implied guards.
 */
export function evaluateAirtightDoubleChance(
  m: any,
  option: "1X" | "X2" | "12"
): AirtightDCEvaluation {
  const md = getMatchObj(m);
  const venue = getVenueRates(md);
  const rHome = parseRecentMatchHistory(
    md.H_Recent ?? md.hRecent ?? md.h_recent,
    md.hForm ?? venue.hs?.Home_Form ?? venue.hs?.Overall_Form,
    String(md.home || md.home_team || ""),
    true
  );
  const rAway = parseRecentMatchHistory(
    md.A_Recent ?? md.aRecent ?? md.a_recent,
    md.aForm ?? venue.as?.Away_Form ?? venue.as?.Overall_Form,
    String(md.away || md.away_team || ""),
    false
  );
  const h2h = parseH2HMatchHistory(md);
  const dc = computeDixonColesModel(md, rHome, rAway);
  const mkt = computeDeViggedMarket(md);
  const { homeRank, awayRank } = parseRankPair(md.table);
  const rankGap = homeRank > 0 && awayRank > 0 ? awayRank - homeRank : 0; // positive = home higher in table

  const hWinModel = toPct(md.homeWin);
  const drawModel = toPct(md.draw);
  const aWinModel = toPct(md.awayWin);

  const trapFlags: string[] = [];
  const reasons: string[] = [];

  if (option === "1X") {
    const rawModelProb = hWinModel + drawModel;
    const recentUnbeatenSignal =
      rHome.count >= 3 ? rHome.unbeatenRate : venue.homeUnbeaten;
    const blended =
      dc.p1X * 0.34 +
      rawModelProb * 0.42 +
      venue.homeUnbeaten * 0.14 +
      recentUnbeatenSignal * 0.1;
    const calibratedProb = clamp(
      mkt.implied1X > 0 ? blended * 0.78 + mkt.implied1X * 0.22 : blended,
      20,
      96
    );
    const fairOdds = Number((1 / ((calibratedProb / 100) * 1.05)).toFixed(2));
    const ppgGap = venue.hppg - venue.appg;

    if (venue.hppg > 0 && venue.appg > 0 && venue.appg - venue.hppg > 0.35) {
      trapFlags.push("opponent_ppg_superior");
    }
    if (aWinModel > hWinModel + 4 && aWinModel >= 40) {
      trapFlags.push("home_underdog_1x");
    }
    if (venue.homeLost >= 35) {
      trapFlags.push("high_home_loss_rate");
    }
    if (rHome.count >= 4 && rHome.losses >= 3) {
      trapFlags.push("home_recent_slump");
    }
    if (rHome.count >= 2 && rHome.last2Losses >= 2) {
      trapFlags.push("home_back_to_back_losses");
    }
    if (rAway.count >= 4 && rAway.winRate >= 70 && rAway.weightedPpg - rHome.weightedPpg >= 0.6) {
      trapFlags.push("away_surge_threat");
    }
    if (h2h.hasH2H && h2h.awayWinRate >= 55) {
      trapFlags.push("h2h_away_dominance");
    }
    if (mkt.impliedAway >= 35) {
      trapFlags.push("market_away_threat");
    }
    if (mkt.implied1X > 0 && rawModelProb - mkt.implied1X >= 14) {
      trapFlags.push("model_overreach_vs_market");
    }

    const consensusCount = [
      rawModelProb >= 74,
      dc.p1X >= 72,
      venue.hppg >= 1.45 && ppgGap >= 0.25,
      venue.homeUnbeaten >= 72 && venue.homeLost <= 28,
      rHome.count >= 3 && rHome.unbeatenRate >= 65 && rHome.last2Losses <= 1,
      h2h.hasH2H && h2h.homeWinRate + h2h.drawRate >= 68,
      rankGap >= 3,
    ].filter(Boolean).length;

    if (venue.hppg >= 1.45) reasons.push(`Home ${venue.hppg.toFixed(2)} PPG`);
    if (rHome.count >= 3) reasons.push(`Recent ${rHome.wins}W-${rHome.draws}D-${rHome.losses}L`);
    if (venue.homeUnbeaten >= 70) reasons.push(`${Math.round(venue.homeUnbeaten)}% home unbeaten`);

    const isTrap = trapFlags.length > 0;
    const isSafeAirtight =
      !isTrap &&
      rawModelProb >= 74 &&
      dc.p1X >= 70 &&
      calibratedProb >= 73 &&
      (venue.hppg === 0 || venue.hppg >= 1.3) &&
      consensusCount >= 3;

    return {
      option,
      calibratedProb,
      rawModelProb,
      poissonProb: dc.p1X,
      fairOdds,
      bookieOdds: mkt.dc1XOdds,
      impliedProb: mkt.implied1X,
      hasBookieOdds: mkt.dc1XOdds > 1.01,
      consensusCount,
      trapFlags,
      isTrap,
      isSafeAirtight,
      isValueEligible: !isTrap && calibratedProb >= 70 && consensusCount >= 2,
      reasons,
      ppgGap,
      rankGap,
    };
  }

  if (option === "X2") {
    const rawModelProb = aWinModel + drawModel;
    const recentUnbeatenSignal =
      rAway.count >= 3 ? rAway.unbeatenRate : venue.awayUnbeaten;
    const blended =
      dc.pX2 * 0.34 +
      rawModelProb * 0.42 +
      venue.awayUnbeaten * 0.14 +
      recentUnbeatenSignal * 0.1;
    const calibratedProb = clamp(
      mkt.impliedX2 > 0 ? blended * 0.78 + mkt.impliedX2 * 0.22 : blended,
      20,
      96
    );
    const fairOdds = Number((1 / ((calibratedProb / 100) * 1.05)).toFixed(2));
    const ppgGap = venue.appg - venue.hppg;

    if (venue.hppg > 0 && venue.appg > 0 && venue.hppg - venue.appg > 0.2) {
      trapFlags.push("home_ppg_superior");
    }
    if (hWinModel > aWinModel + 3 && hWinModel >= 38) {
      trapFlags.push("away_underdog_x2");
    }
    if (venue.awayLost >= 35) {
      trapFlags.push("high_away_loss_rate");
    }
    if (venue.homeWin >= 45 && venue.hppg >= 1.55) {
      trapFlags.push("strong_home_venue");
    }
    if (rAway.count >= 4 && rAway.losses >= 3) {
      trapFlags.push("away_recent_slump");
    }
    if (rAway.count >= 2 && rAway.last2Losses >= 2) {
      trapFlags.push("away_back_to_back_losses");
    }
    if (rHome.count >= 4 && rHome.winRate >= 65 && rHome.weightedPpg - rAway.weightedPpg >= 0.5) {
      trapFlags.push("home_surge_threat");
    }
    if (h2h.hasH2H && h2h.homeWinRate >= 55) {
      trapFlags.push("h2h_home_dominance");
    }
    if (mkt.impliedHome >= 36) {
      trapFlags.push("market_home_threat");
    }
    if (mkt.impliedX2 > 0 && rawModelProb - mkt.impliedX2 >= 14) {
      trapFlags.push("model_overreach_vs_market");
    }

    const consensusCount = [
      rawModelProb >= 73,
      dc.pX2 >= 71,
      venue.appg >= 1.55 && ppgGap >= 0.3,
      venue.awayUnbeaten >= 70 && venue.awayLost <= 30,
      rAway.count >= 3 && rAway.unbeatenRate >= 65 && rAway.last2Losses <= 1,
      h2h.hasH2H && h2h.awayWinRate + h2h.drawRate >= 68,
      rankGap <= -4,
    ].filter(Boolean).length;

    if (venue.appg >= 1.5) reasons.push(`Away ${venue.appg.toFixed(2)} PPG`);
    if (rAway.count >= 3) reasons.push(`Recent ${rAway.wins}W-${rAway.draws}D-${rAway.losses}L`);
    if (venue.awayUnbeaten >= 68) reasons.push(`${Math.round(venue.awayUnbeaten)}% away unbeaten`);

    const isTrap = trapFlags.length > 0;
    const isSafeAirtight =
      !isTrap &&
      rawModelProb >= 73 &&
      dc.pX2 >= 69 &&
      calibratedProb >= 73 &&
      venue.appg >= 1.4 &&
      consensusCount >= 3;

    return {
      option,
      calibratedProb,
      rawModelProb,
      poissonProb: dc.pX2,
      fairOdds,
      bookieOdds: mkt.dcX2Odds,
      impliedProb: mkt.impliedX2,
      hasBookieOdds: mkt.dcX2Odds > 1.01,
      consensusCount,
      trapFlags,
      isTrap,
      isSafeAirtight,
      isValueEligible: !isTrap && calibratedProb >= 70 && consensusCount >= 2,
      reasons,
      ppgGap,
      rankGap,
    };
  }

  // Option "12" (Home or Away) - strictly gated against draws
  const rawModelProb = hWinModel + aWinModel;
  const blended = dc.p12 * 0.4 + rawModelProb * 0.6;
  const calibratedProb = clamp(
    mkt.implied12 > 0 ? blended * 0.78 + mkt.implied12 * 0.22 : blended,
    20,
    95
  );
  const fairOdds = Number((1 / ((calibratedProb / 100) * 1.05)).toFixed(2));
  const ppgGap = Math.abs(venue.hppg - venue.appg);

  if (drawModel > 18 || dc.pDraw > 21) trapFlags.push("draw_risk_too_high");
  if (mkt.impliedDraw >= 23) trapFlags.push("market_draw_risk");
  if (h2h.hasH2H && h2h.drawRate >= 33) trapFlags.push("h2h_draw_prone");
  if (rHome.count >= 4 && rAway.count >= 4 && rHome.draws + rAway.draws >= 4) {
    trapFlags.push("recent_draw_heavy");
  }

  const consensusCount = [
    rawModelProb >= 82,
    dc.p12 >= 79,
    drawModel <= 16,
    ppgGap >= 0.7,
    !h2h.hasH2H || h2h.drawRate <= 20,
  ].filter(Boolean).length;

  const isTrap = trapFlags.length > 0;
  const isSafeAirtight =
    !isTrap && drawModel <= 16 && dc.pDraw <= 19 && rawModelProb >= 82 && consensusCount >= 3;

  return {
    option: "12",
    calibratedProb,
    rawModelProb,
    poissonProb: dc.p12,
    fairOdds,
    bookieOdds: mkt.dc12Odds,
    impliedProb: mkt.implied12,
    hasBookieOdds: mkt.dc12Odds > 1.01,
    consensusCount,
    trapFlags,
    isTrap,
    isSafeAirtight,
    isValueEligible: !isTrap && drawModel <= 20 && calibratedProb >= 78 && consensusCount >= 2,
    reasons: [`Low ${Math.round(drawModel)}% draw risk`, `${Math.round(calibratedProb)}% 12 prob`],
    ppgGap,
    rankGap,
  };
}

/**
 * Evaluates Over 1.5 Goals using match-level O15_HOME / O15_AWAY from league_table_cache,
 * Dixon-Coles bivariate Poisson, recent match total >= 2 rates, and 0-0 / 1-0 trap blockers.
 */
export function evaluateAirtightOver15(m: any): AirtightO15Evaluation {
  const md = getMatchObj(m);
  const venue = getVenueRates(md);
  const rHome = parseRecentMatchHistory(
    md.H_Recent ?? md.hRecent ?? md.h_recent,
    md.hForm ?? venue.hs?.Home_Form ?? venue.hs?.Overall_Form,
    String(md.home || md.home_team || ""),
    true
  );
  const rAway = parseRecentMatchHistory(
    md.A_Recent ?? md.aRecent ?? md.a_recent,
    md.aForm ?? venue.as?.Away_Form ?? venue.as?.Overall_Form,
    String(md.away || md.away_team || ""),
    false
  );
  const h2h = parseH2HMatchHistory(md);
  const dc = computeDixonColesModel(md, rHome, rAway);
  const mkt = computeDeViggedMarket(md);

  // True match-level Over 1.5% from league_table_cache when available
  const rawHomeO15 = toPct(venue.hs?.O15_HOME ?? venue.hs?.O15_ALL);
  const rawAwayO15 = toPct(venue.as?.O15_AWAY ?? venue.as?.O15_ALL);
  const shrunkHomeO15 = rawHomeO15 > 0 ? shrinkRate(rawHomeO15, venue.gpHome || 8, 72, 6) : 0;
  const shrunkAwayO15 = rawAwayO15 > 0 ? shrinkRate(rawAwayO15, venue.gpAway || 8, 72, 6) : 0;

  let empiricalO15Prob = 0;
  if (shrunkHomeO15 > 0 && shrunkAwayO15 > 0) {
    empiricalO15Prob = (shrunkHomeO15 + shrunkAwayO15) / 2;
  } else if (shrunkHomeO15 > 0 || shrunkAwayO15 > 0) {
    empiricalO15Prob = shrunkHomeO15 || shrunkAwayO15;
  } else {
    // Fallback to raw ov15 or team scoring+conceding Over 1.5 proxy
    const directO15 = toPct(md.ov15);
    if (directO15 > 0) {
      empiricalO15Prob = directO15;
    } else {
      const ov25 = toPct(md.ov25);
      empiricalO15Prob = ov25 > 0 ? clamp(ov25 + 21, 50, 92) : dc.pOver15;
    }
  }

  const recentO15Prob =
    rHome.source === "recent" && rHome.count >= 3 && rAway.source === "recent" && rAway.count >= 3
      ? (rHome.matchOver15Rate + rAway.matchOver15Rate) / 2
      : 0;

  let blended = dc.pOver15 * 0.42 + empiricalO15Prob * 0.38;
  if (recentO15Prob > 0) {
    blended += recentO15Prob * 0.2;
  } else {
    blended = dc.pOver15 * 0.54 + empiricalO15Prob * 0.46;
  }

  const calibratedProb = clamp(
    mkt.impliedO15 > 0 ? blended * 0.78 + mkt.impliedO15 * 0.22 : blended,
    30,
    95
  );
  const fairOdds = Number((1 / ((calibratedProb / 100) * 1.05)).toFixed(2));

  const hfts = toPct(md.hfts ?? venue.hs?.FTS_HOME);
  const afts = toPct(md.afts ?? venue.as?.FTS_AWAY);
  const hcs = toPct(md.hcs ?? venue.hs?.CS_HOME);
  const acs = toPct(md.acs ?? venue.as?.CS_AWAY);
  const avgGoals = toNum(md.avg);
  const cScore = String(md.cScore || md.predictedScore || "").trim();

  const trapFlags: string[] = [];
  if (dc.lambdaTotal < 2.25) trapFlags.push("low_expected_goals");
  if (dc.lowGrindMass >= 27) trapFlags.push("high_00_10_probability");
  if (hcs >= 42 && acs >= 42) trapFlags.push("double_clean_sheet_wall");
  if (hfts >= 38 && afts >= 38) trapFlags.push("double_failing_to_score");
  if (
    rHome.source === "recent" &&
    rAway.source === "recent" &&
    rHome.count >= 3 &&
    rAway.count >= 3 &&
    recentO15Prob < 60
  ) {
    trapFlags.push("recent_matches_low_scoring");
  }
  if (rHome.recent10Or00Count + rAway.recent10Or00Count >= 4) {
    trapFlags.push("frequent_recent_00_or_10");
  }
  if (h2h.hasH2H && h2h.ov15Rate > 0 && h2h.ov15Rate < 60) {
    trapFlags.push("h2h_low_scoring");
  }
  if (["0:0", "1:0", "0:1"].includes(cScore) && dc.lambdaTotal < 2.45) {
    trapFlags.push("grind_scoreline_projection");
  }
  if (mkt.impliedO15 > 0 && calibratedProb - mkt.impliedO15 >= 14) {
    trapFlags.push("model_overreach_vs_market");
  }
  if (avgGoals > 0 && avgGoals < 2.15) {
    trapFlags.push("low_season_match_avg");
  }

  const consensusCount = [
    dc.pOver15 >= 77,
    empiricalO15Prob >= 75,
    recentO15Prob >= 75,
    dc.lambdaTotal >= 2.45,
    hfts <= 25 && afts <= 25,
    h2h.hasH2H && h2h.ov15Rate >= 75,
    toPct(md.ov25) >= 52,
  ].filter(Boolean).length;

  const reasons: string[] = [
    `xG ${dc.lambdaTotal.toFixed(2)} (${Math.round(calibratedProb)}% O1.5)`,
  ];
  if (empiricalO15Prob >= 72) reasons.push(`Venue O1.5 ${Math.round(empiricalO15Prob)}%`);
  if (recentO15Prob >= 70) reasons.push(`Recent O1.5 ${Math.round(recentO15Prob)}%`);

  const isTrap = trapFlags.length > 0;
  const isSafeAirtight =
    !isTrap &&
    calibratedProb >= 77 &&
    dc.pOver15 >= 75 &&
    consensusCount >= 3;

  return {
    calibratedProb,
    poissonProb: dc.pOver15,
    empiricalO15Prob,
    recentO15Prob,
    fairOdds,
    bookieOdds: mkt.o15Odds,
    impliedProb: mkt.impliedO15,
    hasBookieOdds: mkt.o15Odds > 1.01,
    consensusCount,
    trapFlags,
    isTrap,
    isSafeAirtight,
    isValueEligible: !isTrap && calibratedProb >= 73 && consensusCount >= 2,
    reasons,
  };
}

/**
 * Evaluates 1X & Over 1.5 or X2 & Over 1.5 combo using exact Dixon-Coles joint mass
 * and requiring both the DC leg and O1.5 leg to be non-traps.
 */
export function evaluateAirtightComboDCAndO15(
  m: any,
  side: "1X" | "X2"
): AirtightComboEvaluation {
  const dcEval = evaluateAirtightDoubleChance(m, side);
  const o15Eval = evaluateAirtightOver15(m);
  const dcModel = computeDixonColesModel(m);

  const jointPoisson = side === "1X" ? dcModel.p1XAndOver15 : dcModel.pX2AndOver15;
  // Blend joint bivariate Poisson with calibrated conditional product
  const approxJoint = (dcEval.calibratedProb / 100) * (o15Eval.calibratedProb / 100) * 100;
  const calibratedProb = clamp(jointPoisson * 0.55 + approxJoint * 0.45, 20, 88);
  const fairOdds = Number((1 / ((calibratedProb / 100) * 1.06)).toFixed(2));

  const trapFlags = Array.from(new Set([...dcEval.trapFlags, ...o15Eval.trapFlags]));
  const consensusCount = Math.min(dcEval.consensusCount, o15Eval.consensusCount);
  const isSafeAirtight =
    !dcEval.isTrap &&
    !o15Eval.isTrap &&
    dcEval.calibratedProb >= 74 &&
    o15Eval.calibratedProb >= 76 &&
    calibratedProb >= 62 &&
    consensusCount >= 3;

  return {
    option: side === "1X" ? "1X and Over 1.5" : "X2 and Over 1.5",
    calibratedProb,
    fairOdds,
    consensusCount,
    isSafeAirtight,
    trapFlags,
    reasons: [
      `${side} (${Math.round(dcEval.calibratedProb)}%) + O1.5 (${Math.round(o15Eval.calibratedProb)}%)`,
    ],
  };
}
