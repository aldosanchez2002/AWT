// Pure logic shared by the app and the unit tests. No DOM, no Firebase.

export const PROTEIN_TARGET = 160;
export const FIBER_TARGET   = 38;

export const MEALS = [
    { name: 'Breakfast',          start: 6,  end: 11 },
    { name: 'Lunch',              start: 11, end: 17 },
    { name: 'Dinner',             start: 17, end: 21 },
    { name: 'After-dinner shake', start: 21, end: 24 }, // retired Daily Drink slot; kept so past drink logs still show and count
];
export const DRINK = 'After-dinner shake';

// Lunch protein choices, and how often each is eaten (used when a lunch was logged without one).
export const LUNCH_PROTEINS = { chicken: 'Chicken', salmon: 'Salmon', beef: 'Beef' };
const LUNCH_MIX = { chicken: 0.80, salmon: 0.15, beef: 0.05 };

// Plan values by effective date, so changing the plan never rewrites past days.
// An entry either has fixed macros or `variants` (one per protein choice).
export const MEAL_PLAN = {
    Breakfast: [{ from: '', cal: 680, protein: 45, fiber: 8 }],
    Lunch: [
        { from: '', variants: {                       // 10 oz cooked protein + salad
            chicken: { cal: 790, protein: 105, fiber: 15 },
            salmon:  { cal: 910, protein: 79,  fiber: 15 },
            beef:    { cal: 925, protein: 95,  fiber: 15 },
        } },
        { from: '2026-12-05', variants: {             // 6 oz cooked protein + salad with extra ½ cup black beans
            chicken: { cal: 715, protein: 77, fiber: 22 },
            salmon:  { cal: 785, protein: 62, fiber: 22 },
            beef:    { cal: 795, protein: 71, fiber: 22 },
        } },
    ],
    Dinner: [{ from: '', cal: 525, protein: 42, fiber: 3 },              // white rice, ½ cup broccoli
             { from: '2026-12-05', cal: 555, protein: 44, fiber: 6 }],   // white rice, 1 cup broccoli
};

const blend = variants => {
    const avg = k => Math.round(Object.entries(LUNCH_MIX).reduce((s, [v, w]) => s + (variants[v]?.[k] ?? 0) * w, 0));
    return { cal: avg('cal'), protein: avg('protein'), fiber: avg('fiber') };
};

export const planFor = (meal, date, variant) => {
    const entries = MEAL_PLAN[meal] ?? [];
    const entry = (date ? entries.filter(p => p.from <= date) : entries).at(-1);
    if (!entry) return { cal: 0, protein: 0, fiber: 0 };
    if (!entry.variants) return { cal: entry.cal, protein: entry.protein, fiber: entry.fiber };
    return entry.variants[variant] ?? blend(entry.variants);
};
export const hasVariants = (meal, date) => !!(MEAL_PLAN[meal] ?? []).filter(p => !date || p.from <= date).at(-1)?.variants;
export const MEAL_CALS = Object.fromEntries(Object.keys(MEAL_PLAN).map(m => [m, planFor(m).cal]));

// The drink is no longer part of the plan; these stay so past drink logs keep counting.
export const DRINK_OPTIONS = {
    shake: { label: 'Protein Shake', cal: 300, protein: 36, fiber: 0 },
    latte: { label: 'Vanilla Latte', cal: 107, protein: 8,  fiber: 0 },
    skip:  { label: 'Skipped',       cal: 0,   protein: 0,  fiber: 0 },
};

export const SNACK_OPTIONS = [
    { name: 'Carrots',      cal: 25,  protein: 1,  fiber: 2   },
    { name: 'Cheese Stick', cal: 80,  protein: 7,  fiber: 0   },
    { name: 'Greek Yogurt', cal: 110, protein: 11, fiber: 0   },
    { name: '10 Almonds',   cal: 70,  protein: 3,  fiber: 1.5 },
    { name: '1 Oreo',       cal: 53,  protein: 0,  fiber: 0   },
    { name: 'Apple',        cal: 95,  protein: 0,  fiber: 4   },
    { name: '2% Milk',      cal: 120, protein: 8,  fiber: 0   },
];
const SNACKS_BY_NAME = Object.fromEntries(SNACK_OPTIONS.map(s => [s.name, s]));

export const WORKOUTS = {
    // Resting burn ~2,060 (Mifflin-St Jeor: 230 lb, 5'11", 23, male) × 1.2 for daily movement ≈ 2,470, plus each workout.
    lift_walk: { label: 'Lift + Walk', tdee: 2850 },
    walk:      { label: 'Walk',        tdee: 2750 },
    rest:      { label: 'Rest',        tdee: 2470 },
};
export const BASE_TDEE = WORKOUTS.rest.tdee;

// ── Dates ──
const pad2 = n => String(n).padStart(2, '0');
export const dateKey = (year, monthIdx, day) => `${year}-${pad2(monthIdx + 1)}-${pad2(day)}`;
export const ymd     = d => dateKey(d.getFullYear(), d.getMonth(), d.getDate());
export const todayStr = () => ymd(new Date());
export const padDate = s => { if (!s) return s; const [y, m, d] = s.split('-').map(Number); return dateKey(y, m - 1, d); };
export const parseDateKey = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

export const getLogDate = ts => {
    if (!ts) return new Date();
    if (typeof ts.toDate === 'function') return ts.toDate();
    if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000);
    return (typeof ts === 'number' || typeof ts === 'string') ? new Date(ts) : new Date();
};
export const getMillis = ts => {
    if (!ts) return Date.now();
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    return (typeof ts === 'number' || typeof ts === 'string') ? new Date(ts).getTime() : Date.now();
};

// Every record gets a padded `date`: the stored one, or derived from its timestamp.
export const normalizeLog = (raw, type) => {
    const r = { ...raw };
    if (type) r.type = type;
    if (r.date) r.date = padDate(r.date);
    else if (r.timestamp) r.date = ymd(getLogDate(r.timestamp));
    return r;
};

// ── Macros ──
export const drinkChoice = ml => ml.choice ?? (ml.followed ? 'shake' : 'skip');

export const mealMacros = ml => {
    if (ml.meal === DRINK) {
        const d = DRINK_OPTIONS[drinkChoice(ml)] ?? DRINK_OPTIONS.skip;
        return { cal: d.cal, protein: d.protein, fiber: d.fiber };
    }
    const plan = planFor(ml.meal, ml.date, ml.variant);
    if (ml.followed) return { cal: plan.cal, protein: plan.protein, fiber: plan.fiber };
    return { cal: ml.cal ?? plan.cal, protein: ml.protein ?? 0, fiber: ml.fiber ?? 0 };
};

export const snackMacros = sl => {
    const s = SNACKS_BY_NAME[sl.food];
    return { cal: s?.cal ?? sl.cal ?? 0, protein: s?.protein ?? sl.protein ?? 0, fiber: s?.fiber ?? sl.fiber ?? 0 };
};

export function calcDayTotals(dateStr, meals = [], snacks = [], extras = []) {
    let calsIn = 0, proteinIn = 0, fiberIn = 0, entries = 0;
    const add = m => { calsIn += m.cal; proteinIn += m.protein; fiberIn += m.fiber; entries++; };
    for (const ml of meals)  if (ml.date === dateStr) add(mealMacros(ml));
    for (const sl of snacks) if (sl.date === dateStr) add(snackMacros(sl));
    for (const e of extras)  if (e.date === dateStr)  add({ cal: e.calories || 0, protein: 0, fiber: 0 });
    return { calsIn, proteinIn, fiberIn: Math.round(fiberIn), entries };
}

export const tdeeFor = workoutLog => WORKOUTS[workoutLog?.workoutType]?.tdee ?? BASE_TDEE;

export const meetsProteinTarget = p => p >= PROTEIN_TARGET;
export const fmtNet  = net => (net > 0 ? '+' : '') + net;
export const average = xs => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null;

// ── Write validation ──
export const WRITE_SCHEMA = {
    meal_logs:      { meal: 'string', date: 'string', followed: 'boolean', userId: 'string', cal: 'number', protein: 'number' },
    sleep_logs:     { hours: 'number', date: 'string', userId: 'string' },
    weight_logs:    { weight: 'number', date: 'string', userId: 'string' },
    snack_logs:     { slot: 'number', food: 'string', date: 'string', userId: 'string' },
    extra_cal_logs: { calories: 'number', date: 'string', userId: 'string' },
    workout_checks: { workoutType: 'string', date: 'string', userId: 'string' },
};
export function validateWrite(colName, data) {
    const schema = WRITE_SCHEMA[colName];
    if (!schema) return;
    for (const [field, type] of Object.entries(schema)) {
        if (data[field] == null) throw new Error(`${colName}: missing '${field}'`);
        if (typeof data[field] !== type) throw new Error(`${colName}: '${field}' must be ${type}`);
        if (type === 'number' && !isFinite(data[field])) throw new Error(`${colName}: '${field}' is not finite`);
    }
    if (colName === 'workout_checks' && !WORKOUTS[data.workoutType]) throw new Error(`workout_checks: unknown workoutType '${data.workoutType}'`);
}
