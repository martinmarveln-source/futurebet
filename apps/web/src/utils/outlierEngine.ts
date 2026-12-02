/**
 * Quantitative Outlier Detection & Chance Calibration Engine
 *
 * Identifies multi-factor statistical outliers (dominant mismatches, goal-environment extremes,
 * fortress clean-sheet asymmetries, bookmaker mispricing edges, and volatile trap favorites)
 * across match-level and standings signals so selection and chance engines reward genuine edge
 * while dampening upset-prone traps.
 */

export interface OutlierAnalysis {
  chanceBoost: number;
  ratingBoost: number;
  homeProbBoost: number;
  awayProbBoost: number;
  drawProbBoost: number;
  overProbBoost: number;
  underProbBoost: number;
  bttsYesBoost: number;
  bttsNoBoost: number;
  valueOutlierEdge: number;
  homeTrapPenalty: number;
  awayTrapPenalty: number;
  isPositiveOutlier: boolean;
  isVolatileOutlier: boolean;
  tags: string[];
  summary: string;
  getMarketAdjustment: (
    market: string,
    option: string
  ) => {
    probDelta: number;
    scoreDelta: number;
    isTrap: boolean;
  };
}

function toNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined || v === "") return fallback;
  const n = Number(String(v).replace(/%/g, "").trim());
  return Number.isFinite(n) ? n : fallback;
}

function pctNorm(v: unknown): number {
  const n = toNum(v, 0);
  if (n <= 0) return 0;
  return n > 0 && n <= 1 ? n * 100 : Math.min(100, n);
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

import {
  parseRecentMatchHistory,
  parseH2HMatchHistory,
  computeDeViggedMarket,
  evaluateAirtightDoubleChance,
  evaluateAirtightOver15,
} from "./airtightMarketEngine";

function parseFormPoints(
  formRaw: unknown,
  recentRaw?: unknown,
  teamName = "",
  isHomePerspective = true
): {
  points: number;
  count: number;
  losses: number;
  avgRecentGoals: number;
  recentHighScoringRate: number;
} {
  const parsed = parseRecentMatchHistory(recentRaw, formRaw, teamName, isHomePerspective);
  return {
    points: parsed.points,
    count: parsed.count,
    losses: parsed.losses,
    avgRecentGoals: parsed.source === "recent" ? parsed.recentGF + parsed.recentGA : 0,
    recentHighScoringRate: parsed.matchOver25Rate,
  };
}

function parseTablePair(match: any): { homePos: number | null; awayPos: number | null } {
  const rawTable = String(match?.table || match?.raw_data?.table || "").trim();
  if (rawTable.includes("|")) {
    const parts = rawTable.split("|");
    const hp = Number(String(parts[0] || "").replace(/[^0-9]/g, ""));
    const ap = Number(String(parts[1] || "").replace(/[^0-9]/g, ""));
    if (Number.isFinite(hp) && hp > 0 && Number.isFinite(ap) && ap > 0) {
      return { homePos: hp, awayPos: ap };
    }
  }
  const hpDirect = toNum(match?.homePos ?? match?.raw_data?.homePos, 0);
  const apDirect = toNum(match?.awayPos ?? match?.raw_data?.awayPos, 0);
  return {
    homePos: hpDirect > 0 ? hpDirect : null,
    awayPos: apDirect > 0 ? apDirect : null,
  };
}

function normRate(val: number, gp: number): number {
  if (val <= 0) return 0;
  if (gp > 0 && val <= gp) return (val / gp) * 100;
  return val <= 1 ? val * 100 : val;
}

export function analyzeMatchOutliers(rawInput: any): OutlierAnalysis {
  const m = rawInput?.raw_data && typeof rawInput.raw_data === "object"
    ? { ...rawInput.raw_data, ...rawInput }
    : rawInput || {};

  const tags: string[] = [];

  const hppg = toNum(m.hppg);
  const appg = toNum(m.appg);
  const ppgGap = hppg - appg;

  const hgs = toNum(m.hgs);
  const hgc = toNum(m.hgc);
  const ags = toNum(m.ags);
  const agc = toNum(m.agc);
  const avgGoals =
    toNum(m.avg) || (hgs > 0 || hgc > 0 || ags > 0 || agc > 0 ? (hgs + hgc + ags + agc) / 2 : 0);

  const { homePos, awayPos } = parseTablePair(m);
  const posGap = homePos && awayPos ? awayPos - homePos : 0;

  const homeForm = parseFormPoints(
    m.hForm ?? m.hRecent,
    m.H_Recent ?? m.hRecent ?? m.h_recent,
    String(m.home || m.home_team || ""),
    true
  );
  const awayForm = parseFormPoints(
    m.aForm ?? m.aRecent,
    m.A_Recent ?? m.aRecent ?? m.a_recent,
    String(m.away || m.away_team || ""),
    false
  );
  const hasBothForms = homeForm.count >= 3 && awayForm.count >= 3;
  const formGap = hasBothForms ? homeForm.points - awayForm.points : 0;

  const hOv2 = pctNorm(m.hOv2);
  const aOv2 = pctNorm(m.aOv2);
  const hBtts = pctNorm(m.hBtts);
  const aBtts = pctNorm(m.aBtts);
  const hcs = pctNorm(m.hcs);
  const acs = pctNorm(m.acs);
  const hfts = pctNorm(m.hfts ?? m.hFailedToScore);
  const afts = pctNorm(m.afts ?? m.aFailedToScore);

  const homeWin = pctNorm(m.homeWin ?? m.home_win);
  const draw = pctNorm(m.draw ?? m.draw_prob);
  const awayWin = pctNorm(m.awayWin ?? m.away_win);
  const gg = pctNorm(m.gg);
  const ov25 = pctNorm(m.ov25);

  const h2hParsed = parseH2HMatchHistory(m);
  const h2hGP = h2hParsed.gp;
  const h2hH = h2hParsed.homeWinRate;
  const h2hA = h2hParsed.awayWinRate;
  const h2hOV = h2hParsed.ov25Rate;
  const h2hGG = h2hParsed.ggRate;

  let chanceBoost = 0;
  let ratingBoost = 0;
  let homeProbBoost = 0;
  let awayProbBoost = 0;
  let drawProbBoost = 0;
  let overProbBoost = 0;
  let underProbBoost = 0;
  let bttsYesBoost = 0;
  let bttsNoBoost = 0;
  let homeTrapPenalty = 0;
  let awayTrapPenalty = 0;

  // 1. Directional Table + PPG Power Outlier
  if (homePos && awayPos && posGap >= 10 && ppgGap >= 0.75) {
    homeProbBoost += 5;
    chanceBoost += 3;
    ratingBoost += 3;
    tags.push(`Table Power Outlier (+${posGap} ranks)`);
  } else if (homePos && awayPos && posGap <= -10 && ppgGap <= -0.75) {
    awayProbBoost += 5;
    chanceBoost += 3;
    ratingBoost += 3;
    tags.push(`Away Table Power Outlier (+${Math.abs(posGap)} ranks)`);
  } else if (Math.abs(ppgGap) >= 1.1) {
    if (ppgGap > 0) {
      homeProbBoost += 4;
      chanceBoost += 2.5;
      tags.push(`PPG Dominance (+${ppgGap.toFixed(2)})`);
    } else {
      awayProbBoost += 4;
      chanceBoost += 2.5;
      tags.push(`Away PPG Dominance (+${Math.abs(ppgGap).toFixed(2)})`);
    }
  }

  // 2. Attack vs Leaky Defense Mismatch Outlier
  if (hgs >= 1.85 && agc >= 1.7) {
    homeProbBoost += 3.5;
    overProbBoost += 3.5;
    chanceBoost += 2;
    tags.push("Attack-vs-Defense Outlier (Home)");
  }
  if (ags >= 1.75 && hgc >= 1.75) {
    awayProbBoost += 3.5;
    overProbBoost += 3.5;
    chanceBoost += 2;
    tags.push("Attack-vs-Defense Outlier (Away)");
  }

  // 3. Extreme Form Surge vs Slump Outlier (Last 5 matches)
  if (hasBothForms) {
    if (homeForm.points >= 12 && awayForm.points <= 4) {
      homeProbBoost += 5;
      chanceBoost += 3;
      ratingBoost += 3;
      tags.push(`Form Divergence (${homeForm.points}v${awayForm.points} pts)`);
    } else if (awayForm.points >= 12 && homeForm.points <= 4) {
      awayProbBoost += 5;
      chanceBoost += 3;
      ratingBoost += 3;
      tags.push(`Away Form Surge (${awayForm.points}v${homeForm.points} pts)`);
    }
  }

  // 4. Clean-Sheet Fortress vs Scoring Drought Outlier
  if (hcs >= 48 && afts >= 42) {
    homeProbBoost += 3.5;
    bttsNoBoost += 5;
    underProbBoost += 2.5;
    chanceBoost += 2;
    tags.push("Home Clean-Sheet Lock Outlier");
  }
  if (acs >= 48 && hfts >= 42) {
    awayProbBoost += 3.5;
    bttsNoBoost += 5;
    underProbBoost += 2.5;
    chanceBoost += 2;
    tags.push("Away Clean-Sheet Lock Outlier");
  }

  // 5. Goal-Environment Outliers (Shootout vs Ultra-Defensive Lock & Recent Scorelines)
  const combinedRecentGoals =
    homeForm.avgRecentGoals > 0 && awayForm.avgRecentGoals > 0
      ? (homeForm.avgRecentGoals + awayForm.avgRecentGoals) / 2
      : homeForm.avgRecentGoals || awayForm.avgRecentGoals || 0;

  if (avgGoals >= 3.1 && hOv2 >= 68 && aOv2 >= 68) {
    overProbBoost += 6;
    bttsYesBoost += 4;
    underProbBoost -= 6;
    chanceBoost += 3;
    ratingBoost += 2;
    tags.push(`Shootout Outlier (${avgGoals.toFixed(2)} avg g)`);
  } else if (combinedRecentGoals >= 3.1 && (homeForm.recentHighScoringRate >= 60 || awayForm.recentHighScoringRate >= 60)) {
    overProbBoost += 4;
    underProbBoost -= 5;
    tags.push(`Recent Goal Surge (${combinedRecentGoals.toFixed(1)} avg g)`);
  } else if (avgGoals > 0 && avgGoals <= 1.85 && (hcs + acs) / 2 >= 42 && (hfts + afts) / 2 >= 36) {
    underProbBoost += 6;
    bttsNoBoost += 5.5;
    chanceBoost += 3;
    ratingBoost += 2;
    tags.push(`Low-Scoring Lock Outlier (${avgGoals.toFixed(2)} avg g)`);
  }

  if (hBtts >= 68 && aBtts >= 68 && hfts <= 18 && afts <= 18) {
    bttsYesBoost += 5.5;
    overProbBoost += 3;
    underProbBoost -= 4;
    chanceBoost += 2.5;
    tags.push("Symmetric BTTS Outlier");
  }

  const isUnderGoalTrap =
    avgGoals >= 2.35 ||
    (hOv2 >= 56 && aOv2 >= 56) ||
    combinedRecentGoals >= 2.85 ||
    (h2hGP >= 3 && h2hOV >= 65);
  if (isUnderGoalTrap) {
    underProbBoost -= 5;
  }

  // 6. H2H Dominance Outliers (min 3 H2H fixtures)
  if (h2hGP >= 3) {
    if (h2hH >= 75) {
      homeProbBoost += 4;
      chanceBoost += 2;
      tags.push(`H2H Dominance (${Math.round(h2hH)}% Home)`);
    } else if (h2hA >= 75) {
      awayProbBoost += 4;
      chanceBoost += 2;
      tags.push(`H2H Dominance (${Math.round(h2hA)}% Away)`);
    }
    if (h2hOV >= 80 && avgGoals >= 2.5) {
      overProbBoost += 3.5;
      chanceBoost += 1.5;
    }
    if (h2hGG >= 80 && gg >= 55) {
      bttsYesBoost += 3.5;
    }
  }

  // 7. Bookmaker Mispricing Outlier (+EV divergence, capped against model overconfidence)
  const devig = computeDeViggedMarket(m);
  const evChecks = [
    { prob: homeWin + homeProbBoost, odds: toNum(m.homeOdds ?? m.home_odds) },
    { prob: awayWin + awayProbBoost, odds: toNum(m.awayOdds ?? m.away_odds) },
    { prob: ov25 + overProbBoost, odds: toNum(m.o25Odds ?? m.o25_odds) },
    { prob: gg + bttsYesBoost, odds: toNum(m.bttsYesOdds ?? m.btts_yes_odds) },
  ];
  let bestValueEdge = 0;
  let suspectModelOverreach = false;
  if (
    (devig.implied1X > 0 && homeWin + draw - devig.implied1X >= 14) ||
    (devig.impliedX2 > 0 && awayWin + draw - devig.impliedX2 >= 14)
  ) {
    suspectModelOverreach = true;
  }
  for (const chk of evChecks) {
    if (chk.odds > 1.25 && chk.prob >= 54) {
      const edgePct = chk.prob - 100 / chk.odds;
      // Bookmakers offering 1.75+ on a supposedly 20%+ higher probability outcome signals missing team news / model overreach
      if (chk.odds >= 1.75 && edgePct >= 20) {
        suspectModelOverreach = true;
      } else if (edgePct > bestValueEdge) {
        bestValueEdge = edgePct;
      }
    }
  }
  if (bestValueEdge >= 8 && !suspectModelOverreach) {
    chanceBoost += 3;
    ratingBoost += 2;
    tags.push(`Market Mispricing (+${bestValueEdge.toFixed(1)}% edge)`);
  }

  // 8. Contradictory Favorite Trap Guard (Volatility Outlier)
  let isVolatileOutlier = false;
  if (
    homeWin >= 56 &&
    ((hasBothForms && homeForm.points <= 5 && awayForm.points >= 9) ||
      (h2hGP >= 3 && h2hA >= 55) ||
      (hgc >= 1.7 && acs >= 36 && ppgGap < 0.3) ||
      (draw >= 29 && homeWin < 68 && ppgGap < 0.45))
  ) {
    homeTrapPenalty = 11;
    drawProbBoost += 2.5;
    isVolatileOutlier = true;
    tags.push("Home Favorite Trap Risk");
  }
  if (
    awayWin >= 55 &&
    ((hasBothForms && awayForm.points <= 5 && homeForm.points >= 9) ||
      (h2hGP >= 3 && h2hH >= 55) ||
      (agc >= 1.7 && hcs >= 36 && ppgGap > -0.3) ||
      (draw >= 29 && awayWin < 66 && ppgGap > -0.45))
  ) {
    awayTrapPenalty = 11;
    drawProbBoost += 2.5;
    isVolatileOutlier = true;
    tags.push("Away Favorite Trap Risk");
  }
  if (suspectModelOverreach) {
    isVolatileOutlier = true;
    homeTrapPenalty = Math.max(homeTrapPenalty, 6);
    awayTrapPenalty = Math.max(awayTrapPenalty, 6);
    tags.push("Bookie-Model Divergence Caution");
  }
  if (draw >= 30 && Math.abs(ppgGap) <= 0.15 && Math.abs(posGap) <= 3 && !isVolatileOutlier) {
    drawProbBoost += 3;
  }

  // Cap aggregate boosts cleanly so scores stay empirically calibrated
  chanceBoost = Number(clamp(chanceBoost - (isVolatileOutlier ? 3 : 0), -5, 10).toFixed(1));
  ratingBoost = Number(clamp(ratingBoost - (isVolatileOutlier ? 3 : 0), -5, 8).toFixed(1));
  homeProbBoost = clamp(homeProbBoost - homeTrapPenalty * 0.6, -9, 12);
  awayProbBoost = clamp(awayProbBoost - awayTrapPenalty * 0.6, -9, 12);
  overProbBoost = clamp(overProbBoost, -6, 12);
  underProbBoost = clamp(underProbBoost, -6, 12);
  bttsYesBoost = clamp(bttsYesBoost, -6, 11);
  bttsNoBoost = clamp(bttsNoBoost, -6, 11);

  const isPositiveOutlier = !isVolatileOutlier && chanceBoost >= 4 && tags.length >= 1;

  const getMarketAdjustment = (market: string, option: string) => {
    const mkt = String(market || "").toLowerCase();
    const opt = String(option || "").toLowerCase();

    if (mkt.includes("1x2")) {
      if (opt.includes("home") || opt === "1") {
        return {
          probDelta: homeProbBoost,
          scoreDelta: homeProbBoost * 1.15 - homeTrapPenalty,
          isTrap: homeTrapPenalty > 0,
        };
      }
      if (opt.includes("away") || opt === "2") {
        return {
          probDelta: awayProbBoost,
          scoreDelta: awayProbBoost * 1.15 - awayTrapPenalty,
          isTrap: awayTrapPenalty > 0,
        };
      }
      if (opt.includes("draw") || opt === "x") {
        return { probDelta: drawProbBoost, scoreDelta: drawProbBoost, isTrap: false };
      }
    }

    if (mkt.includes("double chance") || mkt === "dc") {
      if (opt.includes("home or draw") || opt === "1x") {
        const dc1x = evaluateAirtightDoubleChance(m, "1X");
        const safeDelta = homeTrapPenalty > 0 ? Math.max(0, homeProbBoost * 0.35 + 2) : homeProbBoost * 0.7;
        return {
          probDelta: dc1x.isTrap ? Math.min(0, safeDelta - 8) : safeDelta,
          scoreDelta: dc1x.isTrap ? -8 : safeDelta * 1.1,
          isTrap: false,
        };
      }
      if (opt.includes("draw or away") || opt === "x2") {
        const dcX2 = evaluateAirtightDoubleChance(m, "X2");
        const safeDelta = awayTrapPenalty > 0 ? Math.max(0, awayProbBoost * 0.35 + 2) : awayProbBoost * 0.7;
        return {
          probDelta: dcX2.isTrap ? Math.min(0, safeDelta - 8) : safeDelta,
          scoreDelta: dcX2.isTrap ? -8 : safeDelta * 1.1,
          isTrap: false,
        };
      }
      if (opt.includes("home or away") || opt === "12") {
        const dc12 = evaluateAirtightDoubleChance(m, "12");
        const delta = Math.max(homeProbBoost, awayProbBoost) * 0.45 - drawProbBoost * 0.6;
        return {
          probDelta: dc12.isTrap ? Math.min(0, delta - 6) : delta,
          scoreDelta: dc12.isTrap ? -8 : delta,
          isTrap: dc12.isTrap || drawProbBoost > 0,
        };
      }
    }

    if (mkt.includes("btts")) {
      if (opt === "yes" || opt === "gg") {
        return { probDelta: bttsYesBoost, scoreDelta: bttsYesBoost * 1.1, isTrap: false };
      }
      return { probDelta: bttsNoBoost, scoreDelta: bttsNoBoost * 1.1, isTrap: false };
    }

    if (mkt.includes("over") || (mkt.includes("o/u") && opt.includes("over"))) {
      const isO15 = mkt.includes("1.5") || opt.includes("1.5");
      if (isO15) {
        const o15Eval = evaluateAirtightOver15(m);
        const delta = o15Eval.isTrap ? Math.min(0, overProbBoost * 0.5 - 8) : overProbBoost * 0.65;
        return { probDelta: delta, scoreDelta: o15Eval.isTrap ? -10 : delta * 1.15, isTrap: o15Eval.isTrap };
      }
      return { probDelta: overProbBoost, scoreDelta: overProbBoost * 1.15, isTrap: false };
    }

    if (mkt.includes("under") || (mkt.includes("o/u") && opt.includes("under"))) {
      const delta = underProbBoost;
      return {
        probDelta: delta,
        scoreDelta: isUnderGoalTrap ? delta * 1.15 - 8 : delta * 1.15,
        isTrap: isUnderGoalTrap,
      };
    }

    if (mkt.includes("combo")) {
      const hasHome = opt.includes("home") || opt.includes("1x");
      const hasAway = opt.includes("away") || opt.includes("x2");
      const hasOver = opt.includes("over");
      const hasGG = opt.includes("gg") || opt.includes("btts");
      let delta = 0;
      if (hasHome) delta += homeProbBoost * 0.5;
      if (hasAway) delta += awayProbBoost * 0.5;
      if (hasOver) delta += overProbBoost * 0.5;
      if (hasGG) delta += bttsYesBoost * 0.45;
      const trap = (hasHome && !opt.includes("1x") && homeTrapPenalty > 0) || (hasAway && !opt.includes("x2") && awayTrapPenalty > 0);
      return {
        probDelta: clamp(delta, -6, 10),
        scoreDelta: clamp(delta * 1.1 - (trap ? 8 : 0), -10, 12),
        isTrap: trap,
      };
    }

    return { probDelta: 0, scoreDelta: 0, isTrap: false };
  };

  return {
    chanceBoost,
    ratingBoost,
    homeProbBoost,
    awayProbBoost,
    drawProbBoost,
    overProbBoost,
    underProbBoost,
    bttsYesBoost,
    bttsNoBoost,
    valueOutlierEdge: Number(bestValueEdge.toFixed(1)),
    homeTrapPenalty,
    awayTrapPenalty,
    isPositiveOutlier,
    isVolatileOutlier,
    tags,
    summary: tags.length > 0 ? tags.slice(0, 3).join(" • ") : "",
    getMarketAdjustment,
  };
}

/** Boost raw match outcome chance safely using detected positive/negative statistical outliers. */
export function boostChanceWithOutliers(baseChance: unknown, match: any): number {
  const base = toNum(baseChance, 0);
  if (base <= 0) return 0;
  const normalizedBase = base > 0 && base <= 1 ? base * 100 : base;
  const outlier = analyzeMatchOutliers(match);
  return Math.round(clamp(normalizedBase + outlier.chanceBoost, 0, 96));
}
