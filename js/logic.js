// Pure logic shared by the app and the unit tests. No DOM, no Firebase.
//
// Data model:
//   meal_options:    { id, name, cal, protein, fiber, onPlan, meals: [] = any slot | ['Breakfast', …], archived }
//   eat_logs:        { id, optionId, slot, date: 'YYYY-MM-DD', timestamp }
//   workout_options: { id, name, exerciseIds, burn, note, archived }  burn = typical extra calories, used when no exercises are logged
//   workout_entries: { id, optionId, date, timestamp }        one per day
//   exercises:       { id, name, kind, intensity, order, start, note, archived } kind: weight | reps | time | distance
//   exercise_logs:   { id, exerciseId, date, timestamp, sets?, reps?, weight?, dur?, dist? }
// Food and workout days are read through their option, so editing an option updates every day it was logged.
// Exercise logs are different: they record what you actually lifted, so each one keeps its own numbers.

export const PROTEIN_TARGET = 160;
export const SNACKS_PER_DAY = 3;
export const FIBER_TARGET   = 38;

// Where an eat log goes. `max` = how many per day the Today tab offers (Extra is unlimited).
export const SLOTS = [
    { name: 'Breakfast', start: 6,  end: 11, max: 1 },
    { name: 'Lunch',     start: 11, end: 17, max: 1 },
    { name: 'Dinner',    start: 17, end: 21, max: 1 },
    { name: 'Snack',     max: SNACKS_PER_DAY },
    { name: 'Extra',     max: Infinity },
];
export const SLOT_NAMES = SLOTS.map(s => s.name);
export const MEAL_SLOTS = ['Breakfast', 'Lunch', 'Dinner'];   // counted for "meals on plan"
export const MEAL_NOTES = {
    Lunch: 'Salads have no dressing: lettuce, spinach, tomato, carrots, cucumber, beet, edamame, chickpeas, black beans (+½ cup), red onion, pumpkin seeds.',
};

// ── Calories burned ──
// Daily burn = resting burn (Mifflin-St Jeor × 1.2 for everyday movement, from your latest weight) + the exercises logged that day.
export const PROFILE = { heightCm: 180.3, age: 23, male: true, startWeightLb: 230 };
const LB_TO_KG = 0.45359237;
export const baseTdee = (weightLb = PROFILE.startWeightLb) =>
    Math.round((10 * weightLb * LB_TO_KG + 6.25 * PROFILE.heightCm - 5 * PROFILE.age + (PROFILE.male ? 5 : -161)) * 1.2);

// Effort levels in METs (multiples of resting energy). Distance ones also set the pace used to turn miles into minutes.
export const INTENSITIES = {
    light:    { label: 'Light (bodyweight, easy)', met: 3.8 },
    moderate: { label: 'Moderate (weights)',       met: 5.0 },
    hard:     { label: 'Hard (heavy, short rest)', met: 6.0 },
    walk:     { label: 'Walk (3 mph)',             met: 3.5, mph: 3 },
    brisk:    { label: 'Brisk walk (3.5 mph)',     met: 4.3, mph: 3.5 },
    jog:      { label: 'Jog (5 mph)',              met: 8.3, mph: 5 },
    run:      { label: 'Run (6 mph)',              met: 9.8, mph: 6 },
};
export const intensitiesFor = kind => kind === 'distance' ? ['walk', 'brisk', 'jog', 'run'] : ['light', 'moderate', 'hard'];
export const intensityOf = ex => {
    const allowed = intensitiesFor(ex?.kind);
    return allowed.includes(ex?.intensity) ? ex.intensity : ex?.kind === 'distance' ? 'walk' : ex?.kind === 'weight' ? 'moderate' : 'light';
};
const SECONDS_PER_REP = 3, REST_PER_SET_S = 60;

// Extra calories (above resting) for one logged exercise. Time and effort dominate; the weight adds the work of moving it.
export function exerciseBurn(ex, v = {}, weightLb = PROFILE.startWeightLb) {
    if (!ex) return 0;
    const { met, mph } = INTENSITIES[intensityOf(ex)];
    const kg = weightLb * LB_TO_KG;
    let minutes = 0, work = 0;
    if (ex.kind === 'distance') minutes = (v.dist ?? 0) / mph * 60;
    else if (ex.kind === 'time') minutes = (v.sets ?? 0) * (v.dur ?? 0);
    else {
        minutes = (v.sets ?? 0) * ((v.reps ?? 0) * SECONDS_PER_REP + REST_PER_SET_S) / 60;
        // lifting the load ~0.5 m per rep at ~25% muscle efficiency
        if (ex.kind === 'weight') work = (v.sets ?? 0) * (v.reps ?? 0) * (v.weight ?? 0) * LB_TO_KG * 9.81 * 0.5 / 0.25 / 4184;
    }
    return Math.round((met - 1) * kg * minutes / 60 + work);
}

// Which numbers each kind of exercise records, and their units.
export const EXERCISE_KINDS = {
    weight:   { label: 'Weighted',   fields: ['sets', 'reps', 'weight'] },
    reps:     { label: 'Bodyweight', fields: ['sets', 'reps'] },
    time:     { label: 'Timed',      fields: ['sets', 'dur'] },
    distance: { label: 'Distance',   fields: ['dist'] },
};
export const FIELD_UNITS = { sets: 'sets', reps: 'reps', weight: 'lb', dur: 'min', dist: 'mi' };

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

// Buttons offered for a slot: active, eligible, on-plan options, the ones you eat there most first.
// Off-plan options are never suggested; they're found by searching instead (searchOptions).
export function optionsForSlot(slot, options = [], logs = []) {
    const uses = new Map();
    for (const l of logs) if (l.slot === slot) uses.set(l.optionId, (uses.get(l.optionId) ?? 0) + 1);
    return options
        .filter(o => !o.archived && o.onPlan && isEligible(o, slot))
        .sort((a, b) => (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0) || a.name.localeCompare(b.name));
}

// Every option whose name contains the text (archived and off-plan included), most recently eaten first.
export function searchOptions(text, options = [], logs = [], limit = 5) {
    const q = text.trim().toLowerCase();
    if (!q) return [];
    const lastEaten = new Map();
    for (const l of logs) if ((lastEaten.get(l.optionId) ?? '') < l.date) lastEaten.set(l.optionId, l.date);
    return options
        .filter(o => o.name.toLowerCase().includes(q))
        .map(o => ({ ...o, lastEaten: lastEaten.get(o.id) ?? null }))
        .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q))
            || (b.lastEaten ?? '').localeCompare(a.lastEaten ?? '') || a.name.localeCompare(b.name))
        .slice(0, limit);
}

// A name not used by any other option: "Pizza" → "Pizza (1100 cal)" if "Pizza" is taken.
export function uniqueOptionName(name, cal, options = []) {
    const taken = n => options.some(o => o.name.toLowerCase() === n.toLowerCase());
    if (!taken(name)) return name;
    let candidate = `${name} (${cal} cal)`, i = 2;
    while (taken(candidate)) candidate = `${name} (${cal} cal, ${i++})`;
    return candidate;
}

// Daily min–max if you eat one on-plan option per meal plus your daily snacks. Each metric's range is independent.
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
    add('Snack', SNACKS_PER_DAY);
    for (const k of Object.keys(r)) r[k] = r[k].map(Math.round);
    return r;
}

// ── Workouts ──
export const workoutFor = (date, entries = []) => entries.find(e => e.date === date);

// Latest weigh-in on or before a date (falls back to the starting weight).
export const weightOn = (date, weightLogs = []) =>
    weightLogs.filter(l => l.date && l.date <= date && typeof l.weight === 'number')
        .sort((a, b) => b.date.localeCompare(a.date) || getMillis(b.timestamp) - getMillis(a.timestamp))[0]?.weight ?? PROFILE.startWeightLb;

// Options saved before burn was calculated stored a whole-day `tdee` (based on 2,470 resting).
export const optionBurn = o => o?.burn ?? (o?.tdee != null ? Math.max(0, o.tdee - 2470) : 0);

// Which exercises a workout option uses. Older options only had `lift: true`, meaning "every exercise not used elsewhere".
export function exerciseIdsOf(option, options = [], exercises = []) {
    if (Array.isArray(option?.exerciseIds)) return option.exerciseIds;
    if (!option?.lift) return [];
    const claimed = new Set(options.flatMap(o => o.exerciseIds ?? []));
    return exercises.filter(e => !claimed.has(e.id)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map(e => e.id);
}

// What a day burned: resting + logged exercises, or resting + the option's typical burn if nothing was logged in detail.
export function dayBurn(date, { entries = [], workoutOptionsById = new Map(), exercisesById = new Map(), exerciseLogs = [], weightLogs = [] } = {}) {
    const weightLb = weightOn(date, weightLogs);
    const base = baseTdee(weightLb);
    const entry = workoutFor(date, entries);
    if (!entry) return { tdee: base, base, exercise: 0, estimated: false };
    const burns = exerciseLogs.filter(l => l.date === date).map(l => exerciseBurn(exercisesById.get(l.exerciseId), l, weightLb));
    if (burns.some(b => b > 0)) {
        const exercise = burns.reduce((a, b) => a + b, 0);
        return { tdee: base + exercise, base, exercise, estimated: false };
    }
    const exercise = optionBurn(workoutOptionsById.get(entry.optionId));
    return { tdee: base + exercise, base, exercise, estimated: exercise > 0 };
}

// One log per exercise per day, so re-saving a day's lift overwrites instead of duplicating.
export const exerciseLogId = (exerciseId, date) => `${exerciseId}_${date}`;
export const workoutEntryId = (uid, date) => `${uid}_${date}_workout`;

const newestFirst = (a, b) => b.date.localeCompare(a.date) || getMillis(b.timestamp) - getMillis(a.timestamp);
export const exerciseHistory = (exerciseId, logs = []) => logs.filter(l => l.exerciseId === exerciseId).sort(newestFirst);
// Most recent numbers for an exercise, optionally only from sessions before a date.
export const lastSession = (exerciseId, logs = [], beforeDate = null) =>
    exerciseHistory(exerciseId, logs).find(l => hasNumbers(l) && (!beforeDate || l.date < beforeDate));
const hasNumbers = l => ['sets', 'reps', 'weight', 'dur', 'dist'].some(f => typeof l[f] === 'number');

// Values to prefill: the last session's numbers, falling back to the exercise's starting values.
export const prefill = (exercise, logs = [], beforeDate = null) => {
    const last = lastSession(exercise.id, logs, beforeDate);
    return Object.fromEntries(EXERCISE_KINDS[exercise.kind].fields.map(f => [f, last?.[f] ?? exercise.start?.[f] ?? null]));
};

export function exerciseText(kind, v = {}) {
    if (!hasNumbers(v)) return 'done';
    const n = x => x ?? '?';
    if (kind === 'weight')   return `${n(v.sets)}×${n(v.reps)}${v.weight != null ? ` @ ${v.weight} lb` : ''}`;
    if (kind === 'reps')     return `${n(v.sets)}×${n(v.reps)}`;
    if (kind === 'time')     return `${n(v.sets)}×${n(v.dur)} min`;
    if (kind === 'distance') return `${n(v.dist)} mi`;
    return '';
}

export const meetsProteinTarget = p => p >= PROTEIN_TARGET;
export const fmtNet  = net => (net > 0 ? '+' : '') + net;
export const average = xs => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null;

// ── Write validation ──
export const WRITE_SCHEMA = {
    sleep_logs:     { hours: 'number', date: 'string', userId: 'string' },
    weight_logs:    { weight: 'number', date: 'string', userId: 'string' },
    workout_options: { name: 'string', burn: 'number', exerciseIds: 'array', archived: 'boolean', userId: 'string' },
    workout_entries: { optionId: 'string', date: 'string', userId: 'string' },
    exercises:       { name: 'string', kind: 'string', order: 'number', archived: 'boolean', userId: 'string' },
    exercise_logs:   { exerciseId: 'string', date: 'string', userId: 'string' },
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
    if (colName === 'exercises' && !EXERCISE_KINDS[data.kind]) throw new Error(`exercises: unknown kind '${data.kind}'`);
    if (colName === 'exercises' && data.intensity != null && !intensitiesFor(data.kind).includes(data.intensity)) throw new Error(`exercises: intensity '${data.intensity}' doesn't fit a ${data.kind} exercise`);
    if (colName === 'exercise_logs') {
        for (const f of Object.keys(FIELD_UNITS)) {
            if (data[f] != null && (typeof data[f] !== 'number' || !isFinite(data[f]) || data[f] < 0)) throw new Error(`exercise_logs: '${f}' must be a non-negative number`);
        }
    }
    if ((colName === 'workout_options' || colName === 'exercises') && !data.name.trim()) throw new Error(`${colName}: name is empty`);
    if (colName === 'eat_logs' && !SLOT_NAMES.includes(data.slot)) throw new Error(`eat_logs: unknown slot '${data.slot}'`);
    if (colName === 'meal_options' && !data.meals.every(m => SLOT_NAMES.includes(m))) throw new Error(`meal_options: unknown meal in ${JSON.stringify(data.meals)}`);
    if (colName === 'meal_options' && !data.name.trim()) throw new Error('meal_options: name is empty');
}
