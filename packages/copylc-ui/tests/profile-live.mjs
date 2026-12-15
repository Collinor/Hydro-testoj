import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';
import { renderProfile } from './profile-fixture.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-profile-privacy');
mkdirSync(artifacts, { recursive: true });
const fields = ['_id', 'uname', 'avatar', 'avatarUrl', 'rp', 'rank'];
function basic(user) {
    assert.equal(user._id, 2);
    assert.ok(user.uname);
    assert.ok(user.avatar.startsWith('url:'));
    assert.equal(typeof user.rp, 'number');
    assert.ok(Object.keys(user).every((key) => fields.includes(key)), JSON.stringify(Object.keys(user)));
}

test('deployed guest profile and user APIs expose only basic information, including projected responses', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'api-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true,
    });
    try {
        const response = await context.request.get(new URL('/user/2', base).href, {
            headers: { accept: 'application/json', 'x-hydro-inject': 'uicontext' },
        });
        assert.equal(response.status(), 200);
        assert.match(response.headers()['cache-control'], /private, no-store/);
        const body = await response.json();
        assert.deepEqual(Object.keys(body).sort(), ['UiContext', 'udoc']);
        basic(body.udoc);
        basic(body.UiContext.udoc);
        assert.equal(body.UiContext.copylcActivity, undefined);
        for (const [op, args, projection] of [
            ['user', { id: 2 }], ['users', { ids: [2] }],
            ['user', { id: 2 }, [...fields, 'mail', 'bio', 'nSubmit', 'regat']],
            ['users', { ids: [2] }, [...fields, 'mail', 'bio', 'nSubmit', 'regat']],
        ]) {
            const url = new URL(`/api/${op}`, base);
            url.searchParams.set('args', JSON.stringify(args));
            if (projection) url.searchParams.set('projection', JSON.stringify(projection));
            const result = await context.request.get(url.href);
            assert.equal(result.status(), 200, `${op}: ${await result.text()}`);
            assert.match(result.headers()['cache-control'], /private, no-store/);
            const data = await result.json();
            basic(Array.isArray(data) ? data[0] : data);
        }
        const activityUrl = new URL('/user/2/activity', base);
        activityUrl.searchParams.set('date', new Date().toISOString().slice(0, 10));
        const denied = await context.request.get(activityUrl.href, { maxRedirects: 0 });
        assert.equal(denied.status(), 302);
        assert.match(denied.headers().location, /^\/login\?redirect=/);
        const removed = await context.request.get(new URL('/api/user?args=%7B%22id%22%3A3%7D', base).href);
        assert.equal(await removed.json(), null);
    } finally { await context.close(); }
});

test('deployed guest profile and authenticated template buttons fit native zoom, themes and device sizes', async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'layout-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true,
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
                for (const [width, height] of [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]]) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: 'reduce' });
                    await page.addInitScript((value) => localStorage.setItem('copylc-ui/theme', value), theme);
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    const response = await page.goto(new URL('/user/2', base).href);
                    assert.equal(response.status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    assert.equal(await page.locator('.copylc-profile__identity').count(), 1);
                    assert.equal(await page.locator('.copylc-profile__tabs, .copylc-bio, [data-copylc-activity]').count(), 0);
                    basic(await page.evaluate(() => window.UiContext.udoc));
                    for (const memberTemplate of [false, true]) {
                        if (memberTemplate) {
                            await page.locator('.copylc-profile').evaluate((element, html) => {
                                element.outerHTML = html;
                            }, renderProfile(true).html);
                        }
                        const geometry = await page.locator('.copylc-profile').evaluate((element) => ({
                            width: innerWidth, scroll: document.documentElement.scrollWidth,
                            bounds: element.getBoundingClientRect().toJSON(),
                            sections: [...element.querySelectorAll('aside, .copylc-profile__main')]
                                .map((item) => item.getBoundingClientRect().toJSON()),
                        }));
                        assert.ok(geometry.scroll <= geometry.width, JSON.stringify({ zoom, width, theme, memberTemplate, geometry }));
                        assert.ok(geometry.sections.every((item) => item.left >= 0 && item.right <= geometry.width + 1), JSON.stringify(geometry));
                        const [sidebar, content] = geometry.sections;
                        const overlap = Math.min(sidebar.right, content.right) - Math.max(sidebar.left, content.left) > 1
                            && Math.min(sidebar.bottom, content.bottom) - Math.max(sidebar.top, content.top) > 1;
                        assert.equal(overlap, false, JSON.stringify(geometry));
                        if (memberTemplate) {
                            const buttons = page.locator('.copylc-profile__section .copylc-button');
                            assert.equal(await buttons.count(), 2);
                            const styles = await buttons.evaluateAll((elements) => elements.map((element) => {
                                const css = getComputedStyle(element);
                                return { border: css.border, padding: css.padding, radius: css.borderRadius, background: css.backgroundColor };
                            }));
                            assert.deepEqual(styles[0], styles[1]);
                            await buttons.first().focus();
                            assert.notEqual(await buttons.first().evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
                        } else {
                            const login = page.locator('.copylc-profile__main a');
                            const promptBounds = await page.locator('.copylc-profile__main p').boundingBox();
                            const loginBounds = await login.boundingBox();
                            assert.ok(loginBounds.y >= promptBounds.y + promptBounds.height, JSON.stringify({ promptBounds, loginBounds }));
                            await login.focus();
                            assert.notEqual(await login.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
                            const href = new URL(await login.getAttribute('href'), base);
                            assert.equal(href.pathname, '/login');
                            assert.equal(href.searchParams.get('redirect'), '/user/2');
                            if (zoom === 1 && width === 1440 && theme === 'light') {
                                await page.screenshot({ path: resolve(artifacts, 'guest-profile.png'), fullPage: true });
                            }
                        }
                        results.push({ path: '/user/2', width, height, zoom, theme, memberTemplate, geometry });
                    }
                    assert.deepEqual(errors, []);
                    if (zoom === 1 && width === 1440 && theme === 'light') {
                        await page.screenshot({ path: resolve(artifacts, 'member-buttons.png'), fullPage: true });
                    }
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify({ browser: context.browser().version(), results }, null, 2));
    } finally { await context.close(); }
});
