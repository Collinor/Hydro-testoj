import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { load } from 'js-yaml';
import { test } from 'node:test';
import { environment, fixture, launchBrowser, packageRoot, styles, themes } from './helpers.mjs';

const history = buildSync({
    entryPoints: [resolve(packageRoot, 'frontend/library-history.ts')], bundle: true, write: false,
    format: 'cjs', external: ['@hydrooj/ui-default'],
}).outputFiles[0].text;

function historyReader(pages, accepted) {
    const requests = [];
    const compiled = { exports: {} };
    runInNewContext(history, {
        module: compiled, exports: compiled.exports, URL, Set,
        location: { href: 'http://localhost/p' },
        require: () => ({ i18n: (key) => key }),
        fetch: async (url, options) => {
            assert.equal(options.cache, 'no-store');
            assert.equal(options.credentials, 'same-origin');
            assert.equal(url.searchParams.get('noTemplate'), '1');
            requests.push(url.href);
            const data = url.pathname === '/user/2' ? { pdocs: accepted.map((docId) => ({ docId })) }
                : pages[Number(url.searchParams.get('page')) - 1];
            assert.ok(data, 'Do not request pages after finding a problem or reaching the end');
            return { ok: true, redirected: false, headers: { get: () => 'application/json' }, json: async () => data };
        },
    });
    return { read: compiled.exports.readPracticeHistory, requests };
}

test('practice history skips currently accepted and unavailable problems across pages, preserving the latest attempt', async () => {
    const reader = historyReader([
        { rdocs: [{ pid: 7 }, { pid: 8 }], pdict: { 7: { docId: 7, title: 'Accepted before a later failure' } } },
        { rdocs: [{ pid: 9 }], pdict: { 9: { docId: 9, title: 'Unsolved' } } },
    ], [7]);
    let latest;
    const problem = await reader.read('/record?uidOrName=2', '/user/2', new AbortController().signal, (value) => { latest = value; });
    assert.equal(latest.docId, 7);
    assert.equal(problem.docId, 9);
    assert.equal(reader.requests.length, 3);
    assert.ok(reader.requests.slice(1).every((url) => new URL(url).searchParams.get('uidOrName') === '2'));
});

test('practice history handles empty history and histories with no remaining unsolved problems', async () => {
    for (const pages of [
        [{ rdocs: [], pdict: {} }],
        [{ rdocs: [{ pid: 7 }], pdict: { 7: { docId: 7, title: 'Accepted' } } }, { rdocs: [], pdict: {} }],
    ]) {
        const reader = historyReader(pages, [7]);
        assert.equal(await reader.read('/record?uidOrName=2', '/user/2', new AbortController().signal, () => {}), undefined);
    }
});

test('difficulty cells cover all eight requested intervals without changing the stored values', () => {
    const source = readFileSync(resolve(packageRoot, 'templates/partials/problem_list.html'), 'utf8');
    const cell = source.split('\n').find((line) => line.includes('data-difficulty='));
    const assignment = source.split('\n').find((line) => line.includes('set difficulty ='));
    for (const [pdoc, expected] of [[{ difficulty: 0 }, 0], [{}, 0], [{ difficulty: 5 }, 5]]) {
        const context = { ...fixture(), pdoc: { nSubmit: 1, nAccept: 1, ...pdoc }, lib: { difficulty: () => 10 } };
        assert.match(environment.renderString(assignment + cell, context), new RegExp(`>${expected}</td>`));
    }
    for (const [difficulty, expected] of [[0, '0'], [0.5, '0'], [1, '1-2'], [2, '1-2'], [3, '3-4'], [4, '3-4'],
        [5, '5'], [6, '6-8'], [8, '6-8'], [9, '9'], [10, '10'], [11, '11+']]) {
        assert.ok(environment.renderString(cell, { ...fixture(), difficulty }).includes(`data-difficulty="${expected}"`));
    }
});

test('difficulty colors remain readable on both themes and the table hover surface', () => {
    const luminance = (hex) => {
        const digits = hex.slice(1);
        const expanded = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
        return expanded.match(/../g).map((value) => Number.parseInt(value, 16) / 255)
            .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
            .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    };
    for (const [name, theme] of Object.entries(themes)) {
        for (const [key, value] of Object.entries(theme.colors).filter(([token]) => token.startsWith('--lc-difficulty-'))) {
            for (const background of ['--lc-background', '--lc-surface', '--lc-hover-background']) {
                const levels = [luminance(value), luminance(theme.colors[background])].sort((left, right) => left - right);
                const contrast = (levels[1] + 0.05) / (levels[0] + 0.05);
                assert.ok(contrast >= 4.5, `${name} ${key} on ${background}: ${contrast}`);
            }
        }
    }
});

test('library grids merge long labels, category bubbles close by keyboard, and narrow rows omit fields in order', async () => {
    const bundle = buildSync({
        entryPoints: [resolve(packageRoot, 'frontend/library.ts')], bundle: true, write: false,
        format: 'iife', globalName: 'LibraryUI',
    }).outputFiles[0].text;
    const statusModule = { exports: {} };
    runInNewContext(buildSync({
        entryPoints: [resolve(packageRoot, '../common/status.ts')], bundle: true, write: false, format: 'cjs',
    }).outputFiles[0].text, { module: statusModule, exports: statusModule.exports });
    const context = fixture();
    context.model.builtin = statusModule.exports;
    context.STATUS = statusModule.exports.STATUS;
    context.lib = { difficulty: () => 5 };
    context.utils = { buildQueryString: () => '', status: statusModule.exports };
    context.psdict = { 1: { rid: 'record', score: 100, status: context.STATUS.STATUS_ACCEPTED },
        2: { rid: 'failed', score: 100, status: context.STATUS.STATUS_WRONG_ANSWER } };
    context.pdocs = [1, 2].map((docId) => ({ docId, pid: docId === 1 ? '123456' : 'P2',
        title: 'A long problem name with no line breaks', tag: ['A long tag with no truncation'], nSubmit: 3, nAccept: docId, difficulty: 5 }));
    const table = environment.render('partials/problem_list.html', context);
    context.ui.getNodes = () => ['problem_main', 'training_main', 'contest_main', 'discussion_main']
        .map((name) => ({ name, args: {}, checker: () => true, displayName: name }));
    const features = environment.render('copylc/features.html', context);
    const chinese = { ...load(readFileSync(resolve(packageRoot, '../ui-default/locales/zh.yaml'), 'utf8')),
        ...load(readFileSync(resolve(packageRoot, 'locales/zh.yaml'), 'utf8')) };
    const chineseFeatures = environment.render('copylc/features.html', { ...context, _: (key) => chinese[key] || key });
    const searchField = environment.renderString(
        '{% import "copylc/search-field.html" as search_field with context %}{{ search_field.render(qs, library=true) }}', context,
    );
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        const states = new Set();
        let merged = false;
        for (const width of [1440, 1100, 768, 390, 320, 160]) {
            await page.setViewportSize({ width, height: 900 });
            await page.emulateMedia({ reducedMotion: width === 160 ? 'reduce' : 'no-preference' });
            await page.setContent(`<html class="copylc-ui hasjs page--problem_main"><style>
                .section__table-container { overflow: hidden; overflow-x: auto; }
                .search > div { position: absolute; right: 170px; top: 10px; }
                input[type="search"] { box-sizing: content-box; }
                ${styles}
                .display-mode .display-mode-hide { display: none; }
                .record-status--icon { width: 1.15em; } .record-status--icon::before { content: '✓'; }
                .copylc-library__main { min-height: 240vh; }
                </style><body><main class="main"><div class="copylc-library">
                <div class="copylc-library__toolbar"><button data-copylc-library-open="categories">Categories</button>
                <button data-copylc-library-open="tools">Tools</button></div>
                <aside data-copylc-library-panel="categories"><div class="copylc-library__sticky">
                <nav class="copylc-library-categories" data-copylc-library-categories>
                <details><summary>Group</summary><div class="copylc-library-category-bubble" popover="auto">
                <a data-copylc-category="long" href="http://practice.test/p?q=category:long">A long subcategory label</a></div></details>
                <a data-copylc-category="wide" href="http://practice.test/p">A wide category label</a>
                <a data-copylc-category="short" href="http://practice.test/p">Short</a>
                <a data-copylc-category="fill" href="http://practice.test/p">Fit</a></nav></div></aside>
                <div class="copylc-library__main display-mode">
                <div class="copylc-feature-strip">${width === 160 ? chineseFeatures : features}</div>
                <form class="search">${searchField}
                <select name="sort"><option>default</option></select></form>
                <div class="section__table-container">${table}</div></div>
                <aside data-copylc-library-panel="tools"><div class="copylc-library__sticky">History</div></aside>
                </div></main><dialog id="copylc-library-dialog" class="copylc-library-dialog"><header>
                <h2 id="copylc-library-dialog-title"></h2><button data-copylc-library-close>Close</button></header>
                <div class="copylc-library-dialog__body"></div></dialog></body></html>`);
            await page.addScriptTag({ content: bundle });
            await page.evaluate(() => {
                window.libraryReveals = [];
                window.libraryNativeAnimate ||= Element.prototype.animate;
                const animate = window.libraryNativeAnimate;
                Element.prototype.animate = function (keyframes, options) {
                    if (this.matches('.copylc-library-item')) window.libraryReveals.push({ keyframes, options });
                    return animate.call(this, keyframes, options);
                };
            });
            await page.evaluate(() => window.LibraryUI.initializeLibrary());
            await page.waitForFunction(() => document.querySelector('.data-table').hasAttribute('data-copylc-library-hide'));
            const geometry = await page.locator('.data-table').first().evaluate((node) => ({
                width: node.getBoundingClientRect().width, available: node.parentElement.clientWidth,
                hidden: node.dataset.copylcLibraryHide, scroll: document.documentElement.scrollWidth, viewport: innerWidth,
                cells: [...node.querySelectorAll('thead th')].filter((cell) => cell.getClientRects().length).map((cell) => ({
                    text: cell.textContent.trim(), width: cell.getBoundingClientRect().width, font: getComputedStyle(cell).fontSize,
                })),
                overflow: [...document.body.querySelectorAll('*')].filter((element) => element.getClientRects().length
                    && element.getBoundingClientRect().right > innerWidth + 1).map((element) => ({
                    tag: element.tagName, className: element.className, right: element.getBoundingClientRect().right,
                })),
            }));
            assert.ok(geometry.width <= geometry.available + 1 && geometry.scroll <= geometry.viewport + 1, JSON.stringify({ width, geometry }));
            assert.equal(await page.locator('article.copylc-library-item').count(), 2);
            const items = await page.locator('.copylc-library-item').evaluateAll((nodes) => nodes.map((node) => ({
                top: node.getBoundingClientRect().top, bottom: node.getBoundingClientRect().bottom,
                rows: node.querySelectorAll('tbody tr[data-pid]').length,
            })));
            assert.ok(items.every((item) => item.rows === 1) && items[1].top > items[0].bottom, JSON.stringify(items));
            const reveals = await page.evaluate(() => window.libraryReveals);
            if (width === 160) assert.equal(reveals.length, 0);
            else {
                assert.equal(reveals.length, 2);
                assert.ok(reveals[1].options.delay > reveals[0].options.delay);
                assert.deepEqual(reveals[0].keyframes, [{ opacity: 0 }, { opacity: 1 }]);
            }
            const searchGeometry = await page.locator('.copylc-library-search-field').evaluate((node) => {
                const input = node.querySelector('.copylc-library-search-editor').getBoundingClientRect();
                const button = node.querySelector('button[type="submit"]').getBoundingClientRect();
                return { inputCenter: { x: input.right - input.height / 2, y: input.top + input.height / 2 },
                    buttonCenter: { x: button.left + button.width / 2, y: button.top + button.height / 2 },
                    circular: Math.abs(button.width - button.height) };
            });
            assert.ok(Math.abs(searchGeometry.inputCenter.x - searchGeometry.buttonCenter.x) <= 1
                && Math.abs(searchGeometry.inputCenter.y - searchGeometry.buttonCenter.y) <= 1
                && searchGeometry.circular <= 1, JSON.stringify({ width, searchGeometry }));
            const containers = await page.locator('.copylc-feature-strip, .section__table-container')
                .evaluateAll((nodes) => nodes.map((node) => ({ width: node.clientWidth, scroll: node.scrollWidth,
                    overflow: getComputedStyle(node).overflowX })));
            assert.ok(containers.every((node) => node.scroll <= node.width && !['auto', 'scroll'].includes(node.overflow)),
                JSON.stringify({ width, containers }));
            const cards = await page.locator('.copylc-feature').evaluateAll((nodes) => nodes.map((node) => ({
                top: node.offsetTop, overflow: getComputedStyle(node).overflowX,
                labels: [...node.querySelectorAll(':scope > :is(strong, span)')].map((label) => {
                    const range = document.createRange();
                    range.selectNodeContents(label);
                    return { width: range.getBoundingClientRect().width, available: label.clientWidth,
                        whiteSpace: getComputedStyle(label).whiteSpace, ellipsis: getComputedStyle(label).textOverflow };
                }),
            })));
            assert.ok(new Set(cards.map((card) => card.top)).size <= 2, JSON.stringify({ width, cards }));
            assert.ok(cards.every((card) => !['auto', 'scroll'].includes(card.overflow)), JSON.stringify({ width, cards }));
            assert.ok(cards.flatMap((card) => card.labels).every((label) => label.width <= label.available + 1
                && label.whiteSpace === 'nowrap' && label.ellipsis !== 'ellipsis'), JSON.stringify({ width, cards }));
            states.add(geometry.hidden);
            for (const selector of ['.copylc-library-problem b', '.col--status__text', 'td.col--difficulty']) {
                for (const node of await page.locator(selector).all()) assert.ok(await node.isVisible(), selector);
            }
            if (width > 1150) {
                const rail = page.locator('[data-copylc-library-panel="categories"] > div');
                const before = await rail.boundingBox();
                await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
                assert.deepEqual(await rail.boundingBox(), before);
                await page.evaluate(() => window.scrollTo(0, 0));
            } else {
                await page.locator('[data-copylc-library-open="categories"]').click();
            }
            const summary = page.locator('[data-copylc-library-categories] summary');
            await summary.press('Enter');
            const bubble = page.locator('.copylc-library-category-bubble');
            await bubble.waitFor({ state: 'visible' });
            const link = bubble.locator('a');
            const opening = await bubble.evaluate(async (node) => {
                const animations = node.getAnimations();
                await Promise.all(animations.map((animation) => animation.finished));
                return animations.map((animation) => animation.transitionProperty);
            });
            assert.ok(opening.includes('scale'));
            const linkBox = await link.boundingBox();
            const bubbleBox = await bubble.boundingBox();
            assert.ok(linkBox.width >= 44 && linkBox.width < bubbleBox.width);
            await link.focus();
            await link.press('Escape');
            const closing = await bubble.evaluate((node) => {
                const scale = node.getAnimations().find((animation) => animation.transitionProperty === 'scale');
                return { state: node.matches(':popover-open'), frames: scale?.effect.getKeyframes().map((entry) => entry.scale),
                    display: getComputedStyle(node).display, overlay: getComputedStyle(node).overlay };
            });
            assert.deepEqual(closing, { state: false, frames: ['1', '0.88'], display: 'flex', overlay: 'auto' });
            await bubble.waitFor({ state: 'hidden' });
            assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
            const buttons = await page.locator('[data-copylc-library-categories] > a').evaluateAll((nodes) => nodes.map((node) => ({
                scroll: node.scrollWidth, width: node.clientWidth, whiteSpace: getComputedStyle(node).whiteSpace,
                span: getComputedStyle(node).gridColumnStart,
            })));
            assert.ok(buttons.every((button) => button.scroll <= button.width + 1 && button.whiteSpace === 'nowrap'), JSON.stringify(buttons));
            merged ||= buttons.some((button) => button.span === 'span 2');
            const grid = await page.locator('[data-copylc-library-categories]').evaluate((node) => ({
                flow: getComputedStyle(node).gridAutoFlow,
                short: node.querySelector('[data-copylc-category="short"]').getBoundingClientRect().top,
                fill: node.querySelector('[data-copylc-category="fill"]').getBoundingClientRect().top,
                wide: node.querySelector('[data-copylc-category="wide"]').getBoundingClientRect().top,
                wideSpan: getComputedStyle(node.querySelector('[data-copylc-category="wide"]')).gridColumnStart,
                parent: node.querySelector('details').getBoundingClientRect().top,
                parentSpan: getComputedStyle(node.querySelector('details')).gridColumnStart,
            }));
            assert.ok(grid.flow.includes('dense'));
            if (grid.wideSpan === 'span 2' && grid.parentSpan === 'span 1') {
                assert.equal(grid.short, grid.parent, JSON.stringify(grid));
            }
        }
        assert.ok(states.has('0') && states.has('3'), JSON.stringify([...states]));
        assert.ok(merged);
    } finally { await browser.close(); }
});

test('configured category labels translate all built-in values while preserving filter keys and custom names', () => {
    const builtin = readFileSync(resolve(packageRoot, '../hydrooj/src/model/builtin.ts'), 'utf8').replaceAll('\r\n', '\n');
    const categories = runInNewContext(`(${builtin.split('export const CATEGORIES = ')[1].split('\n};')[0]}\n})`);
    const names = [...new Set([...Object.keys(categories), ...Object.values(categories).flat()])];
    assert.equal(names.length, 138);
    environment.addFilter('parseYaml', load);
    for (const language of ['en', 'zh', 'zh_TW', 'ko']) {
        const translations = load(readFileSync(resolve(packageRoot, `locales/${language}.yaml`), 'utf8'));
        for (const name of names) assert.equal(typeof translations[`copylc.category.${name}`], 'string', `${language}: ${name}`);
        const context = fixture();
        context._ = (key) => translations[key] || key;
        context.handler.ctx = { setting: { get: () => '动态规划: [背包]\n贪心: []\nCustom label: []' } };
        const html = environment.render('copylc/library-categories.html', context);
        assert.ok(html.includes(`>${translations['copylc.category.动态规划']}</summary>`));
        assert.ok(html.includes(`data-copylc-category="背包">${translations['copylc.category.背包']}</a>`));
        assert.ok(html.includes('data-copylc-category="Custom label">Custom label</a>'));
    }
});

test('signed-in history shows two direct problem links, supports retry, and omits requests for guests', async () => {
    const bundle = buildSync({
        entryPoints: [resolve(packageRoot, 'frontend/library-history.ts')], bundle: true, write: false,
        format: 'iife', globalName: 'LibraryHistory', alias: { '@hydrooj/ui-default': resolve(packageRoot, 'frontend/api.ts') },
    }).outputFiles[0].text;
    const browser = await launchBrowser();
    try {
        for (const signedIn of [true, false]) {
            const page = await browser.newPage();
            const context = fixture({ signedIn });
            context.url = (name, args) => name === 'record_main' ? '/record?uidOrName=501'
                : name === 'user_detail' ? `/user/${args.uid}` : '/login';
            const panel = environment.render('copylc/library-history.html', context);
            const longTitle = 'A long practice problem title '.repeat(12);
            let failed = signedIn;
            let requests = 0;
            await page.route('http://practice.test/**', async (route) => {
                const url = new URL(route.request().url());
                if (url.pathname === '/p') {
                    await route.fulfill({ contentType: 'text/html', body: `<html class="copylc-ui"><style>${styles}</style>
                        <form id="searchForm" action="/p"></form><aside style="width:240px">${panel}</aside></html>` });
                    return;
                }
                requests++;
                if (failed) {
                    failed = false;
                    await route.fulfill({ status: 503, body: 'Unavailable' });
                    return;
                }
                const data = url.pathname === '/user/501' ? { pdocs: [{ docId: 7 }] }
                    : { rdocs: [{ pid: 7 }, { pid: 9 }], pdict: { 7: { docId: 7, title: 'Accepted' },
                        9: { docId: 9, title: longTitle } } };
                await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
            });
            await page.goto('http://practice.test/p');
            const slots = page.locator('[data-copylc-library-latest], [data-copylc-library-unresolved]');
            const initialHeights = await slots.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
            await page.evaluate(() => { window.HydroExports = { i18n: (key) => key }; });
            await page.addScriptTag({ content: bundle });
            await page.evaluate(() => window.LibraryHistory.initializeLibraryHistory());
            if (signedIn) {
                const retry = page.locator('[data-copylc-library-retry]');
                await retry.waitFor({ state: 'visible' });
                await retry.focus();
                await page.keyboard.press('Enter');
                const unresolved = page.locator('[data-copylc-library-unresolved] a');
                await unresolved.waitFor();
                assert.equal(await unresolved.getAttribute('href'), 'http://practice.test/p/9');
                assert.equal(await unresolved.getAttribute('title'), `9 · ${longTitle}`);
                const geometry = await unresolved.evaluate((node) => ({
                    whiteSpace: getComputedStyle(node).whiteSpace, overflow: getComputedStyle(node).textOverflow,
                    width: node.clientWidth, scroll: node.scrollWidth, height: node.getBoundingClientRect().height,
                    line: Number.parseFloat(getComputedStyle(node).lineHeight),
                }));
                assert.equal(geometry.whiteSpace, 'nowrap');
                assert.equal(geometry.overflow, 'ellipsis');
                assert.ok(geometry.scroll > geometry.width && geometry.height >= 44 && geometry.height < geometry.line * 3,
                    JSON.stringify(geometry));
                assert.deepEqual(await slots.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height)), initialHeights);
                await unresolved.focus();
                await page.keyboard.press('Tab');
                await page.keyboard.press('Shift+Tab');
                assert.equal(await unresolved.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                assert.ok(await unresolved.evaluate((node) => Number.parseFloat(getComputedStyle(node).outlineOffset) < 0));
                assert.equal(await page.locator('[data-copylc-library-latest] a').getAttribute('href'), 'http://practice.test/p/7');
                assert.equal(await retry.isVisible(), false);
                assert.equal(requests, 3);
            } else {
                assert.equal(await page.locator('[data-copylc-library-history]').count(), 0);
                assert.equal(await page.locator('a[href="/login"]').count(), 1);
                assert.equal(requests, 0);
            }
            await page.close();
        }
    } finally { await browser.close(); }
});
