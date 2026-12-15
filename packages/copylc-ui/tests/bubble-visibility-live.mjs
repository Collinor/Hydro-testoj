import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { readBubbleVisibility } from './bubble-visibility.mjs';
import { launchBrowser, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-bubble-visibility-live');
mkdirSync(artifacts, { recursive: true });

test('deployed backgrounds keep newly generated circles visible in one uninterrupted tab', { timeout: 240000 }, async () => {
    const browser = await launchBrowser();
    const results = [];
    try {
        for (const theme of ['bubbles', 'ripples']) {
            const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
            try {
                await context.addInitScript((selected) => {
                    localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({
                        enabled: true, theme: selected, colors: [], size: 2, speed: 2, density: 10,
                    }));
                    window.backgroundVisibilityChanges = 0;
                    document.addEventListener('visibilitychange', () => window.backgroundVisibilityChanges++);
                    window.backgroundBirths = [];
                    window.backgroundRemovals = [];
                    new MutationObserver((records) => {
                        for (const record of records) {
                            for (const node of record.addedNodes) {
                                if (node.nodeType === 1 && node.matches('.copylc-bubble')) window.backgroundBirths.push(performance.now());
                            }
                            for (const node of record.removedNodes) {
                                if (node.nodeType === 1 && node.matches('.copylc-bubble')) window.backgroundRemovals.push(performance.now());
                            }
                        }
                    }).observe(document, { childList: true, subtree: true });
                }, theme);
                const page = await context.newPage();
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                assert.equal((await page.goto(base)).status(), 200);
                await page.waitForFunction(() => window.copylcBubbleRuntime);
                const samples = [];
                for (let index = 0; index < 30; index++) {
                    await page.waitForTimeout(2000);
                    const circles = await page.evaluate(readBubbleVisibility);
                    const state = await page.evaluate(() => ({ hidden: document.hidden,
                        changes: window.backgroundVisibilityChanges, active: window.copylcBubbleRuntime.snapshot().circles.length,
                        births: window.backgroundBirths.length, removals: window.backgroundRemovals.length }));
                    assert.equal(state.hidden, false);
                    assert.equal(state.changes, 0);
                    assert.ok(circles.every((circle) => Math.abs(circle.actual - circle.expected) < 2 / 255),
                        JSON.stringify({ theme, index, circles }));
                    samples.push({ seconds: (index + 1) * 2, ...state, circles });
                    if (index > 0) assert.ok(state.births > samples[index - 1].births, JSON.stringify({ theme, samples }));
                }
                for (const start of [10, 20]) {
                    const visible = new Set(samples.slice(start, start + 10).flatMap((sample) => sample.circles.map((circle) => circle.id)));
                    assert.ok(visible.size >= 2, JSON.stringify({ theme, start, samples }));
                }
                assert.deepEqual(errors, []);
                assert.ok(samples.at(-1).removals > 0);
                results.push({ theme, samples, errors });
                await page.screenshot({ path: resolve(artifacts, `${theme}.png`) });
            } finally { await context.close(); }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await browser.close();
    }
});
