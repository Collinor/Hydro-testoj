import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, environment, fixture, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-problem-entry-live');
mkdirSync(artifacts, { recursive: true });

test('deployed search updates once and the complete problem card reveals with Copy already in its header', async () => {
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
                for (const [width, height] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]]) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    const reduced = zoom === 2 && width === 768;
                    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    const searches = [];
                    let documents = 0;
                    page.on('request', (request) => {
                        const url = new URL(request.url());
                        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
                        if (url.pathname === '/p' && url.searchParams.get('pjax') === '1') searches.push(url.href);
                    });
                    await page.addInitScript((selected) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', 'top');
                        window.entryDiagnostic = { transitions: [], reveals: [], frames: [] };
                        const original = document.startViewTransition.bind(document);
                        document.startViewTransition = (...args) => {
                            window.entryDiagnostic.transitions.push(performance.now());
                            return original(...args);
                        };
                        const animate = Element.prototype.animate;
                        Element.prototype.animate = function (frames, options) {
                            if (this.matches('.copylc-problem-description') && frames?.[0]?.opacity === 0 && frames?.[1]?.opacity === 1) {
                                window.entryDiagnostic.reveals.push({ time: performance.now(), duration: options.duration });
                            }
                            return animate.call(this, frames, options);
                        };
                        let frames = 0;
                        const sample = () => {
                            const card = document.querySelector('.copylc-problem-description');
                            if (card) {
                                const copy = document.querySelector('[name="problem-sidebar__copy"]');
                                window.entryDiagnostic.frames.push({ opacity: Number(getComputedStyle(card).opacity),
                                    copyInHeader: !copy || !!copy.closest('[data-copylc-problem-tools]'),
                                    sidebarCopies: document.querySelectorAll('.copylc-problem-actions [name="problem-sidebar__copy"]').length });
                            }
                            if (++frames < 120) requestAnimationFrame(sample);
                        };
                        requestAnimationFrame(sample);
                    }, theme);
                    assert.equal((await page.goto(new URL('/p', base).href)).status(), 200);
                    await page.locator('.copylc-library .section.visible').first().waitFor({ state: 'attached' });
                    const input = page.locator('#searchForm input[type="search"]');
                    await input.focus();
                    assert.equal(await input.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    const list = await page.locator('[data-fragment-id="problem_list"]').elementHandle();
                    await input.fill('A');
                    await page.waitForFunction((node) => !node.isConnected, list);
                    await page.waitForFunction(() => document.querySelector('[data-fragment-id="problem_list"]')
                        .dataset.copylcMotionLayout === 'ready');
                    await page.waitForFunction(() => !document.querySelector('html').classList.contains('nprogress-busy'));
                    const search = await page.evaluate(() => ({ count: window.entryDiagnostic.transitions.length,
                        mainName: getComputedStyle(document.querySelector('#copylc-main')).viewTransitionName,
                        animations: document.getAnimations().map((animation) => animation.animationName),
                        focus: document.activeElement === document.querySelector('#searchForm input[type="search"]'),
                        width: innerWidth, scroll: document.documentElement.scrollWidth }));
                    assert.equal(searches.length, 1, JSON.stringify(searches));
                    assert.equal(documents, 1);
                    assert.equal(search.count, 1);
                    assert.equal(search.mainName, 'none');
                    assert.ok(!search.animations.includes('copylc-choice-in') && !search.animations.includes('copylc-choice-out'));
                    assert.equal(search.focus, true);
                    assert.ok(search.scroll <= search.width + 1, JSON.stringify(search));
                    assert.equal(new URL(page.url()).searchParams.get('q'), 'A');
                    const copyFixture = width === 1440 || width === 320;
                    if (copyFixture) {
                        await page.route(new URL('/p/P1000', base).href, async (route) => {
                            const response = await route.fetch();
                            const html = await response.text();
                            const marker = '<div class="copylc-problem-tools" data-copylc-problem-tools>';
                            assert.ok(html.includes(marker));
                            await route.fulfill({ response, body: html.replace(marker,
                                marker + environment.render('copylc/problem-copy.html', fixture())) });
                        });
                    }
                    assert.equal((await page.goto(new URL('/p/P1000', base).href)).status(), 200);
                    await page.locator('.copylc-problem-description .section.visible').first().waitFor({ state: 'attached' });
                    await page.evaluate(() => Promise.all(document.querySelector('.copylc-problem-description')
                        .getAnimations().map((animation) => animation.finished.catch(() => {}))));
                    const problem = await page.evaluate(() => ({ ...window.entryDiagnostic,
                        width: innerWidth, scroll: document.documentElement.scrollWidth,
                        zoom: getComputedStyle(document.documentElement).zoom,
                        opacity: getComputedStyle(document.querySelector('.copylc-problem-description')).opacity }));
                    assert.equal(problem.reveals.length, reduced ? 0 : 1, JSON.stringify(problem));
                    assert.equal(problem.opacity, '1');
                    assert.ok(problem.frames.length > 0 && problem.frames.every((frame) => frame.copyInHeader && frame.sidebarCopies === 0));
                    if (!reduced) {
                        assert.equal(problem.frames[0].opacity, 0, JSON.stringify(problem.frames));
                        assert.ok(problem.reveals.every((entry) => entry.duration >= 500));
                    }
                    assert.ok(problem.frames.every((frame, index) => !index || frame.opacity + 0.001 >= problem.frames[index - 1].opacity));
                    assert.ok(problem.scroll <= problem.width + 1, JSON.stringify(problem));
                    assert.equal(problem.zoom, '1');
                    if (copyFixture) {
                        const copy = page.locator('[data-copylc-problem-tools] [name="problem-sidebar__copy"]');
                        assert.equal(await copy.count(), 1);
                        await copy.focus();
                        assert.equal(await copy.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    }
                    await page.screenshot({ path: resolve(artifacts, `problem-${theme}-${width}-${height}-${zoom}.png`) });
                    assert.deepEqual(errors, []);
                    results.push({ theme, viewport: { width, height }, zoom, reduced, search,
                        searchRequests: searches, documentsBeforeProblem: 1, problem, copyFixture, signedIn: false, errors });
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
