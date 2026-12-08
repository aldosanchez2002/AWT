/**
 * Unit tests for js/logic.js and js/convert.js — the same modules the app imports.
 * Run with: node --test tests/unit.test.js
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    PROTEIN_TARGET, SNACKS_PER_DAY, SLOT_NAMES,
    dateKey, ymd, padDate, normalizeLog, calcDayTotals,
    exerciseHistory, lastSession, prefill, exerciseText, exerciseLogId,
    baseTdee, exerciseBurn, dayBurn, weightOn, exerciseIdsOf, optionBurn, intensityOf,
    meetsProteinTarget, fmtNet, average, validateWrite,
    isEligible, macrosOf, indexById, optionsForSlot, searchOptions, uniqueOptionName, planRange, optionDocId,
} from '../js/logic.js';
import { convertHistory, convertWorkouts, upgradeWorkouts } from '../js/convert.js';

const D = '2026-12-02';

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
    test('only active, eligible, on-plan options are suggested', () => {
        assert.deepEqual(optionsForSlot('Lunch', ALL).map(o => o.id), ['chicken']);
        assert.deepEqual(optionsForSlot('Breakfast', ALL).map(o => o.id), ['eggs', 'shake']);
    });
    test('most-used at that slot comes first', () => {
        const logs = [{ optionId: 'shake', slot: 'Breakfast' }, { optionId: 'shake', slot: 'Breakfast' }, { optionId: 'eggs', slot: 'Breakfast' }];
        assert.deepEqual(optionsForSlot('Breakfast', ALL, logs).map(o => o.id), ['shake', 'eggs']);
    });
});

describe('searchOptions', () => {
    const logs = [{ optionId: 'pizza', date: '2026-12-01' }, { optionId: 'chicken', date: '2026-12-04' }];
    test('finds off-plan and archived options by any part of the name', () => {
        assert.deepEqual(searchOptions('piz', ALL, logs).map(o => o.id), ['pizza']);
        assert.deepEqual(searchOptions('10 oz', ALL, logs).map(o => o.id), ['old']);
    });
    test('names starting with the text first, then most recently eaten', () => {
        assert.deepEqual(searchOptions('chicken', ALL, logs).map(o => o.id), ['chicken', 'old', 'dinner']);
        assert.equal(searchOptions('chicken', ALL, logs)[0].lastEaten, '2026-12-04');
    });
    test('empty text finds nothing; limit applies', () => {
        assert.deepEqual(searchOptions('  ', ALL), []);
        assert.equal(searchOptions('a', ALL, [], 2).length, 2);
    });
});

describe('uniqueOptionName', () => {
    test('free names are kept; taken ones get the calories added', () => {
        assert.equal(uniqueOptionName('Burrito', 900, ALL), 'Burrito');
        assert.equal(uniqueOptionName('pizza', 1100, ALL), 'pizza (1100 cal)');
        assert.equal(uniqueOptionName('Pizza', 1100, [...ALL, { name: 'Pizza (1100 cal)' }]), 'Pizza (1100 cal, 2)');
    });
});

describe('planRange', () => {
    test('one of each meal plus the daily snacks, on-plan and active only', () => {
        const r = planRange(ALL);
        // breakfast 300–680, lunch 715, dinner 555, snacks 3×(95–300)
        assert.equal(SNACKS_PER_DAY, 3);
        assert.deepEqual(r.cal, [300 + 715 + 555 + 3 * 95, 680 + 715 + 555 + 3 * 300]);
        assert.deepEqual(r.protein, [36 + 77 + 44 + 0, 45 + 77 + 44 + 3 * 36]);
        assert.deepEqual(r.fiber, [0 + 22 + 6 + 0, 8 + 22 + 6 + 3 * 4]);
    });
    test('the current plan with typical snacks meets protein and fiber targets', () => {
        const r = planRange([eggs, chicken, dinner, yogurt, apple]);
        assert.ok(r.protein[1] >= PROTEIN_TARGET);
        assert.equal(r.fiber[1], 8 + 22 + 6 + 3 * 4);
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
    test('exercise kind must be known', () => {
        assert.throws(() => validateWrite('exercises', { name: 'Curl', kind: 'yoga', order: 0, archived: false, userId: 'u' }), /unknown kind/);
    });
    test('exercise log numbers must be non-negative', () => {
        assert.doesNotThrow(() => validateWrite('exercise_logs', { exerciseId: 'x', date: D, userId: 'u', sets: 3, reps: 12, weight: 25 }));
        assert.throws(() => validateWrite('exercise_logs', { exerciseId: 'x', date: D, userId: 'u', weight: -5 }), /non-negative/);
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

describe('calories burned', () => {
    test('resting burn comes from body weight (Mifflin-St Jeor × 1.2)', () => {
        assert.equal(baseTdee(230), 2472);
        assert.ok(baseTdee(210) < baseTdee(230));
    });
    test('latest weigh-in on or before the date, else the starting weight', () => {
        const logs = [{ date: '2026-12-01', weight: 231 }, { date: '2026-12-04', weight: 228.5 }];
        assert.equal(weightOn('2026-12-03', logs), 231);
        assert.equal(weightOn('2026-12-09', logs), 228.5);
        assert.equal(weightOn('2026-11-01', logs), 230);
    });

    const sq   = { id: 'sq', kind: 'weight', intensity: 'moderate' };
    const walk = { id: 'wk', kind: 'distance', intensity: 'walk' };
    const jog  = { id: 'jg', kind: 'distance', intensity: 'jog' };
    test('time and effort drive lifting calories; weight adds a little', () => {
        const base = exerciseBurn(sq, { sets: 3, reps: 12, weight: 55 }, 230);
        assert.equal(base, 38);
        assert.ok(exerciseBurn(sq, { sets: 4, reps: 12, weight: 55 }, 230) > base + 10);
        assert.ok(exerciseBurn(sq, { sets: 3, reps: 12, weight: 155 }, 230) > base);
        assert.equal(exerciseBurn(sq, {}, 230), 0);
    });
    test('distance uses pace: a jog burns more than a walk for the same miles', () => {
        assert.equal(exerciseBurn(walk, { dist: 2 }, 230), 174);
        assert.equal(exerciseBurn(jog, { dist: 2 }, 230), 305);
    });
    test('heavier body burns more', () => {
        assert.ok(exerciseBurn(walk, { dist: 2 }, 250) > exerciseBurn(walk, { dist: 2 }, 200));
    });
    test('missing or mismatched effort falls back by kind', () => {
        assert.equal(intensityOf({ kind: 'weight' }), 'moderate');
        assert.equal(intensityOf({ kind: 'distance', intensity: 'hard' }), 'walk');
        assert.equal(intensityOf({ kind: 'reps' }), 'light');
    });

    const lift = { id: 'lift', name: 'Lift', burn: 380, exerciseIds: ['sq', 'wk'] };
    const rest = { id: 'rest', name: 'Rest', burn: 0, exerciseIds: [] };
    const ctx = extra => ({ entries: [{ optionId: 'lift', date: D }], workoutOptionsById: new Map([['lift', lift], ['rest', rest]]),
                            exercisesById: new Map([['sq', sq], ['wk', walk]]), ...extra });
    test('a logged lift day = resting + its exercises', () => {
        const r = dayBurn(D, ctx({ exerciseLogs: [{ exerciseId: 'sq', date: D, sets: 3, reps: 12, weight: 55 }, { exerciseId: 'wk', date: D, dist: 2 }] }));
        assert.deepEqual(r, { tdee: 2472 + 38 + 174, base: 2472, exercise: 212, estimated: false });
    });
    test('skipping exercises lowers the day', () => {
        const r = dayBurn(D, ctx({ exerciseLogs: [{ exerciseId: 'sq', date: D, sets: 3, reps: 12, weight: 55 }] }));
        assert.equal(r.exercise, 38);
    });
    test('a workout with no exercise numbers uses the option’s typical burn', () => {
        const r = dayBurn(D, ctx({ exerciseLogs: [] }));
        assert.deepEqual(r, { tdee: 2472 + 380, base: 2472, exercise: 380, estimated: true });
    });
    test('no workout = resting only, which follows your weight', () => {
        assert.equal(dayBurn('2026-12-09', ctx({ exerciseLogs: [], weightLogs: [{ date: '2026-12-08', weight: 210 }] })).tdee, baseTdee(210));
    });
    test('options saved before burn was calculated still work', () => {
        assert.equal(optionBurn({ tdee: 2850 }), 380);
        assert.equal(optionBurn({ tdee: 2470 }), 0);
        const exs = [{ id: 'a', order: 1 }, { id: 'b', order: 0 }, { id: 'j', order: 2 }];
        assert.deepEqual(exerciseIdsOf({ lift: true }, [{ exerciseIds: ['j'] }], exs), ['b', 'a']);
        assert.deepEqual(exerciseIdsOf({ lift: false }, [], exs), []);
        assert.deepEqual(exerciseIdsOf({ exerciseIds: ['a'] }, [], exs), ['a']);
    });
});

describe('workouts', () => {
    const squats = { id: 'sq', kind: 'weight', start: { sets: 3, reps: 12, weight: 50 } };
    const row    = { id: 'row', kind: 'weight', start: { sets: 3, reps: 12 } };
    const logs = [
        { exerciseId: 'sq', date: '2026-12-01', sets: 3, reps: 12, weight: 50 },
        { exerciseId: 'sq', date: '2026-12-03', sets: 3, reps: 12, weight: 55 },
        { exerciseId: 'sq', date: '2026-12-05', sets: 3, reps: 10, weight: 60 },
        { exerciseId: 'sq', date: '2026-12-04' },            // ticked off with no numbers
    ];
    test('history is newest first and keeps every session', () => {
        assert.deepEqual(exerciseHistory('sq', logs).map(l => l.date), ['2026-12-05', '2026-12-04', '2026-12-03', '2026-12-01']);
    });
    test('last session skips entries with no numbers and can stop before a date', () => {
        assert.equal(lastSession('sq', logs).weight, 60);
        assert.equal(lastSession('sq', logs, '2026-12-05').weight, 55);
    });
    test('prefill uses the last session, then the starting values', () => {
        assert.deepEqual(prefill(squats, logs, '2026-12-05'), { sets: 3, reps: 12, weight: 55 });
        assert.deepEqual(prefill(row, logs), { sets: 3, reps: 12, weight: null });   // dumbbells: no weight until entered
    });
    test('exerciseText per kind', () => {
        assert.equal(exerciseText('weight', { sets: 3, reps: 12, weight: 25 }), '3×12 @ 25 lb');
        assert.equal(exerciseText('weight', { sets: 3, reps: 12 }), '3×12');
        assert.equal(exerciseText('reps', { sets: 3, reps: 10 }), '3×10');
        assert.equal(exerciseText('time', { sets: 3, dur: 1 }), '3×1 min');
        assert.equal(exerciseText('distance', { dist: 2 }), '2 mi');
        assert.equal(exerciseText('weight', {}), 'done');
    });
});

describe('convertWorkouts', () => {
    const run = input => convertWorkouts({ uid: 'U', ...input });
    const short = id => id.split('_').pop();

    test('with no history it creates the workout options and exercises', () => {
        const r = run({});
        const names = ids => ids.map(id => r.exercises.find(e => e.id === id).name);
        assert.deepEqual(r.workoutOptions.map(o => [o.name, o.burn, names(o.exerciseIds)]), [
            ['Lift + Walk', 380, ['Squats', 'Pushups', 'Planks', 'Dumbbell row', 'Overhead press', 'Walk']],
            ['Cardio', 280, ['Jog']],
            ['Rest', 0, []],
        ]);
        assert.equal(r.exercises.find(e => e.name === 'Jog').intensity, 'jog');
        const row = r.exercises.find(e => e.name === 'Dumbbell row');
        assert.equal(row.kind, 'weight');
        assert.equal(row.start.weight, undefined);
    });

    test('whole-day sessions become an entry plus one log per exercise', () => {
        const r = run({ checks: [
            { type: 'workout_session', workoutType: 'lift_walk', date: '2026-12-3', exercises: [
                { id: 'squats', name: 'Squats', sets: 3, reps: 12, weight: 55 },
                { id: 'dumbbellRow', name: 'Dumbbell Row', sets: 3, reps: 12 },
                { id: 'planks', name: 'Planks', sets: 3, dur: 1 },
                { id: 'walk', name: 'Walk', dist: 2 },
            ] },
            { type: 'workout_session', workoutType: 'rest', date: '2026-12-04' },
        ] });
        assert.deepEqual(r.entries.map(e => [e.date, short(e.optionId)]), [['2026-12-03', 'lift-walk'], ['2026-12-04', 'rest']]);
        const by = Object.fromEntries(r.exerciseLogs.map(l => [l.exerciseId.split('_ex_')[1], l]));
        assert.deepEqual([by.squats.sets, by.squats.reps, by.squats.weight], [3, 12, 55]);
        assert.equal(by['dumbbell-row'].weight, undefined);
        assert.equal(by.walk.dist, 2);
        assert.equal(by.planks.dur, 1);
        assert.equal(by.squats.id, exerciseLogId(by.squats.exerciseId, '2026-12-03'));
    });

    test('per-exercise ticks count the day as a workout', () => {
        const r = run({ checks: [
            { type: 'workout_check', exerciseId: 'romanianDeadlift', name: 'Romanian Deadlift', done: true, date: '2026-12-01' },
            { type: 'workout_check', exerciseId: 'running', name: 'Walk', done: true, date: '2026-12-02' },
            { type: 'workout_check', exerciseId: 'squats', name: 'Squats', done: false, date: '2026-12-02' },
        ] });
        assert.deepEqual(r.entries.map(e => [e.date, short(e.optionId)]), [['2026-12-01', 'lift-walk'], ['2026-12-02', 'cardio']]);
        assert.ok(r.exercises.find(e => e.name === 'Romanian deadlift').archived);
        assert.equal(exerciseText('weight', r.exerciseLogs[0]), 'done');
    });

    test('original app sessions only fill days nothing newer covers; diet breaks are ignored', () => {
        const r = run({
            checks: [{ type: 'workout_session', workoutType: 'rest', date: '2026-12-01' }],
            legacy: [
                { exercises: [{ id: 'squats', name: 'Squats', weight: 45, reps: 10 }], timestamp: '2026-11-20T18:00:00' },
                { exercises: [{ id: 'running', name: 'Running', value: 3, unit: 'miles' }], timestamp: '2026-11-21T18:00:00' },
                { exercises: [{ name: 'Squats', weight: 99, reps: 1 }], timestamp: '2026-12-01T18:00:00' },
                { type: 'diet', description: 'cake', timestamp: '2026-11-22T18:00:00' },
            ],
        });
        assert.deepEqual(r.entries.map(e => [e.date, short(e.optionId)]), [['2026-12-01', 'rest'], ['2026-11-20', 'lift-walk'], ['2026-11-21', 'cardio']]);
        assert.deepEqual(r.exerciseLogs.map(l => [l.date, l.weight ?? l.dist]), [['2026-11-20', 45], ['2026-11-21', 3]]);
    });

    test('ids are stable so a re-run writes the same docs', () => {
        const input = { checks: [{ type: 'workout_session', workoutType: 'walk', date: D }] };
        assert.deepEqual(run(input), run(input));
    });

    test('everything it produces passes write validation', () => {
        const r = run({ checks: [{ type: 'workout_session', workoutType: 'lift_walk', date: D, exercises: [{ id: 'squats', sets: 3, reps: 12, weight: 55 }] }] });
        for (const o of r.workoutOptions) validateWrite('workout_options', { ...o, userId: 'U' });
        for (const e of r.exercises) validateWrite('exercises', { ...e, userId: 'U' });
        for (const e of r.entries) validateWrite('workout_entries', { ...e, userId: 'U' });
        for (const l of r.exerciseLogs) validateWrite('exercise_logs', { ...l, userId: 'U' });
    });
});

describe('upgradeWorkouts', () => {
    const before = {
        uid: 'U',
        workoutOptions: [{ id: 'U_wopt_lift-walk', tdee: 2850, lift: true }, { id: 'U_wopt_cardio', tdee: 2750, lift: false }, { id: 'U_wopt_rest', tdee: 2470, lift: false }],
        exercises: [{ id: 'U_ex_squats', kind: 'weight', order: 0 }, { id: 'U_ex_walk', kind: 'distance', order: 5 }, { id: 'U_ex_old', kind: 'weight', order: 6, archived: true }],
    };
    test('adds Jog to Cardio, gives every option its exercises and burn, and sets effort levels', () => {
        const u = upgradeWorkouts(before);
        assert.deepEqual(u.newExercises.map(e => [e.id, e.kind, e.intensity, e.order]), [['U_ex_jog', 'distance', 'jog', 7]]);
        assert.deepEqual(u.optionUpdates, [
            { id: 'U_wopt_lift-walk', exerciseIds: ['U_ex_squats', 'U_ex_walk'], burn: 380 },
            { id: 'U_wopt_cardio', exerciseIds: ['U_ex_jog'], burn: 280 },
            { id: 'U_wopt_rest', exerciseIds: [], burn: 0 },
        ]);
        assert.deepEqual(u.exerciseUpdates.map(e => e.intensity), ['moderate', 'walk', 'moderate']);
    });
    test('already-upgraded data needs nothing', () => {
        const u = upgradeWorkouts({ uid: 'U', workoutOptions: [{ id: 'x', burn: 0, exerciseIds: [] }], exercises: [{ id: 'U_ex_jog', kind: 'distance', intensity: 'jog' }] });
        assert.deepEqual(u, { newExercises: [], exerciseUpdates: [], optionUpdates: [] });
    });
});
