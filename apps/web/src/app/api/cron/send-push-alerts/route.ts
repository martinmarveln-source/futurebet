import { NextResponse } from "next/server";
import sql from "../../utils/sql";
import webpush from "web-push";
import { getOddsForPick } from "../../utils/oddsMath";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { recordCronHeartbeat } from "@/lib/cronHeartbeat";

// Configure web-push with VAPID keys from environment variables
const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || "";

// VAPID keys will be configured inside the GET handler to catch initialization errors

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const secret = searchParams.get("secret") || request.headers.get("Authorization");
  
  if (secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!vapidPublicKey || !vapidPrivateKey) {
    return NextResponse.json(
      { error: "VAPID keys not configured on server" },
      { status: 500 }
    );
  }

  try {
    webpush.setVapidDetails(
      "mailto:admin@futurebet.com", 
      vapidPublicKey,
      vapidPrivateKey
    );
  } catch (error: any) {
    console.error("VAPID Key Configuration Error:", error);
    return NextResponse.json(
      { error: "Invalid VAPID keys format in environment variables: " + error.message },
      { status: 500 }
    );
  }

  try {
    // 1. Fetch today's high-value matches (project only needed fields instead of full raw_data)
    const today = new Date().toISOString().split("T")[0];
    const rawMatches = await sql`
      SELECT
        home_team,
        away_team,
        guide,
        chance,
        rating,
        match_time,
        jsonb_strip_nulls(jsonb_build_object(
          'hPts', raw_data->'hPts',
          'aPts', raw_data->'aPts',
          'homeOdds', raw_data->'homeOdds',
          'home_odds', raw_data->'home_odds',
          'hWin', raw_data->'hWin',
          'awayOdds', raw_data->'awayOdds',
          'away_odds', raw_data->'away_odds',
          'aWin', raw_data->'aWin',
          'drawOdds', raw_data->'drawOdds',
          'draw_odds', raw_data->'draw_odds',
          'hDraw', raw_data->'hDraw',
          'dc1X', raw_data->'dc1X',
          'dc12', raw_data->'dc12',
          'dcX2', raw_data->'dcX2',
          'o15Odds', raw_data->'o15Odds',
          'o15_odds', raw_data->'o15_odds',
          'u15Odds', raw_data->'u15Odds',
          'u15_odds', raw_data->'u15_odds',
          'o25Odds', raw_data->'o25Odds',
          'o25_odds', raw_data->'o25_odds',
          'ov25', raw_data->'ov25',
          'u25Odds', raw_data->'u25Odds',
          'u25_odds', raw_data->'u25_odds',
          'un25', raw_data->'un25',
          'o35Odds', raw_data->'o35Odds',
          'o35_odds', raw_data->'o35_odds',
          'u35Odds', raw_data->'u35Odds',
          'u35_odds', raw_data->'u35_odds',
          'o45Odds', raw_data->'o45Odds',
          'o45_odds', raw_data->'o45_odds',
          'u45Odds', raw_data->'u45Odds',
          'u45_odds', raw_data->'u45_odds',
          'bttsYesOdds', raw_data->'bttsYesOdds',
          'btts_yes_odds', raw_data->'btts_yes_odds',
          'bttsNoOdds', raw_data->'bttsNoOdds',
          'btts_no_odds', raw_data->'btts_no_odds'
        )) AS raw_data
      FROM matches_cache 
      WHERE match_date = ${today}
        AND (guide IS NOT NULL AND guide != 'N/A')
        AND chance >= 65
        AND rating >= 60
      ORDER BY rating DESC, chance DESC
    `;

    // Filter out matches that have already started (match_time is stored in WAT timezone)
    const nowUTC = new Date();
    const nowWATMinutes = nowUTC.getUTCHours() * 60 + nowUTC.getUTCMinutes() + 60;

    const matches = rawMatches.filter((m) => {
      // Must have valid odds to trigger a push alert
      const odds = getOddsForPick(m.raw_data, m.guide);
      if (odds <= 1.01) return false;

      if (!m.match_time) return true;
      const parts = String(m.match_time).split(":");
      const kickoffWATMinutes = parseInt(parts[0] ?? "0", 10) * 60 + parseInt(parts[1] ?? "0", 10);
      // Exclude if kickoff has already passed (allow up to 5 min grace window)
      return kickoffWATMinutes >= nowWATMinutes - 5;
    });

    if (matches.length === 0) {
      await recordCronHeartbeat(sql, "send-push-alerts", "matches=0");
      return NextResponse.json({ message: "No upcoming high-value matches found today. Skipping push alerts." });
    }

    // 2. Compute FB Score per match and format the push payload (list up to 3 matches)
    const topMatches = matches.slice(0, 3);

    function getFBScore(m: any): number {
      const chance = Number(m.chance) || 0;
      const rating = Number(m.rating) || 0;
      const hPts = Number(m.raw_data?.hPts) || 0;
      const aPts = Number(m.raw_data?.aPts) || 0;
      const ptsDiff = Math.min(100, (Math.abs(hPts - aPts) / 15) * 100);
      const raw =
        chance * 0.35 +
        rating * 0.30 +
        ptsDiff * 0.20 +
        (chance * 0.5 + rating * 0.5) * 0.15;
      return Math.max(0, Math.min(100, Math.round(raw)));
    }

    function getTier(fbScore: number): string {
      if (fbScore >= 85) return "🔮 ELITE";
      if (fbScore >= 70) return "✅ HIGH";
      if (fbScore >= 50) return "⚡ SOLID";
      return "⚠️ EDGE";
    }

    const enrichedMatches = topMatches.map((m) => {
      const odds = getOddsForPick(m.raw_data, m.guide);
      const fbScore = getFBScore(m);
      const tier = getTier(fbScore);
      const kickoff = m.match_time ? String(m.match_time) : "TBD";
      return {
        tier,
        fbScore,
        line: `${tier} | ${m.home_team} vs ${m.away_team}\nPick: ${m.guide} @ ${odds.toFixed(2)}\nFB Score: ${fbScore} | Kickoff: ${kickoff} WAT`,
      };
    });

    const topTier = enrichedMatches[0]?.tier ?? "🔥";
    const matchesText = enrichedMatches.map((e) => e.line).join("\n\n");
    const bodyText = `${matchesText}${matches.length > 3 ? `\n\n+${matches.length - 3} more on the dashboard` : ""}`;

    const payload = JSON.stringify({
      title: `🔥 FutureBet Alerts — ${matches.length} Premium Picks Today`,
      body: bodyText,
      url: "/",
    });

    // 3. Fetch all active subscriptions
    const subscriptions = await sql`SELECT endpoint, p256dh, auth FROM push_subscriptions`;
    
    if (subscriptions.length === 0) {
      await recordCronHeartbeat(sql, "send-push-alerts", "subscriptions=0");
      return NextResponse.json({ message: "No active push subscriptions found." });
    }

    let successCount = 0;
    let failureCount = 0;

    // 4. Broadcast to all subscriptions
    const pushPromises = subscriptions.map(async (sub) => {
      const pushSubscription = {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      };

      try {
        await webpush.sendNotification(pushSubscription, payload);
        successCount++;
      } catch (error: any) {
        console.error("Error sending push to endpoint:", sub.endpoint, error);
        
        // If the subscription is expired/invalid (410 or 404), delete it from our DB
        if (error.statusCode === 410 || error.statusCode === 404) {
          await sql`DELETE FROM push_subscriptions WHERE endpoint = ${sub.endpoint}`;
        }
        failureCount++;
      }
    });

    await Promise.all(pushPromises);
    await recordCronHeartbeat(
      sql,
      "send-push-alerts",
      `sent=${successCount}, failed=${failureCount}, matches=${matches.length}`
    );

    return NextResponse.json({
      message: "Push alerts broadcast complete",
      stats: {
        matchesFound: matches.length,
        totalSubscriptions: subscriptions.length,
        successCount,
        failureCount
      }
    });

  } catch (error: any) {
    console.error("Push Alert Cron Error:", error);
    void reportIssueToTelegram({
      source: "cron",
      title: isDatabaseOutageError(error)
        ? "Push Alert Cron DB Reconnecting"
        : "Push Alert Cron Failed",
      message: error?.message || String(error || "Unknown cron error"),
      path: "/api/cron/send-push-alerts",
      statusCode: 500,
      details: error?.stack,
    });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
