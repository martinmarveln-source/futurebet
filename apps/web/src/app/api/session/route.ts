import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { isDatabaseOutageError, reportIssueToTelegram } from '@/lib/errorAlert';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({
      headers: request.headers,
    });

    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    return NextResponse.json({
      user: session.user,
      session: session.session,
    });
  } catch (err: any) {
    const rawMsg = err?.message || String(err || 'Session lookup failed');
    const outage =
      isDatabaseOutageError(err) ||
      rawMsg.toLowerCase().includes('failed to get session');

    void reportIssueToTelegram({
      source: 'auth',
      severity: outage ? 'critical' : 'warning',
      title: outage ? 'Session Endpoint DB Reconnecting' : 'Session Endpoint Error',
      message: rawMsg,
      path: '/api/session',
      statusCode: outage ? 503 : 500,
    });

    return NextResponse.json(
      {
        code: outage ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR',
        error: outage
          ? 'Session service is temporarily reconnecting. Please try again shortly.'
          : 'Unable to retrieve session right now.',
      },
      { status: outage ? 503 : 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
