import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, fixture, replaceNavigation, root } from './helpers.mjs';
import { renderProfile } from './profile-fixture.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
assert.ok(process.env.COPYLC_ACTIVITY_DATA_FILE, 'Set COPYLC_ACTIVITY_DATA_FILE to read-only plugin output for an existing user.');
const activity = JSON.parse(readFileSync(process.env.COPYLC_ACTIVITY_DATA_FILE, 'utf8'));
assert.equal(activity.available, true);
assert.ok(process.env.COPYLC_ACTIVITY_DAY_DATA_FILE, 'Set COPYLC_ACTIVITY_DAY_DATA_FILE to read-only daily problem output.');
const day = JSON.parse(readFileSync(process.env.COPYLC_ACTIVITY_DAY_DATA_FILE, 'utf8'));
assert.equal(day.available, true);
assert.ok(day.problems.length);
const artifacts = resolve(root, '.cache/copylc-activity-live');
mkdirSync(artifacts, { recursive: true });

test('deployed profile activity works at native browser zoom across themes, viewports and navigation edges', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const guest = await context.newPage();
        await guest.goto(new URL('/user/2', base).href);
        assert.equal(await guest.evaluate(() => window.UiContext.copylcActivity), undefined);
        assert.equal(await guest.locator('[data-copylc-activity]').count(), 0);
        const dayUrl = new URL(activity.dayUrl, base);
        dayUrl.searchParams.set('date', day.date);
        const denied = await context.request.get(dayUrl.href, { maxRedirects: 0 });
        assert.equal(denied.status(), 302, 'Real guest requests require the existing Hydro login');
        assert.equal(denied.headers()['cache-control'], 'private, no-store');
        assert.ok(denied.headers().location.startsWith('/login?redirect='));
        assert.equal((await context.request.get(new URL(day.problems[0].url, base).href)).status(), 200);
        await guest.close();
        const modes = [
            { width: 1440, height: 900, edge: 'top' },
            { width: 768, height: 900, edge: 'left' },
            { width: 390, height: 900, edge: 'bottom' },
            { width: 320, height: 900, edge: 'top' },
            { width: 900, height: 390, edge: 'right' },
        ];
        for (const zoom of [1, 2]) {
            const zoomSet = await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom);
            assert.equal(zoomSet, true);
            assert.equal(await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const theme of ['light', 'dark']) {
                for (const mode of modes) {
                    for (const signedInFixture of [false, true]) {
                        const page = await context.newPage();
                        await page.setViewportSize({ width: mode.width, height: mode.height });
                        await page.emulateMedia({ reducedMotion: 'reduce' });
                        await page.addInitScript(({ selected, edge }) => {
                            localStorage.setItem('copylc-ui/theme', selected);
                            localStorage.setItem('copylc-ui/navigation-edge', edge);
                        }, { selected: theme, edge: mode.edge });
                        await page.route(new URL('/user/2', base).href, async (route) => {
                            const response = await route.fetch();
                            const html = await response.text();
                            const contentStart = html.indexOf('<div class="copylc-profile">');
                            const contentEnd = html.indexOf('</main>', contentStart);
                            assert.ok(contentStart >= 0 && contentEnd > contentStart);
                            const detailed = html.slice(0, contentStart) + renderProfile(true).html + html.slice(contentEnd);
                            const body = signedInFixture ? replaceNavigation(detailed, fixture()) : detailed;
                            const data = JSON.stringify(activity).replace(/</g, '\\u003c');
                            const script = '<script>window.UiContextNew = JSON.stringify(Object.assign(JSON.parse(window.UiContextNew), '
                                + `{ copylcActivity: ${data} }));</script>`;
                            assert.ok(body.includes('</body>'));
                            await route.fulfill({ response, body: body.replace('</body>', `${script}</body>`) });
                        });
                        await page.route(`${new URL(activity.dayUrl, base).href}?**`, (route) => route.fulfill({
                            contentType: 'application/json', body: JSON.stringify(day),
                        }));
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        const response = await page.goto(new URL('/user/2', base).href, { waitUntil: 'domcontentloaded' });
                        assert.equal(response.status(), 200);
                        await page.locator('button.copylc-activity__day').last().waitFor({ state: 'attached' });
                        await page.evaluate(() => document.fonts.ready);
                        const cells = page.locator('button.copylc-activity__day');
                        const count = await cells.count();
                        assert.ok(count === 365 || count === 366);
                        const levels = await cells.evaluateAll((elements) => elements.map((element) => ({
                            count: Number(element.dataset.count), level: Number(element.dataset.level),
                        })));
                        for (const item of levels) {
                            const expected = item.count <= 2 ? 0 : item.count <= 6 ? 1 : item.count <= 12 ? 2 : item.count <= 19 ? 3 : 4;
                            assert.equal(item.level, expected, 'Deployed activity must use fixed daily submission ranges');
                        }
                        const region = page.locator('[data-copylc-activity]');
                        await region.scrollIntoViewIfNeeded();
                        const geometry = await page.evaluate(() => {
                            const bounds = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
                            return {
                                innerWidth, innerHeight, dpr: devicePixelRatio, cssZoom: getComputedStyle(document.documentElement).zoom,
                                scrollWidth: document.documentElement.scrollWidth,
                                chart: bounds('[data-copylc-activity-chart]'), panel: bounds('[data-copylc-activity]'),
                                layout: document.querySelector('[data-copylc-activity-chart]').dataset.layout,
                                internalScrollbars: [...document.querySelector('[data-copylc-activity-content]').querySelectorAll('*')]
                                    .some((node) => ['auto', 'scroll'].includes(getComputedStyle(node).overflowX)
                                        || ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)),
                                sidebar: bounds('.copylc-profile__sidebar'), content: bounds('.copylc-profile__main'),
                                bio: bounds('.copylc-bio'), tabs: bounds('.copylc-profile__tabs'),
                                recentInSummary: !!document.querySelector('.copylc-profile__summary > .copylc-activity-summary'),
                                bioLimit: getComputedStyle(document.querySelector('.copylc-bio .typo')).maxHeight,
                                edge: document.documentElement.dataset.copylcNavEdge,
                                theme: document.documentElement.dataset.mantineColorScheme,
                            };
                        });
                        assert.ok(Math.abs(geometry.innerWidth - mode.width / zoom) <= 1,
                            JSON.stringify({ mode, zoom, geometry }));
                        assert.equal(geometry.cssZoom, '1');
                        assert.equal(geometry.recentInSummary, true);
                        assert.ok(geometry.bio.top >= geometry.tabs.bottom);
                        assert.equal(geometry.bioLimit, 'none');
                        assert.ok(geometry.scrollWidth <= geometry.innerWidth, JSON.stringify({ mode, zoom, geometry }));
                        assert.equal(geometry.internalScrollbars, false);
                        assert.ok(geometry.chart.left >= geometry.panel.left && geometry.chart.right <= geometry.panel.right + 1);
                        const overlap = Math.min(geometry.sidebar.right, geometry.content.right)
                            - Math.max(geometry.sidebar.left, geometry.content.left) > 1
                            && Math.min(geometry.sidebar.bottom, geometry.content.bottom) - Math.max(geometry.sidebar.top, geometry.content.top) > 1;
                        assert.equal(overlap, false, JSON.stringify(geometry));
                        await cells.last().focus();
                        await page.keyboard.press('Home');
                        assert.equal(await cells.first().evaluate((cell) => cell === document.activeElement), true);
                        await page.keyboard.press('End');
                        assert.equal(await cells.last().evaluate((cell) => cell === document.activeElement), true);
                        assert.equal(await cells.last().evaluate((cell) => {
                            const bounds = cell.getBoundingClientRect();
                            return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === cell;
                        }), true, 'Focused dates stay clear of the fixed navigation');
                        await cells.last().click();
                        assert.ok(await page.locator('[data-copylc-activity-status]').textContent());
                        assert.equal(await cells.last().evaluate((cell) => getComputedStyle(cell).outlineStyle !== 'none'), true);
                        assert.equal(await page.locator('.copylc-accepted-list').count(), 0);
                        assert.equal(await page.locator(`html.theme--${theme}`).count(), 1);
                        assert.deepEqual(errors, []);
                        const biographyLayout = await page.locator('.copylc-bio .typo').evaluate((biography) => {
                            for (let index = 0; index < 12; index++) {
                                const paragraph = document.createElement('p');
                                paragraph.textContent = 'Long biography content with complete paragraphs. '.repeat(8);
                                biography.appendChild(paragraph);
                            }
                            const code = document.createElement('pre');
                            code.textContent = 'long_unbroken_biography_code_'.repeat(30);
                            biography.appendChild(code);
                            return {
                                height: biography.clientHeight, fullHeight: biography.scrollHeight,
                                width: biography.clientWidth, fullWidth: biography.scrollWidth,
                                overflowX: getComputedStyle(biography).overflowX, overflowY: getComputedStyle(biography).overflowY,
                                documentWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
                            };
                        });
                        assert.ok(biographyLayout.height > 180);
                        assert.ok(biographyLayout.fullHeight <= biographyLayout.height + 1);
                        assert.ok(biographyLayout.fullWidth <= biographyLayout.width + 1);
                        assert.equal(biographyLayout.overflowX, 'visible');
                        assert.equal(biographyLayout.overflowY, 'visible');
                        assert.ok(biographyLayout.documentWidth <= biographyLayout.viewportWidth);
                        const name = `${mode.width}-${mode.height}-${mode.edge}-${theme}-${zoom}-${signedInFixture ? 'account-fixture' : 'guest'}`;
                        const active = page.locator(`button.copylc-activity__day[data-date="${day.date}"]`);
                        await active.focus();
                        await page.keyboard.press('Enter');
                        const dialog = page.locator('[data-copylc-activity-dialog]');
                        await dialog.locator('li a').first().waitFor();
                        assert.equal(await dialog.locator('li a').count(), day.problems.length);
                        assert.equal(await dialog.locator('li a').first().textContent(),
                            `${day.problems[0].pid} · ${day.problems[0].title}`);
                        assert.equal(await dialog.locator('li a').first().getAttribute('href'), day.problems[0].url);
                        const dialogGeometry = await dialog.evaluate((element) => {
                            const bounds = element.getBoundingClientRect().toJSON();
                            const close = element.querySelector('[data-copylc-activity-close]').getBoundingClientRect().toJSON();
                            return { bounds, close, innerWidth, innerHeight, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
                        });
                        assert.ok(dialogGeometry.bounds.left >= 0 && dialogGeometry.bounds.right <= dialogGeometry.innerWidth);
                        assert.ok(dialogGeometry.bounds.top >= 0 && dialogGeometry.bounds.bottom <= dialogGeometry.innerHeight);
                        assert.ok(dialogGeometry.scrollWidth <= dialogGeometry.clientWidth + 1,
                            JSON.stringify({ mode, zoom, theme, signedInFixture, dialogGeometry }));
                        assert.ok(dialogGeometry.close.top >= dialogGeometry.bounds.top
                            && dialogGeometry.close.bottom <= dialogGeometry.bounds.bottom);
                        for (let index = 0; index < 5; index++) {
                            await page.keyboard.press('Tab');
                            assert.equal(await dialog.evaluate((element) => element.contains(document.activeElement)), true);
                        }
                        const session = await context.newCDPSession(page);
                        const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                        writeFileSync(resolve(artifacts, `${name}.png`), Buffer.from(capture.data, 'base64'));
                        await session.detach();
                        await page.keyboard.press('Escape');
                        assert.equal(await active.evaluate((element) => element === document.activeElement), true);
                        assert.deepEqual(errors, []);
                        results.push({ path: '/user/2', browser: 'Edge', ...mode, theme, zoom, signedInFixture, activityResponseFixture: true, count,
                            title: await page.title(), geometry, biographyLayout, dialogGeometry, errors });
                        await page.close();
                    }
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Profile activity: ${results.length} deployed layouts passed at real browser zoom 100% and 200%; `
            + 'keyboard, themes, real plugin data response and account navigation fixtures passed.');
    } finally { await context.close(); }
});
