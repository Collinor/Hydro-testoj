import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base && process.env.COPYLC_TEST_USERNAME && process.env.COPYLC_TEST_PASSWORD,
    'Provide the deployed origin and an authorized test account through environment variables.');
const artifacts = resolve(root, '.cache/copylc-editor-display-live');
mkdirSync(artifacts, { recursive: true });

async function capture(page, name) {
    const protocol = await page.context().newCDPSession(page);
    const result = await protocol.send('Page.captureScreenshot', { captureBeyondViewport: false });
    writeFileSync(resolve(artifacts, `${name}.png`), Buffer.from(result.data, 'base64'));
    await protocol.detach();
}

async function settle(page) {
    await page.waitForFunction(() => {
        const host = document.querySelector('.ScratchpadMonacoEditor')?.getBoundingClientRect();
        const editor = document.querySelector('#scratchpad .monaco-editor')?.getBoundingClientRect();
        return host && editor && Math.abs(host.width - editor.width) <= 1 && Math.abs(host.height - editor.height) <= 1;
    });
}

test('real editor opacity follows preferences at native zoom, with optional full screen regression',
    { timeout: 900000 }, async () => {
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
            const browserSettings = await context.newPage();
            await browserSettings.goto('edge://settings/appearance');
            const login = await context.newPage();
            await login.goto(new URL('/login', base).href, { waitUntil: 'domcontentloaded' });
            await login.locator('input[name="uname"]:visible').fill(process.env.COPYLC_TEST_USERNAME);
            await login.locator('input[name="password"]:visible').fill(process.env.COPYLC_TEST_PASSWORD);
            await Promise.all([
                login.waitForURL((url) => url.pathname !== '/login', { waitUntil: 'domcontentloaded' }),
                login.locator('input[name="login_submit"]:visible').click(),
            ]);
            await login.close();
            const home = await context.newPage();
            await home.goto(new URL('/', base).href, { waitUntil: 'domcontentloaded' });
            const appearance = await context.newPage();
            await appearance.goto(new URL('/home/settings/preference', base).href, { waitUntil: 'domcontentloaded' });
            await appearance.locator('[data-copylc-component-opacity]').evaluate((element) => {
                element.value = '42';
                element.dispatchEvent(new Event('input', { bubbles: true }));
            });
            const expectedSurfaces = {
                light: 'color-mix(in srgb, #fafcfe 14.5%, transparent)', dark: 'color-mix(in srgb, #262626 14.5%, transparent)',
            };
            const clearSurfaces = {
                light: 'color-mix(in srgb, #fafcfe 0%, transparent)', dark: 'color-mix(in srgb, #262626 0%, transparent)',
            };
            const updatedSurface = (expected) => document.documentElement.style.getPropertyValue('--lc-content-surface')
                === expected[document.documentElement.classList.contains('theme--dark') ? 'dark' : 'light'];
            await home.waitForFunction(updatedSurface, expectedSurfaces);
            for (let toggle = 0; toggle < 2; toggle++) {
                await home.locator('[data-copylc-theme-toggle]').click();
                await home.waitForFunction(updatedSurface, expectedSurfaces);
            }
            assert.equal(await home.locator('.monaco-editor, [data-copylc-component-settings]').count(), 0);
            await appearance.close();
            await home.close();
            for (const zoom of JSON.parse(process.env.COPYLC_EDITOR_ZOOMS || '[1,2]')) {
                assert.equal(await browserSettings.evaluate((value) => new Promise((done) => {
                    window.chrome.settingsPrivate.setDefaultZoom(value, done);
                }), zoom), true);
                for (const theme of JSON.parse(process.env.COPYLC_EDITOR_THEMES || '["light","dark"]')) {
                    for (const [width, height, edge] of JSON.parse(process.env.COPYLC_EDITOR_VIEWPORTS
                        || '[[1440,900,"top"],[768,900,"left"],[390,900,"bottom"],[320,900,"top"],[900,390,"right"]]')) {
                        console.log(`Editor display: ${width}x${height}, ${theme}, ${zoom * 100}%.`);
                        const page = await context.newPage();
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        await page.setViewportSize({ width, height });
                        await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                        await page.addInitScript(({ selected, dock }) => {
                            if (sessionStorage.getItem('copylc-display-initialized')) return;
                            sessionStorage.setItem('copylc-display-initialized', 'true');
                            localStorage.setItem('copylc-ui/theme', selected);
                            localStorage.setItem('copylc-ui/navigation-edge', dock);
                            localStorage.setItem('copylc-ui/editor-theme', selected === 'light' ? 'light' : 'dracula');
                            localStorage.removeItem('copylc-ui/editor-transparent-background');
                            localStorage.removeItem('copylc-ui/component-background-opacity');
                            localStorage.setItem('scratchpad/pretest', 'false');
                            localStorage.setItem('scratchpad/records', 'false');
                        }, { selected: theme, dock: edge });
                        assert.equal((await page.goto(new URL('/p/P1000', base).href,
                            { waitUntil: 'domcontentloaded' })).status(), 200);
                        const open = async () => {
                            await page.locator('[name="problem-sidebar__open-scratchpad"]').click();
                            await page.locator('#scratchpad .monaco-editor').waitFor();
                            await page.waitForFunction(() => document.querySelector('#scratchpad').style.opacity === '1'
                                && !document.querySelector('.copylc-problem-layout').classList.contains('copylc-mode-changing'));
                            await settle(page);
                        };
                        await open();
                        const code = page.locator('#copylc-code-workspace');
                        const editor = await page.locator('#scratchpad .monaco-editor').elementHandle();
                        const fullscreen = page.locator('[data-copylc-editor-fullscreen]');
                        const tabs = page.locator('[data-copylc-editor-settings]');
                        const checkbox = page.locator('.copylc-editor-settings input[name="transparentBackground"]');
                        const apply = page.locator('.copylc-editor-settings__footer button').first();
                        const cancel = page.locator('.copylc-editor-settings__footer button').last();
                        const background = () => page.locator('#scratchpad .monaco-editor')
                            .evaluate((element) => getComputedStyle(element).backgroundColor);
                        const componentBackground = () => code.evaluate((element) => getComputedStyle(element).backgroundColor);
                        await tabs.click();
                        await checkbox.waitFor({ state: 'visible' });
                        assert.equal(await checkbox.isChecked(), false);
                        await checkbox.check();
                        await cancel.click();
                        await page.waitForFunction(() => !document.querySelector('#scratchpad').classList.contains('copylc-code-settings'));
                        assert.notEqual(await background(), 'rgba(0, 0, 0, 0)');
                        await tabs.click();
                        assert.equal(await checkbox.isChecked(), false);
                        await checkbox.check();
                        await page.waitForFunction(() => !document.querySelector('.copylc-editor-settings__footer button').disabled);
                        await apply.click();
                        await page.waitForFunction(() => document.querySelector('#copylc-code-workspace')
                            .classList.contains('copylc-editor-transparent'));
                        await page.locator('.copylc-editor-settings').waitFor({ state: 'hidden' });
                        await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                            .backgroundColor === 'rgba(0, 0, 0, 0)');
                        const preferences = await context.newPage();
                        await preferences.setViewportSize({ width, height });
                        assert.equal((await preferences.goto(new URL('/home/settings/preference', base).href,
                            { waitUntil: 'domcontentloaded' })).status(), 200);
                        const opacity = preferences.locator('[data-copylc-component-opacity]');
                        await opacity.waitFor();
                        assert.equal(await opacity.inputValue(), '70');
                        await opacity.focus();
                        assert.notEqual(await opacity.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
                        await preferences.keyboard.press('ArrowLeft');
                        await preferences.waitForFunction(() => localStorage.getItem('copylc-ui/component-background-opacity') === '0.69');
                        const setOpacity = async (value) => {
                            await opacity.evaluate((element, next) => {
                                element.value = String(next);
                                element.dispatchEvent(new Event('input', { bubbles: true }));
                            }, value);
                            await preferences.waitForFunction((expected) =>
                                document.querySelector('[data-copylc-component-opacity-output]').textContent === `${expected}%`, value);
                            await page.waitForFunction((expected) => localStorage.getItem('copylc-ui/component-background-opacity')
                                === String(expected / 100), value);
                            const surface = await preferences.locator('[data-copylc-component-settings]')
                                .evaluate((element) => getComputedStyle(element).backgroundColor);
                            await page.waitForFunction((expected) => getComputedStyle(document.querySelector('#copylc-code-workspace'))
                                .backgroundColor === expected, surface);
                            assert.equal(await componentBackground(), surface);
                            assert.equal(await background(), 'rgba(0, 0, 0, 0)');
                        };
                        for (const value of [0, 10, 20, 100, 42]) await setOpacity(value);
                        await opacity.focus();
                        const preferenceLayout = await opacity.evaluate((element) => ({
                            width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
                            box: element.getBoundingClientRect().toJSON(), zoom: getComputedStyle(document.documentElement).zoom,
                        }));
                        assert.equal(preferenceLayout.zoom, '1');
                        assert.ok(preferenceLayout.scrollWidth <= preferenceLayout.width);
                        assert.ok(preferenceLayout.box.left >= 0 && preferenceLayout.box.right <= preferenceLayout.width);
                        await capture(preferences, `preferences-${width}-${height}-${theme}-${zoom}`);
                        await page.evaluate(() => window.editor.focus());
                        await page.waitForFunction(() => window.editor.hasTextFocus());
                        const beforeTyping = await page.evaluate(() => window.editor.getValue());
                        await page.keyboard.type(' ');
                        await page.waitForFunction((value) => window.editor.getValue() !== value, beforeTyping);
                        assert.equal(await background(), 'rgba(0, 0, 0, 0)');
                        await page.evaluate(async () => {
                            const canvas = document.createElement('canvas');
                            canvas.width = canvas.height = 128;
                            const drawing = canvas.getContext('2d');
                            drawing.fillStyle = '#80c0ff';
                            drawing.fillRect(0, 0, 64, 128);
                            drawing.fillStyle = '#ffc080';
                            drawing.fillRect(64, 0, 64, 128);
                            const blob = await new Promise((done) => canvas.toBlob(done));
                            await window.copylcImageBackground.select(new File([blob], 'editor-display.png', { type: 'image/png' }));
                            window.editor.setValue(Array.from({ length: 160 }, (_, index) => `print(${index} + 1)`).join('\n'));
                            window.editor.setPosition({ lineNumber: 1, column: 1 });
                            window.editor.setScrollTop(0);
                        });
                        await page.waitForFunction(() => {
                            const canvas = document.querySelector('.minimap canvas');
                            if (!canvas?.width || !canvas.height) return false;
                            const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                            return pixels.some((value, index) => index % 4 === 3 && value === 0)
                                && pixels.some((value, index) => index % 4 === 3 && value > 0);
                        });
                        const backgrounds = await page.evaluate(() => {
                            const host = document.querySelector('#scratchpad .monaco-editor');
                            const values = [];
                            for (let node = host; node && node !== document.body; node = node.parentElement) {
                                values.push({ selector: node.id || node.className, color: getComputedStyle(node).backgroundColor });
                            }
                            return values;
                        });
                        assert.equal(backgrounds.find((item) => String(item.selector).includes('monaco-editor'))?.color,
                            'rgba(0, 0, 0, 0)', JSON.stringify(backgrounds));
                        assert.equal(backgrounds.find((item) => String(item.selector).includes('copylc-code-pane'))?.color,
                            'rgba(0, 0, 0, 0)', JSON.stringify(backgrounds));
                        assert.equal(backgrounds.filter((item) => item.color !== 'rgba(0, 0, 0, 0)').length, 1,
                            JSON.stringify(backgrounds));
                        assert.notEqual(await page.locator('[data-copylc-editor-actions]')
                            .evaluate((element) => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
                        if (process.env.COPYLC_EDITOR_OPACITY_ONLY === 'true') {
                            await page.reload({ waitUntil: 'domcontentloaded' });
                            await open();
                            await page.waitForFunction(() => document.querySelector('#copylc-code-workspace')
                                .classList.contains('copylc-editor-transparent'));
                            await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                                .backgroundColor === 'rgba(0, 0, 0, 0)');
                            const expectedSurface = await preferences.locator('[data-copylc-component-settings]')
                                .evaluate((element) => getComputedStyle(element).backgroundColor);
                            assert.equal(await componentBackground(), expectedSurface);
                            await tabs.click();
                            await checkbox.waitFor({ state: 'visible' });
                            assert.equal(await checkbox.isChecked(), true);
                            await checkbox.uncheck();
                            await page.waitForFunction(() => !document.querySelector('.copylc-editor-settings__footer button').disabled);
                            await apply.click();
                            await page.locator('.copylc-editor-settings').waitFor({ state: 'hidden' });
                            await page.waitForFunction(() => !document.querySelector('#copylc-code-workspace')
                                .classList.contains('copylc-editor-transparent'));
                            await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                                .backgroundColor !== 'rgba(0, 0, 0, 0)');
                            const opaqueBackground = await background();
                            await opacity.evaluate((element) => {
                                element.value = '10';
                                element.dispatchEvent(new Event('input', { bubbles: true }));
                            });
                            await page.waitForFunction((expected) => getComputedStyle(document.documentElement)
                                .getPropertyValue('--lc-content-surface').trim() === expected,
                            clearSurfaces[theme]);
                            assert.equal(await background(), opaqueBackground);
                            await preferences.close();
                            assert.deepEqual(errors, []);
                            results.push({ path: '/p/P1000', width, height, edge, theme, zoom, signedIn: true,
                                scope: 'component opacity', backgrounds, preferenceLayout, errors });
                            await page.close();
                            continue;
                        }
                        const divider = page.locator('.copylc-pane-divider');
                        await divider.focus();
                        await page.keyboard.press('Enter');
                        const vertical = await page.evaluate(() => matchMedia('(max-aspect-ratio: 2/3)').matches);
                        await page.keyboard.press(vertical ? 'ArrowDown' : 'ArrowRight');
                        await code.locator('[data-copylc-pane-drag]').click();
                        await code.evaluate(async (element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
                        const ratio = await divider.getAttribute('aria-valuenow');
                        const value = await page.evaluate(() => window.editor.getValue());
                        await fullscreen.focus();
                        const original = await code.boundingBox();
                        await page.keyboard.press('Enter');
                        await settle(page);
                        assert.equal(await code.getAttribute('aria-modal'), 'true');
                        await page.waitForFunction(() => getComputedStyle(document.querySelector('.copylc-header')).visibility === 'hidden');
                        assert.equal(await page.locator('.copylc-header').isVisible(), false);
                        const full = await code.evaluate((element) => ({ box: element.getBoundingClientRect().toJSON(),
                            width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
                            cssZoom: getComputedStyle(document.documentElement).zoom, inset: Number.parseFloat(
                                getComputedStyle(document.querySelector('.main')).getPropertyValue('--copylc-workspace-inset')) }));
                        assert.equal(full.cssZoom, '1');
                        assert.ok(Math.abs(full.width - width / zoom) <= 1);
                        assert.ok(full.box.left > 0 && full.box.top > 0);
                        assert.ok(Math.abs(full.box.left * 2 + full.box.width - full.width) <= 1);
                        assert.ok(Math.abs(full.box.top * 2 + full.box.height - full.height) <= 1);
                        assert.ok(full.scroll <= full.width);
                        assert.equal(await page.locator('.ScratchpadMonacoEditor > .loader-container').isVisible(), false);
                        const toolbar = page.locator('[data-copylc-editor-actions]');
                        const toolbarSize = await toolbar.evaluate((element) => ({
                            width: element.clientWidth, scrollWidth: element.scrollWidth,
                            overflowX: getComputedStyle(element).overflowX,
                        }));
                        if (toolbarSize.scrollWidth > toolbarSize.width) {
                            assert.match(toolbarSize.overflowX, /auto|scroll/);
                            const lastToolbarButton = toolbar.locator('button:not(:disabled)').last();
                            await lastToolbarButton.focus();
                            await page.waitForFunction((element) => {
                                const box = element.getBoundingClientRect();
                                const viewport = element.closest('[data-copylc-editor-actions]').getBoundingClientRect();
                                return box.left >= viewport.left - 1 && box.right <= viewport.right + 1;
                            }, await lastToolbarButton.elementHandle());
                        }
                        const inputProxy = await page.locator('.monaco-editor :is(textarea.inputarea, .native-edit-context)').evaluate((element) => {
                            const style = getComputedStyle(element);
                            return { background: style.backgroundColor, border: style.borderWidth };
                        });
                        assert.deepEqual(inputProxy, { background: 'rgba(0, 0, 0, 0)', border: '0px' });
                        for (const proxy of await page.locator('.monaco-editor textarea:is(.inputarea, .ime-text-area)').all()) {
                            assert.equal(await proxy.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)');
                        }
                        for (const button of await code.locator(':scope > header button:not(:disabled)').all()) {
                            await button.focus();
                            assert.equal(await button.evaluate((element) => {
                                const box = element.getBoundingClientRect();
                                return getComputedStyle(element).outlineStyle !== 'none' && element.contains(
                                    document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
                            }), true);
                        }
                        await capture(page, `fullscreen-${width}-${height}-${theme}-${zoom}`);
                        await tabs.click();
                        await checkbox.waitFor({ state: 'visible' });
                        assert.equal(await checkbox.isChecked(), true);
                        await cancel.focus();
                        assert.equal(await cancel.evaluate((element) => {
                            const box = element.getBoundingClientRect();
                            return element.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
                        }), true);
                        await capture(page, `settings-fullscreen-${width}-${height}-${theme}-${zoom}`);
                        await cancel.click();
                        await settle(page);
                        await page.keyboard.press('Escape');
                        await settle(page);
                        await page.waitForFunction((expected) => {
                            const actual = document.querySelector('#copylc-code-workspace').getBoundingClientRect();
                            return ['x', 'y', 'width', 'height'].every((key) => Math.abs(actual[key] - expected[key]) <= 1);
                        }, original);
                        assert.deepEqual(await code.boundingBox(), original);
                        assert.equal(await divider.getAttribute('aria-valuenow'), ratio);
                        assert.equal(await code.locator('[data-copylc-pane-drag]').getAttribute('aria-pressed'), 'true');
                        assert.equal(await fullscreen.evaluate((element) => document.activeElement === element), true);
                        assert.equal(await page.evaluate(() => window.editor.getValue()), value);
                        assert.equal(await editor.evaluate((element) => element.isConnected), true);
                        await fullscreen.click();
                        await fullscreen.click();
                        assert.equal(await fullscreen.getAttribute('aria-pressed'), 'false');
                        await page.reload({ waitUntil: 'domcontentloaded' });
                        await open();
                        await page.waitForFunction(() => document.querySelector('#copylc-code-workspace')
                            .classList.contains('copylc-editor-transparent'));
                        await tabs.click();
                        assert.equal(await checkbox.isChecked(), true);
                        assert.equal(await page.locator('.copylc-editor-settings select[name="theme"]').inputValue(),
                            theme === 'light' ? 'light' : 'dracula');
                        await checkbox.uncheck();
                        await page.waitForFunction(() => !document.querySelector('.copylc-editor-settings__footer button').disabled);
                        await apply.click();
                        await page.waitForFunction(() => !document.querySelector('#copylc-code-workspace')
                            .classList.contains('copylc-editor-transparent'));
                        await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                            .backgroundColor !== getComputedStyle(document.querySelector('#copylc-code-workspace')).backgroundColor);
                        assert.notEqual(await background(), await componentBackground());
                        const opaqueBackground = await background();
                        await opacity.evaluate((element) => {
                            element.value = '10';
                            element.dispatchEvent(new Event('input', { bubbles: true }));
                        });
                        await page.waitForFunction((expected) => localStorage.getItem('copylc-ui/component-background-opacity') === '0.1'
                            && getComputedStyle(document.documentElement).getPropertyValue('--lc-content-surface').trim()
                            === expected, clearSurfaces[theme]);
                        assert.equal(await background(), opaqueBackground);
                        await preferences.close();
                        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), theme);
                        await fullscreen.click();
                        await code.locator(':scope > header [name="problem-sidebar__quit-scratchpad"]').click();
                        await page.waitForFunction(() => !document.body.classList.contains('copylc-code-active'));
                        assert.equal(await page.locator('.copylc-fullscreen-obscured').count(), 0);
                        await page.waitForFunction(() => !document.body.classList.contains('copylc-editor-fullscreen')
                            && !document.querySelector('.copylc-header').classList.contains('copylc-fullscreen-obscured')
                            && getComputedStyle(document.querySelector('.copylc-header')).visibility === 'visible');
                        assert.equal(await page.locator('.copylc-header').isVisible(), true);
                        assert.deepEqual(errors, []);
                        results.push({ path: '/p/P1000', width, height, edge, theme, zoom, signedIn: true,
                            original, full, ratio, backgrounds, preferenceLayout, errors });
                        await page.close();
                    }
                }
            }
            writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
            console.log(`Verified ${results.length} real-account editor display combinations.`);
        } finally {
            writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
            await context.clearCookies();
            await context.close();
        }
    });
