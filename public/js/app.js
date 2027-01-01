'use strict';

/**
 * LicketySplit client — the original single-file app's behavior,
 * backed by the server API instead of local storage. Same views
 * (Journal, Foods, Mixes, Shop, Settings), same journal skeleton
 * (4 meals × 5 food-type mixes), same servings math (via
 * /js/format.js, shared with the tests).
 */

const F = window.LSFormat;
const FOOD_TYPES = ['Protein', 'Fat', 'Grain', 'Vegetable', 'Fruit'];
const UNITS = ['Gram', 'Tablespoon', 'Ounce', 'Cup', 'Pound', 'Count'];

const state = {
  user: null,
  csrf: null,
  mockMode: false,
  foods: [],
  mixes: [],
  format: 'Fraction',
  entry: null,
  currentDate: localDate(new Date()),
  currentMealId: null,
  shopping: null,
  saveTimer: null,
};

function localDate(d) {
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

const $ = (id) => document.getElementById(id);

/* ---------------- API ---------------- */

async function api(path, options = {}) {
  const opts = { headers: { 'Content-Type': 'application/json' }, ...options };
  if (opts.body && typeof opts.body !== 'string') opts.body = JSON.stringify(opts.body);
  if (opts.method && opts.method !== 'GET' && state.csrf) {
    opts.headers['X-CSRF-Token'] = state.csrf;
  }
  const res = await fetch('/api' + path, opts);
  if (res.status === 401) {
    showAuth();
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
  return data;
}

const foodById = (id) => state.foods.find((f) => f.ID === String(id));
const qty = (n) => F.translateQuantity(n, state.format);

/* ---------------- Auth ---------------- */

/* The loading screen (the logo on purple in index.html) stays up
   until a real view is ready: the sign-in card, or the app with
   its first day loaded. It also stays up for a minimum stretch
   (Daniel asked for a longer load, Dec 28, 2026) so the logo
   actually registers instead of flashing past. A timer
   force-hides it as a backstop so no failure can ever trap the
   user behind it. */
const SPLASH_MIN_MS = 1500;
const splashStart = Date.now();
let splashHidden = false;
let splashTimer = null;
function hideSplash() {
  if (splashHidden || splashTimer) return;
  const wait = SPLASH_MIN_MS - (Date.now() - splashStart);
  if (wait > 0) {
    splashTimer = setTimeout(hideSplashNow, wait);
    return;
  }
  hideSplashNow();
}
function hideSplashNow() {
  if (splashHidden) return;
  splashHidden = true;
  if (splashTimer) { clearTimeout(splashTimer); splashTimer = null; }
  const el = $('splash');
  if (!el) return;
  el.classList.add('done');
  setTimeout(() => el.remove(), 450);
}
setTimeout(hideSplashNow, 6000);

function showAuth() {
  state.user = null;
  $('app-view').hidden = true;
  $('auth-view').hidden = false;
  hideSplash();
}

function showApp() {
  $('auth-view').hidden = true;
  $('app-view').hidden = false;
}

let pendingEmail = '';

async function init() {
  try {
    const cfg = await fetch('/api/config').then((r) => r.json());
    state.mockMode = Boolean(cfg.mockMode);
    if (state.mockMode) $('mock-note').hidden = false;
  } catch { /* config is advisory only */ }

  try {
    const me = await api('/me');
    state.user = me.user;
    state.csrf = me.csrfToken;
    await enterApp();
  } catch {
    showAuth();
  }
}

async function enterApp() {
  showApp();
  $('account-email').textContent = state.user.email;
  await loadData();
  await loadJournal(state.currentDate);
  hideSplash();
}

async function loadData() {
  const [foods, mixes, options] = await Promise.all([
    api('/foods'),
    api('/mixes'),
    api('/options'),
  ]);
  state.foods = foods.foods;
  state.mixes = mixes.mixes;
  state.format = options.options.FoodInMixQuantityDisplayFormat || 'Fraction';
  $('opt-format').value = state.format;
}

$('email-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  pendingEmail = $('email-input').value.trim().toLowerCase();
  $('auth-message').textContent = 'Sending…';
  /* Temporary test door: if the server is configured with a
     TEST_LOGIN_EMAIL and this is that email, it signs straight in
     with no code. Any other answer (404 included) just means "not
     the test account" — fall through to the normal code flow. */
  try {
    const probe = await fetch('/api/auth/test-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: pendingEmail }),
    });
    if (probe.ok) {
      const r = await probe.json();
      state.user = r.user;
      state.csrf = r.csrfToken;
      $('auth-message').textContent = '';
      await enterApp();
      return;
    }
  } catch (err) {
    /* Network hiccup — the code flow below surfaces real errors. */
  }
  try {
    const r = await api('/auth/request-code', { method: 'POST', body: { email: pendingEmail } });
    $('auth-message').textContent = r.message;
    $('email-form').hidden = true;
    $('code-form').hidden = false;
    $('code-input').focus();
  } catch (err) {
    $('auth-message').textContent = err.message;
  }
});

$('code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/auth/verify-code', {
      method: 'POST',
      body: { email: pendingEmail, code: $('code-input').value.trim() },
    });
    state.user = r.user;
    state.csrf = r.csrfToken;
    $('auth-message').textContent = '';
    await enterApp();
  } catch (err) {
    $('auth-message').textContent = err.message;
  }
});

$('code-back').addEventListener('click', () => {
  $('code-form').hidden = true;
  $('email-form').hidden = false;
  $('auth-message').textContent = '';
});

$('mock-login').addEventListener('click', async () => {
  const email = $('email-input').value.trim().toLowerCase();
  if (!email) {
    $('auth-message').textContent = 'Type your email above first.';
    return;
  }
  try {
    const r = await api('/auth/mock-login', { method: 'POST', body: { email } });
    state.user = r.user;
    state.csrf = r.csrfToken;
    await enterApp();
  } catch (err) {
    $('auth-message').textContent = err.message;
  }
});

$('sign-out').addEventListener('click', async () => {
  try {
    await api('/auth/logout', { method: 'POST', body: {} });
  } catch { /* the cookie is gone either way */ }
  state.csrf = null;
  showAuth();
});

/* ---------------- Navigation ---------------- */

function showView(name) {
  const titles = { journal: 'Journal', foods: 'Foods', mixes: 'Mixes', shop: 'Shop', settings: 'Settings' };
  document.querySelectorAll('.tabbar button').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === name)
  );
  for (const v of Object.keys(titles)) {
    $('view-' + v).hidden = v !== name;
  }
  $('bar-title').textContent = titles[name];
  $('servings-chip').style.visibility = name === 'journal' ? 'visible' : 'hidden';
  if (name === 'journal') renderJournal();
  if (name === 'foods') renderFoods();
  if (name === 'mixes') renderMixes();
  if (name === 'shop') renderShopping();
}
document.querySelectorAll('.tabbar button').forEach((b) =>
  b.addEventListener('click', () => showView(b.dataset.view))
);

/* ---------------- Journal ---------------- */

async function loadJournal(dateStr) {
  await flushSave();
  const { entry } = await api('/journal/' + dateStr);
  state.entry = entry;
  state.currentDate = dateStr;
  state.currentMealId = entry.EntryMeals[0] ? entry.EntryMeals[0].ID : null;
  $('journal-date').value = dateStr;
  renderJournal();
}

function currentMeal() {
  if (!state.entry) return null;
  return state.entry.EntryMeals.find((m) => m.ID === state.currentMealId) || state.entry.EntryMeals[0] || null;
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(flushSave, 500);
}

async function flushSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (!state.entry || !state.user) return;
  const entry = state.entry;
  try {
    await api('/journal/' + entry.ID, { method: 'PUT', body: { entry } });
  } catch { /* a later edit re-saves the whole day; nothing is lost silently for long */ }
}

function renderJournal() {
  if (!state.entry) return;
  $('journal-date').value = state.currentDate;
  const tabs = $('meal-tabs');
  tabs.innerHTML = '';
  for (const meal of state.entry.EntryMeals) {
    const btn = document.createElement('button');
    btn.className = 'meal-tab' + (meal.ID === state.currentMealId ? ' active' : '');
    btn.textContent = meal.Nickname || meal.MealName;
    btn.addEventListener('click', () => {
      state.currentMealId = meal.ID;
      renderJournal();
    });
    tabs.appendChild(btn);
  }
  renderMealContent();
}

function renderMealContent() {
  const meal = currentMeal();
  const container = $('journal-content');
  container.innerHTML = '';
  if (!meal) return;

  const notes = document.createElement('textarea');
  notes.className = 'note-area';
  notes.placeholder = 'Meal Notes';
  notes.value = meal.MealNotes || '';
  notes.addEventListener('input', () => {
    meal.MealNotes = notes.value;
    scheduleSave();
  });
  container.appendChild(notes);

  for (const mix of meal.MealMixes) {
    const section = document.createElement('div');
    section.className = 'mix-section';
    const foodsOfType = state.foods.filter((f) => f.FoodType === mix.FoodType);
    /* Only saved mixes of THIS component's type are offered —
       a component's foods, applied mixes included, are always
       its own type (Daniel, Dec 28, 2026). */
    const savedMixOptions = state.mixes
      .filter((m) => m.FoodType === mix.FoodType)
      .map((m) => `<option value="${esc(m.ID)}">${esc(m.Name)}</option>`)
      .join('');
    section.innerHTML = `
      <div class="mix-header" data-toggle="${esc(mix.ID)}">
        <span class="mix-total-display" data-mix-total="${esc(mix.ID)}"></span>
        <span>${mix.ShowMix ? '▲' : '▼'}</span>
      </div>
      <div class="mix-body" ${mix.ShowMix ? '' : 'hidden'}>
        <div class="mix-tools">
          <select id="apply-mix-${esc(mix.ID)}">
            <option value="">Apply Saved Mix...</option>
            ${savedMixOptions}
          </select>
          <button data-apply="${esc(mix.ID)}">Apply</button>
          <button class="btn-save-mix" data-save-mix="${esc(mix.ID)}">Save as Mix</button>
        </div>
        <div data-mix-foods="${esc(mix.ID)}"></div>
        <div class="food-adder">
          <select id="add-${esc(mix.ID)}">
            <option value="">Select Food...</option>
            ${foodsOfType.map((f) => `<option value="${esc(f.ID)}">${esc(f.Name)}</option>`).join('')}
          </select>
          <button data-add-food="${esc(mix.ID)}">+</button>
        </div>
      </div>`;
    container.appendChild(section);

    section.querySelector('[data-toggle]').addEventListener('click', () => {
      mix.ShowMix = !mix.ShowMix;
      scheduleSave();
      renderMealContent();
    });
    section.querySelector('[data-apply]').addEventListener('click', () => applyMyMixToJournal(mix.ID));
    section.querySelector('[data-save-mix]').addEventListener('click', () => saveJournalMixAsMyMix(mix.ID));
    section.querySelector('[data-add-food]').addEventListener('click', () => addFoodToMix(mix.ID));
    renderMixFoods(section, mix);
  }
  updateTotals();
}

function renderMixFoods(section, mix) {
  const holder = section.querySelector(`[data-mix-foods="${CSS.escape(mix.ID)}"]`);
  holder.innerHTML = '';
  for (const f of mix.Foods) {
    const row = document.createElement('div');
    row.className = 'food-item';
    row.innerHTML = `
      <div class="food-name">${esc(f.Name)}: <span data-qty-label>${qty(f.CurrentQuantity)}</span> ${esc(f.UnitOfMeasureDisplayValue || 'oz')}</div>
      <div class="food-controls">
        <button data-dec aria-label="Less">−</button>
        <input type="number" step="${f.UnitOfMeasureIncrement || 0.125}" min="0" value="${f.CurrentQuantity}">
        <button data-inc aria-label="More">+</button>
        <button class="btn-remove" data-remove aria-label="Remove">×</button>
      </div>`;
    const input = row.querySelector('input');
    row.querySelector('[data-dec]').addEventListener('click', () =>
      adjustFood(mix, f, -(f.UnitOfMeasureIncrement || 0.125), input, row));
    row.querySelector('[data-inc]').addEventListener('click', () =>
      adjustFood(mix, f, f.UnitOfMeasureIncrement || 0.125, input, row));
    input.addEventListener('input', () => {
      f.CurrentQuantity = Math.max(0, parseFloat(input.value) || 0);
      row.querySelector('[data-qty-label]').textContent = qty(f.CurrentQuantity);
      scheduleSave();
      updateTotals();
    });
    row.querySelector('[data-remove]').addEventListener('click', () => {
      mix.Foods = mix.Foods.filter((x) => x.ID !== f.ID);
      scheduleSave();
      renderMealContent();
    });
    holder.appendChild(row);
  }
}

function adjustFood(mix, food, delta, input, row) {
  food.CurrentQuantity = Math.max(0, (food.CurrentQuantity || 0) + delta);
  input.value = food.CurrentQuantity;
  row.querySelector('[data-qty-label]').textContent = qty(food.CurrentQuantity);
  scheduleSave();
  updateTotals();
}

function addFoodToMix(mixId) {
  const meal = currentMeal();
  const mix = meal.MealMixes.find((m) => m.ID === mixId);
  const select = $('add-' + mixId);
  const food = foodById(select.value);
  if (!food || food.FoodType !== mix.FoodType) {
    select.value = '';
    return;
  }
  const existing = mix.Foods.find((f) => f.ID === food.ID);
  if (existing) {
    existing.CurrentQuantity = (existing.CurrentQuantity || 0) + (food.FullQuantity || 1);
  } else {
    mix.Foods.push({
      ID: food.ID,
      Name: food.Name,
      CurrentQuantity: food.FullQuantity,
      FullQuantity: food.FullQuantity,
      UnitOfMeasureDisplayValue: food.UnitOfMeasureDisplayValue,
      UnitOfMeasureIncrement: food.UnitOfMeasureIncrement,
    });
  }
  mix.ShowMix = true;
  scheduleSave();
  renderMealContent();
}

function applyMyMixToJournal(mixId) {
  const select = $('apply-mix-' + mixId);
  const saved = state.mixes.find((m) => m.ID === select.value);
  if (!saved) return;
  const meal = currentMeal();
  const mix = meal.MealMixes.find((m) => m.ID === mixId);
  /* A component keeps its own type, always: applying a saved mix
     fills the component with that mix's foods and target, and the
     dropdown only offers mixes of the component's type — this
     guard is the second lock on the same door. */
  if (saved.FoodType !== mix.FoodType) return;
  mix.TargetCount = saved.TargetCount;
  mix.Foods = saved.Foods.map((f) => ({ ...f }));
  mix.ShowMix = true;
  scheduleSave();
  renderMealContent();
}

async function saveJournalMixAsMyMix(mixId) {
  const meal = currentMeal();
  const mix = meal.MealMixes.find((m) => m.ID === mixId);
  if (!mix.Foods.length) {
    await dialogAlert('Nothing to save', 'This mix is empty. Add foods first.');
    return;
  }
  const name = await dialogPrompt('Save as Mix', 'Name for this mix', mix.Name);
  if (!name) return;
  try {
    const { mix: saved } = await api('/mixes', {
      method: 'POST',
      body: { Name: name, FoodType: mix.FoodType, TargetCount: mix.TargetCount || 1, Foods: mix.Foods },
    });
    state.mixes.push(saved);
    state.mixes.sort((a, b) => a.Name.localeCompare(b.Name));
    renderMealContent();
    await dialogAlert('Mix saved', `"${name}" is now in your saved mixes.`);
  } catch (err) {
    await dialogAlert('Something went wrong', err.message);
  }
}

function updateTotals() {
  const meal = currentMeal();
  if (!meal) return;
  const { totals, total } = F.mealTotals(meal);
  for (const mix of meal.MealMixes) {
    const el = document.querySelector(`[data-mix-total="${CSS.escape(mix.ID)}"]`);
    if (!el) continue;
    /* Each component carries its OWN servings, judged against its
       own target (Daniel, Dec 28, 2026) — the green "on target"
       mark lives here, on the component, not on the meal total. */
    const own = totals[mix.FoodType] || 0;
    const target = mix.TargetCount || 1;
    el.textContent = `${mix.Name}: ${qty(own)} Serving(s)`;
    el.classList.toggle('match', own >= target * 0.95 && own <= target * 1.05);
  }
  /* The chip is the meal's plain total across components — a
     number, with no pass/fail color of its own. */
  $('servings-chip').textContent = `Total Servings: ${qty(total)}`;
}

$('date-prev').addEventListener('click', () => changeDate(-1));
$('date-next').addEventListener('click', () => changeDate(1));
$('journal-date').addEventListener('change', (e) => {
  if (e.target.value) loadJournal(e.target.value);
});

function changeDate(delta) {
  const d = new Date(state.currentDate + 'T12:00:00');
  d.setDate(d.getDate() + delta);
  loadJournal(localDate(d));
}

/* ---------------- Foods ---------------- */

function renderFoods() {
  const filter = $('food-filter').value.toLowerCase();
  const list = $('foods-list');
  list.innerHTML = '';
  const foods = state.foods
    .filter((f) => !filter || f.Name.toLowerCase().includes(filter))
    .sort((a, b) => a.Name.localeCompare(b.Name));
  for (const f of foods) {
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `
      <div><h3>${esc(f.Name)}</h3><small>${esc(f.FoodType)} | ${f.FullQuantity} ${esc(f.UnitOfMeasureDisplayValue)}</small></div>
      <div class="row-btns">
        <button data-edit>Edit</button>
        <button class="btn-del" data-del>×</button>
      </div>`;
    div.querySelector('[data-edit]').addEventListener('click', () => openFoodModal(f.ID));
    div.querySelector('[data-del]').addEventListener('click', async () => {
      const ok = await dialogConfirm('Delete this food?', `"${f.Name}" will be removed from your food list.`, 'Delete');
      if (!ok) return;
      try {
        await api('/foods/' + f.ID, { method: 'DELETE' });
        state.foods = state.foods.filter((x) => x.ID !== f.ID);
        renderFoods();
      } catch (err) {
        await dialogAlert('Something went wrong', err.message);
      }
    });
    list.appendChild(div);
  }
}
$('food-filter').addEventListener('input', renderFoods);
$('food-add').addEventListener('click', () => openFoodModal(null));

function openModal(title, bodyHtml) {
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = bodyHtml;
  $('modal-overlay').classList.add('active');
}
/* Set by the dialog helpers below while one is open: closing the
   modal any other way (the Cancel button, a tap on the overlay)
   settles the dialog as "cancelled". */
let modalCloseHook = null;
function closeModal() {
  $('modal-overlay').classList.remove('active');
  $('modal-body').innerHTML = '';
  if (modalCloseHook) {
    const hook = modalCloseHook;
    modalCloseHook = null;
    hook();
  }
}
$('modal-cancel').addEventListener('click', closeModal);
$('modal-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'modal-overlay') closeModal();
});

/* In-app dialogs — the app never uses the browser's built-in
   popups (Daniel, Dec 28, 2026): these render in the same modal
   as the editors, match the design, and can be driven by
   anything that can click the page. Each returns a promise. */

function dialogAlert(title, message) {
  return new Promise((resolve) => {
    openModal(title, `
      <p class="dialog-message">${esc(message)}</p>
      <button class="btn-primary" id="m-dialog-ok">OK</button>`);
    $('modal-cancel').hidden = true;
    const finish = () => {
      modalCloseHook = null;
      $('modal-cancel').hidden = false;
      closeModal();
      resolve();
    };
    modalCloseHook = finish;
    $('m-dialog-ok').addEventListener('click', finish);
  });
}

function dialogConfirm(title, message, confirmLabel) {
  return new Promise((resolve) => {
    openModal(title, `
      <p class="dialog-message">${esc(message)}</p>
      <button class="btn-danger" id="m-dialog-ok">${esc(confirmLabel)}</button>`);
    const finish = (value) => {
      modalCloseHook = null;
      closeModal();
      resolve(value);
    };
    modalCloseHook = () => resolve(false);
    $('m-dialog-ok').addEventListener('click', () => finish(true));
  });
}

function dialogPrompt(title, label, initial = '') {
  return new Promise((resolve) => {
    openModal(title, `
      <div class="form-group"><label>${esc(label)}</label><input id="m-dialog-input" value="${esc(initial)}"></div>
      <button class="btn-primary" id="m-dialog-ok">Save</button>`);
    const input = $('m-dialog-input');
    input.focus();
    input.select();
    const finish = (value) => {
      modalCloseHook = null;
      closeModal();
      resolve(value);
    };
    modalCloseHook = () => resolve(null);
    const submit = () => finish(input.value.trim() || null);
    $('m-dialog-ok').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  });
}

function openFoodModal(id) {
  const food = id
    ? foodById(id)
    : { ID: '', Name: '', FoodType: 'Protein', UnitOfMeasure: 'Ounce', FullQuantity: 1 };
  openModal(id ? 'Edit Food' : 'Add Food', `
    <div class="form-group"><label>Name</label><input id="m-food-name" value="${esc(food.Name)}"></div>
    <div class="form-group"><label>Type</label><select id="m-food-type">
      ${FOOD_TYPES.map((t) => `<option value="${t}" ${food.FoodType === t ? 'selected' : ''}>${t}</option>`).join('')}
    </select></div>
    <div class="form-group"><label>Unit</label><select id="m-food-unit">
      ${UNITS.map((u) => `<option value="${u}" ${food.UnitOfMeasure === u ? 'selected' : ''}>${u}</option>`).join('')}
    </select></div>
    <div class="form-group"><label>Serving Qty</label><input type="number" id="m-food-qty" step="any" min="0" value="${food.FullQuantity}"></div>
    <button class="btn-primary" id="m-food-save">Save</button>`);
  $('m-food-save').addEventListener('click', async () => {
    const body = {
      Name: $('m-food-name').value.trim(),
      FoodType: $('m-food-type').value,
      UnitOfMeasure: $('m-food-unit').value,
      FullQuantity: parseFloat($('m-food-qty').value) || 1,
    };
    if (!body.Name) {
      await dialogAlert('Name needed', 'Please enter a name for this food.');
      return;
    }
    try {
      if (id) {
        const { food: saved } = await api('/foods/' + id, { method: 'PUT', body });
        Object.assign(foodById(id), saved);
      } else {
        const { food: saved } = await api('/foods', { method: 'POST', body });
        state.foods.push(saved);
      }
      closeModal();
      renderFoods();
    } catch (err) {
      await dialogAlert('Something went wrong', err.message);
    }
  });
}

/* ---------------- Mixes ---------------- */

function renderMixes() {
  const filter = $('mix-filter').value.toLowerCase();
  const list = $('mixes-list');
  list.innerHTML = '';
  for (const m of state.mixes.filter((x) => !filter || x.Name.toLowerCase().includes(filter))) {
    const details = m.Foods.map(
      (f) => `${esc(f.Name)}: ${qty(f.CurrentQuantity)} ${esc(f.UnitOfMeasureDisplayValue || 'oz')}`
    ).join(', ');
    const div = document.createElement('div');
    div.className = 'list-item';
    div.innerHTML = `
      <div><h3>${esc(m.Name)}</h3><small>${esc(m.FoodType)} | Servings: ${esc(m.TargetCount)}</small><br><small>${details}</small></div>
      <div class="row-btns">
        <button data-edit>Edit</button>
        <button class="btn-del" data-del>×</button>
      </div>`;
    div.querySelector('[data-edit]').addEventListener('click', () => openMixModal(m.ID));
    div.querySelector('[data-del]').addEventListener('click', async () => {
      const ok = await dialogConfirm('Delete this mix?', `"${m.Name}" will be removed from your saved mixes.`, 'Delete');
      if (!ok) return;
      try {
        await api('/mixes/' + m.ID, { method: 'DELETE' });
        state.mixes = state.mixes.filter((x) => x.ID !== m.ID);
        renderMixes();
      } catch (err) {
        await dialogAlert('Something went wrong', err.message);
      }
    });
    list.appendChild(div);
  }
}
$('mix-filter').addEventListener('input', renderMixes);
$('mix-add').addEventListener('click', () => openMixModal(null));

function mixFoodRowHtml(foodItem, typeFoods) {
  const selected = foodItem ? foodItem.ID : '';
  const options = typeFoods
    .map((ff) => `<option value="${esc(ff.ID)}" ${ff.ID === selected ? 'selected' : ''}>${esc(ff.Name)}</option>`)
    .join('');
  const unitLabel = foodItem ? foodItem.UnitOfMeasureDisplayValue || 'oz' : 'oz';
  const amount = foodItem ? foodItem.CurrentQuantity || 0 : 1;
  return `
    <div class="mix-food-row">
      <select class="mix-food-select">${options}</select>
      <input type="number" class="mix-food-qty" value="${amount}" step="0.125" min="0">
      <span class="unit-label">${esc(unitLabel)}</span>
      <button type="button" class="mix-row-remove">×</button>
    </div>`;
}

function openMixModal(id) {
  const mix = id
    ? state.mixes.find((m) => m.ID === id)
    : { ID: '', Name: '', FoodType: 'Protein', TargetCount: 1, Foods: [] };
  const typeFoods = state.foods
    .filter((f) => f.FoodType === mix.FoodType)
    .sort((a, b) => a.Name.localeCompare(b.Name));
  openModal(id ? 'Edit Mix' : 'Add Mix', `
    <div class="form-group"><label>Name</label><input id="m-mix-name" value="${esc(mix.Name)}"></div>
    <div class="form-group"><label>Type</label><select id="m-mix-type">
      ${FOOD_TYPES.map((t) => `<option value="${t}" ${mix.FoodType === t ? 'selected' : ''}>${t}</option>`).join('')}
    </select></div>
    <div class="form-group"><label>Target Servings</label><input type="number" id="m-mix-target" step="any" min="0" value="${mix.TargetCount || 1}"></div>
    <div class="form-group">
      <label>Ingredients</label>
      <div id="m-mix-foods-list">${mix.Foods.map((f) => mixFoodRowHtml(f, typeFoods)).join('')}</div>
      <div class="mix-add-row">
        <select id="m-mix-add-food">
          <option value="">Select Food...</option>
          ${typeFoods.map((f) => `<option value="${esc(f.ID)}">${esc(f.Name)}</option>`).join('')}
        </select>
        <input type="number" id="m-mix-add-qty" value="1" step="0.125" min="0">
        <button type="button" id="m-mix-add-btn">+</button>
      </div>
      <div class="mix-totals">Total Servings: <span id="m-mix-total-val">0</span></div>
    </div>
    <button class="btn-primary" id="m-mix-save">Save</button>`);

  const refreshRowMeta = () => {
    document.querySelectorAll('#m-mix-foods-list .mix-food-row').forEach((row) => {
      const sel = row.querySelector('.mix-food-select');
      const food = foodById(sel.value);
      row.querySelector('.unit-label').textContent = food ? food.UnitOfMeasureDisplayValue : 'oz';
      row.querySelector('.mix-food-qty').step = food ? food.UnitOfMeasureIncrement : 0.125;
    });
    updateMixModalTotals();
  };
  const updateMixModalTotals = () => {
    let total = 0;
    document.querySelectorAll('#m-mix-foods-list .mix-food-row').forEach((row) => {
      const food = foodById(row.querySelector('.mix-food-select').value);
      const amount = parseFloat(row.querySelector('.mix-food-qty').value) || 0;
      if (food) total += amount / (food.FullQuantity || 1);
    });
    $('m-mix-total-val').textContent = qty(Math.round(total * 100) / 100);
  };
  const wireRow = (row) => {
    row.querySelector('.mix-row-remove').addEventListener('click', () => {
      row.remove();
      updateMixModalTotals();
    });
    row.querySelector('.mix-food-select').addEventListener('change', refreshRowMeta);
    row.querySelector('.mix-food-qty').addEventListener('input', updateMixModalTotals);
  };
  document.querySelectorAll('#m-mix-foods-list .mix-food-row').forEach(wireRow);
  refreshRowMeta();

  $('m-mix-type').addEventListener('change', () => {
    const type = $('m-mix-type').value;
    const foodsOfType = state.foods
      .filter((f) => f.FoodType === type)
      .sort((a, b) => a.Name.localeCompare(b.Name));
    document.querySelectorAll('#m-mix-foods-list .mix-food-select, #m-mix-add-food').forEach((sel) => {
      const current = sel.value;
      sel.innerHTML =
        (sel.id === 'm-mix-add-food' ? '<option value="">Select Food...</option>' : '') +
        foodsOfType.map((f) => `<option value="${esc(f.ID)}" ${f.ID === current ? 'selected' : ''}>${esc(f.Name)}</option>`).join('');
    });
    refreshRowMeta();
  });

  $('m-mix-add-btn').addEventListener('click', () => {
    const sel = $('m-mix-add-food');
    if (!sel.value) return;
    const food = foodById(sel.value);
    const type = $('m-mix-type').value;
    const foodsOfType = state.foods
      .filter((f) => f.FoodType === type)
      .sort((a, b) => a.Name.localeCompare(b.Name));
    const holder = document.createElement('div');
    holder.innerHTML = mixFoodRowHtml(
      { ...food, CurrentQuantity: parseFloat($('m-mix-add-qty').value) || 0 },
      foodsOfType
    );
    const row = holder.firstElementChild;
    $('m-mix-foods-list').appendChild(row);
    wireRow(row);
    refreshRowMeta();
  });

  $('m-mix-save').addEventListener('click', async () => {
    const name = $('m-mix-name').value.trim();
    if (!name) {
      await dialogAlert('Name needed', 'Please enter a name for this mix.');
      return;
    }
    const foods = [];
    const seen = new Set();
    document.querySelectorAll('#m-mix-foods-list .mix-food-row').forEach((row) => {
      const foodId = row.querySelector('.mix-food-select').value;
      if (!foodId || seen.has(foodId)) return;
      seen.add(foodId);
      const food = foodById(foodId);
      if (!food) return;
      foods.push({
        ID: food.ID,
        Name: food.Name,
        CurrentQuantity: parseFloat(row.querySelector('.mix-food-qty').value) || 0,
        FullQuantity: food.FullQuantity,
        UnitOfMeasureDisplayValue: food.UnitOfMeasureDisplayValue,
        UnitOfMeasureIncrement: food.UnitOfMeasureIncrement,
      });
    });
    const body = {
      Name: name,
      FoodType: $('m-mix-type').value,
      TargetCount: parseFloat($('m-mix-target').value) || 1,
      Foods: foods,
    };
    try {
      if (id) {
        const { mix: saved } = await api('/mixes/' + id, { method: 'PUT', body });
        Object.assign(state.mixes.find((m) => m.ID === id), saved);
      } else {
        const { mix: saved } = await api('/mixes', { method: 'POST', body });
        state.mixes.push(saved);
        state.mixes.sort((a, b) => a.Name.localeCompare(b.Name));
      }
      closeModal();
      renderMixes();
    } catch (err) {
      await dialogAlert('Something went wrong', err.message);
    }
  });
}

/* ---------------- Shopping ---------------- */

function renderShopping() {
  if (!$('shop-start').value) $('shop-start').value = state.currentDate;
  if (!$('shop-end').value) $('shop-end').value = state.currentDate;
  const container = $('shopping-list-content');
  container.innerHTML = '';
  if (!state.shopping) return;
  for (const group of state.shopping) {
    if (!group.Foods.length) continue;
    const div = document.createElement('div');
    div.className = 'shop-group';
    div.innerHTML = `<h3>${esc(group.Name)}</h3>`;
    for (const f of group.Foods) {
      const item = document.createElement('div');
      item.className = 'checkbox-item';
      item.innerHTML = `
        <input type="checkbox" ${f.IsChecked ? 'checked' : ''}>
        <input type="number" step="0.1" min="0" value="${f.CurrentQuantity || 0}">
        <span>${esc(f.UnitOfMeasureDisplayValue || 'oz')} ${esc(f.Name)}</span>`;
      item.querySelector('[type="checkbox"]').addEventListener('change', (e) => {
        f.IsChecked = e.target.checked;
      });
      item.querySelector('[type="number"]').addEventListener('input', (e) => {
        f.CurrentQuantity = parseFloat(e.target.value) || 0;
      });
      div.appendChild(item);
    }
    container.appendChild(div);
  }
}

$('shop-generate').addEventListener('click', async () => {
  const from = $('shop-start').value;
  const to = $('shop-end').value;
  if (!from || !to) return;
  try {
    const { entries } = await api(`/journal?from=${from}&to=${to}`);
    state.shopping = F.buildShoppingList(entries);
    renderShopping();
  } catch (err) {
    await dialogAlert('Something went wrong', err.message);
  }
});
$('shop-x2').addEventListener('click', () => {
  if (state.shopping) { F.multiplyShoppingList(state.shopping, 2); renderShopping(); }
});
$('shop-x4').addEventListener('click', () => {
  if (state.shopping) { F.multiplyShoppingList(state.shopping, 4); renderShopping(); }
});
$('shop-clear').addEventListener('click', () => {
  if (state.shopping) { F.clearCheckedShoppingList(state.shopping); renderShopping(); }
});

/* ---------------- Share a day as a picture ----------------
   Renders the open journal day onto a canvas — the day's meals,
   each component with its own servings, and the foods under it —
   and hands the PNG to the share sheet (or downloads it where
   sharing files isn't supported), so Daniel can send the day to
   someone in a chat (Dec 28, 2026). Drawn in the app's purple:
   deep background, the original's #683ab7 band, white text. */

function dayShareLines() {
  const lines = [];
  let any = false;
  for (const meal of state.entry.EntryMeals) {
    const { totals } = F.mealTotals(meal);
    const mealLines = [];
    for (const mix of meal.MealMixes) {
      if (!mix.Foods.length) continue;
      const own = totals[mix.FoodType] || 0;
      const target = mix.TargetCount || 1;
      const onTarget = own >= target * 0.95 && own <= target * 1.05;
      mealLines.push({
        kind: 'comp',
        text: `${mix.Name} — ${qty(own)} serving${own === 1 ? '' : 's'}${onTarget ? ' ✓' : ''}`,
        onTarget,
      });
      for (const f of mix.Foods) {
        mealLines.push({
          kind: 'food',
          text: `${f.Name}: ${qty(f.CurrentQuantity)} ${f.UnitOfMeasureDisplayValue || 'oz'}`,
        });
      }
    }
    if (meal.MealNotes) mealLines.push({ kind: 'note', text: meal.MealNotes });
    if (mealLines.length) {
      any = true;
      lines.push({ kind: 'meal', text: meal.MealName }, ...mealLines);
    }
  }
  if (!any) lines.push({ kind: 'food', text: 'Nothing logged this day yet.' });
  return lines;
}

function renderDayCanvas() {
  const S = 2; // draw at 2x so the picture stays crisp in chats
  const W = 440 * S;
  const PAD = 28 * S;
  const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const styles = {
    meal: { font: `700 ${25 * S}px ${FONT}`, color: '#ffffff', gap: 30 * S, indent: 0 },
    comp: { font: `600 ${19 * S}px ${FONT}`, color: '#cdbcf0', gap: 24 * S, indent: 0 },
    food: { font: `400 ${18 * S}px ${FONT}`, color: '#ffffff', gap: 23 * S, indent: 18 * S },
    note: { font: `italic 400 ${16 * S}px ${FONT}`, color: '#cdbcf0', gap: 22 * S, indent: 0 },
  };
  const [y, mo, d] = state.currentDate.split('-').map(Number);
  const dateLabel = new Date(y, mo - 1, d).toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
  const lines = dayShareLines();

  const meas = document.createElement('canvas').getContext('2d');
  const fit = (text, style) => {
    let size = parseInt(style.font.match(/(\d+)px/)[1], 10);
    meas.font = style.font;
    while (meas.measureText(text).width > W - PAD * 2 - style.indent && size > 11 * S) {
      size -= S;
      meas.font = style.font.replace(/\d+px/, `${size}px`);
    }
    return meas.font;
  };

  const headerH = 108 * S;
  const footerH = 44 * S;
  let bodyH = 10 * S;
  for (const line of lines) bodyH += styles[line.kind].gap;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = headerH + bodyH + footerH;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1d0228';
  ctx.fillRect(0, 0, W, canvas.height);
  ctx.fillStyle = '#683ab7';
  ctx.fillRect(0, 0, W, headerH);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${30 * S}px ${FONT}`;
  ctx.fillText('LicketySplit', PAD, 44 * S);
  ctx.fillStyle = '#e9e2fb';
  ctx.font = `400 ${19 * S}px ${FONT}`;
  ctx.fillText(dateLabel, PAD, 78 * S);

  let cy = headerH + 28 * S;
  for (const line of lines) {
    const style = styles[line.kind];
    ctx.font = fit(line.text, style);
    ctx.fillStyle = line.kind === 'comp' && line.onTarget ? '#4ade80' : style.color;
    ctx.fillText(line.text, PAD + style.indent, cy);
    cy += style.gap;
  }

  ctx.fillStyle = '#9575cd';
  ctx.font = `400 ${13 * S}px ${FONT}`;
  ctx.fillText('Shared from LicketySplit', PAD, canvas.height - 16 * S);
  return canvas;
}

async function shareDayAsImage() {
  if (!state.entry) return;
  const canvas = renderDayCanvas();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return;
  const file = new File([blob], `licketysplit-${state.currentDate}.png`, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'My LicketySplit day' });
      return;
    } catch {
      return; // the user closed the share sheet — nothing more to do
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  await dialogAlert('Picture saved', 'Your day was downloaded as a picture — you can send that file in any chat.');
}

$('share-day').addEventListener('click', shareDayAsImage);

/* ---------------- Settings ---------------- */

$('opt-format').addEventListener('change', async (e) => {
  try {
    const { options } = await api('/options', {
      method: 'PUT',
      body: { FoodInMixQuantityDisplayFormat: e.target.value },
    });
    state.format = options.FoodInMixQuantityDisplayFormat;
    renderMealContent();
  } catch (err) {
    await dialogAlert('Something went wrong', err.message);
  }
});

/* Install the PWA (Daniel, Dec 28, 2026: "I should have an
   option to download the PWA on mobile"). Chrome/Android fire
   beforeinstallprompt — keep the event and offer it from the
   button. Where the browser never offers it (iOS Safari), the
   button explains the manual route for the device at hand.
   Opened FROM the installed app, though, the whole section has
   nothing left to offer — it only ever said "Already
   installed" — so it is hidden outright in that state
   (Daniel, Dec 31, 2026: "when you have installed as a pwa
   that link doesn't show when you load the pwa"). */
let installPromptEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPromptEvent = e;
});

/* The standalone test is the one the install button's click
   handler uses below: a standalone display mode, or iOS's
   navigator.standalone. Decided here, during script load,
   before init() shows any view — no flash of the section. */
const standaloneQuery = window.matchMedia('(display-mode: standalone)');
function updateInstallSection() {
  $('install-section').hidden =
    standaloneQuery.matches || window.navigator.standalone === true;
}
updateInstallSection();
if (typeof standaloneQuery.addEventListener === 'function') {
  standaloneQuery.addEventListener('change', updateInstallSection);
} else if (typeof standaloneQuery.addListener === 'function') {
  standaloneQuery.addListener(updateInstallSection); // older Safari
}

window.addEventListener('appinstalled', () => {
  installPromptEvent = null;
  $('install-note').textContent = 'LicketySplit is installed on this device.';
  updateInstallSection();
});
$('install-app').addEventListener('click', async () => {
  if (installPromptEvent) {
    installPromptEvent.prompt();
    await installPromptEvent.userChoice;
    installPromptEvent = null;
    return;
  }
  if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone) {
    await dialogAlert('Already installed', 'LicketySplit is already installed on this device — it opens from your home screen.');
    return;
  }
  const ua = navigator.userAgent;
  let how;
  if (/iphone|ipad|ipod/i.test(ua)) {
    how = 'In Safari, tap the Share button (the square with an arrow pointing up), then tap "Add to Home Screen".';
  } else if (/android/i.test(ua)) {
    how = 'Open your browser menu (the three dots), then tap "Install app" or "Add to Home screen".';
  } else {
    how = 'Use the install icon in your browser\'s address bar, or its menu option "Install LicketySplit".';
  }
  await dialogAlert('Install LicketySplit', how);
});

/* Save the open day before the tab closes — the original saved on
   every keystroke to local storage; the debounce covers normal
   use, this covers the abrupt ones. */
window.addEventListener('beforeunload', () => {
  if (state.entry && state.user && state.csrf) {
    const body = JSON.stringify({ entry: state.entry });
    fetch('/api/journal/' + state.entry.ID, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
      body,
      keepalive: true,
    }).catch(() => {});
  }
});

init();
