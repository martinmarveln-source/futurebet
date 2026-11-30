/**
 * Centralized, idempotent database schema migrations for FutureBet.
 * Run explicitly via `/api/db/migrate` (admin/CRON_SECRET protected) on deploy
 * instead of executing DDL inside user-facing API requests or frequent crons.
 */
export async function runAllMigrations(sql: any): Promise<{ applied: string[] }> {
  const applied: string[] = [];

  await sql`
    CREATE TABLE IF NOT EXISTS matches_cache (
      id BIGSERIAL PRIMARY KEY,
      match_date DATE,
      match_time TEXT,
      country TEXT,
      league TEXT,
      home_team TEXT,
      away_team TEXT,
      match_label TEXT,
      guide TEXT,
      tips TEXT,
      chance NUMERIC,
      rating NUMERIC,
      prediction_validation TEXT,
      home_win NUMERIC,
      draw_prob NUMERIC,
      away_win NUMERIC,
      gg NUMERIC,
      ng NUMERIC,
      ov25 NUMERIC,
      un25 NUMERIC,
      ft_score TEXT,
      flag TEXT,
      raw_data JSONB,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(match_date, home_team, away_team)
    )
  `;
  try {
    await sql`ALTER TABLE matches_cache ADD COLUMN IF NOT EXISTS season TEXT`;
  } catch {
    // ignore if column already exists
  }
  await sql`CREATE INDEX IF NOT EXISTS idx_matches_home_team ON matches_cache(home_team)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_matches_away_team ON matches_cache(away_team)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_matches_league ON matches_cache(league)`;
  applied.push("matches_cache");

  await sql`
    CREATE TABLE IF NOT EXISTS league_table_cache (
      id BIGSERIAL PRIMARY KEY,
      country TEXT NOT NULL,
      league TEXT NOT NULL,
      team TEXT NOT NULL,
      sn TEXT,
      gp TEXT,
      win TEXT,
      draw TEXT,
      lost TEXT,
      gs TEXT,
      gc TEXT,
      gd TEXT,
      pts TEXT,
      ppg TEXT,
      win_rate TEXT,
      market_stats JSONB DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(country, league, team)
    )
  `;
  await sql`ALTER TABLE league_table_cache ADD COLUMN IF NOT EXISTS market_stats JSONB DEFAULT '{}'::jsonb`;
  applied.push("league_table_cache");

  await sql`
    CREATE TABLE IF NOT EXISTS live_odds_cache (
      id BIGSERIAL PRIMARY KEY,
      raw_data JSONB NOT NULL,
      synced_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `;
  applied.push("live_odds_cache");

  await sql`
    CREATE TABLE IF NOT EXISTS sandbox_archive (
      id BIGSERIAL PRIMARY KEY,
      match_date TIMESTAMPTZ,
      home_team TEXT NOT NULL DEFAULT 'Unknown',
      away_team TEXT NOT NULL DEFAULT 'Unknown',
      league TEXT DEFAULT 'Unknown',
      model_chance NUMERIC,
      model_rating NUMERIC,
      algorithm_pick TEXT NOT NULL,
      ft_result TEXT,
      is_win BOOLEAN,
      raw_data JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(match_date, home_team, away_team, algorithm_pick)
    )
  `;
  applied.push("sandbox_archive");

  await sql`
    CREATE TABLE IF NOT EXISTS curated_multi_bet_history (
      id TEXT PRIMARY KEY,
      preset_tier TEXT NOT NULL,
      scope TEXT NOT NULL,
      title TEXT NOT NULL,
      target_odds TEXT NOT NULL,
      combined_odds NUMERIC NOT NULL,
      confidence INTEGER NOT NULL,
      stake NUMERIC DEFAULT 1000,
      potential_win NUMERIC,
      status TEXT DEFAULT 'pending',
      matches JSONB NOT NULL,
      created_date DATE DEFAULT CURRENT_DATE,
      settled_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE curated_multi_bet_history ADD COLUMN IF NOT EXISTS booking_codes JSONB DEFAULT '{}'::jsonb`;
  await sql`ALTER TABLE curated_multi_bet_history ADD COLUMN IF NOT EXISTS admin_trimmed BOOLEAN DEFAULT FALSE`;
  applied.push("curated_multi_bet_history");

  await sql`
    CREATE TABLE IF NOT EXISTS curated_excluded_matches (
      slip_id TEXT NOT NULL,
      match_name TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (slip_id, match_name)
    )
  `;
  applied.push("curated_excluded_matches");

  await sql`
    CREATE TABLE IF NOT EXISTS futurebet_booking_codes (
      code TEXT PRIMARY KEY,
      slip_id TEXT,
      bookmaker TEXT,
      total_odds NUMERIC,
      match_count INT,
      is_verified_native BOOLEAN DEFAULT false,
      native_codes JSONB DEFAULT '{}'::jsonb,
      payload JSONB,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS slip_id TEXT`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS bookmaker TEXT`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS total_odds NUMERIC`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS match_count INT`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS is_verified_native BOOLEAN DEFAULT false`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS native_codes JSONB DEFAULT '{}'::jsonb`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS payload JSONB`;
  await sql`ALTER TABLE futurebet_booking_codes ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()`;
  applied.push("futurebet_booking_codes");

  await sql`
    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY,
      favorite_leagues TEXT[],
      default_chance_threshold NUMERIC,
      default_rating_threshold NUMERIC,
      favorite_markets TEXT[],
      telegram_bot_token TEXT,
      telegram_chat_id TEXT,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`
    ALTER TABLE user_preferences
      ADD COLUMN IF NOT EXISTS alert_enabled        BOOLEAN  DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS alert_send_time      TEXT     DEFAULT '08:00',
      ADD COLUMN IF NOT EXISTS alert_min_chance     NUMERIC  DEFAULT 60,
      ADD COLUMN IF NOT EXISTS alert_min_rating     NUMERIC  DEFAULT 50,
      ADD COLUMN IF NOT EXISTS alert_min_odds       NUMERIC  DEFAULT 1.0,
      ADD COLUMN IF NOT EXISTS alert_min_hist_rate  NUMERIC  DEFAULT 0,
      ADD COLUMN IF NOT EXISTS alert_markets        TEXT[]   DEFAULT ARRAY['homeWin','draw','awayWin'],
      ADD COLUMN IF NOT EXISTS alert_pick_type      TEXT     DEFAULT 'all',
      ADD COLUMN IF NOT EXISTS alert_max_matches    INT      DEFAULT 10,
      ADD COLUMN IF NOT EXISTS telegram_link_token  TEXT
  `;
  applied.push("user_preferences");

  await sql`
    CREATE TABLE IF NOT EXISTS user_picks_log (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      match_id TEXT NOT NULL DEFAULT '',
      match_name TEXT NOT NULL,
      match_date TEXT NOT NULL,
      league TEXT NOT NULL DEFAULT '',
      market TEXT NOT NULL,
      selection TEXT NOT NULL,
      odds NUMERIC(6,2),
      chance INT,
      rating INT,
      result TEXT NOT NULL DEFAULT 'Pending',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;
  try {
    await sql`ALTER TABLE user_picks_log ALTER COLUMN user_id TYPE TEXT USING user_id::text`;
  } catch {
    // already TEXT
  }
  await sql`CREATE INDEX IF NOT EXISTS idx_picks_user ON user_picks_log(user_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_picks_date ON user_picks_log(match_date)`;
  applied.push("user_picks_log");

  await sql`
    CREATE TABLE IF NOT EXISTS ai_insight_logs (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      match_id TEXT NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    )
  `;
  applied.push("ai_insight_logs");

  await sql`
    CREATE TABLE IF NOT EXISTS export_usage (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      export_type TEXT NOT NULL,
      month_key TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, export_type, month_key)
    )
  `;
  applied.push("export_usage");

  await sql`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id BIGSERIAL PRIMARY KEY,
      user_id UUID NOT NULL,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, endpoint)
    )
  `;
  applied.push("push_subscriptions");

  await sql`
    CREATE TABLE IF NOT EXISTS admin_bot_conversations (
      id BIGSERIAL PRIMARY KEY,
      admin_user_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'New Analysis Chat',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_bot_messages (
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL REFERENCES admin_bot_conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      model_used TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  applied.push("admin_bot_tables");

  await sql`
    CREATE TABLE IF NOT EXISTS cron_heartbeats (
      job_name TEXT PRIMARY KEY,
      last_success_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_status TEXT NOT NULL DEFAULT 'ok',
      last_details TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  applied.push("cron_heartbeats");

  return { applied };
}
