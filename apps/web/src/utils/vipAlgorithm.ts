import { analyzeMatchOutliers } from "./outlierEngine";
import {
  evaluateAirtightDoubleChance,
  evaluateAirtightOver15,
  evaluateAirtightComboDCAndO15,
} from "./airtightMarketEngine";

export const FACT = [1, 1, 2, 6, 24, 120, 720];

export function poissonP(lam: number, k: number) {
  return (Math.exp(-lam) * Math.pow(lam, k)) / FACT[k];
}

export function clamp01(x: number) {
  return Math.max(0, Math.min(1, x));
}

export function calculateFormMomentum(formStr: string) {
  let score = 0;
  const str = String(formStr || "").toUpperCase();
  for (const char of str) {
    if (char === "W") score += 3;
    else if (char === "D") score += 1;
  }
  return score;
}

export function deriveLambdas({
  hgs,
  hgc,
  ags,
  agc,
  hFormStr,
  aFormStr,
  hcs,
  acs,
  hfts,
  afts,
}: any) {
  const safe = (x: any, fallback: number) =>
    Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : fallback;
  const HGS = safe(hgs, 1.2);
  const HGC = safe(hgc, 1.2);
  const AGS = safe(ags, 1.1);
  const AGC = safe(agc, 1.3);

  // 1. Form Momentum Integration
  const hFormScore = calculateFormMomentum(hFormStr);
  const aFormScore = calculateFormMomentum(aFormStr);
  const formDiff = hFormScore - aFormScore;

  // ML-inspired heuristic: Each point of form difference shifts expected goals by 0.02
  const lambdaHFormAdj = formDiff * 0.02;
  const lambdaAFormAdj = -formDiff * 0.02;

  // 2. Defensive/Offensive Extreme Penalties
  let hGoalPenalty = 0;
  if (acs > 40) hGoalPenalty += 0.2; // Away has strong defense
  if (hfts > 40) hGoalPenalty += 0.2; // Home struggles to score

  let aGoalPenalty = 0;
  if (hcs > 40) aGoalPenalty += 0.2; // Home has strong defense
  if (afts > 40) aGoalPenalty += 0.2; // Away struggles to score

  const lambdaH = Math.max(
    0.05,
    Math.min(4.5, (HGS + AGC) / 2 + lambdaHFormAdj - hGoalPenalty)
  );
  const lambdaA = Math.max(
    0.05,
    Math.min(4.5, (AGS + HGC) / 2 + lambdaAFormAdj - aGoalPenalty)
  );
  
  return { lambdaH, lambdaA };
}

export function computeMarketsFromLambdas(lambdaH: number, lambdaA: number) {
  const MAX = 6;
  const probs = { home: 0, draw: 0, away: 0, over25: 0, over15: 0, btts: 0 };
  let best = { i: 0, j: 0, prob: 0 };

  const homePoisson = Array.from({ length: MAX + 1 }, (_, i) =>
    poissonP(lambdaH, i)
  );
  const awayPoisson = Array.from({ length: MAX + 1 }, (_, j) =>
    poissonP(lambdaA, j)
  );

  for (let i = 0; i <= MAX; i++) {
    for (let j = 0; j <= MAX; j++) {
      const pij = homePoisson[i] * awayPoisson[j];

      if (pij > best.prob) best = { i, j, prob: pij };

      if (i > j) probs.home += pij;
      else if (i === j) probs.draw += pij;
      else probs.away += pij;

      if (i + j >= 3) probs.over25 += pij;
      if (i + j >= 2) probs.over15 += pij;
      if (i > 0 && j > 0) probs.btts += pij;
    }
  }

  probs.home = clamp01(probs.home);
  probs.draw = clamp01(probs.draw);
  probs.away = clamp01(probs.away);
  probs.over25 = clamp01(probs.over25);
  probs.over15 = clamp01(probs.over15);
  probs.btts = clamp01(probs.btts);

  return { probs, predictedScore: `${best.i}-${best.j}` };
}

export function getDoubleChanceOdds(rawOdds: any) {
  const h = Number(rawOdds?.home);
  const d = Number(rawOdds?.draw);
  const a = Number(rawOdds?.away);

  if (!h || !d || !a || h <= 1 || d <= 1 || a <= 1)
    return { h1x: 0, h12: 0, hx2: 0 };

  const implied1 = 1 / h;
  const impliedX = 1 / d;
  const implied2 = 1 / a;

  const margin = implied1 + impliedX + implied2;
  const true1 = implied1 / margin;
  const trueX = impliedX / margin;
  const true2 = implied2 / margin;

  const dcMargin = 1.05;

  return {
    h1x: Number((1 / ((true1 + trueX) * dcMargin)).toFixed(2)),
    h12: Number((1 / ((true1 + true2) * dcMargin)).toFixed(2)),
    hx2: Number((1 / ((trueX + true2) * dcMargin)).toFixed(2)),
  };
}

/**
 * ─── VALUE BET SELECTOR ──────────────────────────────────────────────────────
 * 
 * Finds the best pick using Expected Value (+EV) scoring.
 * 
 * For each option:
 *   impliedProb = 1 / bookmakerOdds    (bookie's view, de-vigged below)
 *   edge        = ourProb - impliedProb (our edge over bookie)
 *   ev          = ourProb * odds - 1   (expected profit per £1 staked)
 *   score       = 0.40*ourProb + 0.35*edge + 0.25*ev
 *
 * Priority:
 *   1. +EV picks (ev > 0 AND ourProb >= 0.58) — sorted by score
 *   2. Fallback: no +EV found → highest-probability pick (ourProb >= 0.72 only)
 */
function resolveMinOddsForOption(o: any): number {
  if (!o) return 1.34;
  if (o.market === "Double Chance") {
    return o.selection === "12" ? 1.26 : 1.22;
  }
  if (o.market === "O/U 1.5" && o.selection === "Over 1.5") {
    return 1.22;
  }
  if (o.market === "Combo") {
    return 1.38;
  }
  return 1.34;
}

function getBestEVOption(options: any[]): any | null {
  // Lower min odds to 1.22 specifically for airtight Double Chance (1X/X2) and Over 1.5
  const withOdds = options.filter(
    (o) => o && !o.blocked && Number.isFinite(o.odds) && o.odds >= resolveMinOddsForOption(o)
  );

  if (withOdds.length === 0) return null;

  // De-vig the bookmaker's implied probability for 1X2 markets
  // For non-1X2 we use the raw implied probability (sufficient approximation)
  const scored = withOdds.map((o) => {
    const ourProb = Number(o.p) || 0;
    const odds = Number(o.odds);
    const impliedProb = 1 / odds;   // Raw implied (bookie includes margin)

    // Edge: how much more confident we are than the bookie
    const edge = ourProb - impliedProb;

    // Expected value: positive means value bet
    const ev = ourProb * odds - 1;

    // Composite score — balances win probability floor with genuine positive EV
    const evScore = 0.48 * ourProb + 0.30 * Math.max(edge, -0.5) + 0.22 * Math.max(ev, -1);

    return { ...o, edge, ev, evScore, impliedProb };
  });

  // ── PASS 1: Positive EV picks with firmer probability floor ────────────────
  const evPicks = scored.filter((o) => o.ev > 0 && o.p >= 0.62 && (o.odds <= 2.15 || o.p >= 0.68));
  if (evPicks.length > 0) {
    evPicks.sort((a, b) => b.evScore - a.evScore);
    return evPicks[0];
  }

  // ── PASS 2: Fallback — very high confidence even without EV ───────────────
  // (Option A: ourProb >= 0.80 qualifies regardless of EV)
  const highConfidence = scored.filter((o) => o.p >= 0.80);
  if (highConfidence.length > 0) {
    highConfidence.sort((a, b) => b.evScore - a.evScore);
    return highConfidence[0];
  }

  return null;
}

export function computeDerivedPickFromStats(input: any) {
  const {
    hgs,
    hgc,
    ags,
    agc,
    hFormStr,
    aFormStr,
    hcs,
    acs,
    hfts,
    afts,
    h2hGp,
    h2hH,
    h2hA,
    h2hOv,
    h2hGg,
    rawOdds,
  } = input;

  const { lambdaH, lambdaA } = deriveLambdas({
    hgs,
    hgc,
    ags,
    agc,
    hFormStr,
    aFormStr,
    hcs,
    acs,
    hfts,
    afts,
  });

  const outlier = analyzeMatchOutliers(input);
  const { probs, predictedScore } = computeMarketsFromLambdas(lambdaH, lambdaA);

  let h2hHomeBoost = 0;
  let h2hAwayBoost = 0;
  let h2hOverBoost = 0;
  let h2hBttsBoost = 0;

  if (Number(h2hGp) >= 3) {
    if (Number(h2hH) > 60) h2hHomeBoost = 0.1;
    if (Number(h2hA) > 60) h2hAwayBoost = 0.1;
    if (Number(h2hOv) > 60) h2hOverBoost = 0.1;
    if (Number(h2hGg) > 60) h2hBttsBoost = 0.1;
  }

  const pOver25 = clamp01(probs.over25 + h2hOverBoost + outlier.overProbBoost / 120);
  const pUnder25 = clamp01(1 - pOver25 + outlier.underProbBoost / 120);
  const pOver15 = clamp01(probs.over15 + (h2hOverBoost > 0 ? 0.05 : 0) + (outlier.overProbBoost * 0.6) / 120);
  const pUnder15 = clamp01(1 - pOver15);
  const pBtts = clamp01(probs.btts + h2hBttsBoost + outlier.bttsYesBoost / 120);
  const pBttsNo = clamp01(1 - pBtts + outlier.bttsNoBoost / 120);
  const pHome = clamp01(probs.home + h2hHomeBoost + outlier.homeProbBoost / 120);
  const pDraw = clamp01(probs.draw + outlier.drawProbBoost / 120);
  const pAway = clamp01(probs.away + h2hAwayBoost + outlier.awayProbBoost / 120);

  const dc1xEval = evaluateAirtightDoubleChance(input, "1X");
  const dcX2Eval = evaluateAirtightDoubleChance(input, "X2");
  const dc12Eval = evaluateAirtightDoubleChance(input, "12");
  const o15Eval = evaluateAirtightOver15(input);
  const combo1xO15 = evaluateAirtightComboDCAndO15(input, "1X");
  const comboX2O15 = evaluateAirtightComboDCAndO15(input, "X2");

  const p1X = clamp01((clamp01(pHome + pDraw) * 0.55) + ((dc1xEval.calibratedProb / 100) * 0.45));
  const p12 = clamp01((clamp01(pHome + pAway) * 0.55) + ((dc12Eval.calibratedProb / 100) * 0.45));
  const pX2 = clamp01((clamp01(pDraw + pAway) * 0.55) + ((dcX2Eval.calibratedProb / 100) * 0.45));
  const pOver15Calibrated = clamp01((pOver15 * 0.45) + ((o15Eval.calibratedProb / 100) * 0.55));

  const dcOdds = getDoubleChanceOdds(rawOdds);
  const over15OddsVal = Number(rawOdds?.over15) || 0;

  // All market options
  const allOptions = [
    // 1X2
    { market: "1X2", selection: "Home", pickLabel: "1X2 - Home", p: outlier.homeTrapPenalty > 0 ? pHome * 0.92 : pHome, odds: Number(rawOdds?.home) || 0 },
    { market: "1X2", selection: "Draw", pickLabel: "1X2 - Draw", p: pDraw, odds: Number(rawOdds?.draw) || 0 },
    { market: "1X2", selection: "Away", pickLabel: "1X2 - Away", p: outlier.awayTrapPenalty > 0 ? pAway * 0.92 : pAway, odds: Number(rawOdds?.away) || 0 },
    // Double Chance (strictly trap-filtered)
    { market: "Double Chance", selection: "1X", pickLabel: "Double Chance - 1X", p: p1X, odds: dcOdds.h1x, blocked: dc1xEval.isTrap },
    { market: "Double Chance", selection: "12", pickLabel: "Double Chance - 12", p: p12, odds: dcOdds.h12, blocked: dc12Eval.isTrap },
    { market: "Double Chance", selection: "X2", pickLabel: "Double Chance - X2", p: pX2, odds: dcOdds.hx2, blocked: dcX2Eval.isTrap },
    // O/U 2.5
    { market: "O/U 2.5", selection: "Over 2.5", pickLabel: "Over 2.5", p: pOver25, odds: Number(rawOdds?.over25) || 0 },
    { market: "O/U 2.5", selection: "Under 2.5", pickLabel: "Under 2.5", p: pUnder25, odds: Number(rawOdds?.under25) || 0 },
    // O/U 1.5 (strictly trap-filtered)
    { market: "O/U 1.5", selection: "Over 1.5", pickLabel: "Over 1.5", p: pOver15Calibrated, odds: over15OddsVal, blocked: o15Eval.isTrap },
    { market: "O/U 1.5", selection: "Under 1.5", pickLabel: "Under 1.5", p: clamp01(1 - pOver15Calibrated), odds: Number(rawOdds?.under15) || 0 },
    // Combo DC + Over 1.5 (when both DC & O1.5 are airtight and odds exist)
    {
      market: "Combo",
      selection: "1X & Over 1.5",
      pickLabel: "1X & Over 1.5",
      p: combo1xO15.calibratedProb / 100,
      odds: dcOdds.h1x > 1.05 && over15OddsVal > 1.05 ? Number((dcOdds.h1x * 1.15).toFixed(2)) : 0,
      blocked: !combo1xO15.isSafeAirtight,
    },
    {
      market: "Combo",
      selection: "X2 & Over 1.5",
      pickLabel: "X2 & Over 1.5",
      p: comboX2O15.calibratedProb / 100,
      odds: dcOdds.hx2 > 1.05 && over15OddsVal > 1.05 ? Number((dcOdds.hx2 * 1.15).toFixed(2)) : 0,
      blocked: !comboX2O15.isSafeAirtight,
    },
    // BTTS
    { market: "BTTS", selection: "Yes", pickLabel: "BTTS - Yes", p: pBtts, odds: Number(rawOdds?.bttsYes) || 0 },
    { market: "BTTS", selection: "No", pickLabel: "BTTS - No", p: pBttsNo, odds: Number(rawOdds?.bttsNo) || 0 }
  ];

  const top = getBestEVOption(allOptions);

  // Reject if no qualifying pick found
  if (!top) return null;

  const boostedConfidence = Math.min(96, Math.max(0, Math.round(top.p * 100 + outlier.chanceBoost * 0.5)));

  return {
    ...top,
    predictedScore,
    confidence: boostedConfidence,
    outlierTags: outlier.tags,
    outlierBoost: outlier.chanceBoost,
    model: {
      lambdaH,
      lambdaA,
      probs: {
        ...probs,
        over25: pOver25,
        btts: pBtts,
        home: pHome,
        draw: pDraw,
        away: pAway,
      },
    },
  };
}

export function checkIfPickWon(ftScore: string | null | undefined, market: string, selection: string): boolean | null {
  if (!ftScore) return null;
  // Normalize ':' to '-' since some sources use '2:1' and others use '2-1'
  const normalizedScore = String(ftScore).replace(':', '-');
  if (!normalizedScore.includes("-")) return null;

  const [hStr, aStr] = normalizedScore.split("-");
  const h = parseInt(hStr, 10);
  const a = parseInt(aStr, 10);
  if (isNaN(h) || isNaN(a)) return null;

  if (market === "1X2") {
    if (selection === "Home") return h > a;
    if (selection === "Draw") return h === a;
    if (selection === "Away") return a > h;
  }
  if (market === "O/U 2.5" || market === "Over/Under") {
    if (selection === "Over 2.5") return h + a > 2;
    if (selection === "Under 2.5") return h + a < 3;
  }
  if (market === "O/U 1.5") {
    if (selection === "Over 1.5") return h + a > 1;
    if (selection === "Under 1.5") return h + a < 2;
  }
  if (market === "BTTS") {
    if (selection === "Yes") return h > 0 && a > 0;
    if (selection === "No") return h === 0 || a === 0;
  }
  if (market === "Double Chance") {
    if (selection === "1X") return h >= a;
    if (selection === "12") return h !== a;
    if (selection === "X2") return a >= h;
  }
  return null;
}

// Keep alias for backward compatibility
export function getBestInGroup(options: any[]) {
  return getBestEVOption(options);
}
