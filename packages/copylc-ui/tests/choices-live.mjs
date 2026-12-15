import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, configuredColor, fixture, launchBrowser, replaceNavigation, root, settleNavigation } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-choices-live');
mkdirSync(artifacts, { recursive: true });
async function ready() {
    const deadline = Date.now() + 180000;
    while (true) {
        try {
            if ((await fetch(new URL('/p/P1000', base), { signal: AbortSignal.timeout(5000) })).status === 200) break;
        } catch (error) {
            if (Date.now() >= deadline) throw error;
        }
        assert.ok(Date.now() < deadline, 'Hydro did not become ready within 180 seconds');
        await new Promise((done) => setTimeout(done, 1000));
    }
}

test('deployed page tabs animate and stay usable at native browser zoom across themes and dock edges', async () => {
    await ready();
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const modes = [
            { width: 1440, height: 900, edge: 'top' },
            { width: 768, height: 900, edge: 'left' },
            { width: 390, height: 900, edge: 'bottom' },
            { width: 320, height: 900, edge: 'top' },
            { width: 900, height: 390, edge: 'right' },
        ];
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            assert.equal(await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const theme of ['light', 'dark']) {
                for (const mode of modes) {
                    for (const path of ['/user/2', '/status']) {
                        const page = await context.newPage();
                        await page.setViewportSize({ width: mode.width, height: mode.height });
                        const signedInFixture = path === '/user/2';
                        await page.addInitScript(({ selected, edge }) => {
                            localStorage.setItem('copylc-ui/theme', selected);
                            localStorage.setItem('copylc-ui/navigation-edge', edge);
                        }, { selected: theme, edge: mode.edge });
                        if (signedInFixture) {
                            await page.route(new URL(path, base).href, async (route) => {
                                const response = await route.fetch();
                                await route.fulfill({ response, body: replaceNavigation(await response.text(), fixture()) });
                            });
                        }
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        assert.equal((await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' })).status(), 200);
                        const tabs = page.locator('.section__tab-header [data-tab-index]');
                        await page.locator('.copylc-tab-content').waitFor({ state: 'attached' });
                        await page.evaluate(() => document.fonts.ready);
                        const count = await tabs.count();
                        assert.ok(count >= 2);
                        const measurements = [];
                        for (const index of [count - 1, 0, 1]) {
                            await tabs.nth(index).focus();
                            await page.keyboard.press('Enter');
                            const geometry = await page.evaluate(async () => {
                                const content = document.querySelector('.copylc-tab-content');
                                const marker = document.querySelector('.section__tab-header .copylc-choice-indicator');
                                const animations = content.getAnimations({ subtree: true });
                                for (const animation of animations) {
                                    animation.pause();
                                    animation.currentTime = animation.effect.getTiming().duration / 2;
                                }
                                const middleHeight = content.getBoundingClientRect().height;
                                const frames = animations.map((animation) => animation.effect.getKeyframes());
                                for (const animation of [...animations, ...marker.getAnimations()]) animation.finish();
                                await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
                                await new Promise(requestAnimationFrame);
                                const active = document.querySelector('.section__tab-header [aria-selected="true"]');
                                const bounds = (element) => element.getBoundingClientRect().toJSON();
                                return { innerWidth, dpr: devicePixelRatio, cssZoom: getComputedStyle(document.documentElement).zoom,
                                    documentWidth: document.documentElement.scrollWidth, marker: bounds(marker), active: bounds(active),
                                    header: bounds(marker.parentElement), content: bounds(content), middleHeight, frames,
                                    explicitHeight: content.style.height, hidden: [...content.children].filter((panel) => panel.inert).length,
                                    focused: active === document.activeElement, outline: getComputedStyle(active).outlineStyle,
                                    selected: active.dataset.tabIndex, theme: document.documentElement.dataset.mantineColorScheme };
                            });
                            assert.ok(Math.abs(geometry.innerWidth - mode.width / zoom) <= 1);
                            assert.equal(geometry.cssZoom, '1');
                            assert.equal(geometry.theme, theme);
                            assert.ok(geometry.documentWidth <= geometry.innerWidth, JSON.stringify({ path, mode, zoom, geometry }));
                            assert.ok(Math.abs(geometry.marker.left - geometry.active.left) < 1);
                            assert.ok(Math.abs(geometry.marker.top - geometry.active.top) < 1);
                            assert.ok(Math.abs(geometry.marker.width - geometry.active.width) < 1);
                            assert.equal(geometry.explicitHeight, '');
                            assert.equal(geometry.hidden, count - 1);
                            assert.equal(geometry.focused, true);
                            assert.notEqual(geometry.outline, 'none');
                            assert.equal(geometry.selected, String(index));
                            assert.ok(geometry.frames.some((frames) => frames.some((frame) => frame.transform?.includes('translateY'))));
                            measurements.push(geometry);
                        }
                        await page.keyboard.press('End');
                        await page.keyboard.press('Home');
                        await page.waitForFunction(() => !document.querySelector('.copylc-tab-changing'));
                        assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
                        await page.emulateMedia({ reducedMotion: 'reduce' });
                        await page.keyboard.press('End');
                        assert.equal(await page.locator('.copylc-tab-content')
                            .evaluate((element) => element.getAnimations({ subtree: true }).length), 0);
                        assert.equal(await tabs.last().getAttribute('aria-selected'), 'true');
                        if ((mode.width === 1440 && zoom === 1) || (mode.width === 390 && zoom === 2)) {
                            await tabs.last().scrollIntoViewIfNeeded();
                            const session = await context.newCDPSession(page);
                            const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                            writeFileSync(resolve(artifacts, `${path.slice(1).replace('/', '-')}-${mode.width}-${theme}-${zoom}.png`),
                                Buffer.from(capture.data, 'base64'));
                            await session.detach();
                        }
                        assert.deepEqual(errors, [], `${path} ${theme} ${mode.width} ${zoom}`);
                        results.push({ path, browser: 'Edge', ...mode, zoom, theme, signedInFixture, measurements, errors });
                        await page.close();
                    }
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Page tabs: ${results.length} deployed layouts passed at native 100%/200% zoom, both themes and all dock edges.`);
    } finally { await context.close(); }
});

test('deployed problem language tabs preserve the original page loading', async () => {
    await ready();
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'language-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block', locale: 'zh-CN',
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
            for (const [width, height] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]]) {
                for (const theme of ['light', 'dark']) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    const requests = [];
                    const errors = [];
                    page.on('request', (request) => {
                        if (request.url().includes('/p/P1000')) requests.push({ url: request.url(), type: request.resourceType() });
                    });
                    page.on('pageerror', (error) => errors.push(error.message));
                    await page.addInitScript((selected) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        const original = document.startViewTransition.bind(document);
                        window.choiceTransitions = [];
                        document.startViewTransition = (...args) => {
                            const transition = original(...args);
                            transition.ready.then(() => window.choiceTransitions.push({
                                old: getComputedStyle(document.documentElement, '::view-transition-old(copylc-choice-content)').animationName,
                                incoming: getComputedStyle(document.documentElement, '::view-transition-new(copylc-choice-content)').animationName,
                            })).catch(() => {});
                            return transition;
                        };
                    }, theme);
                    await page.goto(new URL('/p/P1000', base).href);
                    await page.locator('.section__tab-header .copylc-choice-indicator').waitFor({ state: 'attached' });
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    await page.waitForFunction(() => !!document.documentElement.style.getPropertyValue('--copylc-nav-height'));
                    await page.evaluate(() => document.fonts.ready);
                    await settleNavigation(page);
                    const tabs = await page.locator('.section__tab-header [data-lang]').evaluateAll((elements) => elements.map((element) => ({
                        language: element.dataset.lang, selected: element.getAttribute('aria-selected'),
                    })));
                    const next = tabs.find((tab) => tab.selected === 'false');
                    assert.ok(next);
                    assert.equal(await page.locator('.copylc-problem-languages [aria-selected="true"]').getAttribute('data-lang'),
                        await page.locator('html').getAttribute('lang'));
                    const loaded = page.waitForResponse((response) => response.url().includes('pjax=1') && response.status() === 200);
                    await page.locator(`[data-lang="${next.language}"]`).focus();
                    await page.keyboard.press('Enter');
                    await page.waitForURL((url) => url.searchParams.get('lang') === next.language);
                    await loaded;
                    await page.waitForFunction(() => window.choiceTransitions.length === 1);
                    await page.waitForFunction(() => !document.querySelector('.problem-content').getAnimations({ subtree: true })
                        .some((animation) => animation.playState === 'running'));
                    const transitions = await page.evaluate(() => window.choiceTransitions);
                    assert.equal(requests.filter((request) => request.type === 'document').length, 1);
                    assert.equal(requests.filter((request) => request.type === 'xhr').length, 1);
                    assert.ok(requests.some((request) => request.url.includes('pjax=1')));
                    assert.deepEqual(transitions, [{ old: 'copylc-choice-out', incoming: 'copylc-choice-in' }]);
                    assert.equal(await page.locator(`[data-lang="${next.language}"]`).getAttribute('aria-selected'), 'true');
                    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                    const geometry = await page.locator('.copylc-problem-languages').evaluate((element) => {
                        const header = element.querySelector('.section__tab-header');
                        const active = header.querySelector('[aria-selected="true"]');
                        const marker = header.querySelector('.copylc-choice-indicator');
                        const rect = (node) => node.getBoundingClientRect().toJSON();
                        return { width: innerWidth, height: innerHeight, cssZoom: getComputedStyle(document.documentElement).zoom,
                            header: rect(header), active: rect(active), marker: rect(marker),
                            border: getComputedStyle(header).borderColor, borderWidth: getComputedStyle(header).borderLeftWidth,
                            padding: getComputedStyle(header).padding, focus: getComputedStyle(active).outlineStyle,
                            items: [...header.querySelectorAll('[data-lang]')].map((node) => ({
                                rect: rect(node), clipped: node.scrollWidth > node.clientWidth, text: node.textContent.trim(),
                            })), theme: document.documentElement.dataset.mantineColorScheme };
                    });
                    assert.equal(geometry.borderWidth, '1px');
                    assert.equal(geometry.padding, '4px');
                    assert.equal(geometry.border, await configuredColor(page, theme, '--lc-input-border'));
                    assert.equal(geometry.theme, theme);
                    assert.equal(geometry.cssZoom, '1');
                    assert.ok(Math.abs(geometry.width - width / zoom) <= 1);
                    assert.ok(Math.abs(geometry.marker.left - geometry.active.left) < 1, JSON.stringify(geometry));
                    assert.ok(Math.abs(geometry.marker.top - geometry.active.top) < 1, JSON.stringify(geometry));
                    assert.ok(Math.abs(geometry.marker.width - geometry.active.width) < 1, JSON.stringify(geometry));
                    assert.notEqual(geometry.focus, 'none');
                    for (const item of geometry.items) {
                        assert.equal(item.clipped, false, JSON.stringify(item));
                        assert.ok(item.rect.left >= geometry.header.left && item.rect.right <= geometry.header.right, JSON.stringify(geometry));
                        assert.ok(item.rect.top >= geometry.header.top && item.rect.bottom <= geometry.header.bottom, JSON.stringify(geometry));
                    }
                    const protocol = await context.newCDPSession(page);
                    const capture = await protocol.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
                    writeFileSync(resolve(artifacts, `language-${width}-${height}-${theme}-${zoom}.png`), Buffer.from(capture.data, 'base64'));
                    await protocol.detach();
                    assert.deepEqual(errors, []);
                    results.push({ path: '/p/P1000', width, height, zoom, theme, geometry, requests, errors, transitions,
                        signedIn: false, responseFixture: false });
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'languages.json'), JSON.stringify(results, null, 2));
    } finally { await context.close(); }
});

test('deployed statement defaults follow the page language and unavailable copies use their stored order', async () => {
    await ready();
    const browser = await launchBrowser();
    const results = [];
    try {
        for (const locale of ['zh-CN', 'en-US', 'ko-KR']) {
            const context = await browser.newContext({ locale });
            const page = await context.newPage();
            try {
                assert.equal((await page.goto(new URL('/p/P1000', base).href)).status(), 200);
                await page.locator('.copylc-problem-languages .copylc-choice-indicator').waitFor({ state: 'attached' });
                const initial = await page.evaluate(() => {
                    const copies = JSON.parse(window.UiContext.pdoc.content);
                    return { locale: document.documentElement.lang, copies: Object.keys(copies),
                        selected: document.querySelector('.copylc-problem-languages .tab--active').dataset.lang,
                        text: document.querySelector('[data-fragment-id="problem-description"]').textContent,
                        descriptions: copies, ogLocale: document.querySelector('meta[property="og:locale"]')?.content };
                });
                const expected = initial.copies.includes(initial.locale) ? initial.locale : initial.copies[0];
                assert.equal(initial.selected, expected);
                assert.equal(initial.ogLocale, expected);
                const explicit = new URL('/p/P1000', base);
                explicit.searchParams.set('lang', expected);
                explicit.searchParams.set('pjax', '1');
                const fragmentResponse = await page.request.get(explicit.href, { headers: { Accept: 'application/json' } });
                assert.equal(fragmentResponse.status(), 200);
                const fragments = (await fragmentResponse.json()).fragments;
                const explicitText = await page.evaluate((items) => {
                    for (const item of items) {
                        const fragment = new DOMParser().parseFromString(item.html, 'text/html')
                            .querySelector('[data-fragment-id="problem-description"]');
                        if (fragment) return fragment.textContent;
                    }
                    return null;
                }, fragments);
                assert.equal(initial.text.trim(), explicitText.trim());
                const override = initial.copies.find((language) => language !== expected);
                assert.ok(override);
                const url = new URL('/p/P1000', base);
                url.searchParams.set('lang', override);
                assert.equal((await page.goto(url.href)).status(), 200);
                assert.equal(await page.locator('.copylc-problem-languages .tab--active').getAttribute('data-lang'), override);
                url.searchParams.set('lang', 'unavailable');
                assert.equal((await page.goto(url.href)).status(), 200);
                assert.equal(await page.locator('.copylc-problem-languages .tab--active').getAttribute('data-lang'), initial.copies[0]);
                results.push({ locale, effectiveLocale: initial.locale, copies: initial.copies, selected: expected, override,
                    fallback: initial.copies[0], ogLocale: initial.ogLocale, responseFixture: false, signedIn: false });
            } finally { await context.close(); }
        }
        writeFileSync(resolve(artifacts, 'language-defaults.json'), JSON.stringify(results, null, 2));
    } finally { await browser.close(); }
});
