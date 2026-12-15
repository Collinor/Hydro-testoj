import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, configuredColor, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-problem-layout-live');
mkdirSync(artifacts, { recursive: true });

test('problem and standard sidebar keep stable balanced geometry from first paint through scrolling and native zoom', async () => {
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
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        for (const zoom of JSON.parse(process.env.COPYLC_PROBLEM_LAYOUT_ZOOMS || '[1,2]')) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const theme of JSON.parse(process.env.COPYLC_PROBLEM_LAYOUT_THEMES || '["light","dark"]')) {
                for (const [width, height] of JSON.parse(process.env.COPYLC_PROBLEM_LAYOUT_VIEWPORTS
                    || '[[1440,900],[1920,1080],[2560,720],[3840,2160],[5120,720],[768,900],[390,900],[320,900],[900,390]]')) {
                    console.log(`Problem layout ${width}x${height}, ${theme}, ${zoom * 100}%`);
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    await page.addInitScript((selected) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', 'top');
                        window.problemFrames = [];
                        window.recordProblemFrames = true;
                        const sample = () => {
                            if (!window.recordProblemFrames) return;
                            const problem = document.querySelector('.copylc-problem-description');
                            const side = document.querySelector('.copylc-problem-actions');
                            const menu = side?.firstElementChild;
                            if (problem && menu && getComputedStyle(problem.parentElement).display === 'grid') {
                                const box = menu.getBoundingClientRect();
                                window.problemFrames.push({ width: box.width, left: box.left,
                                    prepared: menu.hasAttribute('data-copylc-sticky') });
                            }
                            requestAnimationFrame(sample);
                        };
                        requestAnimationFrame(sample);
                    }, theme);
                    const response = await page.goto(new URL('/p/P1000', base).href);
                    assert.equal(response.status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    await page.evaluate(async () => {
                        await document.fonts.ready;
                        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                        window.recordProblemFrames = false;
                    });
                    const geometry = await page.evaluate(() => {
                        const bounds = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
                        return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
                            zoom: getComputedStyle(document.documentElement).zoom, title: document.title,
                            problem: bounds('.copylc-problem-description'), sidebar: bounds('.copylc-problem-actions'),
                            menu: bounds('.copylc-problem-actions > div'), layout: bounds('.copylc-problem-layout'),
                            theme: document.documentElement.dataset.mantineColorScheme, frames: window.problemFrames };
                    });
                    assert.equal(geometry.zoom, '1');
                    assert.ok(Math.abs(geometry.width - width / zoom) <= 1);
                    assert.equal(geometry.theme, theme);
                    assert.equal(await page.locator('.copylc-problem-metadata .copylc-difficulty-value')
                        .evaluate((node) => getComputedStyle(node).fontWeight), '700');
                    const tagBackground = await configuredColor(page, theme, '--lc-tag-background');
                    const backgrounds = await page.locator('.copylc-problem-layout .problem__tag-item').evaluateAll((tags) => (
                        tags.map((tag) => getComputedStyle(tag).backgroundColor)
                    ));
                    assert.ok(backgrounds.length > 0);
                    for (const background of backgrounds) assert.equal(background, tagBackground);
                    const uploader = page.locator('.copylc-problem-metadata .user-profile-name');
                    assert.equal(await uploader.evaluate((node) => getComputedStyle(node).color),
                        await configuredColor(page, theme, '--lc-text'));
                    const statLink = page.locator('[data-copylc-problem-stats] a').first();
                    await statLink.hover();
                    assert.equal(await statLink.evaluate((node) => getComputedStyle(node).backgroundColor), tagBackground);
                    await page.mouse.move(0, 0);
                    await page.evaluate(() => window.scrollTo(0, 0));
                    assert.ok(geometry.scrollWidth <= geometry.width, JSON.stringify(geometry));
                    assert.ok(geometry.problem.width >= geometry.width / 2 - 1, JSON.stringify(geometry));
                    assert.ok(geometry.frames.length > 0);
                    assert.equal(await page.locator('.section--problem-sidebar + .copylc-problem-metadata').count(), 1);
                    const metadata = await page.locator('.copylc-problem-metadata').evaluate((node) => ({
                        groups: [...node.children].map((group) => group.getAttributeNames().find((name) => name.startsWith('data-copylc-'))),
                        stats: node.querySelector('[data-copylc-problem-stats]').textContent,
                        info: node.querySelector('[data-copylc-problem-info]').textContent,
                        box: node.getBoundingClientRect().toJSON(),
                        source: { docId: window.UiContext.pdoc.docId,
                            nSubmit: window.UiContext.pdoc.nSubmit, nAccept: window.UiContext.pdoc.nAccept },
                    }));
                    assert.deepEqual(metadata.groups, ['data-copylc-problem-stats', 'data-copylc-problem-info', 'data-copylc-problem-tags']);
                    for (const count of [metadata.source.nSubmit, metadata.source.nAccept]) {
                        assert.ok(metadata.stats.includes(String(count)));
                    }
                    assert.ok(metadata.info.includes(String(metadata.source.docId)));
                    assert.equal(await page.locator('.copylc-problem-description .problem__tags a,'
                        + ' .copylc-problem-description [name="show_tags"]').count(), 0);
                    const summary = page.locator('[data-copylc-problem-tags] summary');
                    await summary.scrollIntoViewIfNeeded();
                    await summary.focus();
                    assert.equal(await summary.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    await page.keyboard.press('Enter');
                    assert.equal(await summary.evaluate((node) => node.parentElement.open), true);
                    const tagLayout = await page.locator('.copylc-problem-metadata').evaluate((node) => ({
                        width: node.clientWidth, scrollWidth: node.scrollWidth,
                        labels: [...node.querySelectorAll('.problem__tag-item')].map((item) => ({
                            client: item.clientWidth, scroll: item.scrollWidth,
                        })),
                    }));
                    assert.ok(tagLayout.scrollWidth <= tagLayout.width, JSON.stringify(tagLayout));
                    for (const label of tagLayout.labels) assert.ok(label.scroll <= label.client + 1, JSON.stringify(label));
                    await page.keyboard.press('Space');
                    assert.equal(await summary.evaluate((node) => node.parentElement.open), false);
                    await page.evaluate(() => window.scrollTo(0, 0));
                    assert.ok(Math.max(...geometry.frames.map((frame) => frame.width))
                        - Math.min(...geometry.frames.map((frame) => frame.width)) <= 1, JSON.stringify(geometry.frames));
                    if (geometry.width > 1000) {
                        assert.ok(geometry.sidebar.left >= geometry.problem.right, JSON.stringify(geometry));
                        assert.ok(Math.abs((geometry.problem.left + geometry.sidebar.right) / 2
                            - (geometry.layout.left + geometry.layout.right) / 2) <= 1, JSON.stringify(geometry));
                        assert.ok(geometry.menu.right <= geometry.width, JSON.stringify(geometry));
                        await page.locator('.problem-content').evaluate((node) => { node.style.minHeight = '300vh'; });
                        await page.evaluate(() => window.scrollTo(0, innerHeight));
                        const scrolled = await page.locator('.copylc-problem-actions').boundingBox();
                        const top = await page.locator('.copylc-problem-actions').evaluate((node) => Number.parseFloat(getComputedStyle(node).top));
                        assert.ok(Math.abs(scrolled.y - top) <= 1, JSON.stringify({ scrolled, top }));
                        assert.ok(Math.abs(scrolled.width - geometry.sidebar.width) <= 1);
                        await page.evaluate(() => window.scrollTo(0, innerHeight * 1.5));
                        assert.deepEqual(await page.locator('.copylc-problem-actions').boundingBox(), scrolled);
                        await page.evaluate(() => window.scrollTo(0, 0));
                        await page.locator('.problem-content').evaluate((node) => { node.style.removeProperty('min-height'); });
                    } else {
                        assert.ok(geometry.sidebar.top >= geometry.problem.bottom, JSON.stringify(geometry));
                        assert.ok(Math.abs(geometry.sidebar.width - geometry.problem.width) <= 1);
                    }
                    if (width === 1440 && zoom === 1 && theme === 'light') {
                        for (const size of [5120, 320, 1920, 768, 1440]) await page.setViewportSize({ width: size, height });
                        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                        const restored = await page.locator('.copylc-problem-actions > div').boundingBox();
                        assert.ok(Math.abs(restored.width - geometry.menu.width) <= 1);
                        assert.ok(Math.abs(restored.x - geometry.menu.x) <= 1);
                    }
                    const link = page.locator('.copylc-problem-actions a.menu__link').first();
                    await link.scrollIntoViewIfNeeded();
                    await link.focus();
                    assert.equal(await link.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    await link.click({ trial: true });
                    await page.evaluate(() => window.scrollTo(0, 0));
                    const protocol = await context.newCDPSession(page);
                    const capture = await protocol.send('Page.captureScreenshot', { format: 'png', fromSurface: true,
                        captureBeyondViewport: false });
                    writeFileSync(resolve(artifacts, `${width}-${height}-${theme}-${zoom}.png`), Buffer.from(capture.data, 'base64'));
                    await protocol.detach();
                    assert.equal((await page.goto(new URL('/wiki/help', base).href)).status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    const standard = await page.locator('.medium-3.columns > [data-copylc-sticky]').boundingBox();
                    if (geometry.width > 1000) {
                        assert.ok(Math.abs(standard.width - geometry.menu.width) <= 1, JSON.stringify({ standard, geometry }));
                    }
                    assert.deepEqual(errors, []);
                    results.push({ width, height, zoom, theme, geometry, metadata, tagLayout, standard, errors });
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'report.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
