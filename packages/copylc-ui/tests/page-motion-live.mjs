import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-page-motion-live');
mkdirSync(artifacts, { recursive: true });

test('deployed pages reveal components after layout and keep navigation stable through real document transitions', async () => {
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
            for (const [index, viewport] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]].entries()) {
                const page = await context.newPage();
                await page.setViewportSize({ width: viewport[0], height: viewport[1] });
                const reduced = zoom === 2 && index % 2 === 1;
                const theme = index % 2 ? 'dark' : 'light';
                await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
                await page.addInitScript((value) => {
                    localStorage.setItem('copylc-ui/theme', value);
                    localStorage.setItem('copylc-ui/library-view', 'detailed');
                    window.componentReveals = [];
                    window.navigationFrames = [];
                    window.navigationLoadingFrames = [];
                    window.componentPaintFrames = [];
                    const identities = new WeakMap();
                    let identity = 0;
                    window.removedStyles = [];
                    new MutationObserver((records) => {
                        for (const record of records) {
                            for (const node of record.removedNodes) {
                                if (node instanceof HTMLLinkElement && node.matches('link[href^="/copylc-ui.css"]')) {
                                    window.removedStyles.push(node.href);
                                }
                            }
                        }
                    }).observe(document, { subtree: true, childList: true });
                    let count = 0;
                    const sample = () => {
                        const main = document.querySelector('#copylc-main, #panel > .main');
                        if (main) {
                            const selector = '.section, .copylc-pane, .copylc-profile__sidebar, .copylc-discussions,'
                                + ' .copylc-problem-description, .copylc-feature, .copylc-library-item, .copylc-library-list-head,'
                                + ' .pager, .copylc-feed__heading, .copylc-aside-note, .copylc-library__toolbar';
                            const selected = [...main.querySelectorAll(selector)].filter((element) => !element.parentElement.closest(selector));
                            selected.push(...[...main.children].filter((element) => !element.matches('script, style, dialog')
                                && !selected.some((component) => element.contains(component))));
                            window.componentPaintFrames.push(selected.map((element) => {
                                if (!identities.has(element)) identities.set(element, ++identity);
                                let opacity = 1;
                                for (let current = element; current; current = current.parentElement) {
                                    opacity *= Number(getComputedStyle(current).opacity);
                                }
                                return { id: identities.get(element), type: element.className, opacity };
                            }));
                        }
                        const links = [...document.querySelectorAll('[data-copylc-nav-primary]')];
                        const header = document.querySelector('.copylc-header');
                        if (header) {
                            const controls = [...header.querySelectorAll('.copylc-brand, [data-copylc-nav-primary],'
                                + ' .copylc-nav__account > a, .copylc-nav__account > details > summary,'
                                + ' .copylc-nav__utilities > *, .copylc-user-card, [data-copylc-nav-drag]')];
                            window.navigationLoadingFrames.push({ ready: header.hasAttribute('data-copylc-nav-ready'),
                                controls: controls.map((element) => {
                                    const bounds = element.getBoundingClientRect();
                                    return { label: element.getAttribute('aria-label'), x: bounds.x, y: bounds.y,
                                        width: bounds.width, height: bounds.height,
                                        painted: element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
                                        hit: element.contains(document.elementFromPoint(bounds.x + bounds.width / 2,
                                            bounds.y + bounds.height / 2)) };
                                }) });
                        }
                        if (links.length && header?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
                            window.navigationFrames.push(links.map((link) => {
                                const bounds = link.getBoundingClientRect();
                                return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
                            }));
                        }
                        if (++count < 90) requestAnimationFrame(sample);
                    };
                    requestAnimationFrame(sample);
                    const animate = Element.prototype.animate;
                    Element.prototype.animate = function (frames, options) {
                        if (Array.isArray(frames) && frames[1]?.opacity === 0 && options.fill === 'both'
                            && this.closest('#copylc-main, #panel > .main')) {
                            sessionStorage.setItem('copylc-test-live-exit', 'true');
                        }
                        if (Array.isArray(frames) && frames.length === 2 && frames[0].opacity === 0 && frames[1].opacity === 1) {
                            window.componentReveals.push({ className: this.className, top: this.getBoundingClientRect().top,
                                duration: options.duration, delay: options.delay || 0, time: performance.now(),
                                phase: document.documentElement.dataset.copylcPagePhase,
                                ownReady: !this.closest('[data-copylc-motion-layout="pending"]')
                                    && !this.querySelector('[data-copylc-motion-layout="pending"]'),
                                needsTable: this.matches('.copylc-library-item, .copylc-library-list-head'),
                                tableReady: !document.querySelector('.copylc-library')
                                    || document.querySelector('.data-table')?.hasAttribute('data-copylc-library-hide') });
                        }
                        return animate.call(this, frames, options);
                    };
                    addEventListener('pagereveal', (event) => {
                        if (event.viewTransition) {
                            event.viewTransition.ready.then(() => {
                                window.outgoingAnimations = document.getAnimations().filter((animation) =>
                                    animation.animationName === 'copylc-page-fade-out').map((animation) => ({
                                    index: Number(animation.effect.pseudoElement.match(/copylc-page-part-(\d+)/)?.[1]),
                                    delay: animation.effect.getTiming().delay, duration: animation.effect.getTiming().duration,
                                }));
                                window.exitFrames = [];
                                const main = document.querySelector('#copylc-main, #panel > .main');
                                const sampleExit = () => {
                                    if (!document.documentElement.hasAttribute('data-copylc-page-enter-wait')) return;
                                    window.exitFrames.push({ main: getComputedStyle(main).opacity, started: window.componentReveals.length,
                                        old: getComputedStyle(document.documentElement, '::view-transition-old(copylc-page-part-0)').opacity });
                                    requestAnimationFrame(sampleExit);
                                };
                                sampleExit();
                                window.navigationSnapshot = {
                                    name: getComputedStyle(document.querySelector('.copylc-nav')).viewTransitionName,
                                    opacity: getComputedStyle(document.documentElement, '::view-transition-new(copylc-navigation)').opacity,
                                    animation: getComputedStyle(document.documentElement, '::view-transition-group(copylc-navigation)').animationName,
                                };
                            }).catch(() => {});
                        }
                    });
                }, theme);
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                let navigationBounds;
                for (const path of ['/', '/p', '/p/P1000', '/user/1', '/ranking', '/login']) {
                    assert.equal((await page.goto(new URL(path, base).href)).status(), 200, path);
                    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-phase'));
                    const reveals = await page.evaluate(() => window.componentReveals);
                    const focused = await page.evaluate(() => document.querySelector('#copylc-main, #panel > .main')
                        .contains(document.activeElement));
                    if (reduced) assert.equal(reveals.length, 0, JSON.stringify({ path, reveals }));
                    else {
                        assert.ok(reveals.length > 0 || focused, path);
                        assert.ok(reveals.every((item) => item.duration >= 500 && item.ownReady
                            && (!item.needsTable || item.tableReady) && item.delay === 0), JSON.stringify({ path, reveals }));
                        if (path === '/p') {
                            assert.ok(reveals.some((item) => item.className.includes('copylc-library-list-head')));
                            assert.equal(reveals.filter((item) => item.className.includes('pager')).length, 2);
                        }
                        if (path === '/p/P1000') {
                            assert.equal(reveals.filter((item) => item.className.includes('copylc-problem-description')).length, 1);
                        }
                    }
                    await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) =>
                        animation.effect?.target?.closest?.('#copylc-main, #panel > .main')).map((animation) => animation.finished.catch(() => {}))));
                    const geometry = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
                        zoom: getComputedStyle(document.documentElement).zoom,
                        header: document.querySelector('.copylc-header').getBoundingClientRect().toJSON(),
                        opacity: getComputedStyle(document.querySelector('#copylc-main, #panel > .main')).opacity }));
                    assert.ok(geometry.scroll <= geometry.width + 1, JSON.stringify({ path, viewport, zoom, geometry }));
                    assert.equal(geometry.zoom, '1');
                    assert.equal(geometry.opacity, '1');
                    assert.deepEqual(await page.evaluate(() => window.removedStyles), []);
                    assert.equal(await page.locator('[data-copylc-style-priority]').count(), 1);
                    const navigationFrames = await page.evaluate(() => window.navigationFrames);
                    const loadingFrames = await page.evaluate(() => window.navigationLoadingFrames);
                    const componentPaintFrames = await page.evaluate(() => window.componentPaintFrames);
                    const opacities = new Map();
                    for (const frame of componentPaintFrames) {
                        for (const component of frame) {
                            assert.ok(component.opacity + 0.001 >= (opacities.get(component.id) ?? 0),
                                JSON.stringify({ path, viewport, zoom, component, previous: opacities.get(component.id) }));
                            opacities.set(component.id, component.opacity);
                        }
                    }
                    const settledControls = loadingFrames.at(-1).controls;
                    for (const frame of loadingFrames) {
                        if (!frame.ready) {
                            assert.ok(frame.controls.every((control) => !control.painted), JSON.stringify({ path, frame }));
                            continue;
                        }
                        assert.equal(frame.controls.length, settledControls.length, JSON.stringify({ path, frame }));
                        for (const [controlIndex, control] of frame.controls.entries()) {
                            assert.ok(control.painted && control.hit, JSON.stringify({ path, viewport, zoom, frame }));
                            for (const property of ['x', 'y', 'width', 'height']) {
                                assert.ok(Math.abs(control[property] - settledControls[controlIndex][property]) <= 1,
                                    JSON.stringify({ path, viewport, zoom, control, settled: settledControls[controlIndex] }));
                            }
                        }
                    }
                    const finalBounds = navigationFrames.at(-1);
                    navigationBounds ||= finalBounds;
                    for (const frame of [...navigationFrames, navigationBounds]) {
                        assert.equal(frame.length, finalBounds.length);
                        for (const [link, bounds] of frame.entries()) {
                            for (const key of ['x', 'y', 'width', 'height']) {
                                assert.ok(Math.abs(bounds[key] - finalBounds[link][key]) <= 1,
                                    JSON.stringify({ path, viewport, zoom, bounds, expected: finalBounds[link] }));
                            }
                        }
                    }
                    assert.deepEqual(errors, []);
                    results.push({ path, viewport, zoom, reduced, theme, signedIn: false, geometry, reveals,
                        navigationFrames, loadingFrames, componentPaintFrames });
                    if (path === '/p') {
                        await page.reload();
                        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-phase'));
                        assert.ok(reduced || (await page.evaluate(() => window.componentReveals.length)) > 0);
                    }
                }
                if (!reduced) {
                    await page.locator('.copylc-nav__links a').first().click();
                    await page.waitForFunction(() => window.outgoingAnimations !== undefined);
                    const outgoing = await page.evaluate(() => window.outgoingAnimations);
                    assert.ok(outgoing.every((animation) => animation.duration > 0 && animation.duration <= 180),
                        JSON.stringify(outgoing));
                    assert.deepEqual(await page.evaluate(() => window.navigationSnapshot), {
                        name: 'copylc-navigation', opacity: '1', animation: 'none',
                    });
                }
                await page.goto(new URL('/p', base).href);
                await page.evaluate(() => sessionStorage.removeItem('copylc-test-live-exit'));
                await page.locator('select[data-copylc-library-view]').selectOption('cards');
                await page.waitForFunction(() => document.querySelector('.copylc-library-items').style.gridTemplateColumns.includes('repeat'));
                const card = page.locator('.copylc-card-id').first();
                const problem = await card.evaluate((link) => link.href);
                await card.evaluate((link) => {
                    const header = document.querySelector('.copylc-header').getBoundingClientRect();
                    const target = link.getBoundingClientRect();
                    const toolbar = getComputedStyle(document.querySelector('.copylc-library__toolbar'));
                    const boundary = toolbar.position === 'sticky' ? Math.min(innerHeight, Number.parseFloat(toolbar.top)) : innerHeight;
                    const visibleCenter = (header.bottom + boundary) / 2;
                    window.scrollBy(0, target.top + target.height / 2 - visibleCenter);
                });
                await card.click();
                await page.waitForURL(problem, { waitUntil: 'commit' });
                await page.waitForFunction(() => window.outgoingAnimations !== undefined);
                const cardExit = await page.evaluate(() => window.outgoingAnimations.sort((first, second) => first.index - second.index));
                if (reduced) assert.deepEqual(cardExit, []);
                else {
                    assert.equal(await page.evaluate(() => sessionStorage.getItem('copylc-test-live-exit')), 'true');
                    assert.ok(cardExit.every(({ delay, duration }) => delay + duration <= 360), JSON.stringify(cardExit));
                    assert.ok(cardExit.every(({ delay }, partIndex) => partIndex === 0 || delay >= cardExit[partIndex - 1].delay),
                        JSON.stringify({ viewport, zoom, cardExit }));
                    assert.deepEqual(await page.evaluate(() => window.navigationSnapshot), {
                        name: 'copylc-navigation', opacity: '1', animation: 'none',
                    });
                }
                await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-swap')
                    && !document.documentElement.hasAttribute('data-copylc-page-phase'));
                const exitFrames = await page.evaluate(() => window.exitFrames);
                if (reduced || !cardExit.length) assert.deepEqual(exitFrames, []);
                else {
                    assert.ok(exitFrames.length > 0, JSON.stringify(cardExit));
                    assert.ok(exitFrames.every(({ main, started }) => main === '0' && started === 0), JSON.stringify(exitFrames));
                }
                results.push({ from: '/p', to: new URL(problem).pathname, viewport, zoom, reduced, theme, cardExit, exitFrames });
                await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) =>
                    animation.effect?.target?.closest?.('#copylc-main, #panel > .main')).map((animation) => animation.finished.catch(() => {}))));
                await page.screenshot({ path: resolve(artifacts, `${viewport[0]}-${viewport[1]}-${zoom}.png`), fullPage: true });
                await page.close();
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
