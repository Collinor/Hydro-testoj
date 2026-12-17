import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { after, before, test } from 'node:test';
import { assertBubbleTimeline, readBubbleGeometry } from './bubble-geometry.mjs';
import { readBubbleVisibility } from './bubble-visibility.mjs';
import { environment, fixture, launchBrowser, packageRoot, styles } from './helpers.mjs';

let browser;
let server;
let base;
let createBubblePlacement;
let waveApi;
let waveRenderer;
let motionApi;
before(async () => {
    const motion = await build({ entryPoints: [resolve(packageRoot, 'frontend/bubble-motion.ts')], bundle: true, write: false, format: 'esm' });
    motionApi = await import(`data:text/javascript;base64,${Buffer.from(motion.outputFiles[0].text).toString('base64')}`);
    const waves = await build({ entryPoints: [resolve(packageRoot, 'frontend/wave-state.ts')], bundle: true, write: false, format: 'esm' });
    waveApi = await import(`data:text/javascript;base64,${Buffer.from(waves.outputFiles[0].text).toString('base64')}`);
    const renderer = await build({ entryPoints: [resolve(packageRoot, 'frontend/wave-renderer.ts')], bundle: true, write: false, format: 'esm' });
    const rendererModule = await import(`data:text/javascript;base64,${Buffer.from(renderer.outputFiles[0].text).toString('base64')}`);
    waveRenderer = rendererModule.drawWaveBackground;
    const placement = await build({
        entryPoints: [resolve(packageRoot, 'frontend/bubble-placement.ts')], bundle: true, write: false, format: 'esm',
    });
    ({ createBubblePlacement } = await import(`data:text/javascript;base64,${Buffer.from(placement.outputFiles[0].text).toString('base64')}`));
    const boot = await build({
        entryPoints: [resolve(packageRoot, 'frontend/bubble-boot.ts')], bundle: true, write: false, format: 'iife',
    });
    const bundle = await build({
        entryPoints: [resolve(packageRoot, 'frontend/bubble-background.ts')], bundle: true, write: false,
        format: 'iife', globalName: 'BubbleTest',
        plugins: [{ name: 'test-i18n', setup(builder) {
            builder.onResolve({ filter: /^@hydrooj\/ui-default$/ }, () => ({ path: 'api', namespace: 'test-i18n' }));
            builder.onLoad({ filter: /.*/, namespace: 'test-i18n' }, () => ({
                contents: 'export const i18n = (key, ...values) => [key, ...values].join(" ");',
            }));
        } }],
    });
    const settings = environment.render('copylc/bubble-settings.html', fixture());
    server = createServer((request, response) => {
        if (request.url === '/bubbles.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end(bundle.outputFiles[0].text);
            return;
        }
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html class="copylc-ui theme--light" data-mantine-color-scheme="light">
            <head><style>${styles}</style></head><body><script>${boot.outputFiles[0].text}</script><main class="main">${settings}</main>
            <script src="/bubbles.js"></script><script>BubbleTest.initializeBubbleBackground();</script></body></html>`);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launchBrowser();
});
after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
});

async function open(options = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
    const page = await context.newPage();
    await page.goto(base);
    return page;
}

export async function measureBubbles(page) {
    return page.locator('.copylc-bubble-background').evaluate((layer) => {
        const circles = [...layer.querySelectorAll('.copylc-bubble')].map((circle) => {
            const animations = circle.getAnimations();
            const saved = animations.map((animation) => ({ animation, time: animation.currentTime, state: animation.playState }));
            for (const animation of animations) animation.pause();
            const movement = animations.find((animation) => animation.effect.getKeyframes()[0].transform);
            const fading = animations.find((animation) => {
                const first = animation.effect.getKeyframes()[0];
                return first.color !== undefined || first.opacity !== undefined;
            });
            const alpha = (value) => {
                const probe = document.createElement('span');
                probe.style.color = value;
                circle.append(probe);
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 1;
                const context = canvas.getContext('2d');
                context.fillStyle = getComputedStyle(probe).color;
                probe.remove();
                context.fillRect(0, 0, 1, 1);
                return context.getImageData(0, 0, 1, 1).data[3] / 255;
            };
            const timing = movement?.effect.getTiming();
            const frames = movement?.effect.getKeyframes() || [];
            const diameter = Number.parseFloat(circle.style.width);
            const samples = [];
            for (const progress of [0, 0.1, 0.5, 0.9, 0.99999]) {
                for (const animation of animations) {
                    const { delay, duration } = animation.effect.getTiming();
                    animation.currentTime = delay + duration * progress;
                }
                const bounds = circle.getBoundingClientRect();
                const radius = bounds.width / 2;
                const centerX = bounds.left + radius;
                const centerY = bounds.top + radius;
                const steps = 2048;
                const left = Math.max(0, centerX - radius);
                const right = Math.min(innerWidth, centerX + radius);
                const step = (right - left) / steps;
                let area = 0;
                for (let index = 0; index < steps; index++) {
                    const coordinate = left + (index + 0.5) * step;
                    const halfHeight = Math.sqrt(Math.max(0, radius ** 2 - (coordinate - centerX) ** 2));
                    area += Math.max(0, Math.min(innerHeight, centerY + halfHeight) - Math.max(0, centerY - halfHeight)) * step;
                }
                const computed = getComputedStyle(circle);
                samples.push({ visible: area / (Math.PI * radius ** 2), centerVisible: centerX >= -0.02 && centerX <= innerWidth + 0.02
                    && centerY >= -0.02 && centerY <= innerHeight + 0.02, opacity: circle.classList.contains('copylc-bubble--dither')
                    ? alpha(computed.color) : Number(computed.opacity) });
            }
            const positions = frames.map((frame) => new DOMMatrix(frame.transform));
            const distance = positions.slice(1).reduce((total, point, index) => (
                total + Math.hypot(point.m41 - positions[index].m41, point.m42 - positions[index].m42)
            ), 0);
            const result = { diameter, samples, animationCount: animations.length, frames,
                positions: positions.map((point) => ({ x: point.m41, y: point.m42 })),
                speed: timing ? distance / (timing.duration / 1000) : null,
                peak: fading ? Math.max(...fading.effect.getKeyframes().map((frame) => frame.color
                    ? alpha(frame.color) : Number(frame.opacity))) : null,
                color: getComputedStyle(circle).getPropertyValue('--copylc-bubble-color') };
            for (const item of saved) {
                item.animation.currentTime = item.time;
                if (item.state === 'running') item.animation.play();
            }
            return result;
        });
        return { width: document.documentElement.clientWidth, height: innerHeight, circles,
            pointerEvents: getComputedStyle(layer).pointerEvents, inert: layer.inert,
            hidden: layer.getAttribute('aria-hidden'), overflow: document.documentElement.scrollWidth > innerWidth };
    });
}

async function assertTimeline(page) {
    const circles = await page.evaluate(readBubbleGeometry);
    assertBubbleTimeline(circles);
}

test('bubble rise rates interpolate in diameters per second and sinusoidal sway follows distance with a continuous phase', () => {
    const { bubbleRiseSpeed, bubblePosition } = motionApi;
    const minimum = 900 / 24;
    const maximum = 900 / 2;
    assert.equal(bubbleRiseSpeed(minimum, minimum, maximum) / minimum, 0.5);
    assert.equal(bubbleRiseSpeed(maximum, minimum, maximum) / maximum, 0.125);
    const middle = (minimum + maximum) / 2;
    assert.equal(bubbleRiseSpeed(middle, minimum, maximum) / middle, 0.3125);
    for (const diameter of [minimum, middle, maximum]) {
        const velocity = bubbleRiseSpeed(diameter, minimum, maximum);
        for (const diametersPerCycle of [2, 2.5, 3]) {
            const period = diametersPerCycle * diameter / velocity * 1000;
            for (const speed of [0.2, 1, 10]) {
                const duration = period * 3 / speed;
                const distance = velocity * speed * duration / 1000;
                const circle = { diameter, duration, delay: 100, time: 100,
                    path: [{ x: 600, y: 1800, offset: 0 }, { x: 600, y: 1800 - distance, offset: 1 }],
                    sway: { amplitude: diameter * 0.1, phase: Math.PI / 3, cycles: 3 } };
                const start = bubblePosition(circle);
                const end = bubblePosition({ ...circle, time: circle.delay + period / speed });
                assert.ok(Math.abs(start.x - end.x) < 1e-9);
                assert.ok(Math.abs(start.y - end.y - diametersPerCycle * diameter) < 1e-9);
                for (const phase of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
                    const position = bubblePosition({ ...circle, time: circle.delay + duration * phase });
                    assert.ok(Math.abs(position.x - (600 + circle.sway.amplitude * Math.sin(6 * Math.PI * phase + Math.PI / 3))) < 1e-9);
                    assert.ok(Math.abs(position.y - (1800 - distance * phase)) < 1e-9);
                }
            }
        }
    }
});

test('bubble canvas paints sine positions across viewports and preserves sway on navigation with reduced motion', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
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
        const page = await context.newPage();
        await page.goto(base);
        await page.waitForTimeout(150);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForTimeout(100);
        const original = await page.evaluate(() => window.copylcBubbleRuntime.snapshot());
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
        await page.goto(`${base}/sway-next`);
        const inherited = await page.evaluate(() => window.copylcBubbleRuntime.snapshot());
        assert.deepEqual(inherited.circles.map((circle) => ({ id: circle.id, sway: circle.sway })),
            original.circles.map((circle) => ({ id: circle.id, sway: circle.sway })));
        for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
            await page.setViewportSize(viewport);
            await page.waitForTimeout(100);
            const result = await page.evaluate(() => ({ snapshot: window.copylcBubbleRuntime.snapshot(), dots: window.swayDots }));
            assert.ok(result.snapshot.circles.length > 0);
            assert.equal(result.dots.length, result.snapshot.circles.filter((circle) => circle.opacity > 0).length);
            for (const circle of result.snapshot.circles) {
                assert.ok(circle.sway.phase >= 0 && circle.sway.phase <= Math.PI);
                assert.ok(circle.sway.amplitude >= circle.diameter * 0.05 && circle.sway.amplitude <= circle.diameter * 0.15);
                const distance = circle.path[0].y - circle.path.at(-1).y;
                const diameters = distance / (circle.diameter * circle.sway.cycles);
                assert.ok(diameters >= 2 && diameters <= 3);
                for (let sample = 0; sample <= 100; sample++) {
                    const position = motionApi.bubblePosition({ ...circle, time: circle.delay + circle.duration * sample / 100 });
                    assert.ok(position.x >= -0.01 && position.x <= result.snapshot.width + 0.01);
                    assert.ok(position.y >= -0.01 && position.y <= result.snapshot.height + 0.01);
                }
                if (circle.opacity > 0) {
                    const dot = result.dots[result.snapshot.circles.filter((item) => item.opacity > 0).indexOf(circle)];
                    const position = motionApi.bubblePosition(circle);
                    assert.ok(Math.hypot(dot.x - position.x, dot.y - position.y) < 1e-8);
                }
            }
            assert.equal(await page.evaluate(() => {
                window.dispatchEvent(new Event('visibilitychange'));
                return window.BubbleTest.readBubbleSnapshot(window.copylcBubbleRuntime.preferences) !== null;
            }), true);
        }
    } finally { await context.close(); }
});

test('bubbles keep size, transparency and speed with viewport-visible centers', async () => {
    const page = await open();
    try {
        for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
            { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
            await page.setViewportSize(viewport);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            const result = await measureBubbles(page);
            const shortest = Math.min(result.width, result.height);
            assert.ok(result.circles.length > 0);
            assert.equal(result.pointerEvents, 'none');
            assert.equal(result.inert, true);
            assert.equal(result.hidden, 'true');
            assert.equal(result.overflow, false);
            for (const circle of result.circles) {
                assert.ok(circle.diameter >= shortest / 24 - 0.02 && circle.diameter <= shortest / 2 + 0.02);
                assert.equal(circle.positions.length, 2);
                const [start, end] = circle.positions;
                assert.ok(start.y + circle.diameter / 2 >= result.height / 2 - 0.02);
                assert.ok(end.y < start.y);
                assert.equal(end.x, start.x);
                assert.ok(circle.animationCount >= 1 && circle.animationCount <= 2);
                if (circle.peak !== null) assert.ok(circle.peak >= 0 && circle.peak <= 0.7 + 1 / 255);
                assert.ok(Math.abs(circle.speed - motionApi.bubbleRiseSpeed(circle.diameter, shortest / 24, shortest / 2)) < 0.01,
                    JSON.stringify({ viewport, circle, expected: motionApi.bubbleRiseSpeed(circle.diameter, shortest / 24, shortest / 2) }));
                for (const sample of circle.samples) assert.ok(sample.centerVisible, JSON.stringify(circle));
            }
        }
    } finally { await page.context().close(); }
});

test('one size scales both diameter bounds and preserves visible area at maximum bubble speed', async () => {
    const page = await open();
    try {
        const ranges = await page.evaluate(() => {
            const api = window.BubbleTest;
            return ['bubbles', 'ripples'].flatMap((theme) => [0.25, 1, 2].map((size) => {
                const preferences = api.normalizeBubblePreferences({ theme, size });
                return { theme, size, effective: api.effectiveBackgroundSize(preferences), ...api.backgroundDiameterRange(preferences) };
            }));
        });
        for (const range of ranges) {
            const ripple = range.theme === 'ripples';
            const effective = range.size;
            assert.equal(range.effective, effective);
            assert.equal(range.min, (ripple ? 1 / 16 : 1 / 24) * effective);
            assert.equal(range.max, (ripple ? 1 / 6 : 1 / 2) * effective);
            assert.ok(Math.abs(range.max / range.min - (ripple ? 8 / 3 : 12)) < 1e-12);
        }
        await page.locator('[data-copylc-bubble-range="size"]').focus();
        await page.keyboard.press('End');
        await page.locator('[data-copylc-bubble-range="speed"]').focus();
        await page.keyboard.press('End');
        await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.size === 2
            && window.copylcBubbleRuntime.preferences.speed === 10);
        for (const viewport of [{ width: 900, height: 900 }, { width: 900, height: 390 }, { width: 160, height: 450 }]) {
            await page.setViewportSize(viewport);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            const result = await measureBubbles(page);
            const shortest = Math.min(result.width, result.height);
            assert.ok(result.circles.length > 0);
            for (const circle of result.circles) {
                assert.ok(circle.diameter >= shortest / 12 - 0.02 && circle.diameter <= shortest + 0.02);
                assert.ok(Math.abs(circle.speed - motionApi.bubbleRiseSpeed(circle.diameter, shortest / 12, shortest) * 10) < 0.01,
                    JSON.stringify({ viewport, circle, expected: motionApi.bubbleRiseSpeed(circle.diameter, shortest / 12, shortest) * 10 }));
                assert.ok(circle.positions[1].y < circle.positions[0].y);
                for (const sample of circle.samples) assert.ok(sample.centerVisible, JSON.stringify(circle));
            }
            assert.equal(await page.evaluate(() => {
                window.dispatchEvent(new Event('visibilitychange'));
                const preferences = window.BubbleTest.readBubblePreferences();
                window.dispatchEvent(new PageTransitionEvent('pagehide'));
                return window.BubbleTest.readBubbleSnapshot(preferences) !== null;
            }), true);
            await page.goto(base);
        }
        const migration = await page.evaluate(() => [
            window.BubbleTest.normalizeBubblePreferences({ minDiameter: 0.125, maxDiameter: 1 / 3 }),
            window.BubbleTest.normalizeBubblePreferences({ size: 2, maxDiameter: 1 / 3 }),
        ].map((preferences) => preferences.size));
        assert.deepEqual(migration, [2 / 3, 2]);
    } finally { await page.context().close(); }
});

test('ripples expand around fixed viewport centers with simultaneous fades and persistent theme selection', async () => {
    const page = await open();
    try {
        const bubbles = page.getByRole('radio', { name: 'copylc.bubbles', exact: true });
        const ripples = page.getByRole('radio', { name: 'copylc.ripples', exact: true });
        await bubbles.focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await ripples.isChecked(), true);
        await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.theme === 'ripples');
        assert.equal(await page.locator('[data-copylc-bubble-range="size"]').isVisible(), true);
        assert.equal(await page.locator('[data-copylc-bubble-range="speed"]').isVisible(), true);
        for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
            { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
            await page.setViewportSize(viewport);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            await assertTimeline(page);
            const result = await page.locator('.copylc-bubble-background').evaluate((layer) => {
                const circles = [...layer.querySelectorAll('.copylc-bubble')].map((circle) => {
                    const movement = circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform);
                    const savedTime = movement.currentTime;
                    const savedState = movement.playState;
                    movement.pause();
                    const frames = movement.effect.getKeyframes();
                    const start = new DOMMatrix(frames[0].transform);
                    const end = new DOMMatrix(frames.at(-1).transform);
                    const initial = Number.parseFloat(circle.style.width);
                    const center = { x: start.m41 + initial / 2, y: start.m42 + initial / 2 };
                    const samples = [];
                    for (const phase of [0, 0.25, 0.5, 0.75, 0.99999]) {
                        const timing = movement.effect.getTiming();
                        movement.currentTime = timing.delay + timing.duration * phase;
                        const bounds = circle.getBoundingClientRect();
                        samples.push({ width: bounds.width, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
                    }
                    movement.currentTime = savedTime;
                    if (savedState === 'running') movement.play();
                    return { initial, expansion: end.a, center, samples, timing: movement.effect.getTiming() };
                });
                return { circles, width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth };
            });
            const shortest = Math.min(result.width, result.height);
            assert.ok(result.circles.length > 0);
            assert.equal(result.overflow, false);
            for (const circle of result.circles) {
                assert.ok(circle.initial >= shortest / 16 - 0.02 && circle.initial <= shortest / 6 + 0.02);
                assert.ok(circle.timing.duration >= 12000 && circle.timing.duration <= 24000);
                assert.ok(circle.timing.delay >= 0 && circle.timing.delay <= 6000);
                assert.ok(circle.expansion >= 4 && circle.expansion <= 8);
                assert.ok(circle.center.x >= 0 && circle.center.x <= result.width && circle.center.y >= 0 && circle.center.y <= result.height);
                for (const [index, sample] of circle.samples.entries()) {
                    assert.ok(Math.abs(sample.x - circle.center.x) < 0.02 && Math.abs(sample.y - circle.center.y) < 0.02);
                    if (index) assert.ok(sample.width > circle.samples[index - 1].width);
                }
            }
        }
        await page.locator('.copylc-bubble-settings__palette > summary').click();
        await page.locator('[data-copylc-bubble-add]').click();
        await page.locator('[data-copylc-bubble-color]').fill('#123456');
        await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.colors[0] === '#123456');
        await page.waitForFunction(() => document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true })
            .some((animation) => !animation.effect.getKeyframes()[0].transform));
        const fading = await measureBubbles(page);
        assert.ok(fading.circles.some((circle) => circle.peak !== null));
        for (const circle of fading.circles) {
            assert.equal(circle.color, '#123456');
            if (circle.peak === null) continue;
            assert.ok(circle.peak >= 0 && circle.peak <= 0.7 + 1 / 255);
            assert.ok(circle.samples[0].opacity <= 1 / 255);
            assert.ok(circle.samples.at(-1).opacity <= 1 / 255);
            assert.ok(circle.samples[2].opacity >= circle.samples[1].opacity - 1 / 255);
        }
        const saved = await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            return JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session'));
        });
        assert.notEqual(await page.evaluate(() => window.BubbleTest.readBubbleSnapshot(window.BubbleTest.readBubblePreferences())), null,
            JSON.stringify(saved));
        await page.goto(`${base}/ripples-next`);
        assert.equal(await ripples.isChecked(), true);
        assert.deepEqual(await page.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId)),
            saved.circles.map((circle) => circle.id));
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() => !document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.waitForFunction(() => document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length);
        const released = await page.evaluate(() => {
            const animations = document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true });
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            return animations.every((animation) => animation.playState === 'idle') && !document.querySelector('.copylc-bubble-background');
        });
        assert.equal(released, true);
    } finally { await page.context().close(); }
});

test('canvas renders low-opacity fades from the same clock and stays within its pixel budget', async () => {
    const context = await browser.newContext({ viewport: { width: 900, height: 600 } });
    try {
        await context.addInitScript(() => {
            const preferences = { enabled: true, theme: 'bubbles', colors: [], size: 1, speed: 1, density: 1 };
            localStorage.setItem('copylc-ui/bubble-background', JSON.stringify(preferences));
            sessionStorage.setItem('copylc-ui/bubble-session', JSON.stringify({ version: 7, width: 900, height: 600,
                preferences, reduced: false, circles: [{ id: 'fade-pixels', diameter: 300, expansion: 1, color: null, opacity: 0.05,
                    duration: 24000, delay: 0, fade: 0.25, time: 3000,
                    path: [{ x: 450, y: 300, offset: 0 }, { x: 450, y: 299, offset: 1 }] }] }));
        });
        const page = await context.newPage();
        for (const theme of ['light', 'dark']) {
            await page.goto(base);
            await page.locator('main').evaluate((node) => { node.hidden = true; });
            await page.evaluate((value) => { document.documentElement.className = `copylc-ui theme--${value}`; }, theme);
            const samples = [];
            for (const sampleTime of [0, 1500, 3000, 6000, 12000, 21000, 23999]) {
                await page.locator('.copylc-bubble').evaluate((circle, animationTime) => {
                    for (const animation of circle.getAnimations()) {
                        animation.pause();
                        animation.currentTime = animationTime;
                    }
                }, sampleTime);
                await page.waitForTimeout(80);
                const result = await page.locator('.copylc-bubble-canvas').evaluate((canvas) => {
                    const drawing = canvas.getContext('2d');
                    const image = drawing.getImageData(Math.floor(canvas.width / 2) - 10, Math.floor(canvas.height / 2) - 10, 20, 20).data;
                    return { alpha: Math.max(...image.filter((_value, index) => index % 4 === 3)) / 255,
                        pixels: canvas.width * canvas.height };
                });
                assert.ok(result.pixels > 0);
                assert.ok(result.pixels <= 921600);
                samples.push(result.alpha);
            }
        }
    } finally { await context.close(); }
});

test('multiplier sliders center 1x and preserve increasing values across both halves', async () => {
    const page = await open();
    try {
        const values = await page.evaluate(() => Array.from({ length: 161 }, (_value, position) => {
            const api = window.BubbleTest;
            const value = api.multiplierSliderValue(position);
            return { value, position: api.multiplierSliderPosition(value) };
        }));
        assert.equal(values[0].value, 0.2);
        assert.equal(values[80].value, 1);
        assert.equal(values[160].value, 10);
        for (let index = 0; index < values.length; index++) {
            assert.equal(Math.round(values[index].position), index);
            if (index) assert.ok(values[index].value > values[index - 1].value);
        }
        for (const name of ['speed', 'density']) {
            const input = page.locator(`[data-copylc-bubble-range="${name}"]`);
            assert.equal(await input.inputValue(), '80');
            assert.equal(await input.getAttribute('aria-valuetext'), '1×');
            await input.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await input.getAttribute('aria-valuetext'), '1.11×');
            await page.keyboard.press('ArrowLeft');
            assert.equal(await input.getAttribute('aria-valuetext'), '1×');
            await page.keyboard.press('ArrowLeft');
            assert.equal(await input.getAttribute('aria-valuetext'), '0.99×');
            await page.keyboard.press('Home');
            assert.equal(await input.getAttribute('aria-valuetext'), '0.2×');
            await page.keyboard.press('End');
            assert.equal(await input.getAttribute('aria-valuetext'), '10×');
        }
    } finally { await page.context().close(); }
});

test('density changes generation intervals for both themes and stops while hidden', async () => {
    const page = await open();
    try {
        const intervals = await page.evaluate(() => {
            const original = window.setTimeout;
            const recorded = [];
            window.setTimeout = (callback, delay, ...args) => {
                recorded.push(delay);
                return original(callback, delay, ...args);
            };
            const runtime = window.copylcBubbleRuntime;
            const result = [];
            for (const theme of ['bubbles', 'ripples']) {
                for (const density of [0.2, 1, 10]) {
                    recorded.length = 0;
                    runtime.update({ ...runtime.preferences, theme, density });
                    result.push(recorded.at(-1));
                }
            }
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            recorded.length = 0;
            runtime.update({ ...runtime.preferences, density: 1 });
            result.push(recorded.length);
            window.setTimeout = original;
            return result;
        });
        assert.deepEqual(intervals, [11250, 2250, 225, 11250, 2250, 225, 0]);
    } finally { await page.context().close(); }
});

test('tick labels keep endpoints and integers first without colliding after container changes', async () => {
    const page = await open();
    try {
        for (const width of [1440, 390, 320, 160, 768]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(() => document.fonts.ready);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            await page.waitForFunction(() => [...document.querySelectorAll('[data-copylc-bubble-ticks]')].every((track) => {
                const labels = [...track.querySelectorAll('.copylc-bubble-settings__tick > span')]
                    .filter((label) => getComputedStyle(label).visibility !== 'hidden').map((label) => label.getBoundingClientRect());
                return labels.every((bounds, index) => !index || bounds.left >= labels[index - 1].right);
            }));
            for (const name of ['speed', 'density']) {
                const ticks = await page.locator(`[data-copylc-bubble-ticks="${name}"]`).evaluate((track) => (
                    [...track.children].map((tick, index, list) => {
                        const label = tick.querySelector('span');
                        const bounds = label.getBoundingClientRect();
                        const value = Number.parseFloat(label.textContent);
                        const container = track.getBoundingClientRect();
                        return {
                            value, left: bounds.left, right: bounds.right,
                            contained: bounds.left >= container.left - 0.01 && bounds.right <= container.right + 0.01
                                && bounds.top >= container.top - 0.01 && bounds.bottom <= container.bottom + 0.01,
                            visible: getComputedStyle(label).visibility !== 'hidden',
                            priority: index === 0 || index === list.length - 1 ? 2 : Number(Number.isInteger(value)),
                        };
                    })
                ));
                assert.equal(ticks[0].visible, true);
                assert.equal(ticks.at(-1).visible, true);
                const visible = ticks.filter((tick) => tick.visible);
                assert.ok(visible.every((tick) => tick.contained), JSON.stringify({ width, ticks }));
                for (let index = 1; index < visible.length; index++) {
                    assert.ok(visible[index].left >= visible[index - 1].right, JSON.stringify({ width, ticks }));
                }
                for (const hidden of ticks.filter((tick) => !tick.visible)) {
                    assert.ok(visible.some((tick) => tick.priority >= hidden.priority
                        && hidden.left < tick.right + 5 && hidden.right + 5 > tick.left), JSON.stringify(ticks));
                }
            }
        }
    } finally { await page.context().close(); }
});

async function verifyBackgroundSync(theme) {
    const page = await open();
    const context = page.context();
    const other = await context.newPage();
    const sample = (target) => target.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => {
        const movement = circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform);
        return { id: circle.dataset.copylcBubbleId, time: Number(movement?.currentTime) };
    }));
    const hidden = (target, value) => target.evaluate((next) => {
        Object.defineProperty(document, 'hidden', { value: next, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
    }, value);
    try {
        await page.locator(`[data-copylc-background-theme][value="${theme}"]`).check();
        await page.waitForFunction((selected) => window.copylcBubbleRuntime.preferences.theme === selected, theme);
        await other.goto(base);
        await other.waitForFunction((id) => document.querySelector(`[data-copylc-bubble-id="${id}"]`), (await sample(page))[0].id);
        const first = await sample(page);
        const second = await sample(other);
        assert.deepEqual(second.map((circle) => circle.id), first.map((circle) => circle.id));
        assert.ok(Math.abs(first[0].time - second[0].time) < 150);
        assert.equal(await page.evaluate(async () => (await navigator.locks.query()).held
            .filter((lock) => lock.name === 'copylc-ui/bubble-sync').length), 1);
        await other.evaluate(() => { window.retainedCircle = document.querySelector('.copylc-bubble'); });
        await page.evaluate(() => {
            localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({ ...window.copylcBubbleRuntime.preferences,
                size: 0.25, density: 10 }));
            window.dispatchEvent(new StorageEvent('storage', { key: 'copylc-ui/bubble-background' }));
        });
        await other.waitForFunction(() => window.copylcBubbleRuntime.preferences.size === 0.25);
        await other.evaluate(() => { window.retainedCircle = document.querySelector('.copylc-bubble'); });
        await other.waitForTimeout(750);
        assert.equal(await other.evaluate(() => window.retainedCircle.isConnected), true);
        await hidden(page, true);
        await other.waitForTimeout(150);
        await hidden(other, true);
        const paused = await sample(other);
        await other.waitForTimeout(300);
        assert.deepEqual(await sample(other), paused);
        await page.bringToFront();
        await hidden(page, false);
        await page.waitForTimeout(150);
        const resumed = await sample(page);
        assert.deepEqual(resumed.map((circle) => circle.id), paused.map((circle) => circle.id));
        assert.ok(resumed[0].time - paused[0].time >= -50 && resumed[0].time - paused[0].time < 300, JSON.stringify({ paused, resumed }));
        await page.waitForTimeout(200);
        const advancing = await sample(page);
        assert.ok(advancing[0].time > resumed[0].time + 100, JSON.stringify({ paused, resumed, advancing,
            animations: await page.locator('.copylc-bubble').first().evaluate((circle) => circle.getAnimations().map((animation) => ({
                state: animation.playState, pending: animation.pending, time: animation.currentTime,
            }))) }));
        await other.bringToFront();
        await hidden(other, false);
        await other.setViewportSize({ width: 320, height: 900 });
        await other.waitForTimeout(150);
        await hidden(other, true);
        assert.equal(await other.evaluate(() => {
            return window.BubbleTest.readBubbleSnapshot(window.BubbleTest.readBubblePreferences()) !== null;
        }), true);
        assert.equal(await other.evaluate(() => JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session')).width), 320);
        await hidden(other, false);
        await page.close();
        await other.waitForTimeout(150);
        const previousCircles = await sample(other);
        await other.waitForFunction((ids) => [...document.querySelectorAll('.copylc-bubble')]
            .some((circle) => !ids.includes(circle.dataset.copylcBubbleId)), previousCircles.map((circle) => circle.id), { timeout: 5000 });
        const nextCircles = await sample(other);
        assert.ok(nextCircles.some((circle) => !previousCircles.some((previous) => previous.id === circle.id)));
        assert.equal(await other.evaluate(async () => (await navigator.locks.query()).held
            .filter((lock) => lock.name === 'copylc-ui/bubble-sync').length), 1);
        await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
        await other.waitForTimeout(100);
        assert.equal(await other.evaluate(async () => (await navigator.locks.query()).held
            .filter((lock) => lock.name === 'copylc-ui/bubble-sync').length), 0);
    } finally { await context.close(); }
}
test('bubble tabs share circles, pause together, adapt viewports and take over a closed owner', () => verifyBackgroundSync('bubbles'));
test('ripple tabs share circles, pause together, adapt viewports and take over a closed owner', () => verifyBackgroundSync('ripples'));

test('wave grid density, smooth vectors and full viewport sweeps remain deterministic without retaining old fronts', () => {
    const { waveGrid, createWaveState, advanceWaveState, waveVelocity, waveGeometry, waveOpacity, validWaveState } = waveApi;
    const grid = waveGrid(1440, 900, 1);
    assert.equal(grid.diameter, 18);
    assert.equal(grid.spacing, 54);
    assert.equal(grid.rowHeight, grid.spacing * Math.sqrt(3) / 2);
    assert.equal(waveGrid(1440, 900, 4).diameter, grid.diameter / 2);
    assert.equal(waveGrid(1440, 900, 4).spacing, grid.spacing / 2);
    const seed = 1729;
    for (const boundary of [3000, 6000, 9000]) {
        const previousVector = waveVelocity(seed, boundary - 0.001);
        const nextVector = waveVelocity(seed, boundary + 0.001);
        assert.ok(Math.hypot(nextVector.x - previousVector.x, nextVector.y - previousVector.y) < 0.000001);
    }
    const initial = createWaveState(seed);
    assert.ok(initial.nextWave >= 4000 && initial.nextWave <= 5000);
    const advanced = advanceWaveState(initial, 10000, 10);
    const chunked = advanceWaveState(advanceWaveState(initial, 3210, 10), 6790, 10);
    assert.ok(Math.abs(advanced.offsetX - chunked.offsetX) < 1e-12);
    assert.ok(Math.abs(advanced.offsetY - chunked.offsetY) < 1e-12);
    assert.deepEqual(advanced.fronts, chunked.fronts);
    assert.deepEqual(advanced.rotation, chunked.rotation);
    assert.ok(validWaveState(advanced));
    assert.equal(validWaveState({ ...advanced, nextWave: NaN }), false);
    for (const viewport of [[1440, 900], [320, 900], [900, 390]]) {
        const [width, height] = viewport;
        for (let side = 0; side < 4; side++) {
            const front = { side, position: 0.37, distance: 1.4, startedAt: 0 };
            const geometry = waveGeometry(front, width, height);
            const padded = waveGeometry(front, width, height, waveGrid(width, height, 0.2).diameter / 2);
            assert.ok(padded.nearest < geometry.nearest && padded.farthest > geometry.farthest);
            assert.ok(Math.abs(geometry.nearest - Math.min(width, height) * 1.4) < 1e-9);
            for (const point of [[0, 0], [width, 0], [0, height], [width, height]]) {
                const distance = Math.hypot(point[0] - geometry.centerX, point[1] - geometry.centerY);
                assert.ok(distance >= geometry.nearest && distance <= geometry.farthest);
                assert.equal(waveOpacity(distance, distance, geometry.band), 0.75);
                assert.equal(waveOpacity(distance, geometry.farthest + geometry.band / 2, geometry.band), 0.25);
                assert.equal(waveOpacity(distance, geometry.nearest - geometry.band / 2, geometry.band), 0.25);
            }
        }
    }
    let running = initial;
    let previousBirth = 0;
    for (let step = 0; step < 100; step++) {
        running = advanceWaveState(running, 1000, 1);
        for (const front of running.fronts) {
            assert.ok(front.distance >= 1.2 && front.distance <= 1.7);
            assert.ok(front.startedAt + 4000 > running.time);
            if (front.startedAt <= previousBirth) continue;
            if (previousBirth) assert.ok(front.startedAt - previousBirth >= 4000 && front.startedAt - previousBirth <= 5000);
            previousBirth = front.startedAt;
        }
    }
    assert.ok(running.fronts.length <= 1);
});

test('wave rotations retarget every 5-10 seconds with continuous angles and velocities across interruptions', () => {
    const { createWaveState, advanceWaveState, waveRotation, validWaveState } = waveApi;
    const initial = createWaveState(1729);
    let state = initial;
    let accumulated = false;
    for (let index = 0; index < 80; index++) {
        const startedAt = state.rotation.nextAt;
        const previousRotation = waveRotation(state, startedAt);
        state = advanceWaveState(state, startedAt - state.time, 10);
        const nextRotation = waveRotation(state);
        const difference = nextRotation.angle - previousRotation.angle;
        assert.ok(Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))) < 1e-12);
        assert.ok(Math.abs(nextRotation.velocity - previousRotation.velocity) < 1e-12);
        assert.ok(state.rotation.nextAt - startedAt >= 5000 && state.rotation.nextAt - startedAt <= 10000);
        assert.ok(state.rotation.duration >= 5000 && state.rotation.duration <= 20000);
        assert.ok(Math.abs(state.rotation.toAngle - state.rotation.fromAngle) <= Math.PI / 12 + 1e-12);
        accumulated ||= Math.abs(nextRotation.angle) > Math.PI / 12;
        assert.ok(validWaveState(state));
    }
    assert.ok(accumulated);
    const direct = advanceWaveState(initial, state.time, 10);
    assert.deepEqual(direct.rotation, state.rotation);
    const legacy = { ...initial };
    delete legacy.rotation;
    assert.ok(validWaveState(legacy));
    assert.deepEqual(advanceWaveState(legacy, state.time, 10).rotation, direct.rotation);
    assert.equal(validWaveState({ ...state, rotation: { ...state.rotation, fromVelocity: NaN } }), false);
});

test('wave generation alone scales with speed while drift, turns, rotation and existing fronts keep baseline timing', () => {
    const { createWaveState, advanceWaveState, waveRotation, validWaveState } = waveApi;
    const initial = createWaveState(1729);
    initial.fronts = [{ side: 0, position: 0.5, distance: 1.4, startedAt: 0 }];
    const baseline = advanceWaveState(initial, 12000, 10);
    for (const speed of [0.2, 1, 10]) {
        const advanced = advanceWaveState(initial, 12000, 10, 1, speed);
        assert.equal(advanced.time, 12000);
        assert.equal(advanced.emissionTime, 12000 * speed);
        assert.equal(advanced.offsetX, baseline.offsetX);
        assert.equal(advanced.offsetY, baseline.offsetY);
        assert.equal(advanced.rotationTime, 12000);
        assert.deepEqual(advanced.rotation, baseline.rotation);
        assert.deepEqual(waveRotation(advanced), waveRotation(baseline));
        assert.ok(validWaveState(advanced));
        const chunked = advanceWaveState(advanceWaveState(initial, 3210, 10, 1, speed), 8790, 10, 1, speed);
        assert.deepEqual(chunked.rotation, advanced.rotation);
        assert.equal(chunked.rotationTime, advanced.rotationTime);
        assert.equal(chunked.serial, advanced.serial);
        assert.equal(chunked.fronts.length, advanced.fronts.length);
        for (const [index, front] of chunked.fronts.entries()) {
            assert.ok(Math.abs(front.startedAt - advanced.fronts[index].startedAt) < 1e-8);
        }
        const live = advanceWaveState(initial, 3999, 10, 1, speed);
        assert.equal(live.fronts[0].startedAt, 0);
        assert.equal(advanceWaveState(initial, 4000, 10, 1, speed).fronts.some((front) => front.startedAt === 0), false);
        assert.ok(advanced.serial >= Math.floor(12000 * speed / 5000) && advanced.serial <= Math.floor(12000 * speed / 4000));
    }
    const legacy = { ...baseline };
    delete legacy.rotationTime;
    delete legacy.emissionTime;
    assert.ok(validWaveState(legacy));
    const restored = advanceWaveState(legacy, 0, 10);
    assert.equal(restored.rotationTime, legacy.time);
    assert.equal(restored.emissionTime, legacy.time);
    assert.deepEqual(waveRotation(restored), waveRotation(legacy));
    assert.equal(validWaveState({ ...baseline, rotationTime: NaN }), false);
    assert.equal(validWaveState({ ...baseline, emissionTime: NaN }), false);
    const beforeSwitch = advanceWaveState(initial, 3210, 10);
    const switched = advanceWaveState(beforeSwitch, 2000, 10, 1, 10);
    assert.equal(switched.emissionTime, 23210);
    assert.equal(switched.time, 5210);
    assert.deepEqual(switched.rotation, advanceWaveState(initial, 5210, 10).rotation);
    assert.equal(switched.serial, advanceWaveState(initial, 23210, 10).serial);
});

test('wave direction keeps blending for 2.4 seconds of each three-second segment', () => {
    const { waveVelocity } = waveApi;
    const seed = 1729;
    const start = waveVelocity(seed, 3000);
    const middle = waveVelocity(seed, 4200);
    const end = waveVelocity(seed, 5400);
    assert.ok(Math.hypot(middle.x - (start.x + end.x) / 2, middle.y - (start.y + end.y) / 2) < 1e-12);
    assert.ok(Math.hypot(middle.x - end.x, middle.y - end.y) > 0.01);
    assert.deepEqual(waveVelocity(seed, 5500), end);
});

test('rotated wave grids cover each viewport without offscreen instances and wave peaks expand dots by five percent', () => {
    const { createWaveState, waveGrid, waveGeometry } = waveApi;
    const paint = (wave, width, height, density) => {
        const dots = [];
        const context = { globalAlpha: 1, beginPath() {}, fill() {}, arc(centerX, centerY, radius) {
            dots.push({ centerX, centerY, radius, alpha: this.globalAlpha });
        } };
        waveRenderer(context, { wave, width, height, preferences: { enabled: true, theme: 'waves',
            colors: ['#123456'], size: 1, speed: 1, density } }, '#123456');
        return dots;
    };
    for (const [width, height] of [[1440, 900], [320, 900], [900, 390]]) {
        for (const angle of [Math.PI / 4, -Math.PI / 3, Math.PI / 2, Math.PI]) {
            const state = createWaveState(1729);
            state.rotation.toAngle = angle;
            const grid = waveGrid(width, height, 10);
            const dots = paint(state, width, height, 10);
            assert.ok(dots.length >= width * height / (grid.spacing * grid.rowHeight) * 0.95);
            const center = dots.reduce((nearest, dot) => (
                Math.hypot(dot.centerX - width / 2, dot.centerY - height / 2)
                < Math.hypot(nearest.centerX - width / 2, nearest.centerY - height / 2) ? dot : nearest
            ));
            const neighbor = dots.find((dot) => Math.abs(Math.hypot(dot.centerX - center.centerX,
                dot.centerY - center.centerY) - grid.spacing) < 1e-9);
            assert.ok(neighbor);
            const direction = Math.atan2(neighbor.centerY - center.centerY, neighbor.centerX - center.centerX);
            assert.ok(Math.abs(Math.sin((direction - angle) * 3)) < 1e-9);
            assert.ok(dots.every((dot) => Math.hypot(Math.max(0, -dot.centerX, dot.centerX - width),
                Math.max(0, -dot.centerY, dot.centerY - height)) < dot.radius));
            for (const ratioX of [0.1, 0.5, 0.9]) {
                for (const ratioY of [0.1, 0.5, 0.9]) {
                    const distance = Math.min(...dots.map((dot) => Math.hypot(dot.centerX - width * ratioX, dot.centerY - height * ratioY)));
                    assert.ok(distance <= grid.spacing / Math.sqrt(3) + 0.01);
                }
            }
        }
    }
    const state = createWaveState(1729);
    const front = { side: 0, position: 0, distance: 1.2, startedAt: 0 };
    state.fronts = [front];
    const radius = waveGrid(1440, 900, 1).diameter / 2;
    const geometry = waveGeometry(front, 1440, 900, radius * 1.05);
    state.time = (1080 - geometry.nearest + geometry.band / 2) / (geometry.farthest - geometry.nearest + geometry.band) * 4000;
    const peak = paint(state, 1440, 900, 1).find((dot) => dot.centerX === 0 && dot.centerY === 0);
    assert.equal(peak.alpha, 0.75);
    assert.ok(Math.abs(peak.radius / radius - 1.05) < 1e-12);
    state.fronts = [];
    assert.ok(paint(state, 1440, 900, 1).every((dot) => dot.alpha === 0.25 && dot.radius === radius));
});

test('waves render on one canvas, hide size, inherit phase, pause and synchronize across viewports', async () => {
    const page = await open();
    const context = page.context();
    try {
        await page.getByRole('radio', { name: 'copylc.waves', exact: true }).focus();
        await page.keyboard.press('Space');
        await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.theme === 'waves');
        assert.equal(await page.locator('[data-copylc-bubble-range="size"]').isVisible(), false);
        assert.equal(await page.locator('[data-copylc-bubble-range="size"]').isDisabled(), true);
        assert.equal(await page.locator('.copylc-bubble').count(), 0);
        const beforeSpeed = await page.evaluate(() => window.copylcBubbleRuntime.snapshot().wave);
        await page.locator('[data-copylc-bubble-range="speed"]').focus();
        await page.keyboard.press('End');
        await page.waitForFunction(() => window.copylcBubbleRuntime.preferences.speed === 10);
        const afterSpeed = await page.evaluate(() => window.copylcBubbleRuntime.snapshot().wave);
        assert.equal(afterSpeed.seed, beforeSpeed.seed);
        assert.ok(afterSpeed.rotationTime >= beforeSpeed.rotationTime);
        assert.ok(afterSpeed.time >= beforeSpeed.time);
        assert.deepEqual(afterSpeed.rotation, beforeSpeed.rotation);
        const other = await context.newPage();
        await other.goto(base);
        await other.waitForFunction(() => window.copylcBubbleRuntime?.preferences.theme === 'waves');
        const first = await page.evaluate(() => window.copylcBubbleRuntime.snapshot());
        await other.waitForFunction((seed) => window.copylcBubbleRuntime.snapshot().wave.seed === seed, first.wave.seed);
        await other.setViewportSize({ width: 320, height: 900 });
        await other.waitForTimeout(150);
        assert.equal(await other.locator('.copylc-bubble-canvas').count(), 1);
        assert.equal(await other.locator('.copylc-bubble').count(), 0);
        const painted = await other.locator('canvas').evaluate((canvas) => {
            const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            return { pixels: canvas.width * canvas.height, painted: data.some((value, index) => index % 4 === 3 && value > 0) };
        });
        assert.equal(painted.painted, true);
        assert.ok(painted.pixels <= 921600);
        await other.emulateMedia({ reducedMotion: 'reduce' });
        await other.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const paused = await other.evaluate(() => window.copylcBubbleRuntime.snapshot().wave);
        await other.waitForTimeout(750);
        assert.deepEqual(await other.evaluate(() => window.copylcBubbleRuntime.snapshot().wave), paused);
        await other.emulateMedia({ reducedMotion: 'no-preference' });
        await other.waitForTimeout(150);
        assert.ok((await other.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.time)) > paused.time);
        await other.close();
        const saved = await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            return JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session'));
        });
        await page.goto(`${base}/waves-next`);
        assert.equal(await page.evaluate(() => window.copylcBubbleRuntime.snapshot().wave.seed), saved.wave.seed);
        await page.getByRole('radio', { name: 'copylc.bubbles', exact: true }).check();
        assert.equal(await page.locator('[data-copylc-bubble-range="size"]').isVisible(), true);
        await page.waitForFunction(() => document.querySelector('.copylc-bubble'));
    } finally { await context.close(); }
});

async function verifyReducedMotionNotification(theme) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
        await context.addInitScript((selected) => {
            localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({ enabled: true, theme: selected,
                colors: [], size: 1, speed: 10, density: 10 }));
            const query = window.matchMedia.bind(window);
            window.matchMedia = (media) => {
                const list = query(media);
                if (media === '(prefers-reduced-motion: reduce)') {
                    const add = list.addEventListener.bind(list);
                    list.addEventListener = (type, listener, options) => add(type, (event) => {
                        if (!event.matches) listener.call(list, event);
                    }, options);
                }
                return list;
            };
            window.waveTestPaints = 0;
            const clear = CanvasRenderingContext2D.prototype.clearRect;
            CanvasRenderingContext2D.prototype.clearRect = function (...args) {
                window.waveTestPaints++;
                return clear.apply(this, args);
            };
        }, theme);
        const page = await context.newPage();
        await page.goto(base);
        await page.waitForTimeout(100);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForTimeout(100);
        const paused = await page.evaluate(() => ({ snapshot: window.copylcBubbleRuntime.snapshot(), paints: window.waveTestPaints }));
        await page.waitForTimeout(250);
        assert.deepEqual(await page.evaluate(() => window.copylcBubbleRuntime.snapshot()), paused.snapshot);
        assert.equal(await page.evaluate(() => window.waveTestPaints), paused.paints);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.waitForTimeout(150);
        assert.ok(await page.evaluate((previous) => {
            const current = window.copylcBubbleRuntime.snapshot();
            return current.wave ? current.wave.time > previous.wave.time : current.circles.some((circle) => {
                const prior = previous.circles.find((item) => item.id === circle.id);
                return !prior || circle.time > prior.time;
            });
        }, paused.snapshot));
    } finally { await context.close(); }
}

for (const theme of ['bubbles', 'waves']) {
    test(`${theme} clocks and painting stop when a reduced-motion notification is skipped`, () => verifyReducedMotionNotification(theme));
}

test('placement weights follow live position, radius and opacity without blocking crowded regions', () => {
    const circle = (overrides = {}) => ({ diameter: 10, expansion: 1, duration: 10000, delay: 0, time: 0, fade: 0.2, opacity: 1,
        path: [{ x: 0, y: 0, offset: 0 }, { x: 100, y: 0, offset: 1 }], ...overrides });
    const center = { x: 50, y: 50 };
    const fixed = circle({ diameter: 50, path: [{ ...center, offset: 0 }, { ...center, offset: 1 }] });
    const placement = createBubblePlacement([fixed], 100, 100);
    assert.ok(placement.cost(center, 5) > placement.cost({ x: 80, y: 50 }, 5));
    assert.ok(createBubblePlacement([{ ...fixed, opacity: 0.1 }], 100, 100).cost(center, 5) < placement.cost(center, 5));
    assert.ok(createBubblePlacement([{ ...fixed, diameter: 90 }], 100, 100).cost({ x: 80, y: 50 }, 5)
        > placement.cost({ x: 80, y: 50 }, 5));
    assert.ok(placement.cost({ x: 90, y: 50 }, 30) > placement.cost({ x: 90, y: 50 }, 5));
    assert.ok(createBubblePlacement([{ ...fixed, time: 9800 }], 100, 100).cost(center, 5) < placement.cost(center, 5));
    assert.equal(createBubblePlacement([{ ...fixed, time: 10000 }], 100, 100).cost(center, 5), 0);
    assert.equal(createBubblePlacement([{ ...fixed, time: 9800 }], 100, 100, true).cost(center, 5), placement.cost(center, 5));
    const moved = createBubblePlacement([circle({ time: 6000 })], 100, 100);
    assert.ok(moved.cost({ x: 60, y: 0 }, 5) > moved.cost({ x: 0, y: 0 }, 5));
    let seed = 1;
    const random = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    let crowded = 0;
    for (let index = 0; index < 2000; index++) {
        const point = placement.choose({ x: 0, y: 0 }, { x: 100, y: 100 }, 5, false, random);
        assert.ok(point.x >= 0 && point.x <= 100 && point.y >= 0 && point.y <= 100);
        if (Math.hypot(point.x - 50, point.y - 50) < 25) crowded++;
    }
    assert.ok(crowded < 200, String(crowded));
    const full = createBubblePlacement(Array.from({ length: 100 }, () => ({ ...fixed, diameter: 1000 })), 100, 100);
    const chosen = full.choose({ x: 0, y: 50 }, { x: 100, y: 100 }, 500, true, random);
    assert.ok(chosen.x >= 0 && chosen.x <= 100 && chosen.y >= 50 && chosen.y <= 100);
    const emptyViewport = createBubblePlacement([], 0, 0);
    assert.deepEqual(emptyViewport.choose({ x: 0, y: 0 }, { x: 0, y: 0 }, 0, false, random), { x: 0, y: 0 });
});

test('new circles remain visible beyond initial lifetimes without visibility changes', { timeout: 80000 }, async () => {
    for (const theme of ['bubbles', 'ripples']) {
        const page = await open();
        try {
            await page.evaluate((selected) => window.copylcBubbleRuntime.update({ ...window.copylcBubbleRuntime.preferences,
                theme: selected, size: 0.25, density: 10 }), theme);
            for (const wait of [6500, 25000]) {
                await page.waitForTimeout(wait);
                const result = await page.evaluate(readBubbleVisibility);
                assert.ok(result.length > 0, theme);
                assert.ok(result.every((circle) => Math.abs(circle.actual - circle.expected) < 2 / 255), JSON.stringify({ theme, result }));
            }
        } finally { await page.context().close(); }
    }
});

test('backgrounds keep generating after repeated complete lifetimes and visibility handoffs', { timeout: 160000 }, async () => {
    for (const theme of ['bubbles', 'ripples']) {
        const page = await open();
        const context = page.context();
        const other = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        other.on('pageerror', (error) => errors.push(error.message));
        try {
            await page.evaluate((selected) => {
                const preferences = { ...window.copylcBubbleRuntime.preferences, theme: selected, size: 0.25, density: 10 };
                localStorage.setItem('copylc-ui/bubble-background', JSON.stringify(preferences));
                window.copylcBubbleRuntime.update(preferences);
            }, theme);
            await other.goto(base);
            const samples = [];
            for (let cycle = 0; cycle < 5; cycle++) {
                const visible = cycle % 2 ? other : page;
                const hidden = cycle % 2 ? page : other;
                await visible.bringToFront();
                await visible.evaluate(() => {
                    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
                    document.dispatchEvent(new Event('visibilitychange'));
                });
                await hidden.evaluate(() => {
                    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
                    document.dispatchEvent(new Event('visibilitychange'));
                });
                const previous = await visible.locator('.copylc-bubble')
                    .evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId));
                await visible.waitForTimeout(10000);
                const current = await visible.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => ({
                    id: circle.dataset.copylcBubbleId,
                    state: circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform)?.playState,
                })));
                samples.push({ cycle, previous, current });
                assert.ok(current.some((circle) => !previous.includes(circle.id)), JSON.stringify({ theme, samples, errors }));
                assert.ok(current.every((circle) => circle.state === 'running'), JSON.stringify({ theme, samples, errors }));
            }
            assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('preferences support keyboard controls, palette editing, reload, cross-tab sync and default recovery', async () => {
    const page = await open();
    try {
        const toggle = page.locator('[data-copylc-bubble-enabled]');
        assert.equal(await page.locator('#copylc-bubble-title').textContent(), 'copylc.dynamicBackground');
        assert.equal(await page.getByRole('radio').count(), 3);
        assert.equal(await page.getByRole('radio').first().isChecked(), true);
        await page.getByRole('radio').first().focus();
        await page.keyboard.press('Space');
        assert.equal(await page.getByRole('radio').first().isChecked(), true);
        await toggle.focus();
        await page.keyboard.press('Space');
        await page.waitForFunction(() => !document.querySelector('.copylc-bubble-background'));
        assert.equal(await page.locator('[data-copylc-bubble-controls]').evaluate((element) => element.disabled), true);
        assert.equal(await page.locator('[data-copylc-bubble-range="speed"]').isDisabled(), true);
        await page.reload();
        assert.equal(await toggle.isChecked(), false);
        await toggle.check();
        await page.locator('.copylc-bubble-settings__palette > summary').focus();
        await page.keyboard.press('Enter');
        await page.locator('[data-copylc-bubble-add]').click();
        await page.locator('[data-copylc-bubble-color]').fill('#123456');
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
        assert.equal(await density.getAttribute('aria-valuetext'), '0.21×');
        const size = page.locator('[data-copylc-bubble-range="size"]');
        await size.focus();
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowRight');
        assert.equal(await size.inputValue(), '26');
        assert.equal(await size.getAttribute('step'), '1');
        assert.equal(await size.getAttribute('aria-valuetext'), '26%');
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).size === 0.26
            && JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).speed === 0.21
            && JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).density === 0.21);
        await page.keyboard.press('End');
        assert.equal(await size.inputValue(), '200');
        assert.equal(await size.getAttribute('aria-valuetext'), '200%');
        await page.waitForFunction(() => JSON.parse(localStorage.getItem('copylc-ui/bubble-background')).size === 2);
        const second = await page.context().newPage();
        await second.goto(base);
        await page.locator('[data-copylc-bubble-reset]').click();
        await second.waitForFunction(() => document.querySelector('[data-copylc-bubble-range="size"]').value === '100');
        await second.close();
        await page.locator('[data-copylc-bubble-follow]').uncheck();
        await page.locator('[data-copylc-bubble-color]').fill('#654321');
        await page.reload();
        await page.locator('.copylc-bubble-settings__palette > summary').click();
        assert.equal(await page.locator('[data-copylc-bubble-color]').inputValue(), '#654321');
        await page.locator('[data-copylc-bubble-remove]').click();
        assert.equal(await page.locator('[data-copylc-bubble-follow]').isChecked(), true);
        const normalized = await page.evaluate(() => window.BubbleTest.normalizeBubblePreferences({
            enabled: 'false', colors: ['invalid', '#123456'], minDiameter: 20, maxDiameter: -1, speed: NaN,
        }));
        assert.deepEqual(normalized, { enabled: true, theme: 'bubbles', colors: ['#123456'], size: 0.25, speed: 1, density: 1 });
    } finally { await page.context().close(); }
});

test('reduced motion, hidden pages, replacement and pagehide release every background animation', async () => {
    const page = await open();
    try {
        const cycles = await page.evaluate(async () => {
            const layer = document.querySelector('.copylc-bubble-background');
            const count = layer.querySelectorAll('.copylc-bubble').length;
            const previous = layer.querySelector('.copylc-bubble');
            previous.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform).finish();
            await new Promise(requestAnimationFrame);
            if (layer.querySelectorAll('.copylc-bubble').length !== count - 1
                || previous.isConnected || previous.getAnimations().length) return false;
            const animations = layer.getAnimations({ subtree: true }).length;
            return animations >= count - 1 && animations <= (count - 1) * 2;
        });
        assert.equal(cycles, true);
        await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        assert.equal(await page.locator('.copylc-bubble-background').evaluate((layer) => (
            layer.getAnimations({ subtree: true }).every((animation) => animation.playState === 'paused')
        )), true);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() => document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length === 0);
        assert.ok(await page.locator('.copylc-bubble').count());
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.waitForFunction(() => document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length > 0);
        const cleared = await page.evaluate(async () => {
            const layer = document.querySelector('.copylc-bubble-background');
            const animations = layer.getAnimations({ subtree: true });
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            window.dispatchEvent(new Event('resize'));
            await new Promise(requestAnimationFrame);
            return !layer.isConnected && !layer.childElementCount && animations.every((animation) => animation.playState === 'idle');
        });
        assert.equal(cleared, true);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
        assert.ok(await page.locator('.copylc-bubble').count());
    } finally { await page.context().close(); }
});

test('theme colors update without rebuilding circles and blocked storage keeps settings usable', async () => {
    const page = await open();
    try {
        const colors = await page.evaluate(() => {
            const circle = document.querySelector('.copylc-bubble');
            const light = getComputedStyle(circle).getPropertyValue('--copylc-bubble-color');
            document.documentElement.classList.replace('theme--light', 'theme--dark');
            return { light, dark: getComputedStyle(circle).getPropertyValue('--copylc-bubble-color'), same: circle.isConnected };
        });
        assert.notEqual(colors.light, colors.dark);
        assert.equal(colors.same, true);
        await page.addInitScript(() => {
            Storage.prototype.getItem = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
            Storage.prototype.setItem = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
        });
        await page.reload();
        await page.locator('[data-copylc-bubble-enabled]').uncheck();
        await page.waitForFunction(() => document.querySelector('[data-copylc-bubble-status]').textContent === 'copylc.unsaved');
        assert.equal(await page.locator('.copylc-bubble').count(), 0);
    } finally { await page.context().close(); }
});

test('keyboard focus scrolls preference controls above a tall fixed bottom navigation', async () => {
    const page = await open({ viewport: { width: 195, height: 450 } });
    try {
        await page.evaluate(() => {
            document.documentElement.dataset.copylcNavEdge = 'bottom';
            document.documentElement.style.setProperty('--copylc-nav-height', '210px');
            document.body.style.paddingBottom = '230px';
            const navigation = document.createElement('nav');
            navigation.style.cssText = 'position:fixed;bottom:0;left:0;width:100%;height:210px;z-index:10';
            document.body.appendChild(navigation);
        });
        await page.locator('.copylc-bubble-settings__palette > summary').focus();
        await page.keyboard.press('Enter');
        for (const selector of ['[data-copylc-bubble-enabled]', '.copylc-bubble-settings__palette > summary',
            '[data-copylc-bubble-follow]', '[data-copylc-bubble-add]', '[data-copylc-bubble-range="speed"]',
            '[data-copylc-bubble-reset]']) {
            const control = page.locator(selector);
            await control.focus();
            assert.equal(await control.evaluate((element) => {
                const bounds = element.getBoundingClientRect();
                return document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2) === element;
            }), true, selector);
        }
    } finally { await page.context().close(); }
});

test('crowded large backgrounds retain every circle through replacement and resizing', async () => {
    const page = await open();
    try {
        await page.evaluate(() => window.copylcBubbleRuntime.update({ ...window.copylcBubbleRuntime.preferences, size: 2, density: 10 }));
        const crowdedSnapshot = await page.evaluate(() => {
            const snapshot = window.copylcBubbleRuntime.snapshot();
            const circle = snapshot.circles[0];
            snapshot.circles = Array.from({ length: 40 }, (_, index) => ({ ...circle,
                id: `overlapping-${index}`, diameter: Math.min(snapshot.width, snapshot.height), sway: undefined }));
            return snapshot;
        });
        await page.addInitScript((snapshot) => {
            sessionStorage.setItem('copylc-ui/bubble-session', JSON.stringify(snapshot));
            localStorage.setItem('copylc-ui/bubble-background', JSON.stringify(snapshot.preferences));
            localStorage.removeItem('copylc-ui/bubble-sync');
        }, crowdedSnapshot);
        await page.reload();
        assert.equal(await page.locator('.copylc-bubble').count(), 40);
        for (const width of [1440, 768, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            for (let cycle = 0; cycle < 12; cycle++) {
                await assertTimeline(page);
                await page.evaluate(async () => {
                    for (const circle of document.querySelectorAll('.copylc-bubble')) {
                        circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform).finish();
                    }
                    await new Promise(requestAnimationFrame);
                });
            }
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() => document.querySelector('.copylc-bubble-background').getAnimations({ subtree: true }).length === 0);
        await assertTimeline(page);
    } finally { await page.context().close(); }
});

test('navigation, reload and history inherit bubble identities, trajectories, colors and animation phase', async () => {
    const page = await open();
    try {
        const original = await page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pagehide'));
            return JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session'));
        });
        for (const path of ['/second', '/third']) {
            await page.goto(`${base}${path}`);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            const restored = await page.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => ({
                id: circle.dataset.copylcBubbleId,
                time: circle.getAnimations()[0].currentTime,
                frames: circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform).effect.getKeyframes(),
            })));
            assert.deepEqual(restored.map((circle) => circle.id), original.circles.map((circle) => circle.id));
            for (const [index, circle] of restored.entries()) {
                assert.ok(circle.time >= original.circles[index].time, JSON.stringify({ restored: circle, saved: original.circles[index] }));
                assert.ok(circle.time - original.circles[index].time < 3000);
                assert.equal(circle.frames.length, original.circles[index].path.length);
            }
            await assertTimeline(page);
        }
        await page.reload();
        assert.deepEqual(await page.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId)),
            original.circles.map((circle) => circle.id));
        await page.goBack();
        await page.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        assert.deepEqual(await page.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId)),
            original.circles.map((circle) => circle.id));
        await page.evaluate(() => {
            sessionStorage.setItem('copylc-ui/bubble-session', '{broken');
            window.dispatchEvent(new StorageEvent('storage', { key: 'copylc-ui/bubble-background' }));
        });
        const rejected = await page.evaluate(() => window.BubbleTest.readBubbleSnapshot(window.BubbleTest.readBubblePreferences()));
        assert.equal(rejected, null);
    } finally { await page.context().close(); }
});

test('the inherited background restores before the main UI bundle loads without duplicate circles', async () => {
    const page = await open();
    let release;
    try {
        const ids = await page.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId));
        const gate = new Promise((done) => { release = done; });
        await page.route('**/bubbles.js', async (route) => {
            await gate;
            await route.continue();
        });
        await page.goto(`${base}/slow-ui`, { waitUntil: 'commit' });
        await page.locator('.copylc-bubble').first().waitFor({ state: 'attached' });
        assert.equal(await page.evaluate(() => window.BubbleTest), undefined);
        assert.deepEqual(await page.locator('.copylc-bubble').evaluateAll((circles) => circles.map((circle) => circle.dataset.copylcBubbleId)), ids);
        release();
        await page.waitForFunction(() => window.BubbleTest);
        assert.equal(await page.locator('.copylc-bubble-background').count(), 1);
        assert.equal(await page.locator('.copylc-bubble').count(), ids.length);
    } finally { release?.(); await page.context().close(); }
});
