# Maintaining LicketySplit

This guide is written for Daniel, on the assumption that one day
he may run this app with no AI agent in the loop. It says what the
app is, how it is put together, how to run it, how to put it on
the internet when its domain arrives, how to back it up, and how
to fix the things most likely to break. Plain words, in the order
you would need them.

---

## 1. What this app is

A meal planner. Each account has:

- **Foods** — a master list. A food has a name, a unit of measure
  (Gram, Tablespoon, Ounce, Cup, Pound, Count), a food type
  (Protein, Fat, Grain, Vegetable, Fruit), and a **serving size**:
  the quantity of that food that counts as one serving. New
  accounts start with 146 built-in foods (the list from the
  original single-file app, kept in `src/seed.js`).
- **Mixes** — saved meals: a name, one food type, a target serving
  count, and a list of foods with quantities. A mix's servings are
  the sum of *quantity ÷ serving size* over its foods.
- **A journal** — one document per day. A day has four meals
  (Breakfast, Lunch, Dinner, Other); each meal has one mix per
  food type, a notes field, and foods with adjustable quantities.
- **A shopping list** — generated on demand: pick a date range and
  every journal day in it is added up, grouped by food type, with
  ×2/×4 multipliers and checkboxes. It is computed in the browser
  from journal data and is not stored anywhere.

Sign-in is **passwordless**: the user types their email, the app
emails a 6-digit code, they type the code back. Signup and login
are the same moment — a code verifying for a new email creates
the account. There are no passwords anywhere in the system.

The app is a **PWA**: it can be installed to a phone's home screen
and its shell (HTML/CSS/JS) is cached by a service worker so it
opens fast and even offline. Account data is never cached — every
API call goes to the network.

The original single-file version is preserved at
`original/LicketySplit.html` for reference. Its data lived in the
browser's local storage; this version keeps everything server-side
per account instead.

## 2. How it is put together

```
src/
  server.js   Express app: security headers, rate limits, the
              sign-in pages' plumbing, static files, /mock-outbox.
  routes.js   Every API endpoint (auth, foods, mixes, journal,
              options) — the app's whole surface in one file.
  auth.js     The code sign-in lifecycle and sessions (see §3).
  db.js       The SQLite schema and the seed-on-signup call.
  seed.js     The units table, food types, meal names, and the
              146 built-in foods, verbatim from the original.
  journal.js  The empty-day skeleton and the sanitizers that
              clean every journal/mix document the client sends.
  mailer.js   Sends the code email through Resend (HTTPS API).
  mock.js     Mock mode (try-out only — see §4).
  crypto.js   Hashing/random helpers for session tokens.
public/
  index.html  The one page: sign-in card + the five views.
  js/app.js   The browser app (journal, foods, mixes, shop,
              settings) — a port of the original's interactions.
  js/format.js  Quantity formatting (fractions!) and servings /
              shopping math. SHARED with the tests: the browser
              loads it as window.LSFormat, Node requires it.
  css/style.css  The design (same family as MyCashDot's).
  sw.js       The service worker (see §7 for its version rule).
  manifest.webmanifest, icons/   The installable-app pieces.
test/         Three suites (see §5).
Dockerfile, docker-compose.yml   The production packaging (§6).
docs/Caddyfile.snippet           The future web-server block (§6).
```

Data lives in **one SQLite file** (`licketysplit.db`) in the data
directory. Tables: `users`, `login_codes`, `sessions`, `foods`,
`mixes`, `journal_days` (one row per user per day, the day stored
as a JSON document in the original app's shape), `mock_outbox`
(mock mode only).

## 3. How sign-in works (and why it is safe)

From `src/auth.js` — the rules that matter:

- Only an **HMAC-SHA256 hash** of each code is stored, keyed by
  `CODE_HASH_SECRET`. The code itself is never in the database, so
  a stolen database copy cannot recover live codes.
- Codes **expire in 10 minutes**, work **once**, and allow at most
  **5 wrong tries** before dying. Asking for a new code kills every
  earlier unused one. There is a **60-second cooldown** and a cap
  of **5 codes per email per hour**, plus per-IP rate limits on
  the endpoints in `server.js`.
- "Request a code" always answers the same generic sentence,
  whether or not the email has an account — the endpoint cannot be
  used to look up who uses the app.
- Sessions are random tokens; only their SHA-256 hash is stored.
  The cookie is HttpOnly, SameSite=Lax, and Secure in production.
  Mutating API calls also require the session's CSRF token (the
  `X-CSRF-Token` header), issued at sign-in and re-read from
  `GET /api/me` after a page reload.
- **In production the server refuses to start** if
  `CODE_HASH_SECRET` is not set. That is deliberate: the fallback
  would make every stored code hash crackable offline.

## 4. Environment variables

All configuration is environment variables (`.env` file locally;
the droplet's own `.env` in production). **Real values never go in
this repo** — `.env.example` lists them all with blanks.

| Variable | What it does | Where the value comes from |
| --- | --- | --- |
| `NODE_ENV` | `production` turns on Secure cookies and the fail-closed secret check. | Set by Docker/compose in production; leave unset locally. |
| `PORT` | Port the app listens on. | `8080` everywhere so far. |
| `APP_BASE_URL` | The public URL; only used to decide whether HTTPS-only browser directives apply. | `https://<the domain>` once live. |
| `DATA_DIR` | Directory holding `licketysplit.db`. | `/data` in Docker (a mounted volume); `./data` locally. |
| `CODE_HASH_SECRET` | Keys the sign-in-code hashes (§3). **Required in production.** | Generate once: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` — then keep it in the server's `.env` only. Changing it invalidates outstanding codes (harmless: users request a new one). |
| `RESEND_API_KEY` | Sends the code emails via Resend's HTTPS API. | resend.com dashboard. The same key MyCashDot uses can send for both apps. |
| `MAIL_FROM` | The From address on code emails, e.g. `LicketySplit <no-reply@yourdomain.com>`. The domain must be verified in Resend (SPF/DKIM DNS records) or mail lands in spam or is rejected. | A sending identity on a domain you control, verified in Resend. |
| `MOCK_MODE` | `1` = try-out mode: codes go to the `/mock-outbox` page instead of email, and email-only sign-in exists. | **Local use only. Never set in production** — in mock mode anyone who can reach the server can sign in as anyone. |
| `TEST_LOGIN_EMAIL` | **Temporary test bypass** (added Dec 28, 2026 at Daniel's request): the one named email signs in with no code. It is that account's own sandbox and reaches nobody else's data, but anyone who knows the address can use that account. Currently set to `test@test.com` on the droplet. | Unset it in `/opt/licketysplit/.env` and restart the app to remove the door completely. The server logs a warning at startup while it is set. |

## 5. Running it locally

You need Node 20 or newer.

```sh
cp .env.example .env
npm install
MOCK_MODE=1 npm start
```

Open http://localhost:8080, type any email, and read your code on
http://localhost:8080/mock-outbox. (Without mock mode and without
Resend configured, codes print to the server console in
development — that never happens in production.)

Tests:

```sh
npm test
```

- `test/auth.test.js` — the code lifecycle: hash-only storage,
  expiry, single-use, cooldown, supersede, attempt cap, and that
  a new account is seeded with all 146 foods.
- `test/format.test.js` — the quantity math: fraction formatting
  exactly as the original rendered it, servings totals, shopping
  aggregation/multiply/clear-checked.
- `test/api.test.js` — the whole flow over real HTTP in-process:
  sign in, add a food, save a mix, plan a day, aggregate the
  shopping list, sign out; plus the CSRF and signed-out refusals.

If you change `public/js/format.js`, the format tests are the
spec — make them pass before anything ships.

## 6. Where it runs, and what a real domain changes

**The app is live** (since Dec 28, 2026) on the **UsefulThings
droplet** (162.243.226.59), sharing the host with MyCashDot as
its own compose project in `/opt/licketysplit`, behind the shared
Caddy. Its home is its own domain (Daniel bought it on Namecheap,
hooked up Dec 31, 2026):

**https://licketysplitapp.com**

— A records for `@` and `www` point at `162.243.226.59`;
`www.licketysplitapp.com` redirects permanently to the bare
domain, so the app has exactly one origin. Caddy holds Let's
Encrypt certificates for both names. The old sslip.io name,
**https://162-243-226-59.sslip.io**, still answers too — it is
kept as a fallback name for the same app (its Caddy block stays).
The app itself never had any coupling to the old name: no host
names in the code, host-only cookies, and `APP_BASE_URL` is used
only to decide the HTTPS browser directives. Its `.env` on the
box uses a `MAIL_FROM` on the mycashdot.com domain (already
verified in Resend for MyCashDot); codes send from
`LicketySplit <no-reply@mycashdot.com>`. (Moving `MAIL_FROM` onto
licketysplitapp.com is possible but optional — the domain would
first need verifying in Resend with its SPF/DKIM records.)

The one-time shared-host setup is already done: the external
Docker network `usefulthings` exists, MyCashDot's Caddy is
attached to it (MyCashDot's `docs/OPERATIONS.md` records the
state, and the droplet keeps dated backup copies of the shared
compose/Caddyfile in `/root/` as `*.keep` files — the one taken
just before the domain hookup is
`/root/Caddyfile.lickety-domain.keep`).

**How the domain hookup was done** (Dec 31, 2026 — the same steps
would serve any future rename):

1. **DNS**: point the domain's A records (`@` and `www`) at
   `162.243.226.59` and wait for them to resolve.
2. **Caddy**: in the droplet's Caddyfile, add a block for the
   domain plus a `www` redirect block (the blocks in
   `docs/Caddyfile.snippet` are the shape), keeping the sslip.io
   block, validate (`caddy validate`), reload. Caddy fetches the
   new certificates itself — allow it a few minutes after DNS
   lands; if the first attempts raced ahead of propagation and
   it goes quiet, restarting the Caddy container restarts the
   certificate jobs.
3. **`.env`**: set `APP_BASE_URL=https://licketysplitapp.com` and
   recreate the app (`docker compose up -d`).
4. **Verify**: `/healthz`, the sign-in page, a real code email,
   the PWA install — and that mycashdot.com still answers.

For reference, the original deployment (Dec 28, 2026) was:
code exported by `git archive` to `/opt/licketysplit` (never a
working copy — no `.env` or `node_modules` in it), `.env` written
on the box (chmod 600; fresh `CODE_HASH_SECRET` generated there;
`RESEND_API_KEY` copied from MyCashDot's `.env` on the box, never
printed), `docker compose up -d --build`, the Caddy block added
and reloaded, then the same verifications. Headroom at the time:
≈3.1 GB disk free after the build, the app idling at a few tens
of MB of RAM — check `docker stats` and `df -h` now and then;
the droplet is small and disk is the tighter resource.

## 7. Backups, updates, and the service-worker rule

**Backups.** Everything that matters is the one SQLite file.
Back it up with SQLite's own `.backup` command (a plain file copy
while the app runs is *not* safe — the database uses WAL mode, so
recent changes may live in the `-wal` file beside it). Nightly,
from the droplet:

```sh
sqlite3 /var/lib/docker/volumes/licketysplit_licketysplit-data/_data/licketysplit.db \
  ".backup '/root/licketysplit-backups/licketysplit-YYYYMMDD.db'"
```

Keep a couple of weeks of dailies, and pull one off-box weekly
(the habit MyCashDot uses). **Restore** = stop the app
(`docker compose down`), replace `licketysplit.db` with the backup
(and delete any `licketysplit.db-wal` / `-shm` beside it), start
the app, sign in, check your journal is where you left it.

**Updates.** Change code → run `npm test` → commit → redeploy the
same way as step 4–6 above. Two rules:

- **Bump `SHELL_VERSION` in `public/sw.js` on every change to the
  app shell** (anything under `public/`). Installed phones keep
  the old shell until the version changes; this is the same rule
  MyCashDot lives by, and forgetting it looks exactly like "my
  fix didn't work".
- The database schema is created with `CREATE TABLE IF NOT
  EXISTS` at boot. If you ever change a table's shape, existing
  databases need a migration — there is no migration framework
  here on purpose; write the `ALTER TABLE` into `src/db.js` as an
  idempotent check, the way MyCashDot's `migrate()` does it.

## 8. Troubleshooting

- **Sign-in emails never arrive.** Check, in order: the domain is
  verified in Resend (SPF/DKIM green); `MAIL_FROM` is on that
  domain; the spam folder; the app log (`docker compose logs app`)
  for "login code email failed" — it prints the provider's HTTP
  status but never the address or code. Remember the cooldown:
  codes are at most one a minute, five an hour, per email.
- **"That code is invalid or has expired" for a fresh code.** The
  user probably requested two codes and typed the first — a new
  code kills the old ones. Have them use the newest email. Codes
  also die after 10 minutes or 5 wrong tries.
- **The server won't start in production.** It is refusing on
  purpose: `CODE_HASH_SECRET` is missing from `.env` (§3).
- **A phone shows an old version after a deploy.** The service
  worker rule in §7 — `SHELL_VERSION` wasn't bumped. Bump it,
  redeploy, and have the phone close and reopen the app.
- **"Database is locked" errors.** Almost always a second process
  holding the file — a stray local server against the production
  `DATA_DIR`, or a backup taken with a plain copy mid-write. One
  app process per database file, and back up with `.backup` (§7).
- **Mock outbox / mock sign-in responds on the live site.**
  `MOCK_MODE` got set in production — unset it and restart
  immediately; while it was on, anyone could sign in as anyone.
- **Disk full on the droplet.** The usual suspects: old Docker
  images (`docker image prune`), and this app's or MyCashDot's
  backup folders. The databases themselves are tiny.

## 9. What is deliberately not here

- **No passwords, no social sign-in** — email codes only.
- **No data import from the original single-file app** — Daniel
  decided (Dec 28, 2026) to start fresh; accounts begin from the
  built-in food list.
- **No billing, no bank connections** — this is a household tool,
  not a product. If that ever changes, MyCashDot is the pattern to
  copy.
- **No LICENSE file** — the code is published to be read; all
  rights reserved unless Daniel adds one.
