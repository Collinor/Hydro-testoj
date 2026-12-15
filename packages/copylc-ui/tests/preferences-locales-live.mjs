import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { test } from 'node:test';
import { chromium, packageRoot, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base);
const artifacts = resolve(root, '.cache/copylc-preferences-locales-live');
mkdirSync(artifacts, { recursive: true });

test('deployed preferences translate native labels, live feedback and accessible controls in every interface language',
    { timeout: 420000 }, async () => {
        assert.ok(process.env.COPYLC_TEST_USERNAME && process.env.COPYLC_TEST_PASSWORD);
        const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'edge-profile-')), {
            channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
        });
        const results = [];
        let originalLanguage;
        const preferenceUrl = new URL('/home/settings/preference', base).href;
        const switchLanguage = (language) => context.request.get(new URL(`/language/${language}`, base).href,
            { headers: { referer: preferenceUrl } });
        try {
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
            await login.goto(preferenceUrl);
            originalLanguage = await login.locator('html').getAttribute('lang');
            const languages = await login.locator('select[name="viewLang"] option').evaluateAll((options) => options.map((option) => option.value));
            assert.deepEqual([...languages].sort(), ['en', 'ko', 'zh', 'zh_TW'].sort());
            await login.close();
            for (const language of languages) {
                const messages = load(readFileSync(resolve(packageRoot, `locales/${language}.yaml`), 'utf8'));
                assert.equal((await switchLanguage(language)).status(), 200);
                for (const zoom of [1, 2]) {
                    assert.equal(await settings.evaluate((value) => new Promise((done) => {
                        window.chrome.settingsPrivate.setDefaultZoom(value, done);
                    }), zoom), true);
                    const modes = [{ width: 1440, height: 900 }, { width: 768, height: 900 },
                        { width: 390, height: 900 }, { width: 320, height: 900 }, { width: 900, height: 390 }];
                    for (const [index, mode] of modes.entries()) {
                        const theme = index % 2 ? 'dark' : 'light';
                        const page = await context.newPage();
                        await page.setViewportSize(mode);
                        await page.emulateMedia({ reducedMotion: 'reduce' });
                        const errors = [];
                        page.on('pageerror', (error) => errors.push(error.message));
                        await page.addInitScript((selectedTheme) => {
                            localStorage.setItem('copylc-ui/theme', selectedTheme);
                            localStorage.setItem('copylc-ui/navigation-edge', 'top');
                            localStorage.setItem('copylc-ui/bubble-background', JSON.stringify({ enabled: true, theme: 'bubbles',
                                colors: [], size: 1, speed: 1, density: 1 }));
                            localStorage.removeItem('copylc-ui/background-mode');
                        }, theme);
                        assert.equal((await page.goto(preferenceUrl)).status(), 200);
                        assert.equal(await page.locator('html').getAttribute('lang'), language);
                        writeFileSync(resolve(artifacts, `${language}-page.html`), await page.content());
                        await page.waitForFunction(() => window.copylcBubbleRuntime);
                        const panels = page.locator('[data-copylc-component-settings], [data-copylc-bubble-settings], [data-copylc-image-settings]');
                        assert.equal(await panels.count(), 3);
                        const range = page.locator('[data-copylc-component-opacity]');
                        for (const [value, tint, highlight] of [[0, 0, 0.75], [10, 0, 0.75], [50, 0.214, 0.803], [70, 0.5, 0.875], [100, 1, 1]]) {
                            await range.evaluate((element, next) => {
                                element.valueAsNumber = next;
                                element.dispatchEvent(new Event('input', { bubbles: true }));
                            }, value);
                            await page.waitForFunction(({ tintAlpha, choiceAlpha }) => {
                                const alpha = (style) => Number(style.backgroundColor.match(/ \/ ([\d.]+)/)?.[1] ?? 1);
                                const component = getComputedStyle(document.querySelector('[data-copylc-component-settings]'));
                                const navigation = getComputedStyle(document.querySelector('.copylc-navigation-setting'), '::before');
                                const selected = getComputedStyle(document.querySelector('.copylc-background-option input:checked + span'));
                                return Math.abs(alpha(component) - tintAlpha) < 0.0001
                                    && [navigation, selected].every((style) => Math.abs(alpha(style) - choiceAlpha) < 0.0001);
                            }, { tintAlpha: tint, choiceAlpha: highlight }, { timeout: 3000 });
                            if (value === 10) {
                                const navigation = panels.nth(0).locator('.copylc-navigation-setting');
                                const dynamic = navigation.locator('[value="true"]');
                                await dynamic.check();
                                assert.equal(await navigation.evaluate((node) => {
                                    const marker = getComputedStyle(node, '::before');
                                    return new DOMMatrixReadOnly(marker.transform).m41 > 0
                                        && Number(marker.backgroundColor.match(/ \/ ([\d.]+)/)?.[1]) === 0.75;
                                }), true);
                                if (language === 'en' && index < 2 && zoom === 1) {
                                    await navigation.screenshot({ path: resolve(artifacts, `en-${theme}-dynamic-at-10.png`) });
                                    await page.locator('.copylc-background-options').screenshot({
                                        path: resolve(artifacts, `en-${theme}-background-at-10.png`),
                                    });
                                }
                                await navigation.locator('[value="false"]').check();
                            }
                        }
                        await range.evaluate((element) => {
                            element.valueAsNumber = 70;
                            element.dispatchEvent(new Event('input', { bubbles: true }));
                        });
                        for (const [selector, key] of [
                            ['#copylc-component-title', 'copylc.componentAppearance'], ['#copylc-bubble-title', 'copylc.dynamicBackground'],
                            ['#copylc-image-title', 'copylc.imageBackground'], ['#copylc-dynamic-navigation-help', 'copylc.dynamicNavigationHelp'],
                            ['#copylc-navigation-opacity-help', 'copylc.navigationOpacityHelp'],
                            ['#copylc-component-opacity-help', 'copylc.componentBackgroundOpacityHelp'],
                            ['#copylc-image-help', 'copylc.imageDescription'],
                        ]) assert.equal((await page.locator(selector).textContent()).trim(), messages[key]);
                        for (const family of ['setting_markdown', 'setting_highlight']) {
                            assert.equal((await page.locator(`h1#${family}`).textContent()).trim(), messages[family]);
                        }
                        for (const [name, key] of [
                            ['codeLang', 'codeLang'], ['rounded', 'Rounded Corners'], ['skipAnimate', 'Skip Animation'],
                            ['showTimeAgo', 'Enable Time Ago'], ['fontFamily', 'Font Family'], ['codeFontFamily', 'Code Font Family'],
                            ['preferredEditorType', 'Preferred Editor Type'], ['showInvisibleChar', 'Show Invisible Characters'],
                            ['formatCode', 'Auto Format Code'], ['timeZone', 'Timezone'], ['theme', 'Theme'],
                        ]) {
                            const label = await page.locator(`[name="${name}"]`).first()
                                .evaluate((element) => element.closest('.form__item').textContent);
                            assert.ok(label.includes(messages[key]));
                        }
                        for (const [name, value, key] of [['theme', 'light', 'Light'], ['theme', 'dark', 'Dark'],
                            ['preferredEditorType', 'sv', 'Split View'], ['preferredEditorType', 'monaco', 'Monaco Editor']]) {
                            assert.equal((await page.locator(`select[name="${name}"] option[value="${value}"]`).textContent()).trim(),
                                messages[key]);
                        }
                        for (const [value, titleKey, descriptionKey, helpKey] of [
                            ['waves', 'copylc.waves', 'copylc.waveDescription', 'copylc.waveMultiplierHelp'],
                            ['ripples', 'copylc.ripples', 'copylc.rippleDescription', 'copylc.backgroundMultiplierHelp'],
                            ['bubbles', 'copylc.bubbles', 'copylc.bubbleDescription', 'copylc.backgroundMultiplierHelp'],
                        ]) {
                            const option = page.getByRole('radio', { name: messages[titleKey], exact: true });
                            await option.focus();
                            await page.keyboard.press('Space');
                            await page.waitForFunction((selected) => window.copylcBubbleRuntime.preferences.theme === selected, value);
                            assert.notEqual(await option.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
                            assert.equal(await page.locator('[data-copylc-background-description]').textContent(), messages[descriptionKey]);
                            assert.equal(await page.locator('#copylc-bubble-multiplier-help').textContent(), messages[helpKey]);
                        }
                        await page.locator('.copylc-bubble-settings__palette > summary').click();
                        await page.locator('[data-copylc-bubble-add]').focus();
                        await page.keyboard.press('Enter');
                        await page.waitForFunction((text) => document.querySelector('[data-copylc-bubble-status]').textContent === text,
                            messages['copylc.saved']);
                        const color = messages['copylc.bubbleColor'].replace('{0}', '1');
                        assert.equal(await page.getByLabel(color, { exact: true }).count(), 1);
                        assert.equal(await page.locator('[data-copylc-bubble-remove="0"]').getAttribute('aria-label'),
                            messages['copylc.bubbleRemoveColorLabel'].replace('{0}', '1'));
                        if (index === 0 && zoom === 1) {
                            await page.locator('[data-copylc-image-file]').setInputFiles({ name: 'invalid.png',
                                mimeType: 'image/png', buffer: Buffer.from('invalid image') });
                            await page.waitForFunction((text) => document.querySelector('[data-copylc-image-status]').textContent === text,
                                messages['copylc.imageInvalid']);
                        }
                        const text = (await panels.allInnerTexts()).join('\n');
                        assert.doesNotMatch(text, /copylc\.[a-zA-Z]+|setting_markdown|setting_highlight/);
                        if (language === 'en' || language === 'ko') assert.doesNotMatch(text, /\p{Script=Han}/u);
                        assert.deepEqual(await page.evaluate((keys) => Object.fromEntries(keys.map((key) => [key, window.LOCALES[key]])),
                            Object.keys(messages)), messages);
                        for (const control of await panels.locator('input, button, summary').all()) {
                            if (!await control.isVisible() || await control.isDisabled()) continue;
                            await control.focus();
                            assert.equal(await control.evaluate((element) => {
                                const bounds = element.getBoundingClientRect();
                                const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
                                return hit === element || element.contains(hit);
                            }), true);
                        }
                        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
                        await page.locator('[data-copylc-bubble-settings]').scrollIntoViewIfNeeded();
                        const protocol = await context.newCDPSession(page);
                        const screenshot = await protocol.send('Page.captureScreenshot', { captureBeyondViewport: false });
                        writeFileSync(resolve(artifacts, `${language}-${mode.width}-${mode.height}-${zoom}.png`),
                            Buffer.from(screenshot.data, 'base64'));
                        await protocol.detach();
                        assert.deepEqual(errors, []);
                        results.push({ language, zoom, ...mode, theme, signedIn: true, path: '/home/settings/preference', errors });
                        await page.close();
                    }
                }
            }
        } finally {
            if (originalLanguage) assert.equal((await switchLanguage(originalLanguage)).status(), 200);
            writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
            await context.close();
        }
    });
