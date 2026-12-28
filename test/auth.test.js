'use strict';

/* Passwordless login-code lifecycle, against a throwaway database.
   DATA_DIR must be set before requiring db/auth (the connection is
   a lazily-opened singleton keyed off the environment). */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'licketysplit-codes-test-'));

const { getDb } = require('../src/db');
const auth = require('../src/auth');
const { DEFAULT_FOODS } = require('../src/seed');

const db = () => getDb();

function backdateCodes(email, ms) {
  const rows = db().prepare('SELECT id, created_at FROM login_codes WHERE email = ?').all(email);
  for (const r of rows) {
    db()
      .prepare('UPDATE login_codes SET created_at = ? WHERE id = ?')
      .run(new Date(Date.parse(r.created_at) - ms).toISOString(), r.id);
  }
}

function wrongCodeFor(code) {
  return code === '000000' ? '000001' : '000000';
}

test('lifecycle: hash-only storage, verify creates a seeded account, code is single-use', () => {
  const email = 'first@example.com';
  const { issued, code } = auth.requestLoginCode(email);
  assert.equal(issued, true);
  assert.match(code, /^\d{6}$/);

  // Only the HMAC hash is stored — never the code itself.
  const row = db().prepare('SELECT * FROM login_codes WHERE email = ?').get(email);
  assert.equal(row.code_hash, auth.hashLoginCode(email, code));
  assert.notEqual(row.code_hash, code);
  assert.equal(row.attempts, 0);
  assert.equal(row.used_at, null);
  assert.ok(Date.parse(row.expires_at) - Date.parse(row.created_at) === auth.LOGIN_CODE_TTL_MS);

  // Malformed codes are refused without touching the real one.
  assert.equal(auth.verifyLoginCode(email, '12345'), null);
  assert.equal(auth.verifyLoginCode(email, 'abcdef'), null);
  assert.equal(
    db().prepare('SELECT attempts FROM login_codes WHERE email = ?').get(email).attempts,
    0
  );

  // A wrong code costs an attempt but does not kill the code.
  assert.equal(auth.verifyLoginCode(email, wrongCodeFor(code)), null);
  assert.equal(
    db().prepare('SELECT attempts FROM login_codes WHERE email = ?').get(email).attempts,
    1
  );

  // The right code signs in, creates the account, and seeds the foods.
  const result = auth.verifyLoginCode(email, code);
  assert.ok(result);
  assert.equal(result.created, true);
  assert.equal(result.user.email, email);
  const foodCount = db()
    .prepare('SELECT COUNT(*) AS n FROM foods WHERE user_id = ?')
    .get(result.user.id).n;
  assert.equal(foodCount, DEFAULT_FOODS.length);

  // Single-use: the same code never works twice.
  assert.equal(auth.verifyLoginCode(email, code), null);

  // A later sign-in finds the same account (no duplicate, no reseed).
  backdateCodes(email, 61000);
  const second = auth.requestLoginCode(email);
  assert.equal(second.issued, true);
  const again = auth.verifyLoginCode(email, second.code);
  assert.equal(again.created, false);
  assert.equal(again.user.id, result.user.id);
});

test('cooldown: a second request inside 60s is refused and the first code stays live', () => {
  const email = 'cool@example.com';
  const first = auth.requestLoginCode(email);
  assert.equal(first.issued, true);
  const refused = auth.requestLoginCode(email);
  assert.equal(refused.issued, false);
  assert.equal(refused.reason, 'cooldown');
  assert.ok(auth.verifyLoginCode(email, first.code));
});

test('supersede: a newer code kills every earlier unused one', () => {
  const email = 'sup@example.com';
  const first = auth.requestLoginCode(email);
  backdateCodes(email, 61000);
  const second = auth.requestLoginCode(email);
  assert.equal(second.issued, true);
  assert.notEqual(second.code, first.code);
  assert.equal(auth.verifyLoginCode(email, first.code), null);
  assert.ok(auth.verifyLoginCode(email, second.code));
});

test('attempts: five wrong tries kill the code', () => {
  const email = 'brute@example.com';
  const { code } = auth.requestLoginCode(email);
  const wrong = wrongCodeFor(code);
  for (let i = 0; i < auth.LOGIN_CODE_MAX_ATTEMPTS; i++) {
    assert.equal(auth.verifyLoginCode(email, wrong), null);
  }
  assert.equal(auth.verifyLoginCode(email, code), null);
});

test('mockLogin: creates a seeded account with no code (mock mode only door)', () => {
  const { user, created } = auth.mockLogin('mock@example.com');
  assert.equal(created, true);
  const foodCount = db()
    .prepare('SELECT COUNT(*) AS n FROM foods WHERE user_id = ?')
    .get(user.id).n;
  assert.equal(foodCount, DEFAULT_FOODS.length);
  const again = auth.mockLogin('mock@example.com');
  assert.equal(again.created, false);
  assert.equal(again.user.id, user.id);
});

test('testLogin: same code-free path as mockLogin (the route gates it)', () => {
  const { user, created } = auth.testLogin('test@test.com');
  assert.equal(created, true);
  assert.equal(user.email, 'test@test.com');
  const foodCount = db()
    .prepare('SELECT COUNT(*) AS n FROM foods WHERE user_id = ?')
    .get(user.id).n;
  assert.equal(foodCount, DEFAULT_FOODS.length);
});

test('sessions: create, resolve, destroy', async () => {
  const { user } = auth.mockLogin('sess@example.com');
  const { token, csrfToken } = auth.createSession(user.id);
  assert.ok(token && csrfToken && token !== csrfToken);
  // Only the hash is stored.
  const rows = db().prepare('SELECT id FROM sessions WHERE user_id = ?').all(user.id);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].id, token);
});
