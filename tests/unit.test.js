/**
 * Unit tests for pure logic functions in index.html.
 * These run with: node --test tests/unit.test.js
 *
 * When you change a formula in index.html, update the matching
 * implementation here too so the tests stay in sync.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// ── Shared constants (mirror index.html) ──────────────────────────────────
const LIFT_DAYS = new Set([0, 1, 3, 5]); // Sun Mon Wed Fri

const MEAL_CALS     = { Breakfast: 680, Lunch: 550, Dinner: 525 };
const DRINK_CALS    = { shake: 300, latte: 107, skip: 0 };
const MEAL_PROTEINS = { Breakfast: 45,  Lunch: 50,  Dinner: 42  };
const DRINK_PROTEINS = { shake: 36, latte: 8, skip: 0 };

const SNACK_OPTIONS = [
    { name: 'Carrots',      cal: 25,  protein: 1  },
    { name: 'Cheese Stick', cal: 80,  protein: 7  },
    { name: 'Greek Yogurt', cal: 110, protein: 11 },
    { name: '10 Almonds',   cal: 70,  protein: 3  },
];
const SNACK_CAL_ALL     = { ...Object.fromEntries(SNACK_OPTIONS.map(s => [s.name, s.cal])),     '1 Oreo': 53 };
const SNACK_PROTEIN_ALL = { ...Object.fromEntries(SNACK_OPTIONS.map(s => [s.name, s.protein])), '1 Oreo': 0  };

// ── Pure functions (mirror index.html) ────────────────────────────────────
const getTDEE    = dow => LIFT_DAYS.has(dow) ? 2900 : dow === 2 ? 2500 : 2750;
const fmtNet     = net => (net > 0 ? '+' : '') + net;
const padDate    = s => { if (!s) return s; const [y,m,d] = s.split('-').map(Number); return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`; };
const avgProtein = ps => ps.length ? Math.round(ps.reduce((a,b)=>a+b,0)/ps.length) : null;

function progressBar(value, max, colorClass) {
    const pct = Math.min(100, Math.round(value / max * 100));
    return `<div class="w-full bg-slate-100 rounded-full h-2"><div class="${colorClass} h-2 rounded-full transition-all" style="width:${pct}%"></div></div>`;
}

// calcDayTotals with injected state (mirrors the closure in index.html)
function calcDayTotals(dateStr, currentMealLogs = [], currentSnackLogs = [], currentExtraCals = []) {
    let calsIn = 0, proteinIn = 0;
    currentMealLogs.filter(ml => ml.date === dateStr).forEach(ml => {
        const isShake = ml.meal === 'After-dinner shake';
        const choice  = isShake ? (ml.choice ?? (ml.followed ? 'shake' : 'skip')) : null;
        calsIn    += isShake ? (DRINK_CALS[choice]    ?? 0) : (ml.followed ? (MEAL_CALS[ml.meal]     ?? 0) : (ml.cal ?? MEAL_CALS[ml.meal] ?? 0));
        proteinIn += isShake ? (DRINK_PROTEINS[choice] ?? 0) : (ml.followed ? (MEAL_PROTEINS[ml.meal] ?? 0) : (ml.protein ?? 0));
    });
    currentSnackLogs.filter(sl => sl.date === dateStr).forEach(sl => {
        calsIn    += SNACK_CAL_ALL[sl.food]     ?? 0;
        proteinIn += SNACK_PROTEIN_ALL[sl.food] ?? 0;
    });
    currentExtraCals.filter(e => e.date === dateStr).forEach(e => { calsIn += e.calories || 0; });
    return { calsIn, proteinIn };
}

// Calendar dot threshold (mirrors renderCalendar)
const meetsProteinTarget = proteinIn => proteinIn >= 160;

// Weekly summary helpers (mirror renderWeeklySummary)
const fmtWeeklyNet = net => net == null ? '—' : (net > 0 ? '+' : '') + net + ' cal';
const avgDeficit   = (nets) => nets.length ? Math.round(nets.reduce((a,b)=>a+b,0)/nets.length) : null;

const D = '2026-12-2'; // test date string

// ── getTDEE ───────────────────────────────────────────────────────────────
describe('getTDEE', () => {
    test('lift days (Sun/Mon/Wed/Fri) return 2900', () => {
        assert.equal(getTDEE(0), 2900); // Sunday
        assert.equal(getTDEE(1), 2900); // Monday
        assert.equal(getTDEE(3), 2900); // Wednesday
        assert.equal(getTDEE(5), 2900); // Friday
    });

    test('rest day (Tue) returns 2500', () => {
        assert.equal(getTDEE(2), 2500);
    });

    test('cardio days (Thu/Sat) return 2750', () => {
        assert.equal(getTDEE(4), 2750);
        assert.equal(getTDEE(6), 2750);
    });
});

// ── fmtNet ────────────────────────────────────────────────────────────────
describe('fmtNet', () => {
    test('negative: no plus sign', () => {
        assert.equal(fmtNet(-500), '-500');
        assert.equal(fmtNet(-1),   '-1');
    });

    test('zero: no plus sign', () => {
        assert.equal(fmtNet(0), '0');
    });

    test('positive: prefixed with +', () => {
        assert.equal(fmtNet(1),   '+1');
        assert.equal(fmtNet(300), '+300');
    });
});

// ── progressBar ───────────────────────────────────────────────────────────
describe('progressBar', () => {
    test('renders correct percentage', () => {
        const html = progressBar(75, 100, 'bg-emerald-400');
        assert.ok(html.includes('width:75%'));
        assert.ok(html.includes('bg-emerald-400'));
    });

    test('caps at 100% when over max', () => {
        assert.ok(progressBar(200, 100, 'bg-rose-400').includes('width:100%'));
    });

    test('zero shows 0%', () => {
        assert.ok(progressBar(0, 100, 'bg-emerald-400').includes('width:0%'));
    });

    test('rounds to nearest integer', () => {
        // 1/3 = 33.33... → rounds to 33
        assert.ok(progressBar(1, 3, 'bg-amber-400').includes('width:33%'));
    });
});

// ── calcDayTotals ─────────────────────────────────────────────────────────
describe('calcDayTotals — empty day', () => {
    test('returns zeros when no logs', () => {
        const { calsIn, proteinIn } = calcDayTotals(D);
        assert.equal(calsIn, 0);
        assert.equal(proteinIn, 0);
    });

    test('ignores logs from other dates', () => {
        const meals = [{ date: '2026-12-1', meal: 'Breakfast', followed: true }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 0);
        assert.equal(proteinIn, 0);
    });
});

describe('calcDayTotals — on-plan meals', () => {
    test('breakfast adds 680 cal and 45g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [{ date: D, meal: 'Breakfast', followed: true }]);
        assert.equal(calsIn, 680);
        assert.equal(proteinIn, 45);
    });

    test('lunch adds 550 cal and 50g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [{ date: D, meal: 'Lunch', followed: true }]);
        assert.equal(calsIn, 550);
        assert.equal(proteinIn, 50);
    });

    test('dinner adds 525 cal and 42g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [{ date: D, meal: 'Dinner', followed: true }]);
        assert.equal(calsIn, 525);
        assert.equal(proteinIn, 42);
    });
});

describe('calcDayTotals — off-plan meals', () => {
    test('uses the saved cal field, counts 0 protein when protein field absent', () => {
        const meals = [{ date: D, meal: 'Lunch', followed: false, cal: 1200 }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 1200);
        assert.equal(proteinIn, 0);
    });

    test('falls back to plan cal when cal field is missing', () => {
        const meals = [{ date: D, meal: 'Dinner', followed: false }];
        const { calsIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 525);
    });

    test('reads protein field when present on off-plan meal', () => {
        const meals = [{ date: D, meal: 'Dinner', followed: false, cal: 900, protein: 75 }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 900);
        assert.equal(proteinIn, 75);
    });

    test('accumulates protein across multiple off-plan meals', () => {
        const meals = [
            { date: D, meal: 'Breakfast', followed: false, cal: 470, protein: 22 },
            { date: D, meal: 'Dinner',    followed: false, cal: 900, protein: 75 },
        ];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 1370);
        assert.equal(proteinIn, 97);
    });

    test('protein field of 0 on off-plan meal counts as 0', () => {
        const meals = [{ date: D, meal: 'Lunch', followed: false, cal: 600, protein: 0 }];
        const { proteinIn } = calcDayTotals(D, meals);
        assert.equal(proteinIn, 0);
    });
});

describe('calcDayTotals — optimal drink', () => {
    test('protein shake: 300 cal, 36g protein', () => {
        const meals = [{ date: D, meal: 'After-dinner shake', choice: 'shake', followed: true }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 300);
        assert.equal(proteinIn, 36);
    });

    test('vanilla latte: 107 cal, 8g protein', () => {
        const meals = [{ date: D, meal: 'After-dinner shake', choice: 'latte', followed: false }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 107);
        assert.equal(proteinIn, 8);
    });

    test('skipped: 0 cal, 0 protein', () => {
        const meals = [{ date: D, meal: 'After-dinner shake', choice: 'skip', followed: false }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 0);
        assert.equal(proteinIn, 0);
    });

    test('followed=true with no choice defaults to shake', () => {
        const meals = [{ date: D, meal: 'After-dinner shake', followed: true }];
        const { calsIn, proteinIn } = calcDayTotals(D, meals);
        assert.equal(calsIn, 300);
        assert.equal(proteinIn, 36);
    });
});

describe('calcDayTotals — snacks', () => {
    test('greek yogurt: 110 cal, 11g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [], [{ date: D, food: 'Greek Yogurt', slot: 1 }]);
        assert.equal(calsIn, 110);
        assert.equal(proteinIn, 11);
    });

    test('cheese stick: 80 cal, 7g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [], [{ date: D, food: 'Cheese Stick', slot: 1 }]);
        assert.equal(calsIn, 80);
        assert.equal(proteinIn, 7);
    });

    test('carrots: 25 cal, 1g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [], [{ date: D, food: 'Carrots', slot: 1 }]);
        assert.equal(calsIn, 25);
        assert.equal(proteinIn, 1);
    });

    test('10 almonds: 70 cal, 3g protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [], [{ date: D, food: '10 Almonds', slot: 1 }]);
        assert.equal(calsIn, 70);
        assert.equal(proteinIn, 3);
    });

    test('historical "1 Oreo": 53 cal, 0 protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [], [{ date: D, food: '1 Oreo', slot: 1 }]);
        assert.equal(calsIn, 53);
        assert.equal(proteinIn, 0);
    });

    test('two snacks accumulate', () => {
        const snacks = [
            { date: D, food: 'Greek Yogurt', slot: 1 },
            { date: D, food: 'Cheese Stick', slot: 2 },
        ];
        const { calsIn, proteinIn } = calcDayTotals(D, [], snacks);
        assert.equal(calsIn, 190);
        assert.equal(proteinIn, 18);
    });
});

describe('calcDayTotals — extra calories', () => {
    test('adds to cal total, not protein', () => {
        const { calsIn, proteinIn } = calcDayTotals(D, [], [], [{ date: D, calories: 400, note: 'Birthday cake' }]);
        assert.equal(calsIn, 400);
        assert.equal(proteinIn, 0);
    });

    test('multiple extras accumulate', () => {
        const extras = [
            { date: D, calories: 200, note: 'chips' },
            { date: D, calories: 150, note: 'soda' },
        ];
        const { calsIn } = calcDayTotals(D, [], [], extras);
        assert.equal(calsIn, 350);
    });
});

describe('calcDayTotals — full on-plan day', () => {
    const meals = [
        { date: D, meal: 'Breakfast',          followed: true },
        { date: D, meal: 'Lunch',              followed: true },
        { date: D, meal: 'Dinner',             followed: true },
        { date: D, meal: 'After-dinner shake', choice: 'shake', followed: true },
    ];
    const snacks = [
        { date: D, food: 'Greek Yogurt', slot: 1 },
        { date: D, food: 'Carrots',      slot: 2 },
    ];

    test('total calories = 2190', () => {
        const { calsIn } = calcDayTotals(D, meals, snacks);
        assert.equal(calsIn, 680 + 550 + 525 + 300 + 110 + 25); // 2190
    });

    test('total protein = 185g', () => {
        const { proteinIn } = calcDayTotals(D, meals, snacks);
        assert.equal(proteinIn, 45 + 50 + 42 + 36 + 11 + 1); // 185
    });

    test('lift day deficit: 2190 - 2900 = -710', () => {
        const { calsIn } = calcDayTotals(D, meals, snacks);
        assert.equal(getTDEE(3), 2900); // Wednesday = lift
        assert.equal(calsIn - getTDEE(3), -710);
    });

    test('protein target met (≥160g)', () => {
        const { proteinIn } = calcDayTotals(D, meals, snacks);
        assert.ok(proteinIn >= 160);
    });
});

// ── Calendar protein dot threshold ────────────────────────────────────────
describe('calendar protein dot', () => {
    test('green dot at exactly 160g', () => {
        assert.ok(meetsProteinTarget(160));
    });

    test('red X at 159g (1g below target)', () => {
        assert.ok(!meetsProteinTarget(159));
    });

    test('green dot above target', () => {
        assert.ok(meetsProteinTarget(185));
    });

    test('red X at 0g', () => {
        assert.ok(!meetsProteinTarget(0));
    });

    test('full on-plan day earns green dot', () => {
        const meals = [
            { date: D, meal: 'Breakfast',          followed: true },
            { date: D, meal: 'Lunch',              followed: true },
            { date: D, meal: 'Dinner',             followed: true },
            { date: D, meal: 'After-dinner shake', choice: 'shake', followed: true },
        ];
        const { proteinIn } = calcDayTotals(D, meals);
        assert.ok(meetsProteinTarget(proteinIn)); // 45+50+42+36 = 173
    });

    test('meals only without shake falls short of target', () => {
        const meals = [
            { date: D, meal: 'Breakfast', followed: true },
            { date: D, meal: 'Lunch',     followed: true },
            { date: D, meal: 'Dinner',    followed: true },
        ];
        const { proteinIn } = calcDayTotals(D, meals);
        assert.ok(!meetsProteinTarget(proteinIn)); // 45+50+42 = 137
    });
});

// ── Weekly summary helpers ────────────────────────────────────────────────
describe('fmtWeeklyNet', () => {
    test('null returns em dash', () => {
        assert.equal(fmtWeeklyNet(null), '—');
    });

    test('deficit formatted with cal suffix', () => {
        assert.equal(fmtWeeklyNet(-500), '-500 cal');
    });

    test('surplus prefixed with +', () => {
        assert.equal(fmtWeeklyNet(300), '+300 cal');
    });

    test('zero shows no sign', () => {
        assert.equal(fmtWeeklyNet(0), '0 cal');
    });
});

describe('avgDeficit', () => {
    test('empty array returns null', () => {
        assert.equal(avgDeficit([]), null);
    });

    test('single day returns that value', () => {
        assert.equal(avgDeficit([-600]), -600);
    });

    test('averages multiple days', () => {
        assert.equal(avgDeficit([-400, -600, -800]), -600);
    });

    test('rounds to nearest integer', () => {
        assert.equal(avgDeficit([-100, -200]), -150); // exact
        assert.equal(avgDeficit([-100, -300]), -200); // exact
        assert.equal(avgDeficit([-101, -200]), -150); // -150.5 rounds toward +∞ in JS
    });

    test('surplus days included in average', () => {
        assert.equal(avgDeficit([-600, 200]), -200);
    });
});

describe('padDate', () => {
    test('already padded date passes through unchanged', () => {
        assert.equal(padDate('2026-12-02'), '2026-12-02');
    });

    test('pads single-digit month and day', () => {
        assert.equal(padDate('2026-1-5'), '2026-01-05');
    });

    test('pads only day when month is two digits', () => {
        assert.equal(padDate('2026-12-2'), '2026-12-02');
    });

    test('null/undefined passthrough', () => {
        assert.equal(padDate(null), null);
        assert.equal(padDate(undefined), undefined);
    });
});

describe('avgProtein', () => {
    test('empty array returns null', () => {
        assert.equal(avgProtein([]), null);
    });

    test('single value returns that value', () => {
        assert.equal(avgProtein([160]), 160);
    });

    test('averages multiple values', () => {
        assert.equal(avgProtein([140, 160, 180]), 160);
    });

    test('rounds to nearest integer', () => {
        assert.equal(avgProtein([100, 101]), 101);
    });
});

describe('validateWrite', () => {
    const WRITE_SCHEMA = {
        meal_logs:  { meal: 'string', date: 'string', followed: 'boolean', userId: 'string', cal: 'number', protein: 'number' },
        sleep_logs: { hours: 'number', date: 'string', userId: 'string' },
    };
    function validateWrite(colName, data) {
        const schema = WRITE_SCHEMA[colName];
        if (!schema) return;
        for (const [field, type] of Object.entries(schema)) {
            if (data[field] == null) throw new Error(`${colName}: missing '${field}'`);
            if (typeof data[field] !== type) throw new Error(`${colName}: '${field}' must be ${type}`);
            if (type === 'number' && !isFinite(data[field])) throw new Error(`${colName}: '${field}' is not finite`);
        }
    }

    test('passes valid meal_log', () => {
        assert.doesNotThrow(() => validateWrite('meal_logs', { meal: 'Lunch', date: '2026-12-04', followed: true, userId: 'u1', cal: 925, protein: 95 }));
    });
    test('throws on missing field', () => {
        assert.throws(() => validateWrite('meal_logs', { meal: 'Lunch', date: '2026-12-04', followed: true, userId: 'u1', cal: 925 }), /missing 'protein'/);
    });
    test('throws on wrong type', () => {
        assert.throws(() => validateWrite('meal_logs', { meal: 'Lunch', date: '2026-12-04', followed: true, userId: 'u1', cal: '925', protein: 95 }), /must be number/);
    });
    test('throws on NaN', () => {
        assert.throws(() => validateWrite('sleep_logs', { hours: NaN, date: '2026-12-04', userId: 'u1' }), /not finite/);
    });
    test('passes unknown collection (no schema)', () => {
        assert.doesNotThrow(() => validateWrite('unknown_col', { anything: true }));
    });
});

describe('padDate edge cases', () => {
    const padDate = s => { if (!s) return s; const [y,m,d] = s.split('-').map(Number); return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`; };
    test('handles year boundary Dec 31', () => assert.strictEqual(padDate('2026-12-31'), '2026-12-31'));
    test('handles Jan 1', () => assert.strictEqual(padDate('2027-1-1'), '2027-01-01'));
    test('handles double-digit month and day', () => assert.strictEqual(padDate('2026-11-15'), '2026-11-15'));
});
