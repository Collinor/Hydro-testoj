import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { after, before, test } from 'node:test';
import { configuredColor, environment, fixture, launchBrowser, packageRoot, styles, themeBoot, themes } from './helpers.mjs';

let browser;
let server;
let base;
let script;
const template = environment.render('copylc/workbench.html', fixture());
const nav = environment.render('partials/nav.html', fixture());
const sidebarContext = fixture();
sidebarContext.handler.ctx = { setting: { get: () => true } };
sidebarContext.handler.user.own = () => false;
const sidebar = environment.render('copylc/problem-sidebar-normal.html', sidebarContext);
const copy = environment.render('copylc/problem-copy.html', sidebarContext);

before(async () => {
    const result = await build({
        entryPoints: [resolve(packageRoot, 'frontend/copylc.ts')],
        bundle: true, write: false, format: 'iife',
        plugins: [{ name: 'test-ui-api', setup(builder) {
            builder.onResolve({ filter: /^@hydrooj\/ui-default$/ }, () => ({ path: 'api', namespace: 'test-ui-api' }));
            builder.onLoad({ filter: /.*/, namespace: 'test-ui-api' }, () => ({ contents: 'module.exports = window.CopyLCTestApi;' }));
        } }],
    });
    script = result.outputFiles[0].text;
    server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html class="copylc-ui theme--light" data-mantine-color-scheme="light"
            data-copylc-light-url="/set_theme/light" data-copylc-dark-url="/set_theme/dark" lang="en">
            <head><meta name="theme-color"><script>${themeBoot}</script>
            <style>.header--collapsed #panel { padding-top: 320px; }</style><style>${styles}</style></head>
            <body>${nav}<div id="panel"><main class="main"><div class="row copylc-problem-layout">
            <div class="medium-9 columns copylc-problem-description"><div class="section"><div class="section__header">
            <h1 class="section__title">Problem</h1><div data-copylc-problem-tools>
            <button type="button" class="copylc-button copylc-pane-drag" data-copylc-pane-drag aria-pressed="false">Swap panes</button>
            ${copy}
            </div></div></div></div>
            <div class="copylc-pane-divider" role="separator" tabindex="0"></div>
            ${template}<div class="medium-3 columns copylc-problem-actions"><div data-copylc-sticky="large">${sidebar}</div></div></div></main></div>
            <a id="test-light" href="/set_theme/light">Light</a>
            <a id="test-dark" href="/set_theme/dark">Dark</a></body></html>`);
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launchBrowser();
});
after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
});
async function openPage(options = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: options.systemTheme || 'light' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (options.storedTheme) await page.addInitScript((theme) => localStorage.setItem('copylc-ui/theme', theme), options.storedTheme);
    if (options.failStorage) {
        await page.addInitScript(() => {
            Object.defineProperty(window, 'localStorage', { get() { throw new Error('storage denied'); } });
        });
    }
    await page.goto(base);
    await page.evaluate(() => {
        window.UserContext = { _id: 501, codeFontFamily: 'monospace' };
        window.CopyLCTestApi = {
            ctx: {},
            AutoloadPage: class { constructor(_name, initialize) { this.initialize = initialize; } },
            addPage: (entry) => { window.initializeCopyLC = entry.initialize; },
            i18n: (text) => text,
            loadMonaco: () => { window.monacoLoads = (window.monacoLoads || 0) + 1; return Promise.reject(new Error('not loaded')); },
        };
    });
    await page.addScriptTag({ content: script });
    await page.evaluate(() => window.initializeCopyLC());
    return { page, errors };
}

test('problem Copy renders in the problem header before initialization and preserves its visibility rules', async () => {
    const page = await browser.newPage();
    try {
        await page.goto(base);
        assert.equal(await page.locator('[data-copylc-problem-tools] [name="problem-sidebar__copy"]').count(), 1);
        assert.equal(await page.locator('.copylc-problem-actions [name="problem-sidebar__copy"]').count(), 0);
        for (const signedIn of [false, true]) {
            for (const contest of [false, true]) {
                assert.equal(environment.render('copylc/problem-copy.html', fixture({ signedIn, contest }))
                    .includes('name="problem-sidebar__copy"'), signedIn && !contest);
            }
        }
        const original = environment.render('partials/problem_sidebar_normal.html', sidebarContext);
        assert.ok(original.includes('name="problem-sidebar__copy"'));
        assert.equal(sidebar.includes('name="problem-sidebar__copy"'), false);
        const originalActions = [...original.matchAll(/name="(problem-sidebar__[^"]+)"/g)]
            .map((match) => match[1]).filter((name) => name !== 'problem-sidebar__copy');
        assert.deepEqual([...sidebar.matchAll(/name="(problem-sidebar__[^"]+)"/g)].map((match) => match[1]), originalActions);
    } finally { await page.close(); }
});

test('problem Copy keeps its original delegated action and Open Scratchpad uses one closed native editor', async () => {
    const { page, errors } = await openPage();
    try {
        assert.equal(await page.locator('.copylc-workbench-disclosure, [data-copylc-workbench]').count(), 0);
        assert.equal(await page.locator('.scratchpad-container').isVisible(), false);
        assert.equal(await page.evaluate(() => window.monacoLoads || 0), 0);
        assert.equal(await page.locator('[name="problem-sidebar__open-scratchpad"]').count(), 1);
        assert.equal((await page.locator('[name="problem-sidebar__open-scratchpad"]').textContent()).trim(), 'Open Scratchpad (Alt+E)');
        assert.equal(await page.locator('.copylc-problem-actions [name="problem-sidebar__copy"]').count(), 0);
        assert.equal(await page.locator('[data-copylc-problem-tools] [name="problem-sidebar__copy"]').count(), 1);
        await page.evaluate(() => document.addEventListener('click', (event) => {
            if (event.target.closest('[name="problem-sidebar__copy"]')) window.copyAction = true;
        }));
        await page.locator('[name="problem-sidebar__copy"]').click();
        assert.equal(await page.evaluate(() => window.copyAction), true);
        assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
});

test('code pane swap keeps keyboard focus and supports consecutive swaps without replacing the card', async () => {
    const { page, errors } = await openPage();
    try {
        await page.evaluate(() => document.body.classList.add('mode--scratchpad'));
        const handle = page.locator('.scratchpad-container [data-copylc-pane-drag]');
        const card = await page.locator('.scratchpad-container').elementHandle();
        await handle.focus();
        await page.keyboard.press('Space');
        assert.equal(await handle.getAttribute('aria-pressed'), 'true');
        assert.equal(await handle.evaluate((element) => document.activeElement === element), true);
        await page.keyboard.press('Space');
        assert.equal(await handle.getAttribute('aria-pressed'), 'false');
        assert.equal(await handle.evaluate((element) => document.activeElement === element), true);
        assert.equal(await card.evaluate((element) => element.isConnected), true);
        assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
});

test('editor full screen preserves the card, pane order and split ratio and restores focus and outside interaction', async () => {
    const { page, errors } = await openPage();
    try {
        await page.evaluate(() => document.body.classList.add('mode--scratchpad'));
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.locator('.copylc-pane-divider').focus();
        await page.keyboard.press('ArrowRight');
        await page.locator('.scratchpad-container [data-copylc-pane-drag]').click();
        await page.evaluate(async () => Promise.all([...document.querySelectorAll(
            '.copylc-problem-description, .scratchpad-container',
        )].flatMap((element) => element.getAnimations().map((animation) => animation.finished.catch(() => {})))));
        const code = page.locator('.scratchpad-container');
        const card = await code.elementHandle();
        const original = await code.boundingBox();
        const ratio = await page.locator('.copylc-pane-divider').getAttribute('aria-valuenow');
        const toggle = page.locator('[data-copylc-editor-fullscreen]');
        for (const escape of [true, false]) {
            await toggle.focus();
            await page.keyboard.press('Enter');
            assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
            assert.equal(await code.getAttribute('aria-modal'), 'true');
            const box = await code.boundingBox();
            assert.ok(box.x > 0 && box.y > 0 && box.width > original.width);
            assert.ok(Math.abs(box.x * 2 + box.width
                - await page.evaluate(() => document.documentElement.getBoundingClientRect().width)) <= 1, JSON.stringify(box));
            assert.ok(Math.abs(box.y * 2 + box.height - 900) <= 1);
            assert.equal(await page.locator('.copylc-header').isVisible(), false);
            assert.equal(await page.locator('.copylc-problem-description').evaluate((element) => element.inert), true);
            assert.equal(await code.locator('[data-copylc-pane-drag]').isDisabled(), true);
            await page.keyboard.press('Shift+Tab');
            assert.equal(await page.evaluate(() => !!document.activeElement.closest('.scratchpad-container')), true);
            if (escape) await page.keyboard.press('Escape');
            else await toggle.click();
            assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
            assert.deepEqual(await code.boundingBox(), original);
            assert.equal(await page.locator('.copylc-pane-divider').getAttribute('aria-valuenow'), ratio);
            assert.equal(await code.locator('[data-copylc-pane-drag]').getAttribute('aria-pressed'), 'true');
            assert.equal(await card.evaluate((element) => element === document.querySelector('.scratchpad-container')), true);
            assert.equal(await page.locator('.copylc-header').isVisible(), true);
            assert.equal(await toggle.evaluate((element) => document.activeElement === element), true);
        }
        await toggle.click();
        await page.evaluate(() => document.body.classList.remove('mode--scratchpad'));
        await page.waitForFunction(() => !document.body.classList.contains('copylc-editor-fullscreen'));
        assert.equal(await page.locator('.copylc-fullscreen-obscured').count(), 0);
        assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
});

test('dragging previews a smooth pane swap before release and Escape restores the original slots', async () => {
    const { page, errors } = await openPage();
    try {
        await page.evaluate(() => document.body.classList.add('mode--scratchpad'));
        await page.evaluate(async () => Promise.all([...document.querySelectorAll(
            '.copylc-problem-description, .scratchpad-container',
        )].flatMap((element) => element.getAnimations().map((animation) => animation.finished.catch(() => {})))));
        const problem = page.locator('.copylc-problem-description');
        const code = page.locator('.scratchpad-container');
        const handle = problem.locator('[data-copylc-pane-drag]');
        const origin = await problem.boundingBox();
        const destination = await code.boundingBox();
        const grip = await handle.boundingBox();
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2);
        const sample = await code.evaluate(async (element) => {
            const animation = element.getAnimations()[0];
            animation.pause();
            const duration = animation.effect.getTiming().duration;
            animation.currentTime = duration / 2;
            await new Promise(requestAnimationFrame);
            const middle = element.getBoundingClientRect().x;
            animation.finish();
            return { duration, middle };
        });
        assert.ok(sample.duration > 0);
        assert.ok(sample.middle > origin.x && sample.middle < destination.x, JSON.stringify(sample));
        assert.equal(await handle.getAttribute('aria-pressed'), 'false');
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await page.evaluate(async () => Promise.all([...document.querySelectorAll(
            '.copylc-problem-description, .scratchpad-container',
        )].flatMap((element) => element.getAnimations().map((animation) => animation.finished.catch(() => {})))));
        assert.deepEqual(await problem.boundingBox(), origin);
        assert.deepEqual(await code.boundingBox(), destination);
        assert.equal(await handle.getAttribute('aria-pressed'), 'false');
        assert.equal(await handle.evaluate((element) => document.activeElement === element), true);
        assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
});

test('Code opening and closing animate the original problem geometry and editor scale with reversible cleanup', async () => {
    const { page, errors } = await openPage();
    try {
        const sample = async (open) => page.evaluate(async (enter) => {
            const problem = document.querySelector('.copylc-problem-description');
            const code = document.querySelector('.scratchpad-container');
            const read = () => ({ problem: problem.getBoundingClientRect().toJSON(),
                code: code.getBoundingClientRect().toJSON(), opacity: Number(getComputedStyle(code).opacity) });
            const initial = read();
            document.body.classList.toggle('header--collapsed', enter);
            document.body.classList.toggle('mode--scratchpad', enter);
            await Promise.resolve();
            const animations = [problem, code].flatMap((element) => element.getAnimations());
            for (const animation of animations) animation.pause();
            const frames = [];
            for (const progress of [0, 0.5, 1]) {
                for (const animation of animations) animation.currentTime = animation.effect.getTiming().duration * progress;
                await new Promise(requestAnimationFrame);
                frames.push(read());
            }
            for (const animation of animations) animation.finish();
            await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
            return { initial, frames };
        }, open);
        const opening = await sample(true);
        const [start, middle, end] = opening.frames;
        assert.ok(Math.abs(start.problem.x - opening.initial.problem.x) <= 1);
        assert.ok(Math.abs(start.problem.height - opening.initial.problem.height) <= 1);
        assert.ok(middle.problem.x < start.problem.x && middle.problem.x > end.problem.x);
        assert.ok(middle.problem.height > start.problem.height && middle.problem.height < end.problem.height);
        assert.ok(middle.code.width > start.code.width && middle.code.width < end.code.width);
        assert.ok(middle.opacity > 0 && middle.opacity < 1);
        const closing = await sample(false);
        assert.ok(closing.frames[1].problem.x > closing.frames[0].problem.x);
        assert.ok(closing.frames[1].code.width < closing.frames[0].code.width);
        assert.ok(closing.frames[1].opacity > 0 && closing.frames[1].opacity < 1);
        assert.equal(await page.locator('.scratchpad-container').isVisible(), false);
        assert.equal(await page.locator('.copylc-code-leaving, .copylc-mode-changing').count(), 0);
        await page.evaluate(async () => {
            document.body.classList.add('mode--scratchpad');
            await Promise.resolve();
            document.body.classList.remove('mode--scratchpad');
            await Promise.resolve();
            document.body.classList.add('mode--scratchpad');
        });
        await page.evaluate(async () => Promise.all([...document.querySelectorAll(
            '.copylc-problem-description, .scratchpad-container',
        )].flatMap((element) => element.getAnimations().map((animation) => animation.finished.catch(() => {})))));
        assert.equal(await page.locator('.scratchpad-container').evaluate((element) => element.inert), false);
        assert.equal(await page.locator('.copylc-code-leaving, .copylc-mode-changing').count(), 0);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.evaluate(() => document.body.classList.remove('mode--scratchpad'));
        assert.equal(await page.locator('.scratchpad-container').isVisible(), false);
        assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
});

test('system light initializes before paint, keyboard choices persist, and footer choices share the preference', async () => {
    const { page, errors } = await openPage();
    try {
        const toggle = page.locator('[data-copylc-theme-toggle]');
        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
        assert.equal(await toggle.getAttribute('aria-label'), 'copylc.switchToDark');
        assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
            await configuredColor(page, 'light', '--lc-background'));
        await toggle.focus();
        assert.equal(await toggle.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/theme')), 'dark');
        await page.reload({ waitUntil: 'domcontentloaded' });
        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), themes.dark.colors['--lc-background']);
    } finally { await page.close(); }
    const footer = await openPage();
    try {
        await footer.page.locator('#test-dark').click();
        assert.equal(await footer.page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        await footer.page.locator('#test-light').click();
        assert.equal(await footer.page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
        assert.equal(new URL(footer.page.url()).pathname, '/');
        assert.equal(footer.errors.length, 0);
    } finally { await footer.page.close(); }
    assert.equal(errors.length, 0);
});

test('an invalid stored theme follows the system and storage failure still permits switching', async () => {
    const invalid = await openPage({ storedTheme: 'invalid' });
    try {
        assert.equal(await invalid.page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
        assert.equal(invalid.errors.length, 0);
    } finally { await invalid.page.close(); }
    const blocked = await openPage({ failStorage: true });
    try {
        await blocked.page.locator('[data-copylc-theme-toggle]').click();
        assert.equal(await blocked.page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        await blocked.page.locator('[data-copylc-theme-toggle]').click();
        assert.equal(await blocked.page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
        assert.equal(blocked.errors.length, 0);
    } finally { await blocked.page.close(); }
});

test('system changes, saved choices and cross-tab removal use one theme priority', async () => {
    const { page, errors } = await openPage({ systemTheme: 'dark', storedTheme: 'invalid' });
    try {
        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/theme')), 'invalid');
        await page.emulateMedia({ colorScheme: 'light' });
        await page.waitForFunction(() => document.documentElement.dataset.mantineColorScheme === 'light');
        await page.locator('[data-copylc-theme-toggle]').click();
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.emulateMedia({ colorScheme: 'light' });
        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        const other = await page.context().newPage();
        await other.goto(base);
        await other.evaluate(() => localStorage.removeItem('copylc-ui/theme'));
        await page.waitForFunction(() => document.documentElement.dataset.mantineColorScheme === 'light');
        await other.evaluate(() => localStorage.setItem('copylc-ui/theme', 'dark'));
        await page.waitForFunction(() => document.documentElement.dataset.mantineColorScheme === 'dark');
        await other.evaluate(() => localStorage.clear());
        await page.waitForFunction(() => document.documentElement.dataset.mantineColorScheme === 'light');
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.waitForFunction(() => document.documentElement.dataset.mantineColorScheme === 'dark');
        await other.close();
        assert.deepEqual(errors, []);
    } finally { await page.close(); }
    const cached = await openPage({ systemTheme: 'dark', storedTheme: 'light' });
    try {
        assert.equal(await cached.page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
        await cached.page.reload();
        assert.equal(await cached.page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
    } finally { await cached.page.close(); }
    const denied = await openPage({ systemTheme: 'dark', failStorage: true });
    try {
        assert.equal(await denied.page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        await denied.page.locator('[data-copylc-theme-toggle]').click();
        await denied.page.emulateMedia({ colorScheme: 'light' });
        await denied.page.emulateMedia({ colorScheme: 'dark' });
        assert.equal(await denied.page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
        assert.deepEqual(denied.errors, []);
    } finally { await denied.page.close(); }
});

test('cross-tab component opacity survives page theme changes without an editor or settings panel', async () => {
    const { page, errors } = await openPage();
    const other = await page.context().newPage();
    try {
        await other.goto(base);
        await other.evaluate(() => localStorage.setItem('copylc-ui/component-background-opacity', '0.42'));
        const surface = () => page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--lc-content-surface').trim());
        await page.waitForFunction((expected) => getComputedStyle(document.documentElement)
            .getPropertyValue('--lc-content-surface').trim() === expected, 'color-mix(in srgb, #fafcfe 14.5%, transparent)');
        await page.locator('[data-copylc-theme-toggle]').click();
        assert.equal(await surface(), 'color-mix(in srgb, #262626 14.5%, transparent)');
        await page.locator('[data-copylc-theme-toggle]').click();
        assert.equal(await surface(), 'color-mix(in srgb, #fafcfe 14.5%, transparent)');
        await other.evaluate(() => localStorage.removeItem('copylc-ui/component-background-opacity'));
        await page.waitForFunction((expected) => getComputedStyle(document.documentElement)
            .getPropertyValue('--lc-content-surface').trim() === expected, 'color-mix(in srgb, #fafcfe 50%, transparent)');
        await page.locator('[data-copylc-theme-toggle]').click();
        assert.equal(await surface(), 'color-mix(in srgb, #262626 50%, transparent)');
        assert.deepEqual(errors, []);
    } finally { await page.context().close(); }
});
