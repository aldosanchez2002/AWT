/**
 * Unit tests for js/logic.js — the same module the app imports.
 * Run with: node --test tests/unit.test.js
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    PROTEIN_TARGET, MEAL_CALS, DRINK_OPTIONS, SNACK_OPTIONS, WORKOUTS, BASE_TDEE,
    dateKey, ymd, padDate, normalizeLog, planFor, mealMacros, snackMacros, calcDayTotals, tdeeFor,
    meetsProteinTarget, fmtNet, average, validateWrite,
    optionsFor, optionMacros, planRange, optionsFromHistory, optionDocId,
} from '../js/logic.js';

const D = '2026-12-02';
const sum = (...xs) => xs.reduce((a, b) => a + b, 0);

describe('tdeeFor', () => {
    test('uses the logged workout type', () => {
        assert.equal(tdeeFor({ workoutType: 'lift_walk' }), 2850);
        assert.equal(tdeeFor({ workoutType: 'walk' }), 2750);
        assert.equal(tdeeFor({ workoutType: 'rest' }), 2470);
    });
    test('no workout logged falls back to the rest baseline, not a weekday schedule', () => {
        assert.equal(tdeeFor(undefined), BASE_TDEE);
        assert.equal(BASE_TDEE, WORKOUTS.rest.tdee);
    });
    test('unknown workout type falls back to baseline', () => {
        assert.equal(tdeeFor({ workoutType: 'yoga' }), BASE_TDEE);
    });
});

describe('fmtNet', () => {
    test('signs', () => {
        assert.equal(fmtNet(-500), '-500');
        assert.equal(fmtNet(0), '0');
        assert.equal(fmtNet(300), '+300');
    });
});

describe('average', () => {
    test('empty → null', () => assert.equal(average([]), null));
    test('averages and rounds', () => {
        assert.equal(average([-400, -600, -800]), -600);
        assert.equal(average([100, 101]), 101);
        assert.equal(average([-600, 200]), -200);
    });
});

describe('dates', () => {
    test('dateKey takes a 0-based month and pads', () => {
        assert.equal(dateKey(2026, 0, 5), '2026-01-05');
        assert.equal(dateKey(2026, 11, 31), '2026-12-31');
    });
    test('ymd formats a Date in local time', () => {
        assert.equal(ymd(new Date(2027, 0, 1)), '2027-01-01');
    });
    test('padDate', () => {
        assert.equal(padDate('2026-12-02'), '2026-12-02');
        assert.equal(padDate('2026-1-5'), '2026-01-05');
        assert.equal(padDate(null), null);
        assert.equal(padDate(undefined), undefined);
    });
});

describe('normalizeLog', () => {
    test('pads an existing date', () => {
        assert.equal(normalizeLog({ date: '2026-12-2' }).date, D);
    });
    test('derives date from a Firestore timestamp when date is missing', () => {
        const ts = { toDate: () => new Date(2026, 11, 2, 23, 30) };
        assert.equal(normalizeLog({ timestamp: ts }).date, D);
    });
    test('stored date wins over timestamp (backdated entries)', () => {
        const ts = { toDate: () => new Date(2026, 11, 4) };
        assert.equal(normalizeLog({ date: '2026-11-20', timestamp: ts }).date, '2026-11-20');
    });
    test('sets type when given', () => {
        assert.equal(normalizeLog({ date: D }, 'sleep').type, 'sleep');
    });
});

describe('mealMacros', () => {
    test('on-plan meals use the plan in effect on that date, ignoring stored fields', () => {
        assert.deepEqual(mealMacros({ meal: 'Lunch', date: '2026-12-04', followed: true, cal: 550, protein: 50 }), { cal: 815, protein: 101, fiber: 15 }); // blended 80/15/5 mix
        assert.deepEqual(mealMacros({ meal: 'Lunch', date: '2026-12-05', followed: true }), { cal: 730, protein: 74, fiber: 22 });
    });
    test('off-plan fallback cal follows the plan in effect on that date', () => {
        assert.equal(mealMacros({ meal: 'Lunch', date: '2026-11-01', followed: false }).cal, 815);
        assert.equal(mealMacros({ meal: 'Lunch', date: '2027-01-01', followed: false }).cal, 730);
    });
    test('off-plan uses stored values', () => {
        assert.deepEqual(mealMacros({ meal: 'Dinner', followed: false, cal: 900, protein: 75, fiber: 6 }), { cal: 900, protein: 75, fiber: 6 });
    });
    test('off-plan without stored values falls back to plan cal, 0 protein, 0 fiber', () => {
        assert.deepEqual(mealMacros({ meal: 'Dinner', followed: false }), { cal: MEAL_CALS.Dinner, protein: 0, fiber: 0 });
    });
    test('drink uses the choice', () => {
        assert.deepEqual(mealMacros({ meal: 'After-dinner shake', choice: 'latte' }), { cal: 107, protein: 8, fiber: 0 });
        assert.deepEqual(mealMacros({ meal: 'After-dinner shake', choice: 'skip' }), { cal: 0, protein: 0, fiber: 0 });
    });
    test('drink with no choice: followed → shake, else skip', () => {
        assert.equal(mealMacros({ meal: 'After-dinner shake', followed: true }).cal, 300);
        assert.equal(mealMacros({ meal: 'After-dinner shake', followed: false }).cal, 0);
    });
});

describe('planFor', () => {
    test('no date returns the latest plan', () => {
        assert.equal(planFor('Lunch').cal, MEAL_CALS.Lunch);
        assert.equal(MEAL_CALS.Lunch, 730);
    });
    test('change applies from its effective date onward', () => {
        assert.equal(planFor('Lunch', '2026-12-04').cal, 815);
        assert.equal(planFor('Lunch', '2026-12-05').cal, 730);
    });
    test('unknown meal returns zeros', () => {
        assert.deepEqual(planFor('Brunch', D), { cal: 0, protein: 0, fiber: 0 });
    });
    test('dinner fiber rises with the 1 cup broccoli change', () => {
        assert.equal(planFor('Dinner', '2026-12-04').fiber, 3);
        assert.equal(planFor('Dinner', '2026-12-05').fiber, 6);
    });
});

describe('lunch protein variants', () => {
    test('logged protein uses its own macros', () => {
        assert.deepEqual(mealMacros({ meal: 'Lunch', date: '2026-12-05', followed: true, variant: 'chicken' }), { cal: 715, protein: 77, fiber: 22 });
        assert.deepEqual(mealMacros({ meal: 'Lunch', date: '2026-12-05', followed: true, variant: 'salmon' }), { cal: 785, protein: 62, fiber: 22 });
        assert.deepEqual(mealMacros({ meal: 'Lunch', date: '2026-12-05', followed: true, variant: 'beef' }), { cal: 795, protein: 71, fiber: 22 });
    });
    test('older lunches use the 10 oz values', () => {
        assert.equal(planFor('Lunch', '2026-12-01', 'chicken').cal, 790);
        assert.equal(planFor('Lunch', '2026-12-01', 'beef').cal, 925);
    });
    test('unknown variant falls back to the blend', () => {
        assert.deepEqual(planFor('Lunch', '2026-12-05', 'tofu'), planFor('Lunch', '2026-12-05'));
    });
    test('meals without variants ignore the variant argument', () => {
        assert.equal(planFor('Dinner', '2026-12-05', 'chicken').cal, 555);
    });
    test('meals alone reach the protein target except on salmon days', () => {
        const day = v => ['Breakfast', 'Dinner'].reduce((s, m) => s + planFor(m, '2026-12-05').protein, planFor('Lunch', '2026-12-05', v).protein);
        assert.ok(day('chicken') >= PROTEIN_TARGET);
        assert.ok(day('beef') >= PROTEIN_TARGET);
        assert.equal(day('salmon'), 151);
    });
});

describe('snackMacros', () => {
    test('every snack option resolves from the catalogue', () => {
        for (const s of SNACK_OPTIONS) assert.deepEqual(snackMacros({ food: s.name }), { cal: s.cal, protein: s.protein, fiber: s.fiber });
    });
    test('unknown snack falls back to stored values', () => {
        assert.deepEqual(snackMacros({ food: 'Retired snack', cal: 90, protein: 4, fiber: 1 }), { cal: 90, protein: 4, fiber: 1 });
    });
});

describe('calcDayTotals', () => {
    test('empty day', () => {
        assert.deepEqual(calcDayTotals(D), { calsIn: 0, proteinIn: 0, fiberIn: 0, entries: 0 });
    });
    test('ignores other dates', () => {
        assert.equal(calcDayTotals(D, [{ date: '2026-12-01', meal: 'Breakfast', followed: true }]).entries, 0);
    });
    test('extras add calories but not protein', () => {
        const r = calcDayTotals(D, [], [], [{ date: D, calories: 200 }, { date: D, calories: 150 }]);
        assert.equal(r.calsIn, 350);
        assert.equal(r.proteinIn, 0);
    });
    test('fiber sums meals and snacks and is rounded', () => {
        const r = calcDayTotals('2026-12-05', [{ date: '2026-12-05', meal: 'Dinner', followed: true }], [{ date: '2026-12-05', food: '10 Almonds', slot: 1 }]);
        assert.equal(r.fiberIn, 8); // 6 + 1.5 → 7.5 → 8
    });
    test('a skipped drink alone still counts as a logged entry', () => {
        assert.equal(calcDayTotals(D, [{ date: D, meal: 'After-dinner shake', choice: 'skip' }]).entries, 1);
    });

    const fullDay = [
        { date: D, meal: 'Breakfast', followed: true },
        { date: D, meal: 'Lunch', followed: true },
        { date: D, meal: 'Dinner', followed: true },
        { date: D, meal: 'After-dinner shake', choice: 'shake', followed: true },
    ];
    const snacks = [{ date: D, food: 'Greek Yogurt', slot: 1 }, { date: D, food: 'Carrots', slot: 2 }];

    test('full on-plan day totals match the plan constants', () => {
        const r = calcDayTotals(D, fullDay, snacks);
        const p = m => planFor(m, D);
        assert.equal(r.calsIn, sum(p('Breakfast').cal, p('Lunch').cal, p('Dinner').cal, DRINK_OPTIONS.shake.cal, 110, 25));
        assert.equal(r.proteinIn, sum(p('Breakfast').protein, p('Lunch').protein, p('Dinner').protein, DRINK_OPTIONS.shake.protein, 11, 1));
    });
    test('full on-plan day meets the protein target', () => {
        assert.ok(meetsProteinTarget(calcDayTotals(D, fullDay, snacks).proteinIn));
    });
});

describe('meetsProteinTarget', () => {
    test('boundary', () => {
        assert.ok(meetsProteinTarget(PROTEIN_TARGET));
        assert.ok(!meetsProteinTarget(PROTEIN_TARGET - 1));
    });
});

describe('validateWrite', () => {
    const meal = { meal: 'Lunch', date: D, followed: true, userId: 'u1', cal: 925, protein: 95 };
    test('passes a valid meal', () => assert.doesNotThrow(() => validateWrite('meal_logs', meal)));
    test('missing field', () => assert.throws(() => validateWrite('meal_logs', { ...meal, protein: undefined }), /missing 'protein'/));
    test('wrong type', () => assert.throws(() => validateWrite('meal_logs', { ...meal, cal: '925' }), /must be number/));
    test('NaN', () => assert.throws(() => validateWrite('sleep_logs', { hours: NaN, date: D, userId: 'u1' }), /not finite/));
    test('unknown collection passes', () => assert.doesNotThrow(() => validateWrite('unknown_col', {})));
    test('workout type must be known', () => {
        assert.doesNotThrow(() => validateWrite('workout_checks', { workoutType: 'walk', date: D, userId: 'u1' }));
        assert.throws(() => validateWrite('workout_checks', { workoutType: 'yoga', date: D, userId: 'u1' }), /unknown workoutType/);
    });
});

describe('meal options', () => {
    const shake = { id: 'u_opt_Breakfast_protein-shake', meal: 'Breakfast', name: 'Protein Shake', cal: 300, protein: 36, fiber: 0, onPlan: true };
    const pizza = { id: 'u_opt_Lunch_pizza', meal: 'Lunch', name: 'Pizza', cal: 1200, protein: 40, fiber: 3, onPlan: false };

    test('built-ins plus custom options, on-plan first', () => {
        assert.deepEqual(optionsFor('Breakfast', [shake]).map(o => o.name), ['Eggs + salmon', 'Protein Shake']);
        assert.deepEqual(optionsFor('Lunch', [pizza]).map(o => o.name), ['Chicken', 'Salmon', 'Beef', 'Pizza']);
    });
    test('hidden options are left out', () => {
        assert.deepEqual(optionsFor('Snack', [], new Set(['b:Snack:1 Oreo'])).some(o => o.name === '1 Oreo'), false);
    });
    test('built-in macros follow the plan date; custom use their own', () => {
        const chicken = optionsFor('Lunch')[0];
        assert.equal(optionMacros(chicken, '2026-12-01').cal, 790);
        assert.equal(optionMacros(chicken, '2026-12-05').cal, 715);
        assert.deepEqual(optionMacros(shake, '2026-12-05'), { cal: 300, protein: 36, fiber: 0 });
    });
    test('a logged custom option keeps the macros it was logged with', () => {
        const log = { meal: 'Breakfast', date: '2026-12-05', followed: true, optionId: shake.id, cal: 280, protein: 30, fiber: 1 };
        assert.deepEqual(mealMacros(log), { cal: 280, protein: 30, fiber: 1 });
    });
    test('a logged custom snack keeps its stored macros', () => {
        assert.deepEqual(snackMacros({ food: 'Banana', optionId: 'u_opt_Snack_banana', cal: 105, protein: 1, fiber: 3 }), { cal: 105, protein: 1, fiber: 3 });
    });
    test('daily range ignores off-plan options and widens with on-plan ones', () => {
        const base = planRange('2026-12-05');
        assert.deepEqual(base, { cal: [2000, 2270], protein: [151, 188], fiber: [36, 44] });
        assert.deepEqual(planRange('2026-12-05', [pizza]), base);
        assert.equal(planRange('2026-12-05', [shake]).cal[0], 2000 - 680 + 300);
    });
    test('option doc ids are stable slugs', () => {
        assert.equal(optionDocId('u', 'Breakfast', ' Veggie Sandwich! '), 'u_opt_Breakfast_veggie-sandwich');
    });
    test('validateWrite checks option docs', () => {
        assert.doesNotThrow(() => validateWrite('meal_options', { ...shake, userId: 'u' }));
        assert.throws(() => validateWrite('meal_options', { ...shake, onPlan: 'yes', userId: 'u' }), /must be boolean/);
    });
});

describe('optionsFromHistory', () => {
    test('named off-plan meals, old drinks and retired snacks become options', () => {
        const meals = [
            { meal: 'Lunch', followed: false, notes: 'Pizza', cal: 1200, protein: 40, date: D, timestamp: 1 },
            { meal: 'Lunch', followed: false, notes: 'pizza', cal: 1100, protein: 38, date: D, timestamp: 2 },
            { meal: 'Dinner', followed: false, notes: '', cal: 900, date: D },
            { meal: 'Breakfast', followed: true, date: D },
            { meal: 'After-dinner shake', choice: 'shake', date: D },
            { meal: 'After-dinner shake', choice: 'latte', date: D },
            { meal: 'After-dinner shake', choice: 'skip', date: D },
        ];
        const snacks = [{ food: 'Banana', cal: 105, protein: 1, fiber: 3 }, { food: 'Apple' }];
        const found = optionsFromHistory(meals, snacks);
        const by = Object.fromEntries(found.map(o => [`${o.meal}|${o.name}`, o]));
        assert.equal(found.length, 4);
        assert.equal(by['Lunch|pizza'].cal, 1100);            // latest wins, case-insensitive
        assert.equal(by['Lunch|pizza'].onPlan, false);
        assert.equal(by['Breakfast|Protein Shake'].protein, 36);
        assert.equal(by['Snack|Vanilla Latte'].onPlan, false);
        assert.equal(by['Snack|Banana'].fiber, 3);
    });
    test('names matching a built-in are skipped', () => {
        assert.equal(optionsFromHistory([{ meal: 'Lunch', followed: false, notes: 'Chicken', cal: 700 }]).length, 0);
    });
});
