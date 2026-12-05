/**
 * E2E tests with data: the app runs against an in-memory Firestore (tests/fixtures), so logging,
 * meal options and the one-time history conversion are exercised end to end.
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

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
    await expect(plan.getByText('1,620–2,270 cal')).toBeVisible();
    await expect(plan.getByText('142–188g protein')).toBeVisible();
    await expect(plan.getByText('28–44g fiber')).toBeVisible();
    await expect(page.locator('#goal-cal-range')).toHaveText('1,620–2,270');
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
