import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-categories-live');
mkdirSync(artifacts, { recursive: true });

test('Other selects untagged problems with keyboard access at native browser zoom', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            assert.equal(await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const theme of ['light', 'dark']) {
                for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                    { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
                    const page = await context.newPage();
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    await page.setViewportSize(viewport);
                    await page.emulateMedia({ reducedMotion: 'reduce' });
                    await page.addInitScript((selected) => localStorage.setItem('copylc-ui/theme', selected), theme);
                    const response = await page.goto(new URL('/p', base).href, { waitUntil: 'domcontentloaded' });
                    assert.equal(response.status(), 200);
                    await page.waitForFunction(() => window.HydroExports && document.querySelector('.copylc-library-search-editor:not([hidden])'));
                    await page.evaluate(() => document.fonts.ready);
                    const trigger = page.locator('[data-copylc-library-open="categories"]');
                    const modal = await trigger.isVisible();
                    if (modal) await trigger.press('Enter');
                    const other = page.locator('[data-copylc-category="其他"]');
                    const summary = page.locator('[data-copylc-library-categories] details').filter({ has: other }).locator('summary');
                    await summary.press('Enter');
                    await other.focus();
                    assert.equal(await other.evaluate((element) => document.activeElement === element), true);
                    const focus = await other.evaluate((element) => ({ outline: getComputedStyle(element).outlineStyle,
                        bounds: element.getBoundingClientRect().toJSON(), width: innerWidth, height: innerHeight }));
                    assert.equal(focus.outline, 'solid');
                    assert.ok(focus.bounds.x >= 0 && focus.bounds.right <= focus.width + 1
                        && focus.bounds.y >= 0 && focus.bounds.bottom <= focus.height + 1, JSON.stringify(focus));
                    await other.press('Enter');
                    await page.waitForURL((url) => url.searchParams.get('q') === 'category:其他');
                    await page.waitForFunction(() => document.querySelector('.copylc-library-query-tag'));
                    assert.equal(await page.locator('.copylc-library-problem').count(), 0);
                    assert.ok((await page.locator('.copylc-library').textContent()).includes('0 道题'));
                    const geometry = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
                        scrollWidth: document.documentElement.scrollWidth, zoom: getComputedStyle(document.documentElement).zoom }));
                    assert.equal(geometry.zoom, '1');
                    assert.ok(geometry.scrollWidth <= geometry.width + 1, JSON.stringify({ viewport, zoom, geometry }));
                    const pill = page.locator('.copylc-library-query-tag');
                    await pill.focus();
                    assert.equal(await pill.evaluate((element) => getComputedStyle(element).outlineStyle), 'solid');
                    if (modal && await page.locator('#copylc-library-dialog').evaluate((element) => element.open)) {
                        await page.keyboard.press('Escape');
                    }
                    assert.deepEqual(errors, []);
                    const session = await context.newCDPSession(page);
                    const screenshot = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
                    const filename = `${viewport.width}-${viewport.height}-${theme}-${zoom}.png`;
                    writeFileSync(resolve(artifacts, filename), Buffer.from(screenshot.data, 'base64'));
                    await session.detach();
                    results.push({ path: new URL(page.url()).pathname + new URL(page.url()).search, browser: 'Edge',
                        viewport, orientation: viewport.width > viewport.height ? 'landscape' : 'portrait', zoom, theme,
                        signedIn: false, reducedMotion: true, clicksFromLibrary: modal ? 3 : 2,
                        focusVisible: true, overflow: false, filterCount: 0, geometry });
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
