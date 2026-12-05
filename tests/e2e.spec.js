/**
 * E2E smoke tests using Playwright.
 * Run with: npx playwright test
 *
 * Firebase network calls are blocked so tests run offline.
 * The app renders its static structure before Firebase responds,
 * so tab navigation and Plan tab content are testable immediately.
 */
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    // Block Firebase to prevent hanging connections
    await page.route(/firestore\.googleapis\.com/, r => r.abort());
    await page.route(/firebase\.googleapis\.com/, r => r.abort());
    await page.route(/identitytoolkit\.googleapis\.com/, r => r.abort());
    await page.goto('/');
});

// ── Page load ─────────────────────────────────────────────────────────────
test('page loads with correct title', async ({ page }) => {
    await expect(page).toHaveTitle('Fitness & Diet Tracker');
});

test('three tabs are visible', async ({ page }) => {
    await expect(page.locator('#tab-btn-today')).toBeVisible();
    await expect(page.locator('#tab-btn-plan')).toBeVisible();
    await expect(page.locator('#tab-btn-progress')).toBeVisible();
});

test('Today tab is active by default', async ({ page }) => {
    await expect(page.locator('#tab-today')).not.toHaveClass(/hidden/);
    await expect(page.locator('#tab-plan')).toHaveClass(/hidden/);
    await expect(page.locator('#tab-progress')).toHaveClass(/hidden/);
});

// ── Tab switching ─────────────────────────────────────────────────────────
test('clicking Plan tab shows plan content', async ({ page }) => {
    await page.locator('#tab-btn-plan').click();
    await expect(page.locator('#tab-plan')).not.toHaveClass(/hidden/);
    await expect(page.locator('#tab-today')).toHaveClass(/hidden/);
    await expect(page.locator('#tab-progress')).toHaveClass(/hidden/);
});

test('clicking Progress tab shows progress content', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    await expect(page.locator('#tab-progress')).not.toHaveClass(/hidden/);
    await expect(page.locator('#tab-today')).toHaveClass(/hidden/);
});

test('can switch between all tabs', async ({ page }) => {
    await page.locator('#tab-btn-plan').click();
    await expect(page.locator('#tab-plan')).not.toHaveClass(/hidden/);

    await page.locator('#tab-btn-progress').click();
    await expect(page.locator('#tab-progress')).not.toHaveClass(/hidden/);

    await page.locator('#tab-btn-today').click();
    await expect(page.locator('#tab-today')).not.toHaveClass(/hidden/);
});

// ── Plan tab — static content ─────────────────────────────────────────────
test('Today tab has no daily drink picker', async ({ page }) => {
    await expect(page.locator('#upnext-list').getByText('Daily Drink')).toHaveCount(0);
});

test('Plan tab shows goals', async ({ page }) => {
    await page.locator('#tab-btn-plan').click();
    const plan = page.locator('#tab-plan');
    await expect(plan.getByText('~1 lb/week')).toBeVisible();
    await expect(plan.getByText('≥160g')).toBeVisible();
    await expect(plan.getByText('≥38g')).toBeVisible();
});

// ── Progress tab — calendar ───────────────────────────────────────────────
test('Progress tab shows calendar with current month', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    const now = new Date();
    const monthYear = now.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    await expect(page.locator('#calendarMonthLabel')).toHaveText(monthYear);
});

test('calendar has day-of-week headers', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    const grid = page.locator('#tab-progress');
    for (const day of ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']) {
        await expect(grid.getByText(day, { exact: true }).first()).toBeVisible();
    }
});

test('calendar shows today button', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    await expect(page.locator('button[aria-label="Go to today"]')).toBeVisible();
});

test('calendar legend shows deficit bands and protein dot', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    const progress = page.locator('#tab-progress');
    await expect(progress.getByText(/−400\+ deficit/)).toBeVisible();
    await expect(progress.getByText(/surplus/)).toBeVisible();
    await expect(progress.getByText(/≥160g protein/)).toBeVisible();
});

test('calendar month navigation works', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();

    const initial = await page.locator('#calendarMonthLabel').textContent();

    // go back a month
    await page.locator('button[aria-label="Previous month"]').click();
    const prev = await page.locator('#calendarMonthLabel').textContent();
    expect(prev).not.toBe(initial);

    // go forward — should return to initial
    await page.locator('button[aria-label="Next month"]').click();
    await expect(page.locator('#calendarMonthLabel')).toHaveText(initial);
});

// ── Today tab — structure ─────────────────────────────────────────────────
test('Today tab shows date header with current day name', async ({ page }) => {
    const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const dayName = days[new Date().getDay()];
    await expect(page.locator('#today-header')).toContainText(dayName);
});

test('Today tab has Up Next section', async ({ page }) => {
    await expect(page.locator('#upnext-section')).toBeVisible();
});

// ── Day detail modal ──────────────────────────────────────────────────────
test('day detail modal is hidden on load', async ({ page }) => {
    await expect(page.locator('#dayModal')).toHaveClass(/hidden/);
});

// ── Today tab — sleep & weight inputs ─────────────────────────────────────
test('sleep input is present in Today tab', async ({ page }) => {
    await expect(page.locator('#sleepInput')).toBeVisible();
});

test('weight input is present in Today tab', async ({ page }) => {
    await expect(page.locator('#weightInput')).toBeVisible();
});

test('sleep input accepts numeric values', async ({ page }) => {
    await page.locator('#sleepInput').fill('7.5');
    await expect(page.locator('#sleepInput')).toHaveValue('7.5');
});

test('weight input accepts numeric values', async ({ page }) => {
    await page.locator('#weightInput').fill('228');
    await expect(page.locator('#weightInput')).toHaveValue('228');
});

test('sleep save button is present', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Save' }).first()).toBeVisible();
});

// ── Progress tab — weekly summary ─────────────────────────────────────────
test('weekly summary container exists in Progress tab', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    await expect(page.locator('#weekly-summary')).toBeAttached();
});

test('monthly summary section exists in Progress tab', async ({ page }) => {
    await page.locator('#tab-btn-progress').click();
    await expect(page.locator('#tab-progress').getByText('Monthly Summary')).toBeVisible();
});

// ── Loading and startup failures ──────────────────────────────────────────
test('shows a loading state while data has not arrived', async ({ page }) => {
    // Firebase is blocked in this file, so data never arrives.
    await expect(page.locator('#upnext-list')).toContainText('Loading meals and workouts…');
    await expect(page.locator('#today-header')).not.toContainText('Loading');
    await page.locator('#tab-btn-plan').click();
    await expect(page.locator('#plan-meals')).toContainText('Loading…');
});

test('a broken file reloads once, then shows the error instead of a blank page', async ({ page }) => {
    test.setTimeout(30000);
    await page.clock.install();
    await page.route(/js\/logic\.js/, r => r.fulfill({ contentType: 'text/javascript', body: 'export const nothingUseful = 1;' }));
    await page.goto('/');
    const reloaded = page.waitForEvent('load');
    await page.clock.runFor(8500);                 // watchdog fires → one automatic reload
    await reloaded;
    await expect(page.locator('#app-error')).toBeHidden();
    await page.clock.runFor(8500);                 // still broken → error shown, no endless reloading
    await expect(page.locator('#app-error')).toBeVisible();
    await expect(page.locator('#app-error-detail')).toContainText(/export|logic/i);
});
