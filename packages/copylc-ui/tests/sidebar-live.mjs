import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root, settleNavigation } from './helpers.mjs';
import { settingsLayout } from './sidebar-fixtures.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-sidebar-live');
mkdirSync(artifacts, { recursive: true });

test('deployed sidebars keep column boundaries and scroll within the viewport at native zoom', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const transformer = await context.newPage();
        const modes = [
            { width: 1440, height: 900, edge: 'top' },
            { width: 1440, height: 900, edge: 'left' },
            { width: 1440, height: 900, edge: 'right' },
            { width: 1100, height: 900, edge: 'bottom' },
            { width: 1001, height: 900, edge: 'right' },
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
                    for (const settingsFixture of [false, true]) {
                        const page = await context.newPage();
                        await page.setViewportSize({ width: mode.width, height: mode.height });
                        await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                        await page.addInitScript(({ selected, edge }) => {
                            localStorage.setItem('copylc-ui/theme', selected);
                            localStorage.setItem('copylc-ui/navigation-edge', edge);
                        }, { selected: theme, edge: mode.edge });
                        const path = settingsFixture ? '/home/settings/account' : '/wiki/help';
                        if (settingsFixture) {
                            await page.route(new URL(path, base).href, async (route) => {
                                const response = await route.fetch({ url: new URL('/wiki/help', base).href });
                                assert.equal(response.status(), 200);
                                const html = await transformer.evaluate(({ source, content }) => {
                                    const document = new DOMParser().parseFromString(source, 'text/html');
                                    document.querySelector('.main').innerHTML = content;
                                    return `<!doctype html>${document.documentElement.outerHTML}`;
                                }, { source: await response.text(), content: settingsLayout() });
                                await route.fulfill({ response, body: html });
                            });
                        }
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        assert.equal((await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' })).status(), 200);
                        await page.locator('[data-copylc-sticky]').waitFor({ state: 'attached' });
                        await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                        await page.evaluate(() => document.fonts.ready);
                        await settleNavigation(page);
                        const read = () => page.evaluate(() => {
                            const side = document.querySelector('[data-copylc-sticky]');
                            const row = side.closest('.row');
                            const column = row.querySelector('.columns:first-child');
                            const main = column.querySelector('.section');
                            const style = getComputedStyle(side);
                            const bounds = (element) => element.getBoundingClientRect().toJSON();
                            return { innerWidth, innerHeight, scrollY, documentWidth: document.documentElement.scrollWidth,
                                cssZoom: getComputedStyle(document.documentElement).zoom, position: style.position,
                                top: Number.parseFloat(style.top), side: bounds(side), main: bounds(main), column: bounds(column),
                                row: bounds(row), original: row.querySelectorAll('[data-sticky]').length,
                                inlinePosition: side.style.position, theme: document.documentElement.dataset.mantineColorScheme };
                        });
                        const before = await read();
                        assert.ok(Math.abs(before.innerWidth - mode.width / zoom) <= 1);
                        assert.equal(before.cssZoom, '1');
                        assert.equal(before.theme, theme);
                        assert.equal(before.original, 0);
                        assert.equal(before.inlinePosition, '');
                        assert.ok(before.documentWidth <= before.innerWidth, JSON.stringify({ mode, zoom, path, before }));
                        if (before.innerWidth > 1000) {
                            assert.equal(before.position, 'sticky');
                            assert.ok(before.side.left >= before.main.right, JSON.stringify(before));
                            assert.ok(before.side.right <= before.innerWidth);
                        } else assert.equal(before.position, 'static');
                        await page.evaluate(() => {
                            const side = document.querySelector('[data-copylc-sticky]');
                            const row = side.closest('.row');
                            row.querySelector('.columns:first-child').style.minHeight = `${innerHeight * 4}px`;
                            window.scrollTo(0, row.getBoundingClientRect().top + scrollY + innerHeight);
                        });
                        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                        const scrolled = await read();
                        assert.ok(scrolled.documentWidth <= scrolled.innerWidth, JSON.stringify(scrolled));
                        if (scrolled.innerWidth > 1000) {
                            assert.ok(Math.abs(scrolled.side.top - scrolled.top) < 1, JSON.stringify(scrolled));
                            assert.ok(scrolled.side.bottom <= scrolled.innerHeight, JSON.stringify(scrolled));
                            assert.ok(scrolled.side.left >= scrolled.main.right, JSON.stringify(scrolled));
                            const link = page.locator('[data-copylc-sticky] a').first();
                            await link.focus();
                            assert.equal(await link.evaluate((element) => getComputedStyle(element).outlineStyle), 'solid');
                            assert.equal(await link.evaluate((element) => {
                                const box = element.getBoundingClientRect();
                                const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                                return element.contains(hit);
                            }), true);
                        }
                        await page.evaluate(() => window.scrollTo(0, 0));
                        if (mode.width === 1440 || (mode.width === 390 && zoom === 2)) {
                            const session = await context.newCDPSession(page);
                            const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                            const name = `${settingsFixture ? 'settings' : 'wiki'}-${mode.width}-${mode.edge}-${theme}-${zoom}.png`;
                            writeFileSync(resolve(artifacts, name), Buffer.from(capture.data, 'base64'));
                            await session.detach();
                        }
                        assert.deepEqual(errors, [], `${path} ${mode.width} ${zoom} ${theme}`);
                        results.push({ path, settingsFixture, browser: 'Edge', ...mode, zoom, theme, before, scrolled, errors });
                        await page.close();
                    }
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Sidebars: ${results.length} deployed/fixture layouts passed at native 100%/200% zoom.`);
    } finally { await context.close(); }
});

test('deployed account profile sidebar fits content and its user card follows side navigation', {
    timeout: 240000,
    skip: !process.env.COPYLC_TEST_USERNAME || !process.env.COPYLC_TEST_PASSWORD,
}, async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'account-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const login = await context.newPage();
        await login.goto(new URL('/login', base).href, { waitUntil: 'domcontentloaded' });
        await login.locator('input[name="uname"]:visible').fill(process.env.COPYLC_TEST_USERNAME);
        await login.locator('input[name="password"]:visible').fill(process.env.COPYLC_TEST_PASSWORD);
        await Promise.all([
            login.waitForURL((url) => url.pathname !== '/login', { waitUntil: 'domcontentloaded' }),
            login.locator('input[name="login_submit"]:visible').click(),
        ]);
        const profilePath = await login.locator('.copylc-user-menu .copylc-dropdown__menu a').first().getAttribute('href');
        await login.close();
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            assert.equal(await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const theme of ['light', 'dark']) {
                for (const mode of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                    { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
                    console.log(`Account profile: ${mode.width}x${mode.height}, ${theme}, ${zoom * 100}%.`);
                    const page = await context.newPage();
                    await page.setViewportSize(mode);
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    await page.addInitScript((selected) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', 'top');
                    }, theme);
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    assert.equal((await page.goto(new URL(profilePath, base).href, { waitUntil: 'domcontentloaded' })).status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    const sidebar = await page.locator('.copylc-profile__sidebar').evaluate((element) => {
                        const style = getComputedStyle(element);
                        const children = [...element.children];
                        const bounds = element.getBoundingClientRect();
                        return { bottomGap: bounds.bottom - Math.max(...children.map((child) => child.getBoundingClientRect().bottom)),
                            padding: Number.parseFloat(style.paddingBottom) + Number.parseFloat(style.borderBottomWidth)
                                + Math.max(...children.map((child) => Math.max(0, Number.parseFloat(getComputedStyle(child).marginBottom)))),
                            bounds: bounds.toJSON(), main: element.nextElementSibling.getBoundingClientRect().toJSON(),
                            width: innerWidth, cssZoom: getComputedStyle(document.documentElement).zoom,
                            scrollWidth: document.documentElement.scrollWidth };
                    });
                    assert.ok(sidebar.bottomGap <= sidebar.padding + 1, JSON.stringify({ mode, zoom, theme, sidebar }));
                    assert.ok(sidebar.scrollWidth <= sidebar.width);
                    assert.equal(sidebar.cssZoom, '1');
                    assert.ok(Math.abs(sidebar.width - mode.width / zoom) <= 1);
                    const state = () => page.locator('.copylc-user-card').evaluate((card) => ({
                        width: card.getBoundingClientRect().width, avatar: card.querySelector('img').getBoundingClientRect().toJSON(),
                        visibility: getComputedStyle(card.querySelector('.copylc-user-card__body')).visibility,
                        expanded: document.documentElement.dataset.copylcNavExpanded,
                        panel: document.querySelector('#panel').getBoundingClientRect().toJSON(),
                        overflow: document.documentElement.scrollWidth > innerWidth,
                        documentWidth: document.documentElement.scrollWidth,
                    }));
                    const sides = [];
                    for (const edge of ['left', 'right']) {
                        const handle = page.locator('[data-copylc-nav-drag]');
                        await handle.focus();
                        await page.keyboard.press(edge === 'left' ? 'ArrowLeft' : 'ArrowRight');
                        await settleNavigation(page);
                        const target = await page.locator('.copylc-user-card__avatar').boundingBox();
                        const viewportBounds = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
                        await page.keyboard.press('ArrowUp');
                        await settleNavigation(page);
                        const start = await handle.boundingBox();
                        await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
                        await page.mouse.down();
                        const avatarVisible = target.y >= 0 && target.y + target.height <= viewportBounds.height;
                        let targetX;
                        if (avatarVisible) targetX = edge === 'left' ? target.x + 1 : target.x + target.width - 1;
                        else targetX = edge === 'left' ? 1 : viewportBounds.width - 1;
                        const targetY = avatarVisible ? target.y + target.height / 2 : viewportBounds.height / 2;
                        await page.mouse.move(targetX, targetY, { steps: 8 });
                        await page.mouse.up();
                        await settleNavigation(page);
                        assert.equal(await page.locator('html').getAttribute('data-copylc-nav-edge'), edge,
                            JSON.stringify({ mode, zoom, theme, edge, target, targetX, targetY, viewport: viewportBounds }));
                        const collapsed = await state();
                        assert.equal(collapsed.expanded, 'false');
                        assert.equal(collapsed.width, 56);
                        assert.equal(collapsed.visibility, 'hidden');
                        const viewportWidth = await page.evaluate(() => innerWidth);
                        await page.mouse.move(viewportWidth / 2, 1);
                        await settleNavigation(page);
                        const idle = await state();
                        assert.equal(idle.width, 56, 'No gray extension may remain after the pointer leaves');
                        assert.equal(idle.visibility, 'hidden');
                        assert.equal(await page.locator('.copylc-user-menu .copylc-dropdown__menu').isVisible(), false);
                        if ([1440, 320].includes(mode.width)) {
                            const session = await context.newCDPSession(page);
                            const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                            writeFileSync(resolve(artifacts, `account-idle-${mode.width}-${theme}-${zoom}-${edge}.png`),
                                Buffer.from(capture.data, 'base64'));
                            await session.detach();
                        }
                        const expand = page.locator('[data-copylc-nav-expand]');
                        const expandBounds = await expand.boundingBox();
                        let expanded = null;
                        let menu = null;
                        if (expandBounds.y >= 0 && expandBounds.y + expandBounds.height <= viewportBounds.height) {
                            await expand.click();
                            await settleNavigation(page);
                            expanded = await state();
                            assert.equal(expanded.expanded, 'true');
                            assert.equal(expanded.visibility, 'visible');
                            assert.ok(expanded.width > collapsed.width);
                            assert.deepEqual(expanded.avatar, collapsed.avatar);
                            assert.deepEqual(expanded.panel, collapsed.panel);
                            assert.equal(expanded.overflow, collapsed.overflow,
                                JSON.stringify({ mode, zoom, theme, edge, collapsed, expanded }));
                            assert.equal(expanded.documentWidth, collapsed.documentWidth,
                                'Expanding the sidebar must preserve the document width');
                            if ([1440, 320].includes(mode.width)) {
                                const session = await context.newCDPSession(page);
                                const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                                writeFileSync(resolve(artifacts, `account-${mode.width}-${theme}-${zoom}-${edge}.png`),
                                    Buffer.from(capture.data, 'base64'));
                                await session.detach();
                            }
                            await expand.click();
                            await settleNavigation(page);
                            assert.equal((await state()).visibility, 'hidden');
                            const summary = page.locator('.copylc-user-card');
                            await summary.focus();
                            await page.keyboard.press('Enter');
                            assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), '');
                            await settleNavigation(page);
                            assert.equal((await state()).visibility, 'visible');
                            assert.equal(await summary.evaluate((element) => getComputedStyle(element).outlineStyle), 'solid');
                            await page.waitForFunction(() => {
                                const bounds = document.querySelector('.copylc-user-menu .copylc-dropdown__menu').getBoundingClientRect();
                                return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth + 1 && bounds.bottom <= innerHeight + 1;
                            }, null, { timeout: 2000 });
                            menu = await page.locator('.copylc-user-menu .copylc-dropdown__menu').boundingBox();
                            const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
                            const menuFits = menu.x >= 0 && menu.y >= 0 && menu.x + menu.width <= viewport.width + 1
                                && menu.y + menu.height <= viewport.height + 1;
                            if (!menuFits) await page.screenshot({ path: resolve(artifacts, 'account-menu-overflow.png') });
                            assert.ok(menuFits, JSON.stringify({ mode, zoom, theme, edge, menu, viewport }));
                            const menuHit = await page.locator('.copylc-user-menu .copylc-dropdown__menu').evaluate((element) => {
                                const bounds = element.getBoundingClientRect();
                                const avatar = document.querySelector('.copylc-user-card__avatar').getBoundingClientRect();
                                const left = Math.max(bounds.left, avatar.left);
                                const right = Math.min(bounds.right, avatar.right);
                                const top = Math.max(bounds.top, avatar.top);
                                const bottom = Math.min(bounds.bottom, avatar.bottom);
                                return left >= right || top >= bottom
                                    || element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
                            });
                            assert.equal(menuHit, true, 'The user menu must paint above the avatar where their bounds intersect');
                            if (mode.width === 320 && zoom === 2) {
                                const session = await context.newCDPSession(page);
                                const capture = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                                writeFileSync(resolve(artifacts, `account-menu-${theme}-${edge}.png`), Buffer.from(capture.data, 'base64'));
                                await session.detach();
                            }
                            await page.keyboard.press('Escape');
                            assert.equal(await summary.evaluate((element) => document.activeElement === element), true);
                        } else {
                            assert.equal(collapsed.visibility, 'hidden');
                        }
                        await handle.focus();
                        await settleNavigation(page);
                        assert.equal((await state()).visibility, 'hidden');
                        sides.push({ edge, collapsed, idle, expanded, menu, expandBounds });
                    }
                    assert.deepEqual(errors, []);
                    if (mode.width === 1440 && zoom === 1 && theme === 'light') {
                        await page.locator('.copylc-profile__sidebar').evaluate((element) => {
                            element.lastElementChild.scrollIntoView({ block: 'end' });
                        });
                        await page.screenshot({ path: resolve(artifacts, 'account-sidebar-bottom.png') });
                    }
                    results.push({ path: profilePath, signedIn: true, theme, zoom, ...mode, sidebar, sides, errors });
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'account-results.json'), JSON.stringify(results, null, 2));
        const sides = results.flatMap((result) => result.sides);
        console.log(`Account profile: ${results.length} native zoom layouts, ${sides.length} collapsed states, `
            + `${sides.filter((side) => side.expanded).length} expansion/menu checks; `
            + `${sides.filter((side) => !side.expanded).length} controls outside the viewport remain recorded limitations.`);
    } finally { await context.clearCookies(); await context.close(); }
});
