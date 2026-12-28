'use strict';

/* End-to-end over real HTTP, in-process: the server listens on an
   ephemeral port and the test drives it with fetch — sign-in by
   emailed code (captured through the mailer's test transport),
   foods, mixes, the journal day, and the shopping-list input.
   This is also the smoke check for the whole app. */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'licketysplit-api-test-'));
process.env.NODE_ENV = 'test';

const mailer = require('../src/mailer');
const { app } = require('../src/server');
const F = require('../public/js/format.js');
const { DEFAULT_FOODS } = require('../src/seed');

let server;
let base;
let cookie = '';
let csrf = '';
let capturedCode = null;

mailer.setTransport(async (message) => {
  capturedCode = message.code;
  return { delivered: false, reason: 'test_capture' };
});

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function call(method, pathName, body, headers = {}) {
  const res = await fetch(base + pathName, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookie) {
    if (c.startsWith('ls_session=')) cookie = c.split(';')[0];
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test('the whole flow: sign in, stock the kitchen, plan a day, shop for it', async () => {
  // Signed out, the data doors are shut.
  let r = await call('GET', '/api/foods');
  assert.equal(r.status, 401);

  // Request a code — the response is generic; the code arrives by "email".
  r = await call('POST', '/api/auth/request-code', { email: 'cook@example.com' });
  assert.equal(r.status, 200);
  assert.match(capturedCode, /^\d{6}$/);

  // A wrong code is refused with the one generic message.
  const wrong = capturedCode === '000000' ? '000001' : '000000';
  r = await call('POST', '/api/auth/verify-code', { email: 'cook@example.com', code: wrong });
  assert.equal(r.status, 401);
  assert.equal(r.data.error, 'invalid_code');

  // The right code creates the account and starts a session.
  r = await call('POST', '/api/auth/verify-code', { email: 'cook@example.com', code: capturedCode });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.email, 'cook@example.com');
  csrf = r.data.csrfToken;
  assert.ok(csrf);
  assert.ok(cookie.startsWith('ls_session='));

  // The account opens with the built-in food list.
  r = await call('GET', '/api/foods');
  assert.equal(r.status, 200);
  assert.equal(r.data.foods.length, DEFAULT_FOODS.length);
  const chicken = r.data.foods.find((f) => f.Name === "Chicken (Women's Portion)");
  assert.ok(chicken);
  assert.equal(chicken.FullQuantity, 4);
  assert.equal(chicken.UnitOfMeasureDisplayValue, 'oz');
  assert.equal(chicken.UnitOfMeasureIncrement, 0.125);

  // Mutations demand the CSRF token.
  r = await call('POST', '/api/foods', {
    Name: 'Test Berries', UnitOfMeasure: 'Ounce', FullQuantity: 6, FoodType: 'Fruit',
  });
  assert.equal(r.status, 403);
  r = await call('POST', '/api/foods', {
    Name: 'Test Berries', UnitOfMeasure: 'Ounce', FullQuantity: 6, FoodType: 'Fruit',
  }, { 'X-CSRF-Token': csrf });
  assert.equal(r.status, 201);
  const testBerries = r.data.food;
  assert.equal(testBerries.Name, 'Test Berries');

  // Bad input is a 400, not a row.
  r = await call('POST', '/api/foods', {
    Name: 'Nope', UnitOfMeasure: 'Furlong', FullQuantity: 1, FoodType: 'Fruit',
  }, { 'X-CSRF-Token': csrf });
  assert.equal(r.status, 400);

  // A saved mix: one serving of chicken.
  r = await call('POST', '/api/mixes', {
    Name: 'Chicken Plate',
    FoodType: 'Protein',
    TargetCount: 1,
    Foods: [{
      ID: chicken.ID, Name: chicken.Name, CurrentQuantity: 4, FullQuantity: chicken.FullQuantity,
      UnitOfMeasureDisplayValue: 'oz', UnitOfMeasureIncrement: 0.125,
    }],
  }, { 'X-CSRF-Token': csrf });
  assert.equal(r.status, 201);
  assert.equal(r.data.mix.Foods.length, 1);
  assert.equal(F.mixServings(r.data.mix.Foods), 1);

  // A fresh journal day arrives as the original's skeleton:
  // 4 meals, each with one mix per food type.
  r = await call('GET', '/api/journal/2026-12-28');
  assert.equal(r.status, 200);
  assert.equal(r.data.entry.EntryMeals.length, 4);
  assert.deepEqual(
    r.data.entry.EntryMeals.map((m) => m.MealName),
    ['Breakfast', 'Lunch', 'Dinner', 'Other']
  );
  for (const meal of r.data.entry.EntryMeals) {
    assert.equal(meal.MealMixes.length, 5);
  }

  // Plan breakfast: 8 oz chicken (2 servings) + 12 test berries (2 servings).
  const entry = r.data.entry;
  const breakfast = entry.EntryMeals[0];
  breakfast.MealMixes.find((m) => m.FoodType === 'Protein').Foods.push({
    ID: chicken.ID, Name: chicken.Name, CurrentQuantity: 8, FullQuantity: 4,
    UnitOfMeasureDisplayValue: 'oz', UnitOfMeasureIncrement: 0.125,
  });
  breakfast.MealMixes.find((m) => m.FoodType === 'Fruit').Foods.push({
    ID: testBerries.ID, Name: testBerries.Name, CurrentQuantity: 12, FullQuantity: 6,
    UnitOfMeasureDisplayValue: 'oz', UnitOfMeasureIncrement: 0.125,
  });
  const totals = F.mealTotals(breakfast);
  assert.equal(totals.total, 4);
  r = await call('PUT', '/api/journal/2026-12-28', { entry }, { 'X-CSRF-Token': csrf });
  assert.equal(r.status, 200);

  // The day reads back as saved, and the shopping list aggregates it.
  r = await call('GET', '/api/journal?from=2026-12-28&to=2026-12-28');
  assert.equal(r.status, 200);
  assert.equal(r.data.entries.length, 1);
  const groups = F.buildShoppingList(r.data.entries);
  assert.equal(groups.find((g) => g.Name === 'Protein').Foods[0].CurrentQuantity, 8);
  assert.equal(groups.find((g) => g.Name === 'Fruit').Foods[0].CurrentQuantity, 12);

  // The display option round-trips.
  r = await call('PUT', '/api/options', { FoodInMixQuantityDisplayFormat: 'Decimal' }, { 'X-CSRF-Token': csrf });
  assert.equal(r.status, 200);
  r = await call('GET', '/api/options');
  assert.equal(r.data.options.FoodInMixQuantityDisplayFormat, 'Decimal');

  // Sign out kills the session.
  r = await call('POST', '/api/auth/logout', {}, { 'X-CSRF-Token': csrf });
  assert.equal(r.status, 200);
  cookie = '';
  r = await call('GET', '/api/me');
  assert.equal(r.status, 401);
});

test('mock-login answers 404 while mock mode is off', async () => {
  const r = await call('POST', '/api/auth/mock-login', { email: 'sneak@example.com' });
  assert.equal(r.status, 404);
});

test('test-login: 404 until TEST_LOGIN_EMAIL names the account, then code-free', async () => {
  // Unconfigured: the door does not exist, even for the test email.
  let r = await call('POST', '/api/auth/test-login', { email: 'test@test.com' });
  assert.equal(r.status, 404);

  process.env.TEST_LOGIN_EMAIL = 'test@test.com';
  try {
    // A different email gets the same 404 — the door stays invisible.
    r = await call('POST', '/api/auth/test-login', { email: 'someoneelse@example.com' });
    assert.equal(r.status, 404);
    // The named email signs straight in, seeded like any new account.
    r = await call('POST', '/api/auth/test-login', { email: 'test@test.com' });
    assert.equal(r.status, 201);
    assert.equal(r.data.user.email, 'test@test.com');
    csrf = r.data.csrfToken;
    r = await call('GET', '/api/foods');
    assert.equal(r.status, 200);
    assert.equal(r.data.foods.length, DEFAULT_FOODS.length);
    r = await call('POST', '/api/auth/logout', {}, { 'X-CSRF-Token': csrf });
    assert.equal(r.status, 200);
    cookie = '';
  } finally {
    delete process.env.TEST_LOGIN_EMAIL;
  }
  // And once unconfigured again, it is gone.
  r = await call('POST', '/api/auth/test-login', { email: 'test@test.com' });
  assert.equal(r.status, 404);
});

test('health and shell are served', async () => {
  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  const shell = await fetch(base + '/app');
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.match(html, /LicketySplit/);
  const sw = await fetch(base + '/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('cache-control') || '', /no-cache/);
});
