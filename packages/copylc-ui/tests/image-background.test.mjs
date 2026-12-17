import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { after, before, test } from 'node:test';
import { environment, fixture, launchBrowser, packageRoot, styles } from './helpers.mjs';

let browser;
let server;
let base;
before(async () => {
    const boot = await build({ entryPoints: [resolve(packageRoot, 'frontend/bubble-boot.ts')],
        bundle: true, write: false, format: 'iife' });
    const settings = await build({ stdin: { contents: `
        import { initializeBubbleBackground } from './bubble-background';
        import { initializeImageBackgroundSettings } from './image-background-settings';
        initializeBubbleBackground(); initializeImageBackgroundSettings();`,
    resolveDir: resolve(packageRoot, 'frontend'), loader: 'ts' }, bundle: true, write: false,
    plugins: [{ name: 'test-i18n', setup(builder) {
        builder.onResolve({ filter: /^@hydrooj\/ui-default$/ }, () => ({ path: 'api', namespace: 'test-i18n' }));
        builder.onLoad({ filter: /.*/, namespace: 'test-i18n' }, () => ({ contents: 'export const i18n = (key) => key;' }));
    } }] });
    const markup = environment.render('copylc/bubble-settings.html', fixture())
        + environment.render('copylc/image-background-settings.html', fixture());
    server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html class="copylc-ui theme--light"><head><style>${styles}</style></head>
            <body><script>${boot.outputFiles[0].text}</script><main id="copylc-main">${markup}</main>
            <script>${settings.outputFiles[0].text}</script></body></html>`);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launchBrowser();
});
after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
});

export function vector(name = 'background.svg', width = 200) {
    return { name, mimeType: 'image/svg+xml', buffer: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"
        width="${width}" height="100" onload="window.svgExecuted=true"><rect width="100%" height="100%" fill="#80c0ff"/></svg>`) };
}
async function open(initialize) {
    const context = await browser.newContext({ viewport: { width: 900, height: 600 } });
    if (initialize) await context.addInitScript(initialize);
    const page = await context.newPage();
    await page.goto(base);
    await page.locator('[data-copylc-image-settings][data-copylc-image-ready]').waitFor();
    return { page, context };
}
async function selected(page, name) {
    await page.waitForFunction((value) => window.copylcImageBackground.name === value
        && document.querySelector('[data-copylc-image-name]').textContent === value
        && document.querySelector('.copylc-image-background > img')?.naturalWidth > 0, name);
    await page.waitForFunction(() => document.querySelector('[data-copylc-image-status]').textContent !== 'copylc.imageLoading');
}

test('native file selection accepts SVG locally, darkens only in dark mode and survives navigation and reload', async () => {
    const { page, context } = await open();
    const requests = [];
    page.on('request', (request) => requests.push({ url: request.url(), method: request.method() }));
    try {
        const chooserReady = page.waitForEvent('filechooser');
        await page.locator('[data-copylc-image-file]').click();
        const chooser = await chooserReady;
        assert.equal(chooser.isMultiple(), false);
        await chooser.setFiles(vector());
        await selected(page, 'background.svg');
        assert.equal(await page.locator('.copylc-bubble').count(), 0);
        assert.equal(await page.locator('[data-copylc-bubble-enabled]').isChecked(), false);
        const geometry = await page.locator('.copylc-image-background').evaluate((layer) => {
            const image = layer.querySelector('img');
            return { fit: getComputedStyle(image).objectFit, position: getComputedStyle(image).objectPosition,
                overlay: getComputedStyle(layer, '::after').backgroundColor, width: layer.getBoundingClientRect().width,
                height: layer.getBoundingClientRect().height, inert: layer.inert, executed: window.svgExecuted,
                metadata: Object.entries(localStorage) };
        });
        assert.equal(geometry.fit, 'cover');
        assert.equal(geometry.position, '50% 50%');
        assert.equal(geometry.overlay, 'rgba(0, 0, 0, 0)');
        assert.equal(geometry.width, await page.evaluate(() => document.documentElement.getBoundingClientRect().width));
        assert.equal(geometry.height, 600);
        assert.equal(geometry.inert, true);
        assert.equal(geometry.executed, undefined);
        assert.ok(geometry.metadata.every(([, value]) => !value.includes('data:image') && !value.includes('<svg')));
        await page.evaluate(() => { document.documentElement.className = 'copylc-ui theme--dark'; });
        assert.equal(await page.locator('.copylc-image-background').evaluate((layer) =>
            getComputedStyle(layer, '::after').backgroundColor), 'rgba(0, 0, 0, 0.6)');
        assert.equal(requests.filter((request) => request.method !== 'GET').length, 0);
        for (const path of ['/next', '/third']) {
            await page.goto(`${base}${path}`);
            await selected(page, 'background.svg');
            assert.equal(await page.locator('.copylc-bubble').count(), 0);
        }
        await page.reload();
        await selected(page, 'background.svg');
    } finally { await context.close(); }
});

test('tall backgrounds scroll proportionally from the top with a speed cap and release their scroll handlers', async () => {
    const { page, context } = await open();
    try {
        await page.evaluate(() => { document.querySelector('main').style.minHeight = '3600px'; });
        const select = async (height) => {
            await page.locator('[data-copylc-image-file]').setInputFiles({ name: `tall-${height}.svg`, mimeType: 'image/svg+xml',
                buffer: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${height}">
                    <rect width="100%" height="100%" fill="#80c0ff"/></svg>`) });
            await selected(page, `tall-${height}.svg`);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        };
        const measure = () => page.locator('.copylc-image-background img').evaluate((image) => ({
            top: image.getBoundingClientRect().top, height: image.getBoundingClientRect().height,
            scroll: scrollY, range: document.documentElement.scrollHeight - innerHeight,
            viewport: innerHeight, width: document.documentElement.scrollWidth,
        }));
        for (const height of [1800, 9000]) {
            await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
            await select(height);
            await page.waitForFunction(() => scrollY === 0
                && document.querySelector('.copylc-image-background img').getBoundingClientRect().top === 0);
            const first = await measure();
            assert.equal(first.top, 0);
            assert.equal(first.height, height * await page.evaluate(() => document.documentElement.clientWidth) / 900);
            for (const fraction of [0.25, 0.5, 1]) {
                await page.evaluate((value) => scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * value), fraction);
                await page.waitForFunction(() => {
                    const image = document.querySelector('.copylc-image-background img');
                    const range = document.documentElement.scrollHeight - innerHeight;
                    const expected = -Math.min(image.getBoundingClientRect().height - innerHeight, range) * scrollY / range;
                    return Math.abs(image.getBoundingClientRect().top - expected) < 1;
                });
                const actual = await measure();
                const expected = -Math.min(actual.height - actual.viewport, actual.range) * actual.scroll / actual.range;
                assert.ok(Math.abs(actual.top - expected) < 1, JSON.stringify(actual));
                assert.ok(-actual.top <= actual.scroll + 1);
                assert.equal(actual.width, await page.evaluate(() => document.documentElement.getBoundingClientRect().width));
            }
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() => document.querySelector('.copylc-image-background img').getBoundingClientRect().top === 0);
        assert.equal((await measure()).top, 0);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.setViewportSize({ width: 450, height: 600 });
        await page.waitForFunction(() => document.querySelector('.copylc-image-background img').getBoundingClientRect().height
            === 9000 * document.documentElement.clientWidth / 900);
        assert.equal((await measure()).height, 9000 * await page.evaluate(() => document.documentElement.clientWidth) / 900);
        await page.locator('[data-copylc-image-enabled]').uncheck();
        assert.equal(await page.locator('.copylc-image-background').count(), 0);
        await page.locator('[data-copylc-image-enabled]').evaluate((control) => {
            control.focus({ preventScroll: true });
            window.scrollTo({ top: 0, behavior: 'instant' });
        });
        await page.keyboard.press('Space');
        await selected(page, 'tall-9000.svg');
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        assert.equal(await page.evaluate(() => scrollY), 0);
        await page.waitForFunction(() => document.querySelector('.copylc-image-background img').getBoundingClientRect().top === 0);
        assert.equal((await measure()).top, 0);
    } finally { await context.close(); }
});

test('mutually exclusive controls preserve the image and bubble preferences until explicit image removal', async () => {
    const { page, context } = await open();
    try {
        await page.locator('[data-copylc-bubble-range="speed"]').fill('160');
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).speed === 10);
        await page.locator('[data-copylc-image-file]').setInputFiles(vector());
        await selected(page, 'background.svg');
        await page.locator('[data-copylc-bubble-enabled]').check();
        await page.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        assert.equal(await page.locator('.copylc-image-background').count(), 0);
        assert.equal(await page.locator('[data-copylc-image-name]').textContent(), 'background.svg');
        await page.locator('[data-copylc-image-enabled]').click();
        await selected(page, 'background.svg');
        assert.equal(await page.locator('[data-copylc-image-enabled]').isChecked(), true);
        assert.equal(await page.locator('.copylc-bubble').count(), 0);
        assert.equal(await page.locator('[data-copylc-bubble-range="speed"]').inputValue(), '160');
        await page.locator('[data-copylc-image-remove]').click();
        await page.waitForFunction(() => window.copylcImageBackground.name === '');
        await page.reload();
        assert.equal(await page.locator('.copylc-image-background').count(), 0);
        assert.equal(await page.locator('[data-copylc-image-enabled]').isDisabled(), true);
        assert.equal(await page.locator('[data-copylc-bubble-range="speed"]').inputValue(), '160');
    } finally { await context.close(); }
});

test('invalid images keep the previous background and every object URL is released on pagehide', async () => {
    const { page, context } = await open(() => {
        window.backgroundURLs = new Set();
        const create = URL.createObjectURL.bind(URL);
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            const url = create(blob);
            window.backgroundURLs.add(url);
            return url;
        };
        URL.revokeObjectURL = (url) => {
            window.backgroundURLs.delete(url);
            revoke(url);
        };
    });
    try {
        await page.locator('[data-copylc-image-file]').setInputFiles(vector());
        await selected(page, 'background.svg');
        const original = await page.locator('.copylc-image-background img').getAttribute('src');
        await page.locator('[data-copylc-image-file]').setInputFiles({ name: 'invalid.svg', mimeType: 'image/svg+xml',
            buffer: Buffer.from('<html><script>window.svgExecuted=true</script></html>') });
        await page.waitForFunction(() => document.querySelector('[data-copylc-image-status]').textContent === 'copylc.imageInvalid');
        assert.equal(await page.locator('.copylc-image-background img').getAttribute('src'), original);
        assert.equal(await page.evaluate(() => window.svgExecuted), undefined);
        assert.equal(await page.evaluate(() => window.backgroundURLs.size), 1);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
        assert.equal(await page.evaluate(() => window.backgroundURLs.size), 0);
        assert.equal(await page.locator('.copylc-image-background').count(), 0);
    } finally { await context.close(); }
});

test('denied image storage leaves the current image usable and reports its persistence limit', async () => {
    const { page, context } = await open(() => {
        Object.defineProperty(window, 'indexedDB', { get: () => { throw new DOMException('Storage denied', 'SecurityError'); } });
    });
    try {
        await page.locator('[data-copylc-image-file]').setInputFiles(vector());
        await selected(page, 'background.svg');
        assert.equal(await page.locator('[data-copylc-image-status]').textContent(), 'copylc.imageUnsaved');
        assert.equal(await page.locator('.copylc-bubble').count(), 0);
        await page.reload();
        await page.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        assert.equal(await page.locator('.copylc-image-background').count(), 0);
    } finally { await context.close(); }
});

test('cross-tab image replacement and background switches restore the corresponding saved state', async () => {
    const { page, context } = await open();
    try {
        const second = await context.newPage();
        await second.goto(base);
        await page.locator('[data-copylc-image-file]').setInputFiles(vector());
        await selected(second, 'background.svg');
        await page.locator('[data-copylc-image-file]').setInputFiles(vector('second.svg', 300));
        await selected(second, 'second.svg');
        assert.equal(await second.locator('.copylc-image-background img').evaluate((image) => image.naturalWidth), 300);
        await second.locator('[data-copylc-bubble-enabled]').check();
        await page.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        assert.equal(await page.locator('.copylc-image-background').count(), 0);
        await second.locator('[data-copylc-image-enabled]').focus();
        await second.keyboard.press('Space');
        await selected(page, 'second.svg');
    } finally { await context.close(); }
});

test('rapid file choices apply the last decoded image and save that image for the next page', async () => {
    const { page, context } = await open(() => {
        const names = new Map();
        const create = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (blob) => {
            const url = create(blob);
            names.set(url, blob.name);
            return url;
        };
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = async function delayedDecode() {
            if (names.get(this.src) === 'slow.svg') await new Promise((done) => setTimeout(done, 300));
            return decode.call(this);
        };
    });
    try {
        await page.locator('[data-copylc-image-file]').setInputFiles(vector('slow.svg'));
        await page.locator('[data-copylc-image-file]').setInputFiles(vector('last.svg', 300));
        await selected(page, 'last.svg');
        await page.waitForTimeout(400);
        assert.equal(await page.locator('[data-copylc-image-name]').textContent(), 'last.svg');
        await page.reload();
        await selected(page, 'last.svg');
    } finally { await context.close(); }
});
