import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-bubble-fades-live');
mkdirSync(artifacts, { recursive: true });

test('deployed bubble fades preserve intermediate pixel colors at native zoom across viewport shapes and themes', async () => {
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
            for (const theme of ['light', 'dark']) {
                for (const [width, height] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]]) {
                    const page = await context.newPage();
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: 'no-preference' });
                    await page.addInitScript((selected) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        const preferences = { enabled: true, theme: 'bubbles', colors: [], size: 1, speed: 1, density: 1 };
                        localStorage.setItem('copylc-ui/bubble-background', JSON.stringify(preferences));
                        sessionStorage.setItem('copylc-ui/bubble-session', JSON.stringify({ version: 5,
                            width: innerWidth, height: innerHeight, preferences, reduced: false,
                            circles: [{ id: 'deployed-fade', diameter: Math.min(innerWidth, innerHeight) * 0.6, expansion: 1,
                                color: null, opacity: 0.05, duration: 24000, delay: 0, fade: 0.25, time: 1500,
                                path: [{ x: innerWidth / 2, y: innerHeight / 2, offset: 0 },
                                    { x: innerWidth / 2, y: innerHeight / 2 - 1, offset: 1 }] }] }));
                    }, theme);
                    assert.equal((await page.goto(base)).status(), 200);
                    const circle = page.locator('[data-copylc-bubble-id="deployed-fade"]');
                    await circle.waitFor({ state: 'attached' });
                    const geometry = await page.evaluate(() => {
                        for (const node of document.body.children) {
                            if (!node.classList.contains('copylc-bubble-background')) node.style.visibility = 'hidden';
                        }
                        const bubble = document.querySelector('.copylc-bubble');
                        for (const animation of bubble.getAnimations()) animation.pause();
                        const size = Math.min(48, bubble.getBoundingClientRect().width / 3);
                        return { x: innerWidth / 2 - size / 2, y: innerHeight / 2 - size / 2, width: size, height: size,
                            cssZoom: getComputedStyle(document.documentElement).zoom, viewportWidth: innerWidth,
                            dpr: devicePixelRatio, dither: bubble.classList.contains('copylc-bubble--dither') };
                    });
                    assert.equal(geometry.cssZoom, '1');
                    assert.ok(Math.abs(geometry.viewportWidth - width / zoom) <= 1);
                    assert.equal(geometry.dither, true);
                    const session = await context.newCDPSession(page);
                    const captureZoom = (await session.send('Page.getLayoutMetrics')).cssVisualViewport.zoom;
                    const phases = [];
                    for (const [phase, start] of [['in', 1500], ['out', 22500]]) {
                        const samples = [];
                        for (let index = 0; index < 12; index++) {
                            await circle.evaluate(async (node, time) => {
                                for (const animation of node.getAnimations()) animation.currentTime = time;
                                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                            }, start + index * 50);
                            const screenshot = await session.send('Page.captureScreenshot', {
                                clip: { x: geometry.x * captureZoom, y: geometry.y * captureZoom,
                                    width: geometry.width * captureZoom, height: geometry.height * captureZoom, scale: 1 },
                            });
                            samples.push(await page.evaluate(async (data) => {
                                const response = await fetch(`data:image/png;base64,${data}`);
                                const image = await createImageBitmap(await response.blob());
                                const canvas = document.createElement('canvas');
                                canvas.width = image.width;
                                canvas.height = image.height;
                                const drawing = canvas.getContext('2d');
                                drawing.drawImage(image, 0, 0);
                                image.close();
                                const pixels = drawing.getImageData(0, 0, canvas.width, canvas.height).data;
                                const sums = [0, 0, 0];
                                for (let offset = 0; offset < pixels.length; offset += 4) {
                                    for (let channel = 0; channel < 3; channel++) sums[channel] += pixels[offset + channel];
                                }
                                return sums.join(',');
                            }, screenshot.data));
                        }
                        const changes = samples.slice(1).filter((sample, index) => sample !== samples[index]).length;
                        assert.ok(changes >= 8, JSON.stringify({ width, height, theme, zoom, phase, changes, samples }));
                        phases.push({ phase, changes, samples });
                    }
                    assert.deepEqual(errors, []);
                    results.push({ width, height, theme, zoom, captureZoom, geometry, phases });
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Verified ${results.length} deployed bubble fade combinations.`);
    } finally { await context.close(); }
});
