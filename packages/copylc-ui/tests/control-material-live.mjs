import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root, themes } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-control-material-live');
mkdirSync(artifacts, { recursive: true });

test('deployed controls frost independently of their text at native zoom and synchronize opacity across pages',
    { timeout: 600000 }, async () => {
        const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
            channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
        });
        const results = [];
        try {
            const settings = await context.newPage();
            await settings.goto('edge://settings/appearance');
            const driver = await context.newPage();
            assert.equal((await driver.goto(new URL('/login', base).href)).status(), 200);
            for (const zoom of [1, 2]) {
                assert.equal(await settings.evaluate((value) => new Promise((done) => {
                    window.chrome.settingsPrivate.setDefaultZoom(value, done);
                }), zoom), true);
                assert.equal(await settings.evaluate(() => new Promise((done) => {
                    window.chrome.settingsPrivate.getDefaultZoom(done);
                })), zoom);
                for (const theme of ['light', 'dark']) {
                    for (const [width, height, edge] of [[1440, 900, 'top'], [768, 900, 'left'],
                        [390, 900, 'bottom'], [320, 900, 'top'], [900, 390, 'right']]) {
                        for (const path of ['/p', '/login', '/p/P1000']) {
                            console.log(`Material: ${path}, ${width}x${height}, ${theme}, ${zoom * 100}%.`);
                            const page = await context.newPage();
                            const errors = [];
                            page.on('pageerror', (error) => errors.push(error.message));
                            await page.setViewportSize({ width, height });
                            await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                            await page.addInitScript(({ selected, dock }) => {
                                localStorage.setItem('copylc-ui/theme', selected);
                                localStorage.setItem('copylc-ui/navigation-edge', dock);
                                localStorage.setItem('copylc-ui/component-background-opacity', '0.7');
                            }, { selected: theme, dock: edge });
                            assert.equal((await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' })).status(), 200);
                            await page.waitForFunction(() => window.HydroExports);
                            await page.waitForFunction(() => !document.querySelector(
                                '.copylc-header[data-copylc-navigation]:not([data-copylc-nav-ready])'));
                            await page.evaluate(() => document.fonts.ready);
                            const controls = page.locator('button, .button, input:not([type="hidden"], [type="checkbox"],'
                                + ' [type="radio"], [type="range"]), select, textarea, .copylc-library-categories > a');
                            const cards = page.locator(':is(#copylc-main, #panel > .main) :is(.section, .copylc-pane, .copylc-home__aside, '
                                + '.copylc-profile__sidebar, .copylc-problem-description, .copylc-discussions, .copylc-library-item, '
                                + '.copylc-library-list-head, .copylc-library__toolbar, .pager)');
                            const first = controls.filter({ visible: true }).first();
                            assert.ok(await first.count());
                            const original = await first.boundingBox();
                            const foreground = await first.evaluate((node) => getComputedStyle(node).color);
                            for (const [opacity, expectedAlpha] of [[0, 0], [0.1, 0], [0.3, 0.083], [0.301, 0.084],
                                [0.499, 0.213], [0.5, 0.214], [0.7, 0.5], [0.9, 0.833], [1, 1]]) {
                                const expectedBlur = themes[theme].material.blur * Math.min(1, opacity / 0.5);
                                await driver.evaluate((value) => {
                                    localStorage.setItem('copylc-ui/component-background-opacity', String(value));
                                }, opacity);
                                await page.waitForFunction(({ value, blur, alpha }) => {
                                    const current = document.documentElement.style.getPropertyValue('--copylc-material-raised');
                                    const nodes = [...document.querySelectorAll('button, .button, input:not([type="hidden"], [type="checkbox"],'
                                        + ' [type="radio"], [type="range"]), select, textarea, .copylc-library-categories > a')];
                                    return current.endsWith(`${Number((alpha * 100).toFixed(1))}%, transparent)`)
                                        && nodes.filter((node) => node.getClientRects().length).every((node) => {
                                            const style = getComputedStyle(node);
                                            const inherited = style.getPropertyValue('--copylc-inline-backdrop').trim() === 'none';
                                            const channels = style.backgroundColor.match(/[\d.]+/g)?.map(Number);
                                            return (inherited || value === 0 || value === 1 ? style.backdropFilter === 'none'
                                                : Math.abs(Number(style.backdropFilter.match(/blur\(([\d.]+)px\)/)?.[1]) - blur) < 0.001)
                                            && (!channels || (channels[3] ?? 1) <= alpha + 0.005);
                                        });
                                }, { value: opacity, blur: expectedBlur, alpha: expectedAlpha }).catch(async (error) => {
                                    console.log(JSON.stringify({ path, theme, width, zoom, opacity,
                                        controls: await controls.evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length)
                                            .map((node) => ({ tag: node.tagName, classes: node.className,
                                                background: getComputedStyle(node).backgroundColor,
                                                filter: getComputedStyle(node).backdropFilter }))) }));
                                    throw error;
                                });
                                const snapshot = await controls.evaluateAll((nodes) => {
                                    const visible = nodes.filter((node) => node.getClientRects().length
                                        && getComputedStyle(node).visibility !== 'hidden');
                                    return { width: innerWidth, document: document.documentElement.scrollWidth,
                                        controls: visible.map((node) => {
                                            const style = getComputedStyle(node);
                                            let parentFilter = false;
                                            for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                                                if (getComputedStyle(parent).backdropFilter !== 'none') {
                                                    parentFilter = true;
                                                    break;
                                                }
                                            }
                                            return { tag: node.tagName, classes: node.className, background: style.backgroundColor,
                                                filter: style.backdropFilter, text: style.color, opacity: style.opacity,
                                                parentFilter };
                                        }) };
                                });
                                assert.ok(snapshot.document <= snapshot.width + 1, JSON.stringify({ path, zoom, width, snapshot }));
                                assert.ok(snapshot.controls.length > 0);
                                const surfaces = await cards.evaluateAll((nodes) => nodes.map((node) => ({
                                    classes: node.className,
                                    filter: getComputedStyle(node).backdropFilter,
                                    nested: node.matches('.section') && !!node.parentElement.closest(
                                        '.section, .copylc-pane, .copylc-home__aside, .copylc-profile__sidebar, '
                                        + '.copylc-problem-description, .copylc-discussions'),
                                })));
                                if (path !== '/login') assert.ok(surfaces.length > 0);
                                for (const surface of surfaces) {
                                    if (surface.nested || opacity === 0 || opacity === 1) assert.equal(surface.filter, 'none');
                                    else {
                                        assert.ok(Math.abs(Number(surface.filter.match(/blur\(([\d.]+)px\)/)?.[1])
                                            - expectedBlur) < 0.001, JSON.stringify(surface));
                                    }
                                }
                                for (const control of snapshot.controls) {
                                    if (control.parentFilter || opacity === 0 || opacity === 1) {
                                        assert.equal(control.filter, 'none', JSON.stringify(control));
                                    } else {
                                        assert.ok(Math.abs(Number(control.filter.match(/blur\(([\d.]+)px\)/)?.[1])
                                            - expectedBlur) < 0.001, JSON.stringify(control));
                                    }
                                    const channels = control.background.match(/[\d.]+/g)?.map(Number);
                                    if (channels) assert.ok((channels[3] ?? 1) <= expectedAlpha + 0.005, JSON.stringify(control));
                                }
                                assert.equal(await first.evaluate((node) => getComputedStyle(node).color), foreground);
                                assert.deepEqual(await first.boundingBox(), original);
                                results.push({ path, theme, zoom, viewport: { width, height }, edge, opacity, surfaces, snapshot });
                            }
                            await first.focus();
                            assert.notEqual(await first.evaluate((node) => getComputedStyle(node).outlineStyle), 'none');
                            assert.deepEqual(errors, []);
                            if (width === 1440 && zoom === 1 && path === '/p') {
                                await driver.evaluate(() => localStorage.setItem('copylc-ui/component-background-opacity', '0.42'));
                                await page.waitForFunction(() => document.documentElement.style
                                    .getPropertyValue('--copylc-material-raised').endsWith('14.5%, transparent)'));
                                await page.screenshot({ path: resolve(artifacts, `${theme}-library.png`) });
                            }
                            if (width === 1440 && zoom === 1 && path === '/login') {
                                await driver.evaluate(() => localStorage.setItem('copylc-ui/component-background-opacity', '0.7'));
                                const trigger = page.locator('[data-dropdown-target="#menu-footer-lang"]');
                                await trigger.hover();
                                const language = page.locator('#menu-footer-lang .menu__link').first();
                                await language.waitFor({ state: 'visible' });
                                await page.waitForFunction((blur) => {
                                    const link = document.querySelector('#menu-footer-lang .menu__link');
                                    const filter = getComputedStyle(link.closest('.drop')).backdropFilter;
                                    return Math.abs(Number(filter.match(/blur\(([\d.]+)px\)/)?.[1]) - blur) < 0.001
                                        && getComputedStyle(link).backdropFilter === 'none';
                                }, themes[theme].material.blur);
                                await page.waitForFunction(() => getComputedStyle(
                                    document.querySelector('#menu-footer-lang').closest('.drop')).opacity === '1');
                                await page.screenshot({ path: resolve(artifacts, `${theme}-language-menu.png`) });
                            }
                            await page.close();
                        }
                    }
                }
            }
        } finally {
            writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
            await context.close();
        }
    });

test('painted frost survives card and menu fades and a moving dynamic navigation', { timeout: 90000 }, async () => {
    const browser = await chromium.launch({ channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
        const page = await context.newPage();
        await page.addInitScript(() => {
            localStorage.setItem('copylc-ui/component-background-opacity', '0.3');
            localStorage.setItem('copylc-ui/dynamic-navigation', 'true');
            localStorage.setItem('copylc-ui/navigation-opacity', '0.5');
        });
        await page.goto(new URL('/p', base).href);
        const card = page.locator('.copylc-library-item').first();
        const header = page.locator('.copylc-header');
        await card.waitFor();
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-phase'));
        await card.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {}))));
        await page.addStyleTag({ content: `body { background-image: repeating-linear-gradient(90deg,
            var(--lc-text) 0 8px, var(--lc-background) 8px 16px) !important; }
            .copylc-bubble-background { visibility: hidden !important; }
            .copylc-header::after { visibility: hidden !important; }` });
        const verifyPixels = async (target, selector, name, frosted = true) => {
            const box = await target.boundingBox();
            assert.ok(box);
            const clip = { x: Math.round(box.x + box.width / 2 - 16), y: Math.round(box.y + box.height / 2 - 4), width: 32, height: 8 };
            const filtered = await page.screenshot({ clip });
            const clear = await page.addStyleTag({ content: `${selector} { backdrop-filter: none !important; }` });
            try {
                const unfiltered = await page.screenshot({ clip });
                assert.equal(!filtered.equals(unfiltered), frosted, `${name} backdrop pixels`);
                writeFileSync(resolve(artifacts, `${name}-frosted.png`), filtered);
                writeFileSync(resolve(artifacts, `${name}-clear.png`), unfiltered);
            } finally { await clear.evaluate((element) => element.remove()); }
        };
        await card.evaluate((element) => { element.style.opacity = '0.5'; });
        await verifyPixels(card, '.copylc-library-item', 'card-half-fade');
        await card.evaluate((element) => { element.style.removeProperty('opacity'); });
        const driver = await context.newPage();
        await driver.goto(new URL('/login', base).href);
        for (const [value, blur, alpha] of [[0.5, 'blur(16px)', 0.214], [0.3, 'blur(9.6px)', 0.083], [0.1, 'blur(3.2px)', 0], [0, 'none', 0]]) {
            await driver.evaluate((opacity) => localStorage.setItem('copylc-ui/component-background-opacity', String(opacity)), value);
            await page.waitForFunction((filter) => {
                const style = getComputedStyle(document.querySelector('.copylc-library-item'));
                return filter === 'none' ? style.backdropFilter === filter : style.backdropFilter.startsWith(filter)
                    && style.backdropFilter.includes('#copylc-component-frost-edge');
            }, blur);
            const tint = await card.evaluate((element) => getComputedStyle(element).backgroundColor);
            assert.ok(Math.abs(Number(tint.match(/[\d.]+/g)[3]) - alpha) < 0.0001);
            await verifyPixels(card, '.copylc-library-item', `card-slider-${value * 100}`, value > 0);
        }
        await driver.evaluate(() => localStorage.setItem('copylc-ui/component-background-opacity', '0.3'));
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.copylc-library-item')).backdropFilter !== 'none');
        await driver.close();
        const cardBox = await card.boundingBox();
        const edgeClip = { x: Math.round(cardBox.x + cardBox.width / 2 - 16), y: Math.ceil(cardBox.y), width: 32, height: 20 };
        const feathered = await page.screenshot({ clip: edgeClip });
        const clearCard = await page.addStyleTag({ content: '.copylc-library-item { backdrop-filter: none !important; }' });
        const clearEdge = await page.screenshot({ clip: edgeClip });
        await clearCard.evaluate((element) => element.remove());
        const differences = await page.evaluate(async (screens) => {
            const decode = async (data) => {
                const response = await fetch(`data:image/png;base64,${data}`);
                const bitmap = await createImageBitmap(await response.blob());
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                const drawing = canvas.getContext('2d');
                drawing.drawImage(bitmap, 0, 0);
                bitmap.close();
                return drawing.getImageData(0, 0, canvas.width, canvas.height);
            };
            const [frosted, clear] = await Promise.all(screens.map(decode));
            return [0, 2, 4, 6, 8, 10, 12, 16].map((row) => {
                const start = row * frosted.width * 4;
                return frosted.data.slice(start, start + frosted.width * 4)
                    .reduce((sum, value, index) => sum + Math.abs(value - clear.data[start + index]), 0) / (frosted.width * 4);
            });
        }, [feathered, clearEdge].map((png) => png.toString('base64')));
        const fullFrost = differences.at(-1);
        const strengths = differences.map((value) => value / fullFrost);
        assert.ok(fullFrost > 10 && strengths[0] < 0.1 && strengths[1] > 0.06
            && strengths.slice(1, 5).every((value, index) => value > strengths[index] + 0.08)
            && strengths[5] > 0.85 && strengths[6] > 0.96, JSON.stringify(strengths));
        writeFileSync(resolve(artifacts, 'card-frost-edge-strengths.json'), JSON.stringify(strengths));
        writeFileSync(resolve(artifacts, 'card-frost-edge.png'), feathered);
        const handle = page.locator('[data-copylc-nav-drag]');
        const point = await handle.boundingBox();
        await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
        await page.mouse.down();
        await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2 + 45, { steps: 4 });
        try {
            await page.waitForFunction(() => document.documentElement.hasAttribute('data-copylc-nav-dragging'));
            assert.equal(await header.evaluate((element) => getComputedStyle(element).opacity), '1');
            await verifyPixels(header, '.copylc-header::before', 'navigation-during-drag');
        } finally { await page.mouse.up(); }
        await page.locator('[data-dropdown-target="#menu-footer-lang"]').hover();
        const menu = page.locator('.drop').filter({ has: page.locator('#menu-footer-lang') });
        await menu.waitFor();
        await page.waitForFunction(() => document.querySelector('#menu-footer-lang').closest('.drop').classList.contains('drop-after-open'));
        await menu.evaluate((element) => {
            element.style.transition = 'none';
            element.style.opacity = '0.5';
        });
        await verifyPixels(menu, '.drop:has(#menu-footer-lang)', 'language-menu-half-fade');

        for (const [path, selector, label] of [
            ['/', '.copylc-feature', 'home-feature'],
            ['/p/P1000', '.copylc-problem-description', 'problem-description'],
            ['/user/1', '.copylc-profile__sidebar', 'profile-sidebar'],
            ['/ranking', '.section:has(.copylc-ranking-scroll)', 'ranking-card'],
            ['/login', 'input[name="uname"]', 'login-input'],
        ]) {
            assert.equal((await page.goto(new URL(path, base).href)).status(), 200);
            await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-phase')
                && !document.documentElement.hasAttribute('data-copylc-page-swap'));
            const surface = page.locator(selector).first();
            await surface.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished.catch(() => {}))));
            await page.addStyleTag({ content: `body { background-image: repeating-linear-gradient(90deg,
                var(--lc-text) 0 8px, var(--lc-background) 8px 16px) !important; }
                .copylc-bubble-background { visibility: hidden !important; }` });
            assert.equal(await surface.evaluate((node) => getComputedStyle(node.closest('#copylc-main, .immersive--content'))
                .viewTransitionName), 'none');
            await verifyPixels(surface, selector, label);
        }
    } finally { await browser.close(); }
});
