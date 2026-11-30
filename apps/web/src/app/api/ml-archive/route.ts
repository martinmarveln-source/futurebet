import { NextResponse } from "next/server";
import sql from "../utils/sql";
import { auth } from "@/auth";
import { syncSandboxFromDatabase } from "@/lib/sandboxSync";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";
import { getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ML_ARCHIVE_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
const ML_ARCHIVE_SYNC_INTERVAL = 60 * 60 * 1000; // Incremental sync at most once per hour on user requests
let lastIncrementalSyncTs = 0;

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
    // Incrementally fold newly settled matches at most hourly (bulk backfill runs in /api/cron/sync-sandbox)
    if (now - lastIncrementalSyncTs >= ML_ARCHIVE_SYNC_INTERVAL) {
      lastIncrementalSyncTs = now;
      try {
        await syncSandboxFromDatabase(sql, { limit: 150 });
      } catch (syncErr) {
        console.warn("Incremental DB sandbox sync skipped:", (syncErr as any)?.message);
      }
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
      LIMIT 2500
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
    const userId = sessionData?.user?.id;

    if (email || userId) {
      const snap = await getUserTierSnapshot(sql, { id: userId, email });
      if (snap.isBanned) {
        return createSuspendedResponse();
      }
      const allowed = snap.isAdmin || snap.isSilver;

      if (!allowed) {
        return NextResponse.json(
          { error: "Premium or Silver access required", code: "PREMIUM_REQUIRED" },
          { status: 200, headers: { "Cache-Control": "private, no-store" } }
        );
      }
    } else {
      return NextResponse.json(
        { error: "Premium access required", code: "PREMIUM_REQUIRED" },
        { status: 200, headers: { "Cache-Control": "private, no-store" } }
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
        "Cache-Control": "private, max-age=1800, stale-while-revalidate=3600",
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
