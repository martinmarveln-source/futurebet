/**
 * ⚠ ANYTHING PLATFORM — DO NOT REWRITE THIS FILE ⚠
 *
 * Shipped v2 better-auth catch-all. `toNextJsHandler(auth)` wires up every
 * better-auth endpoint (/sign-up/email, /sign-in/email, /get-session, ...).
 * Do not hand-roll your own routes for these paths; it will conflict with
 * this handler and break signup/signin/session lookup.
 */
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";
import { invalidateUserTierCache, getUserTierSnapshot, createSuspendedResponse } from "@/lib/userTierCache";
import sql from "@/app/api/utils/sql";

const handlers = toNextJsHandler(auth);

async function safeAuthHandler(
  method: "GET" | "POST",
  req: Request
): Promise<Response> {
  const fn = handlers[method];
  let authPath = "/api/auth";
  try {
    authPath = new URL(req.url).pathname;
  } catch {
    // ignore URL parsing failure
  }

  let bodyEmail = "";
  if (method === "POST" && authPath.includes("/sign-in")) {
    try {
      const cloned = await req.clone().json().catch(() => null);
      if (cloned?.email) bodyEmail = String(cloned.email).trim().toLowerCase();
    } catch {
      // ignore body inspect failure
    }
  }

  let signOutUser: { id?: string; email?: string } | null = null;
  if (method === "POST" && authPath.includes("/sign-out")) {
    try {
      const s = await auth.api.getSession({ headers: req.headers });
      if (s?.user) {
        signOutUser = { id: s.user.id, email: s.user.email };
      }
    } catch {
      // ignore pre-signout session lookup errors
    }
  }

  try {
    if (method === "POST" && authPath.includes("/sign-in") && bodyEmail) {
      try {
        invalidateUserTierCache({ email: bodyEmail });
        const snap = await getUserTierSnapshot(sql, { email: bodyEmail });
        if (snap.isBanned) {
          return createSuspendedResponse();
        }
      } catch {
        // Proceed cleanly to standard auth handler on lookup failure
      }
    }

    const res = await fn(req);
    if (res.ok && method === "POST") {
      if (bodyEmail) {
        invalidateUserTierCache({ email: bodyEmail });
      } else if (signOutUser?.id || signOutUser?.email) {
        invalidateUserTierCache({ id: signOutUser.id, email: signOutUser.email });
      }
    }
    if (res.status >= 500) {
      let bodyText = "";
      try {
        bodyText = await res.clone().text();
      } catch {
        // ignore clone errors
      }
      const outage = isDatabaseOutageError(bodyText);
      void reportIssueToTelegram({
        source: "auth",
        title: outage
          ? "Auth Database Reconnecting"
          : `Auth Service Error (HTTP ${res.status})`,
        message: bodyText || `Auth endpoint returned HTTP ${res.status}`,
        path: authPath,
        statusCode: 503,
      });

      return NextResponse.json(
        {
          code: "SERVICE_UNAVAILABLE",
          error: "SERVICE_UNAVAILABLE",
          message:
            "Sign-in service is temporarily reconnecting. Our team has been notified — please try again shortly.",
        },
        { status: 503 }
      );
    }

    if (res.ok) {
      void warmTelegramAlertConfig().catch(() => {});
    }
    return res;
  } catch (err: any) {
    const outage = isDatabaseOutageError(err);
    void reportIssueToTelegram({
      source: "auth",
      title: outage
        ? "Auth Database Outage (Exception)"
        : "Unhandled Auth Exception",
      message: err?.message || String(err || "Unknown auth exception"),
      path: authPath,
      statusCode: 503,
      details: err?.stack,
    });

    return NextResponse.json(
      {
        code: "SERVICE_UNAVAILABLE",
        error: "SERVICE_UNAVAILABLE",
        message:
          "Sign-in service is temporarily reconnecting. Our team has been notified — please try again shortly.",
      },
      { status: 503 }
    );
  }
}

export async function GET(req: Request) {
  return safeAuthHandler("GET", req);
}

export async function POST(req: Request) {
  return safeAuthHandler("POST", req);
}
