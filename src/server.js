'use strict';

require('dotenv').config();

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');

const { getDb } = require('./db');
const auth = require('./auth');
const mock = require('./mock');
const routes = require('./routes');

const app = express();
const PORT = Number.parseInt(process.env.PORT, 10) || 8080;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

app.disable('x-powered-by');
app.set('trust proxy', 1); // behind a TLS reverse proxy (Caddy) in production

/* Request log: method, path, status, duration only. Never bodies,
   headers, tokens, or food data. */
app.use((req, res, next) => {
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    console.log(`${req.method} ${req.path} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
});

/* upgrade-insecure-requests (a helmet CSP default) tells browsers to
   rewrite every request to HTTPS. That is right when the app is served
   over HTTPS — and fatal when it is not (a local try-out): the browser
   upgrades the stylesheet and scripts to an HTTPS port nothing listens
   on. Keep the directive only when the public base URL is HTTPS. */
const servedOverHttps = (process.env.APP_BASE_URL || '').startsWith('https://');

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        ...(servedOverHttps ? {} : { upgradeInsecureRequests: null }),
      },
    },
  })
);

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(express.json({ limit: '256kb' }));
app.use(cookieParser());
app.use(auth.attachSession);

const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
/* Login codes are the credential, so the two code endpoints get
   tighter per-IP caps on top of authLimiter — request-code
   especially, since each issued code can cost an email send. The
   per-email cooldown and hourly cap live in auth.js. */
const requestCodeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false });
const verifyCodeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

app.use('/api/auth/request-code', requestCodeLimiter);
app.use('/api/auth/verify-code', verifyCodeLimiter);
app.use('/api/auth', authLimiter);
app.use('/api', apiLimiter, auth.requireCsrf, routes);

/* Mock-mode try-out page: lists sign-in codes from the last 15
   minutes out of the mock outbox. NO AUTH, deliberately — this is
   how you sign in when email is simulated. The handler answers
   404 unless mock mode is on, so with MOCK_MODE off the page is
   indistinguishable from a route that doesn't exist. NEVER enable
   mock mode in production: anyone who can reach this page can
   sign in as anyone. */
app.get('/mock-outbox', (req, res) => {
  if (!mock.mockMode()) return res.status(404).send('Not found');
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const rows = mock
    .recentMockCodes(15)
    .map(
      (r) =>
        `<tr><td>${esc(r.email)}</td><td><strong>${esc(r.code)}</strong></td><td>${esc(r.created_at)} UTC</td></tr>`
    )
    .join('');
  res.type('html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Mock outbox — LicketySplit</title></head>
<body style="font-family:system-ui,sans-serif;margin:2rem;max-width:44rem">
<h1>Mock outbox</h1>
<p style="background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;padding:.75rem 1rem">
<strong>Warning:</strong> this page exists <strong>only in mock mode</strong> (try-out only).
Sign-in codes are shown here instead of being emailed. Anyone who can open this page can
sign in as anyone — <strong>never enable mock mode in production</strong>.</p>
<p>Codes from the last 15 minutes, newest first. Codes expire 10 minutes after they are issued.</p>
<table border="1" cellspacing="0" cellpadding="6">
<thead><tr><th>Email</th><th>Code</th><th>Issued</th></tr></thead>
<tbody>${rows || '<tr><td colspan="3">No codes yet — request one from the sign-in form.</td></tr>'}</tbody>
</table>
</body></html>`);
});

/* PWA pieces, served explicitly so their types and caching are
   exact: the manifest must be application/manifest+json, and the
   service worker must never itself be cached by the browser's HTTP
   cache (a stale worker would pin an old shell forever). The
   no-transform header (RFC 9111 §5.2.2.6) asks transforming
   intermediaries (carrier transcoders, simplified-view layers) to
   leave these documents alone — the same reasoning as MyCashDot. */
app.get('/manifest.webmanifest', (req, res) => {
  res.type('application/manifest+json');
  res.set('Cache-Control', 'no-transform');
  res.sendFile(path.join(PUBLIC_DIR, 'manifest.webmanifest'));
});
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache, no-transform');
  res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
});

/* The app shell: one page — it shows the sign-in form when signed
   out and the planner when signed in. */
app.get(['/', '/app', '/app.html'], (req, res) => {
  res.set('Cache-Control', 'no-transform');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});
app.use(express.static(PUBLIC_DIR, { index: false }));

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

/* Generic errors to clients; details stay server-side without sensitive values. */
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(`error on ${req.method} ${req.path}: ${err.message}`);
  if (res.headersSent) return;
  res.status(500).json({ error: 'internal_error', message: 'Something went wrong. Please try again.' });
});

/** Boot: verify the code secret, open the database, run the
 *  housekeeping once (then daily), start listening. */
function start() {
  /* In production the app refuses to boot without a real
     sign-in-code secret — a public fallback would make stored
     code hashes brute-forceable from a database copy. (Outside
     production this is a no-op; dev keeps its constant.) */
  auth.assertCodeSecretConfigured();
  getDb(); // create/open the database and apply the schema
  try {
    auth.pruneHousekeeping();
  } catch (err) {
    console.error('housekeeping failed:', err.message);
  }
  setInterval(() => {
    try {
      auth.pruneHousekeeping();
    } catch (err) {
      console.error('housekeeping failed:', err.message);
    }
  }, 24 * 60 * 60 * 1000).unref();
  app.listen(PORT, () => {
    console.log(`LicketySplit listening on port ${PORT}`);
    if (process.env.TEST_LOGIN_EMAIL) {
      console.warn(
        `WARNING: TEST_LOGIN_EMAIL is set (${process.env.TEST_LOGIN_EMAIL}) — ` +
          'that account signs in with NO code. Temporary testing bypass; unset it to remove.'
      );
    }
  });
}

if (require.main === module) start();

module.exports = { app, start };
