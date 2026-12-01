import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const engineMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/multiBetEngine.ts")).href
);
const outlierMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/utils/outlierEngine.ts")).href
);

function futureDateISO(offsetDays = 1): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function makeMatch(overrides: Record<string, any> = {}) {
  return {
    match: "Team A - Team B",
    country: "England",
    league: "Premier League",
    fullLeague: "England - Premier League",
    date: futureDateISO(1),
    time: "20:00",
    homeWin: 62,
    draw: 22,
    awayWin: 16,
    hppg: 2.05,
    appg: 0.95,
    hgs: 2.0,
    hgc: 0.9,
    ags: 0.8,
    agc: 1.8,
    avg: 2.75,
    gg: 46,
    ng: 54,
    ov25: 55,
    un25: 45,
    hcs: 38,
    acs: 18,
    hfts: 15,
    afts: 36,
    hOv2: 52,
    aOv2: 50,
    hBtts: 44,
    aBtts: 42,
    hgsOver15: 76,
    hgcOver15: 68,
    agsOver15: 70,
    agcOver15: 74,
    table: "2|15",
    hPts: 42,
    aPts: 19,
    hForm: "WWWDW",
    aForm: "LDLLL",
    homeOdds: 1.48,
    drawOdds: 4.3,
    awayOdds: 6.5,
    dc1X: 1.19,
    dc12: 1.24,
    dcX2: 2.35,
    o15Odds: 1.25,
    o25Odds: 1.75,
    u25Odds: 2.05,
    u35Odds: 1.38,
    bttsYesOdds: 1.9,
    bttsNoOdds: 1.82,
    cScore: "2-0",
    rating: 72,
    H2H_GP: 4,
    H2H_H: 3,
    H2H_D: 1,
    H2H_A: 0,
    ...overrides,
  };
}

describe("Multi-Bet Algorithm Tightening & Missing Data Fixes", () => {
  it("preserves Double Chance bookie odds and blocks straight 1X2 on draw-risk fixtures", () => {
    const drawTrapFav = makeMatch({
      match: "Draw Trap FC - Counter United",
      homeWin: 60,
      draw: 31, // triggers isDrawRisk (>= 28)
      awayWin: 9,
      dc1X: 1.24,
      homeOdds: 1.62,
      cScore: "1-1",
      score00: 10,
      score11: 16,
    });

    const candidates = engineMod.extractEligibleMarkets(drawTrapFav);
    const straightHome = candidates.find(
      (c: any) => c.market === "1X2" && c.option === "Home"
    );
    const dc1X = candidates.find(
      (c: any) => c.market === "Double Chance" && c.option === "1X"
    );

    assert.equal(straightHome, undefined, "Straight 1X2 Home must be blocked on draw-risk fixtures");
    assert.ok(dc1X, "Double Chance 1X must remain eligible as the safer alternative");
    assert.equal(dc1X.hasBookieOdds, true, "dc1X must be recognized as verified bookmaker odds");
    assert.equal(dc1X.odds, 1.24);
  });

  it("blocks conflicting BTTS GG / Over 2.5 when predicted scoreline contradicts goals and emits BTTS NG", () => {
    const contradictingGoalsMatch = makeMatch({
      match: "Tight Defense FC - Blunt Attack",
      cScore: "1-0",
      gg: 64,
      ov25: 65,
      hgs: 1.5,
      hgc: 0.7,
      ags: 1.15,
      agc: 1.4,
      avg: 2.75,
      hOv2: 52,
      aOv2: 50,
      hcs: 34,
      acs: 34,
      hfts: 20,
      afts: 28,
      bttsYesOdds: 1.65,
      o25Odds: 1.75,
    });

    const cands = engineMod.extractEligibleMarkets(contradictingGoalsMatch);
    assert.equal(
      cands.find((c: any) => c.market === "BTTS" && c.option === "GG"),
      undefined,
      "BTTS GG must be blocked when predicted cScore is 1-0"
    );
    assert.equal(
      cands.find((c: any) => c.market === "Over 2.5"),
      undefined,
      "Over 2.5 must be blocked when predicted cScore total <= 1"
    );

    const shutoutMatch = makeMatch({
      match: "CleanSheet City - Drought Rovers",
      cScore: "2-0",
      gg: 28,
      ng: 72,
      hgs: 1.5,
      hgc: 0.45,
      ags: 0.4,
      agc: 1.5,
      avg: 1.95,
      hcs: 58,
      acs: 22,
      hfts: 12,
      afts: 56,
      hBtts: 32,
      aBtts: 30,
      bttsNoOdds: 1.62,
      score20: 26,
      score10: 22,
      H2H_GP: 4,
      H2H_NG: 3,
      H2H_GG: 1,
    });

    const shutoutCands = engineMod.extractEligibleMarkets(shutoutMatch);
    const ngPick = shutoutCands.find(
      (c: any) => c.market === "BTTS" && c.option === "NG"
    );
    assert.ok(ngPick, "Expected BTTS NG candidate on shutout defensive lock fixture");
    assert.equal(ngPick.hasBookieOdds, true);
    assert.equal(ngPick.odds, 1.62);
  });

  it("flags mid-odds 1.80+ favorite overreach in outlierEngine", () => {
    const overreachMatch = makeMatch({
      homeWin: 80,
      homeOdds: 1.85, // implied 54% vs 80%+ model => >20% divergence
      draw: 12,
      awayWin: 8,
    });
    const out = outlierMod.analyzeMatchOutliers(overreachMatch);
    assert.equal(out.isVolatileOutlier, true);
    assert.ok(out.tags.some((t: string) => t.includes("Bookie-Model Divergence Caution")));
    assert.equal(out.getMarketAdjustment("1X2", "Home").isTrap, true);
  });

  it("verifies matches API route preserves dc1X/dc12/dcX2 and score22", () => {
    const src = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/api/matches/route.ts"),
      "utf8"
    );
    assert.ok(src.includes("deriveDoubleChance"), "matches route must import deriveDoubleChance");
    assert.ok(src.includes("dc1X:"), "matches route must return dc1X");
    assert.ok(src.includes("dcX2:"), "matches route must return dcX2");
    assert.ok(src.includes("dc12:"), "matches route must return dc12");
    assert.ok(src.includes("score22:"), "matches route must preserve score22");
  });
});

describe("1-for-1 Multi-Betslip Regenerate Replacement", () => {
  it("replaces only the stroked-out match 1-for-1 in place while locking non-stroked legs", () => {
    const pool = [
      makeMatch({ match: "Arsenal - Wolves", league: "Premier League", country: "England", dc1X: 1.32, homeOdds: 1.48 }),
      makeMatch({ match: "Real Madrid - Getafe", league: "LaLiga", country: "Spain", dc1X: 1.35, homeOdds: 1.45 }),
      makeMatch({ match: "Bayern - Augsburg", league: "Bundesliga", country: "Germany", dc1X: 1.30, homeOdds: 1.42 }),
      makeMatch({ match: "Inter - Lecce", league: "Serie A", country: "Italy", dc1X: 1.34, homeOdds: 1.50 }),
      makeMatch({ match: "PSG - Nantes", league: "Ligue 1", country: "France", dc1X: 1.29, homeOdds: 1.40 }),
    ];

    const pools = engineMod.buildScopeMatchPools(pool, "today");
    const spec = engineMod.resolveSlipPresetSpec("value_3x_today_2026-12-01", "today", pools);
    assert.ok(spec);

    const originalLegs = [
      {
        match: "Arsenal - Wolves",
        league: "England - Premier League",
        country: "England",
        date: pool[0].date,
        time: "15:00",
        selectedMarket: "Double Chance",
        selectedOption: "1X",
        odds: 1.32,
        confidence: 86,
        reason: "Kept leg 1",
      },
      {
        match: "Real Madrid - Getafe",
        league: "Spain - LaLiga",
        country: "Spain",
        date: pool[1].date,
        time: "17:30",
        selectedMarket: "Double Chance",
        selectedOption: "1X",
        odds: 1.35,
        confidence: 85,
        reason: "Stroked out leg",
      },
      {
        match: "Bayern - Augsburg",
        league: "Germany - Bundesliga",
        country: "Germany",
        date: pool[2].date,
        time: "20:00",
        selectedMarket: "Double Chance",
        selectedOption: "1X",
        odds: 1.30,
        confidence: 84,
        reason: "Kept leg 3",
      },
    ];

    const regen1 = engineMod.regenerateSlipKeepingLegs({
      originalLegs,
      excludedMatches: ["Real Madrid - Getafe"],
      allExcludedKeys: new Set<string>(),
      availableMatches: pool,
      presetSpec: spec,
      existingStake: 1000,
    });

    assert.equal(regen1.requestedCount, 1);
    assert.equal(regen1.replacedCount, 1);
    assert.equal(regen1.exhausted, false);
    assert.equal(regen1.matches.length, 3, "Leg count MUST remain 3 after replacing 1 stroked match");
    assert.equal(regen1.matches[0].match, "Arsenal - Wolves", "Kept leg 1 must stay locked in slot 0");
    assert.equal(regen1.matches[2].match, "Bayern - Augsburg", "Kept leg 3 must stay locked in slot 2");
    assert.notEqual(regen1.matches[1].match, "Real Madrid - Getafe", "Excluded match must be replaced");
    assert.ok(
      regen1.matches[1].match === "Inter - Lecce" || regen1.matches[1].match === "PSG - Nantes",
      `Expected fresh replacement in slot 1, got ${regen1.matches[1].match}`
    );

    // Regenerate again on the replacement match: first excluded match MUST remain excluded
    const secondExcluded = regen1.matches[1].match;
    const regen2 = engineMod.regenerateSlipKeepingLegs({
      originalLegs: regen1.matches,
      excludedMatches: [secondExcluded],
      allExcludedKeys: new Set([engineMod.normalizeExcludedKey("Real Madrid - Getafe")]),
      availableMatches: pool,
      presetSpec: spec,
      existingStake: regen1.stake,
    });

    assert.equal(regen2.replacedCount, 1);
    assert.equal(regen2.matches.length, 3);
    assert.notEqual(regen2.matches[1].match, "Real Madrid - Getafe");
    assert.notEqual(regen2.matches[1].match, secondExcluded);
  });

  it("replaces stroked matches 1-for-1 on odds-free Daily Top 5-15 slip and flags exhausted pool", () => {
    const pool = [
      makeMatch({ match: "Match One", league: "Premier League", country: "England" }),
      makeMatch({ match: "Match Two", league: "LaLiga", country: "Spain" }),
      makeMatch({ match: "Match Three", league: "Serie A", country: "Italy" }),
      makeMatch({ match: "Match Four", league: "Bundesliga", country: "Germany" }),
    ];

    const pools = engineMod.buildScopeMatchPools(pool, "today");
    const spec = engineMod.resolveSlipPresetSpec("today_top_picks_15_today_2026-12-01", "today", pools);
    assert.ok(spec && spec.isOddsFree);

    const originalLegs = [
      { match: "Match One", league: "England - Premier League", country: "England", date: pool[0].date, time: "14:00", selectedMarket: "Double Chance", selectedOption: "1X", odds: 1.2, confidence: 85, reason: "L1" },
      { match: "Match Two", league: "Spain - LaLiga", country: "Spain", date: pool[1].date, time: "16:00", selectedMarket: "Double Chance", selectedOption: "1X", odds: 1.2, confidence: 84, reason: "L2" },
    ];

    const regen = engineMod.regenerateSlipKeepingLegs({
      originalLegs,
      excludedMatches: ["Match Two"],
      allExcludedKeys: new Set(),
      availableMatches: pool,
      presetSpec: spec,
    });

    assert.equal(regen.replacedCount, 1);
    assert.equal(regen.exhausted, false);
    assert.equal(regen.matches.length, 2);
    assert.equal(regen.matches[0].match, "Match One");
    assert.ok(regen.matches[1].match === "Match Three" || regen.matches[1].match === "Match Four");

    // Exhausted pool check: only Match One left
    const regenExhausted = engineMod.regenerateSlipKeepingLegs({
      originalLegs,
      excludedMatches: ["Match Two"],
      allExcludedKeys: new Set([
        engineMod.normalizeExcludedKey("Match Three"),
        engineMod.normalizeExcludedKey("Match Four"),
      ]),
      availableMatches: pool,
      presetSpec: spec,
    });

    assert.equal(regenExhausted.replacedCount, 0);
    assert.equal(regenExhausted.exhausted, true);
    assert.equal(regenExhausted.matches.length, 1);
    assert.equal(regenExhausted.matches[0].match, "Match One");
  });
});

describe("Curated Slip Role Access & Booking Code Redaction Security", () => {
  it("makes 2+ odds available to all users while preserving existing role locks on higher tiers", () => {
    assert.equal(engineMod.getRequiredTierForCuratedSlip("banker_2x_today_2026-12-01"), "free");
    assert.equal(engineMod.getRequiredTierForCuratedSlip("banker_2x_weekend_2026-12-01"), "free");
    assert.equal(engineMod.getRequiredTierForCuratedSlip("value_3x_today_2026-12-01"), "silver");
    assert.equal(engineMod.getRequiredTierForCuratedSlip("today_top_picks_15_today_2026-12-01"), "silver");
    assert.equal(engineMod.getRequiredTierForCuratedSlip("multi_5x_today_2026-12-01"), "premium");
    assert.equal(engineMod.getRequiredTierForCuratedSlip("mega_10x_today_2026-12-01"), "premium");
    assert.equal(engineMod.getRequiredTierForCuratedSlip("jackpot_weekend_1000x_jackpot_2026-12-01"), "premium");

    // Free users: ONLY 2+ odds unlocked
    assert.equal(engineMod.canUserAccessCuratedTier("free", "free"), true);
    assert.equal(engineMod.canUserAccessCuratedTier("silver", "free"), false);
    assert.equal(engineMod.canUserAccessCuratedTier("premium", "free"), false);

    // Silver users: 2+ and Silver tiers unlocked, Premium remains locked
    assert.equal(engineMod.canUserAccessCuratedTier("free", "silver"), true);
    assert.equal(engineMod.canUserAccessCuratedTier("silver", "silver"), true);
    assert.equal(engineMod.canUserAccessCuratedTier("premium", "silver"), false);

    // Premium and Admin: all tiers unlocked
    assert.equal(engineMod.canUserAccessCuratedTier("premium", "premium"), true);
    assert.equal(engineMod.canUserAccessCuratedTier("premium", "admin"), true);
  });

  it("enforces booking-code redaction on locked slips across multi-bet-presets, MultiBetHub, and booking-code API", () => {
    const presetsSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/api/multi-bet-presets/route.ts"),
      "utf8"
    );
    assert.ok(presetsSrc.includes('minTierRequired: "free"'), "2+ odds must have minTierRequired: free");
    assert.ok(
      presetsSrc.includes("const visibleCodes = s.isLocked ? {} : (dbCodesMap[recId] || {});"),
      "multi-bet-presets MUST redact bookingCodes when s.isLocked is true"
    );

    const hubSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/components/Dashboard/MultiBetHub.tsx"),
      "utf8"
    );
    assert.ok(
      hubSrc.includes("!slip.isLocked && slip.bookingCodes && Object.keys(slip.bookingCodes).length > 0"),
      "MultiBetHub MUST NOT render bookingCodes pills when slip.isLocked is true"
    );

    const bookingSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/api/booking-code/route.ts"),
      "utf8"
    );
    assert.ok(
      bookingSrc.includes("getSlipAccessDenialResponse"),
      "/api/booking-code must enforce curated slip tier checks on GET and POST"
    );
    assert.ok(
      bookingSrc.includes('userTier !== "admin"'),
      "/api/booking-code attach_code must require admin access"
    );
    assert.ok(bookingSrc.includes("isBanned"), "/api/booking-code must enforce ban checks");
  });
});
