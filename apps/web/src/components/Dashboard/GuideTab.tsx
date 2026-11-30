// @ts-nocheck
"use client";

import React from "react";
import {
  BookOpen,
  Info,
  AlertTriangle,
  Zap,
  Terminal,
  ShieldCheck,
} from "lucide-react";

const cn = (...classes) => classes.filter(Boolean).join(" ");

/* === UPGRADED UI COMPONENTS === */

function Badge({ children, tone = "gray", darkMode = false }) {
  const tones = {
    blue: darkMode
      ? "bg-blue-500/10 text-blue-400 border-blue-500/20"
      : "bg-blue-50 text-blue-700 border-blue-200",
    violet: darkMode
      ? "bg-violet-500/10 text-violet-400 border-violet-500/20"
      : "bg-violet-50 text-violet-700 border-violet-200",
    emerald: darkMode
      ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
      : "bg-emerald-50 text-emerald-700 border-emerald-200",
    amber: darkMode
      ? "bg-amber-500/10 text-amber-400 border-amber-500/20"
      : "bg-amber-50 text-amber-700 border-amber-200",
    rose: darkMode
      ? "bg-rose-500/10 text-rose-400 border-rose-500/20"
      : "bg-rose-50 text-rose-700 border-rose-200",
    gray: darkMode
      ? "bg-white/5 text-gray-300 border-white/10"
      : "bg-gray-100 text-gray-700 border-gray-200",
  };

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-lg border px-2.5 py-1 text-[10px] font-black uppercase tracking-widest shadow-sm",
        tones[tone] || tones.gray
      )}
    >
      {children}
    </span>
  );
}

function SectionTitle({ children, darkMode = false, icon: Icon }) {
  return (
    <div
      className={cn(
        "mt-12 mb-6 pb-3 border-b flex items-center gap-3",
        darkMode ? "border-white/10" : "border-gray-200"
      )}
    >
      {Icon && (
        <div
          className={cn(
            "p-2 rounded-xl",
            darkMode ? "bg-white/5 text-blue-400" : "bg-gray-100 text-blue-600"
          )}
        >
          <Icon size={18} />
        </div>
      )}
      <h2
        className={cn(
          "text-xl sm:text-2xl font-black tracking-tight",
          darkMode ? "text-white" : "text-gray-900"
        )}
      >
        {children}
      </h2>
    </div>
  );
}

function Card({ children, darkMode = false, className = "" }) {
  return (
    <div
      className={cn(
        "rounded-[24px] border p-6 sm:p-8 transition-all duration-300",
        darkMode
          ? "bg-white/[0.02] border-white/5 hover:bg-white/[0.04] hover:border-white/10 shadow-lg"
          : "bg-white border-gray-200 hover:shadow-xl shadow-sm",
        className
      )}
    >
      {children}
    </div>
  );
}

function NoteBox({ children, darkMode = false, tone = "amber" }) {
  const config = {
    amber: {
      style: darkMode
        ? "bg-amber-500/10 border-amber-500/30 text-amber-200"
        : "bg-amber-50 border-amber-300 text-amber-800",
      icon: (
        <AlertTriangle
          size={18}
          className={darkMode ? "text-amber-400" : "text-amber-600"}
        />
      ),
    },
    emerald: {
      style: darkMode
        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
        : "bg-emerald-50 border-emerald-300 text-emerald-800",
      icon: (
        <ShieldCheck
          size={18}
          className={darkMode ? "text-emerald-400" : "text-emerald-600"}
        />
      ),
    },
    rose: {
      style: darkMode
        ? "bg-rose-500/10 border-rose-500/30 text-rose-200"
        : "bg-rose-50 border-rose-300 text-rose-800",
      icon: (
        <Zap
          size={18}
          className={darkMode ? "text-rose-400" : "text-rose-600"}
        />
      ),
    },
    blue: {
      style: darkMode
        ? "bg-blue-500/10 border-blue-500/30 text-blue-200"
        : "bg-blue-50 border-blue-300 text-blue-800",
      icon: (
        <Info
          size={18}
          className={darkMode ? "text-blue-400" : "text-blue-600"}
        />
      ),
    },
  };

  const activeConfig = config[tone] || config.amber;

  return (
    <div
      className={cn(
        "mt-6 rounded-2xl border-l-4 p-5 flex items-start gap-4",
        activeConfig.style
      )}
    >
      <div className="shrink-0 mt-0.5">{activeConfig.icon}</div>
      <div className="text-sm font-medium leading-relaxed">{children}</div>
    </div>
  );
}

function BulletList({ items, darkMode = false }) {
  return (
    <ul
      className={cn(
        "space-y-2.5 text-sm",
        darkMode ? "text-gray-300" : "text-gray-600"
      )}
    >
      {items.map((item, index) => (
        <li key={index} className="flex items-start gap-3">
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full mt-2 shrink-0",
              darkMode ? "bg-blue-500" : "bg-blue-500"
            )}
          />
          <span className="leading-relaxed">{item}</span>
        </li>
      ))}
    </ul>
  );
}

function Paragraph({ children, darkMode = false, className = "" }) {
  return (
    <p
      className={cn(
        "text-sm leading-relaxed mb-4",
        darkMode ? "text-gray-300" : "text-gray-600",
        className
      )}
    >
      {children}
    </p>
  );
}

function DataTable({ headers = [], rows = [], darkMode = false }) {
  return (
    <div
      className={cn(
        "overflow-x-auto rounded-[20px] border mt-4",
        darkMode
          ? "border-white/10 bg-black/20"
          : "border-gray-200 bg-white shadow-sm"
      )}
    >
      <table className="w-full border-collapse text-left">
        <thead>
          <tr
            className={
              darkMode
                ? "bg-white/5 border-b border-white/10"
                : "bg-gray-50 border-b border-gray-200"
            }
          >
            {headers.map((header, index) => (
              <th
                key={index}
                className={cn(
                  "p-4 text-[10px] font-black uppercase tracking-widest whitespace-nowrap",
                  darkMode ? "text-gray-400" : "text-gray-500"
                )}
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody
          className={cn(
            "divide-y",
            darkMode ? "divide-white/5" : "divide-gray-100"
          )}
        >
          {rows.map((row, rowIndex) => (
            <tr
              key={rowIndex}
              className={cn(
                "transition-colors",
                darkMode ? "hover:bg-white/[0.02]" : "hover:bg-gray-50"
              )}
            >
              {row.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className={cn(
                    "p-4 text-sm font-medium align-top",
                    darkMode ? "text-gray-300" : "text-gray-700",
                    cellIndex === 0 &&
                      "font-bold text-blue-500 dark:text-blue-400"
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Formula({ children, darkMode = false }) {
  return (
    <code
      className={cn(
        "inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-mono font-bold tracking-tight border",
        darkMode
          ? "bg-black/50 border-white/10 text-emerald-400"
          : "bg-gray-100 border-gray-200 text-emerald-600"
      )}
    >
      <Terminal size={14} className="opacity-50" /> {children}
    </code>
  );
}

/* === CONTENT ARRAYS === */

const ACCESS_ROWS = [
  [
    <span key="plan">Guest</span>,
    "Explore limited parts of the app, browse Stats Hub, view public match data, and inspect Free+ surfaces.",
    "No Home tab, no Team Compare workspace, no Silver+ compare depth, no Premium Intelligence, no Multi-Bet Jackpots/Ledger, no Auto Pick, no Sandbox.",
  ],
  [
    <span key="plan">Free / Standard</span>,
    "Core Exploration, Stats Hub browsing, basic match card view, and Overview/Stats inside the Comparison Modal.",
    "No Team Compare workspace, no Silver+ Recent/H2H depth, no Silver+ 2x–3x Multi-Bets, no Premium Intelligence, no Auto Pick, no Sandbox.",
  ],
  [
    <span key="plan">Silver</span>,
    "Home tab, advanced filters & analytics, Team Compare workspace (Matchup Lab, Edge Dashboard, League Context, DNA, Matrix), Recent + H2H tabs, Predicted Score, Market Edge Hub, and 2x / 3x / Top 5–15 Statistical Multi-Bet Slips.",
    "No 5x / 10x / Progressive Jackpot Accumulators, no Audited Settlement Ledger, no VIP Pick, no Performance Tracker, no Past Results Archive, no Sandbox, no Auto Pick, no AI Insight.",
  ],
  [
    <span key="plan">Premium</span>,
    "Everything in Silver plus VIP Picks, 5x / 10x & 1,000x+–5,000x+ Multi-Bet Jackpots, Audited Settlement Ledger, Performance Tracker, Past Results Archive, Backtesting Sandbox, Auto Pick, Match AI Insight, and 1-Click Telegram Bot Alerts.",
    "Only Admin tools (FutureBet Admin Bot, AI Slip Recommend & Risk Analysis drawer, and manual slip settlement/trimming) remain Admin-exclusive.",
  ],
  [
    <span key="plan">Admin</span>,
    "Full Premium suite plus the gemini-3.5-flash-lite FutureBet Admin Bot (with live stats access & 1-click BetSlip add), gemini-4-hydrogen AI Recommend & Risk Analysis tools, and Multi-Bet ledger overrides.",
    "No normal user restrictions apply.",
  ],
];

const COMPARISON_MODAL_ROWS = [
  [
    "Overview",
    "League table rank below team names, form snapshot, Tale of the Tape bars, and structural summary.",
    "Free+",
  ],
  ["Stats", "Side-by-side statistical comparison between teams.", "Free+"],
  ["Recent", "Last matches, goal tempo, and recent momentum context.", "Silver+"],
  [
    "H2H",
    "Recent meetings between both teams with pattern summaries.",
    "Silver+",
  ],
  [
    "Intelligence",
    "Premium AI-style breakdown with Monte Carlo simulation, Outlier Edge tags, fair odds, and risk management.",
    "Premium+",
  ],
];

const COMPARE_ACCESS_ROWS = [
  ["Team Compare workspace entry", "No", "Yes", "Yes", "Yes"],
  ["Team Compare guide panel", "No", "Yes", "Yes", "Yes"],
  ["Selection panels (country → league → team)", "No", "Yes", "Yes", "Yes"],
  ["Team profile cards & score bars", "No", "Yes", "Yes", "Yes"],
  ["AI Matchup Verdict", "No", "Yes", "Yes", "Yes"],
  ["Market intelligence", "No", "Yes", "Yes", "Yes"],
  ["Premium edge dashboard", "No", "Yes", "Yes", "Yes"],
  ["League context windows", "No", "Yes", "Yes", "Yes"],
  ["Recommendation DNA", "No", "Yes", "Yes", "Yes"],
  ["Explainable AI matchup notes", "No", "Yes", "Yes", "Yes"],
  ["Deep Comparison Matrix", "No", "Yes", "Yes", "Yes"],
  ["AI Match Summary", "No", "Yes", "Yes", "Yes"],
  ["Comparison Modal Overview (with table rank)", "Yes", "Yes", "Yes", "Yes"],
  ["Comparison Modal Stats", "Yes", "Yes", "Yes", "Yes"],
  ["Comparison Modal Recent", "No", "Yes", "Yes", "Yes"],
  ["Comparison Modal H2H", "No", "Yes", "Yes", "Yes"],
  ["Comparison Modal Intelligence", "No", "No", "Yes", "Yes"],
];

const MULTI_BET_STAKE_ROWS = [
  ["Under 15x (e.g. 2x, 3x, 5x, 10x Slips)", "₦1,000", "Standard bankroll allocation for higher hit-rate short slips."],
  ["15x – 99.99x", "₦500", "Mid-range multi-leg accumulators."],
  ["100x – 999.99x", "₦300", "High-odds accumulators balancing variance and payout."],
  ["1,000x – 4,999.99x (Weekend / 7-Day / 15-Day)", "₦200", "Progressive multi-day jackpot builders."],
  ["5,000x+ (Ultra Marathon)", "₦100", "Micro-stake lottery sizing for extreme longshot returns."],
];

const HOME_AUTOPICK_ROWS = [
  ["Home / Dashboard tab", "No", "Yes", "Yes", "Yes"],
  ["Multi-Bets (2x, 3x & Top 5–15 Quant)", "No", "Yes", "Yes", "Yes"],
  ["Multi-Bets (5x, 10x, Jackpots & Ledger)", "No", "No", "Yes", "Yes"],
  ["Auto Pick", "No", "No", "Yes", "Yes"],
  ["AI Insight in Match Cards", "No", "No", "Yes", "Yes"],
  ["Algorithmic Sandbox & Past Results", "No", "No", "Yes", "Yes"],
  ["FutureBet Admin Bot & AI Slip Drawer", "No", "No", "No", "Yes"],
];

export default function GuideTab({ darkMode = false }) {
  return (
    <div className="space-y-8 max-w-5xl mx-auto pb-12">
      {/* === HERO SECTION === */}
      <section
        className={cn(
          "relative overflow-hidden rounded-[32px] border p-8 sm:p-12 transition-all",
          darkMode
            ? "bg-gradient-to-br from-blue-900/20 via-black to-emerald-900/10 border-white/10 shadow-2xl"
            : "bg-gradient-to-br from-blue-50 via-white to-emerald-50 border-gray-200 shadow-xl"
        )}
      >
        <div
          className={cn(
            "absolute top-0 right-0 w-96 h-96 rounded-full blur-[100px] pointer-events-none",
            darkMode ? "bg-blue-500/10" : "bg-blue-400/20"
          )}
        />

        <div className="relative z-10">
          <div className="flex flex-wrap gap-2 mb-6">
            <Badge darkMode={darkMode} tone="blue">
              FutureBet Command Center
            </Badge>
            <Badge darkMode={darkMode} tone="violet">
              App Manual
            </Badge>
            <Badge darkMode={darkMode} tone="emerald">
              Premium Workflow
            </Badge>
          </div>

          <h1
            className={cn(
              "text-3xl sm:text-5xl font-black tracking-tight mb-4",
              darkMode ? "text-white" : "text-gray-900"
            )}
          >
            Platform Documentation
          </h1>

          <Paragraph
            darkMode={darkMode}
            className="text-base sm:text-lg max-w-2xl opacity-80"
          >
            This manual explains how the FutureBet app works, what each major
            section does, what important betting terms mean, how the model
            presents information, and what each access level can unlock.
          </Paragraph>

          <NoteBox darkMode={darkMode} tone="amber">
            This manual reflects all current FutureBet systems and recent
            upgrades: <strong>Statistical Outlier & Multi-Signal Consensus Engine</strong>{" "}
            (7x7 Poisson xG, form scorelines, table ranks, H2H & trap detection),{" "}
            <strong>Odds-Tiered Multi-Bet Staking</strong> (₦1,000 down to ₦100 for 5,000x+),{" "}
            <strong>Automatic 48-Hour Postponed Settlement</strong> (1.00x void after 48h without official outcome),{" "}
            <strong>DB-First Score Settlement</strong> across Match Cards, Past Results, Sandbox, and Multi-Bets,{" "}
            <strong>gemini-4-hydrogen</strong> slip intelligence, and the Admin-exclusive{" "}
            <strong>gemini-3.5-flash-lite FutureBet Bot</strong> with per-match BetSlip add buttons.
          </NoteBox>
        </div>
      </section>

      {/* 1 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          1. App Overview
        </SectionTitle>
        <Card darkMode={darkMode}>
          <Paragraph darkMode={darkMode}>
            FutureBet is a match-discovery and betting workflow platform
            designed to help users:
          </Paragraph>
          <BulletList
            darkMode={darkMode}
            items={[
              "Discover matches more efficiently.",
              "Compare teams using statistical and contextual signals.",
              "Build and manage a betslip.",
              "Review VIP or curated picks.",
              "Track performance over time.",
              "Use premium intelligence and AI-style explanations for stronger decision support.",
            ]}
          />
        </Card>
      </section>

      {/* 2 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={ShieldCheck}>
          2. Access Levels and What They Can Use
        </SectionTitle>
        <DataTable
          darkMode={darkMode}
          headers={["Plan", "Main Access", "Restrictions"]}
          rows={ACCESS_ROWS}
        />
      </section>

      {/* 3 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Terminal}>
          3. Main Navigation Tabs
        </SectionTitle>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Home / Dashboard
            </h3>
            <Paragraph darkMode={darkMode}>
              This is the executive command center of the app. It presents
              premium-style match workflows, top opportunities, shortcuts, and
              faster actions.
            </Paragraph>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-widest mt-4 p-3 rounded-xl",
                darkMode ? "bg-white/5" : "bg-gray-50"
              )}
            >
              <span className="text-blue-500">Access:</span> Silver, Premium,
              Admin
            </div>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Explore Matches
            </h3>
            <Paragraph darkMode={darkMode}>
              This is the main discovery workspace. Users can search matches,
              apply filters, sort data, and narrow results using thresholds and
              filter panels.
            </Paragraph>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Compare
            </h3>
            <Paragraph darkMode={darkMode}>
              Compare teams and review matchup logic, structure, form, table
              strength, and AI-style verdicts.
            </Paragraph>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-widest mt-4 p-3 rounded-xl",
                darkMode ? "bg-white/5" : "bg-gray-50"
              )}
            >
              <span className="text-blue-500">Access:</span> Silver+
            </div>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Betslip
            </h3>
            <Paragraph darkMode={darkMode}>
              Build and manage selected picks. Users can add markets, track
              odds, and save ticket-related workflows.
            </Paragraph>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              VIP Picks
            </h3>
            <Paragraph darkMode={darkMode}>
              A premium stream of curated or filtered high-signal picks with
              stronger market focus and ranking logic.
            </Paragraph>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Performance Tracker
            </h3>
            <Paragraph darkMode={darkMode}>
              Monitor tickets, Won / Lost / Pending / Postponed outcomes, tiered
              stakes, returns, ROI, wallet balance, and market intelligence.
            </Paragraph>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-widest mt-4 p-3 rounded-xl",
                darkMode ? "bg-white/5" : "bg-gray-50"
              )}
            >
              <span className="text-blue-500">Access:</span> Premium, Admin
            </div>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Multi-Bets Hub
            </h3>
            <Paragraph darkMode={darkMode}>
              Daily, weekend, and multi-day progressive accumulators (2x–10x,
              Odds-Free Top 5–15 Picks, and 1,000x+–5,000x+ Jackpots) with
              tiered Naira stakes and an audited settlement ledger.
            </Paragraph>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-widest mt-4 p-3 rounded-xl",
                darkMode ? "bg-white/5" : "bg-gray-50"
              )}
            >
              <span className="text-blue-500">Access:</span> Silver+ (2x–3x & Top 15) • Premium+ (Full & Ledger)
            </div>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Algorithmic Sandbox & Past Results
            </h3>
            <Paragraph darkMode={darkMode}>
              Backtest Chance, Rating, and Market filters directly against
              database-hydrated outcomes in Sandbox, or inspect settled scores
              in Past Results (/archive).
            </Paragraph>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-widest mt-4 p-3 rounded-xl",
                darkMode ? "bg-white/5" : "bg-gray-50"
              )}
            >
              <span className="text-blue-500">Access:</span> Premium, Admin
            </div>
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Stats Hub & Admin Intelligence Bot
            </h3>
            <Paragraph darkMode={darkMode}>
              Global Statistics Portal (/stats) for countries, leagues, and
              teams, plus the Admin-only FutureBet Bot (gemini-3.5-flash-lite)
              with live stats search and per-match BetSlip add buttons.
            </Paragraph>
            <div
              className={cn(
                "text-xs font-bold uppercase tracking-widest mt-4 p-3 rounded-xl",
                darkMode ? "bg-white/5" : "bg-gray-50"
              )}
            >
              <span className="text-blue-500">Access:</span> Public (Stats Hub) • Admin (Intelligence Bot)
            </div>
          </Card>
        </div>
      </section>

      {/* 4 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          4. Dashboard / Home Tab Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-8">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              What the Home tab is for
            </h3>
            <Paragraph darkMode={darkMode}>
              The Home tab is the premium summary space that surfaces:
            </Paragraph>
            <BulletList
              darkMode={darkMode}
              items={[
                "Best match opportunities",
                "Quick preset workflows",
                "Shortcut actions into Explore, Compare, and Betslip",
                "Top-level premium stats and workflow summaries",
              ]}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              What users see there
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">Current Workspace</strong> —
                  the active tab or work area the user is viewing.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">Access Tier</strong> — user
                  plan status such as Guest, Standard, Silver, Premium, or
                  Admin.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Betslip Summary</strong> —
                  current number of selected matches against allowed limit.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Account Summary</strong> —
                  current account plan.
                </span>,
              ]}
            />
          </div>

          <NoteBox darkMode={darkMode} tone="emerald">
            <strong>Silver users:</strong> can now access the Home / Dashboard
            tab.
          </NoteBox>
        </Card>
      </section>

      {/* 5 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          5. Explore Matches Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-8">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              Explore is the match-discovery workspace where users search,
              filter, sort, and narrow match opportunities.
            </Paragraph>
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Main controls
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">Search</strong> — find
                  matches, leagues, markets, or labels quickly.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">Date filter</strong> — limit
                  matches to a selected date or range.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">League filter</strong> —
                  show only selected competitions.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Market filter</strong> —
                  show only prediction types such as 1X2, BTTS, Over/Under.
                </span>,
                <span key="5">
                  <strong className="text-blue-500">Sort</strong> — reorder the
                  result list by date, league, or selected metric.
                </span>,
                <span key="6">
                  <strong className="text-blue-500">Chance threshold</strong> —
                  minimum probability needed before a match is shown.
                </span>,
                <span key="7">
                  <strong className="text-blue-500">Rating threshold</strong> —
                  minimum internal quality score needed before a match is shown.
                </span>,
              ]}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Important definitions
            </h3>
            <Paragraph darkMode={darkMode}>
              <strong>Chance threshold:</strong> filters out matches below the
              selected model probability.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Rating threshold:</strong> filters out matches below the
              selected model quality score.
            </Paragraph>
          </div>

          <NoteBox darkMode={darkMode} tone="amber">
            Best workflow: narrow by <strong>Date</strong>,{" "}
            <strong>Leagues</strong>, and <strong>Markets</strong> first, then
            raise thresholds to make the list more selective.
          </NoteBox>
        </Card>
      </section>

      {/* 6 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          6. Match Card Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-8">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              What a Match Card shows
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">Primary pick</strong> — the
                  main suggested selection for the match.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">Market Context</strong> —
                  dynamic display of odds and exact Value Edge (+EV)
                  calculations for the primary market (e.g. 1X2, BTTS,
                  Over/Under).
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Chance</strong> —
                  probability for the active pick.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Rating</strong> — internal
                  score measuring quality and confidence.
                </span>,
                <span key="5">
                  <strong className="text-blue-500">Band</strong> — rating tier
                  such as Low, Medium, or High.
                </span>,
                <span key="6">
                  <strong className="text-blue-500">VIP score</strong> — a
                  composite score used to summarize the match opportunity.
                </span>,
                <span key="7">
                  <strong className="text-blue-500">Value tag</strong> — label
                  such as Edge, Solid, or Value based on VIP score.
                </span>,
                <span key="8">
                  <strong className="text-blue-500">Predicted score</strong> —
                  model scoreline projection.
                </span>,
                <span key="9">
                  <strong className="text-blue-500">Strength</strong> — pick
                  classification such as Strong, Good, or Risky.
                </span>,
                <span key="10">
                  <strong className="text-blue-500">Outlier Edge & Trap Guards</strong> —
                  automatically boosts matchups with multi-factor statistical
                  outliers (table disparity, PPG dominance, recent scoring
                  surges, clean-sheet locks) while flagging high-tempo Under
                  traps and coinflip favorites.
                </span>,
                <span key="11">
                  <strong className="text-blue-500">Official DB Settlement & 48h Postponed Status</strong> —
                  final scores hydrate directly from the Postgres missing-scores
                  pipeline. Matches past kickoff show <strong>Won</strong>,{" "}
                  <strong>Lost</strong>, or <strong>Locked</strong>, and
                  automatically transition to <strong>Postponed</strong> if no
                  official score is available 48 hours after scheduled kickoff.
                </span>,
                <span key="12">
                  <strong className="text-blue-500">Compare Stats</strong> —
                  opens team comparison analysis.
                </span>,
                <span key="13">
                  <strong className="text-blue-500">Match Details</strong> —
                  hidden section revealing expanded goal probability ladders
                  (O/U 1.5, 2.5, 3.5), comprehensive Market Edge Hub, and deep
                  AI logic.
                </span>,
              ]}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              How some match-card values are calculated
            </h3>
            <Paragraph darkMode={darkMode}>
              <strong>VIP score:</strong> usually displayed as a weighted blend
              of chance and rating. In your current logic, one common formula
              used is:
            </Paragraph>
            <div className="mb-4">
              <Formula darkMode={darkMode}>
                VIP Score = Chance × 0.6 + Rating × 0.4
              </Formula>
            </div>

            <Paragraph darkMode={darkMode}>
              <strong>Value Tag:</strong>
            </Paragraph>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong>80+</strong> = Value
                </span>,
                <span key="2">
                  <strong>70+</strong> = Solid
                </span>,
                "Below that = Edge",
              ]}
            />

            <Paragraph darkMode={darkMode} className="mt-6">
              <strong>Value Edge:</strong> compares model probability to market
              implied probability.
            </Paragraph>
            <div className="mb-4">
              <Formula darkMode={darkMode}>
                Value Edge = (model prob / 100 − 1 / odds) × 100
              </Formula>
            </div>

            <Paragraph darkMode={darkMode} className="mt-6">
              <strong>Double Chance Odds:</strong> derived mathematically by
              removing margin from the 1X2 market odds and applying a standard
              5% vig.
            </Paragraph>
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Predicted score access
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Guest / Free: hidden",
                "Silver: visible",
                "Premium: visible",
                "Admin: visible",
              ]}
            />

            <h3
              className={cn(
                "text-lg font-black mb-3 mt-6",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Market Edge Hub access
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Guest / Free: basic odds locked, +EV visualizer hidden",
                "Silver: visible",
                "Premium: visible",
                "Admin: visible",
              ]}
            />

            <h3
              className={cn(
                "text-lg font-black mb-3 mt-6",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              AI Insight access
            </h3>
            <BulletList
              darkMode={darkMode}
              items={["Silver: locked", "Premium: unlocked", "Admin: unlocked"]}
            />
          </div>
        </Card>
      </section>

      {/* 7 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          7. Team Comparison Modal Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              The Team Comparison Modal is the match-specific comparison window
              opened from a match card. Below both team names, the modal
              displays live <strong>League Table Positions</strong> ahead of
              recent form for instant standing context alongside tale-of-the-tape
              power bars and tab-based analytics.
            </Paragraph>
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Tabs inside the modal
            </h3>
            <DataTable
              darkMode={darkMode}
              headers={["Tab", "Meaning", "Access"]}
              rows={COMPARISON_MODAL_ROWS}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Important comparison concepts
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">PPG:</strong> Points Per
                  Game.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">BTTS %:</strong> Both Teams
                  To Score probability pattern.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Over 2.5 %:</strong>{" "}
                  likelihood of 3 or more total goals.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Clean Sheet %:</strong> how
                  often a team does not concede.
                </span>,
                <span key="5">
                  <strong className="text-blue-500">Failed To Score %:</strong>{" "}
                  how often a team does not score.
                </span>,
              ]}
            />
          </div>
        </Card>
      </section>

      {/* 8 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          8. Team Compare Workspace Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-8">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              Team Compare is the app’s cross-league comparison lab. It lets a
              user pick any two teams and compare them through normalized table
              strength, form, scoring environment, market support, scoreline
              clarity, and explainable AI outputs.
            </Paragraph>
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Access level
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Free: no access",
                "Silver: full access",
                "Premium: full access",
                "Admin: full access",
              ]}
            />
            <NoteBox darkMode={darkMode} tone="blue">
              Team Compare itself is now a <strong>Silver+</strong> feature. If
              access is denied, the workspace shows an upgrade prompt.
            </NoteBox>
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Selection workflow
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">
                    Team A and Team B panels
                  </strong>{" "}
                  — each side uses cascading Country → League → Team selectors.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">
                    Smart reset behavior
                  </strong>{" "}
                  — changing country resets league and team; changing league
                  resets team.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Clear button</strong> — each
                  panel can clear current selection without affecting the other
                  side.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Live preview</strong> —
                  chosen team, country, and league shown inside selection card.
                </span>,
              ]}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Core Team Compare metrics
            </h3>
            <Paragraph darkMode={darkMode}>
              <strong>Attack Score:</strong> blended from goals scored, model
              goals-for, prediction chance, rating, over-goals support, xG
              environment, failed-to-score resistance, and win support.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Defense Score:</strong> blended from goals conceded, model
              goals-against, clean sheets, BTTS suppression, concession control,
              and defensive stability.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Control Score:</strong> built from points per game, win
              rate, recent form quality, form-points average, and team win model
              support.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Momentum Score:</strong> recent-form quality score that
              leans more heavily on current form, form-points average, chance,
              rating, and win support.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Market Trust Score:</strong> how strongly market-backed
              win probability, chance, rating, 1X2 alignment, and scoreline
              confidence agree with a side.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Stability Score:</strong> measures structural resistance
              to chaotic matches using defense, control, clean sheets,
              failed-to-score resistance, loss avoidance, and BTTS control.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Scoreline Clarity:</strong> rates how clearly the model
              points toward a narrow correct-score corridor.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Overall Model Score:</strong> weighted blend of attack,
              defense, control, momentum, market trust, and stability.
            </Paragraph>
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              AI Matchup Verdict meanings
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">Stronger Side</strong> — the
                  team with the better normalized composite profile.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">Confidence</strong> — how
                  strong the edge looks after combining metrics.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Goals Lean</strong> — main
                  total-goals angle (Over/Under).
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Scoreline Zone</strong> —
                  most natural result corridor.
                </span>,
                <span key="5">
                  <strong className="text-blue-500">Clean-Sheet Lean</strong> —
                  win-to-nil / shutout threat.
                </span>,
                <span key="6">
                  <strong className="text-blue-500">Safer Angle</strong> —
                  lower-variance market interpretation.
                </span>,
                <span key="7">
                  <strong className="text-blue-500">Aggressive Angle</strong> —
                  higher-upside, higher-variance version of the read.
                </span>,
              ]}
            />
          </div>

          <NoteBox darkMode={darkMode} tone="amber">
            If the verdict says <strong>Too close to call</strong>, direct 1X2
            bets deserve extra caution. In those spots, wider cover markets such
            as Draw No Bet, Double Chance, Under 3.5, or BTTS/Over 1.5 style
            cover are usually safer.
          </NoteBox>
        </Card>
      </section>

      {/* 9 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          9. Premium Intelligence Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              Premium Intelligence is the deepest match explanation layer in the
              app. It combines structured stats, recent form, H2H, Poisson-style
              goal logic, simulation, and narrative explanation.
            </Paragraph>
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Access
            </h3>
            <BulletList
              darkMode={darkMode}
              items={["Silver: locked", "Premium: unlocked", "Admin: unlocked"]}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Calculations
            </h3>
            <div className="mb-4">
              <Formula darkMode={darkMode}>Fair Odds = 1 / probability</Formula>
            </div>
            <Paragraph darkMode={darkMode}>
              <strong>Suggested max stake:</strong> Uses a conservative capped
              Kelly-style logic based on probability strength and confidence.
            </Paragraph>
            <Paragraph darkMode={darkMode}>
              <strong>Monte Carlo simulation:</strong> Repeated scoreline
              sampling is used to estimate likely outcomes.
            </Paragraph>
          </div>
        </Card>
      </section>

      {/* 10 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Zap}>
          10. Auto Pick Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              Auto Pick builds a suggested betslip automatically from selected
              filters.
            </Paragraph>
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Access
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Silver: no access",
                "Premium: full access",
                "Admin: full access",
              ]}
            />
            <NoteBox darkMode={darkMode} tone="rose">
              <strong>Important:</strong> Silver users may access the Home tab,
              but <strong>Auto Pick remains Premium/Admin only</strong>.
            </NoteBox>
          </div>
        </Card>
      </section>

      {/* 11 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          11. Betslip Manual
        </SectionTitle>
        <Card darkMode={darkMode}>
          <h3
            className={cn(
              "text-lg font-black mb-3",
              darkMode ? "text-white" : "text-gray-900"
            )}
          >
            Purpose
          </h3>
          <Paragraph darkMode={darkMode}>
            The Betslip is where users collect selected matches, review combined
            odds, run system combinations or simulations, and track tickets.
          </Paragraph>
          <BulletList
            darkMode={darkMode}
            items={[
              "Add a match from cards, Home tab, Multi-Bets, VIP, Admin Bot suggestions, or shared tickets",
              "Select a market and option or switch lines directly inside the slip",
              "Use System Bets, AI Staking, and Monte Carlo Auditor tools before locking selections",
              "Admin AI Drawer tools powered by gemini-4-hydrogen: AI Recommend Slip builds optimized picks with normalized markets, and AI Risk Analysis performs deep structural ticket auditing",
            ]}
          />
        </Card>
      </section>

      {/* 12 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          12. VIP Picks Manual
        </SectionTitle>
        <Card darkMode={darkMode}>
          <h3
            className={cn(
              "text-lg font-black mb-3",
              darkMode ? "text-white" : "text-gray-900"
            )}
          >
            Purpose
          </h3>
          <Paragraph darkMode={darkMode}>
            VIP Picks show curated, high-signal opportunities ranked using
            chance, rating, and model strength.
          </Paragraph>
          <BulletList
            darkMode={darkMode}
            items={[
              <span key="1">
                <strong className="text-blue-500">VIP score:</strong> composite
                ranking score used to sort picks.
              </span>,
              <span key="2">
                <strong className="text-blue-500">Market rating:</strong> degree
                to which market-specific stats support the chosen angle.
              </span>,
            ]}
          />
        </Card>
      </section>

      {/* 13 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          13. Performance Tracker Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              Performance Tracker helps users monitor ticket outcomes, wallet
              balance, stake, return, profit, ROI, shared tickets, and market
              behavior over time.
            </Paragraph>
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Status meanings
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">Pending</strong> — result
                  not settled yet.
                </span>,
                <span key="2">
                  <strong className="text-emerald-500">Won</strong> — prediction
                  or ticket succeeded.
                </span>,
                <span key="3">
                  <strong className="text-rose-500">Lost</strong> — prediction
                  or ticket failed.
                </span>,
                <span key="4">
                  <strong className="text-gray-500">Void</strong> — selection
                  excluded from combined odds calculation (treated as 1.00x).
                </span>,
                <span key="5">
                  <strong className="text-slate-400">Postponed (48h Rule)</strong> —
                  any selection missing an official FT score 48 hours after
                  scheduled kickoff (WAT) is automatically marked{" "}
                  <strong>POSTPONED</strong> and excluded at{" "}
                  <strong>1.00x</strong> so valid remaining legs still settle
                  accurately. Tracked <strong>CURATED-*</strong> tickets also
                  carry the odds-tiered stake schedule automatically.
                </span>,
              ]}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Important formulas
            </h3>
            <div className="mb-3">
              <Formula darkMode={darkMode}>
                Potential Return = Stake × Total Odds
              </Formula>
            </div>
            <div className="mb-3">
              <Formula darkMode={darkMode}>
                Net Profit = Total Returns − Total Stake
              </Formula>
            </div>
            <div>
              <Formula darkMode={darkMode}>
                ROI = (Net Profit / Total Stake) × 100
              </Formula>
            </div>
          </div>
        </Card>
      </section>

      {/* 14 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          14. Shared Ticket Manual
        </SectionTitle>
        <Card darkMode={darkMode}>
          <Paragraph darkMode={darkMode}>
            Shared Ticket allows a user to open a ticket using a ticket ID and
            review the selections.
          </Paragraph>
          <Paragraph darkMode={darkMode}>
            Only tickets marked as shared should be available to non-owners.
          </Paragraph>
        </Card>
      </section>

      {/* 15 & 16 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={ShieldCheck}>
          15. & 16. Access Rules Summaries
        </SectionTitle>
        <div className="space-y-8">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Compare Access
            </h3>
            <DataTable
              darkMode={darkMode}
              headers={["Feature", "Free", "Silver", "Premium", "Admin"]}
              rows={COMPARE_ACCESS_ROWS}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Home Tab & Auto Pick Access
            </h3>
            <DataTable
              darkMode={darkMode}
              headers={[
                "Feature",
                "Guest / Free",
                "Silver",
                "Premium",
                "Admin",
              ]}
              rows={HOME_AUTOPICK_ROWS}
            />
          </div>
        </div>
      </section>

      {/* 17 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={BookOpen}>
          17. Common Terms Glossary
        </SectionTitle>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Betting Terms
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">1X2</strong> — Home win,
                  Draw, or Away win.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">BTTS</strong> — Both Teams
                  To Score.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Over 2.5</strong> — 3 or
                  more total goals.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Under 2.5</strong> — 2 or
                  fewer total goals.
                </span>,
                <span key="5">
                  <strong className="text-blue-500">Double Chance</strong> —
                  covers two 1X2 outcomes.
                </span>,
              ]}
            />
          </Card>

          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Model Terms
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1">
                  <strong className="text-blue-500">Chance</strong> — estimated
                  probability.
                </span>,
                <span key="2">
                  <strong className="text-blue-500">Rating</strong> — internal
                  confidence score.
                </span>,
                <span key="3">
                  <strong className="text-blue-500">Value edge</strong> — model
                  advantage over market implied probability.
                </span>,
                <span key="4">
                  <strong className="text-blue-500">Momentum Score</strong> —
                  recent-form quality and directional strength.
                </span>,
                <span key="5">
                  <strong className="text-blue-500">Outlier Edge</strong> —
                  statistical anomaly where multiple independent metrics (table
                  gap, PPG delta, goal tempo, clean sheets, H2H, or bookmaker
                  mispricing) strongly converge without trap flags.
                </span>,
                <span key="6">
                  <strong className="text-blue-500">Consensus Count</strong> —
                  number of independent analytical signals confirming a
                  Multi-Bet leg (Poisson xG, season splits, last-5 scorelines,
                  table/PPG rank, H2H, and bookmaker EV alignment).
                </span>,
                <span key="7">
                  <strong className="text-blue-500">Postponed (48h)</strong> —
                  match with no recorded official score 48 hours past kickoff,
                  automatically settled as 1.00x void in slips and tickets.
                </span>,
              ]}
            />
          </Card>
        </div>
      </section>

      {/* 18 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={ShieldCheck}>
          18. Best Workflows by User Type
        </SectionTitle>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <Card darkMode={darkMode}>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Silver Workflow
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Use Home tab for summary access.",
                "Use Explore with advanced filters and Outlier Edge highlights.",
                "Use Compare for League Table positions, recent form, and H2H.",
                "Use Multi-Bets 2x, 3x & Daily Top 5–15 Statistical Picks.",
              ]}
            />
          </Card>

          <Card
            darkMode={darkMode}
            className={
              darkMode
                ? "bg-gradient-to-br from-amber-500/10 to-orange-500/5 border-amber-500/20"
                : "bg-gradient-to-br from-amber-50 to-orange-50 border-amber-200"
            }
          >
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-amber-400" : "text-amber-700"
              )}
            >
              Premium Workflow
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Start from Home tab and access 5x / 10x / Jackpot Multi-Bets.",
                "Use Auto Pick, Performance Tracker, and DB-powered Sandbox.",
                "Use Compare Intelligence & AI Insight in match cards.",
                "Enable 1-click Telegram Bot Alerts in Settings.",
              ]}
            />
          </Card>
        </div>
      </section>

      {/* 19 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Terminal}>
          19. Backtesting Sandbox Manual
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Purpose
            </h3>
            <Paragraph darkMode={darkMode}>
              The Algorithmic Sandbox allows users to backtest the model against past predictions by configuring chance, rating thresholds, and market focus to see simulated historical returns.
            </Paragraph>
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Access
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Free/Silver: locked",
                "Premium: unlocked",
                "Admin: unlocked",
              ]}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              How it works
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                <span key="1"><strong className="text-blue-500">DB-First Outcomes:</strong> Sandbox reads official match scores directly from the Postgres database (hydrated alongside Past Results and Match Cards) with zero external Google Sheet lag.</span>,
                <span key="2"><strong className="text-blue-500">Filters:</strong> Adjust Minimum Chance, Minimum Rating, and Market Type.</span>,
                <span key="3"><strong className="text-blue-500">Assumed Odds:</strong> Set an expected average odds line to calculate hypothetical ROI and profit margins over historical matches.</span>,
                <span key="4"><strong className="text-blue-500">Insights:</strong> See Win Rate, Net Profit/Loss, Maximum Drawdowns, and Longest Winning/Losing Streaks.</span>,
              ]}
            />
          </div>
        </Card>
      </section>

      {/* 20 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Zap}>
          20. Multi-Bets Engine, Tiered Staking & Settlement Rules
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Multi-Signal Accumulator Selection
            </h3>
            <Paragraph darkMode={darkMode}>
              Curated accumulators (2x, 3x, 5x, 10x, Daily Top 5–15 Statistical
              Picks, and Progressive Jackpots from Weekend 1,000x+ to 30-day
              Ultra Marathon 5,000x+) score every fixture across independent
              quantitative pillars:
            </Paragraph>
            <BulletList
              darkMode={darkMode}
              items={[
                "7x7 bivariate Poisson grid across 1X2, Double Chance, BTTS, O/U 1.5/2.5/3.5, and Combo markets (including 1X & Over 1.5 and Home & Over 1.5).",
                "Multi-factor Consensus gating combining season home/away splits, recent 5-match form & scorelines, league table rank/PPG gap, H2H history, score-distribution matrices, and verified bookmaker EV.",
                "Strict trap & variance protection blocking high-tempo Under 3.5 / Under 2.5 traps, flagging coinflip 1X2 traps, excluding already kicked-off or finished matches, and capping bloated leg counts.",
              ]}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Odds-Tiered Multi-Bet Staking Schedule
            </h3>
            <Paragraph darkMode={darkMode}>
              Instead of risking flat ₦1,000 on every slip, stakes automatically
              scale down as combined odds and variance increase:
            </Paragraph>
            <DataTable
              darkMode={darkMode}
              headers={["Combined Odds Tier", "Auto Stake", "Bankroll Rationale"]}
              rows={MULTI_BET_STAKE_ROWS}
            />
          </div>

          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              48-Hour Postponed Settlement & DB Outcome Sync
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Official FT scores flow from the Missing Scores endpoint directly into Postgres (matches_cache) so Match Cards, Past Results Archive, Sandbox, Multi-Bet Ledger, and Performance Tracker stay synchronized.",
                "If a match still has no official outcome 48 hours after its scheduled kickoff (Africa/Lagos WAT), it is automatically declared Postponed, removed from active slip multipliers (1.00x), and never counted as a loss.",
              ]}
            />
          </div>
        </Card>
      </section>

      {/* 21 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Terminal}>
          21. Admin FutureBet Intelligence Bot & Telegram Alerts
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              FutureBet Admin Bot (gemini-3.5-flash-lite)
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Admin-exclusive interactive assistant powered by gemini-3.5-flash-lite with full read access to cached fixtures, league standings, team statistics, outlier signals, and slip performance while keeping regular users' private data strictly isolated.",
                "Outputs clean structured intelligence briefs and renders per-match Add to Betslip buttons next to recommended fixtures for instant ticket construction.",
                "Complements the gemini-4-hydrogen BetSlip engines (AI Recommend Slip and AI Risk Analysis).",
              ]}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              1-Click Telegram Bot & Web Push Alerts
            </h3>
            <Paragraph darkMode={darkMode}>
              Open Settings to enable browser push notifications or connect your
              Telegram account in one tap (tap Connect, press Start in
              Telegram, and click Verify) to receive automated pick alerts.
            </Paragraph>
          </div>
        </Card>
      </section>

      {/* 22 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Terminal}>
          22. Usage Limits & Tracking
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              Comparison Tracking Limits
            </h3>
            <DataTable
              darkMode={darkMode}
              headers={["Tier", "Daily Compare Limit"]}
              rows={[
                [<span key="1">Guest (Logged Out)</span>, "5 comparisons per day", ""],
                [<span key="2">Free (Logged In)</span>, "10 comparisons per day", ""],
                [<span key="3">Silver, Premium & Admin</span>, "Unlimited comparisons", ""],
              ]}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              AI Insights Limits
            </h3>
            <DataTable
              darkMode={darkMode}
              headers={["Tier", "Daily AI Insights"]}
              rows={[
                [<span key="1">Guest / Free</span>, "0 (Locked)", ""],
                [<span key="2">Silver</span>, "Limited daily quota (depends on plan)", ""],
                [<span key="3">Premium & Admin</span>, "Unlimited insights", ""],
              ]}
            />
          </div>
        </Card>
      </section>

      {/* 23 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={AlertTriangle}>
          23. Troubleshooting Guide
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-6">
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              If a feature looks locked unexpectedly
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Check your current plan badge.",
                "Refresh the page.",
                "Log out and back in if needed.",
              ]}
            />
          </div>
          <div>
            <h3
              className={cn(
                "text-lg font-black mb-3",
                darkMode ? "text-white" : "text-gray-900"
              )}
            >
              If Compare does not load
            </h3>
            <BulletList
              darkMode={darkMode}
              items={[
                "Check whether your account plan is Silver, Premium, or Admin.",
                "Make sure Team A and Team B each have Country, League, and Team selected.",
                "If league context looks incomplete, wait for league-table loading to finish or refresh the page.",
              ]}
            />
          </div>
        </Card>
      </section>

      {/* 24 */}
      <section>
        <SectionTitle darkMode={darkMode} icon={Zap}>
          24. Upgrade Guidance Summary
        </SectionTitle>
        <Card darkMode={darkMode} className="space-y-8">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <h3
                className={cn(
                  "text-lg font-black mb-3",
                  darkMode ? "text-white" : "text-gray-900"
                )}
              >
                Why upgrade to Silver?
              </h3>
              <BulletList
                darkMode={darkMode}
                items={[
                  "Home tab access",
                  "Team Compare workspace and built-in guide",
                  "AI Matchup Lab verdicts and premium edge dashboard",
                ]}
              />
            </div>
            <div>
              <h3
                className={cn(
                  "text-lg font-black mb-3",
                  darkMode ? "text-white" : "text-gray-900"
                )}
              >
                Why upgrade to Premium?
              </h3>
              <BulletList
                darkMode={darkMode}
                items={[
                  "AI Insight in match cards",
                  "Premium Intelligence",
                  "Auto Pick",
                  "Full elite workflow and deeper explanation layers",
                  "Algorithmic Sandbox access",
                ]}
              />
            </div>
          </div>
          <NoteBox darkMode={darkMode} tone="emerald">
            <strong>Simple rule:</strong> If you want better filtering and
            comparison depth, Silver is enough. If you want AI explanations,
            Auto Pick, the Algorithmic Sandbox, and the full high-end workflow,
            Premium is the right upgrade.
          </NoteBox>
        </Card>
      </section>

      {/* Footer */}
      <div
        className={cn(
          "mt-16 pt-8 border-t text-center text-xs font-bold uppercase tracking-widest",
          darkMode
            ? "border-white/10 text-gray-600"
            : "border-gray-200 text-gray-400"
        )}
      >
        <p>FutureBet Manual — Official System Documentation</p>
      </div>
    </div>
  );
}