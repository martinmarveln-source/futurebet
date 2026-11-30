import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const geminiMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/gemini.ts")).href
);

const {
  GEMINI_HYDROGEN_MODELS,
  GEMINI_CURRENT_BOT_MODELS,
  callGemini,
  normalizeLegMarketOption,
} = geminiMod;

describe("Gemini Model Tiers & Market Normalization", () => {
  it("uses gemini-4-hydrogen as primary model for Hydrogen stack and gemini-3.5-flash-lite for Admin Bot", () => {
    assert.equal(GEMINI_HYDROGEN_MODELS[0], "gemini-4-hydrogen");
    assert.equal(GEMINI_CURRENT_BOT_MODELS[0], "gemini-3.5-flash-lite");
    assert.ok(!GEMINI_CURRENT_BOT_MODELS.includes("gemini-4-hydrogen"));
  });

  it("fixes corrupted swapped market/option labels like Away Win + Home Win", () => {
    assert.deepEqual(
      normalizeLegMarketOption({
        selectedMarket: "Away Win",
        selectedOption: "Home Win",
      }),
      { market: "1X2", option: "Away Win" }
    );
    assert.deepEqual(
      normalizeLegMarketOption({
        selectedMarket: "2",
        selectedOption: "Home Win",
      }),
      { market: "1X2", option: "Away Win" }
    );
  });

  it("normalizes Double Chance, BTTS, O/U and guide-only matches cleanly", () => {
    assert.deepEqual(normalizeLegMarketOption({ selectedMarket: "1X" }), {
      market: "Double Chance",
      option: "1X",
    });
    assert.deepEqual(normalizeLegMarketOption({ selectedMarket: "GG" }), {
      market: "BTTS",
      option: "Yes",
    });
    assert.deepEqual(normalizeLegMarketOption({ selectedMarket: "NG" }), {
      market: "BTTS",
      option: "No",
    });
    assert.deepEqual(
      normalizeLegMarketOption({ selectedMarket: "Over 2.5", selectedOption: "Yes" }),
      { market: "O/U 2.5", option: "Over 2.5" }
    );
    assert.deepEqual(normalizeLegMarketOption({ guide: "Ov 2.5" }), {
      market: "O/U 2.5",
      option: "Over 2.5",
    });
  });

  it("configures thinkingLevel + >=8192 maxOutputTokens for gemini-4-hydrogen and strips thought parts", async () => {
    const origFetch = globalThis.fetch;
    let capturedUrl = "";
    let capturedBody: any = null;

    globalThis.fetch = (async (url: string, init?: any) => {
      capturedUrl = url;
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { text: "internal chain of thought", thought: true },
                  { text: '{"riskRating":"MEDIUM","slipScore":74}' },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    try {
      const res = await callGemini({
        apiKey: "test-key",
        models: GEMINI_HYDROGEN_MODELS,
        systemPrompt: "Audit slip",
        contents: [{ role: "user", parts: [{ text: "Analyze" }] }],
        maxOutputTokens: 2048,
        thinkingLevel: "HIGH",
        responseMimeType: "application/json",
      });

      assert.equal(res.ok, true);
      assert.equal(res.modelUsed, "gemini-4-hydrogen");
      assert.equal(res.text, '{"riskRating":"MEDIUM","slipScore":74}');
      assert.match(capturedUrl, /models\/gemini-4-hydrogen:generateContent/);
      assert.deepEqual(capturedBody.generationConfig.thinkingConfig, {
        thinkingLevel: "HIGH",
      });
      assert.equal(capturedBody.generationConfig.maxOutputTokens, 8192);
      assert.equal(capturedBody.generationConfig.responseMimeType, "application/json");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("omits thinkingConfig for gemini-3.5-flash-lite and falls back on HTTP errors", async () => {
    const origFetch = globalThis.fetch;
    const seenModels: string[] = [];
    const seenConfigs: any[] = [];

    globalThis.fetch = (async (url: string, init?: any) => {
      const match = String(url).match(/models\/([^:]+):generateContent/);
      const model = match?.[1] || "";
      seenModels.push(model);
      seenConfigs.push(JSON.parse(String(init?.body || "{}")).generationConfig);

      if (model === "gemini-3.5-flash-lite") {
        return new Response("rate limited", { status: 429 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Fallback bot reply" }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as any;

    try {
      const res = await callGemini({
        apiKey: "test-key",
        models: GEMINI_CURRENT_BOT_MODELS,
        systemPrompt: "Admin bot",
        contents: [{ role: "user", parts: [{ text: "Hello" }] }],
        maxOutputTokens: 2200,
      });

      assert.equal(res.ok, true);
      assert.equal(res.modelUsed, "gemini-2.5-flash");
      assert.equal(res.text, "Fallback bot reply");
      assert.deepEqual(seenModels, ["gemini-3.5-flash-lite", "gemini-2.5-flash"]);
      assert.equal(seenConfigs[0].thinkingConfig, undefined);
      assert.equal(seenConfigs[0].maxOutputTokens, 2200);
      assert.equal(res.errors.length, 1);
      assert.equal(res.errors[0].status, 429);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("FutureBet Admin Bot Data Isolation", () => {
  it("queries only match/stats/editorial tables and never touches regular user tables in SQL", () => {
    const src = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/lib/adminBotContext.ts"),
      "utf8"
    );
    const sqlTables = [...src.matchAll(/\b(?:FROM|JOIN)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi)].map(
      (m) => m[1].toLowerCase()
    );
    const allowedTables = new Set([
      "matches_cache",
      "league_table_cache",
      "vip_picks",
      "curated_multi_bet_history",
      "sandbox_archive",
    ]);
    const forbiddenUserTables = [
      "auth_users",
      "auth_sessions",
      "auth_accounts",
      "user_preferences",
      "user_performance_tracking",
      "user_picks_log",
      "transactions",
      "payments",
      "push_subscriptions",
      "referrals",
      "admin_bot_conversations",
      "admin_bot_messages",
    ];

    assert.ok(sqlTables.length >= 5, "Expected SQL FROM clauses in adminBotContext.ts");
    for (const tbl of sqlTables) {
      assert.ok(
        allowedTables.has(tbl),
        `Unexpected table in adminBotContext.ts SQL query: ${tbl}`
      );
      assert.ok(
        !forbiddenUserTables.includes(tbl),
        `Forbidden user/sensitive table queried: ${tbl}`
      );
    }
  });
});
