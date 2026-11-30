import test from "node:test";
import assert from "node:assert/strict";
import {
  addScoreRecord,
  createScoreLookupIndex,
  datesWithinDays,
  evaluateMarketOutcome,
  findScoreInIndex,
  normMatchName,
  parseFtScore,
  parseQuotedCSV,
  splitTeams,
  teamsMatch,
  toSafeDateISO,
} from "../src/lib/settlement.ts";

test("toSafeDateISO & datesWithinDays enforce strict date separation", () => {
  assert.equal(toSafeDateISO("2026-11-28T13:00:00Z"), "2026-11-28");
  assert.equal(toSafeDateISO("11/28/2026"), "2026-11-28");
  assert.equal(datesWithinDays("2026-11-28", "2026-11-27", 1), true);
  assert.equal(datesWithinDays("2026-11-28", "2026-11-25", 1), false);
});

test("team & fixture matching blocks false positives, reversed fixtures, and stale dates", () => {
  assert.equal(teamsMatch("Atlético Madrid", "Atletico Madrid"), true);
  assert.equal(teamsMatch("Elche", "Racing Santander"), false);
  assert.equal(teamsMatch("Alanyaspor", "Alaves"), false);
  assert.deepEqual(splitTeams("Groningen vs Willem II"), { home: "groningen", away: "willem ii" });
  assert.equal(normMatchName("Atlético - Real Sociedad"), "atletico - real sociedad");

  const idx = createScoreLookupIndex();
  addScoreRecord(idx, { date: "2026-11-20", home: "Levante", away: "Elche", score: "2:2" });
  addScoreRecord(idx, { date: "2026-11-27", home: "Alanyaspor", away: "Konyaspor", score: "1:0" });

  // Stale date should NOT bleed into a later week's fixture
  assert.equal(findScoreInIndex(idx, "Levante - Elche", "2026-11-28", 1), null);
  // Different opponent must NOT match even on same day
  assert.equal(findScoreInIndex(idx, "Levante - Racing Santander", "2026-11-20", 1), null);
  // Reversed fixture must NOT match
  assert.equal(findScoreInIndex(idx, "Konyaspor - Alanyaspor", "2026-11-27", 1), null);
  // Valid home-away within 1 day MUST match
  assert.equal(findScoreInIndex(idx, "Alanyaspor vs Konyaspor", "2026-11-27", 1), "1:0");
});

test("evaluateMarketOutcome accurately grades 1X2, DC, BTTS, O/U variants, and Combo markets", () => {
  assert.equal(parseFtScore("2-1")?.total, 3);
  assert.equal(evaluateMarketOutcome("1X2", "Home Win", "2:1"), "won");
  assert.equal(evaluateMarketOutcome("1X2", "Away Win", "2:1"), "lost");
  assert.equal(evaluateMarketOutcome("Double Chance", "1X", "1:1"), "won");
  assert.equal(evaluateMarketOutcome("Double Chance", "Away Win or Draw", "2:1"), "lost");
  assert.equal(evaluateMarketOutcome("BTTS", "Yes", "1:1"), "won");
  assert.equal(evaluateMarketOutcome("BTTS", "No", "1:1"), "lost");

  // Over/Under standard + Yes/No UI phrasing
  assert.equal(evaluateMarketOutcome("Goals Over/Under", "Over 2.5", "2:1"), "won");
  assert.equal(evaluateMarketOutcome("Over 2.5", "Yes", "2:1"), "won");
  assert.equal(evaluateMarketOutcome("Over 3.5", "No", "2:1"), "won");
  assert.equal(evaluateMarketOutcome("Under 2.5", "Yes", "2:1"), "lost");
  assert.equal(evaluateMarketOutcome("Under 2.5", "No", "2:1"), "won");

  // Combo markets
  assert.equal(evaluateMarketOutcome("Combo", "Home and Over 1.5", "2:0"), "won");
  assert.equal(evaluateMarketOutcome("Combo", "Home and Over 1.5", "1:0"), "lost");
  assert.equal(evaluateMarketOutcome("Combo", "GG and Over 2.5", "2:1"), "won");
  assert.equal(evaluateMarketOutcome("Combo", "GG and Over 2.5", "1:1"), "lost");
  assert.equal(evaluateMarketOutcome("Correct Score", "2:1", "2-1"), "won");
});

test("parseQuotedCSV parses commas inside quotes properly", () => {
  const csv = [
    'match_date,home_team,away_team,league,ft_score',
    '2026-11-27,"Groningen, FC","Willem II","Netherlands, Eredivisie","3:1"',
  ].join("\n");
  const rows = parseQuotedCSV(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].home_team, "Groningen, FC");
  assert.equal(rows[0].league, "Netherlands, Eredivisie");
  assert.equal(rows[0].ft_score, "3:1");
});
