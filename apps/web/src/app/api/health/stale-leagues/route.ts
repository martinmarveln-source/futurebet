import sql from '@/app/api/utils/sql';
import { NextResponse } from 'next/server';
import { isDatabaseOutageError, reportIssueToTelegram } from '@/lib/errorAlert';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const STALE_LEAGUES_CACHE_TTL = 30 * 60 * 1000;
let staleLeaguesCache: { payload: any; ts: number } | null = null;

export async function GET() {
  try {
    const now = Date.now();
    if (staleLeaguesCache && now - staleLeaguesCache.ts < STALE_LEAGUES_CACHE_TTL) {
      return NextResponse.json(staleLeaguesCache.payload, {
        headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=1800" },
      });
    }

    // Check for leagues where the most recent update is older than 3 days (72 hours)
    const staleThreshold = new Date();
    staleThreshold.setHours(staleThreshold.getHours() - 72);

    const [rows, totalLeaguesRow] = await Promise.all([
      sql`
        SELECT 
          country, 
          league, 
          MAX(updated_at) as last_updated
        FROM league_table_cache
        GROUP BY country, league
        HAVING MAX(updated_at) < ${staleThreshold}
        ORDER BY last_updated ASC
      `,
      sql`
        SELECT COUNT(DISTINCT league) as total FROM league_table_cache
      `,
    ]);

    const payload = {
      success: true,
      staleLeagues: rows.map((r: any) => ({
        country: r.country,
        league: r.league,
        lastUpdated: r.last_updated,
      })),
      totalLeagues: Number(totalLeaguesRow[0]?.total || 0),
    };
    staleLeaguesCache = { payload, ts: Date.now() };

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "public, s-maxage=900, stale-while-revalidate=1800" },
    });
  } catch (error: any) {
    console.error('Error checking stale leagues:', error);
    const outage = isDatabaseOutageError(error);
    void reportIssueToTelegram({
      source: 'server',
      title: outage ? 'Stale Leagues Check DB Reconnecting' : 'Stale Leagues Check Error',
      message: error?.message || String(error || 'Stale leagues query error'),
      path: '/api/health/stale-leagues',
      statusCode: outage ? 503 : 500,
    });
    if (staleLeaguesCache?.payload) {
      return NextResponse.json(staleLeaguesCache.payload, {
        headers: { "Cache-Control": "public, s-maxage=120" },
      });
    }
    return NextResponse.json(
      {
        success: false,
        code: outage ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR',
        error: outage ? 'Stats health check is temporarily reconnecting.' : 'Unable to check stats health right now.',
      },
      { status: outage ? 503 : 500 }
    );
  }
}
