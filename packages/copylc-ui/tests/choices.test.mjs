import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build, buildSync } from 'esbuild';
import { test } from 'node:test';
import nunjucks from 'nunjucks';
import { environment, launchBrowser, packageRoot, root, styles } from './helpers.mjs';

const require = createRequire(import.meta.url);
const jquery = readFileSync(require.resolve('jquery'), 'utf8');
const bundle = buildSync({
    entryPoints: [resolve(packageRoot, 'frontend/choices.ts')], bundle: true, write: false, format: 'iife', globalName: 'ChoicesTest',
    alias: { '@hydrooj/ui-default': resolve(packageRoot, 'frontend/api.ts') },
}).outputFiles[0].text;
const { contentLanguage, contentObject, selectStatement } = await import(`data:text/javascript;base64,${Buffer.from(buildSync({
    entryPoints: [resolve(packageRoot, 'rendering/content.ts')], bundle: true, write: false, format: 'esm',
}).outputFiles[0].text).toString('base64')}`);

test('statement fragments keep one language bar and preserve contest and file selection', () => {
    const renderer = new nunjucks.Environment(new nunjucks.FileSystemLoader(resolve(packageRoot, 'templates')));
    renderer.addGlobal('typeof', (value) => typeof value);
    renderer.addFilter('selectStatement', selectStatement);
    renderer.addFilter('statementRender', ({ selected }, problem, contest) => {
        assert.equal(contest, 'test-contest');
        return selected.content;
    });
    const fragment = renderer.render('partials/problem_description.html', {
        stmtLangs: ['en', 'zh'], activeLang: 'en', stmtFiles: ['other.md'], _: () => 'zh',
        statements: [
            { lang: 'en', name: 'other.md' }, { lang: 'zh', name: 'first.md' },
            { lang: 'zh', name: 'second.md', content: 'Selected statement' },
        ],
        handler: { ctx: { i18n: { get: (_key, value) => value } }, request: { query: { file: 'second.md', tid: 'test-contest' } } },
        pdoc: { docId: 1, data: ['test'], config: {} }, tdoc: { docId: 'test-contest', docType: 1 },
        model: { document: { TYPE_CONTEST: 1 } },
    });
    assert.equal(fragment.match(/copylc-problem-languages/g)?.length, 1);
    assert.match(fragment, /Selected statement/);
    assert.match(fragment, /lang=en&amp;tid=test-contest/);
    assert.match(fragment, /statement-file-tab tab--active[^>]*lang=zh&amp;file=second\.md/);
    assert.doesNotMatch(fragment, /other\.md/);
});

function languageSelector(content, language) {
    return environment.render('copylc/problem-languages.html', {
        langs: Object.keys(content), preferredLang: contentLanguage(JSON.stringify(content), language),
        pdoc: { pid: 'P1000' }, _: (text) => text,
        handler: { ctx: { i18n: { get: (_key, value) => ({ en: 'English', zh: '中文' })[value] || value } } },
    });
}

test('problem languages select the effective locale, preserve source order and hide zero or one copy', async () => {
    const content = JSON.stringify({ en: 'English statement', zh: '中文题面' });
    assert.equal(contentLanguage(content, 'zh'), 'zh');
    assert.equal(contentObject(content)[contentLanguage(content, 'zh')], '中文题面');
    assert.equal(contentLanguage(content, 'missing'), 'en');
    assert.equal(contentLanguage(JSON.stringify(Object.fromEntries([['en', 'English'], ['zh_TW', '繁體中文']])), 'zh'), 'en');
    assert.equal(contentLanguage(JSON.stringify({ zh: '中文题面', en: 'English statement' }), 'missing'), 'zh');
    assert.equal(contentLanguage(content, undefined), 'en');
    assert.equal(contentLanguage('Plain statement', 'zh'), undefined);
    assert.equal(contentLanguage('{}', 'zh'), undefined);
    assert.equal(languageSelector({ zh: '中文题面' }, 'zh').trim(), '');
    assert.equal(languageSelector({}, 'zh').trim(), '');
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        await page.setContent(languageSelector(contentObject(content), 'zh'));
        assert.deepEqual(await page.locator('[data-lang]').evaluateAll((nodes) => nodes.map((node) => node.dataset.lang)), ['en', 'zh']);
        assert.equal(await page.locator('[aria-selected="true"]').getAttribute('data-lang'), 'zh');
        assert.equal(await page.locator('[tabindex="0"]').count(), 1);
        await page.setContent(languageSelector(contentObject(content), 'missing'));
        assert.equal(await page.locator('[aria-selected="true"]').getAttribute('data-lang'), 'en');
        const copies = Object.fromEntries([['en', 'English'], ['zh', '中文'], ['zh_TW', '繁體中文'], ['ko', '한국어']]);
        await page.setContent(`<html class="copylc-ui"><style>${styles}</style><body>
            ${languageSelector(copies, 'zh')}</body></html>`);
        assert.equal(await page.locator('[data-lang]').count(), 4);
        const expanded = await page.locator('.section__tab-header').boundingBox();
        await page.setContent(`<html class="copylc-ui"><style>${styles}</style><body>
            ${languageSelector({ en: 'English', zh: '中文' }, 'zh')}</body></html>`);
        const compact = await page.locator('.section__tab-header').boundingBox();
        assert.ok(compact.width < expanded.width);
        await page.setViewportSize({ width: 160, height: 450 });
        await page.setContent(`<html class="copylc-ui"><style>${styles}</style><body>
            ${languageSelector(copies, 'zh')}</body></html>`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    } finally { await browser.close(); }
});

test('problem language rail fits its options and keeps the animated marker aligned inside its border', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setContent(`<html class="copylc-ui theme--light"><style>${styles}</style><body>
            ${languageSelector({ en: 'English', zh: '中文' }, 'zh')}</body></html>`);
        await page.addScriptTag({ content: jquery });
        await page.evaluate(() => {
            window.HydroExports = { $: window.$ };
            window.$('[data-lang]').on('click', (event) => {
                event.preventDefault();
                window.$('[data-lang]').removeClass('tab--active');
                window.$(event.currentTarget).addClass('tab--active');
            });
        });
        await page.addScriptTag({ content: bundle });
        await page.evaluate(() => window.ChoicesTest.initializeChoices());
        const measure = () => page.evaluate(async () => {
            await new Promise(requestAnimationFrame);
            const header = document.querySelector('.section__tab-header');
            const marker = header.querySelector('.copylc-choice-indicator');
            await Promise.all(marker.getAnimations().map((animation) => animation.finished.catch(() => {})));
            const active = header.querySelector('[aria-selected="true"]');
            return { header: header.getBoundingClientRect().toJSON(), marker: marker.getBoundingClientRect().toJSON(),
                active: active.getBoundingClientRect().toJSON(), border: getComputedStyle(header).borderLeftWidth,
                overflow: document.documentElement.scrollWidth > innerWidth };
        });
        const initial = await measure();
        assert.equal(initial.border, '1px');
        assert.ok(initial.header.width < 288);
        assert.ok(Math.abs(initial.marker.left - initial.active.left) < 0.5);
        assert.ok(Math.abs(initial.marker.top - initial.active.top) < 0.5);
        await page.locator('[data-lang="en"]').click();
        const moving = await page.locator('.copylc-choice-indicator').evaluate((node) => node.getAnimations().map((animation) => ({
            duration: animation.effect.getTiming().duration, frames: animation.effect.getKeyframes(),
        })));
        assert.ok(moving.some((animation) => animation.duration > 0 && animation.frames[0].transform !== animation.frames[1].transform));
        const switched = await measure();
        assert.equal(switched.header.width, initial.header.width);
        assert.ok(Math.abs(switched.marker.left - switched.active.left) < 0.5);
        assert.ok(Math.abs(switched.marker.width - switched.active.width) < 0.5);
        await page.locator('[data-lang="en"]').focus();
        await page.keyboard.press('End');
        await page.keyboard.press('Home');
        await page.keyboard.press('End');
        const rapid = await measure();
        assert.ok(Math.abs(rapid.marker.left - rapid.active.left) < 0.5);
        assert.equal(rapid.overflow, false);
        assert.notEqual(await page.locator('[aria-selected="true"]').evaluate((node) => getComputedStyle(node).outlineStyle), 'none');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
        await measure();
        await page.keyboard.press('Home');
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const reduced = await page.locator('.copylc-choice-indicator').evaluate((node) => ({
            animations: node.getAnimations().map((animation) => ({
                transition: animation instanceof CSSTransition, duration: animation.effect.getTiming().duration,
            })),
            language: document.querySelector('[aria-selected="true"]').dataset.lang,
        }));
        assert.equal(reduced.language, 'en');
        assert.ok(reduced.animations.every(({ transition, duration }) => transition && duration <= 0.01), JSON.stringify(reduced));
        await measure();
        assert.equal(await page.locator('.copylc-choice-indicator').evaluate((node) => node.getAnimations().length), 0);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
const tabs = (await build({
    entryPoints: [resolve(root, 'packages/ui-default/components/tab/Tab.js')], bundle: true, write: false, format: 'iife', globalName: 'HydroTabTest',
    alias: { jquery: require.resolve('jquery'), vj: resolve(root, 'packages/ui-default') },
    plugins: [{ name: 'existing-jquery', setup(builder) {
        builder.onResolve({ filter: /^jquery$/ }, () => ({ path: 'jquery', namespace: 'existing-jquery' }));
        builder.onLoad({ filter: /.*/, namespace: 'existing-jquery' }, () => ({ contents: 'module.exports = window.$;' }));
    } }],
})).outputFiles[0].text;

test('real Hydro tabs animate selection, fade downward, resize both ways and accept rapid keyboard changes', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setContent(`<html class="copylc-ui theme--light"><head><style>${styles}</style></head><body>
            <section class="copylc-profile__tabs section"><div class="section__tab-container"><ul class="section__tabs">
            ${['One', 'Second long heading', 'Three'].map((label, index) => `<li class="section__tab-item">
              <h2 class="section__tab-title">${label}</h2><div class="section__tab-main">
              <div style="height:${100 + index * 160}px"><a href="#target">Content ${index}</a></div></div></li>`).join('')}
            </ul></div></section><p id="below">Following content</p></body></html>`);
        await page.addScriptTag({ content: jquery });
        await page.addScriptTag({ content: tabs });
        await page.evaluate(() => {
            window.HydroTabTest.default.initAll();
            window.HydroTabTest.default.initEventListeners();
            window.HydroExports = { $: window.$ };
        });
        await page.addScriptTag({ content: bundle });
        await page.evaluate(() => window.ChoicesTest.initializeChoices());
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const sample = async (index) => page.evaluate(async (target) => {
            const container = document.querySelector('.section__tab-container');
            const content = container.querySelector('.copylc-tab-content');
            const marker = container.querySelector('.copylc-choice-indicator');
            const before = content.getBoundingClientRect().height;
            window.$(container).data('vjTabInstance').switchToTab(target);
            const animations = content.getAnimations({ subtree: true });
            for (const animation of animations) {
                animation.pause();
                animation.currentTime = animation.effect.getTiming().duration / 2;
            }
            const selected = container.querySelectorAll('[role="tab"]')[target];
            const incoming = content.children[target];
            const frames = incoming.getAnimations()[0].effect.getKeyframes();
            const middle = content.getBoundingClientRect().height;
            const selectedBounds = selected.getBoundingClientRect().toJSON();
            for (const animation of [...animations, ...marker.getAnimations()]) animation.finish();
            await Promise.all(animations.map((animation) => animation.finished.catch(() => {})));
            await new Promise(requestAnimationFrame);
            return { before, middle, after: content.getBoundingClientRect().height,
                selectedBounds, marker: marker.getBoundingClientRect().toJSON(), frames,
                overflow: document.documentElement.scrollWidth > innerWidth,
                remainingHeight: content.style.height,
                hidden: [...content.children].filter((element) => element.inert).length };
        }, index);
        const expanded = await sample(2);
        assert.ok(expanded.before < expanded.middle && expanded.middle < expanded.after);
        assert.equal(expanded.frames[0].opacity, '0');
        assert.match(expanded.frames[0].transform, /translateY/);
        assert.equal(expanded.remainingHeight, '');
        assert.equal(expanded.hidden, 2);
        assert.equal(expanded.overflow, false);
        assert.ok(Math.abs(expanded.marker.left - expanded.selectedBounds.left) < 1);
        const collapsed = await sample(0);
        assert.ok(collapsed.before > collapsed.middle && collapsed.middle > collapsed.after);
        await page.locator('[role="tab"]').first().focus();
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('End');
        await page.keyboard.press('Home');
        await page.waitForFunction(() => !document.querySelector('.copylc-tab-changing'));
        assert.equal(await page.locator('[role="tab"][aria-selected="true"]').textContent(), 'One');
        assert.equal(await page.evaluate(() => document.activeElement.textContent), 'One');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.keyboard.press('End');
        assert.equal(await page.locator('.copylc-tab-content').evaluate((element) => element.getAnimations({ subtree: true }).length), 0);
        await page.setViewportSize({ width: 320, height: 900 });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});

test('editor language segments retain existing handlers and nested menus select only their own active link', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 768, height: 900 } });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setContent(`<html class="copylc-ui theme--light"><head><style>${styles}</style></head><body>
            <div class="section__tab-container"><ul class="section__tab-header">
            <li class="section__tab-header-item tab--active" data-lang="en">English</li>
            <li class="section__tab-header-item" data-lang="zh">中文</li></ul></div>
            <div><textarea data-editor></textarea></div>
            <ul class="menu" id="outer"><li><a class="menu__link">Parent</a><ul class="menu" id="inner">
            <li><a class="menu__link active">Child</a></li></ul></li></ul></body></html>`);
        await page.addScriptTag({ content: jquery });
        await page.evaluate(() => {
            window.HydroExports = { $: window.$ };
            window.languageCalls = 0;
            window.$('[data-lang]').on('click', (event) => {
                window.$('[data-lang]').removeClass('tab--active');
                window.$(event.currentTarget).addClass('tab--active');
                window.$('textarea[data-editor]').val(window.$(event.currentTarget).attr('data-lang'));
                window.languageCalls++;
            });
        });
        await page.addScriptTag({ content: bundle });
        await page.evaluate(() => window.ChoicesTest.initializeChoices());
        await page.locator('[data-lang="zh"]').click();
        await page.waitForFunction(() => document.querySelector('textarea[data-editor]').value === 'zh');
        assert.equal(await page.evaluate(() => window.languageCalls), 1);
        await page.locator('[data-lang="zh"]').focus();
        await page.keyboard.press('Home');
        await page.waitForFunction(() => document.querySelector('textarea[data-editor]').value === 'en');
        assert.equal(await page.evaluate(() => window.languageCalls), 2);
        assert.equal(await page.locator('#outer > .copylc-choice-indicator').count(), 0);
        assert.equal(await page.locator('#inner > .copylc-choice-indicator').count(), 1);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.keyboard.press('End');
        assert.equal(await page.locator('textarea[data-editor]').inputValue(), 'zh');
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
        assert.equal(await page.locator('.copylc-choice-indicator').count(), 0);
        assert.equal(await page.locator('.copylc-choice-editor').count(), 0);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
