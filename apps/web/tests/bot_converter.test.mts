import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatSlipMarketLabel,
  formatBotConverterPick,
  formatBotConverterLine,
} from "../src/utils/matchUtils.ts";

describe("formatBotConverterPick & formatBotConverterLine", () => {
  it("matches displayed slip market label for Over/Under with Yes/No options", () => {
    // Regression: pickEngine stores Under 4.5 / 3.5 / 1.5 as market="Over X.5", option="No"
    assert.equal(formatSlipMarketLabel("Over 4.5", "No"), "Under 4.5");
    assert.equal(formatBotConverterPick("Over 4.5", "No"), "under 4.5");
    assert.equal(
      formatBotConverterLine("Al Salt - Al Arabi Irbid", "Over 4.5", "No"),
      "Al Salt vs Al Arabi Irbid - under 4.5"
    );

    assert.equal(formatSlipMarketLabel("Over 3.5", "No"), "Under 3.5");
    assert.equal(formatBotConverterPick("Over 3.5", "No"), "under 3.5");

    assert.equal(formatSlipMarketLabel("Over 1.5", "No"), "Under 1.5");
    assert.equal(formatBotConverterPick("Over 1.5", "No"), "under 1.5");

    assert.equal(formatBotConverterPick("Over 2.5", "Yes"), "over 2.5");
    assert.equal(
      formatBotConverterLine("Arsenal - Barcelona", "Over 2.5", "Yes"),
      "Arsenal vs Barcelona - over 2.5"
    );
  });

  it("formats Double Chance markets consistently", () => {
    assert.equal(
      formatBotConverterLine("Man Utd - Chelsea", "Double Chance", "Home or Draw"),
      "Man Utd vs Chelsea - home win or draw"
    );
    assert.equal(
      formatBotConverterLine("Al Jazeera Amman - Al Hussein", "Double Chance", "Draw or Away"),
      "Al Jazeera Amman vs Al Hussein - away win or draw"
    );
    assert.equal(
      formatBotConverterLine("Al Jazeera Amman - Al Hussein", "Double Chance", "Away or Draw"),
      "Al Jazeera Amman vs Al Hussein - away win or draw"
    );
    assert.equal(formatBotConverterPick("Double Chance", "12"), "home win or away win");
  });

  it("formats 1X2, BTTS, and combo markets consistently", () => {
    assert.equal(formatBotConverterPick("1X2", "Home"), "home win");
    assert.equal(formatBotConverterPick("1X2", "Away"), "away win");
    assert.equal(formatBotConverterPick("1X2", "Draw"), "draw");
    assert.equal(formatBotConverterPick("BTTS", "Yes"), "both teams to score");
    assert.equal(formatBotConverterPick("BTTS", "No"), "no goal");
    assert.equal(formatBotConverterPick("Combo", "1X & Over 1.5"), "home win or draw and over 1.5");
    assert.equal(formatBotConverterPick("Combo", "GG & Over 2.5"), "both teams to score and over 2.5");
  });

  it("strips league parentheticals from match names", () => {
    assert.equal(
      formatBotConverterLine("Ferencvaros - Honved (Hungary - NB I)", "Double Chance", "1X"),
      "Ferencvaros vs Honved - home win or draw"
    );
  });
});
