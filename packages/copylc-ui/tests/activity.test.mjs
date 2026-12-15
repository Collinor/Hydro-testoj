import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { test } from 'node:test';
import { environment, launchBrowser, packageRoot, styles } from './helpers.mjs';

const bundle = buildSync({
    entryPoints: [resolve(packageRoot, 'frontend/activity.ts')], bundle: true, write: false, format: 'iife', globalName: 'ActivityTest',
    alias: { '@hydrooj/ui-default': resolve(packageRoot, 'frontend/api.ts') },
}).outputFiles[0].text;

test('activity chart reflows a full year into months without scrollbars and preserves keyboard focus on resize', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
        await page.setContent(`<html class="copylc-ui" lang="en"><head><style>${styles}</style></head><body>
            ${environment.render('copylc/activity.html', { _: (text) => text })}</body></html>`);
        await page.evaluate(() => {
            const days = [];
            for (const date = new Date('2023-03-01T12:00:00Z'); date <= new Date('2024-02-29T12:00:00Z'); date.setUTCDate(date.getUTCDate() + 1)) {
                days.push({ date: date.toISOString().slice(0, 10), count: 0 });
            }
            days[0].count = 1;
            days.at(-2).count = 2;
            days.at(-1).count = 8;
            window.UiContext = { copylcActivity: { available: true, timeZone: 'Asia/Shanghai', days } };
            window.HydroExports = { i18n: (key, ...values) => `${key}: ${values.join(' · ')}` };
        });
        await page.addScriptTag({ content: bundle });
        await page.evaluate(() => window.ActivityTest.initializeActivity());
        const cells = page.locator('button.copylc-activity__day');
        assert.equal(await cells.count(), 366);
        assert.equal(await cells.last().getAttribute('data-date'), '2024-02-29');
        assert.equal(await cells.last().getAttribute('data-level'), '2');
        assert.equal(await cells.first().getAttribute('data-level'), '0');
        assert.match(await page.locator('[data-copylc-activity-summary]').textContent(), /11 · 3 · 2/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await cells.last().focus();
        assert.equal(await page.locator('[data-copylc-activity-chart]').getAttribute('data-layout'), 'months');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2024-02-28');
        await page.keyboard.press('Home');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2023-03-01');
        await page.keyboard.press('End');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2024-02-29');
        await cells.last().click();
        assert.match(await page.locator('[data-copylc-activity-status]').textContent(), /8/);
        assert.notEqual(await cells.last().evaluate((cell) => getComputedStyle(cell).outlineStyle), 'none');
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForFunction(() => document.querySelector('[data-copylc-activity-chart]').dataset.layout === 'year');
        assert.equal(await cells.count(), 366);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2024-02-29');
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2024-02-28');
        await page.setViewportSize({ width: 320, height: 900 });
        await page.waitForFunction(() => document.querySelector('[data-copylc-activity-chart]').dataset.layout === 'months');
        assert.equal(await cells.count(), 366);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2024-02-28');
        assert.equal(await page.locator('[data-copylc-activity-content]').evaluate((panel) => [...panel.querySelectorAll('*')].every((node) => {
            const style = getComputedStyle(node);
            return !['auto', 'scroll'].includes(style.overflowX) && !['auto', 'scroll'].includes(style.overflowY);
        })), true);
        await page.evaluate(() => {
            document.querySelector('[data-copylc-activity-content]').hidden = true;
            document.querySelector('[data-copylc-activity-fallback]').hidden = false;
            window.UiContext.copylcActivity = { available: false };
            window.ActivityTest.initializeActivity();
        });
        assert.equal(await page.locator('[data-copylc-activity-fallback]').isVisible(), true);
        assert.equal(await page.locator('[data-copylc-activity-content]').isVisible(), false);
    } finally { await browser.close(); }
});

test('activity levels use fixed daily submission ranges regardless of the annual maximum', async () => {
    const browser = await launchBrowser();
    try {
        const counts = [0, 1, 2, 3, 6, 7, 12, 13, 18, 19, 20, 21];
        for (const maximum of [21, 10000]) {
            const page = await browser.newPage();
            await page.setContent(`<html class="copylc-ui" lang="en"><head><style>${styles}</style></head><body>
                ${environment.render('copylc/activity.html', { _: (text) => text })}</body></html>`);
            await page.evaluate((values) => {
                window.UiContext = { copylcActivity: { available: true, timeZone: 'UTC', days: values.map((count, index) => ({
                    date: `2026-10-${String(index + 1).padStart(2, '0')}`, count,
                })) } };
                window.HydroExports = { i18n: (key) => key };
            }, [...counts, maximum]);
            await page.addScriptTag({ content: bundle });
            await page.evaluate(() => window.ActivityTest.initializeActivity());
            assert.deepEqual(await page.locator('button.copylc-activity__day').evaluateAll((cells) => cells.map((cell) =>
                Number(cell.dataset.level))), [0, 0, 0, 1, 1, 2, 2, 3, 3, 3, 4, 4, 4]);
            await page.close();
        }
    } finally { await browser.close(); }
});

test('daily dialog loads unique linked problems, paginates, retries, handles empty days and returns keyboard focus', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 400 } });
        const html = `<html class="copylc-ui" lang="en"><head><style>${styles}</style></head><body>
            ${environment.render('copylc/activity.html', { _: (text) => text })}</body></html>`;
        await page.route('http://copylc.test/', (route) => route.fulfill({ contentType: 'text/html', body: html }));
        let mode = 'normal';
        let release;
        let markStarted;
        const requestStarted = new Promise((done) => { markStarted = done; });
        const dates = [];
        await page.route('http://copylc.test/user/2/activity?**', async (route) => {
            const url = new URL(route.request().url());
            dates.push(url.searchParams.get('date'));
            if (mode === 'delayed') {
                await new Promise((done) => {
                    release = done;
                    markStarted();
                });
            }
            if (mode === 'error') return route.fulfill({ status: 403, body: 'Denied' });
            const second = url.searchParams.get('page') === '2';
            const problems = mode === 'empty' ? [] : [{ pid: 'P1', title: '<script>safe text</script>', url: '/p/P1' },
                { pid: second ? 'P2' : 'P1', title: 'Another problem', url: '/p/P2', count: 88 }];
            return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ available: true, problems,
                nextPage: mode === 'empty' || second ? null : 2 }) });
        });
        await page.goto('http://copylc.test/');
        await page.evaluate(() => {
            window.UiContext = { copylcActivity: { available: true, timeZone: 'Asia/Shanghai', dayUrl: '/user/2/activity',
                days: [{ date: '2026-10-13', count: 3 }, { date: '2026-10-14', count: 1 }] } };
            window.HydroExports = { i18n: (key, ...values) => `${key}: ${values.join(' · ')}` };
        });
        await page.addScriptTag({ content: bundle });
        await page.evaluate(() => window.ActivityTest.initializeActivity());
        const cell = page.locator('button.copylc-activity__day').first();
        const dialog = page.locator('[data-copylc-activity-dialog]');
        await cell.focus();
        await page.keyboard.press('Enter');
        await page.locator('[data-copylc-activity-problems] a').first().waitFor();
        assert.equal(await dialog.getAttribute('open'), '');
        assert.equal(await page.locator('[data-copylc-activity-problems] a').count(), 1);
        assert.equal(await page.locator('[data-copylc-activity-problems] script').count(), 0);
        assert.equal(await page.locator('[data-copylc-activity-problems]').textContent(), 'P1 · <script>safe text</script>');
        await page.locator('[data-copylc-activity-more]').click();
        await page.locator('[data-copylc-activity-problems] a').nth(1).waitFor();
        assert.equal(await page.locator('[data-copylc-activity-problems] a').count(), 2);
        assert.equal((await dialog.textContent()).includes('88'), false);
        for (let index = 0; index < 8; index++) {
            await page.keyboard.press('Tab');
            assert.equal(await dialog.evaluate((element) => element.contains(document.activeElement) || element === document.activeElement), true);
        }
        assert.equal(await dialog.evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
        }), true);
        await page.keyboard.press('Escape');
        assert.equal(await cell.evaluate((element) => element === document.activeElement), true);
        mode = 'error';
        await page.keyboard.press('Space');
        await page.locator('[data-copylc-activity-retry]').waitFor({ state: 'visible' });
        assert.match(await page.locator('[data-copylc-activity-dialog-status]').textContent(), /activityLoadError/);
        mode = 'empty';
        await page.locator('[data-copylc-activity-retry]').click();
        await page.waitForFunction(() => document.querySelector('[data-copylc-activity-dialog-status]').textContent.includes('activityEmpty'));
        assert.equal(await page.locator('[data-copylc-activity-problems] a').count(), 0);
        await page.locator('[data-copylc-activity-close]').click();
        mode = 'delayed';
        await cell.click();
        await page.waitForFunction(() => document.querySelector('[data-copylc-activity-problems]').getAttribute('aria-busy') === 'true');
        await requestStarted;
        await page.keyboard.press('Escape');
        mode = 'empty';
        release();
        await page.locator('button.copylc-activity__day').last().click();
        await page.waitForFunction(() => document.querySelector('[data-copylc-activity-dialog-status]').textContent.includes('activityEmpty'));
        assert.match(await page.locator('[data-copylc-activity-dialog-title]').textContent(), /2026-10-14/);
        assert.equal(await page.locator('[data-copylc-activity-problems] a').count(), 0);
        assert.ok(dates.includes('2026-10-13') && dates.includes('2026-10-14'));
    } finally { await browser.close(); }
});
