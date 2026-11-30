export interface CronJobExpectation {
  jobName: string;
  label: string;
  maxAgeHours: number;
  critical: boolean;
}

export interface StaleCronInfo {
  jobName: string;
  label: string;
  maxAgeHours: number;
  ageHours: number;
  critical: boolean;
  lastSuccessAt: string;
  lastDetails?: string | null;
}

export interface CronHeartbeatCheckResult {
  available: boolean;
  overdue: StaleCronInfo[];
  criticalOverdue: StaleCronInfo[];
  awaitingFirstRun: CronJobExpectation[];
  healthy: StaleCronInfo[];
}

export const DEFAULT_MONITORED_CRONS: CronJobExpectation[] = [
  { jobName: "sync-matches", label: "Matches Sync", maxAgeHours: 14, critical: true },
  { jobName: "sync-missed-scores", label: "Missed FT Scores", maxAgeHours: 14, critical: true },
  { jobName: "sync-live-odds", label: "Live Odds Sync", maxAgeHours: 14, critical: false },
  { jobName: "sync-league-table", label: "League Table Sync", maxAgeHours: 26, critical: false },
  { jobName: "sync-sandbox", label: "Sandbox Archive Sync", maxAgeHours: 26, critical: false },
  { jobName: "generate-vip-picks", label: "VIP Picks Generator", maxAgeHours: 26, critical: false },
];

/**
 * Records a successful cron execution timestamp into cron_heartbeats.
 * Best-effort: logs warnings instead of throwing if migrations have not yet created the table.
 */
export async function recordCronHeartbeat(
  sql: any,
  jobName: string,
  details?: string
): Promise<boolean> {
  try {
    const cleanDetails = details ? String(details).slice(0, 300) : null;
    await sql`
      INSERT INTO cron_heartbeats (job_name, last_success_at, last_status, last_details, updated_at)
      VALUES (${jobName}, NOW(), 'ok', ${cleanDetails}, NOW())
      ON CONFLICT (job_name) DO UPDATE SET
        last_success_at = NOW(),
        last_status = 'ok',
        last_details = EXCLUDED.last_details,
        updated_at = NOW()
    `;
    return true;
  } catch (err: any) {
    console.warn(`[CronHeartbeat] Could not record heartbeat for ${jobName}:`, err?.message);
    return false;
  }
}

/**
 * Evaluates monitored crons against their last recorded success timestamp.
 */
export async function checkStaleCronHeartbeats(
  sql: any,
  expectations: CronJobExpectation[] = DEFAULT_MONITORED_CRONS,
  nowMs: number = Date.now()
): Promise<CronHeartbeatCheckResult> {
  try {
    const rows = await sql`
      SELECT job_name, last_success_at, last_status, last_details
      FROM cron_heartbeats
    `;
    const byName = new Map<string, any>();
    for (const row of rows || []) {
      if (row?.job_name) byName.set(String(row.job_name), row);
    }

    const overdue: StaleCronInfo[] = [];
    const criticalOverdue: StaleCronInfo[] = [];
    const awaitingFirstRun: CronJobExpectation[] = [];
    const healthy: StaleCronInfo[] = [];

    for (const exp of expectations) {
      const row = byName.get(exp.jobName);
      if (!row?.last_success_at) {
        awaitingFirstRun.push(exp);
        continue;
      }

      const lastMs = new Date(row.last_success_at).getTime();
      if (!Number.isFinite(lastMs)) {
        awaitingFirstRun.push(exp);
        continue;
      }

      const ageHours = Math.max(0, Number(((nowMs - lastMs) / (60 * 60 * 1000)).toFixed(1)));
      const info: StaleCronInfo = {
        jobName: exp.jobName,
        label: exp.label,
        maxAgeHours: exp.maxAgeHours,
        ageHours,
        critical: exp.critical,
        lastSuccessAt: new Date(lastMs).toISOString(),
        lastDetails: row.last_details || null,
      };

      if (ageHours > exp.maxAgeHours) {
        overdue.push(info);
        if (exp.critical) criticalOverdue.push(info);
      } else {
        healthy.push(info);
      }
    }

    return {
      available: true,
      overdue,
      criticalOverdue,
      awaitingFirstRun,
      healthy,
    };
  } catch (err: any) {
    console.warn("[CronHeartbeat] Heartbeat check skipped:", err?.message);
    return {
      available: false,
      overdue: [],
      criticalOverdue: [],
      awaitingFirstRun: [],
      healthy: [],
    };
  }
}
