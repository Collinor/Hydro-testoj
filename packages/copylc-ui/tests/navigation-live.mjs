import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { test } from 'node:test';
import {
    checkHorizontalCard, checkSidebarCard, checkSidebarReveal, chromium, environment, fixture, launchBrowser,
    packageRoot, PRIV, replaceNavigation, root, sampleNavigationTransition, settleNavigation, themes,
} from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-navigation-live');
mkdirSync(artifacts, { recursive: true });
const paths = ['/', '/p', '/p/P1000', '/user/1', '/login', '/record'];
const keys = { top: 'ArrowUp', left: 'ArrowLeft', bottom: 'ArrowDown', right: 'ArrowRight' };
const messages = loadYaml(readFileSync(resolve(packageRoot, 'locales/zh.yaml'), 'utf8'));

async function waitForNavigation(page) {
    await page.waitForFunction(() => {
        const label = document.querySelector('[data-copylc-theme-toggle]')?.getAttribute('aria-label');
        const key = document.documentElement.classList.contains('theme--dark') ? 'copylc.switchToLight' : 'copylc.switchToDark';
        return !!window.HydroExports?.i18n && label === window.HydroExports.i18n(key);
    });
}

test('deployed navigation paints as a complete bar while the runtime is still downloading', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'loading-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    const gate = () => {
        const control = {};
        control.promise = new Promise((done) => { control.resolve = done; });
        return control;
    };
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const [modeIndex, mode] of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }].entries()) {
                for (const signedInFixture of [false, true]) {
                    const page = await context.newPage();
                    await page.setViewportSize(mode);
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    const theme = modeIndex % 2 ? 'dark' : 'light';
                    const dynamic = modeIndex === 4;
                    const edge = modeIndex % 2 ? 'bottom' : 'top';
                    await page.addInitScript((value) => {
                        localStorage.setItem('copylc-ui/theme', value.theme);
                        localStorage.setItem('copylc-ui/navigation-edge', value.edge);
                        localStorage.setItem('copylc-ui/dynamic-navigation', String(value.dynamic));
                    }, { theme, edge, dynamic });
                    if (signedInFixture) {
                        await page.route(new URL('/p', base).href, async (route) => {
                            const response = await route.fetch();
                            const html = await response.text();
                            const links = html.match(/<div class="copylc-nav__links">[\s\S]*?<\/div>/)[0];
                            const template = fixture();
                            template._ = (key) => messages[key] || key;
                            await route.fulfill({ response, body: replaceNavigation(html, template)
                                .replace(/<div class="copylc-nav__links">[\s\S]*?<\/div>/, () => links) });
                        });
                    }
                    const requested = gate();
                    const runtime = gate();
                    await page.route('**/hydro-*.js*', async (route) => {
                        requested.resolve();
                        await runtime.promise;
                        await route.continue();
                    });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    const loading = page.goto(new URL('/p', base).href);
                    loading.catch(() => {});
                    try {
                        await requested.promise;
                        await page.waitForFunction(() => document.querySelector('[data-copylc-navigation]')?.hasAttribute('data-copylc-nav-ready'),
                            null, { timeout: 5000 });
                        const inspect = () => page.locator('.copylc-nav').evaluate((nav) => {
                            const selectors = ['.copylc-brand', '[data-copylc-nav-primary]', '.copylc-nav__account > a',
                                '.copylc-nav__account > details > summary', '.copylc-nav__utilities > *',
                                '.copylc-user-card', '[data-copylc-nav-drag]'];
                            return [...nav.querySelectorAll(selectors.join(','))].map((element) => {
                                const bounds = element.getBoundingClientRect();
                                const scroll = element.closest('.copylc-nav__items');
                                return { label: element.getAttribute('aria-label'), x: bounds.x, y: bounds.y,
                                    width: bounds.width, height: bounds.height,
                                    scrollable: !!scroll && scroll.scrollWidth > scroll.clientWidth,
                                    painted: element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
                                    hit: element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)) };
                            });
                        });
                        const before = await inspect();
                        const detail = JSON.stringify({ mode, zoom, signedInFixture, before });
                        assert.ok(before.length > 8 && before.every((item) => item.painted && (item.hit || item.scrollable)), detail);
                        assert.equal(await page.evaluate(() => !!window.HydroExports), false, detail);
                        await page.screenshot({ path: resolve(artifacts, `loading-${mode.width}-${zoom}-${signedInFixture}.png`) });
                        runtime.resolve();
                        assert.equal((await loading).status(), 200);
                        await waitForNavigation(page);
                        await settleNavigation(page);
                        const after = await inspect();
                        assert.equal(after.length, before.length, detail);
                        for (const [controlIndex, control] of after.entries()) {
                            for (const property of ['x', 'y', 'width', 'height']) {
                                assert.ok(Math.abs(control[property] - before[controlIndex][property]) <= 1,
                                    JSON.stringify({ mode, zoom, before, after }));
                            }
                            assert.equal(control.painted, true, detail);
                            assert.ok(control.hit || control.scrollable, detail);
                        }
                        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, detail);
                        const first = page.locator('[data-copylc-nav-primary]').first();
                        await first.focus();
                        assert.equal(await first.evaluate((element) => getComputedStyle(element).outlineStyle), 'solid');
                        assert.deepEqual(errors, []);
                        results.push({ mode, zoom, signedInFixture, theme, edge, dynamic, before, after });
                    } finally {
                        runtime.resolve();
                        await page.close();
                    }
                }
            }
        }
        console.log(`Navigation loading: ${results.length} layouts remain painted and fixed before and after runtime initialization.`);
    } finally {
        writeFileSync(resolve(artifacts, 'loading-results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});

test('deployed domain navigation shows the My Domains management menu only for SU users', async () => {
    const browser = await launchBrowser();
    try {
        for (const su of [false, true]) {
            for (const dynamic of [false, true]) {
                const page = await browser.newPage({ viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
                await page.addInitScript((enabled) => localStorage.setItem('copylc-ui/dynamic-navigation', String(enabled)), dynamic);
                await page.route(new URL('/', base).href, async (route) => {
                    const response = await route.fetch();
                    const context = fixture();
                    const original = context.handler.user.hasPriv;
                    context.handler.user.hasPriv = (privilege) => privilege === PRIV.PRIV_MOD_BADGE ? su : original(privilege);
                    const systemGet = context.model.system.get;
                    context.model.system.get = (key) => key === 'ui-default.domainNavigation' ? true : systemGet(key);
                    context.handler.user.domains = [];
                    await route.fulfill({ response, body: replaceNavigation(await response.text(), context) });
                });
                assert.equal((await page.goto(base)).status(), 200);
                await waitForNavigation(page);
                assert.equal(await page.locator('.copylc-domain').count(), su ? 1 : 0);
                if (su) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press('ArrowLeft');
                    await settleNavigation(page);
                    await page.locator('.copylc-domain summary').click();
                    assert.equal(await page.locator('.copylc-domain a').textContent(), 'Manage');
                    assert.equal(await page.locator('.copylc-domain a').getAttribute('href'), '/home_domain');
                    await page.keyboard.press('Escape');
                }
                assert.equal(await page.locator('.copylc-user-menu a[href="/home_domain"]').count(), 1);
                await page.close();
            }
        }
    } finally { await browser.close(); }
});

test('deployed glass opacity settings preserve rectangular navigation and save the dynamic endpoints', async () => {
    const browser = await launchBrowser();
    try {
        for (const theme of ['light', 'dark']) {
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
            await context.addInitScript((value) => {
                localStorage.setItem('copylc-ui/theme', value);
            }, theme);
            await context.route(new URL('/', base).href, async (route) => {
                const response = await route.fetch();
                const templateContext = fixture();
                templateContext._ = (key) => messages[key] || key;
                const body = replaceNavigation(await response.text(), templateContext)
                    .replace('</main>', `${environment.render('copylc/component-settings.html', templateContext)}</main>`);
                await route.fulfill({ response, body });
            });
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', (error) => errors.push(error.message));
            await page.goto(base);
            await waitForNavigation(page);
            const slider = page.locator('[data-copylc-navigation-opacity]');
            assert.equal(await slider.inputValue(), '100');
            assert.equal(await slider.isDisabled(), true);
            const rectangular = await page.locator('.copylc-header').evaluate((node) => getComputedStyle(node).cssText
                + [getComputedStyle(node).backgroundColor, getComputedStyle(node).boxShadow].join());
            await page.locator('[data-copylc-dynamic-navigation][value="true"]').check();
            assert.equal(await slider.isEnabled(), true);
            await slider.focus();
            await page.keyboard.press('Home');
            assert.equal(await slider.inputValue(), '0');
            await page.keyboard.press('End');
            assert.equal(await slider.inputValue(), '100');
            for (const edge of ['top', 'left']) {
                await page.locator('[data-copylc-nav-drag]').focus();
                await page.keyboard.press(keys[edge]);
                for (const value of ['100', '50', '0']) {
                    await slider.fill(value);
                    await settleNavigation(page);
                    assert.equal(await page.locator('[data-copylc-navigation-opacity-output]').textContent(), `${value}%`);
                    assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/navigation-opacity')), String(Number(value) / 100));
                    await page.screenshot({ path: resolve(artifacts, `opacity-${theme}-${edge}-${value}.png`) });
                }
            }
            const second = await context.newPage();
            await second.goto(base);
            await waitForNavigation(second);
            assert.equal(await second.locator('[data-copylc-navigation-opacity]').inputValue(), '0');
            await slider.fill('50');
            await second.waitForFunction(() => document.querySelector('[data-copylc-navigation-opacity]').value === '50');
            await page.locator('[data-copylc-dynamic-navigation][value="false"]').check();
            await page.bringToFront();
            await page.locator('[data-copylc-nav-drag]').focus();
            await page.keyboard.press(keys.top);
            await settleNavigation(page);
            assert.equal(await slider.count(), 1, `Settings disappeared at ${page.url()}`);
            assert.equal(await slider.isDisabled(), true);
            assert.equal(await page.locator('.copylc-header').evaluate((node) => getComputedStyle(node).cssText
                + [getComputedStyle(node).backgroundColor, getComputedStyle(node).boxShadow].join()), rectangular);
            await page.reload();
            await waitForNavigation(page);
            assert.equal(await slider.inputValue(), '50');
            assert.equal(await slider.isDisabled(), true);
            assert.deepEqual(errors, []);
            await context.close();
        }
    } finally { await browser.close(); }
});

test('deployed dynamic navigation supports native zoom, four edges, side avatars and single-line tooltips', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'dynamic-profile-')), {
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
                for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                    { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
                    for (const signedInFixture of [false, true]) {
                        const page = await context.newPage();
                        await page.setViewportSize(viewport);
                        await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                        await page.addInitScript((value) => {
                            localStorage.setItem('copylc-ui/theme', value);
                            localStorage.setItem('copylc-ui/dynamic-navigation', 'true');
                            localStorage.setItem('copylc-ui/navigation-edge', 'top');
                        }, theme);
                        if (signedInFixture) {
                            await page.route(new URL('/', base).href, async (route) => {
                                const response = await route.fetch();
                                const html = await response.text();
                                const links = html.match(/<div class="copylc-nav__links">[\s\S]*?<\/div>/);
                                assert.ok(links);
                                const templateContext = fixture();
                                templateContext._ = (key) => messages[key] || key;
                                const body = replaceNavigation(html, templateContext)
                                    .replace(/<div class="copylc-nav__links">[\s\S]*?<\/div>/, () => links[0])
                                    .replace('</main>', `${environment.render('copylc/component-settings.html', templateContext)}</main>`);
                                await route.fulfill({ response, body });
                            });
                        }
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        assert.equal((await page.goto(base)).status(), 200);
                        await waitForNavigation(page);
                        assert.equal(await page.locator('[data-copylc-theme-toggle]').getAttribute('title'), messages['copylc.switchToDark']);
                        for (const edge of ['top', 'bottom', 'left', 'right']) {
                            await page.locator('[data-copylc-nav-drag]').focus();
                            await page.keyboard.press(keys[edge]);
                            await page.keyboard.press('Escape');
                            await settleNavigation(page);
                            for (const opacity of [0, 0.5, 1]) {
                                await page.evaluate((value) => {
                                    localStorage.setItem('copylc-ui/navigation-opacity', String(value));
                                    window.dispatchEvent(new StorageEvent('storage', { key: 'copylc-ui/navigation-opacity',
                                        storageArea: localStorage, newValue: String(value) }));
                                }, opacity);
                                await settleNavigation(page);
                                assert.deepEqual(await page.locator('.copylc-header').evaluate((node) => ({
                                    surface: getComputedStyle(node, '::before').opacity,
                                    edge: getComputedStyle(node, '::after').opacity,
                                    controls: getComputedStyle(node.querySelector('.copylc-nav')).opacity,
                                })), { surface: opacity === 0 ? '0' : '1', edge: String(4 * opacity * (1 - opacity)), controls: '1' });
                                const backdrop = await page.locator('.copylc-header')
                                    .evaluate((node) => getComputedStyle(node, '::before').backdropFilter);
                                if (opacity === 0 || opacity === 1) assert.equal(backdrop, 'none');
                                else {
                                    assert.ok(Math.abs(Number(backdrop.match(/blur\(([\d.]+)px\)/)?.[1])
                                        - themes[theme].material.blur) < 0.001, backdrop);
                                }
                                if (opacity < 1) {
                                    const dimensions = await page.locator('.copylc-header').evaluate((node) => ({
                                        width: Math.round(Number.parseFloat(getComputedStyle(node).width)),
                                        height: Math.round(Number.parseFloat(getComputedStyle(node).height)),
                                        filterWidth: Number(document.querySelector('#copylc-navigation-glass').getAttribute('width')),
                                        filterHeight: Number(document.querySelector('#copylc-navigation-glass').getAttribute('height')),
                                        band: Number.parseFloat(getComputedStyle(node, '::after').paddingTop),
                                        radius: Number.parseFloat(getComputedStyle(node).borderTopLeftRadius),
                                    }));
                                    assert.equal(dimensions.filterWidth, dimensions.width);
                                    assert.equal(dimensions.filterHeight, dimensions.height);
                                    assert.equal(dimensions.band, dimensions.radius * 5 / 4);
                                    if (opacity === 0 && signedInFixture && ((zoom === 1 && viewport.width === 1440)
                                        || (zoom === 2 && viewport.width === 320))) {
                                        const screenshotName = `glass-wide-${theme}-${edge}-${viewport.width}-${zoom}.png`;
                                        await page.screenshot({ path: resolve(artifacts, screenshotName) });
                                    }
                                }
                            }
                            await page.locator('[data-copylc-nav-drag]').scrollIntoViewIfNeeded();
                            await settleNavigation(page);
                            const geometry = await page.evaluate(() => {
                                const header = document.querySelector('.copylc-header').getBoundingClientRect();
                                const user = document.querySelector('.copylc-user-card');
                                const handle = document.querySelector('[data-copylc-nav-drag]');
                                return { width: innerWidth, height: innerHeight,
                                    zoom: getComputedStyle(document.documentElement).zoom,
                                    header: header.toJSON(), overflow: document.documentElement.scrollWidth > innerWidth,
                                    labels: [...document.querySelectorAll('.copylc-nav__label')].map((node) => getComputedStyle(node).display),
                                    card: user?.getBoundingClientRect().toJSON(),
                                    body: user && getComputedStyle(user.querySelector('.copylc-user-card__body')).visibility,
                                    expand: getComputedStyle(document.querySelector('[data-copylc-nav-expand]')).display,
                                    focus: getComputedStyle(handle).outlineStyle,
                                    controls: [...document.querySelectorAll('.copylc-nav__utilities > a, .copylc-nav__utilities > button')]
                                        .map((node) => node.getBoundingClientRect().toJSON()),
                                    handle: handle.getBoundingClientRect().toJSON() };
                            });
                            const detail = JSON.stringify({ zoom, theme, viewport, signedInFixture, edge, geometry });
                            const handleHit = await page.locator('[data-copylc-nav-drag]').evaluate((node) => {
                                const bounds = node.getBoundingClientRect();
                                const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
                                return { matched: node.contains(hit), hit: hit?.outerHTML.slice(0, 500) };
                            });
                            assert.equal(geometry.zoom, '1', detail);
                            assert.equal(geometry.overflow, false, detail);
                            assert.equal(geometry.expand, 'none', detail);
                            assert.equal(geometry.focus, 'solid', detail);
                            assert.equal(handleHit.matched, true, `${detail}\n${JSON.stringify(handleHit)}`);
                            const side = edge === 'left' || edge === 'right';
                            const rectangles = [geometry.header, geometry.handle];
                            if (!side || geometry.height >= 390) rectangles.push(geometry.card);
                            for (const rectangle of rectangles.filter(Boolean)) {
                                assert.ok(rectangle.x >= 0 && rectangle.right <= geometry.width + 1, detail);
                                assert.ok(rectangle.y >= 0 && rectangle.bottom <= geometry.height + 1, detail);
                            }
                            assert.ok(geometry.labels.every((display) => display === 'none'), detail);
                            if (viewport.height === 900 && zoom === 1) {
                                for (const control of geometry.controls) {
                                    assert.ok(control.x >= geometry.header.x && control.right <= geometry.header.right, detail);
                                }
                            }
                            if (signedInFixture) {
                                assert.equal(geometry.body, side ? 'hidden' : 'visible', detail);
                                if (side && geometry.height >= 390) {
                                    assert.equal(geometry.card.width, 56, detail);
                                    assert.ok(geometry.card.bottom <= geometry.handle.y, detail);
                                    assert.ok(geometry.card.x >= geometry.header.x && geometry.card.right <= geometry.header.right, detail);
                                }
                            }
                            if (signedInFixture) assert.equal(geometry.controls.length, 3, detail);
                            for (const control of await page.locator('.copylc-nav__utilities > a, .copylc-nav__utilities > button').all()) {
                                await control.scrollIntoViewIfNeeded();
                                await settleNavigation(page);
                                const box = await control.boundingBox();
                                assert.ok(box.x >= 0 && box.x + box.width <= geometry.width + 1, detail);
                                assert.ok(box.y >= 0 && box.y + box.height <= geometry.height + 1, detail);
                                assert.equal(await control.evaluate((node) => {
                                    const bounds = node.getBoundingClientRect();
                                    return node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
                                }), true, detail);
                            }
                            const link = page.locator('.copylc-nav__links a').first();
                            await link.focus();
                            await settleNavigation(page);
                            const bubble = page.locator('#copylc-navigation-tooltip');
                            const bubbleBounds = await bubble.boundingBox();
                            const iconBounds = await link.locator('svg').boundingBox();
                            assert.ok(Math.abs(side ? bubbleBounds.y + bubbleBounds.height / 2 - iconBounds.y - iconBounds.height / 2
                                : bubbleBounds.x + bubbleBounds.width / 2 - iconBounds.x - iconBounds.width / 2) < 1,
                            `${detail}\n${JSON.stringify({ bubbleBounds, iconBounds })}`);
                            assert.equal(await bubble.evaluate((node) => node.matches(':popover-open')), true, detail);
                            assert.equal(await bubble.textContent(), await link.getAttribute('aria-label'));
                            assert.equal(await bubble.evaluate((node) => getComputedStyle(node).whiteSpace), 'nowrap');
                            assert.deepEqual(await bubble.evaluate((node) => {
                                const style = getComputedStyle(node);
                                return [style.overflowX, style.overflowY, style.textOverflow];
                            }), ['hidden', 'hidden', 'clip']);
                            await page.keyboard.press('Escape');
                            assert.equal(await bubble.evaluate((node) => node.matches(':popover-open')), false);
                            const label = await link.getAttribute('aria-label');
                            await link.evaluate((node, value) => node.setAttribute('aria-label', value), label.repeat(100));
                            await page.locator('[data-copylc-nav-drag]').focus();
                            await link.focus();
                            assert.equal(await bubble.textContent(), label.repeat(100));
                            assert.equal(await bubble.evaluate((node) => {
                                const range = document.createRange();
                                range.selectNodeContents(node);
                                const text = range.getBoundingClientRect();
                                const bounds = node.getBoundingClientRect();
                                return getComputedStyle(node).fontSize === '14px' && bounds.width > innerWidth
                                    && text.left >= bounds.left && text.right <= bounds.right
                                    && node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight;
                            }), true, detail);
                            await link.evaluate((node, value) => node.setAttribute('aria-label', value), label);
                            await page.keyboard.press('Escape');
                            await page.mouse.move(geometry.width - 1, geometry.height - 1);
                            await link.hover({ timeout: 3000 }).catch(async (error) => {
                                await page.screenshot({ path: resolve(artifacts, 'dynamic-hover-failure.png') });
                                throw new Error(`${detail}\n${JSON.stringify(await link.boundingBox())}\n${error.message}`);
                            });
                            assert.equal(await bubble.evaluate((node) => node.matches(':popover-open')), false);
                            await bubble.waitFor();
                            await page.mouse.move(geometry.width - 1, geometry.height - 1);
                            await page.keyboard.press('Escape');
                            if (signedInFixture) {
                                await page.locator('.copylc-user-card').scrollIntoViewIfNeeded();
                                if (side) {
                                    assert.equal(await page.locator('.copylc-user-card').evaluate((node) => {
                                        const bounds = node.getBoundingClientRect();
                                        const tools = node.closest('.copylc-nav__tools').getBoundingClientRect();
                                        return bounds.top >= tools.top - 1 && bounds.bottom <= tools.bottom + 1;
                                    }), true, detail);
                                }
                                await page.locator('.copylc-user-card').click();
                                await page.waitForFunction(() => document.querySelector('.copylc-user-menu .copylc-dropdown__menu')
                                    .matches(':popover-open'));
                                await settleNavigation(page);
                                await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                                const menu = await page.locator('.copylc-user-menu .copylc-dropdown__menu').boundingBox();
                                const menuDetail = `${detail}\n${JSON.stringify({ menu })}`;
                                assert.ok(menu.x >= 0 && menu.x + menu.width <= geometry.width + 1, menuDetail);
                                assert.ok(menu.y >= 0 && menu.y + menu.height <= geometry.height + 1, menuDetail);
                                await page.locator('.copylc-user-menu .copylc-dropdown__menu a').first().focus();
                                await page.keyboard.press('Escape');
                                assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), null);
                                assert.equal(await page.locator('.copylc-user-card').evaluate((node) => node === document.activeElement), true);
                                if (side) {
                                    assert.equal(await page.locator('.copylc-user-card__body').evaluate((node) => getComputedStyle(node).visibility),
                                        'hidden', detail);
                                    await page.locator('.copylc-user-card').hover();
                                    assert.equal(await page.locator('.copylc-user-card__body').evaluate((node) => getComputedStyle(node).visibility),
                                        'hidden', detail);
                                }
                            }
                            if (signedInFixture && zoom === 1 && viewport.width === 1440) {
                                await page.screenshot({ path: resolve(artifacts, `dynamic-${theme}-${edge}.png`) });
                            }
                            results.push({ zoom, theme, viewport, signedInFixture, edge, opacity: [0, 0.5, 1], geometry });
                        }
                        if (signedInFixture) {
                            const themeButton = page.locator('[data-copylc-theme-toggle]');
                            await themeButton.focus();
                            const dark = await page.locator('html').evaluate((node) => node.classList.contains('theme--dark'));
                            await page.keyboard.press('Enter');
                            assert.equal(await page.locator('html').evaluate((node) => node.classList.contains('theme--dark')), !dark);
                            assert.equal(await themeButton.getAttribute('title'), '切换主题');
                            assert.equal(await themeButton.getAttribute('aria-label'), '切换主题');
                            await page.keyboard.press('Enter');
                            assert.equal(await themeButton.getAttribute('title'), '切换主题');
                            const toggle = page.locator('[data-copylc-dynamic-navigation][value="true"]');
                            await toggle.focus();
                            await page.keyboard.press('ArrowLeft');
                            assert.equal(await page.locator('html').getAttribute('data-copylc-nav-dynamic'), 'false');
                            await page.keyboard.press('ArrowRight');
                            assert.equal(await page.locator('html').getAttribute('data-copylc-nav-dynamic'), 'true');
                            assert.deepEqual(await page.locator('.copylc-navigation-setting label span').allTextContents(), ['矩形', '灵动']);
                            assert.equal(await toggle.evaluate((node) => getComputedStyle(node.nextElementSibling).outlineStyle), 'solid');
                            if (zoom === 1 && viewport.width === 1440) {
                                await page.screenshot({ path: resolve(artifacts, `navigation-style-${theme}.png`) });
                            }
                        }
                        assert.deepEqual(errors, []);
                        await page.close();
                    }
                }
            }
        }
        writeFileSync(resolve(artifacts, 'dynamic-results.json'), JSON.stringify(results, null, 2));
        console.log(`Dynamic navigation: ${results.length} deployed layouts passed at native 100%/200% zoom.`);
    } finally { await context.close(); }
});

test('deployed rectangular navigation centers labels and logo margins at native zoom', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'fit-profile-')), {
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
                for (const mode of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                    { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
                    for (const signedInFixture of [false, true]) {
                        const page = await context.newPage();
                        await page.setViewportSize(mode);
                        if (zoom === 2) await page.emulateMedia({ reducedMotion: 'reduce' });
                        await page.addInitScript((value) => localStorage.setItem('copylc-ui/theme', value), theme);
                        if (signedInFixture) {
                            await page.route(new URL('/user/2', base).href, async (route) => {
                                const response = await route.fetch();
                                const html = await response.text();
                                const links = html.match(/<div class="copylc-nav__links">[\s\S]*?<\/div>/);
                                assert.ok(links);
                                const body = replaceNavigation(html, fixture())
                                    .replace(/<div class="copylc-nav__links">[\s\S]*?<\/div>/, () => links[0]);
                                await route.fulfill({ response, body });
                            });
                        }
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        assert.equal((await page.goto(new URL('/user/2', base).href)).status(), 200);
                        await waitForNavigation(page);
                        for (const edge of ['top', 'bottom']) {
                            await page.locator('[data-copylc-nav-drag]').focus();
                            await page.keyboard.press(keys[edge]);
                            await settleNavigation(page);
                            const geometry = await page.evaluate(() => {
                                const title = document.querySelector('.copylc-brand span');
                                const links = document.querySelector('.copylc-nav__links');
                                return { viewport: { width: innerWidth, height: innerHeight },
                                    zoom: getComputedStyle(document.documentElement).zoom,
                                    overflow: document.documentElement.scrollWidth > innerWidth,
                                    scroll: links.scrollWidth > links.clientWidth,
                                    icons: links.hasAttribute('data-copylc-nav-icons'),
                                    titleClipped: title.scrollWidth > title.clientWidth,
                                    titleHidden: getComputedStyle(title).visibility === 'hidden',
                                    titleDisplay: getComputedStyle(title).display,
                                    logo: document.querySelector('.copylc-brand svg').getBoundingClientRect().toJSON(),
                                    brand: document.querySelector('.copylc-brand').getBoundingClientRect().toJSON(),
                                    nav: document.querySelector('.copylc-nav').getBoundingClientRect().toJSON(),
                                    focus: getComputedStyle(document.activeElement).outlineStyle,
                                    links: [...links.querySelectorAll('a')].map((link) => {
                                        const label = link.querySelector('span');
                                        return { rect: link.getBoundingClientRect().toJSON(), clipped: label.scrollWidth > label.clientWidth,
                                            labelDisplay: getComputedStyle(label).display,
                                            iconDisplay: getComputedStyle(link.querySelector('svg')).display,
                                            primary: link.hasAttribute('data-copylc-nav-primary') };
                                    }) };
                            });
                            const detail = JSON.stringify({ mode, theme, zoom, signedInFixture, edge, geometry });
                            assert.equal(geometry.zoom, '1', detail);
                            assert.equal(geometry.overflow, false, detail);
                            assert.equal(geometry.scroll, false, detail);
                            assert.equal(geometry.titleDisplay, 'none', detail);
                            const primary = geometry.links.filter((link) => link.primary);
                            for (const row of Map.groupBy(primary, (link) => Math.round(link.rect.y)).values()) {
                                assert.ok(Math.abs((row[0].rect.left + row.at(-1).rect.right) / 2
                                    - geometry.viewport.width / 2) <= 1, detail);
                            }
                            const rowTop = geometry.logo.top - geometry.nav.top;
                            const rowBottom = geometry.brand.bottom - geometry.logo.bottom + geometry.brand.top - geometry.nav.top;
                            assert.ok(Math.abs(geometry.logo.left - rowTop) <= 1
                                && Math.abs(geometry.logo.left - rowBottom) <= 1, detail);
                            assert.equal(geometry.focus, 'solid', detail);
                            assert.ok(geometry.links.length > 0, detail);
                            for (const link of geometry.links) {
                                assert.equal(link.clipped, false, detail);
                                if (!geometry.icons) assert.ok(Math.abs(link.rect.y - geometry.links[0].rect.y) < 1, detail);
                                if (geometry.icons && link.primary) {
                                    assert.equal(link.labelDisplay, 'none', detail);
                                    assert.equal(link.iconDisplay, 'block', detail);
                                    assert.equal(link.rect.width, 44, detail);
                                }
                                assert.ok(link.rect.x >= 0 && link.rect.right <= geometry.viewport.width + 1, detail);
                            }
                            if (geometry.icons) {
                                const link = page.locator('[data-copylc-nav-primary]').first();
                                await link.focus();
                                const tooltip = page.locator('#copylc-navigation-tooltip');
                                assert.equal(await tooltip.evaluate((node) => node.matches(':popover-open')), true, detail);
                                assert.equal(await tooltip.textContent(), await link.getAttribute('aria-label'));
                                const bubble = await tooltip.boundingBox();
                                const icon = await link.locator('svg').boundingBox();
                                assert.ok(Math.abs(bubble.x + bubble.width / 2 - icon.x - icon.width / 2) <= 1, detail);
                                assert.equal(await tooltip.evaluate((node) => node.scrollWidth > node.clientWidth
                                    || node.scrollHeight > node.clientHeight), false, detail);
                                await page.keyboard.press('Escape');
                                assert.equal(await tooltip.evaluate((node) => node.matches(':popover-open')), false);
                            }
                            results.push({ mode, theme, zoom, signedInFixture, edge, geometry });
                        }
                        assert.deepEqual(errors, []);
                        if (mode.width === 320 || mode.width === 1440) {
                            const session = await context.newCDPSession(page);
                            const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                            const screenshot = `fit-${mode.width}-${theme}-${zoom}-${signedInFixture}.png`;
                            writeFileSync(resolve(artifacts, screenshot), Buffer.from(capture.data, 'base64'));
                        }
                        if (mode.height === 900 || zoom === 1) {
                            await page.emulateMedia({ reducedMotion: 'no-preference' });
                            for (const edge of ['left', 'right']) {
                                await page.locator('[data-copylc-nav-drag]').focus();
                                await page.keyboard.press(keys[edge]);
                                const reveal = await checkSidebarReveal(page);
                                results.push({ mode, theme, zoom, signedInFixture, edge, reveal });
                                if (signedInFixture && [1440, 320].includes(mode.width)) {
                                    await page.screenshot({ path: resolve(artifacts, `reveal-${mode.width}-${theme}-${zoom}-${edge}.png`) });
                                }
                            }
                        }
                        await page.close();
                    }
                }
            }
        }
        writeFileSync(resolve(artifacts, 'fit-results.json'), JSON.stringify(results, null, 2));
        console.log(`Navigation fit: ${results.filter((item) => item.geometry).length} horizontal layouts and `
            + `${results.filter((item) => item.reveal).length} sidebar reveals passed at native 100%/200% zoom.`);
        const existingOverflow = results.filter((item) => item.reveal?.before.overflow);
        if (existingOverflow.length) {
            console.log(`Profile content already overflowed before expansion in ${existingOverflow.length} `
                + 'sidebar layouts; expansion did not introduce overflow. See fit-results.json.');
        }
    } finally { await context.close(); }
});

async function dragTo(page, edge, width) {
    const handle = page.locator('[data-copylc-nav-drag]');
    await handle.hover();
    const bounds = await handle.boundingBox();
    const destinations = { top: [width / 2, 2], left: [2, 450], bottom: [width / 2, 898], right: [width - 2, 450] };
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(...destinations[edge], { steps: 6 });
    const state = await page.evaluate(() => {
        const control = document.querySelector('[data-copylc-nav-drag]');
        const rectangle = control.getBoundingClientRect();
        return { edge: document.documentElement.dataset.copylcNavEdge, dragging: document.documentElement.dataset.copylcNavDragging,
            handle: rectangle.toJSON(),
            hit: document.elementFromPoint(rectangle.x + rectangle.width / 2, rectangle.y + rectangle.height / 2)?.outerHTML,
            preview: document.querySelector('[data-copylc-nav-preview]').outerHTML };
    });
    assert.equal(await page.locator('[data-copylc-nav-preview]').isVisible(), true, JSON.stringify(state));
    assert.equal(await page.locator('[data-copylc-nav-preview]').getAttribute('data-edge'), edge, JSON.stringify(state));
    await page.mouse.up();
}

async function check(page, edge, width) {
    await settleNavigation(page);
    if (new URL(page.url()).pathname === '/p') {
        assert.equal(await page.locator('.copylc-rail').count(), 0, 'Problem library must not repeat site navigation');
        const library = await page.locator('.copylc-library').boundingBox();
        const main = await page.locator('.copylc-library__main').boundingBox();
        assert.equal(main.x, library.x, 'Problem list occupies the removed navigation column');
    }
    const geometry = await page.evaluate(() => {
        const bounds = (selector) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
        return {
            header: bounds('.copylc-header'), brand: bounds('.copylc-brand'), logo: bounds('.copylc-brand svg'),
            handle: bounds('[data-copylc-nav-drag]'), expand: bounds('[data-copylc-nav-expand]'),
            title: bounds('.copylc-brand span'), titleOpacity: getComputedStyle(document.querySelector('.copylc-brand span')).opacity,
            content: bounds('#panel') || bounds('.immersive--content'),
            width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth,
            labels: [...document.querySelectorAll('.copylc-nav__links .copylc-nav__label')].map((node) => getComputedStyle(node).opacity),
            icons: [...document.querySelectorAll('.copylc-nav__links svg')].map((node) => getComputedStyle(node).display),
        };
    });
    assert.equal(geometry.overflow, false, `${page.url()} ${edge} ${width}`);
    assert.ok(geometry.handle.width >= 30 && geometry.handle.height >= 36);
    if (edge === 'top' || edge === 'bottom') {
        assert.ok(Math.abs(edge === 'top' ? geometry.header.y : geometry.header.bottom - geometry.height) <= 1);
        assert.ok(geometry.title.width === 0 && geometry.handle.x > geometry.logo.right);
    } else {
        assert.ok(Math.abs(edge === 'left' ? geometry.header.x : geometry.header.right - geometry.width) <= 1);
        assert.equal(geometry.header.height, geometry.height);
        assert.equal(geometry.titleOpacity, '0');
        assert.ok(geometry.expand.bottom <= geometry.handle.y);
        assert.ok(geometry.labels.every((opacity) => opacity === '0'));
        assert.ok(geometry.icons.every((display) => display === 'block'));
        const opening = await sampleNavigationTransition(page);
        assert.ok(opening.duration > 0 && opening.before.width < opening.middle.width && opening.middle.width < opening.after.width);
        const expanded = await page.locator('.copylc-brand span').boundingBox();
        assert.ok(expanded.width > 0);
        const search = page.locator('.omnibar-toggle');
        if (await search.count()) {
            assert.equal(await search.locator('.copylc-nav__label').evaluate((node) => getComputedStyle(node).scale), '1');
        }
        const content = await page.locator('#panel, .immersive--content').first().boundingBox();
        assert.deepEqual({ x: content.x, y: content.y, width: content.width }, {
            x: geometry.content.x, y: geometry.content.y, width: geometry.content.width,
        }, 'Expanding overlays content without changing its position or available width');
        await page.locator('[data-copylc-theme-toggle]').focus();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Space');
        const closing = await sampleNavigationTransition(page);
        assert.ok(closing.duration > 0 && closing.before.width > closing.middle.width && closing.middle.width > closing.after.width);
        assert.deepEqual(closing.middle.content, closing.before.content);
        assert.deepEqual(closing.after.content, closing.before.content);
    }
    return geometry;
}

test('deployed navigation docks on all four edges without losing page, account or keyboard interactions', async () => {
    const browser = await launchBrowser();
    const results = [];
    try {
        for (const theme of ['light', 'dark']) {
            for (const width of [1440, 768, 390, 320]) {
                for (const path of paths) {
                    const page = await browser.newPage({ viewport: { width, height: 900 } });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    await page.addInitScript((value) => localStorage.setItem('copylc-ui/theme', value), theme);
                    const response = await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
                    assert.equal(response.status(), 200);
                    await waitForNavigation(page);
                    await page.evaluate(() => document.fonts.ready);
                    for (const [edge, key] of Object.entries(keys)) {
                        if (path === '/') await dragTo(page, edge, width);
                        else {
                            await page.locator('[data-copylc-nav-drag]').focus();
                            await page.keyboard.press(key);
                        }
                        await page.waitForFunction((value) => document.documentElement.dataset.copylcNavEdge === value, edge);
                        await page.evaluate(() => new Promise(requestAnimationFrame));
                        const geometry = await check(page, edge, width);
                        if (path === '/') {
                            await page.screenshot({ path: resolve(artifacts, `${theme}-${width}-${edge}.png`) });
                            if (edge === 'left' || edge === 'right') {
                                await page.locator('[data-copylc-nav-expand]').click();
                                await page.screenshot({ path: resolve(artifacts, `${theme}-${width}-${edge}-expanded.png`) });
                                await page.locator('[data-copylc-nav-expand]').click();
                            }
                        }
                        assert.deepEqual(errors, []);
                        results.push({ path, theme, width, edge, status: response.status(), title: await page.title(), geometry });
                    }
                    if (path === '/') {
                        await page.reload({ waitUntil: 'domcontentloaded' });
                        await waitForNavigation(page);
                        await page.waitForFunction(() => document.documentElement.dataset.copylcNavEdge === 'right');
                        await page.emulateMedia({ reducedMotion: 'reduce' });
                        await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
                        for (const [edge, key] of Object.entries(keys)) {
                            const handle = page.locator('[data-copylc-nav-drag]');
                            await handle.focus();
                            await page.keyboard.press(key);
                            if (edge === 'left' || edge === 'right') await page.locator('[data-copylc-nav-expand]').click();
                            const bounds = await page.locator('.copylc-header').boundingBox();
                            assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 900);
                            await handle.click();
                            await page.locator('#copylc-navigation-position').waitFor({ state: 'visible' });
                            await page.evaluate(() => new Promise(requestAnimationFrame));
                            const picker = await page.locator('#copylc-navigation-position').boundingBox();
                            assert.ok(picker.x >= 0 && picker.y >= 0 && picker.x + picker.width <= width && picker.y + picker.height <= 900);
                            await page.keyboard.press('Escape');
                        }
                        assert.deepEqual(errors, []);
                    }
                    await page.close();
                }
                const page = await browser.newPage({ viewport: { width, height: 900 } });
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await page.addInitScript((value) => localStorage.setItem('copylc-ui/theme', value), theme);
                await page.route(new URL('/', base).href, async (route) => {
                    const response = await route.fetch();
                    await route.fulfill({ response, body: replaceNavigation(await response.text(), fixture()) });
                });
                await page.goto(base, { waitUntil: 'domcontentloaded' });
                await waitForNavigation(page);
                for (const [edge, key] of Object.entries(keys)) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press(key);
                    if (edge === 'left' || edge === 'right') {
                        await checkSidebarCard(page);
                        await page.locator('[data-copylc-nav-expand]').click();
                        await checkSidebarCard(page);
                    }
                    const summary = page.locator('.copylc-user-card');
                    await summary.click();
                    const menu = page.locator('.copylc-user-menu .copylc-dropdown__menu');
                    await menu.waitFor({ state: 'visible' });
                    await page.evaluate(() => new Promise(requestAnimationFrame));
                    const bounds = await menu.boundingBox();
                    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 900);
                    await page.keyboard.press('Escape');
                    assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), null);
                    if (edge === 'left' || edge === 'right') {
                        assert.equal(await page.locator('[data-copylc-nav-expand]').getAttribute('aria-expanded'), 'true');
                        const clearance = await summary.evaluate((card) => {
                            const cardBounds = card.getBoundingClientRect();
                            const style = getComputedStyle(card);
                            const focus = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
                            return { left: cardBounds.left - focus, right: innerWidth - cardBounds.right - focus };
                        });
                        assert.ok(clearance.left >= 0 && clearance.right >= 0, JSON.stringify(clearance));
                    }
                    assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
                    await settleNavigation(page);
                    await page.screenshot({ path: resolve(artifacts, `account-${theme}-${width}-${edge}.png`) });
                    results.push({ fixture: true, theme, width, edge });
                }
                await page.emulateMedia({ reducedMotion: 'reduce' });
                await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
                for (const key of ['ArrowLeft', 'ArrowRight']) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press(key);
                    await checkSidebarCard(page);
                    await page.locator('[data-copylc-nav-expand]').click();
                    await checkSidebarCard(page);
                }
                assert.deepEqual(errors, []);
                await page.close();
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Navigation: ${results.filter((item) => !item.fixture).length} page layouts and `
            + `${results.filter((item) => item.fixture).length} account fixtures passed; home-page reload, zoom and reduced motion passed.`);
    } finally { await browser.close(); }
});

test('deployed pages retain saved icon positions while asynchronous UI loading is paused', async () => {
    const browser = await launchBrowser();
    const results = [];
    try {
        for (const width of [1440, 390]) {
            for (const edge of Object.keys(keys)) {
                const page = await browser.newPage({ viewport: { width, height: 900 } });
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await page.addInitScript((value) => {
                    localStorage.setItem('copylc-ui/navigation-edge', value);
                    const ready = new Promise((resolveReady) => { window.resumeCopyLCLoading = resolveReady; });
                    document.addEventListener('DOMContentLoaded', () => {
                        const load = window._hydroLoad;
                        window._hydroLoad = async () => {
                            window.copylcLoadingPaused = true;
                            await ready;
                            return load();
                        };
                    }, { once: true });
                }, edge);
                await page.goto(new URL('/p', base).href, { waitUntil: 'domcontentloaded' });
                await page.waitForFunction(() => window.copylcLoadingPaused);
                await page.evaluate(() => document.fonts.ready);
                const snapshot = () => page.evaluate(() => ({
                    edge: document.documentElement.dataset.copylcNavEdge,
                    header: document.querySelector('.copylc-header').getBoundingClientRect().toJSON(),
                    icons: [...document.querySelectorAll('.copylc-nav__links svg')].map((icon) => icon.getBoundingClientRect().toJSON()),
                }));
                const initial = await snapshot();
                assert.equal(initial.edge, edge);
                await page.evaluate(() => window.resumeCopyLCLoading());
                await waitForNavigation(page);
                await settleNavigation(page);
                const loaded = await snapshot();
                assert.deepEqual(loaded, initial, `No icon jump at ${edge} ${width}px`);
                assert.deepEqual(errors, []);
                results.push({ width, edge, initial, loaded });
                await page.close();
            }
        }
        writeFileSync(resolve(artifacts, 'initial-layout.json'), JSON.stringify(results, null, 2));
        console.log('Navigation: 8 deployed initial layouts stay fixed across delayed UI initialization.');
    } finally { await browser.close(); }
});

test('deployed horizontal cards stay fixed before and after hover, focus, menu and reload', async () => {
    const browser = await launchBrowser();
    const results = [];
    try {
        for (const width of [1440, 768, 390, 320]) {
            for (const theme of ['light', 'dark']) {
                const page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await page.addInitScript((value) => localStorage.setItem('copylc-ui/theme', value), theme);
                await page.route(new URL('/', base).href, async (route) => {
                    const response = await route.fetch();
                    await route.fulfill({ response, body: replaceNavigation(await response.text(), fixture()) });
                });
                for (const zoom of [1, 2]) {
                    for (const edge of ['top', 'bottom']) {
                        await page.goto(base, { waitUntil: 'domcontentloaded' });
                        await waitForNavigation(page);
                        await page.evaluate((value) => { document.documentElement.style.zoom = String(value); }, zoom);
                        if (zoom === 2) await page.emulateMedia({ reducedMotion: 'reduce' });
                        await page.locator('[data-copylc-nav-drag]').focus();
                        await page.keyboard.press(keys[edge]);
                        const geometry = await checkHorizontalCard(page);
                        const suffix = `${theme}-${width}-${edge}-${zoom}`;
                        await page.screenshot({ path: resolve(artifacts, `horizontal-collapsed-${suffix}.png`) });
                        await page.locator('.copylc-user-card').hover();
                        await settleNavigation(page);
                        await page.screenshot({ path: resolve(artifacts, `horizontal-expanded-${suffix}.png`) });
                        assert.equal((await page.reload({ waitUntil: 'domcontentloaded' })).status(), 200);
                        await waitForNavigation(page);
                        await page.evaluate((value) => { document.documentElement.style.zoom = String(value); }, zoom);
                        assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), edge);
                        await checkHorizontalCard(page);
                        results.push({ width, theme, edge, zoom, title: await page.title(), geometry });
                    }
                }
                assert.deepEqual(errors, []);
                await page.close();
            }
        }
        writeFileSync(resolve(artifacts, 'horizontal-card-results.json'), JSON.stringify(results, null, 2));
        console.log(`Horizontal cards: ${results.length} layouts passed, including hover, focus, menu, reload, zoom and reduced motion.`);
    } finally { await browser.close(); }
});
