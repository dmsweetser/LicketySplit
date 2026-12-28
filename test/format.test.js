'use strict';

/* The shared quantity math (public/js/format.js) — the same code
   the browser runs. The expected strings are the ORIGINAL app's
   outputs: its fraction table, its 0.01 tolerance, its fallback
   to two decimals. */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const F = require('../public/js/format.js');

test('translateQuantity: fraction mode matches the original', () => {
  assert.equal(F.translateQuantity(0, 'Fraction'), '0');
  assert.equal(F.translateQuantity(null, 'Fraction'), '0');
  assert.equal(F.translateQuantity(6, 'Fraction'), '6');
  assert.equal(F.translateQuantity(1.5, 'Fraction'), '1 1/2');
  assert.equal(F.translateQuantity(0.5, 'Fraction'), '1/2');
  assert.equal(F.translateQuantity(2.25, 'Fraction'), '2 1/4');
  assert.equal(F.translateQuantity(0.666667, 'Fraction'), '2/3');
  assert.equal(F.translateQuantity(0.125, 'Fraction'), '1/8');
  assert.equal(F.translateQuantity(3.333333, 'Fraction'), '3 1/3');
  // No known fraction within 0.01 of 0.40 → two decimals, as before.
  assert.equal(F.translateQuantity(0.4, 'Fraction'), '0.40');
});

test('translateQuantity: decimal mode', () => {
  assert.equal(F.translateQuantity(2, 'Decimal'), '2');
  assert.equal(F.translateQuantity(1.5, 'Decimal'), '1.5');
  assert.equal(F.translateQuantity(0, 'Decimal'), '0');
});

test('mixServings: quantities over full quantities', () => {
  assert.equal(
    F.mixServings([
      { CurrentQuantity: 4, FullQuantity: 4 },
      { CurrentQuantity: 1, FullQuantity: 2 },
    ]),
    1.5
  );
  assert.equal(F.mixServings([]), 0);
  // A missing FullQuantity counts as 1, as in the original.
  assert.equal(F.mixServings([{ CurrentQuantity: 3 }]), 3);
});

test('mealTotals: per-type totals and the meal total', () => {
  const meal = {
    MealMixes: [
      { Name: 'Protein', Foods: [{ CurrentQuantity: 4, FullQuantity: 4 }] },
      { Name: 'Fruit', Foods: [{ CurrentQuantity: 3, FullQuantity: 6 }] },
      { Name: 'Fat', Foods: [] },
    ],
  };
  const { totals, total } = F.mealTotals(meal);
  assert.equal(totals.Protein, 1);
  assert.equal(totals.Fruit, 0.5);
  assert.equal(totals.Fat, 0);
  assert.equal(total, 1.5);
});

test('mealTotals: servings belong to the component TYPE, not its name', () => {
  // A component whose label and type disagree (the drift the
  // apply-mix flow once caused) must still count under its type.
  const meal = {
    MealMixes: [
      { Name: 'Fat', FoodType: 'Protein', Foods: [{ CurrentQuantity: 4, FullQuantity: 4 }] },
      { Name: 'Fruit', FoodType: 'Fruit', Foods: [{ CurrentQuantity: 6, FullQuantity: 6 }] },
    ],
  };
  const { totals, total } = F.mealTotals(meal);
  assert.equal(totals.Protein, 1);
  assert.equal(totals.Fat, undefined);
  assert.equal(totals.Fruit, 1);
  assert.equal(total, 2);
});

function entryWith(date, mealName, foodType, foods) {
  return {
    ID: date,
    EntryDate: date,
    EntryMeals: [
      { MealName: mealName, MealMixes: [{ Name: foodType, FoodType: foodType, Foods: foods }] },
    ],
  };
}

const chicken = (q) => ({
  ID: '14', Name: "Chicken (Women's Portion)", CurrentQuantity: q, FullQuantity: 4,
  UnitOfMeasureDisplayValue: 'oz', UnitOfMeasureIncrement: 0.125,
});
const berries = (q) => ({
  ID: '49', Name: 'Berries', CurrentQuantity: q, FullQuantity: 6,
  UnitOfMeasureDisplayValue: 'oz', UnitOfMeasureIncrement: 0.125,
});

test('buildShoppingList: sums the same food across days and meals, grouped by type', () => {
  const entries = [
    entryWith('2026-12-28', 'Breakfast', 'Protein', [chicken(4)]),
    entryWith('2026-12-28', 'Dinner', 'Protein', [chicken(2)]),
    entryWith('2026-12-29', 'Lunch', 'Fruit', [berries(6)]),
    entryWith('2026-12-29', 'Dinner', 'Protein', [chicken(4)]),
  ];
  const groups = F.buildShoppingList(entries);
  assert.deepEqual(groups.map((g) => g.Name), ['Protein', 'Grain', 'Fat', 'Vegetable', 'Fruit']);
  const protein = groups.find((g) => g.Name === 'Protein');
  assert.equal(protein.Foods.length, 1);
  assert.equal(protein.Foods[0].CurrentQuantity, 10);
  assert.equal(protein.Foods[0].IsChecked, false);
  const fruit = groups.find((g) => g.Name === 'Fruit');
  assert.equal(fruit.Foods[0].CurrentQuantity, 6);
  assert.equal(groups.find((g) => g.Name === 'Fat').Foods.length, 0);
});

test('shopping list multiply and clear-checked', () => {
  const groups = F.buildShoppingList([
    entryWith('2026-12-28', 'Breakfast', 'Protein', [chicken(4)]),
    entryWith('2026-12-28', 'Breakfast', 'Fruit', [berries(3)]),
  ]);
  F.multiplyShoppingList(groups, 2);
  assert.equal(groups.find((g) => g.Name === 'Protein').Foods[0].CurrentQuantity, 8);
  assert.equal(groups.find((g) => g.Name === 'Fruit').Foods[0].CurrentQuantity, 6);
  const protein = groups.find((g) => g.Name === 'Protein');
  protein.Foods[0].IsChecked = true;
  F.clearCheckedShoppingList(groups);
  assert.equal(protein.Foods.length, 0);
  // Unchecked groups are untouched.
  assert.equal(groups.find((g) => g.Name === 'Fruit').Foods.length, 1);
});
