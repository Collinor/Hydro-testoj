import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { after, before, test } from 'node:test';
import { environment, fixture, launchBrowser, packageRoot, styles, themes } from './helpers.mjs';

let browser;
let server;
let base;

before(async () => {
    const bundle = await build({
        stdin: { sourcefile: 'component-settings-test.ts', resolveDir: packageRoot,
            contents: `import { initializeComponentSettings } from './frontend/component-settings';
                import { applyTheme, themes } from './frontend/theme';
                export { initializeComponentSettings, applyTheme, themes };` },
        bundle: true, write: false, format: 'iife', globalName: 'ComponentSettingsTest',
        plugins: [{ name: 'test-i18n', setup(builder) {
            builder.onResolve({ filter: /^@hydrooj\/ui-default$/ }, () => ({ path: 'api', namespace: 'test-i18n' }));
            builder.onLoad({ filter: /.*/, namespace: 'test-i18n' }, () => ({ contents: 'export const i18n = (key) => key;' }));
        } }],
    });
    const settings = environment.render('copylc/component-settings.html', fixture());
    server = createServer((request, response) => {
        if (request.url === '/component-settings.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end(bundle.outputFiles[0].text);
            return;
        }
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html class="copylc-ui theme--light" data-mantine-color-scheme="light">
            <head><style>${styles}</style></head><body><main id="copylc-main">
                ${settings}
                <section class="section" id="content-card">Content</section>
                <a class="copylc-feature copylc-feature--0" href="#content-card">Feature</a>
                <section class="copylc-pane scratchpad-container copylc-editor-transparent" id="code-card">
                    <div id="scratchpad"><div class="copylc-code-pane" id="editor-surface">
                        <div class="monaco-editor"><textarea class="inputarea"></textarea></div>
                    </div></div>
                </section>
                <button class="copylc-button" id="material-control">Control</button>
                <input id="material-input" type="password" value="test">
                <textarea id="material-textarea">Text</textarea>
                <select id="material-select"><option>Option</option></select>
                <dialog class="copylc-activity-dialog" open><button class="copylc-button primary" id="nested-control">Nested control</button></dialog>
            </main><script src="/component-settings.js"></script>
            <script>ComponentSettingsTest.applyTheme('light', ComponentSettingsTest.themes.light.colors['--lc-background']);
                ComponentSettingsTest.initializeComponentSettings();</script></body></html>`);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await launchBrowser();
});

after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
});

test('navigation style radios slide between rectangular and dynamic, persist and synchronize', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
        const first = await context.newPage();
        await first.goto(base);
        const rectangular = first.locator('[data-copylc-dynamic-navigation][value="false"]');
        const dynamic = first.locator('[data-copylc-dynamic-navigation][value="true"]');
        assert.equal(await rectangular.isChecked(), true);
        assert.equal(await dynamic.isChecked(), false);
        await rectangular.focus();
        assert.equal(await rectangular.evaluate((node) => getComputedStyle(node.nextElementSibling).outlineStyle), 'solid');
        await first.keyboard.press('ArrowRight');
        assert.equal(await dynamic.isChecked(), true);
        assert.equal(await first.evaluate(() => localStorage.getItem('copylc-ui/dynamic-navigation')), 'true');
        const second = await context.newPage();
        await second.goto(base);
        assert.equal(await second.locator('[data-copylc-dynamic-navigation][value="true"]').isChecked(), true);
        await first.keyboard.press('ArrowLeft');
        await second.waitForFunction(() => document.querySelector('[data-copylc-dynamic-navigation][value="false"]').checked);
        await first.reload();
        assert.equal(await first.locator('[data-copylc-dynamic-navigation][value="false"]').isChecked(), true);
        for (const width of [1440, 768, 390, 320, 160]) {
            await first.setViewportSize({ width, height: 900 });
            await first.emulateMedia({ reducedMotion: 'reduce' });
            const track = first.locator('.copylc-navigation-setting');
            for (const value of ['false', 'true']) {
                await first.locator(`[data-copylc-dynamic-navigation][value="${value}"]`).check();
                const bounds = await track.evaluate((node) => {
                    const style = getComputedStyle(node, '::before');
                    const transform = new DOMMatrixReadOnly(style.transform);
                    const firstSlot = node.querySelector('label').getBoundingClientRect();
                    const selected = node.querySelector('input:checked').parentElement.getBoundingClientRect();
                    const markerLeft = firstSlot.left + Number.parseFloat(style.left) + transform.m41;
                    return { markerLeft, markerRight: markerLeft + Number.parseFloat(style.width),
                        optionLeft: selected.left, optionRight: selected.right };
                });
                assert.ok(Math.abs(bounds.markerLeft - bounds.optionLeft) < 0.1
                    && Math.abs(bounds.markerRight - bounds.optionRight) < 0.1, JSON.stringify({ width, value, ...bounds }));
                assert.equal(await first.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
            }
        }
    } finally { await context.close(); }
});

test('dynamic navigation opacity preserves its baseline, endpoints and saved values across tabs', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
        const page = await context.newPage();
        await page.goto(base);
        const slider = page.locator('[data-copylc-navigation-opacity]');
        assert.equal(await slider.inputValue(), '100');
        assert.equal(await slider.isDisabled(), true);
        await page.locator('[data-copylc-dynamic-navigation][value="true"]').check();
        assert.equal(await slider.isDisabled(), false);
        await page.keyboard.press('Tab');
        await slider.focus();
        assert.equal(await slider.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
        await page.keyboard.press('Home');
        assert.equal(await slider.inputValue(), '0');
        assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--copylc-nav-opacity')), '0');
        await page.keyboard.press('End');
        assert.equal(await slider.inputValue(), '100');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await slider.inputValue(), '99');
        await slider.fill('50');
        const second = await context.newPage();
        await second.goto(base);
        assert.equal(await second.locator('[data-copylc-navigation-opacity]').inputValue(), '50');
        await slider.fill('25');
        await second.waitForFunction(() => document.querySelector('[data-copylc-navigation-opacity]').value === '25');
        await page.reload();
        assert.equal(await slider.inputValue(), '25');
        await page.locator('[data-copylc-dynamic-navigation][value="false"]').check();
        assert.equal(await slider.isDisabled(), true);
        assert.equal(await slider.inputValue(), '25');
        await page.locator('[data-copylc-dynamic-navigation][value="true"]').check();
        assert.equal(await slider.inputValue(), '25');
        await second.evaluate(() => localStorage.removeItem('copylc-ui/navigation-opacity'));
        await page.waitForFunction(() => document.querySelector('[data-copylc-navigation-opacity]').value === '100');
    } finally { await context.close(); }
});

test('preference slider updates every content surface, editor transparency, theme and other tabs', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
        const first = await context.newPage();
        await first.goto(base);
        const slider = first.locator('[data-copylc-component-opacity]');
        await slider.waitFor();
        assert.equal(await slider.inputValue(), '70');
        assert.equal(await first.locator('[data-copylc-component-opacity-output]').textContent(), '70%');
        const original = await first.locator('#material-control').evaluate((element) => getComputedStyle(element).backgroundColor);
        await slider.focus();
        assert.notEqual(await slider.evaluate((element) => getComputedStyle(element).outlineStyle), 'none');
        await first.keyboard.press('ArrowLeft');
        await first.waitForFunction(() => localStorage.getItem('copylc-ui/component-background-opacity') === '0.69');
        assert.equal(await slider.inputValue(), '69');
        const second = await context.newPage();
        await second.goto(base);
        await second.waitForFunction(() => document.querySelector('[data-copylc-component-opacity]').value === '69');
        await first.evaluate(() => {
            const range = document.querySelector('[data-copylc-component-opacity]');
            range.value = '42';
            range.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await second.waitForFunction(() => document.querySelector('[data-copylc-component-opacity]').value === '42');
        await first.waitForFunction(() => document.querySelector('[data-copylc-component-opacity-output]').textContent === '42%');
        const light = await first.evaluate(() => ({
            opacity: getComputedStyle(document.documentElement).getPropertyValue('--lc-content-surface').trim(),
            content: getComputedStyle(document.querySelector('#content-card')).backgroundColor,
            code: getComputedStyle(document.querySelector('#code-card')).backgroundColor,
            editor: getComputedStyle(document.querySelector('#editor-surface')).backgroundColor,
            control: getComputedStyle(document.querySelector('#material-control')).backgroundColor,
            scrollWidth: document.documentElement.scrollWidth,
            width: document.documentElement.clientWidth,
        }));
        assert.equal(light.opacity, 'color-mix(in srgb, #fafcfe 14.5%, transparent)');
        assert.equal(light.content, light.code);
        assert.equal(light.editor, 'rgba(0, 0, 0, 0)');
        assert.notEqual(light.control, original);
        assert.ok(light.scrollWidth <= light.width);
        await first.evaluate(() => window.ComponentSettingsTest.applyTheme(
            'dark', window.ComponentSettingsTest.themes.dark.colors['--lc-background']));
        const dark = await first.evaluate(() => ({
            opacity: getComputedStyle(document.documentElement).getPropertyValue('--lc-content-surface').trim(),
            content: getComputedStyle(document.querySelector('#content-card')).backgroundColor,
            code: getComputedStyle(document.querySelector('#code-card')).backgroundColor,
            editor: getComputedStyle(document.querySelector('#editor-surface')).backgroundColor,
        }));
        assert.equal(dark.opacity, 'color-mix(in srgb, #262626 14.5%, transparent)');
        assert.equal(dark.content, dark.code);
        assert.equal(dark.editor, 'rgba(0, 0, 0, 0)');
        await first.reload();
        assert.equal(await first.locator('[data-copylc-component-opacity]').inputValue(), '42');
        assert.deepEqual(await first.evaluate(() => ({
            theme: document.documentElement.dataset.mantineColorScheme,
            surface: getComputedStyle(document.querySelector('#content-card')).backgroundColor,
        })), { theme: 'light', surface: light.content });
    } finally { await context.close(); }
});

test('buttons, fields and nested dialog controls share frosted material at every opacity without fading text or Monaco', async () => {
    const context = await browser.newContext({ viewport: { width: 768, height: 900 } });
    try {
        const page = await context.newPage();
        await page.goto(base);
        const slider = page.locator('[data-copylc-component-opacity]');
        for (const theme of ['light', 'dark']) {
            await page.evaluate((name) => window.ComponentSettingsTest.applyTheme(
                name, window.ComponentSettingsTest.themes[name].colors['--lc-background']), theme);
            const original = await page.locator('#material-control').boundingBox();
            for (const [value, expectedAlpha, expectedChoice] of [
                [0, 0, 0.75], [10, 0, 0.75], [20, 0.042, 0.76], [30, 0.083, 0.771], [49.9, 0.213, 0.803],
                [50, 0.214, 0.803], [60, 0.34, 0.835], [70, 0.5, 0.875], [90, 0.833, 0.958], [100, 1, 1],
            ]) {
                await slider.fill(String(value));
                const material = await page.evaluate(() => {
                    const inspect = (selector) => {
                        const style = getComputedStyle(document.querySelector(selector));
                        return { background: style.backgroundColor, filter: style.backdropFilter,
                            opacity: style.opacity, text: style.color };
                    };
                    const controls = ['#content-card', '#code-card', '#material-control', '#material-input',
                        '#material-textarea', '#material-select', 'dialog'];
                    return { controls: controls.map(inspect),
                        nested: inspect('#nested-control'),
                        feature: inspect('.copylc-feature'),
                        selected: getComputedStyle(document.querySelector('.copylc-navigation-setting'), '::before').backgroundColor,
                        gradient: getComputedStyle(document.querySelector('.copylc-feature')).backgroundImage,
                        editor: inspect('.monaco-editor textarea'),
                        foreground: getComputedStyle(document.documentElement).getPropertyValue('--lc-text').trim() };
                });
                const selectedAlpha = Number(material.selected.split(' / ')[1]?.slice(0, -1) ?? 1);
                assert.ok(Math.abs(selectedAlpha - expectedChoice) < 0.0001, JSON.stringify({ value, selectedAlpha }));
                const { blur, saturation } = themes[theme].material;
                const frost = Math.min(1, value / 50);
                const expectedFilter = value === 0 || value === 100 ? 'none'
                    : `blur(${blur * frost}px) saturate(${1 + (saturation - 1) * frost})`;
                for (const control of material.controls) {
                    const channels = control.background.match(/[\d.]+/g).map(Number);
                    assert.ok(Math.abs((channels[3] ?? 1) - expectedAlpha) < 0.0006, JSON.stringify({ value, control }));
                    if (expectedFilter === 'none') assert.equal(control.filter, 'none');
                    else {
                        const values = control.filter.match(/[\d.]+/g).map(Number);
                        assert.ok(Math.abs(values[0] - blur * frost) < 0.001);
                        assert.ok(Math.abs(values[1] - (1 + (saturation - 1) * frost)) < 0.001);
                    }
                    assert.equal(control.opacity, '1');
                    assert.match(control.text, /^rgb\(/);
                }
                assert.equal(material.nested.filter, 'none');
                assert.equal(material.nested.opacity, '1');
                assert.equal(material.feature.filter, material.controls[0].filter);
                assert.equal(material.feature.opacity, '1');
                const stops = [...material.gradient.matchAll(/color\(srgb ([^)]+)\)/g)];
                assert.equal(stops.length, 2);
                for (const [, stop] of stops) assert.ok(Math.abs(Number(stop.split(' / ')[1] ?? 1) - Math.max(0.3, expectedAlpha)) < 0.0001);
                assert.equal(material.editor.filter, 'none');
                assert.equal(material.editor.background, 'rgba(0, 0, 0, 0)');
                assert.deepEqual(await page.locator('#material-control').boundingBox(), original);
                await page.locator('#material-input').focus();
                assert.equal(await page.locator('#material-input').evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                await page.locator('#material-control').hover();
                const hover = await page.locator('#material-control').evaluate((node) => getComputedStyle(node).backgroundColor);
                const channels = hover.match(/[\d.]+/g).map(Number);
                assert.ok(Math.abs((channels[3] ?? 1) - expectedAlpha) < 0.005);
            }
            await slider.fill('49.4');
            assert.equal(await slider.inputValue(), '49.4');
            assert.equal(await slider.getAttribute('aria-valuetext'), '49%');
            await slider.press('ArrowRight');
            assert.equal(await slider.inputValue(), '50.4');
            assert.equal(await slider.getAttribute('aria-valuetext'), '50%');
            await slider.fill('14.5');
            assert.equal(await slider.getAttribute('aria-valuetext'), '15%');
        }
    } finally { await context.close(); }
});
