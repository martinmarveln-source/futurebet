import sql from "@/app/api/utils/sql";
import { auth } from "@/auth";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";

const SILVER_DAILY_LIMIT = 20;

const toInt = (v: any, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

export async function GET(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return Response.json(
        { ok: false, error: "Unauthorized. Please sign in." },
        { status: 401 }
      );
    }

    const userId = session.user.id;

    const snap = await getUserTierSnapshot(sql, { id: userId, email: session.user.email });
    if (snap.isBanned) {
      return createSuspendedResponse();
    }
    const isAdmin = snap.isAdmin;
    const isPremium = snap.isPremium;
    const isSilver = snap.isSilver;
    const isUnlimited = isAdmin || isPremium;

    // Today usage
    const [todayUsage] = await sql`
      SELECT COUNT(*)::int AS today_insights
      FROM ai_insight_logs
      WHERE user_id = ${userId}
        AND DATE(created_at) = CURRENT_DATE
    `;

    const used = toInt(todayUsage?.today_insights, 0);

    const dailyLimit = isUnlimited ? null : isSilver ? SILVER_DAILY_LIMIT : 0;
    const remaining = isUnlimited ? "unlimited" : Math.max(0, (dailyLimit ?? 0) - used);

    return Response.json({
      ok: true,
      isUnlimited,
      dailyLimit,
      used,
      remaining,
      canUse: isUnlimited || (typeof remaining === "number" && remaining > 0)
    });
  } catch (error) {
    console.error("Error fetching AI usage:", error);
    return Response.json(
      {
        ok: false,
        error: "We couldn't load your AI usage right now.",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return Response.json(
        { ok: false, error: "Unauthorized. Please sign in." },
        { status: 401 }
      );
    }

    const userId = session.user.id;

    const snap = await getUserTierSnapshot(sql, { id: userId, email: session.user.email });
    if (snap.isBanned) {
      return createSuspendedResponse();
    }
    const isAdmin = snap.isAdmin;
    const isPremium = snap.isPremium;
    const isSilver = snap.isSilver;
    const isUnlimited = isAdmin || isPremium;

    if (!isSilver) {
       return Response.json(
         { ok: false, error: "Upgrade to Silver or Premium to use AI Insights." },
         { status: 403 }
       );
    }

    if (!isUnlimited) {
      const [todayUsage] = await sql`
        SELECT COUNT(*)::int AS today_insights
        FROM ai_insight_logs
        WHERE user_id = ${userId}
          AND DATE(created_at) = CURRENT_DATE
      `;

      const used = toInt(todayUsage?.today_insights, 0);
      if (used >= SILVER_DAILY_LIMIT) {
        return Response.json(
          { ok: false, error: "Daily limit reached. Upgrade to Premium for unlimited." },
          { status: 403 }
        );
      }
    }

    // Record the usage
    await sql`
      INSERT INTO ai_insight_logs (user_id, match_id)
      VALUES (${userId}, 'local-insight')
    `;

    return Response.json({ ok: true });
  } catch (error: any) {
    console.error("Error tracking AI usage:", error);
    return Response.json(
      { ok: false, error: error?.message || String(error) },
      { status: 500 }
    );
  }
}
