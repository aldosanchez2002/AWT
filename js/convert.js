// One-time conversion of the old collections (meal_logs, snack_logs, extra_cal_logs and the short-lived
// option/hidden docs in meal_options) into meal_options + eat_logs. Pure: takes plain records, returns
// what to write. Old docs are never modified; new eat_logs get ids derived from the old doc ids, so
// running it twice writes the same docs.
import { padDate, ymd, getLogDate, slugify, SLOT_NAMES } from './logic.js';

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
