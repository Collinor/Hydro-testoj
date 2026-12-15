import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base && process.env.COPYLC_TEST_USERNAME && process.env.COPYLC_TEST_PASSWORD,
    'Provide the deployed origin and an authorized test account through environment variables.');
const artifacts = resolve(root, '.cache/copylc-image-background-live');
mkdirSync(artifacts, { recursive: true });

test('local image selection, exclusive backgrounds and themed overlays work on the real preferences page', { timeout: 240000 }, async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        const login = await context.newPage();
        await login.goto(new URL('/login', base).href, { waitUntil: 'domcontentloaded' });
        await login.locator('input[name="uname"]:visible').fill(process.env.COPYLC_TEST_USERNAME);
        await login.locator('input[name="password"]:visible').fill(process.env.COPYLC_TEST_PASSWORD);
        await Promise.all([
            login.waitForURL((url) => url.pathname !== '/login', { waitUntil: 'domcontentloaded' }),
            login.locator('input[name="login_submit"]:visible').click(),
        ]);
        const png = await login.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 384;
            const drawing = canvas.getContext('2d');
            drawing.fillStyle = '#80c0ff';
            drawing.fillRect(0, 0, 64, 384);
            return canvas.toDataURL('image/png').split(',')[1];
        });
        const vector = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="1200">'
            + '<rect width="100%" height="100%" fill="#80c0ff"/></svg>');
        await login.close();
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const theme of ['light', 'dark']) {
                for (const [width, height, edge] of [[1440, 900, 'top'], [768, 900, 'left'], [390, 900, 'bottom'],
                    [320, 900, 'top'], [900, 390, 'right']]) {
                    const page = await context.newPage();
                    const errors = [];
                    const writes = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    page.on('request', (request) => {
                        if (request.method() !== 'GET') writes.push({ method: request.method(), path: new URL(request.url()).pathname });
                    });
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    await page.addInitScript(({ selected, position }) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', position);
                    }, { selected: theme, position: edge });
                    assert.equal((await page.goto(new URL('/home/settings/preference', base).href,
                        { waitUntil: 'domcontentloaded' })).status(), 200);
                    await page.locator('[data-copylc-image-settings][data-copylc-image-ready]').waitFor();
                    assert.doesNotMatch(await page.locator('#copylc-image-title').textContent(), /copylc\./);
                    const file = page.locator('[data-copylc-image-file]');
                    await file.focus();
                    assert.notEqual(await file.evaluate((node) => getComputedStyle(node).outlineStyle), 'none');
                    const chooserReady = page.waitForEvent('filechooser');
                    await file.press('Enter');
                    const chooser = await chooserReady;
                    const raster = theme === 'light';
                    const filename = raster ? 'local-background.png' : 'local-background.svg';
                    await chooser.setFiles({ name: filename, mimeType: raster ? 'image/png' : 'image/svg+xml',
                        buffer: raster ? Buffer.from(png, 'base64') : vector });
                    await page.waitForFunction((value) => window.copylcImageBackground.name === value
                        && window.copylcImageBackground.saved && document.querySelector('.copylc-image-background img')?.naturalWidth > 0,
                    filename);
                    await page.waitForFunction(() => !document.querySelector('[data-copylc-image-enabled]').disabled);
                    assert.equal(await page.locator('.copylc-bubble').count(), 0);
                    assert.equal(await page.locator('[data-copylc-bubble-enabled]').isChecked(), false);
                    assert.equal(await page.locator('[data-copylc-image-enabled]').isChecked(), true);
                    for (const control of await page.locator('[data-copylc-image-settings] input, [data-copylc-image-settings] button').all()) {
                        if (await control.isDisabled()) continue;
                        await control.focus();
                        assert.equal(await control.evaluate((node) => {
                            const box = node.getBoundingClientRect();
                            return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === node;
                        }), true);
                    }
                    const actual = await page.evaluate(() => {
                        const layer = document.querySelector('.copylc-image-background');
                        const image = layer.querySelector('img');
                        const main = document.querySelector('#copylc-main').getBoundingClientRect();
                        const header = document.querySelector('.copylc-header').getBoundingClientRect();
                        const overlay = getComputedStyle(layer, '::after').backgroundColor;
                        return { viewportWidth: innerWidth, viewportHeight: innerHeight, scrollWidth: document.documentElement.scrollWidth,
                            zoom: getComputedStyle(document.documentElement).zoom, dpr: devicePixelRatio,
                            overlay, fit: getComputedStyle(image).objectFit, imageWidth: image.getBoundingClientRect().width,
                            imageHeight: image.getBoundingClientRect().height, name: window.copylcImageBackground.name,
                            main: { left: main.left, right: main.right }, header: { left: header.left, right: header.right },
                            decorative: layer.getAttribute('aria-hidden') === 'true' && layer.inert };
                    });
                    assert.equal(actual.zoom, '1');
                    assert.ok(Math.abs(actual.viewportWidth - width / zoom) <= 1);
                    assert.ok(actual.scrollWidth <= actual.viewportWidth);
                    assert.equal(actual.fit, 'cover');
                    assert.equal(actual.imageWidth, actual.viewportWidth);
                    assert.ok(Math.abs(actual.imageHeight - Math.max(actual.viewportHeight, actual.viewportWidth * 6)) < 1);
                    assert.equal(actual.overlay, theme === 'light' ? 'rgba(0, 0, 0, 0)' : 'rgba(0, 0, 0, 0.6)');
                    assert.equal(actual.decorative, true);
                    const scrolling = [];
                    for (const fraction of [0, 0.5, 1]) {
                        await page.evaluate((value) => scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * value), fraction);
                        await page.waitForFunction((staticImage) => {
                            const image = document.querySelector('.copylc-image-background img').getBoundingClientRect();
                            const range = Math.max(0, document.documentElement.scrollHeight - innerHeight);
                            const offset = staticImage || range === 0 ? 0
                                : Math.min(image.height - innerHeight, range) * scrollY / range;
                            return Math.abs(image.top + offset) < 1;
                        }, zoom === 2);
                        const sample = await page.evaluate(() => {
                            const image = document.querySelector('.copylc-image-background img').getBoundingClientRect();
                            return { scroll: scrollY, top: image.top, height: image.height,
                                range: document.documentElement.scrollHeight - innerHeight };
                        });
                        assert.ok(-sample.top <= sample.scroll + 1, JSON.stringify(sample));
                        scrolling.push(sample);
                    }
                    await page.emulateMedia({ reducedMotion: zoom !== 2 ? 'reduce' : 'no-preference' });
                    await page.waitForFunction((staticImage) => {
                        const image = document.querySelector('.copylc-image-background img').getBoundingClientRect();
                        const range = Math.max(0, document.documentElement.scrollHeight - innerHeight);
                        const offset = staticImage || range === 0 ? 0 : Math.min(image.height - innerHeight, range) * scrollY / range;
                        return Math.abs(image.top + offset) < 1;
                    }, zoom !== 2);
                    const session = await context.newCDPSession(page);
                    const screenshot = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                    writeFileSync(resolve(artifacts, `preferences-${width}-${height}-${theme}-${zoom}.png`), Buffer.from(screenshot.data, 'base64'));
                    await page.locator('[data-copylc-bubble-enabled]').check();
                    await page.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
                    assert.equal(await page.locator('.copylc-image-background').count(), 0);
                    await page.locator('[data-copylc-image-enabled]').focus();
                    await page.keyboard.press('Space');
                    await page.locator('.copylc-image-background img').waitFor({ state: 'attached' });
                    await page.reload({ waitUntil: 'domcontentloaded' });
                    await page.locator('.copylc-image-background img').waitFor({ state: 'attached' });
                    await page.locator('[data-copylc-image-settings][data-copylc-image-ready]').waitFor();
                    assert.equal(await page.locator('[data-copylc-image-name]').textContent(), filename);
                    assert.equal(await page.locator('.copylc-bubble').count(), 0);
                    await page.goto(base, { waitUntil: 'domcontentloaded' });
                    await page.locator('.copylc-image-background img').waitFor({ state: 'attached' });
                    assert.equal(await page.locator('.copylc-bubble').count(), 0);
                    assert.deepEqual(errors, []);
                    assert.deepEqual(writes, []);
                    results.push({ width, height, edge, theme, zoom, signedIn: true, ...actual, scrolling, errors, writes });
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Verified ${results.length} signed-in image-background combinations.`);
    } finally { await context.clearCookies(); await context.close(); }
});
