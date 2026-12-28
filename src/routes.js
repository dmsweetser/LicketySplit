'use strict';

const express = require('express');
const { getDb } = require('./db');
const auth = require('./auth');
const mailer = require('./mailer');
const { mockMode } = require('./mock');
const { FOOD_TYPES, UNITS_OF_MEASURE, unitByFullName } = require('./seed');
const { emptyDay, sanitizeDay, sanitizeFoodItems, isFiniteNumber } = require('./journal');

const router = express.Router();

/* Public runtime config the frontend adapts to: just the
   mock-mode flag (see src/mock.js). No secrets, safe
   unauthenticated. */
router.get('/config', (req, res) => {
  res.json({ mockMode: mockMode() });
});

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

function normalizeEmail(body) {
  return typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Step 1 of passwordless sign-in: email a 6-digit code. The
 * response is ALWAYS the same generic success — whether the email
 * has an account, whether a code was actually issued (cooldown /
 * hourly cap), and whether email delivery is even configured — so
 * this endpoint cannot be used to enumerate accounts or probe the
 * server's configuration. Stricter per-IP rate limiters for the
 * code endpoints live in server.js.
 */
router.post('/auth/request-code', async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body);
    if (!EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'validation', message: 'A valid email is required.' });
    }
    const result = auth.requestLoginCode(email);
    if (result.issued) {
      try {
        await mailer.sendLoginCodeEmail(email, result.code);
      } catch (err) {
        // Delivery failure must not change the response (enumeration) —
        // log the provider error only, never the address or the code.
        console.error(`login code email failed: ${err.message}`);
      }
    }
    res.json({
      ok: true,
      message: 'If that email can sign in, a 6-digit code is on its way.',
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Step 2: verify the code. Signup and login are the same moment —
 * a successful verify for a new email creates the account (seeded
 * with the built-in food list). Every failure gets one generic
 * message.
 */
router.post('/auth/verify-code', (req, res) => {
  const email = normalizeEmail(req.body);
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const result = auth.verifyLoginCode(email, code);
  if (!result) {
    return res.status(401).json({
      error: 'invalid_code',
      message: 'That code is invalid or has expired. Request a new one and try again.',
    });
  }
  const { user, created } = result;
  const session = auth.createSession(user.id);
  auth.setSessionCookie(res, session.token);
  res
    .status(created ? 201 : 200)
    .json({ user: auth.publicUser(user), csrfToken: session.csrfToken });
});

/**
 * Mock-mode-only door (try-outs): sign in with just an email, no
 * code. Answers 404 unless MOCK_MODE is on, so it cannot exist in
 * production.
 */
router.post('/auth/mock-login', (req, res) => {
  if (!mockMode()) return res.status(404).json({ error: 'not_found' });
  const email = normalizeEmail(req.body);
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: 'validation', message: 'A valid email is required.' });
  }
  const { user, created } = auth.mockLogin(email);
  const session = auth.createSession(user.id);
  auth.setSessionCookie(res, session.token);
  res
    .status(created ? 201 : 200)
    .json({ user: auth.publicUser(user), csrfToken: session.csrfToken });
});

/**
 * Temporary test door (Daniel, Dec 28, 2026): when the server is
 * configured with TEST_LOGIN_EMAIL, that ONE email signs in with
 * no code — it is its own sandboxed account and reaches nobody
 * else's data. Every other email (and every request while the
 * variable is unset) gets the same 404, so the door is invisible.
 * Remove by unsetting the variable and restarting.
 */
router.post('/auth/test-login', (req, res) => {
  const configured = String(process.env.TEST_LOGIN_EMAIL || '').trim().toLowerCase();
  const email = normalizeEmail(req.body);
  if (!configured || !EMAIL_RE.test(email) || email !== configured) {
    return res.status(404).json({ error: 'not_found' });
  }
  console.log(`[test-login] code bypass used for ${email}`);
  const { user, created } = auth.testLogin(email);
  const session = auth.createSession(user.id);
  auth.setSessionCookie(res, session.token);
  res
    .status(created ? 201 : 200)
    .json({ user: auth.publicUser(user), csrfToken: session.csrfToken });
});

router.post('/auth/logout', (req, res) => {
  const token = req.cookies && req.cookies[auth.COOKIE_NAME];
  auth.destroySession(token);
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

/** Who am I — and the session's CSRF token, which the client
 *  needs again after a page reload. */
router.get('/me', auth.requireAuth, (req, res) => {
  res.json({ user: auth.publicUser(req.user), csrfToken: req.session.csrfToken });
});

/* ------------------------------------------------------------------ */
/* Foods                                                               */
/* ------------------------------------------------------------------ */

/** The API speaks the original app's data language: the same
 *  capitalized field names the single-file app used. */
function foodShape(row) {
  const unit = unitByFullName(row.unit);
  return {
    ID: String(row.id),
    Name: row.name,
    UnitOfMeasure: row.unit,
    FullQuantity: row.full_quantity,
    FoodType: row.food_type,
    UnitOfMeasureDisplayValue: unit.DisplayValue,
    UnitOfMeasureIncrement: unit.Increment,
  };
}

function listFoods(userId) {
  return getDb()
    .prepare('SELECT * FROM foods WHERE user_id = ? ORDER BY name COLLATE NOCASE')
    .all(userId)
    .map(foodShape);
}

/** Master foods by string ID, for snapshot refreshes (journal.js). */
function masterById(userId) {
  const map = new Map();
  for (const f of listFoods(userId)) map.set(f.ID, f);
  return map;
}

function readFoodInput(body) {
  const name = typeof body?.Name === 'string' ? body.Name.trim() : '';
  const unit = typeof body?.UnitOfMeasure === 'string' ? body.UnitOfMeasure : '';
  const type = typeof body?.FoodType === 'string' ? body.FoodType : '';
  const qty = body?.FullQuantity;
  if (!name || name.length > 200) return { error: 'A food needs a name.' };
  if (!UNITS_OF_MEASURE.some((u) => u.FullName === unit)) return { error: 'Unknown unit of measure.' };
  if (!FOOD_TYPES.includes(type)) return { error: 'Unknown food type.' };
  if (!isFiniteNumber(qty) || qty <= 0) return { error: 'Serving quantity must be a positive number.' };
  return { name, unit, type, qty };
}

router.get('/foods', auth.requireAuth, (req, res) => {
  res.json({ foods: listFoods(req.user.id) });
});

router.post('/foods', auth.requireAuth, (req, res) => {
  const input = readFoodInput(req.body);
  if (input.error) return res.status(400).json({ error: 'validation', message: input.error });
  const info = getDb()
    .prepare('INSERT INTO foods (user_id, name, unit, full_quantity, food_type) VALUES (?, ?, ?, ?, ?)')
    .run(req.user.id, input.name, input.unit, input.qty, input.type);
  const row = getDb().prepare('SELECT * FROM foods WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ food: foodShape(row) });
});

router.put('/foods/:id', auth.requireAuth, (req, res) => {
  const input = readFoodInput(req.body);
  if (input.error) return res.status(400).json({ error: 'validation', message: input.error });
  const info = getDb()
    .prepare('UPDATE foods SET name = ?, unit = ?, full_quantity = ?, food_type = ? WHERE id = ? AND user_id = ?')
    .run(input.name, input.unit, input.qty, input.type, req.params.id, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  const row = getDb().prepare('SELECT * FROM foods WHERE id = ?').get(req.params.id);
  res.json({ food: foodShape(row) });
});

router.delete('/foods/:id', auth.requireAuth, (req, res) => {
  const info = getDb()
    .prepare('DELETE FROM foods WHERE id = ? AND user_id = ?')
    .run(req.params.id, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Mixes                                                               */
/* ------------------------------------------------------------------ */

function mixShape(row, master) {
  let foods = [];
  try {
    foods = JSON.parse(row.foods);
  } catch { /* a corrupt row reads as an empty mix, never a crash */ }
  return {
    ID: String(row.id),
    Name: row.name,
    FoodType: row.food_type,
    TargetCount: row.target_count,
    Foods: sanitizeFoodItems(foods, master),
  };
}

router.get('/mixes', auth.requireAuth, (req, res) => {
  const master = masterById(req.user.id);
  const rows = getDb()
    .prepare('SELECT * FROM mixes WHERE user_id = ? ORDER BY name COLLATE NOCASE')
    .all(req.user.id);
  res.json({ mixes: rows.map((r) => mixShape(r, master)) });
});

function readMixInput(body, master) {
  const name = typeof body?.Name === 'string' ? body.Name.trim() : '';
  const type = typeof body?.FoodType === 'string' ? body.FoodType : '';
  const target = body?.TargetCount;
  if (!name || name.length > 200) return { error: 'A mix needs a name.' };
  if (!FOOD_TYPES.includes(type)) return { error: 'Unknown food type.' };
  if (!isFiniteNumber(target) || target <= 0) return { error: 'Target servings must be a positive number.' };
  return { name, type, target, foods: sanitizeFoodItems(body?.Foods, master) };
}

router.post('/mixes', auth.requireAuth, (req, res) => {
  const input = readMixInput(req.body, masterById(req.user.id));
  if (input.error) return res.status(400).json({ error: 'validation', message: input.error });
  const info = getDb()
    .prepare('INSERT INTO mixes (user_id, name, food_type, target_count, foods) VALUES (?, ?, ?, ?, ?)')
    .run(req.user.id, input.name, input.type, input.target, JSON.stringify(input.foods));
  const row = getDb().prepare('SELECT * FROM mixes WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ mix: mixShape(row, masterById(req.user.id)) });
});

router.put('/mixes/:id', auth.requireAuth, (req, res) => {
  const input = readMixInput(req.body, masterById(req.user.id));
  if (input.error) return res.status(400).json({ error: 'validation', message: input.error });
  const info = getDb()
    .prepare('UPDATE mixes SET name = ?, food_type = ?, target_count = ?, foods = ? WHERE id = ? AND user_id = ?')
    .run(input.name, input.type, input.target, JSON.stringify(input.foods), req.params.id, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  const row = getDb().prepare('SELECT * FROM mixes WHERE id = ?').get(req.params.id);
  res.json({ mix: mixShape(row, masterById(req.user.id)) });
});

router.delete('/mixes/:id', auth.requireAuth, (req, res) => {
  const info = getDb()
    .prepare('DELETE FROM mixes WHERE id = ? AND user_id = ?')
    .run(req.params.id, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Journal                                                             */
/* ------------------------------------------------------------------ */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isISODate = (s) => typeof s === 'string' && ISO_DATE.test(s) && !Number.isNaN(Date.parse(s));

function getDay(userId, date) {
  const row = getDb()
    .prepare('SELECT data FROM journal_days WHERE user_id = ? AND date = ?')
    .get(userId, date);
  if (row) {
    try {
      const doc = JSON.parse(row.data);
      return { ID: date, EntryDate: date, EntryMeals: doc.EntryMeals || [] };
    } catch { /* fall through to a fresh skeleton */ }
  }
  const fresh = emptyDay(date);
  getDb()
    .prepare('INSERT OR REPLACE INTO journal_days (user_id, date, data) VALUES (?, ?, ?)')
    .run(userId, date, JSON.stringify({ EntryMeals: fresh.EntryMeals }));
  return fresh;
}

router.get('/journal/:date', auth.requireAuth, (req, res) => {
  if (!isISODate(req.params.date)) {
    return res.status(400).json({ error: 'validation', message: 'A date like 2026-12-28 is required.' });
  }
  res.json({ entry: getDay(req.user.id, req.params.date) });
});

router.put('/journal/:date', auth.requireAuth, (req, res) => {
  if (!isISODate(req.params.date)) {
    return res.status(400).json({ error: 'validation', message: 'A date like 2026-12-28 is required.' });
  }
  const clean = sanitizeDay(req.body && req.body.entry, masterById(req.user.id));
  getDb()
    .prepare('INSERT OR REPLACE INTO journal_days (user_id, date, data) VALUES (?, ?, ?)')
    .run(req.user.id, req.params.date, JSON.stringify(clean));
  res.json({ entry: { ID: req.params.date, EntryDate: req.params.date, EntryMeals: clean.EntryMeals } });
});

/** A range of days that exist — the shopping list's input. Days
 *  nobody opened aren't returned (they'd contribute nothing). */
router.get('/journal', auth.requireAuth, (req, res) => {
  const { from, to } = req.query;
  if (!isISODate(from) || !isISODate(to) || from > to) {
    return res.status(400).json({ error: 'validation', message: 'A from and to date are required.' });
  }
  const rows = getDb()
    .prepare('SELECT date, data FROM journal_days WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date')
    .all(req.user.id, from, to);
  const entries = [];
  for (const r of rows) {
    try {
      const doc = JSON.parse(r.data);
      entries.push({ ID: r.date, EntryDate: r.date, EntryMeals: doc.EntryMeals || [] });
    } catch { /* skip a corrupt day rather than fail the whole list */ }
  }
  res.json({ entries });
});

/* ------------------------------------------------------------------ */
/* Options                                                             */
/* ------------------------------------------------------------------ */

router.get('/options', auth.requireAuth, (req, res) => {
  res.json({ options: { FoodInMixQuantityDisplayFormat: req.user.quantity_format } });
});

router.put('/options', auth.requireAuth, (req, res) => {
  const format = req.body && req.body.FoodInMixQuantityDisplayFormat;
  if (format !== 'Fraction' && format !== 'Decimal') {
    return res.status(400).json({ error: 'validation', message: "Format must be 'Fraction' or 'Decimal'." });
  }
  getDb().prepare('UPDATE users SET quantity_format = ? WHERE id = ?').run(format, req.user.id);
  res.json({ options: { FoodInMixQuantityDisplayFormat: format } });
});

module.exports = router;
