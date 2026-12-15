import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { load } from 'js-yaml';
import { test } from 'node:test';
import { chromium, configuredColor, environment, fixture, packageRoot, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-library-live');
mkdirSync(artifacts, { recursive: true });
const statusModule = { exports: {} };
runInNewContext(buildSync({
    entryPoints: [resolve(root, 'packages/common/status.ts')], bundle: true, write: false, format: 'cjs',
}).outputFiles[0].text, { module: statusModule, exports: statusModule.exports });
const statusContext = fixture();
statusContext.model.builtin = statusModule.exports;
statusContext.STATUS = statusModule.exports.STATUS;
statusContext.utils = { status: statusModule.exports };
statusContext.rdoc = { rid: 'browser-only-layout', score: 100, status: statusModule.exports.STATUS.STATUS_ACCEPTED };
const statusCell = environment.renderString('{% import "components/record.html" as record with context %}'
    + '{{ record.render_status_td(rdoc, rid_key="rid", class="edit-mode-hide") }}', statusContext);
const paginationSample = environment.renderString('{% import "components/paginator.html" as paginator with context %}'
    + '{{ paginator.render(10, 20, add_qs="q=alignment&sort=recent", position="top") }}', {
    ...fixture(), paginate: () => [['first', 1], ['previous', 9], ['page', 9], ['current', 10],
        ['page', 11], ['ellipsis', 0], ['next', 11], ['last', 20]],
});
const tagsSample = environment.renderString('{% import "components/problem.html" as problem with context %}'
    + '{{ problem.render_problem_tags(pdoc) }}', {
    ...fixture(), pdoc: { tag: ['DP', 'Graph Theory'] },
    url: (name, args) => {
        assert.equal(name, 'problem_main');
        return `/p?${new URLSearchParams(args.query)}`;
    },
});

async function captureDifficulty(page, filename) {
    const session = await page.context().newCDPSession(page);
    try {
        const screenshot = await session.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        writeFileSync(resolve(artifacts, filename), Buffer.from(screenshot.data, 'base64'));
    } finally { await session.detach(); }
}

test('deployed tools omit calendar then lucky then the rail as viewport height decreases, and restore in dialogs', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'tools-edge-profile-')), {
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
                const page = await context.newPage();
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await page.setViewportSize({ width: 1440 * zoom, height: 1100 * zoom });
                await page.emulateMedia({ reducedMotion: 'reduce' });
                await page.addInitScript((selected) => {
                    localStorage.setItem('copylc-ui/theme', selected);
                    localStorage.setItem('copylc-ui/navigation-edge', 'top');
                }, theme);
                assert.equal((await page.goto(new URL('/p', base).href)).status(), 200);
                await page.locator('[data-copylc-calendar] > span').first().waitFor({ state: 'attached' });
                await page.waitForFunction(() => document.querySelector('[data-copylc-library-panel="tools"]')
                    .hasAttribute('data-copylc-library-fixed'));
                const rail = page.locator('[data-copylc-library-panel="tools"] > .copylc-library__sticky');
                assert.equal(await rail.locator('[data-copylc-library-lucky] .section__header').count(), 0);
                const states = new Set();
                const heights = Array.from({ length: 50 }, (_, index) => 1100 - index * 20);
                let focusedLucky = false;
                for (const height of [...heights, ...heights.toReversed()]) {
                    await page.setViewportSize({ width: 1440 * zoom, height: height * zoom });
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    await page.waitForFunction(() => {
                        const node = document.querySelector('[data-copylc-library-panel="tools"] > .copylc-library__sticky');
                        return node.dataset.copylcToolsOmit === 'all' || node.scrollHeight <= node.clientHeight + 1;
                    });
                    const geometry = await rail.evaluate((node) => {
                        const bounds = node.getBoundingClientRect();
                        return { stage: node.dataset.copylcToolsOmit || 'full', inert: node.inert,
                            visibility: getComputedStyle(node).visibility, top: bounds.top, bottom: bounds.bottom,
                            available: node.clientHeight, scroll: node.scrollHeight, height: innerHeight,
                            width: innerWidth, document: document.documentElement.scrollWidth,
                            calendar: getComputedStyle(node.querySelector('.copylc-calendar')).display,
                            lucky: getComputedStyle(node.querySelector('[data-copylc-library-lucky]')).display };
                    });
                    assert.ok(geometry.document <= geometry.width + 1, JSON.stringify(geometry));
                    if (geometry.stage === 'all') {
                        assert.equal(geometry.visibility, 'hidden');
                        assert.equal(geometry.inert, true);
                    } else {
                        assert.equal(geometry.inert, false);
                        assert.ok(geometry.scroll <= geometry.available + 1 && geometry.top >= 0
                            && geometry.bottom <= geometry.height + 1, JSON.stringify(geometry));
                    }
                    assert.equal(geometry.calendar === 'none', geometry.stage !== 'full');
                    assert.equal(geometry.lucky === 'none', ['lucky', 'all'].includes(geometry.stage));
                    if (focusedLucky && geometry.stage === 'lucky') {
                        const search = page.locator('#searchForm input[type="search"]');
                        assert.equal(await search.evaluate((node) => node === document.activeElement), true);
                        focusedLucky = false;
                    }
                    if (!states.has(geometry.stage)) {
                        states.add(geometry.stage);
                        await captureDifficulty(page, `tools-${theme}-${zoom}-${geometry.stage}.png`);
                        if (geometry.stage === 'calendar') {
                            await rail.locator('[data-copylc-library-lucky] a').focus();
                            focusedLucky = true;
                        }
                    }
                    results.push({ theme, zoom, viewport: { width: 1440 * zoom, height: height * zoom }, geometry });
                }
                assert.deepEqual([...states], ['full', 'calendar', 'lucky', 'all']);
                assert.equal(await rail.getAttribute('data-copylc-tools-omit'), null);
                await page.setViewportSize({ width: 1440 * zoom, height: 120 * zoom });
                await page.waitForFunction(() => document.querySelector('[data-copylc-tools-omit="all"]'));
                await page.setViewportSize({ width: 390 * zoom, height: 390 * zoom });
                const trigger = page.locator('[data-copylc-library-open="tools"]');
                await trigger.press('Enter');
                const dialog = page.locator('#copylc-library-dialog');
                const dialogRail = dialog.locator('.copylc-library__sticky');
                await page.waitForFunction(() => !document.querySelector('#copylc-library-dialog .copylc-library__sticky')
                    ?.hasAttribute('data-copylc-tools-omit'));
                assert.equal(await dialogRail.evaluate((node) => node.inert), false);
                assert.ok(await dialog.locator('.copylc-calendar').isVisible());
                const lucky = dialog.locator('[data-copylc-library-lucky] a');
                await lucky.focus();
                const focus = await lucky.evaluate((node) => ({ outline: getComputedStyle(node).outlineStyle,
                    top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom,
                    bounds: node.closest('.copylc-library-dialog__body').getBoundingClientRect().toJSON() }));
                assert.equal(focus.outline, 'solid');
                assert.ok(focus.top >= focus.bounds.top && focus.bottom <= focus.bounds.bottom + 1, JSON.stringify(focus));
                await captureDifficulty(page, `tools-dialog-${theme}-${zoom}.png`);
                await page.keyboard.press('Escape');
                assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
                assert.deepEqual(errors, []);
                await page.close();
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'tools-results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});

test('deployed library sidebars and category dialogs work at native browser zoom', async () => {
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
                for (const mode of [
                    { width: 1440, height: 900, edge: 'top' }, { width: 1440, height: 900, edge: 'left' },
                    { width: 768, height: 900, edge: 'right' }, { width: 390, height: 900, edge: 'bottom' },
                    { width: 320, height: 900, edge: 'top' }, { width: 900, height: 390, edge: 'right' },
                ]) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width: mode.width, height: mode.height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    await page.addInitScript(({ selected, edge }) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', edge);
                    }, { selected: theme, edge: mode.edge });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    const response = await page.goto(new URL('/p', base).href, { waitUntil: 'domcontentloaded' });
                    assert.equal(response.status(), 200);
                    await page.bringToFront();
                    await page.locator('[data-copylc-calendar] > span').first().waitFor({ state: 'attached' });
                    await page.evaluate(() => document.fonts.ready);
                    await page.waitForFunction(() => document.querySelector('.data-table')?.hasAttribute('data-copylc-library-hide'));
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    assert.equal(await page.locator('.copylc-topic-strip').count(), 0);
                    assert.equal(await page.locator('[data-copylc-library-categories]').count(), 1);
                    assert.equal(await page.locator('.copylc-library-history').count(), 1);
                    assert.equal(await page.locator('.copylc-library-history .section__header').count(), 0);
                    assert.equal(await page.locator('.copylc-library-history .copylc-muted').count(), 0);
                    const initial = await page.evaluate(() => ({
                        width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
                        scrollWidth: document.documentElement.scrollWidth,
                        cssZoom: getComputedStyle(document.documentElement).zoom,
                    }));
                    assert.ok(initial.scrollWidth <= initial.width + 1, JSON.stringify({ mode, zoom, initial }));
                    assert.equal(initial.cssZoom, '1');
                    const pagination = await page.locator('.copylc-library-content .pager').evaluateAll((nodes) => nodes.map((node) => {
                        const style = getComputedStyle(node);
                        const bounds = node.getBoundingClientRect();
                        const current = node.querySelector('.current');
                        return { display: style.display, width: bounds.width, available: node.parentElement.clientWidth,
                            topBorder: style.borderTopWidth, bottomBorder: style.borderBottomWidth,
                            current: current && { color: getComputedStyle(current).color, shadow: getComputedStyle(current).boxShadow,
                                clip: getComputedStyle(current).backgroundClip, inset: Number.parseFloat(getComputedStyle(current).borderTopWidth),
                                width: current.getBoundingClientRect().width, height: current.getBoundingClientRect().height } };
                    }));
                    assert.equal(pagination.length, 2);
                    for (const pager of pagination) {
                        assert.equal(pager.display, 'flex');
                        assert.equal(pager.topBorder, pager.bottomBorder);
                        assert.ok(pager.width <= pager.available + 1 && pager.current.height >= 44, JSON.stringify(pager));
                        assert.ok(pager.current.shadow.includes('0px 0px 0px 2px inset'), JSON.stringify(pager));
                        assert.equal(pager.current.clip, 'padding-box');
                        assert.ok(Math.abs(pager.current.width - pager.current.height) <= 1
                            && pager.current.width - 2 * pager.current.inset < 44, JSON.stringify(pager));
                        assert.equal(pager.current.color, await configuredColor(page, theme, '--lc-link'));
                    }
                    const searchGeometry = await page.locator('.copylc-library-search-field').evaluate((node) => {
                        const input = node.querySelector('.copylc-library-search-editor').getBoundingClientRect();
                        const button = node.querySelector('button[type="submit"]').getBoundingClientRect();
                        return { inputX: input.right - input.height / 2, inputY: input.top + input.height / 2,
                            buttonX: button.left + button.width / 2, buttonY: button.top + button.height / 2,
                            diameter: button.width - button.height };
                    });
                    assert.ok(Math.abs(searchGeometry.inputX - searchGeometry.buttonX) <= 1
                        && Math.abs(searchGeometry.inputY - searchGeometry.buttonY) <= 1
                        && Math.abs(searchGeometry.diameter) <= 1, JSON.stringify({ mode, zoom, searchGeometry }));
                    const problemCards = page.locator('article.copylc-library-item');
                    assert.ok(await problemCards.count() > 0);
                    const corners = await page.locator('.copylc-library-content').evaluate((content) => {
                        const main = content.parentElement.getBoundingClientRect();
                        const search = content.querySelector('#searchForm .search');
                        const panel = search.closest('.section').getBoundingClientRect();
                        const style = getComputedStyle(search);
                        const form = search.getBoundingClientRect();
                        return { inset: Number.parseFloat(getComputedStyle(content).paddingLeft),
                            searchBorder: style.borderTopWidth, searchPadding: Number.parseFloat(style.paddingLeft),
                            radius: Number.parseFloat(getComputedStyle(search.closest('.section')).borderTopLeftRadius),
                            searchChildren: [...search.children].filter((node) => node.getClientRects().length).map((node) => {
                                const bounds = node.getBoundingClientRect();
                                return { left: bounds.left - form.left, right: form.right - bounds.right };
                            }),
                            panels: [panel, ...[...content.querySelectorAll('.copylc-library-item, .copylc-library-list-head')]
                                .map((node) => node.getBoundingClientRect())].map((bounds) => ({
                                left: bounds.left - main.left, right: main.right - bounds.right,
                            })),
                            rows: [...content.querySelectorAll('.copylc-library-item tbody tr')]
                                .map((node) => getComputedStyle(node).backgroundColor),
                        };
                    });
                    assert.ok(corners.inset >= 0 && corners.searchPadding >= corners.radius, JSON.stringify(corners));
                    if (initial.width > 1150) assert.ok(corners.inset > 0, JSON.stringify(corners));
                    assert.equal(corners.searchBorder, '0px');
                    assert.ok(corners.panels.every((panel) => panel.left >= corners.inset - 1 && panel.right >= corners.inset - 1),
                        JSON.stringify(corners));
                    assert.ok(corners.searchChildren.every((child) => child.left >= corners.searchPadding - 1
                        && child.right >= corners.searchPadding - 1), JSON.stringify(corners));
                    assert.ok(corners.rows.every((background) => background === 'rgba(0, 0, 0, 0)'), JSON.stringify(corners));
                    if (mode.width === 1440 && zoom === 1) {
                        await problemCards.first().hover();
                        assert.equal(await problemCards.first().locator('tbody tr').evaluate((node) => getComputedStyle(node).backgroundColor),
                            'rgba(0, 0, 0, 0)');
                    }
                    assert.ok((await problemCards.evaluateAll((nodes) => nodes.map((node) => node.querySelectorAll('tbody tr[data-pid]').length)))
                        .every((count) => count === 1));
                    const strips = await page.locator('.copylc-feature-strip, .section__table-container')
                        .evaluateAll((nodes) => nodes.map((node) => ({ className: node.className,
                            width: node.clientWidth, scroll: node.scrollWidth, overflow: getComputedStyle(node).overflowX })));
                    assert.ok(strips.every((node) => node.scroll <= node.width && !['auto', 'scroll'].includes(node.overflow)),
                        JSON.stringify({ mode, zoom, strips }));
                    const features = await page.locator('.copylc-library__main .copylc-feature').evaluateAll((nodes) => nodes.map((node) => ({
                        top: node.offsetTop, overflow: getComputedStyle(node).overflowX,
                        labels: [...node.querySelectorAll(':scope > :is(strong, span)')].map((label) => {
                            const range = document.createRange();
                            range.selectNodeContents(label);
                            return { width: range.getBoundingClientRect().width, available: label.clientWidth,
                                style: label.getAttribute('style'), font: getComputedStyle(label).fontSize,
                                whiteSpace: getComputedStyle(label).whiteSpace, overflow: getComputedStyle(label).textOverflow };
                        }),
                    })));
                    assert.ok(new Set(features.map((card) => card.top)).size <= 2, JSON.stringify({ mode, zoom, features }));
                    assert.ok(features.every((card) => !['auto', 'scroll'].includes(card.overflow)), JSON.stringify({ mode, zoom, features }));
                    assert.ok(features.flatMap((card) => card.labels).every((label) => label.width <= label.available + 1
                        && label.whiteSpace === 'nowrap' && label.overflow !== 'ellipsis'), JSON.stringify({ mode, zoom, features }));
                    await captureDifficulty(page, `features-${theme}-${mode.width}-${mode.height}-${mode.edge}-${zoom}.png`);
                    const help = page.locator('[data-copylc-difficulty-open]');
                    await help.waitFor({ state: 'visible' });
                    await page.bringToFront();
                    await help.press('Enter');
                    const legend = page.locator('.copylc-difficulty-legend');
                    await legend.waitFor({ state: 'visible' });
                    await page.waitForTimeout(300);
                    const examples = legend.locator(':scope > span');
                    assert.equal(await examples.count(), 8);
                    assert.deepEqual(await examples.allTextContents(), ['＜1', '1~2', '3~4', '5', '6~8', '9', '10', '＞10']);
                    assert.equal(await legend.evaluate((node) => getComputedStyle(node).gridTemplateColumns.split(' ').length), 2);
                    for (const example of await examples.all()) {
                        assert.equal(await example.evaluate((node) => getComputedStyle(node).fontWeight), '700');
                        const level = await example.getAttribute('data-difficulty');
                        const token = level === '11+' ? '11-plus' : level;
                        assert.equal(await example.evaluate((node) => getComputedStyle(node).color),
                            await configuredColor(page, theme, `--lc-difficulty-${token}`));
                    }
                    for (const cell of await page.locator('td.col--difficulty').all()) {
                        assert.equal(await cell.evaluate((node) => getComputedStyle(node).fontWeight), '700');
                    }
                    const hintBounds = await legend.evaluate((node) => {
                        const box = node.closest('.dialog__content').getBoundingClientRect();
                        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
                            width: innerWidth, height: innerHeight, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
                    });
                    assert.ok(hintBounds.left >= 0 && hintBounds.right <= hintBounds.width + 1
                        && hintBounds.top >= 0 && hintBounds.bottom <= hintBounds.height + 1
                        && hintBounds.scrollWidth <= hintBounds.clientWidth + 1, JSON.stringify(hintBounds));
                    if (mode.width === 1440 || mode.width === 320) {
                        await captureDifficulty(page, `difficulty-${theme}-${mode.width}-${zoom}.png`);
                    }
                    await examples.last().scrollIntoViewIfNeeded();
                    const lastExample = await examples.last().evaluate((node) => {
                        const bounds = node.getBoundingClientRect();
                        const container = node.closest('.dialog__content').getBoundingClientRect();
                        return { top: bounds.top, bottom: bounds.bottom, containerTop: container.top, containerBottom: container.bottom };
                    });
                    assert.ok(lastExample.top >= lastExample.containerTop && lastExample.bottom <= lastExample.containerBottom + 1,
                        JSON.stringify(lastExample));
                    if (mode.width === 320 && zoom === 2) {
                        await captureDifficulty(page, `difficulty-${theme}-320-2-scrolled.png`);
                    }
                    await page.keyboard.press('Escape');
                    await legend.waitFor({ state: 'hidden' });
                    const trigger = page.locator('[data-copylc-library-open="categories"]');
                    const mobile = await trigger.isVisible();
                    if (mobile) {
                        const buttons = await page.locator('[data-copylc-library-open]').evaluateAll((nodes) => nodes.map((node) => {
                            const bounds = node.getBoundingClientRect();
                            return { left: bounds.left, right: bounds.right, width: innerWidth,
                                clientWidth: node.clientWidth, scrollWidth: node.scrollWidth };
                        }));
                        for (const button of buttons) {
                            assert.ok(button.left >= 0 && button.right <= button.width + 1
                                && button.scrollWidth <= button.clientWidth + 1, JSON.stringify({ mode, zoom, button }));
                        }
                        for (const name of ['categories', 'tools']) {
                            const button = page.locator(`[data-copylc-library-open="${name}"]`);
                            await button.focus();
                            assert.equal(await button.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                            await page.keyboard.press('Enter');
                            const dialog = page.locator('#copylc-library-dialog');
                            await dialog.waitFor({ state: 'visible' });
                            const geometry = await dialog.evaluate((node) => {
                                const bounds = node.getBoundingClientRect();
                                return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom,
                                    width: innerWidth, height: innerHeight };
                            });
                            assert.ok(geometry.left >= 0 && geometry.right <= geometry.width + 1
                                && geometry.top >= 0 && geometry.bottom <= geometry.height + 1, JSON.stringify(geometry));
                            const close = await dialog.locator('[data-copylc-library-close]').boundingBox();
                            assert.ok(close.x >= geometry.left && close.x + close.width <= geometry.right + 1,
                                JSON.stringify({ mode, zoom, close, geometry }));
                            if (name === 'categories') {
                                const summary = dialog.locator('details > summary').first();
                                await summary.focus();
                                await page.keyboard.press('Enter');
                                const link = dialog.locator('details[open] [data-copylc-category]').first();
                                assert.ok((await link.getAttribute('href')).includes('category'));
                                const bubble = dialog.locator('.copylc-library-category-bubble:popover-open');
                                await bubble.waitFor({ state: 'visible' });
                                const opening = await bubble.evaluate(async (node) => {
                                    const transitions = node.getAnimations();
                                    await Promise.all(transitions.map((animation) => animation.finished));
                                    return transitions.some((animation) => animation.transitionProperty === 'scale');
                                });
                                if (zoom === 1) assert.equal(opening, true);
                                await link.focus();
                                assert.equal(await link.evaluate((node) => node === document.activeElement), true);
                                const bounds = await bubble.evaluate((node) => {
                                    const box = node.getBoundingClientRect();
                                    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom,
                                        width: innerWidth, height: innerHeight, scroll: node.scrollWidth, client: node.clientWidth,
                                        buttons: [...node.querySelectorAll('a')].map((entry) => {
                                            const range = document.createRange();
                                            range.selectNodeContents(entry);
                                            return { width: entry.offsetWidth, text: range.getBoundingClientRect().width,
                                                padding: Number.parseFloat(getComputedStyle(entry).paddingInlineStart) };
                                        }) };
                                });
                                assert.ok(bounds.left >= 0 && bounds.right <= bounds.width + 1
                                    && bounds.top >= 0 && bounds.bottom <= bounds.height + 1, JSON.stringify(bounds));
                                assert.ok(bounds.scroll <= bounds.client + 1, JSON.stringify(bounds));
                                assert.ok(bounds.buttons.every((entry) => entry.width <= Math.max(48, entry.text + entry.padding * 2 + 3)),
                                    JSON.stringify(bounds));
                                if (mode.width === 320 && theme === 'dark') await captureDifficulty(page, `category-bubble-${zoom}.png`);
                                await page.keyboard.press('Escape');
                                const closedBubble = dialog.locator('.copylc-library-category-bubble').first();
                                if (zoom === 1) {
                                    const closing = await closedBubble.evaluate((node) => node.getAnimations()
                                        .find((animation) => animation.transitionProperty === 'scale')
                                        ?.effect.getKeyframes().map((frame) => frame.scale));
                                    assert.deepEqual(closing, ['1', '0.88']);
                                }
                                await closedBubble.waitFor({ state: 'hidden' });
                                assert.equal(await dialog.isVisible(), true);
                                assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
                            }
                            if (mode.width === 320 && theme === 'dark') {
                                await captureDifficulty(page, `dialog-${name}-${zoom}.png`);
                            }
                            await page.keyboard.press('Escape');
                            await dialog.waitFor({ state: 'hidden' });
                            assert.equal(await button.evaluate((node) => node === document.activeElement), true);
                        }
                    } else {
                        const columns = await page.locator('.copylc-library').evaluate((node) => {
                            const bounds = (selector) => node.querySelector(selector).getBoundingClientRect().toJSON();
                            return { left: bounds('.copylc-library__categories'), main: bounds('.copylc-library__main'),
                                right: bounds('.copylc-library__aside') };
                        });
                        assert.ok(columns.left.right <= columns.main.left && columns.main.right <= columns.right.left);
                        const originalRails = await page.locator('.copylc-library__sticky')
                            .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
                        await page.locator('.copylc-library__main').evaluate((node) => { node.style.minHeight = '240vh'; });
                        await page.evaluate(() => window.scrollTo(0, innerHeight));
                        const sticky = await page.locator('.copylc-library__sticky').evaluateAll((nodes) => nodes.map((node) => ({
                            top: node.getBoundingClientRect().top, expected: Number.parseFloat(getComputedStyle(node).top),
                            bottom: node.getBoundingClientRect().bottom, height: innerHeight,
                        })));
                        for (const item of sticky) {
                            assert.ok(Math.abs(item.top - item.expected) <= 1, JSON.stringify(item));
                            assert.ok(item.bottom <= item.height + 1, JSON.stringify(item));
                        }
                        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
                        const finalRails = await page.locator('.copylc-library__sticky')
                            .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
                        assert.deepEqual(finalRails, originalRails);
                        await page.evaluate(() => window.scrollTo(0, 0));
                    }
                    assert.deepEqual(errors, []);
                    const tableBounds = await page.locator('.data-table').evaluateAll((nodes) => nodes.map((node) => ({
                        width: node.getBoundingClientRect().width, available: node.parentElement.clientWidth,
                        scroll: node.scrollWidth, hidden: node.dataset.copylcLibraryHide,
                    })));
                    assert.ok(tableBounds.every((table) => table.width <= table.available + 1 && table.scroll <= table.available + 1),
                        JSON.stringify(tableBounds));
                    await captureDifficulty(page, `${theme}-${mode.width}-${mode.height}-${mode.edge}-${zoom}.png`);
                    const alignment = await page.evaluate(() => {
                        const heading = document.querySelector('.copylc-library-problem-heading').getBoundingClientRect();
                        const number = document.querySelector('.copylc-library-problem > b').getBoundingClientRect();
                        return { heading: heading.left + heading.width / 2, number: number.left + number.width / 2 };
                    });
                    assert.ok(Math.abs(alignment.heading - alignment.number) <= 1, JSON.stringify({ mode, zoom, alignment }));
                    results.push({ path: '/p', browser: 'Edge', theme, signedIn: false, viewport: mode,
                        zoom, mobile, geometry: initial, corners, errors });
                    await page.locator('.data-table').evaluateAll((tables, cell) => {
                        const header = tables.find((table) => table.querySelector('thead'));
                        const status = document.createElement('th');
                        status.className = 'col--status';
                        status.textContent = '状态';
                        header.querySelector('thead tr').prepend(status);
                        for (const table of tables) {
                            const column = document.createElement('col');
                            column.className = 'col--status';
                            table.querySelector('colgroup').prepend(column);
                        }
                        for (const row of tables.flatMap((table) => [...table.querySelectorAll('tbody tr')])) {
                            row.insertAdjacentHTML('afterbegin', cell);
                            row.querySelector('.copylc-library-problem > b').textContent = '123456';
                        }
                    }, statusCell);
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    const scoreGeometry = await page.locator('.data-table').filter({ has: page.locator('tbody') }).first().evaluate((table) => ({
                        width: table.getBoundingClientRect().width, available: table.parentElement.clientWidth,
                        statuses: [...table.querySelectorAll('tbody .col--status__text')].map((node) => ({
                            width: node.getBoundingClientRect().width, available: node.closest('td').getBoundingClientRect().width,
                            score: node.querySelector('a > span').textContent.trim(),
                            iconCenter: (() => {
                                const box = node.querySelector('.record-status--icon').getBoundingClientRect();
                                return box.top + box.height / 2;
                            })(),
                            scoreCenter: (() => {
                                const box = node.querySelector('a > span').getBoundingClientRect();
                                return box.top + box.height / 2;
                            })(),
                        })),
                    }));
                    assert.ok(scoreGeometry.width <= scoreGeometry.available + 1, JSON.stringify({ mode, zoom, scoreGeometry }));
                    assert.ok(scoreGeometry.statuses.every((status) => status.score === '100' && status.width <= status.available + 1),
                        JSON.stringify(scoreGeometry));
                    assert.ok(scoreGeometry.statuses.every((status) => Math.abs(status.iconCenter - status.scoreCenter) <= 0.5),
                        JSON.stringify(scoreGeometry));
                    if ((mode.width === 320 && theme === 'dark') || (mode.width === 1440 && mode.edge === 'top')) {
                        await page.locator('.data-table tbody tr').first().evaluate((row) => {
                            const toolbar = document.querySelector('.copylc-library__toolbar');
                            const header = document.querySelector('.section__table-header');
                            const headerBottom = document.querySelector('.copylc-header').getBoundingClientRect().bottom;
                            const top = Number.parseFloat(getComputedStyle(document.documentElement)
                                .getPropertyValue('--copylc-sidebar-sticky-top')) || headerBottom;
                            const safe = top + toolbar.getBoundingClientRect().height + (header?.getBoundingClientRect().height || 0);
                            window.scrollTo(0, scrollY + row.getBoundingClientRect().top - safe);
                        });
                        await captureDifficulty(page, `score-${theme}-${mode.width}-${zoom}.png`);
                    }
                    await page.locator('.copylc-library-content .pager').first().evaluate((node, markup) => {
                        node.outerHTML = markup;
                    }, paginationSample);
                    const sample = page.locator('.copylc-library-content .pager').first();
                    const pageLink = sample.locator('a.page').first();
                    assert.equal(await pageLink.getAttribute('href'), '?page=9&q=alignment&sort=recent');
                    await pageLink.focus();
                    assert.equal(await pageLink.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    const pagerBounds = await sample.evaluate((node) => ({ width: node.clientWidth, scroll: node.scrollWidth,
                        available: node.parentElement.clientWidth, links: [...node.querySelectorAll('a')]
                            .filter((item) => item.getClientRects().length).map((item) => ({
                                height: item.getBoundingClientRect().height, scroll: item.scrollWidth, width: item.clientWidth,
                            })) }));
                    assert.ok(pagerBounds.scroll <= pagerBounds.width + 1 && pagerBounds.width <= pagerBounds.available + 1
                        && pagerBounds.links.every((link) => link.height >= 44 && link.scroll <= link.width + 1), JSON.stringify(pagerBounds));
                    await page.locator('.copylc-library-problem-tags').first().evaluate((node, markup) => {
                        node.innerHTML = markup;
                        for (const table of document.querySelectorAll('.data-table')) table.classList.remove('hide-problem-tag');
                    }, tagsSample);
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    const tagLinks = page.locator('.copylc-library-problem-tags').first().locator('.problem__tag-link');
                    assert.equal(new URL(await tagLinks.last().getAttribute('href'), base).searchParams.get('q'), 'category:"Graph Theory"');
                    const tags = await tagLinks.evaluateAll((nodes) => nodes.map((node) => {
                        const bounds = node.getBoundingClientRect();
                        const style = getComputedStyle(node);
                        return { width: bounds.width, height: bounds.height, radius: Number.parseFloat(style.borderTopLeftRadius),
                            whiteSpace: style.whiteSpace, overflow: style.textOverflow, scroll: node.scrollWidth, available: node.clientWidth };
                    }));
                    if (await tagLinks.first().isVisible()) {
                        if (tags[1].width) assert.ok(tags[1].width > tags[0].width, JSON.stringify(tags));
                        assert.ok(tags.filter((tag) => tag.width).every((tag) => tag.radius >= tag.height / 2 && tag.whiteSpace === 'nowrap'
                            && tag.overflow === 'clip' && tag.scroll <= tag.available + 1), JSON.stringify(tags));
                        await tagLinks.first().focus();
                        assert.equal(await tagLinks.first().evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                        await page.waitForFunction(({ tag, color }) => getComputedStyle(tag).color === color, {
                            tag: await tagLinks.first().elementHandle(), color: await configuredColor(page, theme, '--lc-link'),
                        });
                    } else {
                        assert.ok(initial.width < 1150, JSON.stringify({ mode, zoom, tags }));
                    }
                    if (mode.width === 1440 && zoom === 1 && mode.edge === 'top') {
                        assert.equal(await page.locator('th.col--ac-tried').isVisible(), true);
                        assert.equal(await page.locator('td.col--ac-tried').first().isVisible(), true);
                    }
                    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
                    results.at(-1).pagination = pagination;
                    results.at(-1).tags = tags;
                    if (mode.width === 1440 && mode.edge === 'top') {
                        await captureDifficulty(page, `pagination-${theme}-${zoom}.png`);
                    }
                    assert.deepEqual(errors, []);
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});

test('deployed category display values translate in every language without changing their filter identifiers', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'locales-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        for (const language of ['en', 'zh', 'zh_TW', 'ko']) {
            const messages = load(readFileSync(resolve(packageRoot, `locales/${language}.yaml`), 'utf8'));
            assert.equal((await context.request.get(new URL(`/language/${language}`, base).href,
                { headers: { referer: new URL('/p', base).href } })).status(), 200);
            for (const zoom of [1, 2]) {
                assert.equal(await settings.evaluate((value) => new Promise((done) => {
                    window.chrome.settingsPrivate.setDefaultZoom(value, done);
                }), zoom), true);
                for (const [index, viewport] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]].entries()) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width: viewport[0], height: viewport[1] });
                    await page.emulateMedia({ reducedMotion: 'reduce' });
                    const theme = index % 2 ? 'dark' : 'light';
                    await page.addInitScript((value) => localStorage.setItem('copylc-ui/theme', value), theme);
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    assert.equal((await page.goto(new URL('/p', base).href)).status(), 200);
                    await page.bringToFront();
                    assert.equal(await page.locator('html').getAttribute('lang'), language);
                    await page.waitForFunction(() => document.querySelector('.data-table')?.hasAttribute('data-copylc-library-hide'));
                    const labels = await page.locator('[data-copylc-category]').evaluateAll((nodes) => nodes.map((node) => ({
                        key: node.dataset.copylcCategory, text: node.textContent.trim(), url: new URL(node.href).searchParams.get('q'),
                    })));
                    assert.ok(labels.length > 0);
                    for (const label of labels) {
                        assert.equal(label.text, messages[`copylc.category.${label.key}`] || label.key, JSON.stringify({ language, label }));
                        assert.ok(label.url.includes(label.key), JSON.stringify(label));
                    }
                    const open = page.locator('[data-copylc-library-open="categories"]');
                    if (await open.isVisible()) await open.click();
                    const categories = page.locator('[data-copylc-library-categories]');
                    const geometry = await categories.evaluate((grid) => ({
                        width: grid.clientWidth, scroll: grid.scrollWidth, flow: getComputedStyle(grid).gridAutoFlow,
                        buttons: [...grid.querySelectorAll(':scope > a, :scope > details > summary')].map((button) => {
                            const range = document.createRange();
                            range.selectNodeContents(button);
                            return { text: range.getBoundingClientRect().toJSON(), bounds: button.getBoundingClientRect().toJSON(),
                                whiteSpace: getComputedStyle(button).whiteSpace };
                        }),
                    }));
                    assert.ok(geometry.width >= geometry.scroll && geometry.flow.includes('dense'), JSON.stringify(geometry));
                    assert.ok(geometry.buttons.every((button) => button.whiteSpace === 'nowrap'
                        && button.text.left >= button.bounds.left - 1 && button.text.right <= button.bounds.right + 1),
                    JSON.stringify({ language, viewport, zoom, geometry }));
                    await categories.locator('summary').first().press('Enter');
                    const bubble = page.locator('.copylc-library-category-bubble:popover-open');
                    await bubble.waitFor({ state: 'visible' });
                    await bubble.locator('a').first().focus();
                    await page.keyboard.press('Escape');
                    await bubble.waitFor({ state: 'hidden' });
                    await captureDifficulty(page, `categories-${language}-${viewport[0]}-${viewport[1]}-${zoom}.png`);
                    assert.deepEqual(errors, []);
                    results.push({ language, viewport, zoom, theme, signedIn: false, labels: labels.length, geometry, errors });
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'locales-results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
test('deployed library search renders category pills and themed controls at native zoom', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-controls-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => window.chrome.settingsPrivate.setDefaultZoom(value, done)), zoom),
                true);
            assert.equal(await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const [index, [width, height]] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]].entries()) {
                const theme = index % 2 === 0 ? 'light' : 'dark';
                const page = await context.newPage();
                await page.setViewportSize({ width, height });
                await page.emulateMedia({ reducedMotion: 'reduce' });
                await page.addInitScript((selected) => {
                    localStorage.setItem('copylc-ui/theme', selected);
                    localStorage.setItem('copylc-ui/component-background-opacity', '0');
                    localStorage.setItem('copylc-ui/navigation-edge', 'top');
                }, theme);
                const featureAlpha = async (path) => {
                    assert.equal((await page.goto(new URL(path, base).href)).status(), 200);
                    const features = await page.locator('.copylc-feature').evaluateAll((nodes) =>
                        nodes.map((node) => getComputedStyle(node).backgroundImage));
                    assert.equal(features.length, 4);
                    assert.ok(features.every((background) => (background.match(/\/ 0\.3\)/g) || []).length === 2), JSON.stringify(features));
                    return features;
                };
                const homepage = await featureAlpha('/');
                const library = await featureAlpha('/p');
                const category = await page.locator('[data-copylc-category]').first().evaluate((node) =>
                    ({ value: node.dataset.copylcCategory, label: node.textContent.trim() }));
                const original = page.locator('#searchForm input[name="q"]');
                const editor = page.locator('[data-copylc-library-query]');
                const pill = page.locator('.copylc-library-query-tag');
                const filter = `category:${JSON.stringify(category.value)}`;
                await editor.fill(`${filter} P1000`);
                await pill.waitFor();
                assert.equal(await editor.inputValue(), 'P1000');
                assert.equal(await original.inputValue(), `${filter} P1000`);
                assert.equal(await pill.textContent(), `${category.label}×`);
                assert.equal(await pill.evaluate((node) => node.nextElementSibling.textContent), ' ');
                assert.ok(await pill.evaluate((node) => {
                    const shell = node.closest('.copylc-library-search-editor').getBoundingClientRect();
                    const chip = node.getBoundingClientRect();
                    return chip.left >= shell.left && chip.right <= shell.right && chip.top >= shell.top && chip.bottom <= shell.bottom
                        && node.scrollHeight <= node.clientHeight + 1
                        && getComputedStyle(node).borderRadius !== '50%';
                }));
                await editor.press('Home');
                await editor.press('ArrowLeft');
                assert.ok(await pill.evaluate((node) => node.matches(':focus-visible')));
                await pill.press('Backspace');
                assert.equal(await pill.count(), 0);
                assert.equal(await original.inputValue(), 'P1000');
                await editor.fill(`${filter} P1000`);
                await pill.waitFor();
                await editor.press('Home');
                await editor.press('Backspace');
                assert.equal(await pill.count(), 0);
                assert.equal(await original.inputValue(), 'P1000');
                await editor.fill(`${filter} P1000`);
                await pill.waitFor();
                const sort = page.locator('#searchForm select[name="sort"]');
                const view = page.locator('select[data-copylc-library-view]');
                for (const select of [sort, view]) {
                    await select.focus();
                    assert.equal(await select.evaluate((node) => getComputedStyle(node).appearance), 'base-select');
                    await select.press('Space');
                    assert.equal(await select.evaluate((node) => node.matches(':open')), true);
                    const picker = await select.evaluate((node) => {
                        const style = getComputedStyle(node, '::picker(select)');
                        return { radius: Number.parseFloat(style.borderTopLeftRadius), border: style.borderTopStyle };
                    });
                    assert.ok(picker.radius > 0 && picker.border === 'solid', JSON.stringify(picker));
                    await select.press('Escape');
                }
                await editor.evaluate((node) => node.focus({ preventScroll: true }));
                await pill.evaluate((node) => {
                    const header = document.querySelector('.copylc-header').getBoundingClientRect();
                    const button = node.getBoundingClientRect();
                    const toolbar = getComputedStyle(document.querySelector('.copylc-library__toolbar'));
                    const boundary = toolbar.position === 'sticky' ? Math.min(innerHeight, Number.parseFloat(toolbar.top)) : innerHeight;
                    const visibleCenter = (header.bottom + boundary) / 2;
                    window.scrollBy(0, button.top + button.height / 2 - visibleCenter);
                });
                await pill.click();
                assert.equal(await original.inputValue(), 'P1000');
                assert.ok(await editor.evaluate((node) => node === document.activeElement));
                const geometry = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
                assert.ok(geometry.scroll <= geometry.width + 1, JSON.stringify(geometry));
                let editHover;
                if (width === 1440 && zoom === 1) {
                    const edit = page.locator('.copylc-library__aside [name="enter-edit-mode"]');
                    await page.locator('.copylc-library__aside > .copylc-library__sticky').evaluate((rail) => {
                        const link = document.createElement('a');
                        link.href = '#';
                        link.name = 'enter-edit-mode';
                        link.className = 'menu__link';
                        link.textContent = 'Enter Edit Mode';
                        rail.prepend(link);
                    });
                    const idle = await edit.evaluate((node) => getComputedStyle(node).backgroundColor);
                    await edit.hover();
                    editHover = await edit.evaluate((node) => {
                        const style = getComputedStyle(node);
                        return { opacity: Number(style.opacity), color: style.backgroundColor, border: style.borderInlineStartColor };
                    });
                    assert.ok(editHover.opacity < 1 && editHover.color !== idle && editHover.border === 'rgba(0, 0, 0, 0)');
                    await captureDifficulty(page, 'search-controls-desktop.png');
                }
                if (width === 320 && zoom === 2) await captureDifficulty(page, 'search-controls-mobile.png');
                results.push({ width, height, zoom, theme, homepage, library, geometry, editHover });
                await page.close();
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'search-control-results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
