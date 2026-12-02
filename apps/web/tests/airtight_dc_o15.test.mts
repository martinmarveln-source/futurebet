import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  parseRecentMatchHistory,
  parseH2HMatchHistory,
  evaluateAirtightDoubleChance,
  evaluateAirtightOver15,
  evaluateAirtightComboDCAndO15,
} from "@/utils/airtightMarketEngine.ts";
import { extractEligibleMarkets, buildSlip, resolveSlipPresetSpec } from "@/lib/multiBetEngine.ts";
import { computeDerivedPickFromStats } from "@/utils/vipAlgorithm.ts";
import { analyzeMatchOutliers } from "@/utils/outlierEngine.ts";
import { computeMarketViewPick } from "@/utils/marketViewAlgorithm.ts";

describe("Airtight Double Chance & Over 1.5 Engine", () => {
  it("parses ISO-dated H_Recent and H2H_Recent without matching YYYY-MM as goals", () => {
    const hRecent =
      "2026-11-29 Fulham - Bournemouth 1 : 2,2026-11-21 Bournemouth - Nottingham 2 : 0,2026-11-08 Ipswich - Bournemouth 1 : 2,2026-10-31 Bournemouth - Leeds 2 : 0,2026-10-25 Man Utd - Bournemouth 0 : 1";
    const parsed = parseRecentMatchHistory(hRecent, "LLLDD", "Bournemouth", true);
    assert.equal(parsed.source, "recent");
    assert.equal(parsed.count, 5);
    assert.equal(parsed.wins, 5);
    assert.equal(parsed.losses, 0);
    assert.equal(parsed.formString, "WWWWW");
    assert.ok(parsed.recentGF >= 1.5 && parsed.recentGF <= 2.2);
    assert.ok(parsed.recentGA < 1.0);
    assert.equal(parsed.matchOver15Rate, 80);

    const h2h = parseH2HMatchHistory({
      home: "Bournemouth",
      away: "Brighton",
      H2H_GP: 2,
      H2H_Recent: "2025-02-25 Brighton - Bournemouth 2 : 1,2024-11-23 Bournemouth - Brighton 1 : 2,1899-12-30  -  ",
    });
    assert.equal(h2h.parsedCount, 2);
    assert.equal(h2h.ov15Rate, 100);
    assert.equal(h2h.avgGoals, 3);

    const out = analyzeMatchOutliers({
      home: "Bournemouth",
      away: "Brighton",
      H_Recent: hRecent,
      A_Recent:
        "2026-11-29 Brighton - Newcastle 0 : 1,2026-11-23 Hull - Brighton 2 : 0,2026-11-08 Brighton - Brentford 2 : 0",
    });
    assert.ok(out);
  });

  it("blocks Como-Juventus style underdog 1X trap and Catanzaro-Avellino style road X2 trap", () => {
    const comoJuve = {
      home: "Como",
      away: "Juventus",
      league: "Serie A",
      country: "Italy",
      homeWin: 28,
      draw: 29,
      awayWin: 43,
      hppg: 1.15,
      appg: 1.95,
      hWin: 30,
      hDraw: 30,
      hLost: 40,
      homeOdds: 3.3,
      drawOdds: 3.25,
      awayOdds: 2.25,
      H_Recent:
        "2026-11-28 Como - Lazio 0 : 1,2026-11-21 Fiorentina - Como 2 : 0,2026-11-10 Como - Torino 1 : 1",
      A_Recent:
        "2026-11-29 Juventus - Lecce 2 : 0,2026-11-22 Milan - Juventus 0 : 1,2026-11-09 Juventus - Parma 3 : 0",
    };
    const dc1x = evaluateAirtightDoubleChance(comoJuve, "1X");
    assert.equal(dc1x.isTrap, true);
    assert.ok(dc1x.trapFlags.includes("opponent_ppg_superior"));
    const candsComo = extractEligibleMarkets(comoJuve, { ignoreOddsAvailability: true });
    assert.equal(
      candsComo.find((c) => c.market === "Double Chance" && c.option === "1X"),
      undefined
    );

    const catanzaroAvellino = {
      home: "Catanzaro",
      away: "Avellino",
      league: "Serie B",
      country: "Italy",
      homeWin: 44,
      draw: 29,
      awayWin: 27,
      hppg: 1.72,
      appg: 1.05,
      hWin: 52,
      hDraw: 28,
      hLost: 20,
      aWin: 22,
      aDraw: 28,
      aLost: 50,
      homeOdds: 2.1,
      drawOdds: 3.2,
      awayOdds: 3.6,
      A_Recent:
        "2026-11-28 Avellino - Bari 0 : 2,2026-11-22 Palermo - Avellino 2 : 0,2026-11-10 Avellino - Pisa 1 : 1",
    };
    const dcX2 = evaluateAirtightDoubleChance(catanzaroAvellino, "X2");
    assert.equal(dcX2.isTrap, true);
    assert.ok(dcX2.trapFlags.includes("home_ppg_superior"));
    const candsCat = extractEligibleMarkets(catanzaroAvellino, { ignoreOddsAvailability: true });
    assert.equal(
      candsCat.find((c) => c.market === "Double Chance" && c.option === "X2"),
      undefined
    );
  });

  it("passes Bournemouth-Brighton style strong home 1X with recent unbeaten streak", () => {
    const bouBri = {
      home: "Bournemouth",
      away: "Brighton",
      league: "Premier League",
      country: "England",
      homeWin: 54,
      draw: 25,
      awayWin: 21,
      hppg: 2.05,
      appg: 1.15,
      hgs: 1.85,
      hgc: 0.9,
      ags: 1.1,
      agc: 1.6,
      hWin: 62,
      hDraw: 25,
      hLost: 13,
      aWin: 25,
      aDraw: 25,
      aLost: 50,
      homeOdds: 1.78,
      drawOdds: 3.8,
      awayOdds: 4.5,
      dc1X: 1.21,
      H_Recent:
        "2026-11-29 Fulham - Bournemouth 1 : 2,2026-11-21 Bournemouth - Nottingham 2 : 0,2026-11-08 Ipswich - Bournemouth 1 : 2,2026-10-31 Bournemouth - Leeds 2 : 0,2026-10-25 Man Utd - Bournemouth 0 : 1",
      A_Recent:
        "2026-11-29 Brighton - Newcastle 0 : 1,2026-11-23 Hull - Brighton 2 : 0,2026-11-08 Brighton - Brentford 2 : 0",
    };
    const dc1x = evaluateAirtightDoubleChance(bouBri, "1X");
    assert.equal(dc1x.isTrap, false);
    assert.equal(dc1x.isSafeAirtight, true);
    assert.ok(dc1x.consensusCount >= 4);
  });

  it("uses match-level O15_HOME/O15_AWAY stats and rejects 1-0/0-0 grind traps for Over 1.5", () => {
    const highO15Match = {
      home: "Ajax",
      away: "Utrecht",
      league: "Eredivisie",
      country: "Netherlands",
      hgs: 2.2,
      hgc: 1.1,
      ags: 1.4,
      agc: 1.7,
      ov25: 68,
      avg: 3.1,
      hfts: 12,
      afts: 18,
      hcs: 20,
      acs: 15,
      o15Odds: 1.22,
      u15Odds: 4.1,
      homeTeamStats: { GP_HOME: 12, O15_HOME: 92 },
      awayTeamStats: { GP_AWAY: 12, O15_AWAY: 88 },
      H_Recent:
        "2026-11-28 Ajax - NAC 3 : 1,2026-11-21 Twente - Ajax 2 : 2,2026-11-08 Ajax - Zwolle 4 : 0",
      A_Recent:
        "2026-11-28 Utrecht - AZ 2 : 1,2026-11-22 Heerenveen - Utrecht 1 : 2,2026-11-09 Utrecht - Sparta 2 : 0",
    };
    const o15Good = evaluateAirtightOver15(highO15Match);
    assert.equal(o15Good.isTrap, false);
    assert.equal(o15Good.isSafeAirtight, true);
    assert.ok(o15Good.empiricalO15Prob >= 84);

    const grindMatch = {
      home: "Defense United",
      away: "Slow City",
      cScore: "1:0",
      hgs: 0.9,
      hgc: 0.6,
      ags: 0.7,
      agc: 0.85,
      avg: 1.65,
      hcs: 50,
      acs: 45,
      hfts: 40,
      afts: 42,
      o15Odds: 1.55,
      u15Odds: 2.4,
      H_Recent:
        "2026-11-28 Defense United - A 1 : 0,2026-11-21 B - Defense United 0 : 0,2026-11-08 Defense United - C 1 : 0",
      A_Recent:
        "2026-11-28 Slow City - D 0 : 0,2026-11-22 E - Slow City 1 : 0,2026-11-09 Slow City - F 0 : 1",
    };
    const o15Bad = evaluateAirtightOver15(grindMatch);
    assert.equal(o15Bad.isTrap, true);
    assert.equal(o15Bad.isSafeAirtight, false);
    assert.ok(o15Bad.trapFlags.includes("low_expected_goals"));

    const mv = computeMarketViewPick(highO15Match, "O/U 1.5");
    assert.equal(mv?.option, "Over 1.5");
  });

  it("allows 1.22+ airtight DC/Over 1.5 in vipAlgorithm while keeping 1.34 floor for 1X2", () => {
    const vipFixture = {
      home: "Leverkusen",
      away: "Mainz",
      homeWin: 62,
      draw: 22,
      awayWin: 16,
      hppg: 2.2,
      appg: 1.0,
      hgs: 2.4,
      hgc: 1.1,
      ags: 1.2,
      agc: 2.0,
      avg: 3.3,
      hWin: 65,
      hDraw: 20,
      hLost: 15,
      hfts: 10,
      afts: 20,
      hForm: "WWWDW",
      aForm: "LLDWL",
      rawOdds: {
        home: 1.28, // below 1.34 1X2 floor
        draw: 5.5,
        away: 9.0,
        over15: 1.25, // allowed >= 1.22 for Over 1.5 with +EV
        under15: 3.9,
        over25: 1.30, // below 1.34 O2.5 floor
        under25: 3.2,
      },
    };
    const pick = computeDerivedPickFromStats(vipFixture);
    assert.ok(pick, "VIP pick should qualify at 1.22+ for airtight O1.5/DC/Combo");
    assert.notEqual(pick.market, "1X2");
  });

  it("keeps Tier 1-2 purity on banker_2x and drops Pass 2B garbage legs on thin slates", () => {
    const tier4OnlyMatch = {
      id: "t4",
      match: "Obscure FC - Unknown United",
      home: "Obscure FC",
      away: "Unknown United",
      league: "Regional Amateur Cup",
      country: "Nowhere",
      homeWin: 65,
      draw: 20,
      awayWin: 15,
      hppg: 1.9,
      appg: 0.9,
      hWin: 60,
      hDraw: 25,
      hLost: 15,
      homeOdds: 1.5,
      drawOdds: 4.0,
      awayOdds: 6.2,
      dc1X: 1.22,
    };
    const spec = resolveSlipPresetSpec("banker_2x", "today");
    const legs = buildSlip(
      [tier4OnlyMatch],
      spec.targetMinOdds,
      spec.targetMaxOdds,
      spec.preferredRisks,
      spec.minLegs,
      spec.maxLegs,
      spec.maxPerLeague
    );
    assert.equal(legs.length, 0, "banker_2x must not pad with Tier 4 matches");
  });

  it("never derives Double Chance odds from percentage fields in sync-matches", () => {
    const syncSource = fs.readFileSync(
      path.join(process.cwd(), "src", "app", "api", "cron", "sync-matches", "route.ts"),
      "utf8"
    );
    assert.equal(syncSource.includes("Number(rawData.hWin)"), false);
    assert.equal(syncSource.includes("Number(rawData.hDraw)"), false);
    assert.equal(syncSource.includes("Number(rawData.aWin)"), false);
  });

  it("supports airtight 1X and Over 1.5 combo evaluation", () => {
    const combo = evaluateAirtightComboDCAndO15(
      {
        home: "Arsenal",
        away: "Wolves",
        homeWin: 66,
        draw: 21,
        awayWin: 13,
        hppg: 2.35,
        appg: 0.95,
        hgs: 2.2,
        hgc: 0.7,
        ags: 0.9,
        agc: 1.8,
        avg: 2.9,
        hWin: 70,
        hDraw: 20,
        hLost: 10,
        hfts: 10,
        afts: 25,
        homeTeamStats: { GP_HOME: 12, O15_HOME: 92 },
        awayTeamStats: { GP_AWAY: 12, O15_AWAY: 83 },
      },
      "1X"
    );
    assert.equal(combo.isSafeAirtight, true);
    assert.ok(combo.calibratedProb >= 62);
  });

  it("never reuses the same match with the same market across slips or during 1-for-1 regeneration", async () => {
    const { regenerateSlipKeepingLegs, normalizeExcludedKey } = await import("@/lib/multiBetEngine.ts");
    const m1 = {
      id: "m1",
      match: "Brentford - Arsenal",
      home: "Brentford",
      away: "Arsenal",
      league: "Premier League",
      country: "England",
      homeWin: 20,
      draw: 24,
      awayWin: 56,
      hppg: 1.2,
      appg: 2.1,
      hgs: 1.3,
      hgc: 1.5,
      ags: 2.0,
      agc: 0.9,
      avg: 2.85,
      hfts: 20,
      afts: 15,
      hWin: 30,
      hDraw: 25,
      hLost: 45,
      aWin: 60,
      aDraw: 25,
      aLost: 15,
      homeOdds: 4.5,
      drawOdds: 3.7,
      awayOdds: 1.75,
      dcX2: 1.22,
      o15Odds: 1.24,
      u15Odds: 3.9,
      homeTeamStats: { GP_HOME: 12, O15_HOME: 85 },
      awayTeamStats: { GP_AWAY: 12, O15_AWAY: 84 },
    };
    const m2 = {
      id: "m2",
      match: "Liverpool - Sunderland",
      home: "Liverpool",
      away: "Sunderland",
      league: "Premier League",
      country: "England",
      homeWin: 68,
      draw: 20,
      awayWin: 12,
      hppg: 2.4,
      appg: 0.9,
      hgs: 2.2,
      hgc: 0.7,
      ags: 0.8,
      agc: 1.9,
      avg: 2.9,
      hfts: 12,
      afts: 30,
      hWin: 72,
      hDraw: 18,
      hLost: 10,
      homeOdds: 1.38,
      drawOdds: 4.9,
      awayOdds: 7.8,
      dc1X: 1.16,
      o15Odds: 1.21,
      u15Odds: 4.2,
      homeTeamStats: { GP_HOME: 12, O15_HOME: 88 },
      awayTeamStats: { GP_AWAY: 12, O15_AWAY: 80 },
    };

    const usageMap = new Map<string, number>();
    const marketsMap = new Map<string, Set<string>>();
    const spec2x = resolveSlipPresetSpec("banker_2x", "today");
    const spec3x = resolveSlipPresetSpec("value_3x", "today");

    const legs2x = buildSlip([m1, m2], spec2x.targetMinOdds, spec2x.targetMaxOdds, spec2x.preferredRisks, spec2x.minLegs, spec2x.maxLegs, spec2x.maxPerLeague, undefined, usageMap, 2, marketsMap);
    const legs3x = buildSlip([m1, m2], spec3x.targetMinOdds, spec3x.targetMaxOdds, spec3x.preferredRisks, spec3x.minLegs, spec3x.maxLegs, spec3x.maxPerLeague, undefined, usageMap, 2, marketsMap);

    const seenPairs = new Set<string>();
    for (const l of [...legs2x, ...legs3x]) {
      const key = `${normalizeExcludedKey(l.match)}::${l.selectedMarket.toLowerCase()}`;
      assert.equal(seenPairs.has(key), false, `Duplicate match+market across slips: ${key}`);
      seenPairs.add(key);
    }

    const regen = regenerateSlipKeepingLegs({
      originalLegs: [
        { match: "Liverpool - Sunderland", league: "Premier League", country: "England", date: "2026-12-02", time: "20:00", selectedMarket: "1X2", selectedOption: "Home", odds: 1.38, confidence: 80, reason: "test" },
      ],
      excludedMatches: ["Liverpool - Sunderland"],
      allExcludedKeys: new Set(),
      availableMatches: [m1, m2],
      presetSpec: spec3x,
      globalMatchMarketsMap: marketsMap,
    });
    for (const r of regen.matches) {
      const key = `${normalizeExcludedKey(r.match)}::${r.selectedMarket.toLowerCase()}`;
      assert.equal(seenPairs.has(key), false, `Regenerated leg duplicated sibling slip match+market: ${key}`);
    }
  });
});
