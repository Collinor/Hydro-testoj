import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { assertBubbleTimeline, readBubbleGeometry } from './bubble-geometry.mjs';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-bubbles-live');
mkdirSync(artifacts, { recursive: true });
const modes = [
    { width: 1440, height: 900, edge: 'top' }, { width: 768, height: 900, edge: 'left' },
    { width: 390, height: 900, edge: 'bottom' }, { width: 320, height: 900, edge: 'top' },
    { width: 900, height: 390, edge: 'right' },
];

async function capture(page, name) {
    const session = await page.context().newCDPSession(page);
    const result = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
    writeFileSync(resolve(artifacts, `${name}.png`), Buffer.from(result.data, 'base64'));
    await session.detach();
}

async function geometry(page) {
    const timeline = await page.evaluate(readBubbleGeometry);
    assertBubbleTimeline(timeline);
    return page.evaluate(() => {
        const layer = document.querySelector('.copylc-bubble-background');
        const circles = [...layer.querySelectorAll('.copylc-bubble')].map((circle) => {
            const animations = circle.getAnimations();
            const saved = animations.map((animation) => ({ animation, time: animation.currentTime, state: animation.playState }));
            for (const animation of animations) {
                animation.pause();
                const timing = animation.effect.getTiming();
                animation.currentTime = timing.delay + timing.duration / 2;
            }
            const bounds = circle.getBoundingClientRect();
            const radius = bounds.width / 2;
            const centerX = bounds.left + radius;
            const centerY = bounds.top + radius;
            let area = 0;
            const start = Math.max(0, bounds.left);
            const end = Math.min(innerWidth, bounds.right);
            const step = (end - start) / 2048;
            for (let index = 0; index < 2048; index++) {
                const coordinate = start + (index + 0.5) * step;
                const half = Math.sqrt(Math.max(0, radius ** 2 - (coordinate - centerX) ** 2));
                area += Math.max(0, Math.min(innerHeight, centerY + half) - Math.max(0, centerY - half)) * step;
            }
            const computed = getComputedStyle(circle);
            const initialDiameter = Number.parseFloat(circle.style.width);
            const movement = animations.find((animation) => animation.effect.getKeyframes()[0].transform);
            const movementFrames = movement?.effect.getKeyframes();
            const first = movementFrames ? new DOMMatrix(movementFrames[0].transform) : null;
            const last = movementFrames ? new DOMMatrix(movementFrames.at(-1).transform) : null;
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const context = canvas.getContext('2d');
            context.fillStyle = computed.color;
            context.fillRect(0, 0, 1, 1);
            const result = { diameter: bounds.width, initialDiameter, expansion: last?.a ?? 1,
                timing: movement?.effect.getTiming(),
                speed: first && last ? Math.hypot(last.m41 - first.m41, last.m42 - first.m42)
                / (movement.effect.getTiming().duration / 1000) : null,
                start: first ? { x: first.m41 + initialDiameter / 2, y: first.m42 + initialDiameter / 2 } : null,
                end: last ? { x: last.m41 + initialDiameter / 2, y: last.m42 + initialDiameter / 2 } : null,
                visible: area / (Math.PI * radius ** 2),
                opacity: circle.classList.contains('copylc-bubble--dither') ? context.getImageData(0, 0, 1, 1).data[3] / 255
                    : Number(computed.opacity), color: computed.getPropertyValue('--copylc-bubble-color'),
                animations: animations.length };
            for (const item of saved) {
                item.animation.currentTime = item.time;
                if (item.state === 'running') item.animation.play();
            }
            return result;
        });
        return { width: innerWidth, height: innerHeight, clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth, zoom: getComputedStyle(document.documentElement).zoom,
            circles, pointerEvents: getComputedStyle(layer).pointerEvents,
            theme: document.documentElement.dataset.mantineColorScheme };
    });
}

test('deployed bubbles and signed-in preferences work across native zoom, themes and viewport sizes', { timeout: 300000 }, async () => {
    assert.ok(process.env.COPYLC_TEST_USERNAME && process.env.COPYLC_TEST_PASSWORD,
        'Provide a real authorized test account through environment variables.');
    const deadline = Date.now() + 180000;
    while (true) {
        try {
            if ((await fetch(base, { signal: AbortSignal.timeout(5000) })).status === 200) break;
        } catch (error) {
            if (Date.now() >= deadline) throw error;
        }
        assert.ok(Date.now() < deadline, 'Hydro did not become ready within 180 seconds');
        await new Promise((done) => setTimeout(done, 1000));
    }
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    context.setDefaultTimeout(20000);
    context.setDefaultNavigationTimeout(30000);
    await context.addInitScript(() => {
        window.swayDots = [];
        const clear = CanvasRenderingContext2D.prototype.clearRect;
        const arc = CanvasRenderingContext2D.prototype.arc;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
            if (this.canvas.matches('.copylc-bubble-canvas')) window.swayDots = [];
            return clear.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.arc = function (centerX, centerY, radius, ...args) {
            if (this.canvas.matches('.copylc-bubble-canvas')) window.swayDots.push({ x: centerX, y: centerY, radius });
            return arc.call(this, centerX, centerY, radius, ...args);
        };
    });
    const results = [];
    try {
        const browserSettings = await context.newPage();
        await browserSettings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const login = await context.newPage();
        for (const path of ['/', '/p', '/p/P1000', '/ranking', '/login']) {
            assert.equal((await login.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' })).status(), 200);
            await login.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
            results.push({ path, signedIn: false, bubbles: await login.locator('.copylc-bubble').count() });
        }
        const continued = await login.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            return JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session'));
        });
        await login.route('**/hydro-*.js*', async (route) => {
            await new Promise((done) => setTimeout(done, 1200));
            await route.continue();
        });
        await login.goto(new URL('/p', base).href, { waitUntil: 'commit' });
        await login.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        assert.deepEqual(await login.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId)),
            continued.circles.map((circle) => circle.id));
        await login.waitForLoadState('domcontentloaded');
        await login.goto(new URL('/login', base).href, { waitUntil: 'domcontentloaded' });
        console.log('Anonymous bubble routes passed; checking the authorized login.');
        await login.locator('input[name="uname"]:visible').fill(process.env.COPYLC_TEST_USERNAME);
        await login.locator('input[name="password"]:visible').fill(process.env.COPYLC_TEST_PASSWORD);
        await Promise.all([
            login.waitForURL((url) => url.pathname !== '/login', { waitUntil: 'domcontentloaded', timeout: 30000 }),
            login.locator('input[name="login_submit"]:visible').click(),
        ]);
        await login.close();
        console.log('Authorized login passed; checking preferences at native zoom.');
        for (const zoom of [1, 2]) {
            assert.equal(await browserSettings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            assert.equal(await browserSettings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const theme of ['light', 'dark']) {
                for (const mode of modes) {
                    console.log(`Checking ${mode.width}x${mode.height}, ${theme}, ${zoom * 100}%.`);
                    const page = await context.newPage();
                    await page.setViewportSize({ width: mode.width, height: mode.height });
                    await page.addInitScript(({ selected, edge }) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', edge);
                        localStorage.removeItem('copylc-ui/bubble-background');
                    }, { selected: theme, edge: mode.edge });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    const path = '/home/settings/preference';
                    assert.equal((await page.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' })).status(), 200);
                    const toggle = page.locator('[data-copylc-bubble-enabled]');
                    await toggle.waitFor();
                    assert.equal(await toggle.isChecked(), true);
                    assert.equal(await page.locator('#copylc-bubble-title').textContent(), '动态背景');
                    assert.equal(await page.getByRole('radio', { name: '气泡', exact: true }).isChecked(), true);
                    await page.waitForFunction(() => document.querySelector('[data-copylc-bubble-settings]')
                        ?.dataset.copylcBubblesReady === 'true');
                    await page.evaluate(async () => {
                        const panel = document.querySelector('[data-copylc-bubble-settings]');
                        const fonts = new Set([...panel.querySelectorAll('*')].map((element) => getComputedStyle(element).font).filter(Boolean));
                        await Promise.all([...fonts].map((font) => document.fonts.load(font, panel.textContent)));
                    });
                    await page.waitForFunction(() => [...document.querySelectorAll('[data-copylc-bubble-ticks]')].every((track) => {
                        const labels = [...track.querySelectorAll('.copylc-bubble-settings__tick > span')];
                        const visible = labels.filter((label) => getComputedStyle(label).visibility !== 'hidden')
                            .map((label) => label.getBoundingClientRect());
                        const container = track.getBoundingClientRect();
                        return getComputedStyle(labels[0]).visibility !== 'hidden'
                            && getComputedStyle(labels.at(-1)).visibility !== 'hidden'
                            && visible.every((bounds, index) => bounds.left >= container.left - 0.01
                                && bounds.right <= container.right + 0.01 && (!index || bounds.left >= visible[index - 1].right));
                    }));
                    const measured = await geometry(page);
                    assert.equal(measured.theme, theme);
                    assert.equal(measured.zoom, '1');
                    assert.ok(Math.abs(measured.width - mode.width / zoom) <= 1);
                    assert.ok(measured.scrollWidth <= measured.width, JSON.stringify({ mode, zoom, measured }));
                    assert.ok(measured.circles.length > 0);
                    assert.equal(measured.pointerEvents, 'none');
                    const shortest = Math.min(measured.clientWidth, measured.height);
                    for (const circle of measured.circles) {
                        assert.ok(circle.diameter >= shortest / 24 - 0.02 && circle.diameter <= shortest / 2 + 0.02);
                        assert.ok(circle.start.x >= 0 && circle.start.x <= measured.clientWidth
                            && circle.start.y >= 0 && circle.start.y <= measured.height);
                        assert.ok(circle.end.x >= 0 && circle.end.x <= measured.clientWidth
                            && circle.end.y >= 0 && circle.end.y <= measured.height);
                        assert.ok(circle.opacity >= 0 && circle.opacity <= 0.7 + 1 / 255);
                        assert.ok(circle.start.y >= measured.height / 2 - 0.02);
                        assert.ok(circle.end.y < circle.start.y);
                        const diameterPhase = (circle.initialDiameter - shortest / 24) / (shortest / 2 - shortest / 24);
                        assert.ok(Math.abs(circle.speed - circle.initialDiameter * (0.5 - 0.375 * diameterPhase)) < 0.01);
                        assert.equal(circle.end.x, circle.start.x);
                    }
                    await page.emulateMedia({ reducedMotion: 'reduce' });
                    await page.waitForTimeout(100);
                    const sway = await page.evaluate(() => ({ snapshot: window.copylcBubbleRuntime.snapshot(), dots: window.swayDots }));
                    const visible = sway.snapshot.circles.filter((circle) => circle.opacity > 0);
                    assert.equal(sway.dots.length, visible.length);
                    for (const [index, circle] of visible.entries()) {
                        const phase = Math.max(0, Math.min(1, (circle.time - circle.delay) / circle.duration));
                        const distance = circle.path[0].y - circle.path.at(-1).y;
                        const diameters = distance / (circle.diameter * circle.sway.cycles);
                        assert.ok(diameters >= 2 - 1e-10 && diameters <= 3 + 1e-10);
                        assert.ok(circle.sway.amplitude >= circle.diameter * 0.05 && circle.sway.amplitude <= circle.diameter * 0.15);
                        assert.ok(circle.sway.phase >= 0 && circle.sway.phase <= Math.PI);
                        const expectedX = circle.path[0].x
                            + circle.sway.amplitude * Math.sin(2 * Math.PI * circle.sway.cycles * phase + circle.sway.phase);
                        const expectedY = circle.path[0].y - distance * phase;
                        assert.ok(Math.hypot(sway.dots[index].x - expectedX, sway.dots[index].y - expectedY) < 1e-8);
                    }
                    await page.emulateMedia({ reducedMotion: 'no-preference' });
                    await page.waitForTimeout(100);
                    await toggle.focus();
                    assert.notEqual(await toggle.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
                    await page.keyboard.press('Space');
                    await page.waitForFunction(() => !document.querySelector('.copylc-bubble-background'));
                    await page.keyboard.press('Space');
                    await page.locator('.copylc-bubble-settings__palette > summary').focus();
                    await page.keyboard.press('Enter');
                    await page.locator('[data-copylc-bubble-add]').click();
                    await page.locator('[data-copylc-bubble-color]').fill('#123456');
                    await page.waitForFunction(() => [...document.querySelectorAll('.copylc-bubble')]
                        .every((circle) => getComputedStyle(circle).getPropertyValue('--copylc-bubble-color') === '#123456'));
                    const controls = page.locator('[data-copylc-bubble-settings]').locator('input, button, summary');
                    const bounds = [];
                    for (const control of await controls.all()) {
                        if (!await control.isVisible() || await control.isDisabled()) continue;
                        await control.focus();
                        const rect = await control.boundingBox();
                        assert.ok(rect.x >= -1 && rect.x + rect.width <= measured.width + 1, JSON.stringify({ mode, zoom, rect }));
                        const hitResult = await control.evaluate((element) => {
                            const box = element.getBoundingClientRect();
                            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                            return { reachable: element === hit || element.contains(hit), element: element.outerHTML,
                                hit: hit?.outerHTML.slice(0, 600), top: box.top, bottom: box.bottom, height: innerHeight };
                        });
                        if (!hitResult.reachable) await capture(page, 'unreachable-control');
                        assert.equal(hitResult.reachable, true, JSON.stringify({ mode, zoom, theme, hitResult }));
                        bounds.push(rect);
                    }
                    await page.locator('[data-copylc-bubble-reset]').click();
                    for (const name of ['speed', 'density']) {
                        const input = page.locator(`[data-copylc-bubble-range="${name}"]`);
                        assert.equal(await input.inputValue(), '80');
                        assert.equal(await input.getAttribute('min'), '0');
                        assert.equal(await input.getAttribute('max'), '160');
                        assert.equal(await input.getAttribute('aria-valuetext'), '1×');
                        await input.focus();
                        await page.keyboard.press('End');
                        assert.equal(await input.getAttribute('aria-valuetext'), '10×');
                        await page.keyboard.press('Home');
                        assert.equal(await input.getAttribute('aria-valuetext'), '0.2×');
                        await input.fill('80');
                    }
                    if (mode.width === 1440) await capture(page, `bubbles-${mode.width}-${theme}-${zoom}`);
                    const size = page.locator('[data-copylc-bubble-range="size"]');
                    await size.focus();
                    await page.keyboard.press('Home');
                    await page.keyboard.press('ArrowRight');
                    assert.equal(await size.inputValue(), '26');
                    assert.equal(await size.getAttribute('step'), '1');
                    const speed = page.locator('[data-copylc-bubble-range="speed"]');
                    await speed.focus();
                    await page.keyboard.press('Home');
                    await page.keyboard.press('ArrowRight');
                    assert.equal(await speed.inputValue(), '1');
                    assert.equal(await speed.getAttribute('step'), '1');
                    assert.equal(await speed.getAttribute('aria-valuetext'), '0.21×');
                    const density = page.locator('[data-copylc-bubble-range="density"]');
                    await density.focus();
                    await page.keyboard.press('Home');
                    await page.keyboard.press('ArrowRight');
                    assert.equal(await density.inputValue(), '1');
                    assert.equal(await density.getAttribute('step'), '1');
                    assert.equal(await density.getAttribute('aria-valuetext'), '0.21×');
                    await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.size === 0.26
                        && window.copylcBubbleRuntime.preferences.speed === 0.21
                        && window.copylcBubbleRuntime.preferences.density === 0.21);
                    await density.fill('80');
                    await speed.fill('80');
                    await size.focus();
                    await page.keyboard.press('End');
                    await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.size === 2
                        && window.copylcBubbleRuntime.preferences.speed === 1);
                    assert.equal(await page.locator('[data-copylc-bubble-output="size"]').textContent(), '200%');
                    const enlarged = await geometry(page);
                    assert.ok(enlarged.scrollWidth <= enlarged.width);
                    for (const circle of enlarged.circles) {
                        assert.ok(circle.diameter >= shortest / 12 - 0.02 && circle.diameter <= shortest + 0.02);
                        assert.ok(circle.start.x >= 0 && circle.start.x <= enlarged.clientWidth
                            && circle.start.y >= 0 && circle.start.y <= enlarged.height);
                        assert.ok(circle.end.x >= 0 && circle.end.x <= enlarged.clientWidth
                            && circle.end.y >= 0 && circle.end.y <= enlarged.height);
                    }
                    if ([1440, 320].includes(mode.width)) await capture(page, `size-limit-${mode.width}-${theme}-${zoom}`);
                    await page.getByRole('radio', { name: '气泡', exact: true }).focus();
                    await page.keyboard.press('ArrowRight');
                    await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.theme === 'ripples');
                    assert.equal(await page.getByRole('radio', { name: '涟漪', exact: true }).isChecked(), true);
                    assert.equal(await size.isVisible(), true);
                    assert.equal(await size.inputValue(), '200');
                    assert.equal(await page.locator('[data-copylc-bubble-output="size"]').textContent(), '200%');
                    const enlargedRipple = await geometry(page);
                    assert.ok(enlargedRipple.scrollWidth <= enlargedRipple.width);
                    for (const circle of enlargedRipple.circles) {
                        assert.ok(circle.initialDiameter >= shortest / 8 - 0.02 && circle.initialDiameter <= shortest / 3 + 0.02);
                    }
                    await size.fill('100');
                    await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.size === 1);
                    const ripple = await geometry(page);
                    assert.ok(ripple.circles.length > 0);
                    assert.ok(ripple.scrollWidth <= ripple.width);
                    for (const circle of ripple.circles) {
                        assert.ok(circle.timing.duration >= 12000 && circle.timing.duration <= 24000);
                        assert.ok(circle.timing.delay >= 0 && circle.timing.delay <= 6000);
                        assert.ok(circle.initialDiameter >= shortest / 16 - 0.02 && circle.initialDiameter <= shortest / 6 + 0.02);
                        assert.ok(circle.expansion >= 4 && circle.expansion <= 8);
                        assert.ok(circle.start.x >= 0 && circle.start.x <= ripple.clientWidth
                            && circle.start.y >= 0 && circle.start.y <= ripple.height);
                        assert.deepEqual(circle.end, circle.start);
                        assert.ok(circle.diameter > circle.initialDiameter);
                        assert.ok(circle.opacity >= 0 && circle.opacity <= 0.7 + 1 / 255);
                    }
                    await page.emulateMedia({ reducedMotion: 'reduce' });
                    await page.waitForFunction(() => (
                        document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length === 0
                    ));
                    assert.ok(await page.locator('.copylc-bubble').count());
                    await page.emulateMedia({ reducedMotion: 'no-preference' });
                    await page.waitForFunction(() => document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length > 0);
                    await geometry(page);
                    await page.locator('[data-copylc-bubble-settings]').scrollIntoViewIfNeeded();
                    if ([1440, 390, 320].includes(mode.width)) await capture(page, `preferences-${mode.width}-${theme}-${zoom}`);
                    assert.deepEqual(errors, []);
                    results.push({ path, browser: 'Edge', signedIn: true, ...mode, zoom, theme,
                        measured, enlarged, enlargedRipple, ripple, swayVerified: visible.length, bounds, errors });
                    await page.close();
                }
                console.log(`Preferences: ${theme}, native zoom ${zoom * 100}% passed.`);
            }
        }
        await browserSettings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.setDefaultZoom(1, done)));
        const persisted = await context.newPage();
        await persisted.setViewportSize({ width: 1440, height: 900 });
        await persisted.goto(new URL('/home/settings/preference', base).href, { waitUntil: 'domcontentloaded' });
        await persisted.locator('[data-copylc-bubble-enabled]').uncheck();
        await persisted.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).enabled === false);
        await persisted.reload({ waitUntil: 'domcontentloaded' });
        assert.equal(await persisted.locator('[data-copylc-bubble-enabled]').isChecked(), false);
        assert.equal(await persisted.locator('.copylc-bubble').count(), 0);
        await persisted.locator('[data-copylc-bubble-reset]').click();
        await persisted.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        await persisted.locator('[data-copylc-bubble-range="size"]').focus();
        await persisted.keyboard.press('End');
        await persisted.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).size === 2);
        const largest = await geometry(persisted);
        for (const circle of largest.circles) {
            const shortest = Math.min(largest.clientWidth, largest.height);
            assert.ok(circle.diameter >= shortest / 12 - 0.02 && circle.diameter <= shortest + 0.02,
                JSON.stringify({ circle, largest }));
        }
        await persisted.locator('[data-copylc-bubble-range="size"]').focus();
        await persisted.keyboard.press('Home');
        await persisted.locator('[data-copylc-bubble-range="speed"]').focus();
        await persisted.keyboard.press('Home');
        await persisted.keyboard.press('ArrowRight');
        await persisted.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).speed === 0.21);
        await persisted.reload({ waitUntil: 'domcontentloaded' });
        assert.equal(await persisted.locator('[data-copylc-bubble-range="speed"]').inputValue(), '1');
        assert.equal(await persisted.locator('[data-copylc-bubble-range="size"]').inputValue(), '25');
        await persisted.locator('[data-copylc-bubble-reset]').click();
        await persisted.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).size === 1);
        const firstCircle = persisted.locator('.copylc-bubble').first();
        const beforeTheme = await firstCircle.evaluate((circle) => getComputedStyle(circle).getPropertyValue('--copylc-bubble-color'));
        await persisted.locator('[data-copylc-theme-toggle]').click();
        assert.notEqual(await firstCircle.evaluate((circle) => getComputedStyle(circle).getPropertyValue('--copylc-bubble-color')), beforeTheme);
        const inheritance = [];
        const ids = await persisted.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId));
        for (const path of ['/', '/p', '/p/P1000', '/ranking', '/home/settings/preference']) {
            await persisted.goto(new URL(path, base).href, { waitUntil: 'domcontentloaded' });
            const actual = await persisted.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId));
            assert.deepEqual(actual, ids, path);
            inheritance.push(path);
        }
        for (const width of [320, 1440, 390, 768, 1440]) await persisted.setViewportSize({ width, height: 900 });
        await persisted.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await persisted.locator('.copylc-bubble-background').count(), 1);
        await persisted.waitForTimeout(25000);
        await capture(persisted, 'preferences-natural-animation');
        const session = await context.newCDPSession(persisted);
        await session.send('Performance.enable');
        const before = await session.send('Performance.getMetrics');
        await persisted.waitForTimeout(5000);
        const after = await session.send('Performance.getMetrics');
        const metric = (metrics, name) => metrics.metrics.find((entry) => entry.name === name).value;
        const performance = Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutCount', 'RecalcStyleCount'].map((name) => (
            [name, metric(after, name) - metric(before, name)]
        )));
        await persisted.getByRole('radio', { name: '涟漪', exact: true }).check();
        await persisted.waitForFunction(() => window.copylcBubbleRuntime.preferences.theme === 'ripples');
        const rippleBefore = await session.send('Performance.getMetrics');
        await persisted.waitForTimeout(5000);
        const rippleAfter = await session.send('Performance.getMetrics');
        const ripplePerformance = Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutCount', 'RecalcStyleCount'].map((name) => (
            [name, metric(rippleAfter, name) - metric(rippleBefore, name)]
        )));
        await capture(persisted, 'ripples-natural-animation');
        const maximumPerformance = [];
        for (const theme of ['bubbles', 'ripples']) {
            await persisted.locator(`[data-copylc-background-theme][value="${theme}"]`).check();
            await persisted.locator('[data-copylc-bubble-range="speed"]').fill('160');
            await persisted.locator('[data-copylc-bubble-range="density"]').fill('160');
            await persisted.waitForFunction((selected) => window.copylcBubbleRuntime.preferences.theme === selected
                && window.copylcBubbleRuntime.preferences.speed === 10 && window.copylcBubbleRuntime.preferences.density === 10, theme);
            const start = await session.send('Performance.getMetrics');
            await persisted.waitForTimeout(3000);
            const end = await session.send('Performance.getMetrics');
            const measured = await geometry(persisted);
            assert.ok(measured.scrollWidth <= measured.width);
            maximumPerformance.push({ theme, speed: 10, density: 10, seconds: 3,
                circles: measured.circles.length,
                metrics: Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutCount', 'RecalcStyleCount'].map((name) => (
                    [name, metric(end, name) - metric(start, name)]
                ))) });
        }
        results.push({ path: '/home/settings/preference', persistence: true, resize: true,
            inheritance, naturalAnimationSeconds: 30, performance, ripplePerformance, maximumPerformance });
        await session.detach();
        await persisted.close();
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log('Bubbles: 5 anonymous routes and 20 real-account layouts passed at native 100%/200% zoom.');
    } finally { await context.clearCookies(); await context.close(); }
});
