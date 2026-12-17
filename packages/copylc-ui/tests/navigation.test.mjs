import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { load as loadYaml } from 'js-yaml';
import { after, before, test } from 'node:test';
import {
    checkHorizontalCard, checkSidebarCard, checkSidebarReveal, environment, fixture, launchBrowser, packageRoot, PRIV,
    root, sampleNavigationTransition, settleNavigation, styles, themeBoot, themes,
} from './helpers.mjs';

let browser;
let server;
let base;
const nodes = [
    'homepage', 'problem_main', 'training_main', 'contest_main', 'homework_main',
    'discussion_main', 'record_main', 'ranking', 'domain_dashboard', 'manage_dashboard',
];
const chinese = loadYaml(readFileSync(resolve(root, 'packages/hydrooj/locales/zh.yaml'), 'utf8'));
before(async () => {
    const compiled = await build({
        entryPoints: [resolve(packageRoot, 'frontend/copylc.ts')], bundle: true, write: false, format: 'iife',
        plugins: [{ name: 'navigation-api', setup(builder) {
            builder.onResolve({ filter: /^@hydrooj\/ui-default$/ }, () => ({ path: 'api', namespace: 'navigation-api' }));
            builder.onLoad({ filter: /.*/, namespace: 'navigation-api' }, () => ({ contents: 'module.exports = window.NavigationTestAPI;' }));
        } }],
    });
    const script = compiled.outputFiles[0].text;
    server = createServer((request, response) => {
        const guest = request.url.includes('guest');
        const context = fixture({ signedIn: !guest });
        const translated = request.url.includes('chinese');
        if (translated) context._ = (key) => chinese[key] || key;
        const original = context.handler.user.hasPriv;
        context.handler.user.hasPriv = (privilege) => privilege === PRIV.PRIV_REGISTER_USER || original(privilege);
        context.model.system.get = (key) => key === 'server.name' ? 'CopyLC Test' : key === 'server.login';
        context.overrideNav = nodes.map((name, index) => ({
            name, displayName: translated || index ? name : 'Home', args: { prefix: name }, checker: () => true,
        }));
        context.page_name = 'homepage';
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        const html = `<!doctype html><html class="copylc-ui theme--light hasjs"><head><script>${themeBoot}</script><style>${styles}</style></head>
            <body>${environment.render('partials/nav.html', context)}<button class="omnibar-toggle">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></svg></button>
            <div id="panel"><main class="main"><h1>Content</h1>
            ${environment.render('copylc/component-settings.html', context)}
            <p style="min-height:1800px">Page content</p></main></div><script>
            window.NavigationTestAPI = { i18n: (text) => text,
                AutoloadPage: class { constructor(name, initialize) { this.initialize = initialize; } },
                addPage: (entry) => { window.initializeNavigationTest = entry.initialize; } };
            ${script};${request.url.includes('deferred') ? '' : 'window.initializeNavigationTest();'}</script></body></html>`;
        if (request.url.includes('streamed')) {
            const split = html.indexOf('<div class="copylc-nav__account">');
            response.write(html.slice(0, split));
            setTimeout(() => response.end(html.slice(split)), 300);
        } else response.end(html);
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launchBrowser();
});
after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
});

async function open(options = {}) {
    const context = await browser.newContext({ viewport: { width: options.width || 1440, height: 900 }, hasTouch: !!options.touch });
    if (options.storageDenied) {
        await context.addInitScript(() => {
            Object.defineProperty(window, 'localStorage', { get() { throw new Error('denied'); } });
        });
    }
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${base}/${options.guest ? 'guest' : ''}${options.chinese ? '?chinese' : ''}`);
    return { context, page, errors };
}

async function dockWithPointer(page, edge) {
    const handle = page.locator('[data-copylc-nav-drag]');
    await handle.scrollIntoViewIfNeeded();
    const bounds = await handle.boundingBox();
    const viewport = page.viewportSize();
    const targets = {
        top: [viewport.width / 2, 2], left: [2, viewport.height / 2],
        bottom: [viewport.width / 2, viewport.height - 2], right: [viewport.width - 2, viewport.height / 2],
    };
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(...targets[edge], { steps: 8 });
    assert.equal(await page.locator('[data-copylc-nav-preview]').isVisible(), true);
    assert.equal(await page.locator('[data-copylc-nav-preview]').getAttribute('data-edge'), edge);
    await page.mouse.up();
    assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), edge);
    assert.equal(await page.locator('[data-copylc-nav-preview]').isVisible(), false);
    assert.equal(await page.locator('#copylc-navigation-position').evaluate((node) => node.matches(':popover-open')), false);
}

test('domain navigation is rendered only for SU users when enabled', () => {
    for (const signedIn of [false, true]) {
        for (const su of [false, true]) {
            for (const enabled of [false, true]) {
                const context = fixture({ signedIn });
                const original = context.handler.user.hasPriv;
                context.handler.user.hasPriv = (privilege) => privilege === PRIV.PRIV_MOD_BADGE ? su : original(privilege);
                context.handler.user.domains = [{ _id: 'system', name: 'Test Domain' }];
                context.model.system.get = (key) => key === 'ui-default.domainNavigation' ? enabled : false;
                const html = environment.render('partials/nav.html', context);
                const visible = signedIn && su && enabled;
                assert.equal(html.includes('copylc-dropdown copylc-domain'), visible);
                assert.equal(html.includes('href="/home_domain">Manage</a>'), visible);
                assert.equal(html.includes('href="/home_domain">My Domains</a>'), signedIn);
            }
        }
    }
});

test('dynamic opacity clears both endpoints and keeps frosting fixed without fading controls or losing edge refraction', async () => {
    const { page, context, errors } = await open();
    try {
        await page.locator('[data-copylc-dynamic-navigation][value="true"]').check();
        const slider = page.locator('[data-copylc-navigation-opacity]');
        const header = page.locator('.copylc-header');
        for (const value of ['100', '70', '50', '25', '0']) {
            await slider.fill(value);
            await settleNavigation(page);
            assert.deepEqual(await header.evaluate((node) => ({
                surface: getComputedStyle(node, '::before').opacity,
                edge: getComputedStyle(node, '::after').opacity,
                controls: getComputedStyle(node.querySelector('.copylc-nav')).opacity,
            })), { surface: value === '0' ? '0' : '1',
                edge: String(Number((4 * Number(value) / 100 * (1 - Number(value) / 100)).toFixed(6))), controls: '1' });
            const backgroundAlpha = await header.evaluate((node) => {
                const drawing = document.createElement('canvas').getContext('2d');
                drawing.fillStyle = getComputedStyle(node, '::before').backgroundColor;
                drawing.fillRect(0, 0, 1, 1);
                return drawing.getImageData(0, 0, 1, 1).data[3];
            });
            const expectedAlpha = 255 * Number(value) / 100;
            assert.ok(Math.abs(backgroundAlpha - expectedAlpha) <= 0.5,
                `Expected the nearest 8-bit alpha to ${expectedAlpha} at ${value}%, got ${backgroundAlpha}`);
            const filter = await header.evaluate((node) => getComputedStyle(node, '::before').backdropFilter);
            assert.ok((await header.locator('.copylc-nav__utilities > button, .copylc-nav__drag')
                .evaluateAll((elements) => elements.map((node) => getComputedStyle(node).backdropFilter))).every((backdrop) => backdrop === 'none'));
            if (value === '0' || value === '100') assert.equal(filter, 'none');
            else {
                const material = themes.light.material;
                assert.equal(filter, `blur(${material.blur}px) saturate(${material.saturation})`);
            }
        }
        assert.equal(await page.locator('#copylc-navigation-glass feDisplacementMap').count(), 1);
        const band = await header.evaluate((node) => Number.parseFloat(getComputedStyle(node, '::after').paddingTop));
        const originalBand = await header.evaluate((node) => Number.parseFloat(getComputedStyle(node).borderTopLeftRadius) / 4);
        assert.equal(band, originalBand * 5);
        await slider.fill('50');
        await page.addStyleTag({ content: `body { background: repeating-linear-gradient(135deg, var(--lc-text) 0px 2px,
            var(--lc-background) 2px 4px) !important; }
            .copylc-bubble-background, #panel, .copylc-nav, .copylc-nav * { visibility: hidden !important; }
            .copylc-header[data-frost-probe]::after { visibility: hidden !important; }
            .copylc-header[data-frost-disabled]::before { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
            .copylc-header[data-no-refraction]::after { backdrop-filter: none !important; }` });
        const bounds = await header.boundingBox();
        await header.evaluate((node) => node.setAttribute('data-frost-probe', ''));
        for (const value of ['0', '25', '50', '75', '100']) {
            await slider.evaluate((node, next) => {
                node.value = next;
                node.dispatchEvent(new Event('input', { bubbles: true }));
            }, value);
            await settleNavigation(page);
            const frosted = await page.screenshot({ clip: bounds });
            await header.evaluate((node) => node.setAttribute('data-frost-disabled', ''));
            const sharp = await page.screenshot({ clip: bounds });
            assert.equal(frosted.equals(sharp), value === '0' || value === '100', `Frosted pixels at ${value}%`);
            await header.evaluate((node) => node.removeAttribute('data-frost-disabled'));
        }
        await header.evaluate((node) => node.removeAttribute('data-frost-probe'));
        await slider.evaluate((node) => {
            node.value = '50';
            node.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await page.addStyleTag({ content: '.copylc-header::before { opacity: 0 !important; }' });
        for (const mode of ['glass', 'no-refraction', 'hidden']) {
            await header.evaluate((node, value) => {
                node.toggleAttribute('data-no-refraction', value === 'no-refraction');
                node.style.visibility = value === 'hidden' ? 'hidden' : 'visible';
            }, mode);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            const screenshot = await page.screenshot({ clip: bounds });
            await page.evaluate(async (data) => {
                const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
                const canvas = document.createElement('canvas');
                canvas.width = image.width;
                canvas.height = image.height;
                const drawing = canvas.getContext('2d');
                drawing.drawImage(image, 0, 0);
                window.navigationGlassSnapshots ||= [];
                window.navigationGlassSnapshots.push(drawing.getImageData(0, 0, canvas.width, canvas.height));
                image.close();
            }, screenshot.toString('base64'));
        }
        const pixels = await page.evaluate(({ width, previousWidth }) => {
            const [glass, flat, hidden] = window.navigationGlassSnapshots;
            let centerDifferences = 0;
            let edgeDifferences = 0;
            let widenedDifferences = 0;
            for (let row = 0; row < glass.height; row++) {
                for (let column = 0; column < glass.width; column++) {
                    const offset = (row * glass.width + column) * 4;
                    const inset = Math.min(row, glass.height - 1 - row, column, glass.width - 1 - column);
                    const central = inset > width + 1;
                    const different = (other) => [0, 1, 2].some((channel) => glass.data[offset + channel] !== other.data[offset + channel]);
                    if (central && different(hidden)) centerDifferences++;
                    if (!central && different(flat)) edgeDifferences++;
                    if (inset > previousWidth + 1 && inset < width - 1 && different(flat)) widenedDifferences++;
                }
            }
            return { centerDifferences, edgeDifferences, widenedDifferences };
        }, { width: band, previousWidth: originalBand });
        assert.equal(pixels.centerDifferences, 0, JSON.stringify(pixels));
        assert.ok(pixels.edgeDifferences > 0, JSON.stringify(pixels));
        assert.ok(pixels.widenedDifferences > 0, JSON.stringify(pixels));
        await page.addStyleTag({ content: `body { background: var(--lc-neutral-text) !important; }
            .copylc-header[data-no-reflection]::after { box-shadow: none !important; }` });
        for (const theme of ['light', 'dark']) {
            await page.evaluate((value) => {
                document.documentElement.classList.remove('theme--light', 'theme--dark');
                document.documentElement.classList.add(`theme--${value}`);
                window.navigationReflectionSnapshots = [];
            }, theme);
            for (const reflected of [true, false]) {
                await header.evaluate((node, value) => {
                    node.style.visibility = 'visible';
                    node.removeAttribute('data-no-refraction');
                    node.toggleAttribute('data-no-reflection', !value);
                }, reflected);
                await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                const screenshot = await page.screenshot({ clip: bounds });
                await page.evaluate(async (data) => {
                    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
                    const canvas = document.createElement('canvas');
                    canvas.width = image.width;
                    canvas.height = image.height;
                    const drawing = canvas.getContext('2d');
                    drawing.drawImage(image, 0, 0);
                    window.navigationReflectionSnapshots.push(drawing.getImageData(0, 0, canvas.width, canvas.height));
                    image.close();
                }, screenshot.toString('base64'));
            }
            const reflection = await page.evaluate((width) => {
                const [reflected, clear] = window.navigationReflectionSnapshots;
                let brightEdges = 0;
                let softEdges = 0;
                let centerDifferences = 0;
                for (let row = 0; row < reflected.height; row++) {
                    for (let column = 0; column < reflected.width; column++) {
                        const offset = (row * reflected.width + column) * 4;
                        const inset = Math.min(row, reflected.height - 1 - row, column, reflected.width - 1 - column);
                        const difference = reflected.data[offset] - clear.data[offset];
                        if (inset > width + 1 && difference !== 0) centerDifferences++;
                        if (inset < 3 && difference > 30) brightEdges++;
                        if (inset > 4 && inset < width - 1 && difference > 1 && difference < 30) softEdges++;
                    }
                }
                return { brightEdges, softEdges, centerDifferences };
            }, band);
            assert.ok(reflection.brightEdges > 0, JSON.stringify({ theme, reflection }));
            assert.ok(reflection.softEdges > 0, JSON.stringify({ theme, reflection }));
            assert.equal(reflection.centerDifferences, 0, JSON.stringify({ theme, reflection }));
        }
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('dynamic navigation persists, synchronizes tabs and keeps side avatars and utilities inside the dock with single-line tooltips', async () => {
    for (const guest of [false, true]) {
        const { context, page, errors } = await open({ guest });
        try {
            const toggle = page.locator('[data-copylc-dynamic-navigation][value="true"]');
            assert.equal(await toggle.isChecked(), false);
            await toggle.focus();
            await page.keyboard.press('Space');
            const second = await context.newPage();
            await second.goto(`${base}/${guest ? 'guest' : ''}`);
            assert.equal(await second.locator('[data-copylc-dynamic-navigation][value="true"]').isChecked(), true);
            for (const width of [1440, 768, 390, 320, 160]) {
                await page.setViewportSize({ width, height: 900 });
                for (const edge of ['left', 'right', 'bottom', 'top']) {
                    await dockWithPointer(page, edge);
                    await settleNavigation(page);
                    const geometry = await page.evaluate(() => {
                        const header = document.querySelector('.copylc-header').getBoundingClientRect();
                        const card = document.querySelector('.copylc-user-card');
                        return { overflow: document.documentElement.scrollWidth > innerWidth, scrollWidth: document.documentElement.scrollWidth,
                            bodyWidth: document.body.scrollWidth, mainWidth: document.querySelector('main').scrollWidth,
                            header: header.toJSON(), width: innerWidth, height: innerHeight,
                            labels: [...document.querySelectorAll('.copylc-nav__label')].map((label) => getComputedStyle(label).display),
                            card: card?.getBoundingClientRect().toJSON(),
                            handle: document.querySelector('[data-copylc-nav-drag]').getBoundingClientRect().toJSON(),
                            utilities: [...document.querySelectorAll('.copylc-nav__utilities > a, .copylc-nav__utilities > button')]
                                .map((node) => node.getBoundingClientRect().toJSON()),
                            body: card && getComputedStyle(card.querySelector('.copylc-user-card__body')).visibility,
                            outside: [...document.querySelectorAll('body *')]
                                .filter((node) => node.getBoundingClientRect().right > innerWidth + 1)
                                .slice(0, 8).map((node) => node.outerHTML.slice(0, 180)) };
                    });
                    const detail = JSON.stringify({ width, edge, guest, geometry });
                    assert.equal(geometry.overflow, false, detail);
                    assert.ok(geometry.header.x >= 0 && geometry.header.right <= width + 1, detail);
                    assert.ok(geometry.header.y >= 0 && geometry.header.bottom <= 900, detail);
                    assert.ok(geometry.labels.every((value) => value === 'none'), detail);
                    const side = edge === 'left' || edge === 'right';
                    if (!guest) {
                        assert.equal(geometry.body, side ? 'hidden' : 'visible', detail);
                        if (side) {
                            assert.equal(geometry.card.width, 56, detail);
                            assert.ok(geometry.card.bottom <= geometry.handle.y, detail);
                            assert.ok(geometry.card.x >= geometry.header.x && geometry.card.right <= geometry.header.right, detail);
                        } else assert.ok(geometry.card.width > 56, detail);
                        assert.ok(geometry.card.x >= 0 && geometry.card.right <= width + 1, detail);
                    }
                    if (side) {
                        assert.equal(geometry.utilities.length, guest ? 2 : 3, detail);
                        for (const control of geometry.utilities) {
                            assert.ok(control.x >= geometry.header.x && control.right <= geometry.header.right, detail);
                            assert.ok(control.y >= geometry.header.y && control.bottom <= geometry.header.bottom, detail);
                        }
                    }
                    const link = page.locator('.copylc-nav__links a').first();
                    await link.focus();
                    const tooltip = page.locator('#copylc-navigation-tooltip');
                    assert.equal(await tooltip.evaluate((node) => node.matches(':popover-open')), true, detail);
                    assert.equal(await tooltip.textContent(), await link.getAttribute('aria-label'));
                    const bubble = await tooltip.boundingBox();
                    const icon = await link.locator('svg').boundingBox();
                    assert.ok(Math.abs(side ? bubble.y + bubble.height / 2 - icon.y - icon.height / 2
                        : bubble.x + bubble.width / 2 - icon.x - icon.width / 2) < 1, detail);
                    assert.equal(await tooltip.evaluate((node) => getComputedStyle(node).whiteSpace), 'nowrap');
                    assert.deepEqual(await tooltip.evaluate((node) => {
                        const style = getComputedStyle(node);
                        return [style.overflowX, style.overflowY, style.textOverflow];
                    }), ['hidden', 'hidden', 'clip']);
                    assert.equal(await tooltip.evaluate((node) => {
                        const range = document.createRange();
                        range.selectNodeContents(node);
                        return new Set([...range.getClientRects()].map((rectangle) => Math.round(rectangle.top))).size;
                    }), 1, detail);
                    await page.keyboard.press('Escape');
                    assert.equal(await tooltip.evaluate((node) => node.matches(':popover-open')), false);
                    const label = await link.getAttribute('aria-label');
                    await link.evaluate((node, value) => node.setAttribute('aria-label', value), label.repeat(80));
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await link.focus();
                    assert.equal(await tooltip.textContent(), label.repeat(80));
                    const longTooltip = await tooltip.evaluate((node) => {
                        const bounds = node.getBoundingClientRect();
                        const range = document.createRange();
                        range.selectNodeContents(node);
                        const text = range.getBoundingClientRect();
                        return { bounds: bounds.toJSON(), text: text.toJSON(), scroll: node.scrollWidth, client: node.clientWidth,
                            overflow: getComputedStyle(node).overflow, font: getComputedStyle(node).fontSize };
                    });
                    assert.equal(longTooltip.overflow, 'hidden');
                    assert.equal(longTooltip.font, '14px');
                    assert.ok(longTooltip.scroll <= longTooltip.client && longTooltip.bounds.width > width
                        && longTooltip.text.left >= longTooltip.bounds.left && longTooltip.text.right <= longTooltip.bounds.right,
                    JSON.stringify({ ...longTooltip, width, edge }));
                    await link.evaluate((node, value) => node.setAttribute('aria-label', value), label);
                    await page.keyboard.press('Escape');
                }
            }
            await page.reload();
            assert.equal(await page.locator('[data-copylc-dynamic-navigation][value="true"]').isChecked(), true);
            await second.locator('[data-copylc-dynamic-navigation][value="false"]').check();
            await page.waitForFunction(() => document.documentElement.dataset.copylcNavDynamic === 'false');
            assert.equal(await page.locator('[data-copylc-dynamic-navigation][value="true"]').isChecked(), false);
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('horizontal rectangular navigation centers links in the viewport and keeps equal logo row margins', async () => {
    for (const guest of [false, true]) {
        const { context, page, errors } = await open({ guest });
        try {
            for (const width of [1440, 768, 390, 320, 195, 160, 900]) {
                await page.setViewportSize({ width, height: 900 });
                for (const key of ['ArrowUp', 'ArrowDown']) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press(key);
                    await settleNavigation(page);
                    const result = await page.evaluate(() => {
                        const title = document.querySelector('.copylc-brand span');
                        const links = document.querySelector('.copylc-nav__links');
                        const bounds = links.getBoundingClientRect();
                        return {
                            clipped: title.scrollWidth > title.clientWidth,
                            titleVisibility: getComputedStyle(title).visibility,
                            titleDisplay: getComputedStyle(title).display,
                            logo: document.querySelector('.copylc-brand svg').getBoundingClientRect().toJSON(),
                            brand: document.querySelector('.copylc-brand').getBoundingClientRect().toJSON(),
                            nav: document.querySelector('.copylc-nav').getBoundingClientRect().toJSON(),
                            ellipsis: getComputedStyle(title).textOverflow,
                            overflow: document.documentElement.scrollWidth > innerWidth,
                            scroll: links.scrollWidth > links.clientWidth,
                            bounds: bounds.toJSON(),
                            font: getComputedStyle(links).fontSize, custom: links.style.cssText,
                            icons: links.hasAttribute('data-copylc-nav-icons'),
                            links: [...links.querySelectorAll('a')].map((link) => ({
                                primary: link.hasAttribute('data-copylc-nav-primary'),
                                labelDisplay: getComputedStyle(link.querySelector('span')).display,
                                iconDisplay: getComputedStyle(link.querySelector('svg')).display,
                                button: link.getBoundingClientRect().toJSON(),
                                text: link.querySelector('span').getBoundingClientRect().toJSON(),
                                clipped: link.querySelector('span').scrollWidth > link.querySelector('span').clientWidth,
                            })),
                        };
                    });
                    const detail = JSON.stringify({ width, guest, key, result });
                    assert.equal(result.titleDisplay, 'none', detail);
                    const primary = result.links.filter((link) => link.primary);
                    const rows = Map.groupBy(primary, (link) => Math.round(link.button.y));
                    for (const row of rows.values()) {
                        assert.ok(Math.abs((row[0].button.left + row.at(-1).button.right) / 2
                            - (result.nav.left + result.nav.right) / 2) <= 1, detail);
                    }
                    const rowTop = result.logo.top - result.nav.top;
                    const rowBottom = result.brand.bottom - result.logo.bottom + result.brand.top - result.nav.top;
                    assert.ok(Math.abs(result.logo.left - rowTop) <= 1 && Math.abs(result.logo.left - rowBottom) <= 1, detail);
                    assert.notEqual(result.ellipsis, 'ellipsis');
                    assert.equal(result.overflow, false, detail);
                    assert.equal(result.scroll, false, detail);
                    for (const link of result.links) {
                        if (!result.icons) assert.ok(Math.abs(link.button.y - result.links[0].button.y) < 1, detail);
                        assert.ok(link.button.x >= 0 && link.button.right <= width + 1, detail);
                        if (result.icons && link.primary) {
                            assert.equal(link.labelDisplay, 'none', detail);
                            assert.equal(link.iconDisplay, 'block', detail);
                            assert.equal(link.button.width, 44, detail);
                        } else assert.ok(link.text.x >= link.button.x - 1 && link.text.right <= link.button.right + 1, detail);
                        assert.equal(link.clipped, false, detail);
                        assert.ok(link.button.height >= 44, detail);
                    }
                }
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('rectangular navigation replaces crowded Chinese labels with named icons and restores text after resizing', async () => {
    const { context, page, errors } = await open({ chinese: true, width: 2560, touch: true });
    try {
        const links = page.locator('.copylc-nav__links');
        const first = links.locator('[data-copylc-nav-primary]').first();
        assert.equal(await first.getAttribute('aria-label'), chinese.homepage);
        const href = await first.getAttribute('href');
        for (const reducedMotion of ['no-preference', 'reduce']) {
            await page.emulateMedia({ reducedMotion });
            for (const width of [2560, 320, 390, 768, 2560]) {
                await page.setViewportSize({ width, height: 900 });
                for (const key of ['ArrowUp', 'ArrowDown']) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press(key);
                    await settleNavigation(page);
                    const icons = await links.evaluate((node) => node.hasAttribute('data-copylc-nav-icons'));
                    if (width <= 390) assert.equal(icons, true);
                    if (width === 2560) assert.equal(icons, false);
                    assert.equal(await first.getAttribute('href'), href);
                    if (!icons) continue;
                    await first.focus();
                    const tooltip = page.locator('#copylc-navigation-tooltip');
                    assert.equal(await tooltip.evaluate((node) => node.matches(':popover-open')), true);
                    assert.equal(await tooltip.textContent(), chinese.homepage);
                    assert.equal(await first.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    await settleNavigation(page);
                    const centers = await first.evaluate((link) => {
                        const label = document.getElementById('copylc-navigation-tooltip');
                        const bubble = label.getBoundingClientRect();
                        const icon = link.querySelector('svg').getBoundingClientRect();
                        return { bubble: bubble.x + bubble.width / 2, icon: icon.x + icon.width / 2 };
                    });
                    assert.ok(Math.abs(centers.bubble - centers.icon) <= 1, JSON.stringify({ width, key, centers }));
                    assert.equal(await tooltip.evaluate((node) => node.scrollWidth > node.clientWidth
                        || node.scrollHeight > node.clientHeight), false);
                    await page.keyboard.press('Escape');
                    assert.equal(await tooltip.evaluate((node) => node.matches(':popover-open')), false);
                    await page.mouse.move(page.viewportSize().width / 2, page.viewportSize().height / 2);
                    await first.hover();
                    await tooltip.waitFor();
                }
            }
        }
        await page.setViewportSize({ width: 320, height: 900 });
        for (const key of ['ArrowLeft', 'ArrowRight']) {
            await page.locator('[data-copylc-nav-drag]').focus();
            await page.keyboard.press(key);
            await settleNavigation(page);
            assert.equal(await links.evaluate((node) => node.hasAttribute('data-copylc-nav-icons')), false);
            await page.locator('[data-copylc-nav-expand]').click();
            await settleNavigation(page);
            assert.equal(await first.locator('span').evaluate((node) => getComputedStyle(node).opacity), '1');
        }
        await page.locator('[data-copylc-nav-drag]').focus();
        await page.keyboard.press('ArrowUp');
        await settleNavigation(page);
        await first.tap();
        await page.waitForURL(new URL(href, base).href);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('utilities stay before the anchored card in DOM and geometry on all four edges', async () => {
    for (const width of [1440, 320]) {
        const { context, page, errors } = await open({ width });
        try {
            for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight']) {
                await page.locator('[data-copylc-nav-drag]').focus();
                await page.keyboard.press(key);
                await settleNavigation(page);
                const geometry = await page.evaluate(() => {
                    const utilities = document.querySelector('.copylc-nav__utilities');
                    const order = [...utilities.children].map((element) => element.matches('.omnibar-toggle') ? 'search'
                        : element.matches('[data-copylc-theme-toggle]') ? 'theme' : 'messages');
                    const vertical = ['left', 'right'].includes(document.documentElement.dataset.copylcNavEdge);
                    const selectors = ['.omnibar-toggle', '[data-copylc-theme-toggle]', '.copylc-nav__utilities a',
                        '.copylc-user-menu', '[data-copylc-nav-drag]'];
                    const positions = selectors
                        .map((selector) => {
                            const bounds = document.querySelector(selector).getBoundingClientRect();
                            return vertical ? bounds.y : bounds.x;
                        });
                    return { order, positions, overflow: document.documentElement.scrollWidth > innerWidth };
                });
                assert.deepEqual(geometry.order, ['search', 'theme', 'messages']);
                assert.equal(geometry.overflow, false);
                assert.deepEqual(geometry.positions, [...geometry.positions].sort((left, right) => left - right));
                const button = page.locator('[data-copylc-theme-toggle]');
                const previous = await button.getAttribute('aria-pressed');
                await button.focus();
                await page.keyboard.press('Space');
                assert.notEqual(await button.getAttribute('aria-pressed'), previous);
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

async function inspect(page, edge) {
    const result = await page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
        return {
            header: rect('.copylc-header'), logo: rect('.copylc-brand svg'), handle: rect('[data-copylc-nav-drag]'),
            userCard: document.querySelector('.copylc-user-card')?.getBoundingClientRect().toJSON(),
            dock: rect('.copylc-nav__dock'), userMenu: document.querySelector('.copylc-user-menu')?.getBoundingClientRect().toJSON(),
            title: rect('.copylc-brand span'), titleOpacity: getComputedStyle(document.querySelector('.copylc-brand span')).opacity,
            main: rect('.main'), viewport: { width: document.documentElement.getBoundingClientRect().width, height: innerHeight },
            overflow: document.documentElement.scrollWidth > innerWidth,
            links: [...document.querySelectorAll('.copylc-nav__links > a')].map((node) => ({
                rect: node.getBoundingClientRect().toJSON(), icon: getComputedStyle(node.querySelector('svg')).display,
                label: getComputedStyle(node.querySelector('.copylc-nav__label')).opacity,
            })),
        };
    });
    assert.equal(result.overflow, false);
    if (result.userCard) {
        const gap = edge === 'left' || edge === 'right'
            ? result.handle.y - (result.userCard.y + result.userCard.height) - 40
            : result.handle.x - result.userMenu.right;
        const detail = JSON.stringify({ edge, gap, card: result.userCard, handle: result.handle, dock: result.dock, userMenu: result.userMenu });
        assert.ok(Math.abs(gap) <= 1, `Only the sidebar expand button separates the user card and drag handle: ${detail}`);
    }
    if (edge === 'top' || edge === 'bottom') {
        assert.ok(Math.abs(edge === 'top' ? result.header.y : result.header.bottom - result.viewport.height) < 1);
        assert.equal(result.title.width, 0);
        assert.ok(result.handle.x > result.logo.right);
        assert.ok(result.links[0].rect.x < result.links[1].rect.x);
        if (result.links[0].icon === 'none') {
            assert.ok(result.links[1].rect.width > result.links[0].rect.width, 'Widths follow label length');
        } else assert.equal(result.links[0].rect.width, 44);
    } else {
        assert.ok(Math.abs(edge === 'left' ? result.header.x : result.header.right - result.viewport.width) < 1);
        assert.equal(result.header.height, result.viewport.height);
        assert.equal(result.titleOpacity, '0');
        assert.ok(result.logo.y < result.links[0].rect.y);
        assert.ok(result.handle.y > result.links[0].rect.y);
        for (const link of result.links) {
            assert.equal(link.icon, 'block');
            assert.equal(link.label, '0');
        }
        const expand = page.locator('[data-copylc-nav-expand]');
        const expandBounds = await expand.boundingBox();
        assert.ok(expandBounds.y + expandBounds.height <= result.handle.y);
        await expand.focus();
        await page.keyboard.press('Enter');
        assert.equal(await expand.getAttribute('aria-expanded'), 'true');
        await settleNavigation(page);
        const expanded = await page.evaluate(() => ({
            main: document.querySelector('.main').getBoundingClientRect().toJSON(),
            title: document.querySelector('.copylc-brand span').getBoundingClientRect().toJSON(),
            label: document.querySelector('.copylc-nav__label').getBoundingClientRect().toJSON(),
            icon: document.querySelector('.copylc-nav__links svg').getBoundingClientRect().toJSON(),
        }));
        assert.deepEqual(expanded.main, result.main, 'Expanded rail overlays content');
        assert.ok(expanded.title.width > 0);
        assert.ok(edge === 'right' ? expanded.label.right <= expanded.icon.x : expanded.label.x >= expanded.icon.right);
        const summary = page.locator('.copylc-user-card');
        await summary.focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), '');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), null);
        assert.equal(await expand.getAttribute('aria-expanded'), 'true');
        assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
        await expand.focus();
        await page.keyboard.press('Space');
        assert.equal(await expand.getAttribute('aria-expanded'), 'false');
    }
}

test('pointer dragging reaches every edge; sidebars collapse labels and expand over stable content at desktop and mobile widths', async () => {
    for (const width of [1440, 768, 390, 320]) {
        const { page, context, errors } = await open({ width });
        try {
            for (const edge of ['left', 'bottom', 'right', 'top']) {
                await dockWithPointer(page, edge);
                await settleNavigation(page);
                await inspect(page, edge);
            }
            await page.evaluate(() => window.scrollTo(0, 500));
            assert.equal((await page.locator('.copylc-header').boundingBox()).y, 0);
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('dropping a dragged rail over its final controls does not expand the rail or user card', async () => {
    const { page, context } = await open();
    try {
        for (const edge of ['left', 'right']) {
            await page.locator('[data-copylc-nav-drag]').focus();
            await page.keyboard.press(edge === 'left' ? 'ArrowLeft' : 'ArrowRight');
            await settleNavigation(page);
            const targets = [await page.locator('[data-copylc-nav-expand]').boundingBox(),
                await page.locator('.copylc-user-card__avatar').boundingBox()];
            for (const target of targets) {
                await page.keyboard.press('ArrowUp');
                await settleNavigation(page);
                const handle = await page.locator('[data-copylc-nav-drag]').boundingBox();
                await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
                await page.mouse.down();
                await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
                await page.mouse.up();
                await settleNavigation(page);
                assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), edge);
                assert.equal(await page.locator('[data-copylc-nav-expand]').getAttribute('aria-expanded'), 'false');
                assert.equal((await page.locator('.copylc-user-card').boundingBox()).width, 56);
                assert.equal(await page.locator('.copylc-user-card__body').evaluate((body) => getComputedStyle(body).visibility), 'hidden');
            }
        }
    } finally { await context.close(); }
});

test('open user menus follow card expansion and changing content height within the viewport', async () => {
    const { page, context } = await open();
    try {
        await page.setViewportSize({ width: 1440, height: 500 });
        for (const edge of ['left', 'right']) {
            await page.locator('[data-copylc-nav-drag]').focus();
            await page.keyboard.press(edge === 'left' ? 'ArrowLeft' : 'ArrowRight');
            const summary = page.locator('.copylc-user-card');
            await summary.focus();
            await page.keyboard.press('Enter');
            await settleNavigation(page);
            await page.locator('.copylc-user-menu .copylc-dropdown__menu').evaluate((element) => { element.style.height = '450px'; });
            await page.waitForFunction((side) => {
                const card = document.querySelector('.copylc-user-card').getBoundingClientRect();
                const menu = document.querySelector('.copylc-user-menu .copylc-dropdown__menu').getBoundingClientRect();
                return menu.top >= 0 && menu.bottom <= innerHeight
                    && (side === 'left' ? menu.left >= card.right : menu.right <= card.left);
            }, edge, { timeout: 2000 });
            await page.keyboard.press('Escape');
        }
        await page.setViewportSize({ width: 320, height: 900 });
        await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
        await page.locator('[data-copylc-nav-drag]').focus();
        await page.keyboard.press('ArrowLeft');
        await page.locator('.copylc-user-card').focus();
        await page.keyboard.press('Enter');
        await settleNavigation(page);
        assert.equal(await page.locator('.copylc-user-menu .copylc-dropdown__menu').evaluate((element) => {
            const menu = element.getBoundingClientRect();
            const avatar = document.querySelector('.copylc-user-card__avatar').getBoundingClientRect();
            const left = Math.max(menu.left, avatar.left);
            const right = Math.min(menu.right, avatar.right);
            const top = Math.max(menu.top, avatar.top);
            const bottom = Math.min(menu.bottom, avatar.bottom);
            return left < right && top < bottom
                && element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
        }), true, 'The menu must remain above the avatar where the narrow viewport makes them overlap');
    } finally { await context.close(); }
});

test('sidebar cards fully expand toward the viewport with fixed avatars and ordered end controls', async () => {
    for (const width of [1440, 768, 390, 320]) {
        const { page, context, errors } = await open({ width });
        try {
            for (const theme of ['light', 'dark']) {
                await page.evaluate((value) => {
                    document.documentElement.classList.toggle('theme--dark', value === 'dark');
                    document.documentElement.classList.toggle('theme--light', value === 'light');
                }, theme);
                for (const key of ['ArrowLeft', 'ArrowRight']) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press(key);
                    for (const expanded of [false, true]) {
                        if (expanded) await page.locator('[data-copylc-nav-expand]').click();
                        await checkSidebarCard(page);
                    }
                }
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
        } finally { await context.close(); }
    }
});

test('horizontal cards reserve their final position before hover and keep layout fixed', async () => {
    for (const width of [1440, 768, 390, 320]) {
        const { page, context, errors } = await open({ width });
        try {
            for (const zoom of [1, 2]) {
                await page.evaluate((value) => { document.documentElement.style.zoom = String(value); }, zoom);
                for (const theme of ['light', 'dark']) {
                    await page.evaluate((value) => {
                        document.documentElement.classList.toggle('theme--dark', value === 'dark');
                        document.documentElement.classList.toggle('theme--light', value === 'light');
                    }, theme);
                    for (const key of ['ArrowUp', 'ArrowDown']) {
                        await page.locator('[data-copylc-nav-drag]').focus();
                        await page.keyboard.press(key);
                        await checkHorizontalCard(page);
                    }
                }
                await page.emulateMedia({ reducedMotion: 'reduce' });
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('saved navigation geometry is restored before the asynchronous page initializer runs', async () => {
    for (const width of [1440, 390]) {
        const { page, context, errors } = await open({ width });
        try {
            for (const edge of ['top', 'left', 'bottom', 'right', 'invalid']) {
                await page.evaluate((value) => localStorage.setItem('copylc-ui/navigation-edge', value), edge);
                await page.goto(`${base}/deferred`);
                const expected = edge === 'invalid' ? 'top' : edge;
                const snapshot = () => page.evaluate(() => ({
                    edge: document.documentElement.dataset.copylcNavEdge,
                    expanded: document.documentElement.dataset.copylcNavExpanded,
                    header: document.querySelector('.copylc-header').getBoundingClientRect().toJSON(),
                    avatar: document.querySelector('.copylc-user-card__avatar').getBoundingClientRect().toJSON(),
                    account: document.querySelector('.copylc-user-menu').getBoundingClientRect().toJSON(),
                    icons: [...document.querySelectorAll('.copylc-nav__links svg')].map((icon) => icon.getBoundingClientRect().toJSON()),
                }));
                const initial = await snapshot();
                assert.equal(initial.edge, expected);
                assert.equal(initial.expanded, 'false');
                await page.evaluate(() => window.initializeNavigationTest());
                await settleNavigation(page);
                const initialized = await snapshot();
                if (expected === 'left' || expected === 'right') {
                    assert.deepEqual(initialized, initial, `Initialization must preserve ${expected} icon geometry`);
                } else {
                    assert.equal(initialized.edge, initial.edge);
                    assert.equal(initialized.expanded, initial.expanded);
                    assert.equal(initialized.header.x, initial.header.x);
                    assert.equal(initialized.header.width, initial.header.width);
                    assert.equal(expected === 'top' ? initialized.header.top : initialized.header.bottom,
                        expected === 'top' ? initial.header.top : initial.header.bottom);
                    for (const name of ['avatar', 'account']) {
                        assert.equal(initialized[name].x, initial[name].x);
                        assert.equal(initialized[name].width, initial[name].width);
                        assert.equal(initialized[name].y - initialized.header.y, initial[name].y - initial.header.y);
                    }
                }
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('keyboard, touch position picker, saved edge and guest controls remain usable at all edges', async () => {
    const { page, context, errors } = await open({ width: 390, guest: true, touch: true });
    try {
        const handle = page.locator('[data-copylc-nav-drag]');
        for (const [edge, key] of [['left', 'ArrowLeft'], ['bottom', 'ArrowDown'], ['right', 'ArrowRight'], ['top', 'ArrowUp']]) {
            await handle.focus();
            assert.equal(await handle.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
            await page.keyboard.press(key);
            assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), edge);
            assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/navigation-edge')), edge);
            const language = page.locator('summary[aria-label="Language"]');
            await language.click();
            await settleNavigation(page);
            const menu = await page.locator('.copylc-dropdown[open] .copylc-dropdown__menu').boundingBox();
            assert.ok(menu.x >= 0 && menu.y >= 0 && menu.x + menu.width <= 390 && menu.y + menu.height <= 900, JSON.stringify({ edge, menu }));
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('details[open]').count(), 0);
        }
        await handle.tap();
        await page.locator('[data-copylc-nav-edge="right"]').click();
        assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), 'right');
        await page.reload();
        assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), 'right');
        assert.equal(await page.locator('[data-copylc-nav-expand]').getAttribute('aria-expanded'), 'false');
        await page.locator('[data-copylc-nav-expand]').click();
        assert.equal(await page.locator('[data-copylc-nav-expand]').getAttribute('aria-expanded'), 'true');
        await settleNavigation(page);
        assert.equal(await page.locator('[name="nav_login"] .copylc-nav__label').isVisible(), true);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('[data-copylc-nav-expand]').getAttribute('aria-expanded'), 'false');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('cancelled drags, denied storage, viewport resize and reduced motion preserve a usable rail', async () => {
    const { page, context, errors } = await open({ storageDenied: true });
    try {
        const handle = page.locator('[data-copylc-nav-drag]');
        const bounds = await handle.boundingBox();
        await page.mouse.move(bounds.x + 18, bounds.y + 20);
        await page.mouse.down();
        await page.mouse.move(2, 450, { steps: 5 });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), 'top');
        assert.equal(await page.locator('[data-copylc-nav-preview]').isVisible(), false);
        await dockWithPointer(page, 'right');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.setViewportSize({ width: 320, height: 480 });
        await page.locator('[data-copylc-nav-expand]').click();
        assert.ok((await page.locator('.copylc-header').boundingBox()).width <= 320);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await page.locator('[data-copylc-nav-drag]').focus();
        await page.keyboard.press('ArrowUp');
        await page.locator('[data-copylc-dynamic-navigation][value="true"]').focus();
        await page.keyboard.press('Space');
        const opacity = page.locator('[data-copylc-navigation-opacity]');
        await opacity.fill('0');
        await settleNavigation(page);
        assert.equal(await opacity.inputValue(), '0');
        assert.equal(await page.locator('[data-copylc-navigation-opacity-output]').textContent(), '0%');
        assert.equal(await page.locator('#copylc-navigation-glass').count(), 1);
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        assert.equal(await page.locator('#copylc-navigation-glass').count(), 0);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('touch dragging captures the handle and docks without scrolling the document', async () => {
    const { page, context, errors } = await open({ width: 390, touch: true });
    try {
        const client = await context.newCDPSession(page);
        const handle = await page.locator('[data-copylc-nav-drag]').boundingBox();
        await client.send('Input.dispatchTouchEvent', {
            type: 'touchStart', touchPoints: [{ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }],
        });
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 2, y: 450 }] });
        assert.equal(await page.locator('[data-copylc-nav-preview]').getAttribute('data-edge'), 'left');
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), 'left');
        assert.equal(await page.evaluate(() => window.scrollY), 0);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('zoom keeps the expanded rail and position picker inside the viewport', async () => {
    for (const width of [1440, 768, 320]) {
        const { page, context, errors } = await open({ width, guest: true });
        try {
            await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
            const handle = page.locator('[data-copylc-nav-drag]');
            for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
                await handle.focus();
                await page.keyboard.press(key);
                if (key === 'ArrowRight' || key === 'ArrowLeft') await page.locator('[data-copylc-nav-expand]').click();
                const rail = await page.locator('.copylc-header').boundingBox();
                assert.ok(rail.x >= 0 && rail.x + rail.width <= width && rail.y >= 0 && rail.y + rail.height <= 900);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                await handle.click();
                await page.locator('#copylc-navigation-position').waitFor({ state: 'visible' });
                const picker = await page.locator('#copylc-navigation-position').boundingBox();
                assert.ok(picker.x >= 0 && picker.y >= 0 && picker.x + picker.width <= width && picker.y + picker.height <= 900);
                await page.keyboard.press('Escape');
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('both sidebar directions animate without moving content, and account edges and focus remain unclipped', async () => {
    for (const width of [1440, 390]) {
        const { page, context, errors } = await open({ width });
        try {
            for (const theme of ['light', 'dark']) {
                await page.evaluate((value) => {
                    document.documentElement.classList.toggle('theme--dark', value === 'dark');
                    document.documentElement.classList.toggle('theme--light', value === 'light');
                }, theme);
                for (const key of ['ArrowLeft', 'ArrowRight']) {
                    await page.locator('[data-copylc-nav-drag]').focus();
                    await page.keyboard.press(key);
                    await settleNavigation(page);
                    for (const expanding of [true, false]) {
                        const motion = await sampleNavigationTransition(page);
                        assert.ok(motion.duration > 0);
                        assert.ok(expanding ? motion.before.width < motion.middle.width && motion.middle.width < motion.after.width
                            : motion.before.width > motion.middle.width && motion.middle.width > motion.after.width);
                        assert.deepEqual(motion.middle.content, motion.before.content);
                        assert.deepEqual(motion.after.content, motion.before.content);
                        await page.locator('.copylc-user-card').focus();
                        await settleNavigation(page);
                        const clipping = await page.locator('.copylc-user-card').evaluate((card) => {
                            const dock = card.closest('.copylc-nav__dock');
                            return getComputedStyle(dock).overflow;
                        });
                        assert.equal(clipping, 'visible');
                    }
                }
            }
            await page.emulateMedia({ reducedMotion: 'reduce' });
            const motion = await sampleNavigationTransition(page);
            assert.ok(motion.duration <= 0.01);
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('sidebars keep utility icons fixed while labels fade outward from the icons', async () => {
    for (const width of [1440, 768, 390, 320]) {
        const { page, context, errors } = await open({ width });
        try {
            for (const key of ['ArrowLeft', 'ArrowRight']) {
                await page.locator('[data-copylc-nav-drag]').focus();
                await page.keyboard.press(key);
                await checkSidebarReveal(page);
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('streamed navigation displays only after the complete header is positioned', async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 900 } });
    try {
        const page = await context.newPage();
        await page.addInitScript(() => {
            window.headerFrames = [];
            const sample = () => {
                const header = document.querySelector('.copylc-header');
                if (header) {
                    window.headerFrames.push({ opacity: getComputedStyle(header).opacity,
                        complete: !!document.querySelector('[data-copylc-nav-status]'), ready: header.hasAttribute('data-copylc-nav-ready') });
                }
                if (document.readyState === 'loading') requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        });
        await page.goto(`${base}/streamed?chinese`);
        const frames = await page.evaluate(() => window.headerFrames);
        assert.ok(frames.some((frame) => !frame.complete));
        assert.ok(frames.every((frame) => frame.opacity === '0' || (frame.complete && frame.ready)));
        assert.equal(await page.locator('.copylc-header').evaluate((header) => getComputedStyle(header).visibility), 'visible');
    } finally { await context.close(); }
});

test('navigation finishes its geometry before the deferred application initializes', async () => {
    for (const width of [1440, 768, 390, 320]) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const page = await context.newPage();
        try {
            await page.goto(`${base}/deferred?chinese`);
            const snapshot = () => page.locator('[data-copylc-nav-primary]').evaluateAll((links) => links.map((link) => {
                const bounds = link.getBoundingClientRect();
                return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
            }));
            const initialBounds = await snapshot();
            await page.evaluate(() => window.initializeNavigationTest());
            await settleNavigation(page);
            assert.deepEqual(await snapshot(), initialBounds, `Navigation stays in place at ${width}px`);
            assert.equal(await page.locator('[data-copylc-search-slot]').count(), 0);
        } finally { await context.close(); }
    }
});

test('page transitions keep navigation in an independent snapshot and respect reduced motion', async () => {
    const { page, context, errors } = await open();
    try {
        const transition = await page.locator('.copylc-nav__links a[aria-current]').evaluate((link) => ({
            name: getComputedStyle(link).viewTransitionName,
            duration: getComputedStyle(link).transitionDuration,
            pageTransition: [...document.styleSheets].flatMap((sheet) => {
                try {
                    return [...sheet.cssRules].map((rule) => rule.cssText);
                } catch {
                    return [];
                }
            }).some((rule) => rule.includes('@view-transition') && rule.includes('navigation: auto')),
        }));
        assert.equal(transition.name, 'none');
        assert.equal(await page.locator('.copylc-nav').evaluate((navigation) => getComputedStyle(navigation).viewTransitionName),
            'copylc-navigation');
        assert.equal(await page.locator('.copylc-header').evaluate((header) => getComputedStyle(header).viewTransitionName), 'none');
        assert.ok(Number.parseFloat(transition.duration) > 0);
        assert.equal(transition.pageTransition, true);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const reducedDuration = await page.locator('.copylc-nav__links a[aria-current]').evaluate((link) =>
            getComputedStyle(link).transitionDuration.split(',').map((duration) => Number.parseFloat(duration))
                .reduce((maximum, duration) => Math.max(maximum, duration), 0));
        assert.ok(reducedDuration <= 0.00001);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});
