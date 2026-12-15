import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, configuredColor, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-scratchpad-live');
mkdirSync(artifacts, { recursive: true });
const path = '/p/P1000';

async function captureViewport(page, pathToImage) {
    const protocol = await page.context().newCDPSession(page);
    const capture = await protocol.send('Page.captureScreenshot', { format: 'png', fromSurface: true,
        captureBeyondViewport: false });
    writeFileSync(pathToImage, Buffer.from(capture.data, 'base64'));
    await protocol.detach();
}

async function settlePanes(page) {
    await page.evaluate(async () => Promise.all([...document.querySelectorAll(
        '.copylc-problem-description, .scratchpad-container',
    )].flatMap((element) => element.getAnimations().map((animation) => animation.finished.catch(() => {})))));
}

async function checkModeMotion(page, entering, initial) {
    await page.waitForFunction(() => document.querySelector('.copylc-problem-layout').classList.contains('copylc-mode-changing'));
    const samples = await page.evaluate(async () => {
        const problem = document.querySelector('.copylc-problem-description');
        const code = document.querySelector('.scratchpad-container');
        const animations = [problem, code].flatMap((element) => element.getAnimations()
            .filter((animation) => animation.effect.getKeyframes().some((frame) => 'transform' in frame)));
        for (const animation of animations) animation.pause();
        const frames = [];
        for (const progress of [0, 0.5, 1]) {
            for (const animation of animations) animation.currentTime = animation.effect.getTiming().duration * progress;
            await new Promise(requestAnimationFrame);
            frames.push({ problem: problem.getBoundingClientRect().toJSON(), code: code.getBoundingClientRect().toJSON(),
                opacity: Number(getComputedStyle(code).opacity) });
        }
        for (const animation of animations) animation.finish();
        await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
        return frames;
    });
    const [start, middle, end] = samples;
    for (const key of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(start.problem[key] - initial[key]) <= 1, JSON.stringify({ initial, samples }));
        assert.ok(middle.problem[key] >= Math.min(start.problem[key], end.problem[key]) - 1
            && middle.problem[key] <= Math.max(start.problem[key], end.problem[key]) + 1, JSON.stringify(samples));
    }
    assert.ok(middle.opacity > 0 && middle.opacity < 1, JSON.stringify(samples));
    assert.ok(entering ? end.code.width > middle.code.width : start.code.width > middle.code.width, JSON.stringify(samples));
    if (!entering) {
        await page.waitForFunction(() => document.querySelector('.scratchpad-container').style.display === 'none');
    }
    return samples;
}

async function checkMinimap(page, theme) {
    const content = Array.from({ length: 400 }, (_, index) => `print(${index} + 1)`).join('\n');
    await page.evaluate((value) => {
        window.editor.setValue(value);
        window.editor.setScrollPosition({ scrollTop: 0, scrollLeft: 0 });
    }, content);
    const minimap = page.locator('#scratchpad .minimap');
    const slider = minimap.locator('.minimap-slider');
    await minimap.waitFor();
    await page.waitForFunction(() => document.querySelector('#scratchpad .minimap-slider').getBoundingClientRect().height > 0);
    await minimap.scrollIntoViewIfNeeded();
    const options = await page.evaluate(() => {
        const value = window.editor.getRawOptions().minimap;
        return { enabled: value.enabled, side: value.side, size: value.size, showSlider: value.showSlider };
    });
    assert.deepEqual(options, { enabled: true, side: 'right', size: 'fit', showSlider: 'always' });
    assert.equal(await slider.locator('.minimap-slider-horizontal').evaluate((element) => getComputedStyle(element).backgroundColor),
        await configuredColor(page, theme, '--lc-minimap-viewport'));
    const scrolling = await page.evaluate(() => ({
        scrollbar: window.editor.getRawOptions().scrollbar,
        width: window.editor.getLayoutInfo().verticalScrollbarWidth,
        overview: window.editor.getOption(window.monaco.editor.EditorOption.overviewRulerLanes),
    }));
    assert.equal(scrolling.scrollbar.vertical, 'hidden');
    assert.equal(scrolling.width, 0);
    assert.equal(scrolling.overview, 0);
    const box = await minimap.boundingBox();
    const editor = await page.locator('#scratchpad .monaco-editor').boundingBox();
    assert.ok(box.width > 0 && box.x > editor.x + editor.width / 2 && box.x + box.width <= editor.x + editor.width + 1,
        JSON.stringify({ box, editor }));
    assert.ok(Math.abs(box.x + box.width - editor.x - editor.width) <= 1, JSON.stringify({ box, editor }));
    const original = await slider.boundingBox();
    const visible = await minimap.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        let left = Math.max(0, bounds.left);
        let right = Math.min(innerWidth, bounds.right);
        let top = Math.max(0, bounds.top);
        let bottom = Math.min(innerHeight, bounds.bottom);
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            const rect = parent.getBoundingClientRect();
            if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX)) {
                left = Math.max(left, rect.left);
                right = Math.min(right, rect.right);
            }
            if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowY)) {
                top = Math.max(top, rect.top);
                bottom = Math.min(bottom, rect.bottom);
            }
        }
        return { x: (left + right) / 2, top, height: bottom - top, width: right - left };
    });
    assert.ok(visible.width > 0 && visible.height > 0, JSON.stringify({ box, editor, visible }));
    assert.equal(await minimap.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
        { x: visible.x, y: visible.top + visible.height * 0.75 }), true, JSON.stringify({ box, editor, visible }));
    await page.mouse.click(visible.x, visible.top + visible.height * 0.75);
    await page.waitForFunction(() => window.editor.getScrollTop() > 0);
    await page.waitForFunction((top) => document.querySelector('#scratchpad .minimap-slider').getBoundingClientRect().y > top,
        original.y);
    const located = await slider.boundingBox();
    const before = await page.evaluate(() => window.editor.getScrollTop());
    await page.mouse.move(located.x + located.width / 2, located.y + located.height / 2);
    await page.mouse.down();
    await page.mouse.move(located.x + located.width / 2, visible.top + visible.height / 4, { steps: 5 });
    await page.mouse.up();
    await page.waitForFunction((value) => window.editor.getScrollTop() < value, before);
    await page.evaluate(() => window.editor.setScrollTop(0));
    await page.waitForFunction((top) => Math.abs(document.querySelector('#scratchpad .minimap-slider').getBoundingClientRect().y - top) <= 1,
        original.y);
    assert.equal(await page.evaluate(() => window.editor.getValue()), content);
    return { options, box, visible, clickScroll: before, dragScroll: await page.evaluate(() => window.editor.getScrollTop()) };
}

async function geometry(page) {
    return page.evaluate(() => {
        const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
        return {
            width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
            container: rect('.scratchpad-container'), scratchpad: rect('#scratchpad'),
            problem: rect('.copylc-problem-description'), editor: rect('.ScratchpadMonacoEditor'),
            cardHeader: rect('.scratchpad-container > .copylc-pane__bar'), main: rect('.main'),
            navigation: rect('.copylc-header'),
            row: rect('.copylc-problem-layout'),
            inset: Number.parseFloat(getComputedStyle(document.querySelector('.main')).paddingLeft),
            radius: getComputedStyle(document.querySelector('.scratchpad-container')).borderTopLeftRadius,
            problemRadius: getComputedStyle(document.querySelector('.copylc-problem-description')).borderTopLeftRadius,
            exit: rect('.scratchpad-container > .copylc-pane__bar [name="problem-sidebar__quit-scratchpad"]'),
            position: getComputedStyle(document.querySelector('.scratchpad-container')).position,
            monaco: rect('#scratchpad .monaco-editor'), toolbar: rect('[data-copylc-editor-actions]'),
            editorViewport: rect('#scratchpad > .split-view-horizontal > .split-view-container > .split-view-view:last-child'),
            editorViewportWidth: document.querySelector(
                '#scratchpad > .split-view-horizontal > .split-view-container > .split-view-view:last-child',
            ).clientWidth,
            codePaneWidth: document.querySelector('#scratchpad .copylc-code-pane').clientWidth,
            cssZoom: getComputedStyle(document.documentElement).zoom,
            workspaceMinimum: Number.parseFloat(getComputedStyle(document.querySelector('.copylc-problem-layout')).minHeight),
            scrollHeight: document.scrollingElement.scrollHeight,
            scrollY,
        };
    });
}

async function checkLayout(page) {
    await page.locator('#scratchpad > .split-view-horizontal > .split-view-container > .split-view-view:last-child')
        .evaluate((element) => { element.scrollTop = 0; });
    await page.waitForFunction(() => {
        const host = document.querySelector('.ScratchpadMonacoEditor')?.getBoundingClientRect();
        const editor = document.querySelector('#scratchpad .monaco-editor')?.getBoundingClientRect();
        return host && editor && Math.abs(host.width - editor.width) <= 1 && Math.abs(host.height - editor.height) <= 1;
    }).catch(async (error) => { throw new Error(JSON.stringify(await geometry(page)), { cause: error }); });
    const layout = await geometry(page);
    assert.equal(layout.scroll, layout.width, JSON.stringify(layout));
    assert.equal(layout.cssZoom, '1');
    assert.notEqual(layout.position, 'fixed');
    assert.ok(layout.container.left >= layout.main.left && layout.container.right <= layout.main.right, JSON.stringify(layout));
    assert.ok(layout.cardHeader.bottom <= layout.scratchpad.top + 1, JSON.stringify(layout));
    assert.ok(layout.exit.right <= layout.cardHeader.right && layout.exit.left >= layout.cardHeader.left, JSON.stringify(layout));
    for (const box of [layout.problem, layout.editorViewport, layout.container]) {
        assert.ok(box.width > 0 && box.height > 0, JSON.stringify(layout));
        assert.ok(box.left >= 0 && box.right <= layout.width + 1,
            JSON.stringify(layout));
    }
    assert.ok(layout.editor.height > 0 && layout.toolbar.height > 0, JSON.stringify(layout));
    const navigationHeight = layout.navigation.width >= layout.width - 1 ? layout.navigation.height : 0;
    if (layout.row.height <= layout.height - navigationHeight - 2 * layout.inset + 1) {
        assert.ok(layout.row.top >= 0 && layout.row.bottom <= layout.height + 1, JSON.stringify(layout));
    } else {
        assert.ok(layout.row.top + layout.scrollY >= 0, JSON.stringify(layout));
        assert.ok(layout.row.height >= layout.workspaceMinimum - 1, JSON.stringify(layout));
        assert.ok(layout.scrollHeight >= layout.row.bottom + layout.scrollY - 1, JSON.stringify(layout));
    }
    const rowAligned = Math.abs(layout.row.left - layout.main.left - layout.inset) <= 1
        && Math.abs(layout.row.right - layout.main.right + layout.inset) <= 1;
    assert.ok(rowAligned, JSON.stringify(layout));
    assert.ok(Number.parseFloat(layout.radius) > 0 && Number.parseFloat(layout.problemRadius) > 0, JSON.stringify(layout));
    assert.ok(layout.editor.left >= 0 && layout.editor.right <= layout.width + 1, JSON.stringify(layout));
    if (layout.height / layout.width >= 3 / 2) {
        assert.ok(Math.abs(layout.editor.width - layout.codePaneWidth) <= 1, JSON.stringify(layout));
        assert.ok(Math.abs(layout.problem.width - layout.container.width) <= 1, JSON.stringify(layout));
        assert.ok(layout.problem.bottom <= layout.container.top + 1, JSON.stringify(layout));
    } else assert.ok(layout.problem.right <= layout.container.left + 1, JSON.stringify(layout));
    assert.ok(layout.toolbar.bottom <= layout.editor.top + 1, JSON.stringify(layout));
    return layout;
}

test('deployed code panes fill the available page, resize, swap and preserve editing and exit at native zoom', async () => {
    const deadline = Date.now() + 180000;
    while (true) {
        try {
            const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(5000) });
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
        for (const zoom of JSON.parse(process.env.COPYLC_SCRATCHPAD_ZOOMS || '[1,2]')) {
            assert.equal(await settings.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom), true);
            for (const theme of JSON.parse(process.env.COPYLC_SCRATCHPAD_THEMES || '["light","dark"]')) {
                for (const [width, height, edge] of JSON.parse(process.env.COPYLC_SCRATCHPAD_VIEWPORTS
                    || '[[1600,900,"top"],[1440,900,"top"],[1440,900,"left"],[1440,900,"right"],'
                    + '[768,900,"left"],[390,900,"bottom"],[320,900,"top"],[900,390,"right"]]')) {
                    console.log(`Checking ${width}x${height}, ${theme}, ${zoom * 100}%, ${edge}`);
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                    await page.addInitScript(({ selected, dock }) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', dock);
                        localStorage.setItem('scratchpad/pretest', 'false');
                        localStorage.setItem('scratchpad/records', 'false');
                        localStorage.setItem('editor.config', JSON.stringify({ wordWrap: 'on', theme: 'dracula' }));
                        if (!sessionStorage.getItem('copylc-test/split-initialized')) {
                            localStorage.removeItem('copylc-ui/problem-split-ratio');
                            sessionStorage.setItem('copylc-test/split-initialized', 'true');
                        }
                    }, { selected: theme, dock: edge });
                    await page.route(new URL(path, base).href, async (route) => {
                        const response = await route.fetch();
                        const html = await response.text();
                        const entry = '<li class="menu__item"><button type="button" class="menu__link"'
                            + ' name="problem-sidebar__open-scratchpad" data-global-hotkey="alt+e">Open Scratchpad</button></li>';
                        const body = html.replace('<ol class="menu">', `<ol class="menu">${entry}`);
                        assert.notEqual(body, html);
                        await route.fulfill({ response, body });
                    });
                    const errors = [];
                    const diagnostics = [];
                    await page.addInitScript(() => {
                        window.copylcRejections = [];
                        window.addEventListener('unhandledrejection', (event) => {
                            const reason = event.reason;
                            window.copylcRejections.push({ text: String(reason), type: reason?.constructor?.name,
                                target: reason?.target?.outerHTML, stack: reason?.stack });
                        });
                    });
                    page.on('requestfailed', (request) => diagnostics.push({ url: request.url(), failure: request.failure() }));
                    page.on('pageerror', (error) => {
                        errors.push(error.message);
                        diagnostics.push({ message: error.message, stack: error.stack });
                        console.error(error.stack);
                    });
                    assert.equal((await page.goto(new URL(path, base).href)).status(), 200);
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    const original = await page.locator('.copylc-problem-layout').evaluate((element) => ({
                        display: getComputedStyle(element).display, columns: getComputedStyle(element).gridTemplateColumns,
                    }));
                    const entry = page.locator('[name="problem-sidebar__open-scratchpad"]');
                    const problemCard = await page.locator('.copylc-problem-description').elementHandle();
                    const originalUrl = page.url();
                    await entry.scrollIntoViewIfNeeded();
                    const ordinaryBounds = await problemCard.evaluate((element) => element.getBoundingClientRect().toJSON());
                    assert.equal(await page.locator('body').evaluate((element) => element.classList.contains('mode--scratchpad')), false);
                    await entry.click();
                    const opening = zoom === 1 ? await checkModeMotion(page, true, ordinaryBounds) : undefined;
                    await page.locator('#scratchpad .monaco-editor').waitFor().catch(async (error) => {
                        throw new Error(JSON.stringify({ errors, state: await page.evaluate(() => ({
                            mode: document.body.className,
                            content: document.querySelector('#scratchpad').innerHTML.slice(0, 3000),
                        })) }), { cause: error });
                    });
                    assert.equal(await page.locator('.scratchpad-container > .copylc-pane__bar h2').count(), 1);
                    assert.equal(await page.locator('.copylc-workbench-disclosure, [data-copylc-workbench]').count(), 0);
                    await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad')).opacity === '1');
                    assert.ok(Math.abs(await page.evaluate(() => innerWidth) - width / zoom) <= 1);
                    const layout = await checkLayout(page);
                    assert.equal(page.url(), originalUrl);
                    assert.equal(await problemCard.evaluate((element) => element
                        === document.querySelector('.copylc-problem-description')), true);
                    const scrollState = await problemCard.evaluate((element) => {
                        const section = element.querySelector('.section');
                        const originalMinimum = section.style.minHeight;
                        const code = document.querySelector('.scratchpad-container');
                        const before = code.getBoundingClientRect().toJSON();
                        section.style.minHeight = `${element.clientHeight * 3}px`;
                        element.scrollTop = 20;
                        const scrolled = element.scrollTop;
                        const after = code.getBoundingClientRect().toJSON();
                        section.style.minHeight = originalMinimum;
                        element.scrollTop = 0;
                        return { scrolled, before, after, documentScroll: scrollY };
                    });
                    assert.ok(scrollState.scrolled > 0, JSON.stringify(scrollState));
                    assert.deepEqual(scrollState.before, scrollState.after);
                    assert.equal(scrollState.documentScroll, 0);
                    const editorBackground = await configuredColor(page, theme, '--lc-input-background');
                    await page.waitForFunction((expected) => {
                        const element = document.querySelector('#scratchpad .monaco-editor');
                        return getComputedStyle(element).backgroundColor === expected;
                    }, editorBackground);
                    await page.evaluate(() => {
                        const update = window.editor.updateOptions;
                        window.firstInputThemeSamples = [];
                        window.firstInputThemeRestore = () => { window.editor.updateOptions = update; };
                        window.editor.updateOptions = function apply(options) {
                            const result = update.call(this, options);
                            const element = document.querySelector('#scratchpad .monaco-editor');
                            window.firstInputThemeSamples.push(getComputedStyle(element).backgroundColor);
                            return result;
                        };
                        window.editor.focus();
                    });
                    await page.keyboard.type('a');
                    await page.waitForFunction(() => window.firstInputThemeSamples.length > 0);
                    const inputBackgrounds = await page.evaluate(() => {
                        window.firstInputThemeRestore();
                        return window.firstInputThemeSamples;
                    });
                    assert.ok(inputBackgrounds.every((background) => background === editorBackground), JSON.stringify(inputBackgrounds));
                    assert.equal(await page.locator('#scratchpad .monaco-editor').evaluate((element) => getComputedStyle(element).backgroundColor),
                        editorBackground);
                    const divider = page.locator('.copylc-pane-divider');
                    const split = await divider.boundingBox();
                    const vertical = layout.height / layout.width >= 3 / 2;
                    const before = Number(await divider.getAttribute('aria-valuenow'));
                    await page.mouse.move(split.x + split.width / 2, split.y + split.height / 2);
                    await page.mouse.down();
                    await page.mouse.move(split.x + split.width / 2 + (vertical ? 0 : layout.row.width / 10),
                        split.y + split.height / 2 + (vertical ? layout.row.height / 10 : 0), { steps: 8 });
                    await page.mouse.up();
                    assert.ok(Number(await divider.getAttribute('aria-valuenow')) > before);
                    await checkLayout(page);
                    await page.keyboard.press('Tab');
                    await divider.focus();
                    assert.equal(await divider.evaluate((element) => getComputedStyle(element).outlineStyle), 'solid');
                    await page.keyboard.press('Enter');
                    assert.equal(await divider.getAttribute('aria-valuenow'), '50');
                    const cancelSplit = await divider.boundingBox();
                    await page.mouse.move(cancelSplit.x + cancelSplit.width / 2, cancelSplit.y + cancelSplit.height / 2);
                    await page.mouse.down();
                    await page.mouse.move(cancelSplit.x + cancelSplit.width / 2 + (vertical ? 0 : layout.row.width / 10),
                        cancelSplit.y + cancelSplit.height / 2 + (vertical ? layout.row.height / 10 : 0), { steps: 4 });
                    await page.keyboard.press('Escape');
                    await page.mouse.up();
                    assert.equal(await divider.getAttribute('aria-valuenow'), '50');
                    await page.keyboard.press(vertical ? 'ArrowDown' : 'ArrowRight');
                    assert.equal(await divider.getAttribute('aria-valuenow'), '51');
                    await page.keyboard.press('Enter');
                    const dragHandle = page.locator('.copylc-problem-description [data-copylc-pane-drag]');
                    const handleBox = await dragHandle.boundingBox();
                    const targetBox = await page.locator('.scratchpad-container').boundingBox();
                    const monaco = await page.locator('#scratchpad .monaco-editor').elementHandle();
                    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
                    await page.mouse.down();
                    await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 8 });
                    await settlePanes(page);
                    const preview = await geometry(page);
                    assert.ok(vertical ? preview.container.bottom <= preview.problem.top + 1
                        : preview.container.right <= preview.problem.left + 1, JSON.stringify(preview));
                    assert.equal(await dragHandle.getAttribute('aria-pressed'), 'false');
                    await page.mouse.up();
                    await settlePanes(page);
                    assert.equal(await dragHandle.getAttribute('aria-pressed'), 'true');
                    assert.equal(await monaco.evaluate((element) => element.isConnected), true);
                    const swapped = await geometry(page);
                    assert.ok(vertical ? swapped.container.bottom <= swapped.problem.top : swapped.container.right <= swapped.problem.left,
                        JSON.stringify(swapped));
                    await dragHandle.focus();
                    await page.keyboard.press('Enter');
                    await settlePanes(page);
                    assert.equal(await dragHandle.getAttribute('aria-pressed'), 'false');
                    await checkLayout(page);
                    const headerOverlap = layout.cardHeader.left < layout.navigation.right && layout.cardHeader.right > layout.navigation.left
                        && layout.cardHeader.top < layout.navigation.bottom && layout.cardHeader.bottom > layout.navigation.top;
                    assert.equal(headerOverlap, false, JSON.stringify(layout));
                    if (layout.height / layout.width < 3 / 2) {
                        assert.ok(Math.abs(layout.problem.top - layout.container.top) <= 1, JSON.stringify(layout));
                        if (layout.navigation.top === 0 && layout.navigation.width === layout.width) {
                            assert.ok(layout.problem.top >= layout.navigation.bottom, JSON.stringify(layout));
                        }
                    }
                    assert.equal(await page.locator('.copylc-problem-description [data-lang].tab--active')
                        .evaluate((element) => getComputedStyle(element).color),
                    await configuredColor(page, theme, '--lc-text'));
                    assert.equal(await page.locator('.copylc-header').isVisible(), true);
                    assert.equal(await page.locator('.copylc-problem-description .problem-content').count(), 1);
                    assert.equal(await entry.getAttribute('aria-expanded'), 'true');
                    for (const tab of await page.locator('.scratchpad__tablist > [role="button"]').all()) {
                        assert.equal(await tab.evaluate((element) => {
                            const label = element.querySelector('span');
                            const range = document.createRange();
                            range.selectNodeContents(label);
                            const lines = range.getClientRects();
                            const box = element.getBoundingClientRect();
                            return lines.length === 1 && lines[0].left >= box.left && lines[0].right <= box.right;
                        }), true);
                    }
                    const exit = page.locator('.scratchpad-container > .copylc-pane__bar [name="problem-sidebar__quit-scratchpad"]');
                    const exitState = await exit.evaluate((element) => {
                        const box = element.getBoundingClientRect();
                        return { box: box.toJSON(), hit: element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
                            navigation: document.querySelector('.copylc-header').getBoundingClientRect().toJSON() };
                    });
                    assert.equal(exitState.hit, true, JSON.stringify(exitState));
                    await page.keyboard.press('Tab');
                    for (const button of await page.locator('.scratchpad__toolbar__button:visible').all()) {
                        await button.focus();
                        await button.scrollIntoViewIfNeeded();
                        const control = await button.evaluate((element) => {
                            const box = element.getBoundingClientRect();
                            return { label: element.getAttribute('aria-label'), tabindex: element.tabIndex,
                                outline: getComputedStyle(element).outlineStyle,
                                hit: element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
                        });
                        assert.ok(control.tabindex === 0 && control.outline === 'solid' && control.hit, JSON.stringify(control));
                    }
                    const settingsToggle = page.locator('[data-copylc-editor-settings]');
                    await settingsToggle.click();
                    await page.locator('[data-copylc-editor-language] select').selectOption('py.py3');
                    await settingsToggle.click();
                    await page.locator('#scratchpad .monaco-editor').click();
                    await page.evaluate(() => window.editor.focus());
                    await page.keyboard.press('Control+A');
                    await page.keyboard.type('print(1 + 2)');
                    assert.equal(await page.evaluate(() => window.editor.getValue()), 'print(1 + 2)');
                    await dragHandle.focus();
                    await page.keyboard.press('Space');
                    assert.equal(await page.evaluate(() => window.editor.getValue()), 'print(1 + 2)');
                    await page.keyboard.press('Space');
                    assert.equal(await page.evaluate(() => window.editor.getValue()), 'print(1 + 2)');
                    await settlePanes(page);
                    await page.evaluate(() => window.editor.focus());
                    const originalWidth = await page.locator('.ScratchpadMonacoEditor').evaluate((element) => element.getBoundingClientRect().width);
                    await page.keyboard.press('Control+A');
                    await page.keyboard.insertText('long_identifier_'.repeat(500));
                    await page.waitForFunction(() => window.editor.getScrollWidth() > window.editor.getLayoutInfo().width);
                    assert.equal(await page.evaluate(() => window.editor.getOption(window.monaco.editor.EditorOption.wordWrap)), 'off');
                    assert.equal(await page.locator('.ScratchpadMonacoEditor')
                        .evaluate((element) => element.getBoundingClientRect().width), originalWidth);
                    await page.evaluate(() => window.editor.setScrollLeft(400));
                    assert.ok(await page.evaluate(() => window.editor.getScrollLeft()) > 0);
                    const minimap = await checkMinimap(page, theme);
                    const tab = settingsToggle;
                    await tab.focus();
                    await page.keyboard.press('Enter');
                    await page.locator('.copylc-editor-settings input[type="number"]').first().waitFor({ state: 'visible' });
                    await page.locator('.ScratchpadMonacoEditor').waitFor({ state: 'hidden' });
                    assert.equal(await tab.getAttribute('aria-expanded'), 'true');
                    await tab.focus();
                    await page.keyboard.press('Space');
                    await page.locator('.copylc-problem-description .problem-content').waitFor({ state: 'visible' });
                    await page.waitForFunction(() => !document.querySelector('#scratchpad').classList.contains('copylc-code-settings'));
                    const terminal = page.locator('[data-copylc-editor-actions] [data-global-hotkey="alt+p"]');
                    const records = page.locator('[data-copylc-editor-actions] [data-global-hotkey="alt+r"]');
                    await terminal.focus();
                    await page.keyboard.press('Enter');
                    await page.locator('textarea.scratchpad__data-input').waitFor({ state: 'visible' });
                    await page.locator('textarea.scratchpad__data-input').fill('1 2');
                    await page.locator('textarea.scratchpad__data-input').scrollIntoViewIfNeeded();
                    const inputState = await page.locator('textarea.scratchpad__data-input').evaluate((element) => {
                        const box = element.getBoundingClientRect();
                        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
                        const ancestors = [];
                        for (let parent = element; parent; parent = parent.parentElement) {
                            ancestors.push({ tag: parent.tagName, class: parent.className,
                                box: parent.getBoundingClientRect().toJSON(), scrollTop: parent.scrollTop,
                                clientHeight: parent.clientHeight, scrollHeight: parent.scrollHeight,
                                overflow: getComputedStyle(parent).overflow });
                        }
                        return { hit: hit === element, target: hit?.outerHTML.slice(0, 1000), ancestors,
                            header: [...document.querySelector('.scratchpad-container > .copylc-pane__bar').children]
                                .map((child) => ({ text: child.textContent, box: child.getBoundingClientRect().toJSON() })) };
                    });
                    assert.equal(inputState.hit, true, JSON.stringify(inputState));
                    await checkLayout(page);
                    await terminal.focus();
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(() => window.store.getState().ui.pretest.visible === false);
                    await checkLayout(page);
                    await records.focus();
                    await page.keyboard.press('Enter');
                    await page.locator('.scratchpad__panel-title').filter({ has: page.locator('.icon-flag') }).waitFor({ state: 'visible' });
                    await checkLayout(page);
                    await terminal.focus();
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(() => window.store.getState().ui.pretest.visible && window.store.getState().ui.records.visible);
                    await checkLayout(page);
                    assert.ok(await page.evaluate(() => document.querySelector('.ScratchpadMonacoEditor').clientHeight
                        >= window.editor.getOption(window.monaco.editor.EditorOption.lineHeight)));
                    await terminal.focus();
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(() => !window.store.getState().ui.pretest.visible);
                    await records.focus();
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(() => window.store.getState().ui.records.visible === false);
                    if (width === 1440 && edge === 'top' && zoom === 1 && theme === 'light') {
                        for (const size of [320, 1440, 390, 900, 768, 1440]) await page.setViewportSize({ width: size, height });
                        await checkLayout(page);
                        for (const size of [599, 600, 601]) {
                            await page.setViewportSize({ width: size, height: 900 });
                            await checkLayout(page);
                        }
                        await page.setViewportSize({ width, height });
                    }
                    if (edge === 'top' || width === 390 || width === 900) {
                        await captureViewport(page, resolve(artifacts, `${width}-${height}-${theme}-${zoom}.png`));
                    }
                    if (width === 1440 && edge === 'top' && zoom === 1 && theme === 'light') {
                        await divider.focus();
                        await page.keyboard.press('Enter');
                        await page.keyboard.press('ArrowRight');
                        assert.equal(await divider.getAttribute('aria-valuenow'), '51');
                    }
                    await exit.scrollIntoViewIfNeeded();
                    await exit.focus();
                    const expandedBounds = await problemCard.evaluate((element) => element.getBoundingClientRect().toJSON());
                    await page.keyboard.press('Enter');
                    const closing = zoom === 1 ? await checkModeMotion(page, false, expandedBounds) : undefined;
                    await page.locator('.scratchpad-container').waitFor({ state: 'hidden' });
                    assert.equal(await page.locator('.copylc-header').isVisible(), true);
                    assert.equal(await entry.evaluate((element) => document.activeElement === element), true);
                    assert.equal(await entry.getAttribute('aria-expanded'), 'false');
                    assert.equal(await page.locator('.problem-content-container .problem-content').count(), 1);
                    assert.deepEqual(await page.locator('.copylc-problem-layout').evaluate((element) => ({
                        display: getComputedStyle(element).display, columns: getComputedStyle(element).gridTemplateColumns,
                    })), original);
                    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
                    if (width === 1440 && edge === 'top' && zoom === 1 && theme === 'light') {
                        const code = await page.evaluate(() => window.store.getState().editor.code);
                        await entry.focus();
                        await page.keyboard.press('Enter');
                        await page.locator('#scratchpad .monaco-editor').waitFor();
                        await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad')).opacity === '1');
                        assert.equal(await divider.getAttribute('aria-valuenow'), '51');
                        assert.equal(await page.evaluate(() => window.editor.getValue()), code);
                        assert.equal(await page.locator('#scratchpad .monaco-editor').count(), 1);
                        assert.equal(await page.locator('.scratchpad-container > .copylc-pane__bar').count(), 1);
                        await page.keyboard.press('Alt+q');
                        await page.locator('.scratchpad-container').waitFor({ state: 'hidden' });
                        assert.equal(await entry.evaluate((element) => document.activeElement === element), true);
                        await page.reload();
                        await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                        await entry.click();
                        await page.locator('#scratchpad .monaco-editor').waitFor();
                        await page.waitForFunction(() => getComputedStyle(document.querySelector('#scratchpad')).opacity === '1');
                        assert.equal(await divider.getAttribute('aria-valuenow'), '51');
                        await page.keyboard.press('Alt+q');
                        await page.locator('.scratchpad-container').waitFor({ state: 'hidden' });
                    }
                    const rejections = await page.evaluate(() => window.copylcRejections);
                    if (errors.length) {
                        writeFileSync(resolve(artifacts, 'browser-failure.json'),
                            JSON.stringify({ width, height, zoom, theme, edge, errors, diagnostics, rejections }, null, 2));
                    }
                    assert.deepEqual(errors, [], JSON.stringify({ diagnostics, rejections }));
                    results.push({ path, browser: 'Edge', width, height, zoom, theme, edge,
                        session: 'guest with DOM entry', layout, minimap, opening, closing, errors });
                    await page.close();
                }
            }
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(`Code card: ${results.length} fresh deployed layouts passed at native 100%/200% zoom; no submissions sent.`);
    } finally { await context.close(); }
});
