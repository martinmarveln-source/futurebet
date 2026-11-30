import sql from '@/app/api/utils/sql';
import { auth } from '@/auth';
import {
  applyMissedScoresToDb,
  syncMissedScoresFromSheet,
} from '@/lib/settlement';
import { isDatabaseOutageError, reportIssueToTelegram } from '@/lib/errorAlert';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

async function isAuthorizedAdminOrCron(req: Request): Promise<boolean> {
  const { searchParams } = new URL(req.url);
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  const secret = searchParams.get('secret') || authHeader?.replace(/^Bearer\s+/i, '');
  if (cronSecret && (secret === cronSecret || authHeader === cronSecret || authHeader === `Bearer ${cronSecret}`)) {
    return true;
  }
  try {
    const session = await auth();
    if (!session?.user?.id) return false;
    const [u] = await sql`SELECT user_role FROM auth_users WHERE id = ${session.user.id} LIMIT 1`;
    return String(u?.user_role || '').toLowerCase() === 'admin';
  } catch {
    return false;
  }
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const format = searchParams.get('format') || 'csv';
    const limit = Number(searchParams.get('limit')) || 500;
    const shouldSync = searchParams.get('sync') === '1' || searchParams.get('apply') === '1';

    if (shouldSync) {
      if (!(await isAuthorizedAdminOrCron(req))) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const syncRes = await syncMissedScoresFromSheet(sql);
      return new Response(JSON.stringify(syncRes), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Get past matches (Lagos date) missing a valid final score
    const rows = await sql`
      SELECT 
        match_date, 
        match_time,
        country, 
        league,
        home_team, 
        away_team, 
        match_label, 
        guide, 
        chance,
        '' as ft_score
      FROM matches_cache
      WHERE match_date < (NOW() AT TIME ZONE 'Africa/Lagos')::date
        AND (
          ft_score IS NULL
          OR trim(ft_score) = ''
          OR trim(ft_score) = '#N/A'
          OR ft_score !~ '^[0-9]+\\s*[:\\-]\\s*[0-9]+$'
        )
      ORDER BY match_date DESC, match_time DESC
      LIMIT ${limit}
    `;

    if (format === 'json') {
      return new Response(JSON.stringify({ success: true, count: rows.length, data: rows }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Default to CSV so Google Sheets IMPORTDATA can read it easily
    const header = ['match_date', 'match_time', 'country', 'league', 'home_team', 'away_team', 'match_label', 'guide', 'chance', 'ft_score'];
    const csvRows = [header.join(',')];
    
    for (const row of rows) {
      const csvRow = header.map(col => {
        let val = row[col] === null || row[col] === undefined ? '' : String(row[col]);
        if (val.includes(',') || val.includes('"')) {
          val = `"${val.replace(/"/g, '""')}"`;
        }
        return val;
      });
      csvRows.push(csvRow.join(','));
    }

    return new Response(csvRows.join('\n'), {
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': 'attachment; filename="missing-scores.csv"'
      }
    });
  } catch (error: any) {
    console.error('Error fetching missing scores:', error);
    void reportIssueToTelegram({
      source: 'cron',
      title: isDatabaseOutageError(error)
        ? 'Missing Scores Cron DB Reconnecting'
        : 'Missing Scores Cron Failed',
      message: error?.message || String(error || 'Internal Server Error'),
      path: '/api/cron/missing-scores',
      statusCode: 500,
      details: error?.stack,
    });
    return new Response('Internal Server Error', { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    if (!(await isAuthorizedAdminOrCron(req))) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}));
    if (Array.isArray(body?.scores)) {
      const result = await applyMissedScoresToDb(sql, body.scores, {
        forceOverwrite: Boolean(body?.forceOverwrite),
      });
      return Response.json({ success: true, ...result });
    }
    const sheetResult = await syncMissedScoresFromSheet(sql);
    return Response.json({ success: true, ...sheetResult });
  } catch (error: any) {
    console.error('POST /api/cron/missing-scores error:', error);
    void reportIssueToTelegram({
      source: 'cron',
      title: isDatabaseOutageError(error)
        ? 'POST Missing Scores Cron DB Reconnecting'
        : 'POST Missing Scores Cron Failed',
      message: error?.message || String(error || 'Internal Server Error'),
      path: '/api/cron/missing-scores',
      statusCode: 500,
      details: error?.stack,
    });
    return Response.json({ error: error?.message || 'Internal Server Error' }, { status: 500 });
  }
}
