import { NextResponse } from "next/server";
import sql from "../utils/sql";
import { auth } from "@/auth";
import { syncSandboxFromDatabase } from "@/lib/sandboxSync";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ML_ARCHIVE_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
let mlArchiveCache: { data: any[] | null; timestamp: number; inflight: Promise<any[]> | null } = {
  data: null,
  timestamp: 0,
  inflight: null,
};

async function getCachedMlArchive() {
  const now = Date.now();
  if (mlArchiveCache.data && now - mlArchiveCache.timestamp < ML_ARCHIVE_CACHE_TTL) {
    return mlArchiveCache.data;
  }
  if (mlArchiveCache.inflight) {
    return mlArchiveCache.inflight;
  }

  const promise = (async () => {
    // Incrementally fold any newly settled matches from `matches_cache` into `sandbox_archive`
    // purely within Postgres (zero external Google Sheets network calls)
    try {
      await syncSandboxFromDatabase(sql, { limit: 600 });
    } catch (syncErr) {
      console.warn("Incremental DB sandbox sync skipped:", (syncErr as any)?.message);
    }

    const rows = await sql`
      SELECT 
        model_chance as chance, 
        model_rating as rating, 
        algorithm_pick as market, 
        ft_result as result
      FROM sandbox_archive
      WHERE ft_result IN ('W', 'L')
      ORDER BY match_date DESC
    `;
    if (rows.length > 0) {
      mlArchiveCache.data = rows;
      mlArchiveCache.timestamp = Date.now();
    }
    return rows;
  })();

  mlArchiveCache.inflight = promise;
  try {
    return await promise;
  } finally {
    if (mlArchiveCache.inflight === promise) {
      mlArchiveCache.inflight = null;
    }
  }
}

export async function GET(request: Request) {
  try {
    const sessionData = await auth();
    const email = sessionData?.user?.email;

    if (email) {
      const users = await sql`
        SELECT user_role, subscription_status, subscription_expires_at
        FROM auth_users
        WHERE email = ${email}
        LIMIT 1
      `;
      const user = users[0];
      const role = user?.user_role || "free";
      const sub = user?.subscription_status || "free";
      const expiresAt = user?.subscription_expires_at
        ? new Date(user.subscription_expires_at)
        : null;
      const subValid = !expiresAt || expiresAt > new Date();

      const isAdmin = role === "admin";
      const isPremium =
        isAdmin ||
        role === "premium" ||
        role === "pro" ||
        role === "silver" ||
        (subValid && (sub === "premium" || sub === "pro" || sub === "silver"));

      if (!isAdmin && !isPremium) {
        return NextResponse.json(
          { error: "Premium or Silver access required", code: "PREMIUM_REQUIRED" },
          { status: 200 }
        );
      }
    } else {
      return NextResponse.json(
        { error: "Premium access required", code: "PREMIUM_REQUIRED" },
        { status: 200 }
      );
    }

    let data: any[] = [];
    try {
      data = await getCachedMlArchive();
      void warmTelegramAlertConfig().catch(() => {});
    } catch (archiveErr: any) {
      if (mlArchiveCache.data && mlArchiveCache.data.length > 0) {
        void reportIssueToTelegram({
          source: "server",
          title: "ML Archive DB Reconnecting (Serving Cached Snapshot)",
          message: archiveErr?.message || String(archiveErr || "DB fetch error"),
          path: "/api/ml-archive",
          statusCode: 503,
        });
        return NextResponse.json(mlArchiveCache.data, {
          headers: { "Cache-Control": "private, max-age=60" },
        });
      }
      throw archiveErr;
    }

    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (err: any) {
    console.error("Failed to load archive data:", err);
    const outage = isDatabaseOutageError(err);
    void reportIssueToTelegram({
      source: "server",
      title: outage
        ? "ML Archive DB Outage"
        : "ML Archive Endpoint Error",
      message: err?.message || String(err || "Unknown error"),
      path: "/api/ml-archive",
      statusCode: outage ? 503 : 500,
      details: err?.stack,
    });
    return NextResponse.json(
      {
        error: outage
          ? "Historical archive feed is temporarily reconnecting."
          : "Failed to load archive data",
        code: outage ? "SERVICE_UNAVAILABLE" : "INTERNAL_ERROR",
      },
      { status: outage ? 503 : 500 }
    );
  }
}
