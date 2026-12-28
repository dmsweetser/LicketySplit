'use strict';

/* The journal document rules: a meal's components are the five
   food types, and a component's type is its identity — the rule
   Daniel stated on Dec 28, 2026 ("each component of a meal should
   have its own serving, and the foods be filtered by that
   component type"). The sanitizer enforces it server-side. */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { emptyDay, sanitizeDay } = require('../src/journal');
const { FOOD_TYPES, MEALS } = require('../src/seed');

const noMaster = new Map();

test('emptyDay: every component is named by, and typed as, its food type', () => {
  const day = emptyDay('2026-12-28');
  assert.equal(day.EntryMeals.length, MEALS.length);
  for (const meal of day.EntryMeals) {
    assert.deepEqual(
      meal.MealMixes.map((m) => m.Name),
      FOOD_TYPES
    );
    for (const mix of meal.MealMixes) {
      assert.equal(mix.FoodType, mix.Name);
      assert.equal(mix.TargetCount, 1);
      assert.deepEqual(mix.Foods, []);
    }
  }
});

test('sanitizeDay: a drifted component type is healed back to its name', () => {
  const doc = {
    EntryMeals: [
      {
        ID: 'd_Breakfast',
        MealName: 'Breakfast',
        MealNotes: '',
        MealMixes: [
          // The drift the old apply flow could store: a Fat slot
          // claiming to be Protein.
          { ID: 'm1', Name: 'Fat', FoodType: 'Protein', Foods: [], TargetCount: 1, ShowMix: false },
          { ID: 'm2', Name: 'Protein', FoodType: 'Protein', Foods: [], TargetCount: 1, ShowMix: true },
        ],
      },
    ],
  };
  const out = sanitizeDay(doc, noMaster);
  const [fat, protein] = out.EntryMeals[0].MealMixes;
  assert.equal(fat.FoodType, 'Fat');
  assert.equal(protein.FoodType, 'Protein');
});

test('sanitizeDay: a custom-named mix keeps its declared valid type', () => {
  const doc = {
    EntryMeals: [
      {
        ID: 'd_Lunch',
        MealName: 'Lunch',
        MealNotes: '',
        MealMixes: [
          { ID: 'm1', Name: 'My Custom Mix', FoodType: 'Grain', Foods: [], TargetCount: 2, ShowMix: false },
          { ID: 'm2', Name: 'Odd', FoodType: 'Nonsense', Foods: [], TargetCount: 1, ShowMix: false },
        ],
      },
    ],
  };
  const out = sanitizeDay(doc, noMaster);
  const [custom, odd] = out.EntryMeals[0].MealMixes;
  assert.equal(custom.FoodType, 'Grain');
  assert.equal(custom.TargetCount, 2);
  // An invalid type with no type-name to heal to falls back safely.
  assert.equal(odd.FoodType, 'Protein');
});
