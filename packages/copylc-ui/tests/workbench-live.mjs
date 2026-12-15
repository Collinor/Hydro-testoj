import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-workbench-live');
mkdirSync(artifacts, { recursive: true });
const path = '/p/P1000';

async function captureViewport(page, pathToImage) {
    await page.screenshot({ path: pathToImage });
}

test('deployed problem sidebar stays on the right and Copy retains the native dialog', async () => {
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
            for (const theme of ['light', 'dark']) {
                for (const [width, height, edge] of [
                    [1600, 900, 'top'], [1440, 900, 'top'], [1440, 900, 'left'], [1440, 900, 'right'],
                    [768, 900, 'left'], [390, 900, 'bottom'], [320, 900, 'top'], [900, 390, 'right'],
                ]) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    await page.addInitScript(({ selected, dock }) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', dock);
                    }, { selected: theme, dock: edge });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    assert.equal((await page.goto(new URL(path, base).href)).status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    assert.equal(await page.locator('body').evaluate((element) => element.classList.contains('mode--scratchpad')), false);
                    assert.equal(await page.locator('.scratchpad-container').isVisible(), false);
                    assert.equal(await page.locator('.copylc-workbench-disclosure, [data-copylc-workbench]').count(), 0);
                    const inspect = () => page.evaluate(() => {
                        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
                        const sidebar = document.querySelector('.copylc-problem-actions > [data-copylc-sticky]');
                        return { width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
                            problem: rect('.copylc-problem-description'), sidebar: sidebar.getBoundingClientRect().toJSON(),
                            row: rect('.copylc-problem-layout'),
                            position: getComputedStyle(sidebar).position,
                            top: Number.parseFloat(getComputedStyle(sidebar).top), cssZoom: getComputedStyle(document.documentElement).zoom };
                    });
                    const initial = await inspect();
                    assert.ok(Math.abs(initial.width - width / zoom) <= 1);
                    assert.equal(initial.cssZoom, '1');
                    assert.equal(initial.scroll, initial.width, JSON.stringify(initial));
                    const narrow = initial.width <= 1000;
                    assert.equal(initial.position, narrow ? 'static' : 'fixed');
                    assert.ok(narrow ? initial.problem.bottom <= initial.sidebar.top : initial.problem.right <= initial.sidebar.left,
                        JSON.stringify(initial));
                    assert.ok(initial.sidebar.right <= initial.width && initial.sidebar.width > 0, JSON.stringify(initial));
                    await page.locator('.copylc-problem-description').evaluate((element) => {
                        element.style.minHeight = `${innerHeight * 3}px`;
                    });
                    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
                    assert.ok(await page.evaluate(() => scrollY > 0));
                    const scrolled = await inspect();
                    if (!narrow) {
                        assert.ok(Math.abs(scrolled.sidebar.top - initial.sidebar.top) <= 1, JSON.stringify(scrolled));
                        assert.ok(scrolled.sidebar.bottom <= scrolled.height + 1, JSON.stringify(scrolled));
                        assert.ok(scrolled.problem.right <= scrolled.sidebar.left, JSON.stringify(scrolled));
                    }
                    if (width === 1600 && zoom === 1 && theme === 'light') {
                        assert.ok(Math.abs(initial.problem.width / initial.width - 0.5) < 0.01, JSON.stringify(initial));
                        assert.ok(initial.problem.height < initial.height, JSON.stringify(initial));
                    }
                    for (const link of await page.locator('.copylc-problem-actions .menu__link:visible').all()) {
                        await link.focus();
                        await link.scrollIntoViewIfNeeded();
                        assert.equal(await link.evaluate((element) => {
                            const box = element.getBoundingClientRect();
                            return getComputedStyle(element).outlineStyle === 'solid'
                                && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
                        }), true);
                    }
                    await page.route(new URL(path, base).href, async (route) => {
                        const response = await route.fetch();
                        const html = await response.text();
                        const copy = '<li class="menu__item nojs--hide"><a class="menu__link" href="javascript:;"'
                            + ' name="problem-sidebar__copy"><span class="icon icon-copy"></span>复制</a></li>';
                        const body = html.replace('<ol class="menu">', `<ol class="menu">${copy}`);
                        assert.notEqual(body, html);
                        await route.fulfill({ response, body });
                    });
                    await page.reload();
                    const copy = page.locator('[data-copylc-problem-tools] [name="problem-sidebar__copy"]');
                    await copy.waitFor();
                    assert.equal(await page.locator('.copylc-problem-actions [name="problem-sidebar__copy"]').count(), 0);
                    const copyLayout = await copy.evaluate((element) => {
                        const rect = (target) => target.getBoundingClientRect().toJSON();
                        return { copy: rect(element), tools: rect(element.parentElement),
                            problem: rect(element.closest('.copylc-problem-description')),
                            title: rect(element.closest('.section__header').querySelector('h1')),
                            overflow: document.documentElement.scrollWidth > innerWidth };
                    });
                    assert.equal(copyLayout.overflow, false, JSON.stringify(copyLayout));
                    assert.ok(copyLayout.copy.left >= copyLayout.problem.left
                        && copyLayout.copy.right <= copyLayout.problem.right, JSON.stringify(copyLayout));
                    assert.ok(Math.abs(copyLayout.copy.right - copyLayout.tools.right) <= 1, JSON.stringify(copyLayout));
                    assert.ok(copyLayout.title.right <= copyLayout.copy.left + 1
                        || copyLayout.copy.bottom <= copyLayout.title.top + 1, JSON.stringify(copyLayout));
                    if (width === 1440 && edge === 'top' && zoom === 1 && theme === 'light') {
                        await page.evaluate(() => {
                            window.copyDialogShown = false;
                            window.HydroExports.$(document).one('vjDomDialogShown', () => {
                                window.copyDialogShown = true;
                            });
                        });
                        await copy.focus();
                        await page.keyboard.press('Enter');
                        await page.getByText('复制题目', { exact: true }).waitFor({ state: 'visible' });
                        await page.waitForFunction(() => window.copyDialogShown);
                        await page.getByRole('button', { name: '取消', exact: true }).focus();
                        await page.keyboard.press('Enter');
                        await page.getByText('复制题目', { exact: true }).waitFor({ state: 'hidden' });
                        await page.locator('.dialog.withBg').waitFor({ state: 'hidden' });
                    }
                    await page.evaluate(() => window.scrollTo(0, 0));
                    if (edge === 'top' || width === 390 || width === 900) {
                        await captureViewport(page, resolve(artifacts, `${width}-${height}-${theme}-${zoom}.png`));
                    }
                    assert.deepEqual(errors, []);
                    results.push({ path, browser: 'Edge', width, height, zoom, theme, edge,
                        session: 'guest with original Copy action in a DOM permission fixture', initial, scrolled, copyLayout, errors });
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Problem sidebar: ${results.length} fresh deployed layouts passed at native 100%/200% zoom.`);
    } finally { await context.close(); }
});
