'use strict';

const crypto = require('node:crypto');
const { getDb, seedFoodsForUser } = require('./db');
const { hashToken, randomToken } = require('./crypto');

const SESSION_TTL_DAYS = 30;
const COOKIE_NAME = 'ls_session';

const isProd = () => process.env.NODE_ENV === 'production';

/** Create an account and seed its food list (the original app's
 *  built-in foods — see src/seed.js). */
function createUser(email) {
  const db = getDb();
  const info = db.prepare('INSERT INTO users (email) VALUES (?)').run(email);
  const user = getUserById(info.lastInsertRowid);
  seedFoodsForUser(db, user.id);
  return user;
}

/* ------------------------------------------------------------------ */
/* Passwordless sign-in: emailed one-time codes — the same design    */
/* as MyCashDot's (see that repo's src/auth.js for the long version).*/
/*                                                                   */
/* There are no passwords in LicketySplit. A user enters their       */
/* email, we email a 6-digit code, they type it back. Signup and     */
/* login are the same flow: the account is created at the moment a   */
/* code verifies for an email we have never seen.                    */
/*                                                                   */
/* Abuse controls (this flow IS the credential, so these are the     */
/* security core):                                                   */
/*   - only an HMAC-SHA256 hash of the code is stored, keyed by a    */
/*     server secret, so a database copy alone cannot recover codes  */
/*   - codes expire in 10 minutes and are single-use                 */
/*   - at most 5 verify attempts per code, then the code is dead     */
/*   - requesting a new code supersedes every earlier unused one     */
/*   - 60-second cooldown between code requests per email, and at    */
/*     most 5 code requests per email per hour (plus per-IP rate    */
/*     limiters on the endpoints in server.js)                       */
/*   - request-code answers identically whether or not the email     */
/*     has an account, so it cannot be used to enumerate users       */
/* ------------------------------------------------------------------ */

const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
const LOGIN_CODE_COOLDOWN_MS = 60 * 1000;
const LOGIN_CODE_MAX_PER_HOUR = 5;
const LOGIN_CODE_MAX_ATTEMPTS = 5;

/** The secret that keys every login-code hash (see hashLoginCode). */
function codeHashSecret() {
  // Production FAILS CLOSED without a real secret — a public
  // fallback would make every stored code hash brute-forceable
  // offline from a database copy. Outside production a constant
  // stays, so local dev and the tests need no setup.
  const secret = process.env.CODE_HASH_SECRET;
  if (secret) return secret;
  if (isProd()) {
    throw new Error(
      'CODE_HASH_SECRET must be set in production — ' +
        'refusing to hash sign-in codes with a public fallback secret.'
    );
  }
  return 'licketysplit-dev-only-code-secret';
}

/** Boot-time check (server start): in production, refuse to run at
 *  all without a real code-hash secret — see codeHashSecret. */
function assertCodeSecretConfigured() {
  codeHashSecret(); // throws in production when no secret is set
  return true;
}

/** The stored form of a login code: HMAC-SHA256 of "email:code",
 *  keyed by the server secret. The code itself is never stored, and
 *  binding the email in means a hash lifted from one account's row
 *  cannot be replayed against another. */
function hashLoginCode(email, code) {
  return crypto.createHmac('sha256', codeHashSecret()).update(`${email}:${code}`).digest('hex');
}

/**
 * Issue a login code for an email (account or not — the caller
 * cannot tell the difference). Returns { issued: true, code } or
 * { issued: false, reason: 'cooldown' | 'hourly_cap' }; on a
 * refusal the previously issued code (if still live) remains valid.
 */
function requestLoginCode(email) {
  const db = getDb();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const last = db
    .prepare('SELECT created_at FROM login_codes WHERE email = ? ORDER BY id DESC LIMIT 1')
    .get(email);
  if (last && now - Date.parse(last.created_at) < LOGIN_CODE_COOLDOWN_MS) {
    return { issued: false, reason: 'cooldown' };
  }
  const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM login_codes WHERE email = ? AND created_at > ?')
    .get(email, hourAgo);
  if (n >= LOGIN_CODE_MAX_PER_HOUR) {
    return { issued: false, reason: 'hourly_cap' };
  }

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const expires = new Date(now + LOGIN_CODE_TTL_MS).toISOString();
  db.transaction(() => {
    // A new code supersedes every earlier unused one for this email.
    db.prepare('UPDATE login_codes SET used_at = ? WHERE email = ? AND used_at IS NULL').run(nowIso, email);
    db.prepare(
      'INSERT INTO login_codes (email, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ).run(email, hashLoginCode(email, code), nowIso, expires);
    // Prune history older than a day (recent rows feed the hourly cap).
    db.prepare('DELETE FROM login_codes WHERE created_at < ?').run(
      new Date(now - 24 * 60 * 60 * 1000).toISOString()
    );
  })();
  return { issued: true, code };
}

/**
 * Verify a login code. On success returns { user, created } —
 * creating the account if this email has never signed in. Every
 * failure returns null; the caller answers with one generic
 * "invalid or expired code" message so nothing distinguishes a
 * wrong code from an expired, exhausted, or nonexistent one.
 */
function verifyLoginCode(email, code) {
  if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const db = getDb();
  const row = db
    .prepare(
      'SELECT * FROM login_codes WHERE email = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1'
    )
    .get(email);
  if (!row) return null;
  if (new Date(row.expires_at) <= new Date()) return null;
  if (row.attempts >= LOGIN_CODE_MAX_ATTEMPTS) return null;

  const expected = Buffer.from(row.code_hash, 'hex');
  const actual = Buffer.from(hashLoginCode(email, code), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return null;
  }

  // Single-use: consume the code before anything else happens.
  db.prepare('UPDATE login_codes SET used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  const existing = getUserByEmail(email);
  if (existing) return { user: existing, created: false };
  return { user: createUser(email), created: true };
}

/**
 * Sign in with just an email, creating the account if needed —
 * no code. Two doors call this, both shut by default:
 * mockLogin (MOCK_MODE try-outs) and testLogin (the single
 * TEST_LOGIN_EMAIL account, a temporary testing bypass Daniel
 * asked for on Dec 28, 2026). The routes answer 404 unless their
 * door is configured, so neither exists in a normal deployment.
 */
function loginWithoutCode(email) {
  const existing = getUserByEmail(email);
  if (existing) return { user: existing, created: false };
  return { user: createUser(email), created: true };
}

function mockLogin(email) {
  return loginWithoutCode(email);
}

function testLogin(email) {
  return loginWithoutCode(email);
}

function getUserById(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function getUserByEmail(email) {
  return getDb().prepare('SELECT * FROM users WHERE email = ?').get(email);
}

/** Start a session: mint the raw token + CSRF token, store only
 *  the token's hash, and return the raw pair — the token goes to
 *  the client in a cookie (setSessionCookie) and is never seen by
 *  the server again in stored form. Live sessions per account are
 *  capped at the newest 10; signing in on one device does NOT log
 *  the others out. */
function createSession(userId) {
  const token = randomToken(32);
  const csrfToken = randomToken(32);
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const db = getDb();
  db.prepare('INSERT INTO sessions (id, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)')
    .run(hashToken(token), userId, csrfToken, expires);
  db.prepare(
    `DELETE FROM sessions WHERE user_id = ? AND id NOT IN (
       SELECT id FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10
     )`
  ).run(userId, userId);
  return { token, csrfToken };
}

/* The session cookie pair: set on sign-in, cleared on sign-out,
   and the row deleted server-side so a signed-out token is dead
   even if a copy of it survives somewhere. */
function setSessionCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd(),
    path: '/',
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: isProd(), path: '/' });
}

function destroySession(token) {
  if (!token) return;
  getDb().prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(token));
}

/** Resolve req.user / req.session from the session cookie. Never rejects. */
function attachSession(req, res, next) {
  req.user = null;
  req.session = null;
  const token = req.cookies && req.cookies[COOKIE_NAME];
  if (token) {
    const row = getDb()
      .prepare(
        `SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.*
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.id = ?`
      )
      .get(hashToken(token));
    if (row && new Date(row.expires_at) > new Date()) {
      const { session_id, csrf_token, expires_at, ...user } = row;
      req.user = user;
      req.session = { id: session_id, csrfToken: csrf_token, expiresAt: expires_at };
    } else if (row) {
      // An expired session row is dead weight — delete it on sight.
      getDb().prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
    }
  }
  next();
}

/** Gate for routes that need a signed-in user at all (401). */
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthorized' });
  next();
}

/** Constant-time string compare for token checks. */
function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * CSRF synchronizer-token check for mutating API calls. The token
 * is per-session, issued at login/signup, and must be echoed in the
 * X-CSRF-Token header. Only the genuinely pre-session endpoints
 * are exempt (no session exists yet when they run); verify-code is
 * exempt by necessity — it is how a session is born — with
 * SameSite=Lax on the session cookie as the standing mitigation
 * for login CSRF.
 */
const CSRF_EXEMPT_PATHS = ['/auth/request-code', '/auth/verify-code', '/auth/mock-login', '/auth/test-login'];
function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (CSRF_EXEMPT_PATHS.includes(req.path)) return next();
  if (req.path === '/auth/logout' && !req.session) return next();
  const sent = req.get('x-csrf-token');
  if (!req.session || !sent || !tokensEqual(sent, req.session.csrfToken)) {
    return res.status(403).json({ error: 'csrf_failed' });
  }
  next();
}

/** Housekeeping: expired sessions nobody will present again. Runs
 *  at boot and daily (see server.js). */
function pruneHousekeeping() {
  getDb().prepare("DELETE FROM sessions WHERE julianday(expires_at) <= julianday('now')").run();
}

/** Public shape of a user for API responses. */
function publicUser(user) {
  return { id: user.id, email: user.email, quantityFormat: user.quantity_format };
}

module.exports = {
  COOKIE_NAME,
  createUser,
  requestLoginCode,
  verifyLoginCode,
  mockLogin,
  testLogin,
  hashLoginCode,
  LOGIN_CODE_TTL_MS,
  LOGIN_CODE_COOLDOWN_MS,
  LOGIN_CODE_MAX_PER_HOUR,
  LOGIN_CODE_MAX_ATTEMPTS,
  getUserById,
  getUserByEmail,
  createSession,
  setSessionCookie,
  clearSessionCookie,
  destroySession,
  attachSession,
  requireAuth,
  requireCsrf,
  publicUser,
  assertCodeSecretConfigured,
  pruneHousekeeping,
};
