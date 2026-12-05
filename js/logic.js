// Pure logic shared by the app and the unit tests. No DOM, no Firebase.
//
// Data model:
//   meal_options: { id, name, cal, protein, fiber, onPlan, meals: [] = any slot | ['Breakfast', …], archived }
//   eat_logs:     { id, optionId, slot, date: 'YYYY-MM-DD', timestamp }
// Everything about what you ate (calories, protein, fiber, on plan) is read from the option,
// so editing an option updates every day it was logged.

export const PROTEIN_TARGET = 160;
export const FIBER_TARGET   = 38;

// Where an eat log goes. `max` = how many per day the Today tab offers (Extra is unlimited).
export const SLOTS = [
    { name: 'Breakfast', start: 6,  end: 11, max: 1 },
    { name: 'Lunch',     start: 11, end: 17, max: 1 },
    { name: 'Dinner',    start: 17, end: 21, max: 1 },
    { name: 'Snack',     max: 2 },
    { name: 'Extra',     max: Infinity },
];
export const SLOT_NAMES = SLOTS.map(s => s.name);
export const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner'];   // counted for "meals on plan"
export const MEAL_NOTES = {
    Lunch: 'Salads have no dressing: lettuce, spinach, tomato, carrots, cucumber, beet, edamame, chickpeas, black beans (+½ cup), red onion, pumpkin seeds.',
};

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

// ── Options and eat logs ──
export const isEligible = (option, slot) => !option.meals?.length || option.meals.includes(slot);
export const macrosOf   = option => ({ cal: option?.cal ?? 0, protein: option?.protein ?? 0, fiber: option?.fiber ?? 0 });
export const indexById  = items => new Map(items.map(i => [i.id, i]));

export const slugify     = s => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'option';
export const optionDocId = (uid, name) => `${uid}_opt_${slugify(name)}`;

export function calcDayTotals(dateStr, logs = [], optionsById = new Map()) {
    let calsIn = 0, proteinIn = 0, fiberIn = 0, entries = 0;
    for (const l of logs) {
        if (l.date !== dateStr) continue;
        const m = macrosOf(optionsById.get(l.optionId));
        calsIn += m.cal; proteinIn += m.protein; fiberIn += m.fiber; entries++;
    }
    return { calsIn: Math.round(calsIn), proteinIn: Math.round(proteinIn), fiberIn: Math.round(fiberIn), entries };
}

// Options offered for a slot: active and eligible; on-plan first, then the ones you eat there most.
export function optionsForSlot(slot, options = [], logs = []) {
    const uses = new Map();
    for (const l of logs) if (l.slot === slot) uses.set(l.optionId, (uses.get(l.optionId) ?? 0) + 1);
    return options
        .filter(o => !o.archived && isEligible(o, slot))
        .sort((a, b) => Number(b.onPlan) - Number(a.onPlan) || (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0) || a.name.localeCompare(b.name));
}

// Daily min–max if you eat one on-plan option per meal and two snacks. Each metric's range is independent.
export function planRange(options = []) {
    const r = { cal: [0, 0], protein: [0, 0], fiber: [0, 0] };
    const add = (slot, times) => {
        const ms = options.filter(o => !o.archived && o.onPlan && isEligible(o, slot)).map(macrosOf);
        if (!ms.length) return;
        for (const k of Object.keys(r)) {
            const vals = ms.map(m => m[k]);
            r[k][0] += Math.min(...vals) * times;
            r[k][1] += Math.max(...vals) * times;
        }
    };
    MEAL_SLOTS.forEach(s => add(s, 1));
    add('Snack', 2);
    for (const k of Object.keys(r)) r[k] = r[k].map(Math.round);
    return r;
}

export const tdeeFor = workoutLog => WORKOUTS[workoutLog?.workoutType]?.tdee ?? BASE_TDEE;

export const meetsProteinTarget = p => p >= PROTEIN_TARGET;
export const fmtNet  = net => (net > 0 ? '+' : '') + net;
export const average = xs => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null;

// ── Write validation ──
export const WRITE_SCHEMA = {
    sleep_logs:     { hours: 'number', date: 'string', userId: 'string' },
    weight_logs:    { weight: 'number', date: 'string', userId: 'string' },
    workout_checks: { workoutType: 'string', date: 'string', userId: 'string' },
    meal_options:   { name: 'string', cal: 'number', protein: 'number', fiber: 'number', onPlan: 'boolean', meals: 'array', archived: 'boolean', userId: 'string' },
    eat_logs:       { optionId: 'string', slot: 'string', date: 'string', userId: 'string' },
};
export function validateWrite(colName, data) {
    const schema = WRITE_SCHEMA[colName];
    if (!schema) return;
    for (const [field, type] of Object.entries(schema)) {
        const v = data[field];
        if (v == null) throw new Error(`${colName}: missing '${field}'`);
        if (type === 'array' ? !Array.isArray(v) : typeof v !== type) throw new Error(`${colName}: '${field}' must be ${type}`);
        if (type === 'number' && (!isFinite(v) || v < 0)) throw new Error(`${colName}: '${field}' must be a non-negative number`);
    }
    if (colName === 'workout_checks' && !WORKOUTS[data.workoutType]) throw new Error(`workout_checks: unknown workoutType '${data.workoutType}'`);
    if (colName === 'eat_logs' && !SLOT_NAMES.includes(data.slot)) throw new Error(`eat_logs: unknown slot '${data.slot}'`);
    if (colName === 'meal_options' && !data.meals.every(m => SLOT_NAMES.includes(m))) throw new Error(`meal_options: unknown meal in ${JSON.stringify(data.meals)}`);
    if (colName === 'meal_options' && !data.name.trim()) throw new Error('meal_options: name is empty');
}
