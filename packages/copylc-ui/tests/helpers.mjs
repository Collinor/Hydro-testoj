import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync, transformSync } from 'esbuild';
import nunjucks from 'nunjucks';

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const root = resolve(packageRoot, '../..');
const require = createRequire(import.meta.url);
export const { chromium } = require(process.env.COPYLC_PLAYWRIGHT_MODULE || 'playwright');
const permissions = transformSync(readFileSync(resolve(root, 'packages/common/permission.ts'), 'utf8'), { loader: 'ts', format: 'cjs' });
const compiledModule = { exports: {} };
runInNewContext(permissions.code, { module: compiledModule, exports: compiledModule.exports });
export const { PERM, PRIV } = compiledModule.exports;
const themeModule = { exports: {} };
runInNewContext(buildSync({
    entryPoints: [resolve(packageRoot, 'frontend/theme.ts')], bundle: true, write: false, format: 'cjs', platform: 'node',
}).outputFiles[0].text, { module: themeModule, exports: themeModule.exports });
export const { editorThemes, themes, themeStyles, monacoDefinition } = themeModule.exports;
export const styles = themeStyles() + readFileSync(resolve(packageRoot, 'frontend/copylc-ui.css'), 'utf8');
export const themeBoot = buildSync({
    entryPoints: [resolve(packageRoot, 'frontend/theme-boot.ts')], bundle: true, write: false, format: 'iife', minify: true,
    define: { COPYLC_THEME_BACKGROUNDS: JSON.stringify({
        light: themes.light.colors['--lc-background'], dark: themes.dark.colors['--lc-background'],
    }) },
}).outputFiles[0].text;

export async function configuredColor(page, theme, key) {
    const resolveColor = (token) => themes[theme].colors[token].replace(/var\((--lc-[\w-]+)\)/g,
        (_match, reference) => resolveColor(reference));
    return page.evaluate((value) => {
        const probe = document.createElement('span');
        probe.style.color = value;
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    }, resolveColor(key));
}

nunjucks.runtime.memberLookup = (object, key) => {
    if (object === undefined || object === null) return undefined;
    return typeof object[key] === 'function' ? object[key].bind(object) : object[key];
};
export const environment = new nunjucks.Environment(new nunjucks.FileSystemLoader([
    resolve(packageRoot, 'templates'), resolve(root, 'packages/ui-default/templates'),
]), { autoescape: true });
environment.addGlobal('typeof', (value) => typeof value);
export function fixture({ signedIn = true, canSubmit = true, type = 'default', langs, contest = false } = {}) {
    return {
        _: (text) => text,
        url: (name, args) => `/${name}${args?.uid ? `/${args.uid}` : ''}`,
        avatarUrl: () => 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"%3E'
            + '%3Ccircle cx="48" cy="48" r="48" fill="%23b3b3b3"/%3E%3C/svg%3E',
        model: {
            system: { get: (key) => key === 'server.name' ? 'CopyLC Test' : false },
            setting: { SETTINGS_BY_KEY: { viewLang: { range: { en: 'English', zh: '中文' } } } },
        },
        UiContext: { domain: { name: 'CopyLC Test' } },
        page_name: 'problem_detail',
        ui: { getNodes: () => [] },
        PRIV,
        perm: PERM,
        handler: { user: {
            uname: 'CopyLC Test', rp: 41.42, _id: signedIn ? 501 : 0,
            hasPriv: (privilege) => signedIn && privilege === PRIV.PRIV_USER_PROFILE,
            hasPerm: (permission) => canSubmit && permission === PERM.PERM_SUBMIT_PROBLEM,
        } },
        pdoc: { config: { type, langs } },
        tdoc: contest ? { docId: '000000000000000000000001' } : undefined,
    };
}
export function launchBrowser() {
    return chromium.launch({ headless: true, ...(process.env.COPYLC_BROWSER_CHANNEL ? { channel: process.env.COPYLC_BROWSER_CHANNEL } : {}) });
}

export function replaceNavigation(html, context) {
    const start = html.indexOf('<header class="copylc-header" data-copylc-navigation>');
    const marker = '<span class="copylc-sr-only" data-copylc-nav-status role="status" aria-live="polite"></span>';
    const end = html.indexOf(marker, start);
    if (start < 0 || end < start) throw new Error('CopyLC navigation markup was not found');
    return html.slice(0, start) + environment.render('partials/nav.html', context) + html.slice(end + marker.length);
}

export async function settleNavigation(page) {
    await page.locator('.copylc-header').evaluate(async (header) => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        await Promise.all(header.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
        await new Promise(requestAnimationFrame);
        await Promise.all(header.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
    });
}

export async function checkHorizontalCard(page) {
    const handle = page.locator('[data-copylc-nav-drag]');
    const summary = page.locator('.copylc-user-card');
    await handle.focus();
    await page.mouse.move(1, 450);
    await settleNavigation(page);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const snapshot = () => page.evaluate(() => {
        const bounds = (selector) => document.querySelector(selector)?.getBoundingClientRect().toJSON();
        return {
            avatar: bounds('.copylc-user-card__avatar'), handle: bounds('[data-copylc-nav-drag]'),
            menu: bounds('.copylc-user-menu'), header: bounds('.copylc-header'), brand: bounds('.copylc-brand'),
            items: bounds('.copylc-nav__items'),
        };
    });
    const initial = await snapshot();
    const collapsed = await summary.boundingBox();
    const scale = await summary.evaluate((card) => card.getBoundingClientRect().width / card.offsetWidth);
    assert.equal(collapsed.width, 56 * scale);
    assert.ok(initial.menu.width >= collapsed.width, 'Reserve expansion space before hover');
    if (initial.header.width / scale >= 320) assert.ok(initial.menu.width > collapsed.width);
    assert.ok(initial.menu.x >= 0 && initial.menu.right <= page.viewportSize().width,
        JSON.stringify({ width: page.viewportSize().width, scale, ...initial }));
    assert.ok(Math.abs(initial.menu.right - initial.handle.x) <= 1, 'Reserve space next to the drag handle');
    await summary.hover();
    assert.deepEqual(await snapshot(), initial, 'Hover must not move surrounding layout');
    await settleNavigation(page);
    const expanded = await summary.boundingBox();
    assert.ok(expanded.width >= collapsed.width);
    assert.ok(expanded.x >= 0 && expanded.x + expanded.width <= initial.handle.x + 1);
    assert.deepEqual(await snapshot(), initial, 'Expanded avatar and surrounding layout stay fixed');
    await page.mouse.move(1, 450);
    await settleNavigation(page);
    assert.deepEqual(await summary.boundingBox(), collapsed);
    assert.deepEqual(await snapshot(), initial);
    await summary.focus();
    await settleNavigation(page);
    assert.deepEqual(await snapshot(), initial, 'Keyboard focus must not move the avatar');
    assert.equal(await summary.evaluate((card) => getComputedStyle(card).outlineStyle), 'solid');
    await page.keyboard.press('Enter');
    await settleNavigation(page);
    assert.deepEqual(await snapshot(), initial, 'Opening the menu must not move the avatar');
    await page.keyboard.press('Escape');
    await handle.focus();
    await settleNavigation(page);
    assert.deepEqual(await snapshot(), initial);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    return { initial, collapsed, expanded };
}

export async function checkSidebarCard(page) {
    await page.locator('[data-copylc-nav-drag]').focus();
    await page.mouse.move(page.viewportSize().width / 2, 100);
    await settleNavigation(page);
    const summary = page.locator('.copylc-user-card');
    const avatar = page.locator('.copylc-user-card__avatar');
    const before = await avatar.boundingBox();
    const collapsed = await summary.boundingBox();
    const railExpanded = await page.locator('html').getAttribute('data-copylc-nav-expanded') === 'true';
    const cardScale = await summary.evaluate((card) => card.getBoundingClientRect().width / card.offsetWidth);
    if (railExpanded) {
        assert.ok(collapsed.width > 56 * cardScale, 'Expanding the rail must also expand its user card before hovering');
        assert.equal(await summary.locator('.copylc-user-card__body').evaluate((body) => getComputedStyle(body).opacity), '1');
    } else assert.equal(collapsed.width, 56 * cardScale);
    await summary.hover();
    await settleNavigation(page);
    const hover = await summary.evaluate((card) => {
        const rect = (node) => node.getBoundingClientRect().toJSON();
        const body = card.querySelector('.copylc-user-card__body');
        const rp = card.querySelector('.copylc-user-card__rp');
        const bounds = rect(card);
        const style = getComputedStyle(card);
        const scale = bounds.width / card.offsetWidth || 1;
        const focus = (Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset)) * scale;
        const rpBounds = rect(rp);
        return {
            card: bounds, body: rect(body), rp: rpBounds,
            visible: getComputedStyle(body).visibility, opacity: getComputedStyle(body).opacity,
            focusLeft: bounds.left - focus, focusRight: bounds.right + focus,
            hit: card.contains(document.elementFromPoint(rpBounds.x + rpBounds.width / 2, rpBounds.y + rpBounds.height / 2)),
            viewport: innerWidth,
        };
    });
    assert.equal(hover.card.width, collapsed.width, 'Hover must follow the rail expansion state');
    assert.ok(hover.card.left >= 0 && hover.card.right <= hover.viewport, JSON.stringify(hover));
    assert.equal(hover.visible, railExpanded ? 'visible' : 'hidden');
    assert.equal(hover.opacity, railExpanded ? '1' : '0');
    if (railExpanded) {
        assert.ok(hover.rp.left >= hover.card.left && hover.rp.right <= hover.card.right);
        assert.equal(hover.hit, true, 'Expanded RP must be visible and receive pointer hits');
    }
    assert.deepEqual(await avatar.boundingBox(), before, 'Hover must keep the avatar fixed');
    await page.mouse.move(page.viewportSize().width / 2, 100);
    await settleNavigation(page);
    assert.deepEqual(await summary.boundingBox(), collapsed, 'Mouse leave must restore the card to the rail state');
    await summary.focus();
    await settleNavigation(page);
    assert.ok((await summary.boundingBox()).width > 56 * cardScale, 'Keyboard access must expand the user card');
    assert.equal(await summary.locator('.copylc-user-card__body').evaluate((body) => getComputedStyle(body).visibility), 'visible');
    const focused = await summary.evaluate((card) => {
        const bounds = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        const scale = bounds.width / card.offsetWidth || 1;
        const focus = (Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset)) * scale;
        return { left: bounds.left - focus, right: bounds.right + focus, viewport: innerWidth };
    });
    assert.ok(focused.left >= 0 && focused.right <= focused.viewport, JSON.stringify(focused));
    assert.deepEqual(await avatar.boundingBox(), before, 'Focus must keep the avatar fixed');
    await page.locator('[data-copylc-nav-drag]').focus();
    await settleNavigation(page);
    const order = await page.locator('.copylc-nav__dock').evaluate((dock) => ({
        children: [...dock.children].map((node) => node.className),
        card: dock.querySelector('.copylc-user-card').getBoundingClientRect().toJSON(),
        expand: dock.querySelector('[data-copylc-nav-expand]').getBoundingClientRect().toJSON(),
        drag: dock.querySelector('[data-copylc-nav-drag]').getBoundingClientRect().toJSON(),
    }));
    assert.deepEqual(order.children, ['copylc-dropdown copylc-user-menu', 'copylc-nav__expand', 'copylc-nav__drag']);
    assert.ok(order.card.bottom <= order.expand.top && order.expand.bottom <= order.drag.top, JSON.stringify(order));
    return hover;
}

export async function sampleNavigationTransition(page) {
    return page.evaluate(async () => {
        const header = document.querySelector('.copylc-header');
        const content = document.querySelector('#panel, .immersive--content');
        const snapshot = () => ({ width: header.getBoundingClientRect().width, content: content.getBoundingClientRect().toJSON() });
        const before = snapshot();
        document.querySelector('[data-copylc-nav-expand]').click();
        const animation = header.getAnimations().find((entry) => entry.transitionProperty === 'width');
        if (!animation) return { before, middle: snapshot(), after: snapshot(), duration: 0 };
        const duration = animation.effect.getTiming().duration;
        animation.pause();
        animation.currentTime = duration / 2;
        await new Promise(requestAnimationFrame);
        const middle = snapshot();
        animation.finish();
        await Promise.all(header.getAnimations({ subtree: true }).map((entry) => entry.finished.catch(() => {})));
        return { before, middle, after: snapshot(), duration };
    });
}

export async function checkSidebarReveal(page) {
    await settleNavigation(page);
    const result = await page.evaluate(async () => {
        const header = document.querySelector('.copylc-header');
        const snapshot = () => ({
            logo: header.querySelector('.copylc-brand svg').getBoundingClientRect().toJSON(),
            linkIcon: header.querySelector('.copylc-nav__links .copylc-nav__icon').getBoundingClientRect().toJSON(),
            icons: [...header.querySelectorAll('.copylc-nav__utilities > :is(a, button)')].map((button) => {
                const icon = button.querySelector('svg,.icon');
                const bounds = icon.getBoundingClientRect();
                return { bounds: bounds.toJSON(), opacity: getComputedStyle(icon).opacity,
                    hit: button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)) };
            }),
            labels: [...header.querySelectorAll('.copylc-nav__label')].map((label) => ({
                opacity: Number(getComputedStyle(label).opacity), mask: getComputedStyle(label).maskPosition,
                gradient: getComputedStyle(label).maskImage, bounds: label.getBoundingClientRect().toJSON(),
            })),
            overflow: document.documentElement.scrollWidth > innerWidth,
        });
        const before = snapshot();
        document.querySelector('[data-copylc-nav-expand]').click();
        snapshot();
        const animations = header.getAnimations({ subtree: true });
        for (const animation of animations) animation.pause();
        const samples = [];
        for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
            for (const animation of animations) animation.currentTime = animation.effect.getTiming().duration * progress;
            await new Promise(requestAnimationFrame);
            samples.push(snapshot());
        }
        for (const animation of animations) animation.finish();
        return { before, samples, edge: document.documentElement.dataset.copylcNavEdge };
    });
    for (const sample of result.samples) {
        const center = (bounds) => bounds.x + bounds.width / 2;
        assert.ok(Math.abs(center(sample.logo) - center(sample.linkIcon)) <= 0.6,
            `Sidebar logo must align with navigation icons: ${JSON.stringify(sample)}`);
        assert.ok(Math.abs(center(sample.logo) - center(result.before.logo)) <= 0.6,
            'Sidebar logo must remain aligned throughout expansion');
        assert.equal(sample.overflow, result.before.overflow, 'Sidebar expansion must not introduce document overflow');
        for (const [index, icon] of sample.icons.entries()) {
            const original = result.before.icons[index].bounds;
            for (const key of ['x', 'y', 'width', 'height']) {
                assert.ok(Math.abs(icon.bounds[key] - original[key]) <= 0.6,
                    `Utility icon must stay fixed throughout sidebar animation: ${JSON.stringify(result)}`);
            }
            assert.equal(icon.opacity, '1');
            assert.equal(icon.hit, true, JSON.stringify(result));
        }
    }
    const first = result.samples[0].labels;
    const middle = result.samples[2].labels;
    const last = result.samples[4].labels;
    for (const [index, label] of first.entries()) {
        assert.equal(label.opacity, 0);
        assert.ok(middle[index].opacity > 0 && middle[index].opacity < 1);
        assert.equal(last[index].opacity, 1);
        assert.notEqual(middle[index].mask, label.mask);
        assert.notEqual(middle[index].mask, last[index].mask);
        assert.ok(last[index].gradient.includes(result.edge === 'right' ? 'to left' : 'to right'));
    }
    return result;
}
