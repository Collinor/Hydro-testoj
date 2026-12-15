import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, configuredColor, editorThemes, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-pretest-live');
mkdirSync(artifacts, { recursive: true });

async function dismissNotifications(page) {
    const notifications = page.locator('.mantine-Notification-root');
    for (let index = 0; index < 5 && await notifications.count(); index++) {
        const notification = notifications.first();
        if (!await notification.isVisible()) return;
        await notification.locator('button').click();
        await notification.waitFor({ state: 'detached' });
    }
}

test('deployed pretest groups preserve inputs and show labelled read-only results at native zoom', async () => {
    const deadline = Date.now() + 180000;
    while (true) {
        try {
            const response = await fetch(new URL('/p/P1000', base), { signal: AbortSignal.timeout(5000) });
            if (response.status === 200) break;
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
        const settings = await context.newPage();
        await settings.goto('edge://settings/appearance');
        for (const zoom of JSON.parse(process.env.COPYLC_PRETEST_ZOOMS || '[1,2]')) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const theme of JSON.parse(process.env.COPYLC_PRETEST_THEMES || '["light","dark"]')) {
                for (const [width, height] of JSON.parse(process.env.COPYLC_PRETEST_VIEWPORTS
                    || '[[1440,900],[768,900],[390,900],[320,900],[900,390]]')) {
                    console.log(`Pretest ${width}x${height}, ${theme}, ${zoom * 100}%`);
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    await page.addInitScript((selected) => {
                        if (sessionStorage.getItem('copylc-settings-test-initialized')) return;
                        sessionStorage.setItem('copylc-settings-test-initialized', 'true');
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.removeItem('copylc-ui/editor-theme');
                        localStorage.setItem('copylc-ui/navigation-edge', 'top');
                        localStorage.setItem('scratchpad/pretest', 'false');
                        localStorage.setItem('scratchpad/records', 'false');
                    }, theme);
                    await page.route(new URL('/p/P1000', base).href, async (route) => {
                        const response = await route.fetch();
                        const html = await response.text();
                        const entry = '<li class="menu__item"><button type="button" class="menu__link"'
                            + ' name="problem-sidebar__open-scratchpad" data-global-hotkey="alt+e">Open Scratchpad</button></li>';
                        const body = html.replace('<ol class="menu">', `<ol class="menu">${entry}`);
                        assert.notEqual(body, html);
                        await route.fulfill({ response, body });
                    });
                    const errors = [];
                    page.on('pageerror', (error) => errors.push(error.message));
                    assert.equal((await page.goto(new URL('/p/P1000', base).href)).status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    assert.equal(await page.evaluate(() => window.LOCALES['copylc.applySettings']), '应用');
                    assert.equal(await page.evaluate(() => window.LOCALES['copylc.pretestOutput']), '实际输出(含标准错误)');
                    const entry = page.locator('[name="problem-sidebar__open-scratchpad"]');
                    await page.waitForFunction(() => document.querySelector('[name="problem-sidebar__open-scratchpad"]')
                        ?.textContent.trim() === `${window.LOCALES['Open Scratchpad']} (Alt+E)`);
                    assert.equal((await entry.textContent()).trim(), '进入在线编程模式 (Alt+E)');
                    await entry.click();
                    await page.locator('#scratchpad .monaco-editor').waitFor();
                    await page.waitForFunction(() => document.querySelector('#scratchpad').style.opacity === '1');
                    assert.deepEqual(await page.locator('.copylc-code-pane').evaluate((node) => {
                        const style = getComputedStyle(node);
                        return [style.borderTopLeftRadius, style.borderTopRightRadius];
                    }), ['0px', '0px']);
                    assert.equal(await page.locator('.problem-content .code-toolbar > .toolbar:visible').count(), 0);
                    await page.evaluate(() => window.editor.setValue('const value = 42;\n\tconsole.log(value);'));
                    const initialConfig = await page.evaluate(() => localStorage.getItem('editor.config'));
                    const initialFont = await page.evaluate(() => window.editor.getOption(window.monaco.editor.EditorOption.fontSize));
                    const otherTheme = theme === 'light' ? 'dark' : 'light';
                    const settingsTab = page.locator('[data-copylc-editor-settings]');
                    await settingsTab.click();
                    const form = page.locator('.copylc-editor-settings');
                    await form.waitFor({ state: 'visible' });
                    const font = form.locator('[name="fontSize"]');
                    const themeSelect = form.locator('[name="theme"]');
                    const preview = form.locator('pre');
                    for (const control of [font, form.locator('[name="tabSize"]'), themeSelect, preview]) {
                        await control.scrollIntoViewIfNeeded();
                        await page.keyboard.press('Tab');
                        await control.focus();
                        await control.click({ trial: true });
                    }
                    assert.equal(await themeSelect.inputValue(), theme);
                    assert.deepEqual(await themeSelect.locator('option').evaluateAll((nodes) => nodes.map((node) => node.value)),
                        ['light', 'dark', ...Object.keys(editorThemes)]);
                    assert.match(await themeSelect.locator('..').textContent(), /编辑器主题/);
                    assert.equal(await page.locator('.ScratchpadMonacoEditor').isVisible(), false);
                    assert.match(await preview.textContent(), /const value = 42/);
                    await font.fill('22');
                    await form.locator('[name="tabSize"]').fill('8');
                    await themeSelect.selectOption(otherTheme);
                    await page.waitForFunction(() => document.querySelector('.copylc-editor-settings pre')?.getAttribute('aria-busy') === 'false');
                    await preview.scrollIntoViewIfNeeded();
                    await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.copylc-editor-settings pre'))
                        .backgroundColor === expected, await configuredColor(page, otherTheme, '--lc-input-background'));
                    assert.equal(await preview.evaluate((node) => getComputedStyle(node).fontSize), '22px');
                    assert.equal(await preview.evaluate((node) => getComputedStyle(node).tabSize), '8');
                    assert.equal(await preview.evaluate((node) => getComputedStyle(node).backgroundColor),
                        await configuredColor(page, otherTheme, '--lc-input-background'), JSON.stringify(await preview.evaluate((node) => ({
                            inline: node.style.cssText, computed: getComputedStyle(node).backgroundColor,
                            busy: node.getAttribute('aria-busy'), theme: node.closest('form').querySelector('[name="theme"]').value,
                            box: node.getBoundingClientRect().toJSON(), scrollTop: node.closest('.copylc-editor-settings__body').scrollTop,
                        }))));
                    const settingGeometry = await form.evaluate((node) => {
                        const body = node.querySelector('.copylc-editor-settings__body');
                        const footer = node.querySelector('.copylc-editor-settings__footer');
                        const before = footer.getBoundingClientRect().toJSON();
                        body.scrollTop = body.scrollHeight;
                        const after = footer.getBoundingClientRect().toJSON();
                        const fields = node.querySelector('.copylc-editor-settings__fields').getBoundingClientRect().toJSON();
                        const previewBounds = node.querySelector('.copylc-editor-settings__preview').getBoundingClientRect().toJSON();
                        return { before, after, fields, previewBounds, horizontalOverflow: document.documentElement.scrollWidth > innerWidth };
                    });
                    assert.deepEqual(settingGeometry.before, settingGeometry.after);
                    assert.equal(settingGeometry.horizontalOverflow, false);
                    const { fields, previewBounds: previewBox } = settingGeometry;
                    assert.ok(fields.right <= previewBox.left + 1 || fields.bottom <= previewBox.top + 1,
                        JSON.stringify(settingGeometry));
                    await form.locator('.copylc-editor-settings__body').evaluate((node) => { node.scrollTop = 0; });
                    await form.locator('.copylc-editor-settings__footer button').first().scrollIntoViewIfNeeded();
                    const settingsProtocol = await context.newCDPSession(page);
                    const settingsCapture = await settingsProtocol.send('Page.captureScreenshot', { format: 'png',
                        fromSurface: true, captureBeyondViewport: false });
                    writeFileSync(resolve(artifacts, `settings-${width}-${height}-${theme}-${zoom}.png`),
                        Buffer.from(settingsCapture.data, 'base64'));
                    await settingsProtocol.detach();
                    assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), theme);
                    assert.equal(await page.evaluate(() => window.editor.getOption(window.monaco.editor.EditorOption.fontSize)), initialFont);
                    assert.equal(await page.evaluate(() => localStorage.getItem('editor.config')), initialConfig);
                    const controls = form.locator('.copylc-editor-settings__footer button');
                    assert.equal(await controls.nth(0).textContent(), '应用');
                    for (const button of [controls.nth(0), controls.nth(1)]) {
                        await button.scrollIntoViewIfNeeded();
                        await page.keyboard.press('Tab');
                        await button.focus();
                        assert.equal(await button.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                        await button.click({ trial: true });
                    }
                    await controls.nth(1).click();
                    await form.waitFor({ state: 'hidden' });
                    assert.equal(await page.evaluate(() => localStorage.getItem('editor.config')), initialConfig);
                    await settingsTab.click();
                    assert.equal(await font.inputValue(), String(initialFont));
                    assert.equal(await themeSelect.inputValue(), theme);
                    await font.fill('22');
                    await form.locator('[name="tabSize"]').fill('8');
                    await themeSelect.selectOption(otherTheme);
                    await controls.nth(0).click();
                    await form.waitFor({ state: 'hidden' });
                    await page.waitForFunction(() => window.editor.getOption(window.monaco.editor.EditorOption.fontSize) === 22);
                    assert.equal(await page.evaluate(() => window.editor.getModel().getOptions().tabSize), 8);
                    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('editor.config')).tabSize), 8,
                        JSON.stringify(await page.evaluate(() => ({ config: localStorage.getItem('editor.config'),
                            store: window.store.getState().ui.settings.config,
                            form: [...document.querySelectorAll('.copylc-editor-settings input')].map((input) => [input.name, input.value]) }))));
                    assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), theme);
                    assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/theme')), theme);
                    assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/editor-theme')), otherTheme);
                    const editorBackground = await configuredColor(page, otherTheme, '--lc-input-background');
                    await page.waitForFunction((expected) => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                        .backgroundColor === expected, editorBackground);
                    await page.locator('[data-copylc-theme-toggle]').click();
                    assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), otherTheme);
                    await page.locator('[data-copylc-theme-toggle]').click();
                    assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), theme);
                    assert.equal(await page.locator('#scratchpad .monaco-editor').evaluate((node) => getComputedStyle(node).backgroundColor),
                        editorBackground);
                    if (width === 1440 && zoom === 1) {
                        await page.reload();
                        await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                        await entry.click();
                        await page.locator('#scratchpad .monaco-editor').waitFor();
                        await page.waitForFunction((expected) => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                            .backgroundColor === expected, editorBackground);
                        assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), theme);
                    }
                    await settingsTab.click();
                    assert.equal(await font.inputValue(), '22');
                    assert.equal(await themeSelect.inputValue(), otherTheme);
                    await themeSelect.selectOption(theme);
                    await font.fill(String(initialFont));
                    await controls.nth(0).click();
                    await page.waitForFunction((expected) => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                        .backgroundColor === expected, await configuredColor(page, theme, '--lc-input-background'));
                    await settingsTab.click();
                    await font.fill('30');
                    await font.press('Escape');
                    await form.waitFor({ state: 'hidden' });
                    assert.equal(await page.evaluate(() => window.editor.getValue()), 'const value = 42;\n\tconsole.log(value);');
                    const cdn = await page.evaluate(() => window.UiContext.cdn_prefix);
                    const themeUrl = (label) => new URL(`${cdn}monaco/themes/${label}.json`, page.url()).href;
                    const response = await fetch(themeUrl(editorThemes.dracula));
                    assert.equal(response.status, 200);
                    const dracula = await response.json();
                    const draculaBackground = await page.evaluate((color) => {
                        const node = document.createElement('span');
                        node.style.color = color;
                        document.body.append(node);
                        const result = getComputedStyle(node).color;
                        node.remove();
                        return result;
                    }, dracula.colors['editor.background']);
                    await settingsTab.click();
                    await themeSelect.selectOption('dracula');
                    await preview.scrollIntoViewIfNeeded();
                    await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.copylc-editor-settings pre'))
                        .backgroundColor === expected, draculaBackground);
                    if (width === 1440 && zoom === 1) {
                        const protocol = await context.newCDPSession(page);
                        const screenshot = await protocol.send('Page.captureScreenshot', { format: 'png',
                            fromSurface: true, captureBeyondViewport: false });
                        writeFileSync(resolve(artifacts, `original-theme-${theme}.png`), Buffer.from(screenshot.data, 'base64'));
                        await protocol.detach();
                    }
                    assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/editor-theme')), theme);
                    await controls.nth(1).click();
                    await settingsTab.click();
                    assert.equal(await themeSelect.inputValue(), theme);
                    await themeSelect.selectOption('dracula');
                    await controls.nth(0).click();
                    await form.waitFor({ state: 'hidden' });
                    await page.waitForFunction((expected) => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                        .backgroundColor === expected, draculaBackground);
                    await page.evaluate(() => {
                        window.editor.setValue('// keep the selected theme\nconst value = 42;\n\tconsole.log(value);');
                        window.editor.updateOptions({ theme: 'vs' });
                    });
                    assert.equal(await page.locator('#scratchpad .monaco-editor').evaluate((node) => getComputedStyle(node).backgroundColor),
                        draculaBackground);
                    assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), theme);
                    assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/editor-theme')), 'dracula');
                    if (width === 1440 && zoom === 1) {
                        for (const [name, label] of Object.entries(editorThemes)) {
                            const asset = await fetch(themeUrl(label));
                            assert.equal(asset.status, 200, name);
                            assert.ok(Array.isArray((await asset.json()).rules), name);
                        }
                        await page.reload();
                        await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                        await entry.click();
                        await page.locator('#scratchpad .monaco-editor').waitFor();
                        await page.waitForFunction((expected) => getComputedStyle(document.querySelector('#scratchpad .monaco-editor'))
                            .backgroundColor === expected, draculaBackground);
                    }
                    await settingsTab.click();
                    assert.equal(await themeSelect.inputValue(), 'dracula');
                    if (width === 1440 && zoom === 1 && theme === 'light') {
                        let rejectOnce = true;
                        await page.route(themeUrl(editorThemes.nord), async (route) => {
                            if (rejectOnce) {
                                rejectOnce = false;
                                await route.fulfill({ status: 503, body: '' });
                            } else await route.continue();
                        });
                        await themeSelect.selectOption('nord');
                        await page.waitForFunction(() => document.querySelector('.copylc-editor-settings [role="status"]')
                            ?.textContent.includes('无法加载编辑器主题'));
                        assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/editor-theme')), 'dracula');
                        await controls.nth(0).click();
                        await form.waitFor({ state: 'hidden' });
                        assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/editor-theme')), 'nord');
                        await page.unroute(themeUrl(editorThemes.nord));
                        await settingsTab.click();
                        let releaseTheme;
                        const hold = new Promise((done) => { releaseTheme = done; });
                        await page.route(themeUrl(editorThemes['solarized-light']), async (route) => {
                            await hold;
                            await route.continue();
                        });
                        const request = page.waitForRequest(themeUrl(editorThemes['solarized-light']));
                        await themeSelect.selectOption('solarized-light');
                        await request;
                        await themeSelect.selectOption('dracula');
                        await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.copylc-editor-settings pre'))
                            .backgroundColor === expected, draculaBackground);
                        const slowResponse = page.waitForResponse(themeUrl(editorThemes['solarized-light']));
                        releaseTheme();
                        await (await slowResponse).finished();
                        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                        assert.equal(await preview.evaluate((node) => getComputedStyle(node).backgroundColor), draculaBackground);
                        assert.equal(await themeSelect.inputValue(), 'dracula');
                        await page.unroute(themeUrl(editorThemes['solarized-light']));
                    }
                    await themeSelect.selectOption(theme);
                    await controls.nth(0).click();
                    await form.waitFor({ state: 'hidden' });
                    await page.evaluate(() => window.editor.setValue('const value = 42;\n\tconsole.log(value);'));
                    const submitUrl = await page.evaluate(() => new URL(window.UiContext.postSubmitUrl, location.href).href);
                    const requests = [];
                    await page.route(submitUrl, async (route) => {
                        assert.equal(route.request().method(), 'POST');
                        requests.push(route.request().postDataJSON());
                        await route.fulfill({ status: 200, contentType: 'application/json',
                            body: JSON.stringify({ rid: `pretest-fixture-${requests.length}` }) });
                    });
                    await page.evaluate(() => {
                        document.querySelector('.problem-content').innerHTML = '<h2>样例输入 1</h2><pre>1 2</pre>'
                            + '<h2>样例输出 1</h2><pre>3</pre><h2>Sample Input 2</h2><pre>4 5</pre>'
                            + '<h2>Sample Output 2</h2><pre>9</pre>';
                        window.editor.setValue('print(0)');
                    });
                    await page.locator('[data-copylc-editor-actions] [data-global-hotkey="alt+p"]').click();
                    const input = page.locator('textarea.scratchpad__data-input');
                    const output = page.locator('div.scratchpad__data-input > pre');
                    await input.waitFor();
                    const terminal = page.locator('.copylc-pretest-panel');
                    assert.equal((await terminal.locator('.scratchpad__panel-title').textContent()).trim(), '模拟终端');
                    assert.equal(await input.getAttribute('placeholder'), '输入自定义测试样例');
                    assert.equal(await input.evaluate((node) => getComputedStyle(node).resize), 'none');
                    assert.equal(await output.textContent(), '');
                    assert.equal(await output.evaluate((node) => getComputedStyle(node, '::before').content.replaceAll('"', '')),
                        '实际输出(含标准错误)');
                    await page.waitForFunction(() => {
                        const inputBox = document.querySelector('textarea.scratchpad__data-input')
                            .closest('.split-view-view').getBoundingClientRect();
                        const outputBox = document.querySelector('div.scratchpad__data-input > pre')
                            .closest('.split-view-view').getBoundingClientRect();
                        return Math.abs(inputBox.width - (inputBox.width + outputBox.width) * 0.4) <= 1;
                    });
                    const surfaces = await terminal.locator('.scratchpad__data-input').evaluateAll((elements) => elements.map((element) => {
                        const style = getComputedStyle(element);
                        return { fill: style.backgroundColor, border: style.borderTopColor, radius: Number.parseFloat(style.borderTopLeftRadius) };
                    }));
                    assert.notEqual(surfaces[0].fill, surfaces[1].fill);
                    assert.notEqual(surfaces[0].border, surfaces[1].border);
                    assert.ok(surfaces.every((surface) => surface.radius > 0));
                    if (width === 1440 && zoom === 1) {
                        await terminal.scrollIntoViewIfNeeded();
                        await page.screenshot({ path: resolve(artifacts, `terminal-${theme}.png`) });
                    }
                    await page.keyboard.press('F9');
                    await page.waitForFunction(() => window.store.getState().pretest.rid === 'pretest-fixture-1');
                    assert.equal(requests.length, 1);
                    assert.deepEqual(requests[0].input, ['1 2', '4 5']);
                    assert.equal(requests[0].pretest, true);
                    assert.equal(requests[0].code, 'print(0)');
                    await page.evaluate(() => window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: {
                        _id: 'pretest-fixture-1', status: 1, judgeAt: new Date().toISOString(), compilerTexts: [], judgeTexts: [],
                        time: 999, memory: 999999,
                        testCases: [{ id: 2, status: 6, message: 'ExitCode: 1', time: 12.375, memory: 4096.5 },
                            { id: 1, status: 1, message: '0', time: 0, memory: 0 }],
                    } } }));
                    await page.waitForFunction(() => document.querySelector('div.scratchpad__data-input > pre')
                        ?.textContent.includes('ExitCode: 1'));
                    assert.equal(await output.getAttribute('contenteditable'), 'false');
                    assert.equal(await output.getAttribute('aria-readonly'), 'true');
                    assert.equal(await output.getAttribute('aria-live'), 'polite');
                    const text = await output.textContent();
                    assert.match(text, /样例 1 · 运行完成（未校验答案）\n0/);
                    const runtimeError = await page.evaluate(() => window.LOCALES?.['Runtime Error'] || 'Runtime Error');
                    assert.ok(text.includes(`样例 2 · ${runtimeError}\nExitCode: 1`));
                    assert.ok(text.includes('样例 1 · 运行完成（未校验答案）\n0\n运行耗时：0 ms · 内存：0 KiB'));
                    assert.ok(text.includes(`样例 2 · ${runtimeError}\nExitCode: 1\n运行耗时：12.375 ms · 内存：4096.5 KiB`));
                    assert.doesNotMatch(text, /999|undefined|NaN/);
                    assert.doesNotMatch(text, /已通过|Accepted/);
                    await dismissNotifications(page);
                    assert.equal(await page.locator('[data-copylc-pretest-groups], '
                        + '.copylc-pretest-panel .scratchpad__panel-title [role="status"]').count(), 0);
                    assert.equal(await output.getAttribute('aria-label'), '实际输出(含标准错误)');
                    assert.equal(await output.evaluate((node) => getComputedStyle(node, '::before').content), 'none');
                    assert.equal(await input.inputValue(), '');
                    await input.fill('10 20');
                    assert.equal(await input.inputValue(), '10 20');
                    await dismissNotifications(page);
                    for (const element of [input, output]) {
                        await page.keyboard.press('Tab');
                        await element.evaluate((node) => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
                        await element.focus();
                        const geometry = await element.evaluate((node) => {
                            const box = node.getBoundingClientRect();
                            let target = node;
                            if (node.tagName === 'PRE') target = node.parentElement;
                            const bounds = target.getBoundingClientRect();
                            let left = Math.max(0, bounds.left);
                            let right = Math.min(innerWidth, bounds.right);
                            let top = Math.max(0, bounds.top);
                            let bottom = Math.min(innerHeight, bounds.bottom);
                            for (let parent = target.parentElement; parent; parent = parent.parentElement) {
                                if (parent === document.scrollingElement) continue;
                                const rect = parent.getBoundingClientRect();
                                if (getComputedStyle(parent).overflowY !== 'visible') {
                                    top = Math.max(top, rect.top);
                                    bottom = Math.min(bottom, rect.bottom);
                                }
                                if (getComputedStyle(parent).overflowX !== 'visible') {
                                    left = Math.max(left, rect.left);
                                    right = Math.min(right, rect.right);
                                }
                            }
                            const header = document.querySelector('.copylc-header').getBoundingClientRect();
                            if (document.documentElement.dataset.copylcNavEdge === 'top') top = Math.max(top, header.bottom);
                            const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
                            const hit = document.elementFromPoint(point.x, point.y);
                            const ancestors = [];
                            for (let parent = node; parent; parent = parent.parentElement) {
                                ancestors.push({ class: parent.className, box: parent.getBoundingClientRect().toJSON(),
                                    overflow: getComputedStyle(parent).overflow, scrollTop: parent.scrollTop });
                            }
                            return { box: box.toJSON(), hit: target.contains(hit), target: hit?.outerHTML.slice(0, 300),
                                ancestors, point, visibleWidth: right - left, visibleHeight: bottom - top,
                                outline: getComputedStyle(node).outlineStyle, width: innerWidth };
                        });
                        if (!geometry.hit) await page.screenshot({ path: resolve(artifacts, 'failure.png') });
                        assert.ok(geometry.box.width > 0 && geometry.box.height > 0, JSON.stringify(geometry));
                        assert.ok(geometry.box.left >= 0 && geometry.box.right <= geometry.width + 1, JSON.stringify(geometry));
                        assert.equal(geometry.hit, true, JSON.stringify(geometry));
                        assert.ok(geometry.visibleWidth > 0 && geometry.visibleHeight > 0, JSON.stringify(geometry));
                        assert.equal(geometry.outline, 'solid', JSON.stringify(geometry));
                        if (element === input) {
                            await page.mouse.click(geometry.point.x, geometry.point.y);
                            assert.equal(await input.evaluate((node) => document.activeElement === node), true);
                        }
                    }
                    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).zoom), '1');
                    assert.ok(Math.abs(await page.evaluate(() => innerWidth) - width / zoom) <= 1);
                    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
                    await input.evaluate((node) => node.scrollIntoView({ block: 'end', inline: 'nearest' }));
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    const protocol = await context.newCDPSession(page);
                    const capture = await protocol.send('Page.captureScreenshot', { format: 'png', fromSurface: true,
                        captureBeyondViewport: false });
                    writeFileSync(resolve(artifacts, `${width}-${height}-${theme}-${zoom}.png`), Buffer.from(capture.data, 'base64'));
                    await protocol.detach();
                    await page.waitForFunction(() => !document.querySelector('.scratchpad__toolbar__pretest').disabled);
                    await input.fill('');
                    await page.evaluate(() => { document.querySelector('.problem-content').innerHTML = '<h2>Input Format</h2><pre>none</pre>'; });
                    await page.keyboard.press('F9');
                    const dialog = page.locator('dialog.copylc-activity-dialog[open]');
                    await dialog.waitFor();
                    assert.equal(await dialog.locator('p').textContent(),
                        '未找到完整配对的题面样例。请在自测左侧填写输入，再次运行；实际输出显示在右侧。');
                    assert.doesNotMatch(await page.locator('#scratchpad').textContent(), /copylc\.[a-zA-Z]/);
                    assert.equal(requests.length, 1);
                    const bounds = await dialog.boundingBox();
                    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
                    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width + 1
                        && bounds.y + bounds.height <= viewport.height + 1, JSON.stringify({ bounds, viewport }));
                    await page.keyboard.press('Escape');
                    await page.waitForFunction(() => document.activeElement === document.querySelector('textarea.scratchpad__data-input'));
                    await input.fill('20 30');
                    await page.keyboard.press('F9');
                    await page.waitForFunction(() => window.store.getState().pretest.rid === 'pretest-fixture-2');
                    assert.deepEqual(requests[1].input, ['20 30']);
                    await page.evaluate(() => window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: {
                        _id: 'pretest-fixture-2', status: 1, judgeAt: new Date().toISOString(), compilerTexts: [], judgeTexts: [],
                        testCases: [{ id: 1, status: 1, message: '50', time: 8.25, memory: 2048 }],
                    } } }));
                    await page.waitForFunction(() => document.querySelector('div.scratchpad__data-input > pre')?.textContent.includes('\n50'));
                    assert.match(await output.textContent(), /手动输入 · 运行完成（未校验答案）\n50/);
                    assert.ok((await output.textContent()).includes('运行耗时：8.25 ms · 内存：2048 KiB'));
                    results.push({ width, height, zoom, theme, requests: requests.length, errors });
                    assert.deepEqual(errors, []);
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'report.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
