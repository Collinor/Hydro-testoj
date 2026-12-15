import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, configuredColor, root, themes } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-content-surfaces-live');
mkdirSync(artifacts, { recursive: true });

test('deployed content cards retain translucent presets across themes, native zoom and navigation edges', async () => {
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
                    [1440, 900, 'top'], [768, 900, 'left'], [390, 900, 'bottom'],
                    [320, 900, 'top'], [900, 390, 'right'],
                ]) {
                    const paths = width === 1440 ? ['/', '/p/P1000', '/p', '/ranking', '/user/1', '/wiki/help']
                        : ['/', '/p/P1000', '/user/1'];
                    for (const path of paths) {
                        const page = await context.newPage();
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        await page.setViewportSize({ width, height });
                        await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                        await page.addInitScript(({ selected, position }) => {
                            localStorage.setItem('copylc-ui/theme', selected);
                            localStorage.setItem('copylc-ui/navigation-edge', position);
                        }, { selected: theme, position: edge });
                        assert.equal((await page.goto(new URL(path, base).href)).status(), 200);
                        await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-phase'));
                        await page.evaluate(() => Promise.all(document.querySelector('#copylc-main').getAnimations({ subtree: true })
                            .map((animation) => animation.finished.catch(() => {}))));
                        const actual = await page.evaluate(() => {
                            const cardSelector = '.section, .copylc-pane, .copylc-aside-note, .copylc-profile__sidebar, '
                                + '.copylc-problem-description, .copylc-discussions';
                            const nestedSelector = '.section, .copylc-pane, .copylc-profile__sidebar, '
                                + '.copylc-problem-description, .copylc-discussions';
                            const cards = [...document.querySelectorAll(`#copylc-main :is(${cardSelector})`)]
                                .filter((node) => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0)
                                .map((node) => ({
                                    classes: node.className, background: getComputedStyle(node).backgroundColor,
                                    nested: node.matches('.section') && !!node.parentElement.closest(nestedSelector),
                                    opacity: getComputedStyle(node).opacity,
                                    filter: getComputedStyle(node).backdropFilter,
                                    radii: ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius',
                                        'borderBottomRightRadius'].map((property) => Number.parseFloat(getComputedStyle(node)[property])),
                                }));
                            const insets = [...document.querySelectorAll('.copylc-feed .section > .section__body, '
                                + '.copylc-feed .section > .section__header, .copylc-discussions, .copylc-profile__sidebar')]
                                .filter((node) => node.getBoundingClientRect().width > 0)
                                .map((node) => {
                                    const frame = node.closest('.section') || node;
                                    const box = frame.getBoundingClientRect();
                                    const children = [...node.children].flatMap((child) => child.matches('.copylc-profile__identity')
                                        ? [child, ...child.children] : [child])
                                        .filter((child) => child.getBoundingClientRect().width > 0);
                                    return {
                                        classes: node.className,
                                        padding: [getComputedStyle(node).paddingLeft, getComputedStyle(node).paddingRight]
                                            .map((value) => Number.parseFloat(value)),
                                        children: children.map((child) => {
                                            const content = child.getBoundingClientRect();
                                            return { left: content.left - box.left, right: box.right - content.right };
                                        }),
                                    };
                                });
                            const features = [...document.querySelectorAll('.copylc-feature')].map((node) => {
                                const index = ['copylc-feature--0', 'copylc-feature--1', 'copylc-feature--2']
                                    .findIndex((name) => node.classList.contains(name));
                                const probe = document.createElement('span');
                                const gradients = ['--copylc-material-gradient-primary', '--copylc-material-gradient-success',
                                    '--copylc-material-gradient-secondary'];
                                probe.style.backgroundImage = `var(${gradients[index]})`;
                                document.body.append(probe);
                                const expectedImage = getComputedStyle(probe).backgroundImage;
                                probe.remove();
                                const style = getComputedStyle(node);
                                return { image: style.backgroundImage, expectedImage, filter: style.backdropFilter };
                            });
                            return {
                                cards, features, insets, width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
                                zoom: getComputedStyle(document.documentElement).zoom, dpr: devicePixelRatio,
                                theme: document.documentElement.dataset.mantineColorScheme,
                                edge: document.documentElement.dataset.copylcNavEdge,
                                header: getComputedStyle(document.querySelector('.copylc-header')).backgroundColor,
                            };
                        });
                        assert.ok(actual.cards.length > 0, path);
                        if (path === '/' || path === '/p') assert.equal(actual.features.length, 4);
                        const material = themes[theme].material;
                        const blur = `blur(${material.blur}px) saturate(${material.saturation})`;
                        for (const feature of actual.features) {
                            assert.match(feature.image, /color\(srgb [^)]* \/ 0\.5\)/);
                            assert.equal(feature.image, feature.expectedImage);
                            assert.ok(feature.filter.startsWith(blur) && feature.filter.includes('#copylc-component-frost-edge'));
                        }
                        const expected = await page.evaluate(() => {
                            const probe = document.createElement('span');
                            probe.style.color = 'var(--lc-content-surface)';
                            document.body.append(probe);
                            const color = getComputedStyle(probe).color;
                            probe.remove();
                            return color;
                        });
                        for (const card of actual.cards) {
                            assert.equal(card.background, card.nested ? 'rgba(0, 0, 0, 0)' : expected,
                                JSON.stringify({ path, card, theme, zoom }));
                            assert.equal(card.opacity, '1');
                            if (card.nested) assert.equal(card.filter, 'none');
                            else assert.ok(card.filter.startsWith(blur) && card.filter.includes('#copylc-component-frost-edge'));
                            assert.ok(card.radii.every((radius) => radius > 0), JSON.stringify({ path, card }));
                        }
                        for (const inset of actual.insets) {
                            assert.ok(inset.padding.every((padding) => padding >= 16), JSON.stringify({ path, inset }));
                            for (const child of inset.children) {
                                assert.ok(child.left >= 15 && child.right >= 15, JSON.stringify({ path, inset, child }));
                            }
                        }
                        assert.equal(actual.header, await configuredColor(page, theme, '--lc-header'));
                        assert.equal(actual.theme, theme);
                        assert.equal(actual.edge, edge);
                        assert.equal(actual.zoom, '1');
                        assert.ok(Math.abs(actual.width - width / zoom) <= 1);
                        assert.ok(actual.scrollWidth <= actual.width, JSON.stringify({ path, width, zoom, actual }));
                        const button = page.locator('.copylc-theme-toggle');
                        await button.focus();
                        assert.notEqual(await button.evaluate((node) => getComputedStyle(node).outlineStyle), 'none');
                        assert.deepEqual(errors, []);
                        if (path === '/' || path === '/p/P1000') {
                            const session = await context.newCDPSession(page);
                            const screenshot = await session.send('Page.captureScreenshot', { captureBeyondViewport: false });
                            writeFileSync(resolve(artifacts, `${path === '/' ? 'home' : 'problem'}-${width}-${theme}-${zoom}.png`),
                                Buffer.from(screenshot.data, 'base64'));
                            await session.detach();
                        }
                        results.push({ path, width, height, theme, zoom, edge, ...actual });
                        await page.close();
                    }
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Verified ${results.length} deployed content-card combinations.`);
    } finally { await context.close(); }
});
