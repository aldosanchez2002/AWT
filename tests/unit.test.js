/**
 * Unit tests for js/logic.js and js/convert.js — the same modules the app imports.
 * Run with: node --test tests/unit.test.js
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    PROTEIN_TARGET, WORKOUTS, BASE_TDEE, SLOT_NAMES,
    dateKey, ymd, padDate, normalizeLog, calcDayTotals, tdeeFor,
    meetsProteinTarget, fmtNet, average, validateWrite,
    isEligible, macrosOf, indexById, optionsForSlot, planRange, optionDocId,
} from '../js/logic.js';
import { convertHistory } from '../js/convert.js';

const D = '2026-12-02';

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


const opt = (id, name, cal, protein, fiber, extra = {}) => ({ id, name, cal, protein, fiber, onPlan: true, meals: [], archived: false, ...extra });
const eggs    = opt('eggs', 'Eggs + salmon', 680, 45, 8, { meals: ['Breakfast'] });
const shake   = opt('shake', 'Protein shake', 300, 36, 0, { meals: ['Breakfast', 'Snack'] });
const chicken = opt('chicken', 'Chicken salad', 715, 77, 22, { meals: ['Lunch'] });
const dinner  = opt('dinner', 'Rice, chicken & broccoli', 555, 44, 6, { meals: ['Dinner'] });
const yogurt  = opt('yogurt', 'Greek yogurt', 110, 11, 0, { meals: ['Snack'] });
const apple   = opt('apple', 'Apple', 95, 0, 4, { meals: ['Snack'] });
const pizza   = opt('pizza', 'Pizza', 1200, 40, 3, { onPlan: false });
const oldLunch = opt('old', 'Chicken salad (10 oz)', 790, 105, 15, { meals: ['Lunch'], archived: true });
const ALL = [eggs, shake, chicken, dinner, yogurt, apple, pizza, oldLunch];

describe('isEligible', () => {
    test('no meals listed = any slot', () => {
        for (const s of SLOT_NAMES) assert.ok(isEligible(pizza, s));
    });
    test('listed meals only', () => {
        assert.ok(isEligible(shake, 'Snack'));
        assert.ok(!isEligible(shake, 'Lunch'));
    });
});

describe('calcDayTotals', () => {
    const byId = indexById(ALL);
    test('empty day', () => {
        assert.deepEqual(calcDayTotals(D), { calsIn: 0, proteinIn: 0, fiberIn: 0, entries: 0 });
    });
    test('sums the options of the logs on that date only', () => {
        const logs = [
            { optionId: 'eggs', slot: 'Breakfast', date: D },
            { optionId: 'chicken', slot: 'Lunch', date: D },
            { optionId: 'yogurt', slot: 'Snack', date: D },
            { optionId: 'apple', slot: 'Snack', date: '2026-12-01' },
        ];
        assert.deepEqual(calcDayTotals(D, logs, byId), { calsIn: 1505, proteinIn: 133, fiberIn: 30, entries: 3 });
    });
    test('editing an option changes every day that used it', () => {
        const logs = [{ optionId: 'eggs', slot: 'Breakfast', date: D }];
        const edited = indexById([{ ...eggs, cal: 700 }]);
        assert.equal(calcDayTotals(D, logs, edited).calsIn, 700);
    });
    test('a log whose option is missing counts as zero but still as an entry', () => {
        assert.deepEqual(calcDayTotals(D, [{ optionId: 'gone', slot: 'Extra', date: D }], byId), { calsIn: 0, proteinIn: 0, fiberIn: 0, entries: 1 });
    });
    test('fiber with halves is rounded', () => {
        const almonds = opt('alm', '10 almonds', 70, 3, 1.5);
        const logs = [{ optionId: 'alm', date: D }, { optionId: 'dinner', date: D }];
        assert.equal(calcDayTotals(D, logs, indexById([almonds, dinner])).fiberIn, 8); // 7.5 → 8
    });
});

describe('optionsForSlot', () => {
    test('only active, eligible options; on-plan first', () => {
        assert.deepEqual(optionsForSlot('Lunch', ALL).map(o => o.id), ['chicken', 'pizza']);
        assert.deepEqual(optionsForSlot('Breakfast', ALL).map(o => o.id), ['eggs', 'shake', 'pizza']);
    });
    test('most-used at that slot comes first within on-plan', () => {
        const logs = [{ optionId: 'shake', slot: 'Breakfast' }, { optionId: 'shake', slot: 'Breakfast' }, { optionId: 'eggs', slot: 'Breakfast' }];
        assert.deepEqual(optionsForSlot('Breakfast', ALL, logs).map(o => o.id), ['shake', 'eggs', 'pizza']);
    });
});

describe('planRange', () => {
    test('one of each meal plus two snacks, on-plan and active only', () => {
        const r = planRange(ALL);
        // breakfast 300–680, lunch 715, dinner 555, snacks 2×(95–300)
        assert.deepEqual(r.cal, [300 + 715 + 555 + 2 * 95, 680 + 715 + 555 + 2 * 300]);
        assert.deepEqual(r.protein, [36 + 77 + 44 + 0, 45 + 77 + 44 + 2 * 36]);
        assert.deepEqual(r.fiber, [0 + 22 + 6 + 0, 8 + 22 + 6 + 2 * 4]);
    });
    test('the current plan with typical snacks meets protein and fiber targets', () => {
        const r = planRange([eggs, chicken, dinner, yogurt, apple]);
        assert.ok(r.protein[1] >= PROTEIN_TARGET);
        assert.equal(r.fiber[1], 8 + 22 + 6 + 8);
    });
});

describe('optionDocId', () => {
    test('stable slug', () => assert.equal(optionDocId('u', ' Veggie Sandwich! '), 'u_opt_veggie-sandwich'));
});

describe('validateWrite', () => {
    const o = { name: 'Eggs', cal: 680, protein: 45, fiber: 8, onPlan: true, meals: ['Breakfast'], archived: false, userId: 'u' };
    test('valid option', () => assert.doesNotThrow(() => validateWrite('meal_options', o)));
    test('meals must be an array of known slots', () => {
        assert.throws(() => validateWrite('meal_options', { ...o, meals: 'Breakfast' }), /must be array/);
        assert.throws(() => validateWrite('meal_options', { ...o, meals: ['Brunch'] }), /unknown meal/);
    });
    test('negative or NaN macros rejected', () => {
        assert.throws(() => validateWrite('meal_options', { ...o, cal: -1 }), /non-negative/);
        assert.throws(() => validateWrite('meal_options', { ...o, fiber: NaN }), /non-negative/);
    });
    test('blank name rejected', () => assert.throws(() => validateWrite('meal_options', { ...o, name: '  ' }), /name is empty/));
    test('eat log needs a known slot', () => {
        assert.doesNotThrow(() => validateWrite('eat_logs', { optionId: 'x', slot: 'Snack', date: D, userId: 'u' }));
        assert.throws(() => validateWrite('eat_logs', { optionId: 'x', slot: 'Brunch', date: D, userId: 'u' }), /unknown slot/);
        assert.throws(() => validateWrite('eat_logs', { slot: 'Snack', date: D, userId: 'u' }), /missing 'optionId'/);
    });
    test('workout type must be known', () => {
        assert.throws(() => validateWrite('workout_checks', { workoutType: 'yoga', date: D, userId: 'u' }), /unknown workoutType/);
    });
    test('unknown collection passes', () => assert.doesNotThrow(() => validateWrite('unknown_col', {})));
});

describe('convertHistory', () => {
    const run = input => {
        const r = convertHistory({ uid: 'U', ...input });
        const byId = indexById(r.options);
        const named = l => byId.get(l.optionId).name;
        return { ...r, byId, named, totals: date => calcDayTotals(date, r.logs, byId) };
    };

    test('with no history it still creates the current plan', () => {
        const { options, logs } = run({});
        const active = options.filter(o => !o.archived).map(o => o.name);
        assert.equal(logs.length, 0);
        for (const n of ['Eggs + salmon', 'Chicken salad', 'Salmon salad', 'Beef salad', 'Rice, chicken & broccoli', 'Greek yogurt', 'Apple', '2% milk']) assert.ok(active.includes(n), n);
    });

    test('plan meals map to the plan in effect that day', () => {
        const c = run({ meals: [
            { id: 'a', meal: 'Lunch', followed: true, variant: 'chicken', date: '2026-12-04' },
            { id: 'b', meal: 'Lunch', followed: true, variant: 'chicken', date: '2026-12-05' },
            { id: 'c', meal: 'Lunch', followed: true, date: '2026-12-01' },
            { id: 'd', meal: 'Dinner', followed: true, date: '2026-12-01' },
            { id: 'e', meal: 'Dinner', followed: true, optionId: 'b:Dinner', date: '2026-12-06' },
            { id: 'f', meal: 'Lunch', followed: true, optionId: 'b:Lunch:salmon', variant: 'salmon', date: '2026-12-06' },
        ] });
        assert.deepEqual(c.logs.map(c.named), ['Chicken salad (10 oz)', 'Chicken salad', 'Salad + protein (10 oz, usual mix)', 'Rice, chicken & ½ cup broccoli', 'Rice, chicken & broccoli', 'Salmon salad']);
        assert.equal(c.totals('2026-12-01').calsIn, 815 + 525);
    });

    test('off-plan meals keep the numbers that were entered', () => {
        const c = run({ meals: [
            { id: 'a', meal: 'Lunch', followed: false, notes: 'Pizza', cal: 1200, protein: 40, date: D },
            { id: 'b', meal: 'Lunch', followed: false, notes: 'pizza', cal: 1200, protein: 40, date: '2026-12-03' },
            { id: 'c', meal: 'Lunch', followed: false, notes: 'Pizza', cal: 900, protein: 30, date: '2026-12-04' },
            { id: 'd', meal: 'Dinner', followed: false, date: '2026-12-04' },
        ] });
        const [a, b, cc, d] = c.logs.map(l => c.byId.get(l.optionId));
        assert.equal(a.id, b.id);                       // same name + macros → one option
        assert.equal(cc.name, 'Pizza (900 cal)');       // same name, different macros → separate option
        assert.equal(a.onPlan, false);
        assert.equal(d.name, 'Off-plan dinner');        // nothing entered → old app's fallback (plan calories)
        assert.equal(d.cal, 525);
        assert.ok(d.archived);
    });

    test('drinks, snacks and unplanned calories', () => {
        const c = run({
            meals: [
                { id: 'a', meal: 'After-dinner shake', followed: true, date: D },
                { id: 'b', meal: 'After-dinner shake', choice: 'latte', date: D },
                { id: 'c', meal: 'After-dinner shake', choice: 'skip', date: D },
            ],
            snacks: [{ id: 's', food: 'Greek Yogurt', slot: 1, date: D }, { id: 't', food: 'Banana', cal: 105, protein: 1, fiber: 3, slot: 2, date: D }],
            extras: [{ id: 'x', calories: 300, note: 'Chips', date: D }, { id: 'y', calories: 150, date: D }],
        });
        assert.deepEqual(c.logs.map(l => `${l.slot}:${c.named(l)}`), ['Snack:Protein shake', 'Snack:Vanilla latte', 'Snack:Greek yogurt', 'Snack:Banana', 'Extra:Chips', 'Extra:Unplanned']);
        assert.equal(c.totals(D).calsIn, 300 + 107 + 110 + 105 + 300 + 150);
    });

    test('options and hidden built-ins saved by the previous version carry over', () => {
        const c = run({
            meals: [{ id: 'a', meal: 'Breakfast', followed: true, optionId: 'U_opt_Breakfast_veggie', date: D }],
            optionDocs: [
                { id: 'U_opt_Breakfast_veggie', kind: 'option', meal: 'Breakfast', name: 'Veggie sandwich', cal: 450, protein: 20, fiber: 8, onPlan: true },
                { id: 'h', kind: 'hidden', optionId: 'b:Snack:1 Oreo' },
            ],
        });
        assert.equal(c.logs[0].optionId, 'U_opt_Breakfast_veggie');
        assert.deepEqual(c.byId.get('U_opt_Breakfast_veggie').meals, ['Breakfast']);
        assert.ok(c.options.find(o => o.name === '1 Oreo').archived);
    });

    test('log ids come from the old doc ids so a re-run writes the same docs', () => {
        const meals = [{ id: 'abc', meal: 'Breakfast', followed: true, date: '2026-12-2' }];
        const a = run({ meals }), b = run({ meals });
        assert.equal(a.logs[0].id, 'U_meal_logs_abc');
        assert.equal(a.logs[0].date, D);
        assert.deepEqual(a.logs, b.logs);
        assert.deepEqual(a.options.map(o => o.id), b.options.map(o => o.id));
    });

    test('an option eaten at a new slot becomes eligible there', () => {
        const c = run({ snacks: [], meals: [{ id: 'a', meal: 'Breakfast', followed: false, notes: 'Bagel', cal: 300, date: D }],
                        extras: [{ id: 'x', calories: 300, note: 'Bagel', date: D }] });
        const bagels = c.options.filter(o => o.name.startsWith('Bagel'));
        assert.equal(bagels.length, 1);
        assert.deepEqual(bagels[0].meals, ['Breakfast', 'Extra']);
    });

    test('plan options keep their meals even when history logged them elsewhere', () => {
        const c = run({ meals: [{ id: 'a', meal: 'After-dinner shake', followed: true, date: D }] });
        assert.equal(c.logs[0].slot, 'Snack');
        assert.deepEqual(c.byId.get(c.logs[0].optionId).meals, ['Breakfast']);
    });

    test('every converted option and log passes write validation', () => {
        const c = run({ meals: [{ id: 'a', meal: 'Lunch', followed: false, notes: 'Pizza', cal: 1200, date: D }], extras: [{ id: 'x', calories: 100, date: D }] });
        for (const o of c.options) validateWrite('meal_options', { ...o, userId: 'U' });
        for (const l of c.logs) validateWrite('eat_logs', { ...l, userId: 'U' });
    });
});
