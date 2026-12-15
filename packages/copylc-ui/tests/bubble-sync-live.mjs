import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { assertBubbleTimeline } from './bubble-geometry.mjs';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-bubble-sync-live');
mkdirSync(artifacts, { recursive: true });

async function snapshot(page) {
    return page.evaluate(() => [...document.querySelectorAll('.copylc-bubble')].map((circle) => {
        const movement = circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform);
        return { id: circle.dataset.copylcBubbleId, time: Number(movement?.currentTime) };
    }));
}

test('deployed background synchronization retains identities and limits across native zoom and multiple tabs', { timeout: 300000 }, async () => {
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
    const results = [];
    try {
        await context.addInitScript(() => {
            window.backgroundMessages = 0;
            const OriginalChannel = window.BroadcastChannel;
            window.BroadcastChannel = class extends OriginalChannel {
                constructor(...args) {
                    super(...args);
                    this.addEventListener('message', (event) => {
                        if (event.data?.snapshot) window.lastBackgroundFrame = event.data;
                    });
                }

                postMessage(value) {
                    window.backgroundMessages++;
                    if (value?.snapshot) window.lastBackgroundFrame = value;
                    super.postMessage(value);
                }
            };
            window.backgroundLongTasks = [];
            new PerformanceObserver((list) => window.backgroundLongTasks.push(...list.getEntries().map((entry) => entry.duration)))
                .observe({ type: 'longtask', buffered: false });
        });
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance', { waitUntil: 'domcontentloaded' });
        const owner = await context.newPage();
        const follower = await context.newPage();
        for (const zoom of [1, 2]) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const theme of ['bubbles', 'ripples']) {
                for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                    { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }]) {
                    await owner.setViewportSize(viewport);
                    await follower.setViewportSize(viewport);
                    await owner.goto(base, { waitUntil: 'domcontentloaded' });
                    await owner.bringToFront();
                    await owner.evaluate((selected) => {
                        localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({ enabled: true, theme: selected,
                            colors: [], size: 1, speed: 1, density: 1 }));
                        window.dispatchEvent(new StorageEvent('storage', { key: 'copylc-ui/bubble-background' }));
                    }, theme);
                    await follower.goto(new URL('/p', base).href, { waitUntil: 'domcontentloaded' });
                    await follower.bringToFront();
                    const initial = await snapshot(owner);
                    assert.ok(initial.length > 0);
                    await follower.waitForFunction((id) => document.querySelector(`[data-copylc-bubble-id="${id}"]`), initial[0].id);
                    await follower.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    const synchronized = await follower.evaluate(() => ({
                        actual: window.copylcBubbleRuntime.snapshot().circles.map((circle) => ({ id: circle.id, time: circle.time })),
                        expected: window.lastBackgroundFrame.snapshot.circles.map((circle) => circle.id),
                    }));
                    const inherited = synchronized.actual;
                    assert.deepEqual(inherited.map((circle) => circle.id), synchronized.expected, JSON.stringify({ theme, viewport, zoom }));
                    const progress = await follower.evaluate(() => {
                        const shared = window.lastBackgroundFrame;
                        const circle = document.querySelector('.copylc-bubble');
                        const record = shared.snapshot.circles.find((item) => item.id === circle.dataset.copylcBubbleId);
                        const movement = circle.getAnimations().find((animation) => animation.effect.getKeyframes()[0].transform);
                        return { actual: Number(movement.currentTime), expected: record.time
                            + (shared.running ? Date.now() - shared.capturedAt : 0) };
                    });
                    assert.ok(Math.abs(progress.actual - progress.expected) < 150, JSON.stringify({ theme, viewport, zoom, progress }));
                    const geometry = await follower.evaluate(() => {
                        document.dispatchEvent(new Event('visibilitychange'));
                        window.dispatchEvent(new PageTransitionEvent('pagehide'));
                        const saved = JSON.parse(sessionStorage.getItem('copylc-ui/bubble-session'));
                        return { saved, width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
                            hidden: document.hidden, scheme: document.documentElement.dataset.mantineColorScheme };
                    });
                    assert.ok(geometry.scrollWidth <= geometry.width);
                    assertBubbleTimeline(geometry.saved.circles);
                    results.push({ theme, viewport, zoom, circles: inherited.length, geometry });
                }
            }
        }
        await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.setDefaultZoom(1, done)));
        await owner.setViewportSize({ width: 1440, height: 900 });
        await owner.goto(base, { waitUntil: 'domcontentloaded' });
        await owner.bringToFront();
        const session = await context.newCDPSession(owner);
        await session.send('Performance.enable');
        for (const theme of ['bubbles', 'ripples']) {
            await owner.evaluate((selected) => {
                localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({ enabled: true, theme: selected,
                    colors: [], size: 2, speed: 10, density: 10 }));
                window.dispatchEvent(new StorageEvent('storage', { key: 'copylc-ui/bubble-background' }));
                window.backgroundMessages = 0;
                window.backgroundLongTasks = [];
            }, theme);
            await follower.setViewportSize({ width: 320, height: 900 });
            await follower.goto(new URL('/p', base).href, { waitUntil: 'domcontentloaded' });
            await owner.bringToFront();
            const start = await session.send('Performance.getMetrics');
            const counts = [];
            for (let index = 0; index < 12; index++) {
                await owner.waitForTimeout(1000);
                counts.push(await owner.locator('.copylc-bubble').count());
            }
            const end = await session.send('Performance.getMetrics');
            const metric = (report, name) => report.metrics.find((entry) => entry.name === name).value;
            results.push({ stress: true, theme, seconds: 12, size: 2, speed: 10, density: 10, counts,
                metrics: Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutCount', 'RecalcStyleCount'].map((name) => (
                    [name, metric(end, name) - metric(start, name)]
                ))), details: await owner.evaluate(() => ({ messages: window.backgroundMessages, longTasks: window.backgroundLongTasks })) });
        }
        await session.detach();
        await owner.close();
        await follower.bringToFront();
        await follower.waitForFunction(async () => (await navigator.locks.query()).held
            .filter((lock) => lock.name === 'copylc-ui/bubble-sync').length === 1);
        results.push({ takeover: true, circles: (await snapshot(follower)).length });
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
    } finally { await context.close(); }
});
