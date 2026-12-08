/**
 * E2E tests with data: the app runs against an in-memory Firestore (tests/fixtures), so logging,
 * meal options and the one-time history conversion are exercised end to end.
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { baseTdee, exerciseBurn } from '../js/logic.js';

const UID = 'aldo_awt_owner';
const fixture = name => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

async function openApp(page, seed = {}) {
    await page.clock.setFixedTime(new Date(2026, 11, 5, 13, 0));
    await page.addInitScript(s => { window.__FAKE_DB__ = s; }, seed);
    for (const m of ['app', 'auth', 'firestore']) {
        await page.route(new RegExp(`firebase-${m}\\.js`), r => r.fulfill({ path: fixture(`firebase-${m}.js`), contentType: 'text/javascript' }));
    }
    page.on('dialog', d => d.accept());
    await page.goto('/');
}
const docs = (page, col) => page.evaluate(c => Object.fromEntries([...(window.__fakeDb[c] ?? new Map())].map(([id, d]) => [id, JSON.parse(JSON.stringify(d))])), col);
const converted = page => expect.poll(async () => Object.keys(await docs(page, 'meal_options')).some(id => id.endsWith('_migration_v2'))).toBe(true);
const card = (page, title) => page.locator('#upnext-list > div', { has: page.locator('p', { hasText: new RegExp(`^${title}$`) }) });

const HISTORY = {
    meal_logs: {
        m1: { meal: 'Lunch', followed: true, variant: 'chicken', date: '2026-12-02', userId: UID, timestamp: '2026-12-02T12:30:00' },
        m2: { meal: 'Breakfast', followed: true, date: '2026-12-02', userId: UID, timestamp: '2026-12-02T08:00:00' },
        m3: { meal: 'Dinner', followed: false, notes: 'Pizza', cal: 1200, protein: 40, date: '2026-12-02', userId: UID, timestamp: '2026-12-02T19:00:00' },
    },
    snack_logs: { s1: { slot: 1, food: 'Greek Yogurt', date: '2026-12-02', userId: UID, timestamp: '2026-12-02T15:00:00' } },
    extra_cal_logs: { e1: { calories: 250, note: 'Chips', date: '2026-12-02', userId: UID, timestamp: '2026-12-02T21:00:00' } },
};
const DEC_2_CALORIES = 680 + 790 + 1200 + 110 + 250;

async function openDec2(page) {
    await page.locator('#tab-btn-progress').click();
    await page.locator('button[aria-label="Previous month"]').waitFor();
    await page.evaluate(() => window.showDayDetails(2026, 11, 2));
    return page.locator('#dayModalBody');
}

test('old history is converted once into meal options and eat logs', async ({ page }) => {
    await openApp(page, HISTORY);
    await converted(page);
    const eats = Object.values(await docs(page, 'eat_logs'));
    expect(eats).toHaveLength(5);
    for (const e of eats) expect(Object.keys(e).sort()).toEqual(['date', 'optionId', 'slot', 'timestamp', 'userId']);
    expect(eats.map(e => e.slot).sort()).toEqual(['Breakfast', 'Dinner', 'Extra', 'Lunch', 'Snack']);
    expect(Object.keys(await docs(page, 'meal_logs'))).toHaveLength(3);          // old data left as a backup
    await expect(await openDec2(page)).toContainText(`Consumed ${DEC_2_CALORIES}`);
});

test('history is not converted again once the marker exists', async ({ page }) => {
    await openApp(page, { ...HISTORY, meal_options: { [`${UID}_migration_v2`]: { kind: 'migration', userId: UID } } });
    await page.waitForTimeout(500);
    expect(Object.keys(await docs(page, 'eat_logs'))).toHaveLength(0);
});

test('Plan tab lists options by meal with the daily range', async ({ page }) => {
    await openApp(page);
    await converted(page);
    await page.locator('#tab-btn-plan').click();
    const plan = page.locator('#plan-meals');
    for (const g of ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Archived']) await expect(plan.getByText(g, { exact: true })).toBeVisible();
    await expect(plan.getByText('3 options · 715–795 cal')).toBeVisible();
    await expect(plan.getByText('1,645–2,390 cal')).toBeVisible();
    await expect(plan.getByText('142–199g protein')).toBeVisible();
    await expect(plan.getByText('28–48g fiber')).toBeVisible();
    await expect(page.locator('#goal-cal-range')).toHaveText('1,645–2,390');
    await expect(page.locator('#tab-plan').getByText('Daily Drink')).toHaveCount(0);
});

test('logging stores only the option, slot and time', async ({ page }) => {
    await openApp(page);
    await converted(page);
    await card(page, 'Lunch').getByRole('button', { name: '✓ Chicken salad' }).click();
    await expect(page.locator('#completed-list')).toContainText('Chicken salad · 715 cal');
    const [log] = Object.values(await docs(page, 'eat_logs'));
    expect(log).toMatchObject({ slot: 'Lunch', date: '2026-12-05', userId: UID });
    expect(Object.keys(log).sort()).toEqual(['date', 'optionId', 'slot', 'timestamp', 'userId']);
    await expect(page.locator('#today-stats')).toContainText('715');
});

test('a new option is entered once and offered at every meal by default', async ({ page }) => {
    await openApp(page);
    await converted(page);
    await card(page, 'Breakfast').getByRole('button', { name: '+ New' }).click();
    await page.fill('#of_name', 'Veggie sandwich');
    await page.fill('#of_cal', '450');
    await page.fill('#of_protein', '20');
    await page.fill('#of_fiber', '8');
    await page.getByRole('button', { name: 'Save & log' }).click();
    await expect(page.locator('#completed-list')).toContainText('Veggie sandwich · 450 cal');
    const opt = Object.values(await docs(page, 'meal_options')).find(o => o.name === 'Veggie sandwich');
    expect(opt).toMatchObject({ cal: 450, protein: 20, fiber: 8, onPlan: true, meals: [], archived: false });
    await expect(card(page, 'Dinner').getByRole('button', { name: '✓ Veggie sandwich' })).toBeVisible();
});

test('off plan from a meal card creates an off-plan option', async ({ page }) => {
    await openApp(page);
    await converted(page);
    await card(page, 'Lunch').getByRole('button', { name: '✗ Off plan' }).click();
    await expect(page.locator('#of_onplan')).not.toBeChecked();
    await page.fill('#of_name', 'Burrito');
    await page.fill('#of_cal', '900');
    await page.getByRole('button', { name: 'Save & log' }).click();
    await expect(page.locator('#completed-list')).toContainText('Burrito · 900 cal');
    const opt = Object.values(await docs(page, 'meal_options')).find(o => o.name === 'Burrito');
    expect(opt.onPlan).toBe(false);
});

test('editing an option updates past days', async ({ page }) => {
    await openApp(page, HISTORY);
    await converted(page);
    await page.locator('#tab-btn-plan').click();
    await page.locator(`#plan-meals button[onclick="togglePlan('g-Breakfast')"]`).click();
    const row = page.locator('#plan-detail-g-Breakfast > div', { hasText: 'Eggs + salmon' });
    await row.getByRole('button', { name: 'Edit' }).click();
    await page.fill('#of_cal', '700');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(row).toContainText('700 cal');
    await expect(await openDec2(page)).toContainText(`Consumed ${DEC_2_CALORIES + 20}`);
});

test('archiving hides an option from Today; only unused options can be deleted', async ({ page }) => {
    await openApp(page);
    await converted(page);
    await card(page, 'Snack 1').getByRole('button', { name: '✓ Greek yogurt' }).click();
    await page.locator('#tab-btn-plan').click();
    await page.locator(`#plan-meals button[onclick="togglePlan('g-Snack')"]`).click();
    const snacks = page.locator('#plan-detail-g-Snack');
    await expect(snacks.locator('> div', { hasText: 'Greek yogurt' }).getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await expect(snacks.locator('> div', { hasText: '1 Oreo' }).getByRole('button', { name: 'Delete' })).toHaveCount(1);
    await snacks.locator('> div', { hasText: '1 Oreo' }).getByRole('button', { name: 'Archive' }).click();
    await page.locator('#tab-btn-today').click();
    await expect(card(page, 'Snack 2').getByRole('button', { name: /Oreo/ })).toHaveCount(0);
    await page.locator('#tab-btn-plan').click();
    await page.locator(`#plan-meals button[onclick="togglePlan('archived')"]`).click();
    await expect(page.locator('#plan-detail-archived')).toContainText('1 Oreo');
});

test('Something else shows no suggestions; repeat entries reuse the same option', async ({ page }) => {
    await openApp(page, HISTORY);                       // history has an unplanned "Chips" (250 cal)
    await converted(page);
    const extra = card(page, 'Something else');
    await expect(extra.getByRole('button')).toHaveText(['+ Log something']);
    await extra.getByRole('button', { name: '+ Log something' }).click();
    await expect(page.locator('#of_onplan')).not.toBeChecked();
    await expect(page.locator('#of_meal_Extra')).toBeChecked();
    await page.fill('#of_name', 'chips');
    await page.fill('#of_cal', '250');
    await page.getByRole('button', { name: 'Save & log' }).click();
    await expect(page.locator('#completed-list')).toContainText('Chips · 250 cal');
    expect(Object.values(await docs(page, 'meal_options')).filter(o => o.name?.toLowerCase() === 'chips')).toHaveLength(1);

    await extra.getByRole('button', { name: '+ Log something' }).click();
    await page.fill('#of_name', 'Cookie');
    await page.fill('#of_cal', '200');
    await page.getByRole('button', { name: 'Save & log' }).click();
    await expect(page.locator('#completed-list')).toContainText('Cookie · 200 cal');
    expect(Object.values(await docs(page, 'meal_options')).find(o => o.name === 'Cookie').meals).toEqual(['Extra']);
    await expect(card(page, 'Breakfast').getByRole('button', { name: /Cookie/ })).toHaveCount(0);
});

test('off-plan meals are not suggested but can be found by typing and logged again', async ({ page }) => {
    await openApp(page, HISTORY);                        // history has an off-plan "Pizza" dinner (1200 cal)
    await converted(page);
    await expect(card(page, 'Dinner').getByRole('button', { name: /Pizza/ })).toHaveCount(0);
    await card(page, 'Dinner').getByRole('button', { name: '✗ Off plan' }).click();
    await page.locator('#of_name').pressSequentially('piz');
    const suggestion = page.locator('#of_suggest button', { hasText: 'Pizza' });
    await expect(suggestion).toContainText('1200 cal · 40g protein');
    await expect(suggestion).toContainText('last Dec 2');
    await suggestion.click();
    await expect(page.locator('#completed-list')).toContainText('Dinner');
    await expect(page.locator('#completed-list')).toContainText('Pizza · 1200 cal');
    expect(Object.values(await docs(page, 'meal_options')).filter(o => o.name?.startsWith('Pizza'))).toHaveLength(1);

    await page.locator('#tab-btn-plan').click();
    await expect(page.locator('#plan-meals').getByText('Off plan · not suggested')).toBeVisible();
});

test('same name with different macros is saved alongside the old one', async ({ page }) => {
    await openApp(page, HISTORY);
    await converted(page);
    await card(page, 'Lunch').getByRole('button', { name: '✗ Off plan' }).click();
    await page.fill('#of_name', 'Pizza');
    await page.fill('#of_cal', '900');
    await page.getByRole('button', { name: 'Save & log' }).click();
    await expect(page.locator('#completed-list')).toContainText('Pizza (900 cal) · 900 cal');
    expect(Object.values(await docs(page, 'meal_options')).filter(o => o.name?.startsWith('Pizza')).map(o => o.cal).sort()).toEqual([1200, 900]);
});

test('food can be added to a past day from the day details', async ({ page }) => {
    await openApp(page, HISTORY);
    await converted(page);
    const modal = await openDec2(page);
    await modal.getByRole('button', { name: '+ Add food' }).click();
    await modal.getByRole('button', { name: 'Dinner', exact: true }).click();
    await modal.getByRole('button', { name: '+ New' }).click();
    await expect(modal).toContainText('New option · Dinner · Dec 2');
    await page.fill('#of_name', 'Oikos Triple Zero yogurt');
    await page.fill('#of_cal', '90');
    await page.fill('#of_protein', '15');
    await page.fill('#of_fiber', '0');
    await page.getByRole('button', { name: 'Save & log' }).click();
    await expect(modal).toContainText(`Consumed ${DEC_2_CALORIES + 90}`);
    const log = Object.values(await docs(page, 'eat_logs')).find(l => l.date === '2026-12-02' && l.slot === 'Dinner' && !l.optionId.includes('pizza'));
    expect(log).toBeTruthy();
    // today is untouched
    expect(Object.values(await docs(page, 'eat_logs')).filter(l => l.date === '2026-12-05')).toHaveLength(0);

    // and an existing option can be added with one tap
    await modal.getByRole('button', { name: '+ Add food' }).click();
    await modal.getByRole('button', { name: 'Snack', exact: true }).click();
    await modal.getByRole('button', { name: '✓ Apple' }).click();
    await expect(modal).toContainText(`Consumed ${DEC_2_CALORIES + 90 + 95}`);
});

// ── Workouts ──
const WORKOUT_HISTORY = {
    workout_checks: {
        w1: { type: 'workout_session', workoutType: 'lift_walk', date: '2026-12-03', userId: UID, timestamp: '2026-12-03T18:00:00',
              exercises: [{ id: 'squats', name: 'Squats', sets: 3, reps: 12, weight: 55 }, { id: 'dumbbellRow', name: 'Dumbbell Row', sets: 3, reps: 12 }, { id: 'walk', name: 'Walk', dist: 2 }] },
        w2: { type: 'workout_session', workoutType: 'rest', date: '2026-12-04', userId: UID, timestamp: '2026-12-04T18:00:00' },
    },
};
const workoutsConverted = page => expect.poll(async () => Object.keys(await docs(page, 'workout_options')).some(id => id.endsWith('_workouts_migration_v1'))).toBe(true);

test('Plan tab shows workouts with their burn and the lift exercises', async ({ page }) => {
    await openApp(page);
    await workoutsConverted(page);
    await page.locator('#tab-btn-plan').click();
    const w = page.locator('#plan-workouts');
    // resting 2,472 at 230 lb + each exercise at its starting numbers
    await expect(w.getByText('~2,786 cal burned')).toBeVisible();   // Lift + Walk
    await expect(w.getByText('~2,777 cal burned')).toBeVisible();   // Cardio (2-mile jog)
    await expect(w.getByText('~2,472 cal burned')).toBeVisible();   // Rest
    for (const n of ['Squats', 'Pushups', 'Planks', 'Dumbbell row', 'Overhead press', 'Walk']) await expect(w.getByText(n, { exact: false }).first()).toBeVisible();
    await expect(w).toContainText('Dumbbell row · 3×12 · no weight yet');
    await expect(w).toContainText('Squats · 3×12 @ 50 lb');
});

test('old workout days convert; the lift form prefills from the last session', async ({ page }) => {
    await openApp(page, WORKOUT_HISTORY);
    await workoutsConverted(page);
    expect(Object.keys(await docs(page, 'workout_entries'))).toHaveLength(2);
    expect(Object.keys(await docs(page, 'exercise_logs'))).toHaveLength(3);
    await page.getByRole('button', { name: 'Lift + Walk' }).click();
    const squats = page.locator('[id$="_ex_squats_weight"]');
    await expect(squats).toHaveValue('55');
    await expect(page.locator('#upnext-list')).toContainText('last: 3×12 @ 55 lb · Dec 3');
    await expect(page.locator('[id$="_ex_dumbbell-row_weight"]')).toHaveValue('');
});

test('logging a lift stores each exercise; editing overwrites today and keeps older sessions', async ({ page }) => {
    await openApp(page, WORKOUT_HISTORY);
    await workoutsConverted(page);
    await page.getByRole('button', { name: 'Lift + Walk' }).click();
    await page.fill('[id$="_ex_squats_weight"]', '60');
    await page.fill('[id$="_ex_dumbbell-row_weight"]', '25');
    await page.fill('[id$="_ex_overhead-press_weight"]', '20');
    await page.getByRole('button', { name: 'Log Workout' }).click();
    await expect(page.locator('#completed-list')).toContainText('Lift + Walk · 6 exercises');
    await card(page, 'Lunch').getByRole('button', { name: '✓ Chicken salad' }).click();
    const ex = (kind, intensity, v) => exerciseBurn({ kind, intensity }, v, 230);
    const burned = ex('weight', 'moderate', { sets: 3, reps: 12, weight: 60 }) + ex('reps', 'light', { sets: 3, reps: 10 }) + ex('time', 'light', { sets: 3, dur: 1 })
        + ex('weight', 'moderate', { sets: 3, reps: 12, weight: 25 }) + ex('weight', 'moderate', { sets: 3, reps: 12, weight: 20 }) + ex('distance', 'walk', { dist: 2 });
    await expect(page.locator('#today-stats')).toContainText(`/ ${baseTdee(230) + burned}`);
    await expect(page.locator('#completed-list')).toContainText(`~${burned} cal`);

    const todays = async () => Object.values(await docs(page, 'exercise_logs')).filter(l => l.date === '2026-12-05');
    expect((await todays()).find(l => l.exerciseId.endsWith('_ex_dumbbell-row'))).toMatchObject({ sets: 3, reps: 12, weight: 25 });

    await page.locator('#completed-list').getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('[id$="_ex_squats_weight"]')).toHaveValue('60');
    await page.fill('[id$="_ex_squats_weight"]', '65');
    await page.fill('[id$="_ex_planks_dur"]', '');
    await page.fill('[id$="_ex_planks_sets"]', '');
    await page.getByRole('button', { name: 'Log Workout' }).click();
    await expect(page.locator('#completed-list')).toContainText('Lift + Walk · 5 exercises');
    const squats = Object.values(await docs(page, 'exercise_logs')).filter(l => l.exerciseId.endsWith('_ex_squats')).map(l => [l.date, l.weight]).sort();
    expect(squats).toEqual([['2026-12-03', 55], ['2026-12-05', 65]]);

    await page.locator('#tab-btn-plan').click();
    await page.locator(`#plan-workouts button[onclick$="_ex_squats')"]`, { hasText: 'History (2)' }).click();
    await expect(page.locator('#plan-workouts')).toContainText('Dec 5 · 3×12 @ 65 lb');
    await expect(page.locator('#plan-workouts')).toContainText('Dec 3 · 3×12 @ 55 lb');
});

test('cardio logs the jog distance and its burn; undo removes it', async ({ page }) => {
    await openApp(page);
    await workoutsConverted(page);
    await page.getByRole('button', { name: 'Cardio' }).click();
    await page.fill('[id$="_ex_jog_dist"]', '3');
    await page.getByRole('button', { name: 'Log Workout' }).click();
    const jog3 = exerciseBurn({ kind: 'distance', intensity: 'jog' }, { dist: 3 }, 230);
    await expect(page.locator('#completed-list')).toContainText(`Cardio · 1 exercise · ~${jog3} cal`);
    expect(Object.values(await docs(page, 'workout_entries'))).toHaveLength(1);
    await page.locator('#completed-list > div', { hasText: 'Workout' }).getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.evaluate(() => window.undoWorkout('2026-12-05'));
    await expect.poll(async () => Object.keys(await docs(page, 'workout_entries')).length).toBe(0);
    await expect.poll(async () => Object.keys(await docs(page, 'exercise_logs')).length).toBe(0);
});

test('a rest day burns the resting amount, which follows your latest weigh-in', async ({ page }) => {
    await openApp(page, { weight_logs: { w: { weight: 220, date: '2026-12-04', userId: UID, timestamp: '2026-12-04T07:00:00' } } });
    await workoutsConverted(page);
    await page.getByRole('button', { name: 'Rest' }).click();
    await card(page, 'Lunch').getByRole('button', { name: '✓ Chicken salad' }).click();
    await expect(page.locator('#today-stats')).toContainText(`/ ${baseTdee(220)}`);
});

test('past days show their exercises and can get a workout logged', async ({ page }) => {
    await openApp(page, WORKOUT_HISTORY);
    await workoutsConverted(page);
    await page.locator('#tab-btn-progress').click();
    await page.evaluate(() => window.showDayDetails(2026, 11, 3));
    const modal = page.locator('#dayModalBody');
    await expect(modal).toContainText('Lift + Walk');
    await expect(modal).toContainText('3×12 @ 55 lb');
    await page.evaluate(() => window.showDayDetails(2026, 11, 2));
    await modal.getByRole('button', { name: 'Cardio' }).click();
    await expect(modal).toContainText('Cardio');
    expect(Object.values(await docs(page, 'workout_entries')).map(e => e.date).sort()).toEqual(['2026-12-02', '2026-12-03', '2026-12-04']);
});

test('adding an exercise puts it in the lift form', async ({ page }) => {
    await openApp(page);
    await workoutsConverted(page);
    await page.locator('#tab-btn-plan').click();
    await page.locator(`#plan-workouts button[onclick*="_wopt_lift-walk"]`, { hasText: '+ Add exercise' }).click();
    await page.fill('#wf_name', 'Romanian deadlift');
    await page.selectOption('#wf_kind', 'weight');
    await page.selectOption('#wf_intensity', 'hard');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#plan-workouts')).toContainText('Romanian deadlift');
    await page.locator('#tab-btn-today').click();
    await page.getByRole('button', { name: 'Lift + Walk' }).click();
    await expect(page.locator('[id$="_ex_romanian-deadlift_weight"]')).toBeVisible();
});

test('skipped exercises are not logged and show as skipped when editing', async ({ page }) => {
    await openApp(page, WORKOUT_HISTORY);
    await workoutsConverted(page);
    await page.getByRole('button', { name: 'Lift + Walk' }).click();
    const skip = name => page.locator(`#upnext-list button[onclick$="_ex_${name}')"]`);
    await skip('planks').click();
    await skip('walk').click();
    await expect(page.locator('[id$="_ex_planks_sets"]')).toBeDisabled();
    await expect(skip('planks')).toHaveText('Undo skip');
    await page.getByRole('button', { name: 'Log Workout' }).click();
    await expect(page.locator('#completed-list')).toContainText('Lift + Walk · 4 exercises');
    const today = (await Object.values(await docs(page, 'exercise_logs'))).filter(l => l.date === '2026-12-05').map(l => l.exerciseId.split('_ex_')[1]).sort();
    expect(today).toEqual(['dumbbell-row', 'overhead-press', 'pushups', 'squats']);

    await page.locator('#completed-list').getByRole('button', { name: 'Edit' }).click();
    await expect(skip('walk')).toHaveText('Undo skip');
    await skip('walk').click();
    await expect(page.locator('[id$="_ex_walk_dist"]')).toHaveValue('2');   // last time's distance
    await page.getByRole('button', { name: 'Log Workout' }).click();
    await expect(page.locator('#completed-list')).toContainText('Lift + Walk · 5 exercises');
});

test('workouts converted before burn was calculated get upgraded once', async ({ page }) => {
    const id = k => `${UID}_${k}`;
    await openApp(page, {
        workout_options: {
            [id('wopt_lift-walk')]: { name: 'Lift + Walk', tdee: 2850, lift: true, archived: false, userId: UID },
            [id('wopt_cardio')]:    { name: 'Cardio', tdee: 2750, lift: false, archived: false, userId: UID },
            [id('wopt_rest')]:      { name: 'Rest', tdee: 2470, lift: false, archived: false, userId: UID },
            [id('workouts_migration_v1')]: { kind: 'migration', userId: UID },
        },
        exercises: {
            [id('ex_squats')]: { name: 'Squats', kind: 'weight', order: 0, start: { sets: 3, reps: 12, weight: 50 }, archived: false, userId: UID },
            [id('ex_walk')]:   { name: 'Walk', kind: 'distance', order: 5, start: { dist: 2 }, archived: false, userId: UID },
        },
    });
    await expect.poll(async () => Object.keys(await docs(page, 'workout_options')).includes(id('workouts_migration_v2'))).toBe(true);
    const opts = await docs(page, 'workout_options');
    expect(opts[id('wopt_lift-walk')]).toMatchObject({ name: 'Lift + Walk', burn: 380, exerciseIds: [id('ex_squats'), id('ex_walk')] });
    expect(opts[id('wopt_cardio')]).toMatchObject({ name: 'Cardio', burn: 280, exerciseIds: [id('ex_jog')] });
    const exs = await docs(page, 'exercises');
    expect(exs[id('ex_jog')]).toMatchObject({ name: 'Jog', kind: 'distance', intensity: 'jog' });
    expect(exs[id('ex_squats')]).toMatchObject({ name: 'Squats', intensity: 'moderate' });
    await page.getByRole('button', { name: 'Cardio' }).click();
    await expect(page.locator('[id$="_ex_jog_dist"]')).toHaveValue('2');
});

test('saving weight and sleep shows the confirmation, not an error', async ({ page }) => {
    await openApp(page);
    await converted(page);
    await page.fill('#weightInput', '224.8');
    await page.locator('#weightInput ~ button', { hasText: 'Save' }).click();
    await expect(page.locator('#toast')).toContainText('Weight logged!');
    await expect(page.locator('#toast')).not.toContainText('Error');
    expect(Object.values(await docs(page, 'weight_logs')).map(w => w.weight)).toEqual([224.8]);
    await expect(page.locator('#completed-list')).toContainText('224.8 lbs');

    await page.fill('#sleepInput', '7.5');
    await page.locator('#sleepInput ~ button', { hasText: 'Save' }).click();
    await expect(page.locator('#toast')).toContainText('Sleep logged!');
    await expect(page.locator('#completed-list')).toContainText('7.5 hrs');
});

test('three snacks a day are offered', async ({ page }) => {
    await openApp(page);
    await converted(page);
    for (const n of [1, 2, 3]) {
        await card(page, `Snack ${n}`).getByRole('button', { name: '✓ Apple' }).click();
        await expect(page.locator('#completed-list')).toContainText(`Snack ${n}`);
    }
    await expect(card(page, 'Snack 4')).toHaveCount(0);
});
