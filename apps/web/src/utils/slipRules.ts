/**
 * Pure, client- and server-safe accumulator staking and 48-hour postponed-match rules.
 */

export const OVERDUE_POSTPONED_HOURS = 48;

/**
 * Bankroll-safe odds-tiered Naira stake for Multi-Bet accumulators and Portfolio Tracker tickets.
 * Lower-odds slips stake ₦1,000, scaling smoothly down as odds & variance climb, down to ₦100 for 5,000x+.
 */
export function getTieredStakeForOdds(odds: number): number {
  const o = Number(odds);
  if (!Number.isFinite(o) || o <= 0) return 1000;
  if (o >= 5000) return 100;
  if (o >= 1000) return 200;
  if (o >= 100) return 300;
  if (o >= 15) return 500;
  return 1000;
}

/**
 * Normalizes a persisted slip's stake so legacy slips saved with flat ₦1,000 on high-odds tiers
 * automatically adopt the appropriate tiered stake while preserving custom user-edited stakes when lower/different.
 */
export function resolveSlipStake(odds: number, existingStake?: number | null): number {
  const recommended = getTieredStakeForOdds(odds);
  const raw = Number(existingStake);
  if (!Number.isFinite(raw) || raw <= 0) return recommended;
  if (raw === 1000 && recommended < 1000) return recommended;
  return raw;
}

/** Normalize date value into YYYY-MM-DD cleanly without external deps. */
export function normalizeDateISO(val: unknown): string {
  if (!val) return "";
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? "" : val.toISOString().slice(0, 10);
  }
  const trimmed = String(val).trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);

  const slash = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) {
    const a = Number(slash[1]);
    const b = Number(slash[2]);
    const y = slash[3];
    // Handle MM/DD/YYYY (default sheet format) and fall back to DD/MM/YYYY if first segment > 12
    const m = a > 12 ? b : a;
    const d = a > 12 ? a : b;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  try {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  } catch {
    // ignore invalid dates
  }
  return "";
}

/**
 * Parse match kickoff date + time in Africa/Lagos (+01:00, no DST) into epoch milliseconds.
 * When match time is absent/unparseable, conservatively defaults to 23:59 WAT on the match date.
 */
export function parseMatchKickoffMs(dateVal: unknown, timeVal?: unknown): number | null {
  const dateISO = normalizeDateISO(dateVal);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return null;

  let hours = 23;
  let minutes = 59;

  const rawTime = String(timeVal ?? "").trim();
  if (rawTime && !/^(tbd|tba|postponed|pstp|canc|n\/a|#n\/a)$/i.test(rawTime)) {
    const ampmMatch = rawTime.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);
    if (ampmMatch) {
      let h = Number(ampmMatch[1]);
      const m = Number(ampmMatch[2]);
      const suffix = (ampmMatch[3] || "").toLowerCase();
      if (suffix === "pm" && h < 12) h += 12;
      if (suffix === "am" && h === 12) h = 0;
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
        hours = h;
        minutes = m;
      }
    }
  }

  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");
  const ms = Date.parse(`${dateISO}T${hh}:${mm}:00+01:00`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Returns true once `thresholdHours` (default 48h) have elapsed since scheduled kickoff
 * without an official score/outcome being recorded.
 */
export function isMatchOverduePostponed(
  dateVal: unknown,
  timeVal?: unknown,
  thresholdHours: number = OVERDUE_POSTPONED_HOURS,
  nowMs: number = Date.now()
): boolean {
  const koMs = parseMatchKickoffMs(dateVal, timeVal);
  if (koMs === null) return false;
  return nowMs - koMs >= thresholdHours * 3600 * 1000;
}
