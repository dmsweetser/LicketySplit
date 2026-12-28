'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { DEFAULT_FOODS } = require('./seed');

/** Where the database file lives: DATA_DIR when set (production
 *  points it at the persistent volume), '/data' in production
 *  without one, './data' for local development. */
function dataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  return process.env.NODE_ENV === 'production' ? '/data' : './data';
}

let db = null;

/** The one database connection for the whole process (lazy
 *  singleton): opens the file, turns on WAL + foreign keys, and
 *  lays down the schema — once. */
function getDb() {
  if (db) return db;
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  db = new Database(path.join(dir, 'licketysplit.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- The one display option the original app had: 'Fraction' | 'Decimal'
  quantity_format TEXT NOT NULL DEFAULT 'Fraction'
    CHECK (quantity_format IN ('Fraction', 'Decimal'))
);

CREATE TABLE IF NOT EXISTS login_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,          -- HMAC-SHA256(email:code); the code itself is never stored
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,         -- 10 minutes from creation
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT                      -- set on success or when superseded by a newer code
);
CREATE INDEX IF NOT EXISTS idx_login_codes_email ON login_codes(email);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,              -- sha256(session token); the token itself is never stored
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- One row per food in a user's master list. Field names in the API
-- mirror the original app's shapes (Name, UnitOfMeasure, ...).
CREATE TABLE IF NOT EXISTS foods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,               -- a UNITS_OF_MEASURE FullName, e.g. 'Ounce'
  full_quantity REAL NOT NULL,      -- one serving, in the food's unit
  food_type TEXT NOT NULL CHECK (food_type IN ('Protein','Fat','Grain','Vegetable','Fruit'))
);
CREATE INDEX IF NOT EXISTS idx_foods_user ON foods(user_id);

-- A saved mix: a named set of foods (one food type) with quantities.
-- The ingredient list is a JSON document in the original app's shape:
-- [{ ID, Name, CurrentQuantity, FullQuantity,
--     UnitOfMeasureDisplayValue, UnitOfMeasureIncrement }]
CREATE TABLE IF NOT EXISTS mixes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  food_type TEXT NOT NULL CHECK (food_type IN ('Protein','Fat','Grain','Vegetable','Fruit')),
  target_count REAL NOT NULL DEFAULT 1,
  foods TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_mixes_user ON mixes(user_id);

-- One row per journal day. The day is a JSON document in the
-- original app's shape: { EntryMeals: [ { ID, MealName, MealNotes,
-- MealMixes: [...], CurrentTotals, IsFavorite, Nickname } ] } —
-- the same structure the original kept in local storage, so the
-- journal behaves exactly as it always did.
CREATE TABLE IF NOT EXISTS journal_days (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,               -- 'YYYY-MM-DD'
  data TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);

-- Mock mode ONLY (see src/mock.js): sign-in codes "emailed" while
-- MOCK_MODE is on land here in PLAINTEXT so the try-out page
-- /mock-outbox can show them. The table stays empty in any real
-- deployment — mock mode must never be enabled in production.
CREATE TABLE IF NOT EXISTS mock_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

/** Give a brand-new account its starting food list (the original
 *  app's built-in 146 foods). Called once, at account creation. */
function seedFoodsForUser(db, userId) {
  const insert = db.prepare(
    'INSERT INTO foods (user_id, name, unit, full_quantity, food_type) VALUES (?, ?, ?, ?, ?)'
  );
  db.transaction(() => {
    for (const f of DEFAULT_FOODS) {
      insert.run(userId, f.Name, f.UnitOfMeasure, f.FullQuantity, f.FoodType);
    }
  })();
}

module.exports = { getDb, dataDir, seedFoodsForUser };
