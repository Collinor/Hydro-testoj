import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base);
const artifacts = resolve(root, '.cache/copylc-waves-live');
mkdirSync(artifacts, { recursive: true });

test('deployed waves keep a bounded visible dot grid across native zoom, settings, motion and tab handoffs', { timeout: 300000 }, async () => {
    assert.ok(process.env.COPYLC_TEST_USERNAME && process.env.COPYLC_TEST_PASSWORD);
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        await context.addInitScript(() => {
            window.wavePaints = 0;
            window.waveDots = [];
            window.waveLongTasks = [];
            window.waveMotionEvents = [];
            matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (event) => {
                window.waveMotionEvents.push({ reduced: event.matches, time: performance.now() });
            });
            new PerformanceObserver((list) => window.waveLongTasks.push(...list.getEntries().map((entry) => entry.duration)))
                .observe({ type: 'longtask', buffered: false });
            const clear = CanvasRenderingContext2D.prototype.clearRect;
            const arc = CanvasRenderingContext2D.prototype.arc;
            CanvasRenderingContext2D.prototype.clearRect = function (...args) {
                if (this.canvas.matches('.copylc-bubble-canvas')) {
                    window.wavePaints++;
                    window.waveDots = [];
                }
                return clear.apply(this, args);
            };
            CanvasRenderingContext2D.prototype.arc = function (centerX, centerY, radius, ...args) {
                if (this.canvas.matches('.copylc-bubble-canvas')) window.waveDots.push({ centerX, centerY, radius, alpha: this.globalAlpha });
                return arc.call(this, centerX, centerY, radius, ...args);
            };
        });
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const login = await context.newPage();
        await login.goto(new URL('/login', base).href);
        await login.locator('input[name="uname"]:visible').fill(process.env.COPYLC_TEST_USERNAME);
        await login.locator('input[name="password"]:visible').fill(process.env.COPYLC_TEST_PASSWORD);
        await Promise.all([
            login.waitForURL((url) => url.pathname !== '/login', { waitUntil: 'domcontentloaded' }),
            login.locator('input[name="login_submit"]:visible').click(),
        ]);
        await login.close();
        const modes = [{ width: 1440, height: 900, edge: 'top' }, { width: 768, height: 900, edge: 'left' },
            { width: 390, height: 900, edge: 'bottom' }, { width: 320, height: 900, edge: 'top' }, { width: 900, height: 390, edge: 'right' }];
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const theme of ['light', 'dark']) {
                for (const mode of modes) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width: mode.width, height: mode.height });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    await page.addInitScript(({ selectedTheme, edge }) => {
                        localStorage.setItem('copylc-ui/theme', selectedTheme);
                        localStorage.setItem('copylc-ui/navigation-edge', edge);
                        localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({ enabled: true, theme: 'bubbles',
                            colors: [], size: 2, speed: 1, density: 1 }));
                        sessionStorage.removeItem('copylc-ui/bubble-session');
                        localStorage.removeItem('copylc-ui/bubble-sync');
                    }, { selectedTheme: theme, edge: mode.edge });
                    assert.equal((await page.goto(new URL('/home/settings/preference', base).href)).status(), 200);
                    const option = page.getByRole('radio', { name: '波浪', exact: true });
                    await option.focus();
                    await page.keyboard.press('Space');
                    await page.waitForFunction(() => window.copylcBubbleRuntime?.preferences.theme === 'waves');
                    assert.equal(await page.locator('[data-copylc-bubble-range="size"]').isVisible(), false);
                    assert.equal(await page.locator('#copylc-bubble-size-help').isVisible(), false);
                    assert.notEqual(await option.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
                    for (const name of ['density', 'speed']) {
                        const input = page.locator(`[data-copylc-bubble-range="${name}"]`);
                        await input.focus();
                        await page.keyboard.press('End');
                        assert.equal(await input.getAttribute('aria-valuetext'), '10×');
                    }
                    await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.speed === 10
                        && window.copylcBubbleRuntime.preferences.density === 10);
                    let peak = 0;
                    let maxDots = 0;
                    for (let sample = 0; sample < 12; sample++) {
                        await page.waitForTimeout(100);
                        const drawing = await page.evaluate(() => ({ dots: window.waveDots,
                            snapshot: window.copylcBubbleRuntime.snapshot(), width: document.documentElement.clientWidth, height: innerHeight,
                            canvasPixels: document.querySelector('canvas.copylc-bubble-canvas').width
                                * document.querySelector('canvas.copylc-bubble-canvas').height }));
                        assert.ok(drawing.dots.length > 0);
                        assert.equal(drawing.snapshot.circles.length, 0);
                        assert.ok(drawing.canvasPixels <= 921600);
                        const baseRadius = Math.max(drawing.width, drawing.height) / 80 / Math.sqrt(10) / 2;
                        if (sample === 0) {
                            const first = drawing.dots[0];
                            const nearest = Math.min(...drawing.dots.slice(1)
                                .map((dot) => Math.hypot(dot.centerX - first.centerX, dot.centerY - first.centerY)));
                            assert.ok(Math.abs(nearest - baseRadius * 6) < 0.0001);
                        }
                        for (const dot of drawing.dots) {
                            const expectedRadius = baseRadius * (1 + 0.05 * (dot.alpha - 0.25) / 0.5);
                            assert.ok(Math.abs(dot.radius - expectedRadius) < 0.0001);
                            const outside = Math.hypot(Math.max(0, -dot.centerX, dot.centerX - drawing.width),
                                Math.max(0, -dot.centerY, dot.centerY - drawing.height));
                            assert.ok(outside < dot.radius);
                            assert.ok(dot.alpha >= 0.25 && dot.alpha <= 0.75);
                            peak = Math.max(peak, dot.alpha);
                        }
                        assert.ok(drawing.snapshot.wave.fronts.every((front) => front.startedAt + 4000 > drawing.snapshot.wave.time));
                        assert.ok(drawing.snapshot.wave.fronts.every((front) => front.distance >= 1.2 && front.distance <= 1.7));
                        assert.ok(drawing.snapshot.wave.rotation.nextAt > drawing.snapshot.wave.rotationTime);
                        const rotation = drawing.snapshot.wave.rotation;
                        assert.ok(Math.abs(rotation.toAngle - rotation.fromAngle) <= Math.PI / 12 + 1e-12);
                        maxDots = Math.max(maxDots, drawing.dots.length);
                    }
                    assert.ok(peak > 0.6, JSON.stringify({ mode, theme, zoom, peak }));
                    assert.equal(await page.locator('.copylc-bubble').count(), 0);
                    assert.equal(await page.locator('[data-copylc-bubble-ticks]').evaluateAll((tracks) => tracks.every((track) => {
                        const bounds = track.getBoundingClientRect();
                        return [...track.querySelectorAll('.copylc-bubble-settings__tick > span')].every((label) => (
                            getComputedStyle(label).visibility === 'hidden' || label.getBoundingClientRect().bottom <= bounds.bottom + 0.01
                        ));
                    })), true);
                    const controls = page.locator('[data-copylc-bubble-settings]').locator('input, button, summary');
                    for (const control of await controls.all()) {
                        if (!await control.isVisible() || await control.isDisabled()) continue;
                        await control.focus();
                        assert.equal(await control.evaluate((element) => {
                            const bounds = element.getBoundingClientRect();
                            const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
                            return hit === element || element.contains(hit);
                        }), true);
                    }
                    await page.emulateMedia({ reducedMotion: 'reduce' });
                    await page.waitForFunction(() => window.copylcBubbleRuntime.snapshot().reduced);
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    await page.waitForTimeout(100);
                    const paused = await page.evaluate(() => ({ wave: window.copylcBubbleRuntime.snapshot().wave, paints: window.wavePaints }));
                    await page.waitForTimeout(150);
                    const stopped = await page.evaluate(() => ({ wave: window.copylcBubbleRuntime.snapshot().wave,
                        reduced: window.copylcBubbleRuntime.snapshot().reduced, events: window.waveMotionEvents }));
                    if (JSON.stringify(stopped.wave) !== JSON.stringify(paused.wave)) results.push({ motionFailure: true, paused, stopped });
                    assert.deepEqual(stopped.wave, paused.wave);
                    assert.equal(await page.evaluate(() => window.wavePaints), paused.paints);
                    await page.emulateMedia({ reducedMotion: 'no-preference' });
                    await page.waitForTimeout(150);
                    assert.ok(await page.evaluate((time) => window.copylcBubbleRuntime.snapshot().wave.time > time, paused.wave.time));
                    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                    await page.locator('[data-copylc-bubble-settings]').scrollIntoViewIfNeeded();
                    const protocol = await context.newCDPSession(page);
                    const screenshot = await protocol.send('Page.captureScreenshot', { captureBeyondViewport: false });
                    writeFileSync(resolve(artifacts, `${mode.width}-${mode.height}-${theme}-${zoom}.png`), Buffer.from(screenshot.data, 'base64'));
                    await protocol.detach();
                    assert.deepEqual(errors, []);
                    results.push({ ...mode, zoom, theme, signedIn: true, path: '/home/settings/preference', maxDots, peak, errors });
                    await page.close();
                }
            }
        }
        await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.setDefaultZoom(1, done)));
        const owner = await context.newPage();
        await owner.goto(base);
        const follower = await context.newPage();
        await follower.setViewportSize({ width: 320, height: 900 });
        await follower.goto(new URL('/p', base).href);
        const seed = await owner.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.seed);
        await follower.waitForFunction((seedValue) => window.copylcBubbleRuntime.snapshot().wave.seed === seedValue, seed);
        for (const page of [owner, follower]) {
            await page.evaluate(() => {
                Object.defineProperty(document, 'hidden', { value: true, configurable: true });
                document.dispatchEvent(new Event('visibilitychange'));
            });
        }
        const paused = await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave);
        await follower.waitForTimeout(500);
        assert.deepEqual(await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave), paused);
        await follower.evaluate(() => {
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await follower.waitForFunction((time) => window.copylcBubbleRuntime.snapshot().wave.time > time, paused.time);
        await owner.close();
        await follower.waitForFunction(async () => (await navigator.locks.query()).held.some((lock) => lock.name === 'copylc-ui/bubble-sync'));
        await follower.waitForTimeout(700);
        assert.equal(await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.seed), seed);
        await follower.emulateMedia({ reducedMotion: 'reduce' });
        await follower.waitForTimeout(100);
        const persisted = await follower.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            return JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session'));
        });
        await follower.goto(base);
        assert.equal(await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.seed), persisted.wave.seed);
        assert.deepEqual(await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.rotation), persisted.wave.rotation);
        assert.equal(await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.rotationTime), persisted.wave.rotationTime);
        assert.equal(await follower.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.emissionTime), persisted.wave.emissionTime);
        results.push({ syncAndNavigation: true, rotationInherited: true, simulatedAllHiddenPause: true, seed });
        await follower.close();
        const stress = await context.newPage();
        await stress.setViewportSize({ width: 1440, height: 900 });
        await stress.goto(base);
        const session = await context.newCDPSession(stress);
        await session.send('Performance.enable');
        for (const speed of [1, 10]) {
            const transition = await stress.evaluate((value) => {
                const before = window.copylcBubbleRuntime.snapshot().wave;
                const preferences = { ...window.copylcBubbleRuntime.preferences, speed: value, density: 10 };
                localStorage.setItem('copylc-ui/bubble-background', JSON.stringify(preferences));
                window.copylcBubbleRuntime.update(preferences);
                window.wavePaints = 0;
                window.waveLongTasks = [];
                return { before, after: window.copylcBubbleRuntime.snapshot().wave };
            }, speed);
            assert.equal(transition.after.seed, transition.before.seed);
            assert.ok(transition.after.rotationTime >= transition.before.rotationTime);
            assert.ok(transition.after.time >= transition.before.time);
            const start = await session.send('Performance.getMetrics');
            const before = await stress.evaluate(() => ({ ...window.copylcBubbleRuntime.snapshot().wave, sampledAt: performance.now() }));
            await stress.waitForTimeout(12000);
            const after = await stress.evaluate(() => ({ ...window.copylcBubbleRuntime.snapshot().wave, sampledAt: performance.now(),
                dots: window.waveDots.length, paints: window.wavePaints, longTasks: window.waveLongTasks,
                canvasPixels: document.querySelector('canvas.copylc-bubble-canvas').width
                    * document.querySelector('canvas.copylc-bubble-canvas').height }));
            assert.ok(after.serial > before.serial);
            assert.ok(after.rotation.serial > 0);
            const elapsed = after.sampledAt - before.sampledAt;
            assert.ok(Math.abs(after.rotationTime - before.rotationTime - elapsed) < 50);
            assert.ok(Math.abs(after.time - before.time - elapsed) < 50);
            assert.ok(Math.abs((after.emissionTime - before.emissionTime) / speed - elapsed) < 50);
            const generated = after.serial - before.serial;
            assert.ok(generated >= Math.floor(elapsed * speed / 5000) && generated <= Math.ceil(elapsed * speed / 4000));
            assert.ok(after.paints > 0 && after.paints <= 400);
            assert.ok(after.canvasPixels <= 921600);
            const end = await session.send('Performance.getMetrics');
            const metric = (report, name) => report.metrics.find((entry) => entry.name === name).value;
            results.push({ stress: true, speed, density: 10, seconds: 12, ...after,
                elapsed, rotationElapsed: after.rotationTime - before.rotationTime, motionElapsed: after.time - before.time,
                emissionElapsed: after.emissionTime - before.emissionTime, generated,
                metrics: Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutCount', 'RecalcStyleCount']
                    .map((name) => [name, metric(end, name) - metric(start, name)])) });
        }
        await session.detach();
        await stress.close();
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
