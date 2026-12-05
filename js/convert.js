// One-time conversion of the old collections (meal_logs, snack_logs, extra_cal_logs and the short-lived
// option/hidden docs in meal_options) into meal_options + eat_logs. Pure: takes plain records, returns
// what to write. Old docs are never modified; new eat_logs get ids derived from the old doc ids, so
// running it twice writes the same docs.
import { padDate, ymd, getLogDate, slugify, SLOT_NAMES, exerciseLogId, workoutEntryId } from './logic.js';

const DRINK = 'After-dinner shake';
const PLAN_SWITCH = '2026-12-05';   // 6 oz lunches, extra beans, 1 cup broccoli start here

// The plan as it was, so old logs resolve to what was actually eaten. `archived` = no longer offered.
const SEEDS = {
    breakfast:  { name: 'Eggs + salmon',                     cal: 680, protein: 45,  fiber: 8,  meals: ['Breakfast'] },
    lunch10: {
        chicken: { name: 'Chicken salad (10 oz)',            cal: 790, protein: 105, fiber: 15, meals: ['Lunch'], archived: true },
        salmon:  { name: 'Salmon salad (10 oz)',             cal: 910, protein: 79,  fiber: 15, meals: ['Lunch'], archived: true },
        beef:    { name: 'Beef salad (10 oz)',               cal: 925, protein: 95,  fiber: 15, meals: ['Lunch'], archived: true },
        mix:     { name: 'Salad + protein (10 oz, usual mix)', cal: 815, protein: 101, fiber: 15, meals: ['Lunch'], archived: true },
    },
    lunch6: {
        chicken: { name: 'Chicken salad',                    cal: 715, protein: 77,  fiber: 22, meals: ['Lunch'] },
        salmon:  { name: 'Salmon salad',                     cal: 785, protein: 62,  fiber: 22, meals: ['Lunch'] },
        beef:    { name: 'Beef salad',                       cal: 795, protein: 71,  fiber: 22, meals: ['Lunch'] },
        mix:     { name: 'Salad + protein (usual mix)',      cal: 730, protein: 74,  fiber: 22, meals: ['Lunch'], archived: true },
    },
    dinnerOld:  { name: 'Rice, chicken & ½ cup broccoli',    cal: 525, protein: 42,  fiber: 3,  meals: ['Dinner'], archived: true },
    dinner:     { name: 'Rice, chicken & broccoli',          cal: 555, protein: 44,  fiber: 6,  meals: ['Dinner'] },
    shake:      { name: 'Protein shake',                     cal: 300, protein: 36,  fiber: 0,  meals: ['Breakfast'] },
    latte:      { name: 'Vanilla latte',                     cal: 107, protein: 8,   fiber: 0,  meals: ['Snack', 'Extra'], onPlan: false },
    snacks: [
        { name: 'Carrots',      cal: 25,  protein: 1,  fiber: 2   },
        { name: 'Cheese stick', cal: 80,  protein: 7,  fiber: 0   },
        { name: 'Greek yogurt', cal: 110, protein: 11, fiber: 0   },
        { name: '10 almonds',   cal: 70,  protein: 3,  fiber: 1.5 },
        { name: '1 Oreo',       cal: 53,  protein: 0,  fiber: 0   },
        { name: 'Apple',        cal: 95,  protein: 0,  fiber: 4   },
        { name: '2% milk',      cal: 120, protein: 8,  fiber: 0   },
    ].map(s => ({ ...s, meals: ['Snack'] })),
};

// Ids the previous version used for its built-in options (in meal_logs.optionId and "hidden" markers).
const OLD_BUILTIN = id => {
    if (id === 'b:Breakfast') return [SEEDS.breakfast];
    if (id === 'b:Dinner') return [SEEDS.dinner, SEEDS.dinnerOld];
    const lunch = id.match(/^b:Lunch:(\w+)$/);
    if (lunch) return [SEEDS.lunch6[lunch[1]], SEEDS.lunch10[lunch[1]]].filter(Boolean);
    const snack = id.match(/^b:Snack:(.+)$/);
    if (snack) return SEEDS.snacks.filter(s => s.name.toLowerCase() === snack[1].toLowerCase());
    return [];
};

const lunchSeed = (date, variant) => (date >= PLAN_SWITCH ? SEEDS.lunch6 : SEEDS.lunch10)[variant] ?? (date >= PLAN_SWITCH ? SEEDS.lunch6 : SEEDS.lunch10).mix;
const dinnerSeed = date => date >= PLAN_SWITCH ? SEEDS.dinner : SEEDS.dinnerOld;
const planSeed = (meal, date, variant) =>
    meal === 'Breakfast' ? SEEDS.breakfast : meal === 'Lunch' ? lunchSeed(date, variant) : meal === 'Dinner' ? dinnerSeed(date) : null;

export function convertHistory({ uid, meals = [], snacks = [], extras = [], optionDocs = [] }) {
    const options = new Map();        // id → option
    const byKey   = new Map();        // name|cal|protein|fiber → id
    const usedIds = new Set();
    const logs    = [];

    const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
    // Same name + same macros → same option. Same name, different macros → a second option with the calories in its name.
    const optionFor = (o, slot) => {
        const m = { cal: num(o.cal), protein: num(o.protein), fiber: num(o.fiber) };
        const key = `${o.name.toLowerCase()}|${m.cal}|${m.protein}|${m.fiber}`;
        let id = byKey.get(key);
        if (!id) {
            let name = o.name;
            if ([...options.values()].some(x => x.name.toLowerCase() === name.toLowerCase())) name = `${o.name} (${m.cal} cal)`;
            id = o.id ?? optionDocId(name);
            byKey.set(key, id);
            options.set(id, { id, name, ...m, onPlan: o.onPlan ?? true, meals: [...(o.meals ?? [])], archived: !!o.archived, fixed: !!o.fixed });
        }
        const opt = options.get(id);
        // Options found in history become eligible wherever they were eaten; plan options keep their meals.
        if (slot && !opt.fixed && opt.meals.length && !opt.meals.includes(slot)) opt.meals.push(slot);
        return id;
    };
    const optionDocId = name => {
        let id = `${uid}_opt_${slugify(name)}`, n = 2;
        while (usedIds.has(id)) id = `${uid}_opt_${slugify(name)}-${n++}`;
        usedIds.add(id);
        return id;
    };
    const logDate = r => padDate(r.date) || (r.timestamp ? ymd(getLogDate(r.timestamp)) : null);
    const addLog = (col, r, optionId, slot) => {
        const date = logDate(r);
        if (!date || !SLOT_NAMES.includes(slot)) return;
        logs.push({ id: `${uid}_${col}_${r.id}`, optionId, slot, date, timestamp: r.timestamp ?? null });
    };

    // Current plan first so it owns the plain names.
    [SEEDS.breakfast, ...Object.values(SEEDS.lunch6), SEEDS.dinner, SEEDS.shake, SEEDS.latte, ...SEEDS.snacks,
     ...Object.values(SEEDS.lunch10), SEEDS.dinnerOld].forEach(s => optionFor({ ...s, fixed: true }));

    // Options the previous version saved, and built-ins it hid.
    const customById = new Map();
    for (const d of optionDocs) {
        if (d.kind === 'option' && d.name) {
            customById.set(d.id, optionFor({ id: d.id, name: d.name, cal: d.cal, protein: d.protein, fiber: d.fiber, onPlan: d.onPlan !== false, meals: d.meal ? [d.meal] : [] }));
        } else if (d.kind === 'hidden' && d.optionId) {
            for (const s of OLD_BUILTIN(d.optionId)) options.get(optionFor({ ...s, fixed: true })).archived = true;
        }
    }

    for (const r of meals) {
        const date = logDate(r);
        if (r.meal === DRINK) {
            const choice = r.choice ?? (r.followed ? 'shake' : 'skip');
            if (choice === 'shake' || choice === 'latte') addLog('meal_logs', r, optionFor(SEEDS[choice], 'Snack'), 'Snack');
            continue;
        }
        const slot = MEAL_SLOT[r.meal] ?? 'Extra';
        if (r.optionId && customById.has(r.optionId)) { addLog('meal_logs', r, customById.get(r.optionId), slot); continue; }
        const plan = planSeed(r.meal, date ?? '', r.variant);
        if (r.followed && plan) { addLog('meal_logs', r, optionFor(plan, slot), slot); continue; }
        const name = r.notes?.trim();
        addLog('meal_logs', r, optionFor({
            name: name || `Off-plan ${r.meal?.toLowerCase() ?? 'meal'}`,
            cal: r.cal ?? plan?.cal ?? 0, protein: r.protein ?? 0, fiber: r.fiber ?? 0,
            onPlan: false, meals: [slot], archived: !name,
        }, slot), slot);
    }

    const snackByName = new Map(SEEDS.snacks.map(s => [s.name.toLowerCase(), s]));
    for (const r of snacks) {
        if (r.optionId && customById.has(r.optionId)) { addLog('snack_logs', r, customById.get(r.optionId), 'Snack'); continue; }
        if (!r.food) continue;
        const seed = snackByName.get(r.food.toLowerCase());
        addLog('snack_logs', r, optionFor(seed ?? { name: r.food, cal: r.cal, protein: r.protein, fiber: r.fiber, meals: ['Snack'] }, 'Snack'), 'Snack');
    }

    for (const r of extras) {
        const name = r.note?.trim();
        addLog('extra_cal_logs', r, optionFor({ name: name || 'Unplanned', cal: r.calories, onPlan: false, meals: ['Extra'], archived: !name }, 'Extra'), 'Extra');
    }

    return { options: [...options.values()].map(({ fixed, ...o }) => o), logs };
}

const MEAL_SLOT = { Breakfast: 'Breakfast', Lunch: 'Lunch', Dinner: 'Dinner' };

// ── Workouts ──
// workout_checks held either a whole day ({ type: 'workout_session', workoutType, exercises? }) or, in an
// older version, one doc per exercise ticked off ({ type: 'workout_check', exerciseId, done }).
// `workouts` / `workout_logs` are the original app's sessions ({ exercises: [{ name, weight, reps } | { name, value, unit }] }).
const WORKOUT_SEEDS = {
    lift_walk: { key: 'lift-walk', name: 'Lift + Walk', burn: 380, exercises: ['squats', 'pushups', 'planks', 'dumbbell-row', 'overhead-press', 'walk'], note: 'The lift, then a 2-mile walk' },
    walk:      { key: 'cardio',    name: 'Cardio',      burn: 280, exercises: ['jog'], note: 'Swap the jog for a walk if shins/knees are sore' },
    rest:      { key: 'rest',      name: 'Rest',        burn: 0,   exercises: [], note: 'Easy walk or full rest' },
};
const EXERCISE_SEEDS = [
    { key: 'squats',         name: 'Squats',         kind: 'weight',   intensity: 'moderate', start: { sets: 3, reps: 12, weight: 50 }, old: ['squats'],        note: 'Add 5–10 lb when all reps feel easy' },
    { key: 'pushups',        name: 'Pushups',        kind: 'reps',     intensity: 'light',    start: { sets: 3, reps: 10 },            old: ['pushups'],       note: 'Add reps each week' },
    { key: 'planks',         name: 'Planks',         kind: 'time',     intensity: 'light',    start: { sets: 3, dur: 1 },              old: ['planks'],        note: 'Add 5–10 sec each week' },
    { key: 'dumbbell-row',   name: 'Dumbbell row',   kind: 'weight',   intensity: 'moderate', start: { sets: 3, reps: 12 },            old: ['dumbbellRow'],   note: 'Weight per dumbbell. Add 5 lb when all reps feel easy' },
    { key: 'overhead-press', name: 'Overhead press', kind: 'weight',   intensity: 'moderate', start: { sets: 3, reps: 12 },            old: ['overheadPress'], note: 'Weight per dumbbell. Add 5 lb when all reps feel easy' },
    { key: 'walk',           name: 'Walk',           kind: 'distance', intensity: 'walk',     start: { dist: 2 },                      old: ['walk'],          note: 'After lifting' },
    { key: 'jog',            name: 'Jog',            kind: 'distance', intensity: 'jog',      start: { dist: 2 },                      old: ['running'],       note: '' },
];
const RETIRED_EXERCISES = [
    { key: 'romanian-deadlift', name: 'Romanian deadlift', kind: 'weight', start: { sets: 3, reps: 12 }, old: ['romanianDeadlift'] },
];

export function convertWorkouts({ uid, checks = [], legacy = [] }) {
    const workoutOptions = Object.values(WORKOUT_SEEDS).map(w => ({ id: `${uid}_wopt_${w.key}`, name: w.name, burn: w.burn, exerciseIds: w.exercises.map(k => `${uid}_ex_${k}`), note: w.note, archived: false }));
    const optionId = type => `${uid}_wopt_${WORKOUT_SEEDS[type].key}`;

    const exercises = new Map();
    const addExercise = (e, order, archived) => exercises.set(e.key, { id: `${uid}_ex_${e.key}`, name: e.name, kind: e.kind, intensity: e.intensity ?? null, order, start: e.start, note: e.note ?? '', archived });
    EXERCISE_SEEDS.forEach((e, i) => addExercise(e, i, false));
    const byOldId = new Map([...EXERCISE_SEEDS, ...RETIRED_EXERCISES].flatMap(e => e.old.map(o => [o.toLowerCase(), e])));
    const byName  = new Map([...EXERCISE_SEEDS, ...RETIRED_EXERCISES].map(e => [e.name.toLowerCase(), e]));
    // Finds (or creates, archived) the exercise an old record refers to.
    const exerciseFor = (oldId, name, kind) => {
        // The name wins: the old app used the id 'running' for both the lift-day Walk and the cardio Jog.
        const seed = byName.get(String(name ?? '').toLowerCase()) ?? byOldId.get(String(oldId ?? '').toLowerCase());
        const e = seed ?? { key: slugify(name || oldId || 'exercise'), name: name || oldId || 'Exercise', kind, start: {} };
        if (!exercises.has(e.key)) addExercise(e, exercises.size, true);
        return exercises.get(e.key);
    };

    const entries = new Map();     // date → entry
    const logs = new Map();        // id → exercise log
    const dateOf = r => padDate(r.date) || (r.timestamp ? ymd(getLogDate(r.timestamp)) : null);
    const setEntry = (date, type, ts, overwrite) => {
        if (!date || (entries.has(date) && !overwrite)) return;
        entries.set(date, { id: workoutEntryId(uid, date), optionId: optionId(type), date, timestamp: ts ?? null });
    };
    const num = v => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : undefined);
    const addLog = (date, ex, values, ts) => {
        const id = exerciseLogId(ex.id, date);
        const clean = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, num(v)]).filter(([, v]) => v !== undefined));
        logs.set(id, { id, exerciseId: ex.id, date, timestamp: ts ?? null, ...clean });
    };

    // Whole-day sessions win over everything else for their date.
    for (const r of checks.filter(r => r.type === 'workout_session' && WORKOUT_SEEDS[r.workoutType])) {
        const date = dateOf(r);
        if (!date) continue;
        setEntry(date, r.workoutType, r.timestamp, true);
        for (const e of r.exercises ?? []) {
            const kind = 'dist' in e ? 'distance' : 'dur' in e ? 'time' : 'weight' in e ? 'weight' : 'reps';
            addLog(date, exerciseFor(e.id, e.name, kind), { sets: e.sets, reps: e.reps, weight: e.weight || undefined, dur: e.dur, dist: e.dist }, r.timestamp);
        }
    }
    // Per-exercise ticks: a logged exercise with no numbers, and the day counts as a workout.
    for (const r of checks.filter(r => r.type === 'workout_check' && r.done)) {
        const date = dateOf(r);
        if (!date) continue;
        const ex = exerciseFor(r.exerciseId, r.name, 'reps');
        if (![...logs.values()].some(l => l.date === date && l.exerciseId === ex.id)) addLog(date, ex, {}, r.timestamp);
        const strength = ex.kind !== 'distance';
        if (!entries.has(date) || (strength && entries.get(date).optionId === optionId('walk'))) setEntry(date, strength ? 'lift_walk' : 'walk', r.timestamp, true);
    }
    // Original app's sessions, only for days nothing newer covers.
    for (const r of legacy.filter(r => Array.isArray(r.exercises) && r.type !== 'diet')) {
        const date = dateOf(r);
        if (!date || entries.has(date)) continue;
        const lifted = r.exercises.some(e => 'weight' in e);
        setEntry(date, lifted ? 'lift_walk' : 'walk', r.timestamp, false);
        for (const e of r.exercises) {
            if ('weight' in e) { addLog(date, exerciseFor(e.id, e.name, 'weight'), { sets: 1, reps: e.reps, weight: e.weight }, r.timestamp); continue; }
            const unit = String(e.unit ?? '').toLowerCase();
            const kind = unit.startsWith('mi') ? 'distance' : unit === 'min' ? 'time' : 'reps';
            const values = kind === 'distance' ? { dist: e.value } : kind === 'time' ? { sets: 1, dur: e.value } : { sets: 1, reps: e.value };
            addLog(date, exerciseFor(e.id, e.name, kind), values, r.timestamp);
        }
    }

    return { workoutOptions, entries: [...entries.values()], exercises: [...exercises.values()], exerciseLogs: [...logs.values()] };
}

// Brings workout data converted before burn was calculated up to date: options get `burn` and `exerciseIds`
// (Cardio gets a Jog exercise), exercises get an `intensity`. Returns only the docs that need writing.
export function upgradeWorkouts({ uid, workoutOptions = [], exercises = [] }) {
    const seedFor = key => EXERCISE_SEEDS.find(e => e.key === key);
    const newExercises = [];
    const jogId = `${uid}_ex_jog`;
    if (!exercises.some(e => e.id === jogId)) {
        const jog = seedFor('jog');
        newExercises.push({ id: jogId, name: jog.name, kind: jog.kind, intensity: jog.intensity, order: Math.max(-1, ...exercises.map(e => e.order ?? 0)) + 1, start: jog.start, note: jog.note, archived: false });
    }
    const exerciseUpdates = exercises.filter(e => !e.intensity).map(e => {
        const seed = EXERCISE_SEEDS.find(s => e.id === `${uid}_ex_${s.key}`);
        return { id: e.id, intensity: seed?.intensity ?? (e.kind === 'distance' ? 'walk' : e.kind === 'weight' ? 'moderate' : 'light') };
    });
    const all = [...exercises, ...newExercises];
    const optionUpdates = workoutOptions.filter(o => !Array.isArray(o.exerciseIds) || o.burn == null).map(o => {
        const isCardio = o.id === `${uid}_wopt_cardio`;
        const exerciseIds = Array.isArray(o.exerciseIds) ? o.exerciseIds
            : isCardio ? [jogId]
            : o.lift ? all.filter(e => e.id !== jogId && !e.archived).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(e => e.id)
            : [];
        return { id: o.id, exerciseIds, burn: o.burn ?? (o.tdee != null ? Math.max(0, o.tdee - 2470) : 0) };
    });
    return { newExercises, exerciseUpdates, optionUpdates };
}
