import sql from "@/app/api/utils/sql";
import { auth } from "@/auth";
import {
  getLagosDateISO,
  parseFtScore,
  syncMissedScoresFromSheet,
} from "@/lib/settlement";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";

function hydrateArchiveRow(r: any) {
  const raw = r?.raw_data && typeof r.raw_data === "object" ? r.raw_data : {};
  const candidates = [r?.ft_score, raw.ftScore, raw.ft_score, raw?.raw_data?.ftScore];
  let validScore: string | null = null;
  for (const c of candidates) {
    const parsed = parseFtScore(c);
    if (parsed) {
      validScore = parsed.raw;
      break;
    }
  }

  return {
    ...raw,
    match: raw.match || r.match_label || `${r.home_team} - ${r.away_team}`,
    match_label: r.match_label || raw.match_label || raw.match,
    home_team: r.home_team || raw.home_team,
    away_team: r.away_team || raw.away_team,
    match_date: r.match_date || raw.match_date || raw.date,
    match_time: r.match_time || raw.match_time || raw.time,
    country: r.country || raw.country,
    league: r.league || raw.league,
    guide: r.guide || raw.guide || raw.pick,
    tips: r.tips || raw.tips,
    chance: r.chance ?? raw.chance,
    rating: r.rating ?? raw.rating,
    ftScore: validScore || "",
    ft_score: validScore || "",
    raw_data: {
      ...raw,
      ftScore: validScore || "",
      ft_score: validScore || "",
    },
  };
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const dateParam = url.searchParams.get("date");

    if (!dateParam) {
      return Response.json({ error: "Missing date parameter" }, { status: 400 });
    }

    const session = await auth();
    if (!session?.user?.id) {
      return Response.json({ error: "UNAUTHORIZED", message: "Please sign in" }, { status: 401 });
    }

    // Load user tier
    const [userRecord] = await sql`
      SELECT user_role, subscription_status, subscription_expires_at
      FROM auth_users
      WHERE id = ${session.user.id}
      LIMIT 1
    `;

    const role = userRecord?.user_role || "free";
    const subStatus = userRecord?.subscription_status || "free";
    const subValid =
      !userRecord?.subscription_expires_at ||
      new Date(userRecord.subscription_expires_at) > new Date();

    const isAdmin = role === "admin";
    const isPremium = isAdmin || role === "premium" || (subStatus === "premium" && subValid);
    const isSilver = isPremium || role === "silver" || (subStatus === "silver" && subValid);

    const hasAccess = isAdmin || isPremium || isSilver;

    if (!hasAccess) {
      return Response.json(
        { error: "FORBIDDEN", message: "Past Results archive is available to Silver, Premium, and Admin users only." },
        { status: 403 }
      );
    }

    // Fetch matches for this specific date (selecting scalar ft_score + metadata + raw_data)
    let rows = await sql`
      SELECT
        ft_score,
        home_team,
        away_team,
        match_label,
        match_date::text AS match_date,
        match_time,
        country,
        league,
        guide,
        tips,
        chance,
        rating,
        raw_data
      FROM matches_cache
      WHERE match_date = ${dateParam}::date
      ORDER BY match_time ASC
    `;

    let hydrated = rows.map(hydrateArchiveRow);
    let matchesWithResults = hydrated.filter((m) => Boolean(parseFtScore(m.ftScore)));

    // If looking up a past date that has missing scores in DB (e.g. next-day scores just added to missed_Results),
    // trigger a throttled sync from the missing-scores source once and re-read from DB.
    const todayLagos = getLagosDateISO();
    if (dateParam < todayLagos && rows.length > 0 && matchesWithResults.length < rows.length) {
      try {
        const syncRes = await syncMissedScoresFromSheet(sql, { throttleMs: 90_000 });
        if (!syncRes.throttled && syncRes.scoresUpdated > 0) {
          rows = await sql`
            SELECT
              ft_score,
              home_team,
              away_team,
              match_label,
              match_date::text AS match_date,
              match_time,
              country,
              league,
              guide,
              tips,
              chance,
              rating,
              raw_data
            FROM matches_cache
            WHERE match_date = ${dateParam}::date
            ORDER BY match_time ASC
          `;
          hydrated = rows.map(hydrateArchiveRow);
          matchesWithResults = hydrated.filter((m) => Boolean(parseFtScore(m.ftScore)));
        }
      } catch (_) {}
    }

    void warmTelegramAlertConfig().catch(() => {});

    return Response.json({
      matches: matchesWithResults,
      count: matchesWithResults.length,
      totalForDate: rows.length,
      access: { isAdmin, isPremium, isSilver }
    });
  } catch (error: any) {
    console.error("GET /api/archive error:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      title: outage
        ? "Past Results Archive DB Reconnecting"
        : "GET /api/archive Error",
      message: error?.message || String(error || "Unknown error"),
      path: "/api/archive",
      statusCode: outage ? 503 : 500,
      details: error?.stack,
    });
    return Response.json(
      {
        error: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_SERVER_ERROR",
        message: outage
          ? "Historical match archive is temporarily reconnecting. Please retry in a moment."
          : "Unable to load past results right now.",
      },
      { status: outage ? 503 : 500 }
    );
  }
}
