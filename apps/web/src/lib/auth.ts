/**
 * ⚠ DO NOT REWRITE THIS FILE ⚠
 *
 * Shipped v2 better-auth configuration. The hooks.before middleware (backfills
 * `name` from email), bearer() plugin (mobile Authorization: Bearer flow),
 * trustedOrigins list, and socialProviders block are ALL load-bearing. A prior
 * AI removed the name backfill and broke every signup with [body.name]
 * validation errors. DO NOT simplify this config without understanding why each
 * piece is present.
 *
 *   Safe:   add user fields to `user.additionalFields`, tune session options.
 *   Unsafe: removing hooks.before, the bearer plugin, or trustedOrigins;
 *           changing cookie attributes (sameSite:'none' is required for
 *           mobile iframes); changing the database pool; hand-editing the
 *           socialProviders block (the platform injects the OAuth credentials
 *           via env vars when a provider is enabled in project settings).
 */
import { Pool, neonConfig } from '@neondatabase/serverless';
import { argon2Verify } from 'argon2-wasm-edge';
import { betterAuth } from 'better-auth';
import { createAuthMiddleware, APIError } from 'better-auth/api';
import { verifyPassword } from 'better-auth/crypto';
import { bearer } from 'better-auth/plugins';
import ws from 'ws';
import crypto from 'crypto';

neonConfig.webSocketConstructor = ws;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Prevent unhandled 'error' events on idle Neon WebSocket clients from crashing Node.js
pool.on('error', (err) => {
  console.error('[AUTH DB Pool] Idle client error:', err);
});

// Origins we accept auth requests from. Include every URL the app may be
// served under so better-auth's CSRF check doesn't reject legitimate requests
// as "Invalid origin". The request's own origin + known sandbox / published
// URLs + the mobile iframe proxy URL are all listed here.
//
// BETTER_AUTH_TRUSTED_ORIGINS is a comma-separated list the platform sets at
// publish time to every attached free-host + custom domain. Without it, only
// the first published URL (historically the free host) is trusted and signup
// on a custom domain returns INVALID_ORIGIN after domain attach.
const trustedOrigins = Array.from(
  new Set(
    [
      process.env.BETTER_AUTH_URL,
      process.env.EXPO_PUBLIC_PROXY_BASE_URL,
      process.env.NEXT_PUBLIC_CREATE_BASE_URL,
      process.env.NEXT_PUBLIC_CREATE_HOST
        ? `https://${process.env.NEXT_PUBLIC_CREATE_HOST}`
        : null,
      ...(process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ].filter((v): v is string => Boolean(v))
  )
);

// Social providers self-activate when the platform has injected their OAuth
// credentials (set in project settings → Authentication, pushed in as env
// vars). A provider with missing credentials is simply not registered, so the
// corresponding sign-in button never reaches a half-configured backend.
const socialProviders = {
  ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        },
      }
    : {}),
  ...(process.env.APPLE_CLIENT_ID && process.env.APPLE_CLIENT_SECRET
    ? {
        apple: {
          clientId: process.env.APPLE_CLIENT_ID,
          clientSecret: process.env.APPLE_CLIENT_SECRET,
          // Required to verify the identity token from native "Sign in with
          // Apple"; harmless when only web is used.
          ...(process.env.APPLE_APP_BUNDLE_IDENTIFIER
            ? {
                appBundleIdentifier: process.env.APPLE_APP_BUNDLE_IDENTIFIER,
              }
            : {}),
        },
      }
    : {}),
};

async function verifyCompatiblePassword({
  hash,
  password,
}: {
  hash: string;
  password: string;
}) {
  if (hash.startsWith('$argon2')) {
    return argon2Verify({
      hash,
      password,
    });
  }

  return verifyPassword({
    hash,
    password,
  });
}
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

export const auth = betterAuth({
  database: pool,
  trustedOrigins,
  socialProviders,
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    password: {
      verify: verifyCompatiblePassword,
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url, token }, request) => {
      try {
        console.log(`[AUTH] Attempting to send verification email to ${user.email} from noreply@futurebet.com.ng...`);
        const { data, error } = await resend.emails.send({
          from: 'FutureBet <noreply@futurebet.com.ng>',
          to: user.email,
          subject: 'Verify your email address - FutureBet',
          html: `<p>Hi ${user.name || 'there'},</p>
                 <p>Thanks for signing up for FutureBet! Please verify your email by clicking the link below:</p>
                 <p><a href="${url}">Verify my email</a></p>
                 <p>If you didn't request this, you can ignore this email.</p>`,
        });

        if (error) {
          console.error('[AUTH] Resend API Error:', error);
        } else {
          console.log('[AUTH] Resend API Success:', data);
        }
      } catch (err) {
        console.error('[AUTH] Unhandled error during sendVerificationEmail:', err);
      }
    },
  },
  hooks: {
    // better-auth's /sign-up/email schema requires `name`. Generated user apps
    // often collect only email+password, so backfill a name from the email
    // local-part to keep signup working without a visible name field.
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/sign-up/email') return;
      const body = ctx.body as { email?: unknown; name?: unknown } | undefined;
      if (!body || typeof body.email !== 'string') return;
      
      const email = body.email.toLowerCase();

      // --- 1. BLOCK DISPOSABLE EMAILS ---
      const disposableDomains = [
        'mailinator.com', '10minutemail.com', 'tempmail.com', 'yopmail.com', 
        'guerrillamail.com', 'throwawaymail.com', 'sharklasers.com', 'dispostable.com',
        'temp-mail.org', 'tempmail.net'
      ];
      const domain = email.split('@')[1];
      if (disposableDomains.includes(domain)) {
        throw new APIError('BAD_REQUEST', {
          message: 'Disposable email addresses are not allowed. Please use a valid email.'
        });
      }

      // --- 2. IP RATE LIMITING (Max 3 signups per hour per IP) ---
      let ip = ctx.request?.headers.get('x-forwarded-for') || 
               ctx.request?.headers.get('x-real-ip') || 
               'unknown';
      // If multiple IPs are present, use the first one
      if (ip.includes(',')) ip = ip.split(',')[0].trim();

      if (ip !== 'unknown' && ip !== '127.0.0.1' && ip !== '::1') {
        try {
          const recentSignups = await pool.query(
            `SELECT COUNT(*) FROM signup_ips WHERE ip_address = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
            [ip]
          );
          if (parseInt(recentSignups.rows[0].count, 10) >= 3) {
             throw new APIError('TOO_MANY_REQUESTS', {
               message: 'Too many signups from this IP. Please try again later.'
             });
          }
          // Log the IP
          await pool.query('INSERT INTO signup_ips (ip_address) VALUES ($1)', [ip]);
        } catch (err) {
           if (err instanceof APIError) throw err;
           console.error("Error in IP tracking:", err);
        }
      }

      // --- 3. AUTO-FILL NAME ---
      if (typeof body.name === 'string' && body.name.trim().length > 0) return;
      const derived = email.split('@')[0];
      body.name = derived && derived.length > 0 ? derived : 'User';
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== '/sign-up/email') return;
      const body = ctx.body as { email?: unknown };
      if (!body || typeof body.email !== 'string') return;
      const email = body.email;

      // Create a unique referral code for this user
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      const randomPart = Array.from({ length: 5 })
        .map(() => chars.charAt(Math.floor(Math.random() * chars.length)))
        .join('');
      const referralCode = `FB-${new Date().getFullYear()}-${randomPart}`;
      
      // Get ref cookie if it exists
      const cookies = ctx.request?.headers.get('cookie') || '';
      const match = cookies.match(/fb_ref_code=([^;]+)/);
      const referrerCode = match ? match[1] : null;

      try {
        const newUserRes = await pool.query('SELECT id FROM auth_users WHERE email = $1', [email]);
        if (newUserRes.rows.length > 0) {
          const newUserId = newUserRes.rows[0].id;

          // Always grant 7-day full premium trial and set referral_code
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
          await pool.query(
            'UPDATE auth_users SET referral_code = $1, subscription_status = $2, is_restricted_trial = false, subscription_expires_at = $3 WHERE id = $4', 
            [referralCode, 'premium', expiresAt, newUserId]
          );

          if (referrerCode) {
            // Find referrer user
            const referrerRes = await pool.query('SELECT id FROM auth_users WHERE referral_code = $1', [referrerCode]);
            if (referrerRes.rows.length > 0) {
              const referrerId = referrerRes.rows[0].id;
              // Record the referral
              await pool.query(
                'INSERT INTO referrals (referrer_id, referred_user_id, status) VALUES ($1, $2, $3)',
                [referrerId, newUserId, 'PENDING_REWARD']
              );
            }
          }
        }
      } catch (err) {
        console.error('Error in auth hooks.after setting up referrals:', err);
      }
    }),
  },
  advanced: {
    ipAddress: {
      ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip'],
    },
    cookiePrefix: 'better-auth',
    defaultCookieAttributes: {
      sameSite: 'none', // Required for iframes
      secure: true,
      httpOnly: true,
      path: '/',
    },
    cookies: {
      sessionToken: {
        attributes: {
          sameSite: 'none', // Required for iframes
          secure: true,
        },
      },
    },
  },
  session: {
    modelName: 'auth_sessions',
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60,
    },
  },
  account: {
    modelName: 'auth_accounts',
  },
  verification: {
    modelName: 'auth_verification_token',
  },
  user: {
    modelName: 'auth_users',
    additionalFields: {
      image: { type: 'string', required: false },
      subscription_status: { type: 'string', required: false },
      subscription_expires_at: { type: 'date', required: false },
      user_role: { type: 'string', required: false },
      first_name: { type: 'string', required: false },
      last_name: { type: 'string', required: false },
      username: { type: 'string', required: false },
      referral_code: { type: 'string', required: false },
      is_restricted_trial: { type: 'boolean', required: false },
    },
  },
  // Enable Authorization: Bearer <session-token> so mobile apps (which can't
  // carry cookies through a WebView) authenticate API calls with the token
  // returned from /api/auth/token.
  plugins: [bearer()],
});

export type Session = typeof auth.$Infer.Session;
