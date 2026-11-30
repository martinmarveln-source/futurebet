const USER_TIER_FRESH_TTL = 3 * 60 * 1000; // 3 minutes
const USER_TIER_STALE_TTL = 24 * 60 * 60 * 1000; // 24h fallback on DB outages
const MAX_CACHE_ENTRIES = 1000;

export interface UserTierIdentity {
  id?: string | null;
  email?: string | null;
}

export interface UserTierSnapshot {
  found: boolean;
  id: string;
  email: string;
  role: string;
  subscriptionStatus: string;
  subscriptionExpiresAt: any;
  isRestrictedTrial: boolean;
  isBanned: boolean;
  isAdmin: boolean;
  isPro: boolean;
  isPremium: boolean;
  isSilver: boolean;
  isSilverOnly: boolean;
  hasValidSubscription: boolean;
  hasFilterAccess: boolean;
  canAccessAIInsights: boolean;
  compareAccess: boolean;
  tier: "free" | "silver" | "premium" | "pro" | "admin";
  stale?: boolean;
}

interface RawUserRecord {
  id: string;
  email: string;
  user_role: string | null;
  subscription_status: string | null;
  subscription_expires_at: any;
  is_restricted_trial: boolean | null;
}

const userRecordCache = new Map<string, { record: RawUserRecord | null; ts: number }>();
const exportUsageCache = new Map<string, { usage: Record<string, number>; monthKey: string; ts: number }>();

const GUEST_SNAPSHOT: UserTierSnapshot = {
  found: false,
  id: "",
  email: "",
  role: "free",
  subscriptionStatus: "free",
  subscriptionExpiresAt: null,
  isRestrictedTrial: false,
  isBanned: false,
  isAdmin: false,
  isPro: false,
  isPremium: false,
  isSilver: false,
  isSilverOnly: false,
  hasValidSubscription: false,
  hasFilterAccess: false,
  canAccessAIInsights: false,
  compareAccess: false,
  tier: "free",
};

function normId(v: unknown): string {
  return String(v ?? "").trim();
}

function normEmail(v: unknown): string {
  return String(v ?? "").trim().toLowerCase();
}

function cacheKeysFor(identity: UserTierIdentity, record?: RawUserRecord | null): string[] {
  const keys = new Set<string>();
  const id = normId(identity.id ?? record?.id);
  const email = normEmail(identity.email ?? record?.email);
  if (id) keys.add(`id:${id}`);
  if (email) keys.add(`email:${email}`);
  return Array.from(keys);
}

function setUserRecordCache(keys: string[], record: RawUserRecord | null, ts: number) {
  for (const key of keys) {
    if (userRecordCache.size >= MAX_CACHE_ENTRIES && !userRecordCache.has(key)) {
      const oldest = userRecordCache.keys().next().value;
      if (oldest) userRecordCache.delete(oldest);
    }
    userRecordCache.set(key, { record, ts });
  }
}

export function computeTierSnapshotFromRecord(
  record: RawUserRecord | null,
  nowMs = Date.now(),
  stale = false
): UserTierSnapshot {
  if (!record) return stale ? { ...GUEST_SNAPSHOT, stale: true } : { ...GUEST_SNAPSHOT };

  const role = String(record.user_role || "free").toLowerCase().trim() || "free";
  const subStatus = String(record.subscription_status || "free").toLowerCase().trim() || "free";
  const isBanned =
    role === "banned" ||
    role === "suspended" ||
    subStatus === "banned" ||
    subStatus === "suspended";

  if (isBanned) {
    return {
      ...GUEST_SNAPSHOT,
      found: true,
      id: normId(record.id),
      email: normEmail(record.email),
      role,
      subscriptionStatus: subStatus,
      subscriptionExpiresAt: record.subscription_expires_at ?? null,
      isBanned: true,
      stale: stale || undefined,
    };
  }

  const expiresAtMs = record.subscription_expires_at
    ? new Date(record.subscription_expires_at).getTime()
    : null;
  const subValid = expiresAtMs === null || Number.isNaN(expiresAtMs) ? true : expiresAtMs > nowMs;

  const isRestrictedTrial = record.is_restricted_trial === true && subValid;
  const isAdmin = role === "admin" || role === "superadmin";
  const isPro = isAdmin || role === "pro" || (subStatus === "pro" && subValid);
  const isPremium =
    isAdmin ||
    isPro ||
    role === "premium" ||
    (subValid &&
      (subStatus === "premium" ||
        subStatus === "active" ||
        subStatus === "trialing")) ||
    isRestrictedTrial;
  const isSilver =
    isPremium ||
    role === "silver" ||
    (subStatus === "silver" && subValid);
  const isSilverOnly =
    !isPremium && (role === "silver" || (subStatus === "silver" && subValid));

  const hasValidSubscription = isAdmin || subValid;
  const hasFilterAccess = isSilver;
  const canAccessAIInsights = isPremium || isSilver;

  let tier: UserTierSnapshot["tier"] = "free";
  if (isAdmin) tier = "admin";
  else if (isPro) tier = "pro";
  else if (isPremium) tier = "premium";
  else if (isSilver) tier = "silver";

  return {
    found: true,
    id: normId(record.id),
    email: normEmail(record.email),
    role,
    subscriptionStatus: subStatus,
    subscriptionExpiresAt: record.subscription_expires_at ?? null,
    isRestrictedTrial,
    isBanned: false,
    isAdmin,
    isPro,
    isPremium,
    isSilver,
    isSilverOnly,
    hasValidSubscription,
    hasFilterAccess,
    canAccessAIInsights,
    compareAccess: isSilver,
    tier,
    ...(stale ? { stale: true } : {}),
  };
}

/**
 * Resolves a user's current role & subscription snapshot from cache (3 min) or PostgreSQL.
 * Strictly isolated per user identity; expiry and banned states are evaluated on every read.
 * Throws on DB failure unless `fallbackToStale` is true and a <24h entry exists.
 */
export async function getUserTierSnapshot(
  sql: any,
  identity: UserTierIdentity,
  opts?: { bypassCache?: boolean; fallbackToStale?: boolean; nowMs?: number }
): Promise<UserTierSnapshot> {
  const id = normId(identity?.id);
  const email = normEmail(identity?.email);
  if (!id && !email) {
    return { ...GUEST_SNAPSHOT };
  }

  const now = opts?.nowMs ?? Date.now();
  const lookupKeys = cacheKeysFor({ id, email });

  if (!opts?.bypassCache) {
    for (const key of lookupKeys) {
      const cached = userRecordCache.get(key);
      if (cached && now - cached.ts < USER_TIER_FRESH_TTL) {
        return computeTierSnapshotFromRecord(cached.record, now, false);
      }
    }
  }

  try {
    let rows: any[];
    if (id && email) {
      rows = await sql`
        SELECT id, email, user_role, subscription_status, subscription_expires_at, is_restricted_trial
        FROM auth_users
        WHERE id = ${id} OR LOWER(email) = ${email}
        LIMIT 1
      `;
    } else if (id) {
      rows = await sql`
        SELECT id, email, user_role, subscription_status, subscription_expires_at, is_restricted_trial
        FROM auth_users
        WHERE id = ${id}
        LIMIT 1
      `;
    } else {
      rows = await sql`
        SELECT id, email, user_role, subscription_status, subscription_expires_at, is_restricted_trial
        FROM auth_users
        WHERE LOWER(email) = ${email}
        LIMIT 1
      `;
    }

    const row = rows?.[0] || null;
    const record: RawUserRecord | null = row
      ? {
          id: normId(row.id),
          email: normEmail(row.email),
          user_role: row.user_role ?? "free",
          subscription_status: row.subscription_status ?? "free",
          subscription_expires_at: row.subscription_expires_at ?? null,
          is_restricted_trial: Boolean(row.is_restricted_trial),
        }
      : null;

    const allKeys = cacheKeysFor({ id, email }, record);
    setUserRecordCache(allKeys, record, now);
    return computeTierSnapshotFromRecord(record, now, false);
  } catch (err) {
    if (opts?.fallbackToStale) {
      for (const key of lookupKeys) {
        const cached = userRecordCache.get(key);
        if (cached && now - cached.ts < USER_TIER_STALE_TTL) {
          return computeTierSnapshotFromRecord(cached.record, now, true);
        }
      }
    }
    throw err;
  }
}

export function getCachedExportUsage(
  userId: string,
  monthKey: string,
  nowMs = Date.now()
): Record<string, number> | null {
  const key = normId(userId);
  if (!key) return null;
  const cached = exportUsageCache.get(key);
  if (cached && cached.monthKey === monthKey && nowMs - cached.ts < USER_TIER_FRESH_TTL) {
    return cached.usage;
  }
  return null;
}

export function setCachedExportUsage(
  userId: string,
  monthKey: string,
  usage: Record<string, number>,
  nowMs = Date.now()
) {
  const key = normId(userId);
  if (!key) return;
  if (exportUsageCache.size >= MAX_CACHE_ENTRIES && !exportUsageCache.has(key)) {
    const oldest = exportUsageCache.keys().next().value;
    if (oldest) exportUsageCache.delete(oldest);
  }
  exportUsageCache.set(key, { usage, monthKey, ts: nowMs });
}

export function invalidateExportUsageCache(userId?: string | null) {
  const key = normId(userId);
  if (!key) {
    exportUsageCache.clear();
    return;
  }
  exportUsageCache.delete(key);
}

/**
 * Immediately clears cached permissions, tier snapshots, and export quotas
 * for a user (call immediately on payments, upgrades, downgrades, bans, or referral rewards).
 */
export function invalidateUserTierCache(identity?: UserTierIdentity) {
  if (!identity || (!normId(identity.id) && !normEmail(identity.email))) {
    userRecordCache.clear();
    exportUsageCache.clear();
    return;
  }

  const targetId = normId(identity.id);
  const targetEmail = normEmail(identity.email);
  const keysToDelete = new Set<string>(cacheKeysFor({ id: targetId, email: targetEmail }));

  // Also evict any cross-referenced id/email entry belonging to this same user
  for (const [key, entry] of userRecordCache.entries()) {
    const recId = normId(entry.record?.id);
    const recEmail = normEmail(entry.record?.email);
    if (
      (targetId && (key === `id:${targetId}` || recId === targetId)) ||
      (targetEmail && (key === `email:${targetEmail}` || recEmail === targetEmail))
    ) {
      keysToDelete.add(key);
      if (recId) keysToDelete.add(`id:${recId}`);
      if (recEmail) keysToDelete.add(`email:${recEmail}`);
    }
  }

  for (const key of keysToDelete) {
    userRecordCache.delete(key);
    if (key.startsWith("id:")) {
      exportUsageCache.delete(key.slice(3));
    }
  }
  if (targetId) exportUsageCache.delete(targetId);
}

export function resetAllUserTierCachesForTests() {
  userRecordCache.clear();
  exportUsageCache.clear();
}


export function createSuspendedResponse() {
  return Response.json(
    {
      code: "ACCOUNT_SUSPENDED",
      error: "ACCOUNT_SUSPENDED",
      message: "Your account has been suspended. Please contact support.",
    },
    {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    }
  );
}
