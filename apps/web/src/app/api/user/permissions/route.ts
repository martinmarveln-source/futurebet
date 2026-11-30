import { auth } from "@/auth";
import sql from "@/app/api/utils/sql";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";
import { getUserTierSnapshot } from "@/lib/userTierCache";

const GUEST_PERMISSIONS_PAYLOAD = {
  hasAccess: false,
  role: "guest",
  subscription: "none",
  isAdmin: false,
  isPremium: false,
  isSilver: false,
  hasValidSubscription: false,
  hasFilterAccess: false,
  canAccessAIInsights: false,
};

export async function GET() {
  try {
    const session = await auth();

    if (!session?.user?.email && !session?.user?.id) {
      return Response.json(GUEST_PERMISSIONS_PAYLOAD, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const snap = await getUserTierSnapshot(
      sql,
      { id: session.user.id, email: session.user.email },
      { fallbackToStale: true }
    );

    if (!snap.found) {
      return Response.json(GUEST_PERMISSIONS_PAYLOAD, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const payload = {
      hasAccess: !snap.isBanned,
      role: snap.role,
      subscription: snap.subscriptionStatus,
      isBanned: snap.isBanned,
      isAdmin: snap.isAdmin,
      isPremium: snap.isPremium,
      isSilver: snap.isSilver,
      isSilverOnly: snap.isSilverOnly,
      isRestrictedTrial: snap.isRestrictedTrial,
      hasValidSubscription: snap.hasValidSubscription,
      hasFilterAccess: snap.hasFilterAccess,
      subscriptionExpiresAt: snap.subscriptionExpiresAt,

      // Feature access permissions
      canAccessAIInsights: snap.canAccessAIInsights,
      canAccessAdvancedFilters: snap.hasFilterAccess,
      canAccessAnalytics: snap.hasFilterAccess,
      canAccessPremiumFeatures: snap.isSilver,
      canAccessAllFeatures: snap.isAdmin,

      // Admin override flags
      adminOverride: snap.isAdmin,
      unlimitedAccess: snap.isAdmin,
      ...(snap.stale ? { stale: true } : {}),
    };

    void warmTelegramAlertConfig().catch(() => {});

    return Response.json(payload, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error: any) {
    console.error("Error checking user permissions:", error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: "server",
      title: outage
        ? "User Permissions DB Reconnecting"
        : "User Permissions Check Error",
      message: error?.message || String(error || "Failed to check permissions"),
      path: "/api/user/permissions",
      statusCode: outage ? 503 : 500,
      details: error?.stack,
    });

    return Response.json(
      {
        ...GUEST_PERMISSIONS_PAYLOAD,
        serviceDegraded: true,
      },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}