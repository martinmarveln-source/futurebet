import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const outlierMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/utils/outlierEngine.ts")).href
);
const sandboxMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/sandboxSync.ts")).href
);
const settlementMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/settlement.ts")).href
);
const botCtxMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/adminBotContext.ts")).href
);
const errorAlertMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/errorAlert.ts")).href
);
const clientReporterMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/utils/clientErrorReporter.ts")).href
);
const telegramMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/telegram.ts")).href
);
const teamStatsCacheMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/teamStatsCache.ts")).href
);
const userTierCacheMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/userTierCache.ts")).href
);
const cronHeartbeatMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/cronHeartbeat.ts")).href
);
const migrationsMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/migrations.ts")).href
);
const weeklyBenchmarkMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/lib/weeklyBenchmark.ts")).href
);

describe("Outlier Engine Detection & Chance Boosting", () => {
  it("returns neutral zero adjustments for empty match stats", () => {
    const res = outlierMod.analyzeMatchOutliers({});
    assert.equal(res.chanceBoost, 0);
    assert.equal(res.isPositiveOutlier, false);
    assert.equal(res.isVolatileOutlier, false);
    assert.equal(outlierMod.boostChanceWithOutliers(70, {}), 70);
  });

  it("detects strong directional & shootout outliers and boosts outcome chance", () => {
    const dominantMatch = {
      table: "2|17",
      hppg: 2.35,
      appg: 0.85,
      hgs: 2.2,
      agc: 1.9,
      ags: 1.4,
      hgc: 1.1,
      avg: 3.35,
      hOv2: 78,
      aOv2: 76,
      hForm: "WWWWW",
      aForm: "LLLLD",
      homeWin: 74,
      ov25: 68,
      homeOdds: 1.55,
      o25Odds: 1.72,
      h2hGP: 4,
      h2hH: 4,
      h2hOV: 4,
    };

    const out = outlierMod.analyzeMatchOutliers(dominantMatch);
    assert.equal(out.isPositiveOutlier, true);
    assert.equal(out.isVolatileOutlier, false);
    assert.ok(out.chanceBoost >= 5, `Expected chanceBoost >= 5, got ${out.chanceBoost}`);
    assert.ok(out.homeProbBoost > 0);
    assert.ok(out.overProbBoost > 0);
    assert.ok(outlierMod.boostChanceWithOutliers(74, dominantMatch) > 74);
    assert.ok(outlierMod.boostChanceWithOutliers(95, dominantMatch) <= 96);

    const homeAdj = out.getMarketAdjustment("1X2", "Home");
    assert.equal(homeAdj.isTrap, false);
    assert.ok(homeAdj.scoreDelta > 5);
  });

  it("flags favorite upset trap outliers and dampens straight 1X2", () => {
    const trapMatch = {
      table: "8|9",
      hppg: 1.45,
      appg: 1.4,
      hForm: "LLLLD",
      aForm: "WWWWW",
      homeWin: 64,
      h2hGP: 4,
      h2hA: 3,
    };

    const out = outlierMod.analyzeMatchOutliers(trapMatch);
    assert.equal(out.isVolatileOutlier, true);
    assert.ok(out.homeTrapPenalty > 0);
    const straightAdj = out.getMarketAdjustment("1X2", "Home");
    assert.equal(straightAdj.isTrap, true);
    assert.ok(straightAdj.scoreDelta < 0);

    const dcAdj = out.getMarketAdjustment("Double Chance", "Home or Draw");
    assert.equal(dcAdj.isTrap, false);
  });
});

describe("Sandbox DB-Only Outcome Grading & Zero External Google Sheets", () => {
  it("normalizes Sandbox markets and evaluates outcomes accurately", () => {
    assert.equal(sandboxMod.normalizeSandboxMarket("Home Win"), "HOME");
    assert.equal(sandboxMod.normalizeSandboxMarket("Ov. 2.5"), "OV");
    assert.equal(sandboxMod.normalizeSandboxMarket("BTTS - Yes"), "GG");

    assert.deepEqual(sandboxMod.evaluateSandboxPick("HOME", "2:1"), {
      isWin: true,
      ftResult: "W",
    });
    assert.deepEqual(sandboxMod.evaluateSandboxPick("OV", "1-1"), {
      isWin: false,
      ftResult: "L",
    });
    assert.deepEqual(sandboxMod.evaluateSandboxPick("GG", "2-1"), {
      isWin: true,
      ftResult: "W",
    });
    assert.deepEqual(sandboxMod.evaluateSandboxPick("HOME", "#N/A"), {
      isWin: null,
      ftResult: "D",
    });
  });

  it("has zero references to external Google Sheets in sync-sandbox & ml-archive", () => {
    const syncRoute = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/api/cron/sync-sandbox/route.ts"),
      "utf8"
    );
    const mlArchive = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/api/ml-archive/route.ts"),
      "utf8"
    );
    const syncScript = fs.readFileSync(
      path.join(repoRoot, "apps/web/sync-sandbox.ts"),
      "utf8"
    );
    for (const src of [syncRoute, mlArchive, syncScript]) {
      assert.ok(!src.includes("docs.google.com"), "Sandbox still references Google Sheets URL");
      assert.ok(!src.includes("1JlcJ1q"), "Sandbox still references external Sheet ID");
    }
  });
});

describe("Missing Scores DB Sync & Cache Invalidation", () => {
  it("updates both ft_score and raw_data JSONB and increments matchesCacheVersion", async () => {
    const calls: string[] = [];
    const mockSql: any = async (strings: TemplateStringsArray, ...vals: any[]) => {
      const q = strings.join("?");
      calls.push(q);
      if (q.includes("UPDATE matches_cache")) {
        // Verify JSONB merge + normalized colon score format
        assert.ok(q.includes("raw_data"), "Expected UPDATE matches_cache to update raw_data JSONB");
        assert.equal(vals[0], "3:1");
        return [{ id: 101 }];
      }
      return [];
    };

    const beforeVer = settlementMod.getMatchesCacheVersion();
    const res = await settlementMod.applyMissedScoresToDb(mockSql, [
      {
        match_date: "2026-11-28",
        home_team: "Arsenal",
        away_team: "Chelsea",
        ft_score: "3-1",
      },
      {
        match_date: "2026-11-28",
        home_team: "Invalid",
        away_team: "Row",
        ft_score: "#N/A",
      },
    ]);

    assert.equal(res.scoresUpdated, 1);
    assert.equal(res.skipped, 1);
    assert.equal(settlementMod.getMatchesCacheVersion(), beforeVer + 1);
    assert.ok(calls.some((c) => c.includes("UPDATE matches_cache")));
  });
});

describe("Admin Bot Output Sanitization & Per-Match Fixture Binding", () => {
  it("strips generic AI titles and messy ### **Title** markers", () => {
    const raw =
      "### **FutureBet Admin Intelligence Report**\n\n### **Top Picks Today**\n- **Arsenal - Chelsea**: Home Win @ 1.80";
    const cleaned = botCtxMod.sanitizeBotReplyText(raw);
    assert.ok(!cleaned.includes("FutureBet Admin Intelligence Report"));
    assert.ok(cleaned.startsWith("### Top Picks Today"));
  });

  it("extracts recommended fixtures from bot prose/tables with markets and valid odds", () => {
    const pool = [
      {
        match: "Arsenal - Chelsea",
        homeTeam: "Arsenal",
        awayTeam: "Chelsea",
        league: "England - Premier League",
        date: "2026-11-29",
        time: "17:30",
        homeOdds: 1.82,
        o25Odds: 1.75,
        chance: 74,
      },
      {
        match: "Inter Milan - AC Milan",
        homeTeam: "Inter Milan",
        awayTeam: "AC Milan",
        league: "Italy - Serie A",
        date: "2026-11-29",
        time: "20:45",
        bttsYesOdds: 1.68,
        chance: 71,
      },
    ];

    const reply = [
      "### Top Edges",
      "| Match | Pick | Odds |",
      "| --- | --- | --- |",
      "| Arsenal - Chelsea | Over 2.5 | @ 1.75 |",
      "- **Inter Milan - AC Milan**: BTTS Yes @ 1.68",
    ].join("\n");

    const extracted = botCtxMod.extractSuggestedFixturesFromReply(reply, pool);
    assert.equal(extracted.length, 2);
    assert.equal(extracted[0].match, "Arsenal - Chelsea");
    assert.equal(extracted[0].selectedMarket, "Over 2.5");
    assert.equal(extracted[0].selectedOption, "Yes");
    assert.equal(extracted[0].odds, 1.75);

    assert.equal(extracted[1].match, "Inter Milan - AC Milan");
    assert.equal(extracted[1].selectedMarket, "BTTS");
    assert.equal(extracted[1].selectedOption, "Yes");
    assert.equal(extracted[1].odds, 1.68);
  });
});

const slipRulesMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/utils/slipRules.ts")).href
);
const pickEngineMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/web/src/utils/pickEngine.ts")).href
);

describe("Odds-Tiered Stakes & 48h Postponed Match Rules", () => {
  it("scales stake monotonically from â‚¦1,000 on low odds down to â‚¦100 on 5000+ odds", () => {
    assert.equal(slipRulesMod.getTieredStakeForOdds(2.2), 1000);
    assert.equal(slipRulesMod.getTieredStakeForOdds(10.5), 1000);
    assert.equal(slipRulesMod.getTieredStakeForOdds(23.09), 500);
    assert.equal(slipRulesMod.getTieredStakeForOdds(250), 300);
    assert.equal(slipRulesMod.getTieredStakeForOdds(4806.57), 200);
    assert.equal(slipRulesMod.getTieredStakeForOdds(5000), 100);
    assert.equal(slipRulesMod.getTieredStakeForOdds(6253.92), 100);
    assert.equal(slipRulesMod.getTieredStakeForOdds(1), 1000);
  });

  it("upgrades legacy flat 1000 stake on high-odds slips while preserving custom stakes", () => {
    assert.equal(slipRulesMod.resolveSlipStake(6253.92, 1000), 100);
    assert.equal(slipRulesMod.resolveSlipStake(4806.57, 1000), 200);
    assert.equal(slipRulesMod.resolveSlipStake(2.5, 1000), 1000);
    assert.equal(slipRulesMod.resolveSlipStake(2.5, 2500), 2500);
    assert.equal(slipRulesMod.resolveSlipStake(6253.92, null), 100);
  });

  it("declares matches Postponed only strictly >= 48 hours past scheduled kickoff (Africa/Lagos)", () => {
    assert.equal(slipRulesMod.OVERDUE_POSTPONED_HOURS, 48);
    const koTime = Date.parse("2026-11-29T15:00:00+01:00");
    assert.equal(
      slipRulesMod.isMatchOverduePostponed("2026-11-29", "15:00", undefined, koTime + 24 * 3600 * 1000),
      false
    );
    assert.equal(
      slipRulesMod.isMatchOverduePostponed("2026-11-29", "15:00", undefined, koTime + 47.5 * 3600 * 1000),
      false
    );
    assert.equal(
      slipRulesMod.isMatchOverduePostponed("2026-11-29", "15:00", undefined, koTime + 48 * 3600 * 1000),
      true
    );
    // Missing time conservatively defaults to 23:59 WAT on kickoff date
    const endOfDay = Date.parse("2026-11-29T23:59:00+01:00");
    assert.equal(
      slipRulesMod.isMatchOverduePostponed("2026-11-29", "", 48, endOfDay + 40 * 3600 * 1000),
      false
    );
    assert.equal(
      slipRulesMod.isMatchOverduePostponed("2026-11-29", "", 48, endOfDay + 48.1 * 3600 * 1000),
      true
    );
  });
});

describe("Upgraded Match-Selection & Under-Trap Intelligence", () => {
  it("flags high-tempo shootout fixtures as Under-3.5 traps in outlierEngine & pickEngine", () => {
    const lecceStyleTrap = {
      homeWin: 30,
      draw: 26,
      awayWin: 44,
      ov25: 56,
      un25: 51,
      avg: 2.85,
      hOv2: 62,
      aOv2: 64,
      hcs: 22,
      acs: 24,
      hfts: 24,
      afts: 20,
      o15Odds: 1.30,
      u35Odds: 1.38,
      H_Recent: "2-1, 1-2, 2-2",
      A_Recent: "3-1, 2-1, 1-1",
    };

    const out = outlierMod.analyzeMatchOutliers(lecceStyleTrap);
    const u35Adj = out.getMarketAdjustment("Under 3.5", "Under 3.5");
    assert.equal(u35Adj.isTrap, true);
    assert.ok(u35Adj.scoreDelta < 0);

    const rec = pickEngineMod.getRecommendedMarket(lecceStyleTrap);
    assert.ok(rec, "Expected a fallback safe market");
    assert.notEqual(rec.market, "Under 3.5", "Under 3.5 must not be recommended on shootout fixtures");
  });

  it("ensures TeamComparisonModal initializes leagueTable state before homePos/awayPos useMemo (no TDZ)", () => {
    const src = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/components/Dashboard/TeamComparisonModal.tsx"),
      "utf8"
    );
    const stateIdx = src.indexOf("const [leagueTable, setLeagueTable]");
    const memoIdx = src.indexOf("const { homePos, awayPos }");
    assert.ok(stateIdx > 0 && memoIdx > 0);
    assert.ok(stateIdx < memoIdx, "leagueTable state MUST precede homePos/awayPos useMemo to prevent TDZ ReferenceError");
  });
});

describe("Error Sanitization, Friendly Copy & Telegram Auto-Alerts", () => {
  it("redacts DB URLs, Bearer secrets, bot tokens, and API keys from alert payloads", () => {
    const raw =
      "Error connecting postgres://admin:supersecret@ep-cool.neon.tech/neondb?sslmode=require " +
      "with Bearer myJwtToken123 and bot 987654321:AAHbcDEF_ghIJklmnOPqrsTUVwxyZ and AIzaSyD1234567890abcdefghij password=myPass! cookie=sid_99";
    const clean = errorAlertMod.sanitizeAlertText(raw, 600);
    assert.ok(!clean.includes("supersecret"));
    assert.ok(!clean.includes("ep-cool.neon.tech"));
    assert.ok(!clean.includes("myJwtToken123"));
    assert.ok(!clean.includes("987654321:AAHbcDEF"));
    assert.ok(!clean.includes("AIzaSyD1234567890"));
    assert.ok(!clean.includes("myPass!"));
    assert.ok(!clean.includes("sid_99"));
    assert.ok(clean.includes("[REDACTED_DB_URL]"));
    assert.ok(clean.includes("Bearer [REDACTED]"));
    assert.ok(clean.includes("[REDACTED_BOT_TOKEN]"));
    assert.ok(clean.includes("[REDACTED_API_KEY]"));
  });

  it("identifies database outages and chunk load mismatches accurately", () => {
    assert.equal(
      errorAlertMod.isDatabaseOutageError(
        new Error('NeonDbError: Server error (HTTP status 402): {"message":"Your account or project has exceeded the quota."}')
      ),
      true
    );
    assert.equal(errorAlertMod.isDatabaseOutageError(new Error("connect ECONNREFUSED")), true);
    assert.equal(errorAlertMod.isDatabaseOutageError(new Error("Invalid email format")), false);

    assert.equal(
      errorAlertMod.isChunkLoadErrorMessage("Failed to load chunk /_next/static/chunks/abc.js"),
      true
    );
    assert.equal(clientReporterMod.isChunkError({ name: "ChunkLoadError", message: "loading failed" }), true);
    assert.equal(
      clientReporterMod.isServiceOutageError(new Error("SERVICE_UNAVAILABLE: quota exceeded")),
      true
    );

    const chunkCopy = clientReporterMod.getFriendlyErrorCopy(new Error("Failed to load chunk x.js"));
    assert.equal(chunkCopy.isChunk, true);
    assert.equal(chunkCopy.title, "Updating App Version");

    const outageCopy = clientReporterMod.getFriendlyErrorCopy(new Error("Failed to fetch matches"));
    assert.equal(outageCopy.isOutage, true);
    assert.equal(outageCopy.title, "Live Feed Reconnecting");
  });

  it("sends HTML-escaped Telegram incident alerts, deduplicates bursts, and reports repeat counts", async () => {
    errorAlertMod.resetErrorAlertStateForTests();
    const sentMessages: Array<{ token: string; chatId: string; text: string; parseMode: string }> = [];
    const mockDeps = (nowMs: number) => ({
      nowMs,
      getConfig: async () => ({ botToken: "bot-token-test", chatId: "-1001234567890" }),
      sendMessage: async (token: string, chatId: string, text: string, parseMode: string) => {
        sentMessages.push({ token, chatId, text, parseMode });
        return { ok: true };
      },
    });

    const t0 = Date.parse("2026-11-30T11:30:00Z");
    const first = await errorAlertMod.reportIssueToTelegram(
      {
        source: "server",
        title: "Matches <DB> Outage & Alert",
        message: "NeonDbError: Your account or project has exceeded the quota (postgres://u:p@host/db)",
        path: "/api/matches",
        statusCode: 503,
      },
      mockDeps(t0)
    );
    assert.equal(first.sent, true);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].chatId, "-1001234567890");
    assert.equal(sentMessages[0].parseMode, "HTML");
    assert.ok(sentMessages[0].text.includes("Matches &lt;DB&gt; Outage &amp; Alert"));
    assert.ok(sentMessages[0].text.includes("[REDACTED_DB_URL]"));
    assert.ok(!sentMessages[0].text.includes("u:p@host"));

    // Repeat within 10 minutes should be deduplicated cleanly
    const repeat = await errorAlertMod.reportIssueToTelegram(
      {
        source: "server",
        title: "Matches <DB> Outage & Alert",
        message: "NeonDbError: Your account or project has exceeded the quota (postgres://u:p@host/db)",
        path: "/api/matches",
        statusCode: 503,
      },
      mockDeps(t0 + 60 * 1000)
    );
    assert.equal(repeat.sent, false);
    assert.equal(repeat.reason, "deduplicated");
    assert.equal(sentMessages.length, 1);

    // After 10+ minutes, resend and include suppressed Repeat Count
    const afterCooldown = await errorAlertMod.reportIssueToTelegram(
      {
        source: "server",
        title: "Matches <DB> Outage & Alert",
        message: "NeonDbError: Your account or project has exceeded the quota (postgres://u:p@host/db)",
        path: "/api/matches",
        statusCode: 503,
      },
      mockDeps(t0 + 11 * 60 * 1000)
    );
    assert.equal(afterCooldown.sent, true);
    assert.equal(sentMessages.length, 2);
    assert.ok(sentMessages[1].text.includes("Repeat Count"));
    assert.ok(sentMessages[1].text.includes("1"));
  });

  it("resolves Telegram alert config from env vars even without DB access", async () => {
    const prevToken = process.env.TELEGRAM_BOT_TOKEN;
    const prevChan = process.env.TELEGRAM_ERROR_CHANNEL_ID;
    try {
      process.env.TELEGRAM_BOT_TOKEN = "123456:envTestBotToken";
      process.env.TELEGRAM_ERROR_CHANNEL_ID = "-100999888777";
      const cfg = await telegramMod.resolveTelegramAlertConfig();
      assert.equal(cfg.botToken, "123456:envTestBotToken");
      assert.equal(cfg.chatId, "-100999888777");
    } finally {
      if (prevToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = prevToken;
      if (prevChan === undefined) delete process.env.TELEGRAM_ERROR_CHANNEL_ID;
      else process.env.TELEGRAM_ERROR_CHANNEL_ID = prevChan;
    }
  });
});

describe("Neon Egress & Caching Optimizations", () => {
  it("queries league_table_cache only for requested teams and serves repeat calls from 30-min cache", async () => {
    let sqlCalls = 0;
    const mockSql: any = async (strings: TemplateStringsArray, ...vals: any[]) => {
      sqlCalls++;
      const q = strings.join("?");
      assert.ok(q.includes("ANY("), "Expected filtered ANY(...) team query instead of full table scan");
      return [
        { team_key: "arsenal", market_stats: { Home_Win: 75, BTTS_ALL: 55 } },
        { team_key: "chelsea", market_stats: JSON.stringify({ Away_Win: 52, O25_ALL: 61 }) },
      ];
    };

    const matches = [{ homeTeam: "Arsenal", awayTeam: "Chelsea" }];
    const first = await teamStatsCacheMod.getTeamStatsForMatches(mockSql, matches);
    assert.equal(sqlCalls, 1);
    assert.equal(first.get("arsenal")?.Home_Win, 75);
    assert.equal(first.get("chelsea")?.O25_ALL, 61);

    // Repeat call for same teams must hit RAM cache with 0 DB calls
    const second = await teamStatsCacheMod.getTeamStatsForMatches(mockSql, [
      { match: "Arsenal vs Chelsea" },
    ]);
    assert.equal(sqlCalls, 1, "Expected 0 extra DB queries on cache hit");
    assert.equal(second.get("arsenal")?.Home_Win, 75);
  });

  it("projects only scalar/needed fields in sandboxSync instead of selecting full m.raw_data blobs", async () => {
    let queried = "";
    const mockSql: any = async (strings: TemplateStringsArray) => {
      const q = strings.join("?");
      if (q.includes("FROM matches_cache")) queried = q;
      return [];
    };

    await sandboxMod.syncSandboxFromDatabase(mockSql, { limit: 10 });
    assert.ok(queried.includes("FROM matches_cache"));
    const selectPart = queried.split("FROM matches_cache")[0];
    assert.ok(
      !/m\.raw_data(?!\s*->)/i.test(selectPart),
      "sandboxSync must not fetch full m.raw_data blob"
    );
  });

  it("enables Better Auth cookieCache and caches client useMlArchive queries", () => {
    const authSrc = fs.readFileSync(path.join(repoRoot, "apps/web/src/lib/auth.ts"), "utf8");
    assert.ok(/cookieCache:\s*\{\s*enabled:\s*true/.test(authSrc), "Expected auth cookieCache.enabled = true");

    const matchCardSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/components/Dashboard/MatchCard.tsx"),
      "utf8"
    );
    const sandboxTabSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/components/Dashboard/SandboxTab.tsx"),
      "utf8"
    );
    assert.ok(!/staleTime:\s*0\b/.test(sandboxTabSrc), "SandboxTab useMlArchive should not use staleTime: 0");
    assert.ok(!/gcTime:\s*0\b/.test(matchCardSrc), "MatchCard useMlArchive should not use gcTime: 0");
  });

  it("isolates tier cache per user, clears instantly on upgrade/ban, and rejects cross-user leakage", async () => {
    userTierCacheMod.resetAllUserTierCachesForTests();
    let sqlCalls = 0;
    const dbRows: Record<string, any> = {
      userA: {
        id: "userA",
        email: "alice@example.com",
        user_role: "free",
        subscription_status: "free",
        subscription_expires_at: null,
        is_restricted_trial: false,
      },
      userB: {
        id: "userB",
        email: "bob@example.com",
        user_role: "admin",
        subscription_status: "admin",
        subscription_expires_at: null,
        is_restricted_trial: false,
      },
    };

    const mockSql: any = async (_strings: TemplateStringsArray, ...vals: any[]) => {
      sqlCalls++;
      const needle = String(vals[0] || "").toLowerCase();
      for (const rec of Object.values(dbRows)) {
        if (rec.id.toLowerCase() === needle || rec.email.toLowerCase() === needle) {
          return [rec];
        }
      }
      return [];
    };

    // 1. Initial lookup hits DB; repeat lookup hits RAM cache (0 extra SQL)
    const alice1 = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userA" });
    assert.equal(sqlCalls, 1);
    assert.equal(alice1.isPremium, false);
    assert.equal(alice1.tier, "free");

    const aliceCached = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userA" });
    assert.equal(sqlCalls, 1);
    assert.equal(aliceCached.tier, "free");

    // 2. Concurrent admin user stays isolated; Alice must never see Bob's admin role
    const bob1 = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userB" });
    assert.equal(sqlCalls, 2);
    assert.equal(bob1.isAdmin, true);
    const aliceAgain = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userA" });
    assert.equal(sqlCalls, 2);
    assert.equal(aliceAgain.isAdmin, false);
    assert.equal(aliceAgain.isPremium, false);

    // 3. Payment/upgrade happens -> DB updated & cache invalidated by id -> instant VIP access (0ms delay)
    dbRows.userA.user_role = "premium";
    dbRows.userA.subscription_status = "premium";
    dbRows.userA.subscription_expires_at = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
    userTierCacheMod.invalidateUserTierCache({ id: "userA" });

    const aliceUpgraded = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userA" });
    assert.equal(sqlCalls, 3);
    assert.equal(aliceUpgraded.isPremium, true);
    assert.equal(aliceUpgraded.tier, "premium");

    // 4. User banned/downgraded -> invalidated by email alone -> evicts linked id cache immediately too!
    dbRows.userA.user_role = "banned";
    dbRows.userA.subscription_status = "banned";
    userTierCacheMod.invalidateUserTierCache({ email: "alice@example.com" });

    const aliceBanned = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userA" });
    assert.equal(sqlCalls, 4);
    assert.equal(aliceBanned.isBanned, true);
    assert.equal(aliceBanned.isPremium, false);
    assert.equal(aliceBanned.isSilver, false);
    assert.equal(aliceBanned.tier, "free");

    // 5. Bob's cache entry was untouched during Alice's invalidation
    const bobCached = await userTierCacheMod.getUserTierSnapshot(mockSql, { id: "userB" });
    assert.equal(sqlCalls, 4);
    assert.equal(bobCached.isAdmin, true);

    // 6. Export usage cache is isolated per user & cleared by invalidateUserTierCache
    userTierCacheMod.setCachedExportUsage("userA", "2026-11", { basic: 3 });
    userTierCacheMod.setCachedExportUsage("userB", "2026-11", { basic: 99 });
    assert.deepEqual(userTierCacheMod.getCachedExportUsage("userA", "2026-11"), { basic: 3 });
    assert.deepEqual(userTierCacheMod.getCachedExportUsage("userB", "2026-11"), { basic: 99 });
    userTierCacheMod.invalidateUserTierCache({ id: "userA" });
    assert.equal(userTierCacheMod.getCachedExportUsage("userA", "2026-11"), null);
    assert.deepEqual(userTierCacheMod.getCachedExportUsage("userB", "2026-11"), { basic: 99 });
  });

  it("enforces private Cache-Control on tiered endpoints and keeps runtime routes free of DDL", () => {
    const privateRoutes = [
      "apps/web/src/app/api/vip-pick/route.ts",
      "apps/web/src/app/api/vip-pick/daily-generate/route.ts",
      "apps/web/src/app/api/matches/route.ts",
      "apps/web/src/app/api/ml-archive/route.ts",
      "apps/web/src/app/api/archive/route.ts",
      "apps/web/src/app/api/multi-bet-presets/route.ts",
      "apps/web/src/app/api/user/permissions/route.ts",
      "apps/web/src/app/api/stats/insights/route.ts",
      "apps/web/src/app/api/stats/league/[leagueId]/route.ts",
      "apps/web/src/app/api/stats/team/[teamId]/route.ts",
    ];
    for (const rel of privateRoutes) {
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      assert.ok(
        !/["']Cache-Control["']\s*:\s*["']public/i.test(src),
        `Tier-dependent route ${rel} must not emit Cache-Control: public`
      );
    }

    const noDdlRuntimeFiles = [
      "apps/web/src/app/api/matches/route.ts",
      "apps/web/src/app/api/multi-bet-presets/route.ts",
      "apps/web/src/app/api/ai-usage/route.ts",
      "apps/web/src/app/api/booking-code/route.ts",
      "apps/web/src/app/api/portfolio/route.ts",
      "apps/web/src/app/api/push/subscribe/route.ts",
      "apps/web/src/app/api/admin/bot/route.ts",
      "apps/web/src/app/api/preferences/route.ts",
      "apps/web/src/app/api/telegram/connect/route.ts",
      "apps/web/src/app/api/telegram/webhook/route.ts",
      "apps/web/src/lib/sandboxSync.ts",
      "apps/web/src/lib/telegram.ts",
      "apps/web/src/app/api/cron/send-push-alerts/route.ts",
      "apps/web/src/app/api/cron/sync-live-odds/route.ts",
      "apps/web/src/app/api/cron/sync-league-table/route.ts",
      "apps/web/src/app/api/cron/sync-matches/route.ts",
    ];
    for (const rel of noDdlRuntimeFiles) {
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      assert.ok(
        !/CREATE TABLE IF NOT EXISTS|ALTER TABLE/i.test(src),
        `Runtime route/module ${rel} must not contain CREATE TABLE or ALTER TABLE DDL`
      );
    }
  });

  it("caps non-critical Telegram alerts at MAX_ALERTS_PER_HOUR with 1 summary and lets critical alerts bypass", async () => {
    errorAlertMod.resetErrorAlertStateForTests();
    let sendCount = 0;
    const sentTexts: string[] = [];
    const t0 = Date.parse("2026-11-30T12:00:00Z");
    const cap = errorAlertMod.MAX_ALERTS_PER_HOUR;

    const depsFor = (ms: number) => ({
      nowMs: ms,
      getConfig: async () => ({ botToken: "bot-cap-test", chatId: "-100111222" }),
      sendMessage: async (_token: string, _chatId: string, text: string) => {
        sendCount++;
        sentTexts.push(text);
        return { ok: true };
      },
    });

    for (let i = 0; i < cap + 3; i++) {
      const res = await errorAlertMod.reportIssueToTelegram(
        {
          source: "cron",
          severity: "warning",
          title: `Distinct Error #${i}`,
          message: `Failure burst #${i}`,
          path: "/api/cron/sync-matches",
        },
        depsFor(t0 + i * 1000)
      );
      if (i < cap) {
        assert.equal(res.sent, true);
      } else if (i === cap) {
        assert.equal(res.sent, false);
        assert.equal(res.reason, "rate_limited");
        assert.equal(res.capSummarySent, true);
      } else {
        assert.equal(res.sent, false);
        assert.equal(res.reason, "rate_limited");
        assert.equal(res.capSummarySent, undefined);
      }
    }
    // 12 warnings + 1 cap-hit summary message
    assert.equal(sendCount, cap + 1);
    assert.ok(sentTexts[cap].includes("Alert Cap Reached"));

    // A critical database outage MUST bypass the saturated non-critical cap
    const critRes = await errorAlertMod.reportIssueToTelegram(
      {
        source: "server",
        title: "Primary DB Outage",
        message: "NeonDbError: Server error (HTTP status 402): quota exceeded",
        path: "/api/matches",
        statusCode: 503,
      },
      depsFor(t0 + 60_000)
    );
    assert.equal(critRes.sent, true);
    assert.equal(sendCount, cap + 2);
  });

  it("enforces suspended account checks across protected routes and sign-in", async () => {
    const res = userTierCacheMod.createSuspendedResponse();
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("Cache-Control"), "private, no-store");
    const json = await res.json();
    assert.equal(json.code, "ACCOUNT_SUSPENDED");

    const banProtectedRoutes = [
      "apps/web/src/app/api/auth/[...all]/route.ts",
      "apps/web/src/app/api/matches/route.ts",
      "apps/web/src/app/api/vip-pick/route.ts",
      "apps/web/src/app/api/vip-pick/daily-generate/route.ts",
      "apps/web/src/app/api/ml-archive/route.ts",
      "apps/web/src/app/api/archive/route.ts",
      "apps/web/src/app/api/multi-bet-presets/route.ts",
      "apps/web/src/app/api/user/permissions/route.ts",
      "apps/web/src/app/api/user/profile/route.ts",
      "apps/web/src/app/api/payment/paystack-verify/route.ts",
      "apps/web/src/app/api/referrals/claim/route.ts",
      "apps/web/src/app/api/referrals/stats/route.ts",
      "apps/web/src/app/api/user-comparisons/route.ts",
      "apps/web/src/app/api/ai-usage/route.ts",
      "apps/web/src/app/api/ai-recommend-slip/route.ts",
      "apps/web/src/app/api/ai-slip-analysis/route.ts",
      "apps/web/src/app/api/admin/bot/route.ts",
      "apps/web/src/app/api/portfolio/route.ts",
      "apps/web/src/app/api/preferences/route.ts",
      "apps/web/src/app/api/push/subscribe/route.ts",
      "apps/web/src/app/api/telegram/connect/route.ts",
      "apps/web/src/app/api/stats/insights/route.ts",
      "apps/web/src/app/api/stats/league/[leagueId]/route.ts",
      "apps/web/src/app/api/stats/team/[teamId]/route.ts",
      "apps/web/src/app/api/league-table/route.ts",
    ];
    for (const rel of banProtectedRoutes) {
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      assert.ok(src.includes("isBanned"), `Protected route ${rel} must enforce isBanned check`);
    }
  });

  it("tracks cron heartbeats, flags stale crons, and runs idempotent migrations twice cleanly", async () => {
    const queries: string[] = [];
    const mockSql: any = async (strings: TemplateStringsArray) => {
      const q = strings.join("?");
      queries.push(q);
      return [];
    };

    const res1 = await migrationsMod.runAllMigrations(mockSql);
    const res2 = await migrationsMod.runAllMigrations(mockSql);
    assert.deepEqual(res1.applied, res2.applied);
    assert.ok(res1.applied.includes("cron_heartbeats"));
    assert.ok(queries.length > 10);
    for (const q of queries) {
      if (/\bCREATE TABLE\b/i.test(q)) {
        assert.ok(/\bIF NOT EXISTS\b/i.test(q), `Non-idempotent CREATE TABLE: ${q.slice(0, 80)}`);
      }
      if (/\bADD COLUMN\b/i.test(q)) {
        assert.ok(/\bIF NOT EXISTS\b/i.test(q), `Non-idempotent ADD COLUMN: ${q.slice(0, 80)}`);
      }
    }

    const nowMs = Date.parse("2026-11-30T15:00:00Z");
    const mockHeartbeatSql: any = async () => [
      {
        job_name: "sync-matches",
        last_success_at: new Date(nowMs - 20 * 60 * 60 * 1000).toISOString(), // 20h ago (> 14h limit)
        last_status: "ok",
        last_details: "inserted=40",
      },
      {
        job_name: "sync-missed-scores",
        last_success_at: new Date(nowMs - 2 * 60 * 60 * 1000).toISOString(), // 2h ago (healthy)
        last_status: "ok",
        last_details: "updated=5",
      },
      {
        job_name: "sync-live-odds",
        last_success_at: new Date(nowMs - 16 * 60 * 60 * 1000).toISOString(), // 16h ago (> 14h, warning)
        last_status: "ok",
        last_details: "count=100",
      },
    ];

    const hb = await cronHeartbeatMod.checkStaleCronHeartbeats(
      mockHeartbeatSql,
      cronHeartbeatMod.DEFAULT_MONITORED_CRONS,
      nowMs
    );
    assert.equal(hb.available, true);
    assert.deepEqual(
      hb.criticalOverdue.map((c: any) => c.jobName),
      ["sync-matches"]
    );
    assert.deepEqual(
      hb.overdue.map((c: any) => c.jobName).sort(),
      ["sync-live-odds", "sync-matches"]
    );
    assert.deepEqual(
      hb.healthy.map((c: any) => c.jobName),
      ["sync-missed-scores"]
    );
    assert.ok(hb.awaitingFirstRun.some((c: any) => c.jobName === "sync-sandbox"));

    const cronFilesWithHeartbeat = [
      "apps/web/src/app/api/cron/sync-matches/route.ts",
      "apps/web/src/app/api/cron/sync-missed-scores/route.ts",
      "apps/web/src/app/api/cron/sync-live-odds/route.ts",
      "apps/web/src/app/api/cron/sync-league-table/route.ts",
      "apps/web/src/app/api/cron/sync-sandbox/route.ts",
      "apps/web/src/app/api/cron/generate-vip-picks/route.ts",
      "apps/web/src/app/api/cron/send-telegram-alerts/route.ts",
      "apps/web/src/app/api/cron/send-push-alerts/route.ts",
      "apps/web/src/app/api/cron/system-health-check/route.ts",
    ];
    for (const rel of cronFilesWithHeartbeat) {
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      assert.ok(
        src.includes("recordCronHeartbeat"),
        `Cron route ${rel} must record its heartbeat via recordCronHeartbeat`
      );
    }
  });

  it("computes live weekly benchmarks from settled picks without hardcoded fallbacks", async () => {
    const emptyRes = weeklyBenchmarkMod.computeWeeklyBenchmarkFromRows({
      vipSettledRows: [],
      sandboxSettledRows: [],
      upcomingVipRows: [],
      upcomingSlateMatchesCount: 0,
    });
    assert.equal(emptyRes.source, "empty");
    assert.equal(emptyRes.winRate, 0);
    assert.equal(emptyRes.total, 0);
    assert.equal(emptyRes.roiPct, 0);
    assert.equal(emptyRes.peakEdgePct, 0);
    assert.equal(emptyRes.upcomingPicks, 0);
    assert.equal(emptyRes.topModelHit, null);

    const liveRes = weeklyBenchmarkMod.computeWeeklyBenchmarkFromRows({
      vipSettledRows: [
        {
          match: "Arsenal vs Chelsea",
          market: "1X2",
          selection: "Home Win",
          odds: 1.9,
          ft_score: "2:1",
        },
        {
          match: "Inter vs Milan",
          market: "BTTS",
          selection: "Yes",
          odds: 1.7,
          ft_score: "1:1",
        },
        {
          match: "PSG vs Lyon",
          market: "O/U 2.5",
          selection: "Over 2.5",
          odds: 1.8,
          ft_score: "1:0",
        },
      ],
      upcomingVipRows: [
        { odds: 2.1, chance_percent: 65 }, // +36.5% EV
        { odds: 1.5, chance_percent: 72 }, // +8.0% EV
      ],
      upcomingSlateMatchesCount: 11,
    });
    assert.equal(liveRes.source, "vip_picks");
    assert.equal(liveRes.won, 2);
    assert.equal(liveRes.lost, 1);
    assert.equal(liveRes.total, 3);
    assert.equal(liveRes.winRate, 67);
    assert.equal(liveRes.roiPct, 20.0); // (1.9 + 1.7 - 3) / 3 * 100 = 20.0%
    assert.equal(liveRes.peakEdgePct, 36.5);
    assert.equal(liveRes.upcomingPicks, 2);
    assert.equal(liveRes.topModelHit?.match, "Arsenal vs Chelsea");

    // Verify 30-minute RAM cache for getWeeklyBenchmark & getStatsCoverageCounts
    weeklyBenchmarkMod.resetWeeklyBenchmarkCacheForTests();
    let sqlCalls = 0;
    const mockSql: any = async (strings: TemplateStringsArray) => {
      sqlCalls++;
      const q = strings.join("?");
      if (q.includes("FROM league_table_cache")) {
        return [{ countries: 24, leagues: 92, teams: 1512 }];
      }
      if (q.includes("COUNT(*)::int AS cnt")) {
        return [{ cnt: 9 }];
      }
      return [];
    };

    const b1 = await weeklyBenchmarkMod.getWeeklyBenchmark(mockSql);
    const firstCalls = sqlCalls;
    assert.ok(firstCalls >= 3);
    assert.equal(b1.upcomingSlateMatches, 9);
    const b2 = await weeklyBenchmarkMod.getWeeklyBenchmark(mockSql);
    assert.equal(sqlCalls, firstCalls, "Expected cached weekly benchmark hit with 0 extra DB calls");
    assert.equal(b2.upcomingSlateMatches, 9);

    const c1 = await weeklyBenchmarkMod.getStatsCoverageCounts(mockSql);
    const afterCov = sqlCalls;
    assert.equal(c1.leagues, 92);
    assert.equal(c1.teams, 1512);
    const c2 = await weeklyBenchmarkMod.getStatsCoverageCounts(mockSql);
    assert.equal(sqlCalls, afterCov, "Expected cached coverage counts hit with 0 extra DB calls");
    assert.equal(c2.leagues, 92);

    // Ensure hardcoded metrics remain completely eradicated from UI & API files
    const weeklyReportSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/components/Dashboard/WeeklyPerformanceReport.tsx"),
      "utf8"
    );
    assert.ok(!weeklyReportSrc.includes("28 Matches Evaluated"));
    assert.ok(!weeklyReportSrc.includes("+21.4% ROI"));
    assert.ok(!weeklyReportSrc.includes("16 Picks Ready"));
    assert.ok(!/\b82\b/.test(weeklyReportSrc));
    assert.ok(weeklyReportSrc.includes("/api/weekly-benchmark"));

    const weeklyEmailSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/components/emails/WeeklySummaryEmail.tsx"),
      "utf8"
    );
    assert.ok(!weeklyEmailSrc.includes("+21.4% ROI"));
    assert.ok(!weeklyEmailSrc.includes("16 Picks"));
    assert.ok(!/\b82\b/.test(weeklyEmailSrc));

    const multiBetSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/api/multi-bet-presets/route.ts"),
      "utf8"
    );
    assert.ok(!multiBetSrc.includes("seedRealisticHistoryIfSparse"));
    assert.ok(!multiBetSrc.includes(": 142;"));
    assert.ok(!multiBetSrc.includes(": 85;"));

    const statsPageSrc = fs.readFileSync(path.join(repoRoot, "apps/web/src/app/stats/page.tsx"), "utf8");
    const insightsPageSrc = fs.readFileSync(
      path.join(repoRoot, "apps/web/src/app/stats/insights/page.tsx"),
      "utf8"
    );
    assert.ok(!statsPageSrc.includes("86+"));
    assert.ok(!statsPageSrc.includes("1,400+"));
    assert.ok(!insightsPageSrc.includes("86+"));
  });
});
