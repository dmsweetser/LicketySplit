'use strict';

const { FOOD_TYPES, MEALS } = require('./seed');

/**
 * The journal day document — the same shape the original app kept
 * in local storage: a day has meals (Breakfast, Lunch, Dinner,
 * Other); each meal has one mix per food type; each mix holds
 * foods with quantities. The server stores the document as JSON
 * per (user, date) and builds this empty skeleton on first view
 * of a day, exactly as the original did.
 */
function emptyDay(dateStr) {
  const entryMeals = MEALS.map((mealName) => {
    const meal = {
      ID: `${dateStr}_${mealName}`,
      MealName: mealName,
      MealNotes: '',
      MealMixes: [],
      CurrentTotals: {},
      IsFavorite: false,
      Nickname: '',
    };
    for (const ft of FOOD_TYPES) {
      meal.MealMixes.push({
        ID: `${dateStr}_${mealName}_${ft}`,
        Name: ft,
        FoodType: ft,
        Foods: [],
        TargetCount: 1,
        ShowMix: false,
      });
      meal.CurrentTotals[ft] = '0';
    }
    return meal;
  });
  return { ID: dateStr, EntryDate: dateStr, EntryMeals: entryMeals };
}

const isFiniteNumber = (n) => typeof n === 'number' && Number.isFinite(n);
const clampQty = (n) => (isFiniteNumber(n) && n > 0 ? Math.min(n, 100000) : 0);

/**
 * Sanitize a mix/journal food list coming from the client: keep
 * the original's item shape, force quantities to sane numbers, and
 * cap the list so a bad client can't store a monster document.
 * Snapshots (Name, FullQuantity, unit display/increment) are
 * refreshed from the user's master foods when the ID matches —
 * the same thing the original's save handlers did.
 */
function sanitizeFoodItems(items, masterById) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of items.slice(0, 200)) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.ID ?? '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const master = masterById.get(id);
    out.push({
      ID: id,
      Name: master ? master.Name : String(raw.Name || 'Unknown').slice(0, 200),
      CurrentQuantity: clampQty(raw.CurrentQuantity),
      FullQuantity: master ? master.FullQuantity : clampQty(raw.FullQuantity) || 1,
      UnitOfMeasureDisplayValue: master
        ? master.UnitOfMeasureDisplayValue
        : String(raw.UnitOfMeasureDisplayValue || 'oz').slice(0, 10),
      UnitOfMeasureIncrement: master
        ? master.UnitOfMeasureIncrement
        : clampQty(raw.UnitOfMeasureIncrement) || 0.125,
    });
  }
  return out;
}

/** Sanitize a whole journal day document from the client. Meals
 *  and mixes keep their identity fields; food lists go through
 *  sanitizeFoodItems; notes are length-capped. */
function sanitizeDay(doc, masterById) {
  const meals = Array.isArray(doc && doc.EntryMeals) ? doc.EntryMeals.slice(0, 8) : [];
  return {
    EntryMeals: meals.map((m) => {
      const mixes = Array.isArray(m && m.MealMixes) ? m.MealMixes.slice(0, 8) : [];
      return {
        ID: String((m && m.ID) || ''),
        MealName: String((m && m.MealName) || '').slice(0, 50),
        MealNotes: String((m && m.MealNotes) || '').slice(0, 2000),
        MealMixes: mixes.map((mix) => {
          const name = String((mix && mix.Name) || '').slice(0, 50);
          return {
            ID: String((mix && mix.ID) || ''),
            Name: name,
            /* A journal component's type IS its name (the Protein
               slot is the protein component). Aligning the two
               here heals any drift a client may have stored and
               guarantees a component can never quietly become
               another type (Daniel, Dec 28, 2026). */
            FoodType: FOOD_TYPES.includes(name)
              ? name
              : FOOD_TYPES.includes(mix && mix.FoodType)
                ? mix.FoodType
                : 'Protein',
            Foods: sanitizeFoodItems(mix && mix.Foods, masterById),
            TargetCount: clampQty(mix && mix.TargetCount) || 1,
            ShowMix: Boolean(mix && mix.ShowMix),
          };
        }),
        CurrentTotals: {},
        IsFavorite: Boolean(m && m.IsFavorite),
        Nickname: String((m && m.Nickname) || '').slice(0, 50),
      };
    }),
  };
}

module.exports = { emptyDay, sanitizeDay, sanitizeFoodItems, isFiniteNumber };
