import { NextResponse } from 'next/server';
import sql from '@/app/api/utils/sql';
import {
  applyMissedScoresToDb,
  syncMissedScoresFromSheet,
} from '@/lib/settlement';
import { isDatabaseOutageError, reportIssueToTelegram } from '@/lib/errorAlert';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

export async function GET() {
  try {
    const result = await syncMissedScoresFromSheet(sql);
    await recordCronHeartbeat(
      sql,
      'sync-missed-scores',
      `processed=${result.rowsProcessed}, updated=${result.scoresUpdated}`
    );
    return NextResponse.json({
      success: true,
      rowsProcessed: result.rowsProcessed,
      scoresUpdated: result.scoresUpdated,
      skipped: result.skipped,
    });
  } catch (error: any) {
    console.error('sync-missed-scores error:', error);
    void reportIssueToTelegram({
      source: 'cron',
      title: isDatabaseOutageError(error)
        ? 'Sync Missed Scores Cron DB Reconnecting'
        : 'Sync Missed Scores Cron Failed',
      message: error?.message || String(error || 'Internal Server Error'),
      path: '/api/cron/sync-missed-scores',
      statusCode: 500,
      details: error?.stack,
    });
    return NextResponse.json(
      { error: error?.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = request.headers.get('Authorization') || request.headers.get('authorization');
    const url = new URL(request.url);
    const secret = url.searchParams.get('secret') || authHeader?.replace(/^Bearer\s+/i, '');
    if (cronSecret && secret !== cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    if (Array.isArray(body?.scores)) {
      const result = await applyMissedScoresToDb(sql, body.scores, {
        forceOverwrite: Boolean(body?.forceOverwrite),
      });
      await recordCronHeartbeat(sql, 'sync-missed-scores', `manualScores=${result.scoresUpdated}`);
      return NextResponse.json({ success: true, ...result });
    }

    const result = await syncMissedScoresFromSheet(sql);
    await recordCronHeartbeat(
      sql,
      'sync-missed-scores',
      `processed=${result.rowsProcessed}, updated=${result.scoresUpdated}`
    );
    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    console.error('POST sync-missed-scores error:', error);
    void reportIssueToTelegram({
      source: 'cron',
      title: isDatabaseOutageError(error)
        ? 'POST Missed Scores Cron DB Reconnecting'
        : 'POST Missed Scores Cron Failed',
      message: error?.message || String(error || 'Internal Server Error'),
      path: '/api/cron/sync-missed-scores',
      statusCode: 500,
      details: error?.stack,
    });
    return NextResponse.json(
      { error: error?.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
