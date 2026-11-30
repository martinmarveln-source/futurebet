import { NextResponse } from "next/server";
import sql from "@/app/api/utils/sql";
import { auth } from "@/auth";
import { runAllMigrations } from "@/lib/migrations";
import { getUserTierSnapshot } from "@/lib/userTierCache";
import { reportIssueToTelegram } from "@/lib/errorAlert";

export const dynamic = "force-dynamic";

async function isAuthorized(req: Request): Promise<boolean> {
  const url = new URL(req.url);
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const secret = url.searchParams.get("secret") || authHeader.replace(/^Bearer\s+/i, "");
  if (process.env.CRON_SECRET && secret === process.env.CRON_SECRET) {
    return true;
  }
  const session = await auth();
  if (session?.user?.id || session?.user?.email) {
    const snap = await getUserTierSnapshot(sql, {
      id: session.user.id,
      email: session.user.email,
    });
    return snap.isAdmin;
  }
  return false;
}

export async function POST(req: Request) {
  try {
    if (!(await isAuthorized(req))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const result = await runAllMigrations(sql);
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    console.error("Database migration failed:", error);
    void reportIssueToTelegram({
      source: "server",
      title: "Database Migration Failed",
      message: error?.message || String(error || "Migration failed"),
      path: "/api/db/migrate",
      statusCode: 500,
      details: error?.stack,
    });
    return NextResponse.json(
      { error: error?.message || "Migration failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  return POST(req);
}
