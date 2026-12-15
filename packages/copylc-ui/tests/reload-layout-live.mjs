import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-reload-layout-live');
mkdirSync(artifacts, { recursive: true });

test('deployed pages keep their horizontal layout through reloads with visible browser scrollbars', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
        ignoreDefaultArgs: ['--hide-scrollbars'],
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
            for (const [modeIndex, viewport] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]].entries()) {
                const theme = modeIndex % 2 ? 'dark' : 'light';
                const edge = modeIndex % 2 ? 'bottom' : 'top';
                const dynamic = modeIndex % 2 === 1;
                const reduced = zoom === 2;
                const page = await context.newPage();
                await page.setViewportSize({ width: viewport[0], height: viewport[1] });
                await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
                await page.addInitScript((preferences) => {
                    localStorage.setItem('copylc-ui/theme', preferences.theme);
                    localStorage.setItem('copylc-ui/navigation-edge', preferences.edge);
                    localStorage.setItem('copylc-ui/dynamic-navigation', String(preferences.dynamic));
                    window.reloadLayoutFrames = [];
                    let frames = 0;
                    const sample = () => {
                        if (document.querySelector('[data-copylc-navigation][data-copylc-nav-ready]')) {
                            const selectors = ['html', 'body', '#panel', '#copylc-main, #panel > .main', '.footer', '.copylc-header'];
                            const boxes = selectors.map((selector) => {
                                const element = document.querySelector(selector);
                                if (!element) return null;
                                const bounds = element.getBoundingClientRect();
                                return { selector, x: bounds.x, width: bounds.width,
                                    transform: getComputedStyle(element).transform };
                            });
                            window.reloadLayoutFrames.push({ time: performance.now(), boxes,
                                scrollX, client: document.documentElement.clientWidth,
                                overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
                                tall: document.documentElement.scrollHeight > innerHeight });
                        }
                        if (++frames < 150) requestAnimationFrame(sample);
                    };
                    requestAnimationFrame(sample);
                }, { theme, edge, dynamic });
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                for (const path of ['/p', '/', '/login']) {
                    let first;
                    for (const reload of [false, true]) {
                        const response = reload ? await page.reload({ waitUntil: 'domcontentloaded' })
                            : await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
                        assert.equal(response.status(), 200, path);
                        await page.waitForFunction(() => window.reloadLayoutFrames.length >= 100);
                        const frames = await page.evaluate(() => window.reloadLayoutFrames);
                        const final = frames.at(-1);
                        results.push({ path, reload, viewport, zoom, theme, edge, dynamic, reduced, frames });
                        assert.ok(frames.length >= 100);
                        assert.equal(final.overflow, false, JSON.stringify({ path, viewport, zoom, final }));
                        for (const frame of frames) {
                            assert.equal(frame.scrollX, 0, JSON.stringify({ path, viewport, zoom, frame }));
                            for (const [index, box] of frame.boxes.entries()) {
                                if (!box || !final.boxes[index]) continue;
                                for (const property of ['x', 'width']) {
                                    assert.ok(Math.abs(box[property] - final.boxes[index][property]) <= 1,
                                        JSON.stringify({ path, reload, viewport, zoom, frame, final }));
                                }
                            }
                        }
                        if (reload) assert.deepEqual(final.boxes, first.boxes, JSON.stringify({ path, viewport, zoom }));
                        else first = final;
                        const handle = page.locator('[data-copylc-nav-drag]');
                        await handle.focus();
                        assert.equal(await handle.evaluate((element) => getComputedStyle(element).outlineStyle), 'solid');
                        await page.keyboard.press('Escape');
                        assert.deepEqual(errors, []);
                    }
                }
                await page.screenshot({ path: resolve(artifacts, `${viewport[0]}-${zoom}.png`) });
                await page.close();
            }
        }
        console.log(`Reload layout: ${results.length} fresh and reloaded pages keep stable widths with visible browser scrollbars.`);
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
