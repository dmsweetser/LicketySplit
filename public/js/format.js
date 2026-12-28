'use strict';

/**
 * Shared quantity math — used by the browser app (window.LSFormat)
 * and by the Node test suite (require). Ported faithfully from the
 * original single-file LicketySplit: same fraction table, same
 * rounding, same servings math, so numbers read exactly as they
 * always did.
 *
 * Servings: a food's FullQuantity is ONE serving. A mix's servings
 * are the sum over its foods of CurrentQuantity / FullQuantity.
 */

const FRACTIONS = [
  { val: 0.75, str: '3/4' },
  { val: 0.666667, str: '2/3' },
  { val: 0.5, str: '1/2' },
  { val: 0.333333, str: '1/3' },
  { val: 0.25, str: '1/4' },
  { val: 0.2, str: '1/5' },
  { val: 0.166667, str: '1/6' },
  { val: 0.125, str: '1/8' },
  { val: 0.1, str: '1/10' },
  { val: 0.0625, str: '1/16' },
];

/**
 * How a quantity reads on screen. format is 'Fraction' (the
 * original default: 1 1/2, 2/3, …) or 'Decimal' (1.5, 0.67).
 * Fraction mode falls back to two decimals when no known fraction
 * is within 0.01 — exactly as the original did.
 */
function translateQuantity(qty, format) {
  if (qty == null || qty === 0 || isNaN(qty)) return '0';
  qty = Math.round(qty * 10000) / 10000;
  if (format === 'Fraction') {
    const whole = Math.floor(qty);
    const dec = qty - whole;
    if (dec < 0.0001) return whole.toString();
    if (Math.abs(dec - 1) < 0.0001) return (whole + 1).toString();

    let closest = FRACTIONS[0];
    let minDiff = Math.abs(dec - closest.val);
    for (let i = 1; i < FRACTIONS.length; i++) {
      const diff = Math.abs(dec - FRACTIONS[i].val);
      if (diff < minDiff) {
        minDiff = diff;
        closest = FRACTIONS[i];
      }
    }
    if (minDiff < 0.01) {
      return whole > 0 ? `${whole} ${closest.str}` : closest.str;
    }
    return qty.toFixed(2);
  }
  return qty.toString();
}

/** Servings in one mix's food list: Σ quantity / full quantity. */
function mixServings(foods) {
  let total = 0;
  for (const f of foods || []) {
    total += (f.CurrentQuantity || 0) / (f.FullQuantity || 1);
  }
  return total;
}

/** A meal's servings per component type, plus the meal total.
 *  Servings belong to the component's TYPE (Daniel, Dec 28, 2026:
 *  "each component of a meal should have its own serving") — keyed
 *  by FoodType, never by the mix's display name. */
function mealTotals(meal) {
  const totals = {};
  let total = 0;
  for (const mix of (meal && meal.MealMixes) || []) {
    const s = mixServings(mix.Foods);
    totals[mix.FoodType || mix.Name] = s;
    total += s;
  }
  return { totals, total: Math.round(total * 100) / 100 };
}

const FOOD_TYPE_ORDER = ['Protein', 'Grain', 'Fat', 'Vegetable', 'Fruit'];

/**
 * The shopping list: aggregate journal entries (already limited to
 * a date range by the caller) into one group per food type, foods
 * summed by ID across every meal of every day — the original's
 * generateShoppingList, unchanged. Returns groups in food-type
 * order: [{ Name, Foods: [{ ID, Name, CurrentQuantity,
 * FullQuantity, UnitOfMeasureDisplayValue,
 * UnitOfMeasureIncrement, IsChecked }] }].
 */
function buildShoppingList(entries) {
  const groups = FOOD_TYPE_ORDER.map((ft) => ({ Name: ft, Foods: [] }));
  for (const entry of entries || []) {
    for (const meal of entry.EntryMeals || []) {
      for (const mix of meal.MealMixes || []) {
        const target = groups.find((g) => g.Name === mix.FoodType);
        if (!target) continue;
        for (const f of mix.Foods || []) {
          const existing = target.Foods.find((x) => x.ID === f.ID);
          if (existing) {
            existing.CurrentQuantity = (existing.CurrentQuantity || 0) + (f.CurrentQuantity || 0);
          } else {
            target.Foods.push({
              ID: f.ID,
              Name: f.Name,
              CurrentQuantity: f.CurrentQuantity || 0,
              FullQuantity: f.FullQuantity,
              UnitOfMeasureDisplayValue: f.UnitOfMeasureDisplayValue,
              UnitOfMeasureIncrement: f.UnitOfMeasureIncrement,
              IsChecked: false,
            });
          }
        }
      }
    }
  }
  return groups;
}

/** The shopping view's ×2 / ×4 buttons, as a pure function. */
function multiplyShoppingList(groups, multiplier) {
  for (const g of groups || []) {
    for (const f of g.Foods || []) {
      f.CurrentQuantity = (f.CurrentQuantity || 0) * multiplier;
    }
  }
  return groups;
}

/** "Clear Checked": drop the ticked-off items from every group. */
function clearCheckedShoppingList(groups) {
  for (const g of groups || []) {
    g.Foods = (g.Foods || []).filter((f) => !f.IsChecked);
  }
  return groups;
}

const LSFormat = {
  translateQuantity,
  mixServings,
  mealTotals,
  buildShoppingList,
  multiplyShoppingList,
  clearCheckedShoppingList,
  FOOD_TYPE_ORDER,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = LSFormat;
}
if (typeof window !== 'undefined') {
  window.LSFormat = LSFormat;
}
