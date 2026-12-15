import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { test } from 'node:test';
import { environment, fixture, launchBrowser, packageRoot, styles } from './helpers.mjs';

export function cardFixture(signedIn = true) {
    const statusModule = { exports: {} };
    runInNewContext(buildSync({ entryPoints: [resolve(packageRoot, '../common/status.ts')], bundle: true,
        write: false, format: 'cjs' }).outputFiles[0].text, { module: statusModule, exports: statusModule.exports });
    const context = fixture({ signedIn });
    context.model.builtin = statusModule.exports;
    context.STATUS = statusModule.exports.STATUS;
    context.handler.args = { domainId: 'system' };
    context.lib = { difficulty: () => 5 };
    context.utils = { buildQueryString: () => '', status: statusModule.exports };
    context.psdict = {};
    context.bestScores = {};
    context.pdocs = Array.from({ length: 8 }, (_, index) => {
        const docId = index + 1;
        if (index !== 2) {
            context.psdict[docId] = { rid: `record-${docId}`, score: index ? 60 : 100,
                status: index ? context.STATUS.STATUS_WRONG_ANSWER : context.STATUS.STATUS_ACCEPTED };
            context.bestScores[`system/${docId}`] = { _id: `best-${docId}`, domainId: 'system', score: index ? 90 : 100,
                status: index ? context.STATUS.STATUS_WRONG_ANSWER : context.STATUS.STATUS_ACCEPTED };
        }
        return { docId, domainId: 'system', pid: `P${1000 + index}`, difficulty: [0, 2, 4, 5, 8, 9, 10, 11][index],
            title: index === 1 ? '题名应当在三行之后省略'.repeat(20) : 'A+B Problem', nAccept: 182, nSubmit: 1000,
            tag: index === 2 ? ['DP'] : ['A tag that cannot fit inside a small card at all',
                'DP', '图论', '搜索', '树', '排序', '贪心', 'Math', 'Graph Theory', '递归', '字符串', '枚举'] };
    });
    return context;
}

test('card scores reference the best record while detailed rows keep the Hydro status', () => {
    const context = cardFixture();
    context.url = (name, args) => name === 'record_detail' ? `/record/${args.rid}` : `/${name}`;
    const html = environment.render('partials/problem_list.html', context);
    assert.match(html, /data-record-url="\/record\/best-2"/);
    assert.match(html, /href="\/record\/record-2"/);
    assert.match(html, /<span>90<\/span>/);
});

const bundle = buildSync({ entryPoints: [resolve(packageRoot, 'frontend/library.ts')], bundle: true,
    write: false, format: 'iife', globalName: 'LibraryUI' }).outputFiles[0].text;
const main = readFileSync(resolve(packageRoot, 'templates/problem_main.html'), 'utf8');

export function cardFixtureControls(context) {
    const view = main.match(/<select [^>]*\bdata-copylc-library-view\b[^>]*>[\s\S]*?<\/select>/)[0];
    const dialog = main.match(/<dialog id="copylc-library-preview"[\s\S]*?<\/dialog>/)[0];
    return { view: environment.renderString(view, context), dialog: environment.renderString(dialog, context) };
}

test('cards preserve their proportions, fit whole tags in two reserved rows, and preview by keyboard without navigation', async () => {
    const browser = await launchBrowser();
    try {
        for (const theme of ['light', 'dark']) {
            for (const width of [1920, 1440, 768, 390, 320, 160]) {
                const context = cardFixture();
                const controls = cardFixtureControls(context);
                const page = await browser.newPage({ viewport: { width, height: 900 } });
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                await page.route('http://practice.test/p', (route) => route.fulfill({ contentType: 'text/html', body: `
                    <html class="copylc-ui hasjs page--problem_main theme--${theme}" data-mantine-color-scheme="${theme}">
                    <style>${styles}.display-mode .display-mode-hide { display:none; }
                    .record-status--icon::before { content:'✓'; }</style><body><main class="main">
                    <div class="copylc-library"><aside data-copylc-library-panel="categories"><div class="copylc-library__sticky">
                    <nav data-copylc-library-categories></nav></div></aside><div class="copylc-library__main">
                    <div class="copylc-library-content display-mode"><form id="searchForm"><div class="search">
                    <div class="copylc-library-search-field"><input name="q" type="search"></div>
                    <select name="sort"><option>default</option></select>${controls.view}</div></form>
                    ${environment.render('partials/problem_list.html', context)}</div></div>
                    <aside data-copylc-library-panel="tools"><div class="copylc-library__sticky"></div></aside></div></main>
                    <dialog id="copylc-library-dialog"><h2 id="copylc-library-dialog-title"></h2>
                    <button data-copylc-library-close>Close</button><div class="copylc-library-dialog__body"></div></dialog>
                    ${controls.dialog}<script>${bundle}; LibraryUI.initializeLibrary();</script></body></html>` }));
                await page.goto('http://practice.test/p');
                const select = page.locator('select[data-copylc-library-view]');
                assert.equal(await select.inputValue(), 'detailed');
                await select.selectOption('cards');
                await page.waitForFunction(() => document.querySelector('.copylc-library-items').style.gridTemplateColumns.includes('repeat'));
                await page.evaluate(() => document.fonts.ready);
                await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                const geometry = await page.locator('.copylc-library-items').evaluate((list) => ({
                    scroll: document.documentElement.scrollWidth, width: innerWidth, available: list.clientWidth,
                    columns: getComputedStyle(list).gridTemplateColumns.split(' ').length,
                    cards: [...list.querySelectorAll('.copylc-library-item')].map((article) => {
                        const bounds = article.getBoundingClientRect();
                        const card = article.querySelector('.copylc-library-card');
                        const tags = card.querySelector('.copylc-card-tags');
                        const tagBounds = tags.getBoundingClientRect();
                        return { width: bounds.width, height: bounds.height, tagHeight: tagBounds.height,
                            tags: [...tags.querySelectorAll('.problem__tag')].filter((tag) => tag.getClientRects().length)
                                .map((tag) => tag.getBoundingClientRect().toJSON()),
                            title: card.querySelector('.copylc-card-title').getBoundingClientRect().height,
                            titleBottom: card.querySelector('.copylc-card-title').getBoundingClientRect().bottom,
                            scoreTop: card.querySelector('.copylc-card-score').getBoundingClientRect().top,
                            font: Number.parseFloat(getComputedStyle(card).fontSize),
                            tagFont: Number.parseFloat(getComputedStyle(tags).fontSize),
                            divider: getComputedStyle(tags).backgroundImage,
                            padding: Number.parseFloat(getComputedStyle(card).paddingLeft),
                            lineHeight: Number.parseFloat(getComputedStyle(card.querySelector('.copylc-card-title')).lineHeight),
                            tagBounds: tagBounds.toJSON(), color: getComputedStyle(card.querySelector('.copylc-card-title')).color };
                    }),
                }));
                assert.ok(geometry.scroll <= width + 1, JSON.stringify({ theme, width, geometry }));
                if (width >= 390) assert.ok(geometry.columns >= 2, JSON.stringify(geometry));
                if (width === 1920) assert.equal(geometry.columns, 6);
                assert.ok(geometry.cards.every((card) => card.width <= 175 && card.width <= geometry.available + 1));
                assert.ok(geometry.cards.every((card) => Math.abs(card.height - card.width * 1.5) <= 1), JSON.stringify(geometry));
                assert.ok(geometry.cards.every((card) => card.title <= card.lineHeight * 3 + 1));
                assert.ok(geometry.cards.every((card) => card.titleBottom <= card.scoreTop + 1), JSON.stringify(geometry));
                assert.ok(geometry.cards.every((card) => Math.abs(card.tagFont * 1.75 - card.font) < 0.01));
                assert.ok(geometry.cards.every((card) => /linear-gradient\(to right, .*0\), .*0\)\)/.test(card.divider)));
                if (width >= 390) {
                    assert.ok(geometry.cards.every((card) => card.padding > card.tagFont * 0.8), JSON.stringify({ theme, width, geometry }));
                }
                assert.ok(geometry.cards.every((card) => card.tags.every((tag) => tag.left >= card.tagBounds.left - 1
                    && tag.right <= card.tagBounds.right + 1 && tag.bottom <= card.tagBounds.bottom + 1)), JSON.stringify(geometry));
                assert.equal(new Set(geometry.cards.map((card) => card.tagHeight)).size, 1);
                const trigger = page.locator('.copylc-library-item [data-copylc-card-preview]').first();
                await trigger.focus();
                await trigger.press('Enter');
                const preview = page.locator('[data-copylc-library-preview]');
                await preview.waitFor({ state: 'visible' });
                await preview.evaluate((dialog) => Promise.all(dialog.getAnimations().map((animation) => animation.finished.catch(() => {}))));
                const bounds = await preview.boundingBox();
                assert.ok(Math.abs(bounds.height - bounds.width * 1.5) <= 1, JSON.stringify(bounds));
                assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y >= 0 && bounds.y + bounds.height <= 901);
                assert.equal(await preview.locator('.copylc-card-id').textContent(), 'P1000');
                assert.equal(await preview.locator('[data-copylc-card-preview]').count(), 0);
                const previewTags = await preview.locator('.copylc-card-tags').evaluate((area) => {
                    const areaBounds = area.getBoundingClientRect();
                    return [...area.querySelectorAll('.problem__tag')].filter((tag) => tag.getClientRects().length)
                        .every((tag) => {
                            const box = tag.getBoundingClientRect();
                            return box.left >= areaBounds.left - 1 && box.right <= areaBounds.right + 1 && box.bottom <= areaBounds.bottom + 1;
                        });
                });
                assert.equal(previewTags, true);
                await page.keyboard.press('Escape');
                await preview.waitFor({ state: 'hidden' });
                assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
                await page.reload();
                assert.equal(await select.inputValue(), 'cards');
                await select.selectOption('detailed');
                await page.waitForFunction(() => !document.querySelector('.copylc-library-items').style.gridTemplateColumns);
                assert.equal(await page.locator('.copylc-library-item > table').first().isVisible(), true);
                assert.equal(await page.locator('.copylc-library-item > .copylc-library-card').first().isVisible(), false);
                assert.deepEqual(errors, []);
                await page.close();
            }
        }
    } finally { await browser.close(); }
});
