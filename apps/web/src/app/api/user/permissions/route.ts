import { auth } from "@/auth";
import sql from "@/app/api/utils/sql";
import { isDatabaseOutageError, reportIssueToTelegram } from "@/lib/errorAlert";
import { warmTelegramAlertConfig } from "@/lib/telegram";

const PERMISSIONS_FRESH_TTL = 5 * 60 * 1000;
const PERMISSIONS_STALE_TTL = 24 * 60 * 60 * 1000;
const permissionsCache = new Map<string, { payload: any; ts: number }>();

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
  let userEmail = "";
  try {
    const session = await auth();

    if (!session?.user?.email) {
      return Response.json(GUEST_PERMISSIONS_PAYLOAD);
    }

    userEmail = String(session.user.email).toLowerCase().trim();
    const cached = permissionsCache.get(userEmail);
    if (cached && Date.now() - cached.ts < PERMISSIONS_FRESH_TTL) {
      return Response.json(cached.payload);
    }

    const users = await sql`
      SELECT user_role, subscription_status, subscription_expires_at, is_restricted_trial
      FROM auth_users 
      WHERE email = ${session.user.email}
    `;

    const user = users[0];

    if (!user) {
      return Response.json(GUEST_PERMISSIONS_PAYLOAD);
    }

    // 🔥 UPGRADE: Hierarchical & Subscription-Aware Role Checking
    const role = user.user_role || "free";
    const subStatus = user.subscription_status || "free";

    // Treat null/empty expiry as "lifetime" valid, otherwise check if date is in the future
    const subValid =
      !user.subscription_expires_at ||
      new Date(user.subscription_expires_at) > new Date();

    const isRestrictedTrial = user.is_restricted_trial === true && subValid;

    const isAdmin = role === "admin";
    const isPremium =
      isAdmin || role === "premium" || (subStatus === "premium" && subValid) || isRestrictedTrial;
    // Silver inherits all Premium and Admin rights downwards
    const isSilver =
      isPremium || role === "silver" || (subStatus === "silver" && subValid);
    // isSilverOnly is true ONLY for users on the Silver tier (not Premium or Admin)
    const isSilverOnly =
      !isPremium && (role === "silver" || (subStatus === "silver" && subValid));

    const hasValidSubscription = isAdmin || subValid;

    // Filter access: Admin, Premium, or Silver users (handled by the cascade)
    const hasFilterAccess = isSilver;

    // AI Insights access: Admin, Premium, and Silver users
    const canAccessAIInsights = isPremium || isSilver;

    const payload = {
      hasAccess: true,
      role: role,
      subscription: subStatus,
      isAdmin,
      isPremium,
      isSilver,
      isSilverOnly,
      isRestrictedTrial,
      hasValidSubscription,
      hasFilterAccess,
      subscriptionExpiresAt: user.subscription_expires_at,

      // Feature access permissions
      canAccessAIInsights, // Only Admin & Premium
      canAccessAdvancedFilters: hasFilterAccess, // Admin, Premium, Silver
      canAccessAnalytics: hasFilterAccess, // Admin, Premium, Silver
      canAccessPremiumFeatures: isSilver, // All paid tiers
      canAccessAllFeatures: isAdmin, // Only Admins get everything

      // Admin override flags
      adminOverride: isAdmin,
      unlimitedAccess: isAdmin,
    };

    if (permissionsCache.size >= 500) {
      const oldestKey = permissionsCache.keys().next().value;
      if (oldestKey) permissionsCache.delete(oldestKey);
    }
    permissionsCache.set(userEmail, { payload, ts: Date.now() });
    void warmTelegramAlertConfig().catch(() => {});

    return Response.json(payload);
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

    if (userEmail) {
      const stale = permissionsCache.get(userEmail);
      if (stale && Date.now() - stale.ts < PERMISSIONS_STALE_TTL) {
        return Response.json({ ...stale.payload, stale: true });
      }
    }

    return Response.json(
      {
        ...GUEST_PERMISSIONS_PAYLOAD,
        serviceDegraded: true,
      },
      { status: 200 }
    );
  }
}