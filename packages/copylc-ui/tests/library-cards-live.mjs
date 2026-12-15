import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { test } from 'node:test';
import { chromium, environment, fixture, packageRoot, root } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const artifacts = resolve(root, '.cache/copylc-library-cards-live');
mkdirSync(artifacts, { recursive: true });
const statusModule = { exports: {} };
runInNewContext(buildSync({ entryPoints: [resolve(packageRoot, '../common/status.ts')], bundle: true,
    write: false, format: 'cjs' }).outputFiles[0].text, { module: statusModule, exports: statusModule.exports });
const previewFixture = fixture();
previewFixture.model.builtin = statusModule.exports;
const displayRecord = new URL('/record/browser-display-only', base).href;
const problemUrl = new URL('/p/P1000', base).href;
const fixtureUrl = previewFixture.url;
previewFixture.url = (name, args) => {
    if (name === 'record_detail') return displayRecord;
    if (name === 'problem_detail') return problemUrl;
    return fixtureUrl(name, args);
};
const previews = Array.from({ length: 8 }, (_, index) => environment.renderString(
    '{% import "components/problem.html" as problem with context %}{% include "copylc/library-card.html" %}', {
        ...previewFixture, difficulty: [0, 2, 4, 5, 8, 9, 10, 11][index],
        pdoc: { docId: 1, pid: 'P1000', title: index === 1 ? '中英文长标题需要截断 Long problem title '.repeat(20) : 'A+B Problem',
            nAccept: 182, nSubmit: 1000, tag: index === 2 ? ['DP'] : ['Long tag that is wider than a small card',
                'DP', '图论', '搜索', '树', '排序', '贪心', 'Graph Theory', '枚举', '字符串', '递归'] },
        bestRecord: index === 2 ? {} : { _id: 'browser-display-only', score: index ? 60 : 100,
            status: index ? statusModule.exports.STATUS.STATUS_WRONG_ANSWER : statusModule.exports.STATUS.STATUS_ACCEPTED },
    }));

async function setSurfaceOpacity(page, value) {
    await page.evaluate((opacity) => {
        const key = 'copylc-ui/component-background-opacity';
        localStorage.setItem(key, String(opacity));
        window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
    }, value);
}

async function background(locator) {
    return locator.evaluate((node) => {
        const color = getComputedStyle(node).backgroundColor;
        const context = document.createElement('canvas').getContext('2d');
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
    });
}

async function checkStar(page, select) {
    const article = page.locator('.copylc-library-item').first();
    const action = await article.locator('.copylc-card-id').evaluate((link) => link.href);
    const submitted = [];
    await page.route(action, (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const params = new URLSearchParams(route.request().postData());
        submitted.push([params.get('operation'), params.get('star')]);
        return route.fulfill({ json: { star: params.get('star') === 'true' } });
    });
    await article.evaluate((node, url) => {
        node.dataset.starAction = url;
        node.dataset.star = 'false';
        node.dataset.copylcStarLabel = '收藏';
        window.HydroExports.$(node.parentElement).trigger('vjContentNew');
    }, action);
    const star = article.locator('.copylc-card-identity .star');
    await star.waitFor();
    await star.focus();
    assert.equal(await star.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
    const placement = await star.evaluate((node) => {
        const button = node.getBoundingClientRect();
        const id = node.closest('.copylc-card-identity').querySelector('.copylc-card-id').getBoundingClientRect();
        return button.left >= id.right - 1 && button.width >= 24 && button.height >= 24;
    });
    assert.equal(placement, true);
    await star.press('Enter');
    await page.waitForFunction(() => document.querySelector('.copylc-card-identity .star')?.getAttribute('aria-pressed') === 'true');
    await select.selectOption('detailed');
    const rowStar = article.locator('.copylc-library-name .star');
    await rowStar.waitFor();
    assert.equal(await rowStar.getAttribute('aria-pressed'), 'true');
    assert.equal(await article.locator('.star-form').count(), 1);
    await rowStar.press('Enter');
    await page.waitForFunction(() => document.querySelector('.copylc-library-name .star')?.getAttribute('aria-pressed') === 'false');
    await select.selectOption('cards');
    await star.waitFor();
    assert.equal(await star.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(submitted, [['star', 'true'], ['star', 'false']]);
}

test('deployed card mode survives search and refresh and previews fit real zoomed viewports', async () => {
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
            assert.equal(await settings.evaluate(() => new Promise((done) => window.chrome.settingsPrivate.getDefaultZoom(done))), zoom);
            for (const theme of ['light', 'dark']) {
                for (const [width, height, caseCount, columns] of [
                    [1920, 1080, 30, 6], [1440, 900, 31, 8], [768, 900, 64, 8],
                    [390, 900, 65, 10], [320, 900, zoom === 1 ? 100 : 101, 10], [900, 390, 6, 6],
                ]) {
                    const page = await context.newPage();
                    await page.setViewportSize({ width, height });
                    const { STATUS } = statusModule.exports;
                    const testCases = [STATUS.STATUS_ACCEPTED, STATUS.STATUS_WRONG_ANSWER, STATUS.STATUS_TIME_LIMIT_EXCEEDED,
                        STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, STATUS.STATUS_RUNTIME_ERROR, STATUS.STATUS_IGNORED]
                        .map((status, index) => ({ id: index + 1, status }));
                    for (let id = testCases.length + 1; id <= caseCount; id++) testCases.push({ id, status: STATUS.STATUS_ACCEPTED });
                    await page.route(displayRecord, (route) => {
                        assert.equal(route.request().method(), 'GET');
                        assert.equal(route.request().headers().accept, 'application/json');
                        return route.fulfill({ json: { rdoc: { testCases } } });
                    });
                    const reduced = zoom === 2 && width === 768;
                    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
                    await page.addInitScript((selected) => {
                        localStorage.setItem('copylc-ui/theme', selected);
                        localStorage.setItem('copylc-ui/navigation-edge', 'top');
                        if (!sessionStorage.getItem('copylc-card-visit')) {
                            localStorage.setItem('copylc-ui/library-view', 'detailed');
                            sessionStorage.setItem('copylc-card-visit', '1');
                        }
                        window.previewAnimations = [];
                        window.sharedMotions = [];
                        window.pointBounces = [];
                        window.pointKeyframes = [];
                        window.previewText = [];
                        document.addEventListener('animationstart', (event) => {
                            if (event.animationName !== 'copylc-preview-point-in' || window.pointKeyframes.length) return;
                            const animation = event.target.getAnimations({ subtree: true })
                                .find((item) => item.animationName === event.animationName);
                            window.pointKeyframes = animation.effect.getKeyframes().map((frame) => frame.transform);
                        });
                        document.addEventListener('animationend', (event) => {
                            if (event.animationName === 'copylc-preview-point-in') window.pointBounces.push(event.target.title);
                            if (event.animationName === 'copylc-preview-text-in') {
                                const element = event.target;
                                window.previewText.push({ delay: Number.parseFloat(getComputedStyle(element).animationDelay),
                                    author: element.matches('.copylc-preview-author'),
                                    fact: element.parentElement.matches('.copylc-preview-facts'),
                                    tags: element.matches('.copylc-card-tags') });
                            }
                        });
                        const animate = Element.prototype.animate;
                        Element.prototype.animate = function (frames, options) {
                            if (this.matches('[data-copylc-library-preview]')) window.previewAnimations.push({ frames, options });
                            if (this.closest('.copylc-library-card--preview')) {
                                window.sharedMotions.push({ field: this.dataset.copylcPreviewField || this.classList[0], frames, options });
                            }
                            return animate.call(this, frames, options);
                        };
                    }, theme);
                    const errors = [];
                    const searches = [];
                    let documents = 0;
                    page.on('pageerror', (error) => errors.push(error.message));
                    page.on('request', (request) => {
                        const url = new URL(request.url());
                        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
                        if (url.pathname === '/p' && url.searchParams.get('pjax') === '1') searches.push(url.href);
                    });
                    assert.equal((await page.goto(new URL('/p', base).href)).status(), 200);
                    const select = page.locator('select[data-copylc-library-view]');
                    await select.focus();
                    await select.selectOption('cards');
                    await page.waitForFunction(() => document.querySelector('.copylc-library-items').style.gridTemplateColumns.includes('repeat'));
                    assert.equal(searches.length, 0);
                    assert.equal(documents, 1);
                    assert.equal(await select.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                    const initial = await page.locator('.copylc-library-items').evaluate((list) => ({
                        columns: getComputedStyle(list).gridTemplateColumns.split(' ').length,
                        width: innerWidth, scroll: document.documentElement.scrollWidth,
                        cards: [...list.querySelectorAll('.copylc-library-item')].map((node) => node.getBoundingClientRect().toJSON()),
                        noScores: [...list.querySelectorAll('.copylc-card-score')].every((node) =>
                            node.matches('button[data-copylc-card-preview]:not([data-record-url])') && node.textContent.trim() === '—'),
                    }));
                    assert.ok(initial.scroll <= initial.width + 1, JSON.stringify(initial));
                    assert.ok(initial.cards.every((card) => Math.abs(card.height - card.width * 1.5) <= 1));
                    assert.equal(initial.noScores, true);
                    assert.equal(await page.locator('.copylc-card-identity .star').count(), 0);
                    const original = await page.locator('[data-fragment-id="problem_list"]').elementHandle();
                    await page.locator('#searchForm input[type="search"]').fill('A');
                    await page.waitForFunction((node) => !node.isConnected, original);
                    await page.waitForFunction(() => document.querySelector('.copylc-library-items').style.gridTemplateColumns.includes('repeat'));
                    await page.waitForFunction(() => !document.documentElement.classList.contains('nprogress-busy'));
                    assert.equal(searches.length, 1);
                    assert.equal(documents, 1);
                    assert.equal(await select.inputValue(), 'cards');
                    if (width === 1920 && zoom === 1) {
                        const unscored = page.locator('.copylc-library-card').filter({
                            has: page.locator('.copylc-card-id').filter({ hasText: /^P1000$/ }),
                        }).locator('.copylc-card-score');
                        const [problemResponse] = await Promise.all([
                            page.waitForResponse((response) => response.url() === problemUrl
                                && response.request().headers().accept === 'application/json'),
                            unscored.press('Enter'),
                        ]);
                        const { pdoc } = await problemResponse.json();
                        const unscoredDialog = page.locator('[data-copylc-library-preview]');
                        await unscoredDialog.locator('.copylc-preview-points:not([hidden])').waitFor();
                        assert.equal((await unscoredDialog.locator('.copylc-card-score').textContent()).trim(), '—');
                        const neutral = await unscoredDialog.locator('.copylc-preview-points > li').evaluateAll((nodes) =>
                            nodes.map((node) => ({ verdict: node.dataset.verdict, color: getComputedStyle(node, '::before').backgroundColor })));
                        assert.equal(neutral.length, Math.min(100, pdoc.config.count));
                        assert.ok(neutral.every((point) => point.verdict === 'unjudged' && point.color === neutral[0].color));
                        await page.keyboard.press('Escape');
                        await unscoredDialog.waitFor({ state: 'hidden' });
                        assert.equal(await unscored.evaluate((node) => node === document.activeElement), true);
                        await page.evaluate(() => {
                            window.previewAnimations = [];
                            window.sharedMotions = [];
                            window.pointBounces = [];
                            window.pointKeyframes = [];
                            window.previewText = [];
                        });
                    }
                    if (width === 1440 && zoom === 1 && theme === 'light') {
                        await page.reload();
                        assert.equal(await select.inputValue(), 'cards');
                    }
                    if (width === 1440 && zoom === 1) await checkStar(page, select);
                    await page.locator('.copylc-library-items').evaluate((list, cards) => {
                        list.replaceChildren(...cards.map((html) => {
                            const article = document.createElement('article');
                            article.className = 'copylc-library-item section__table-container';
                            article.innerHTML = html;
                            return article;
                        }));
                    }, previews);
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    const geometry = await page.locator('.copylc-library-items').evaluate((list) => ({
                        columns: getComputedStyle(list).gridTemplateColumns.split(' ').length,
                        available: list.clientWidth, width: innerWidth, scroll: document.documentElement.scrollWidth,
                        cards: [...list.children].map((article) => {
                            const card = article.querySelector('.copylc-library-card');
                            const tags = card.querySelector('.copylc-card-tags');
                            const bounds = tags.getBoundingClientRect();
                            const title = card.querySelector('.copylc-card-title');
                            return { ...article.getBoundingClientRect().toJSON(),
                                titleHeight: title.getBoundingClientRect().height,
                                titleBottom: title.getBoundingClientRect().bottom,
                                scoreTop: card.querySelector('.copylc-card-score').getBoundingClientRect().top,
                                font: Number.parseFloat(getComputedStyle(card).fontSize),
                                titleFont: Number.parseFloat(getComputedStyle(title).fontSize),
                                tagFont: Number.parseFloat(getComputedStyle(tags).fontSize),
                                divider: getComputedStyle(tags).backgroundImage,
                                lineHeight: Number.parseFloat(getComputedStyle(title).lineHeight),
                                titleColor: getComputedStyle(title).color,
                                expectedTitleColor: getComputedStyle(card).getPropertyValue('--lc-heading').trim(),
                                tagHeight: bounds.height,
                                tags: [...tags.querySelectorAll('.problem__tag')].filter((tag) => tag.getClientRects().length)
                                    .map((tag) => ({ ...tag.getBoundingClientRect().toJSON(),
                                        textWidth: tag.scrollWidth, areaWidth: tag.clientWidth })), tagBounds: bounds.toJSON() };
                        }),
                    }));
                    assert.ok(geometry.scroll <= geometry.width + 1, JSON.stringify({ width, zoom, geometry }));
                    if (zoom === 1 && width >= 390) assert.ok(geometry.columns >= 2, JSON.stringify(geometry));
                    if (zoom === 1 && width === 1920) {
                        assert.equal(initial.columns, 6);
                        assert.equal(geometry.columns, 6);
                        assert.ok(geometry.cards.every((card) => Math.abs(card.width - 175) <= 1));
                    }
                    assert.ok(geometry.cards.every((card) => card.width <= 175.5 && card.width <= geometry.available + 1));
                    assert.ok(geometry.cards.every((card) => Math.abs(card.height - card.width * 1.5) <= 1));
                    assert.ok(geometry.cards.every((card) => card.titleHeight <= card.lineHeight * 3 + 1));
                    assert.ok(geometry.cards.every((card) => card.titleBottom <= card.scoreTop + 1), JSON.stringify(geometry));
                    assert.ok(geometry.cards.every((card) => Math.abs(card.tagFont * 1.75 - card.font) < 0.01));
                    assert.ok(geometry.cards.every((card) => /linear-gradient\(to right, .*0\), .*0\)\)/.test(card.divider)));
                    assert.equal(new Set(geometry.cards.map((card) => card.tagHeight)).size, 1);
                    assert.ok(geometry.cards.every((card) => card.tags.every((tag) => tag.left >= card.tagBounds.left - 1
                        && tag.right <= card.tagBounds.right + 1 && tag.bottom <= card.tagBounds.bottom + 1
                        && tag.textWidth <= tag.areaWidth + 1)), JSON.stringify(geometry));
                    await page.screenshot({ path: resolve(artifacts, `cards-${theme}-${width}-${height}-${zoom}.png`) });
                    const tile = page.locator('.copylc-library-item').first();
                    const surfaceAlphas = [];
                    const opacitySettings = [0, 0.1, 0.3, 0.7, 1, 0];
                    for (const opacity of opacitySettings) {
                        await setSurfaceOpacity(page, opacity);
                        const expected = (0.3 + 0.7 * opacity) * 255;
                        await page.waitForFunction(({ node, alpha }) => {
                            const canvas = document.createElement('canvas');
                            const drawing = canvas.getContext('2d');
                            drawing.fillStyle = getComputedStyle(node).backgroundColor;
                            drawing.fillRect(0, 0, 1, 1);
                            return Math.abs(drawing.getImageData(0, 0, 1, 1).data[3] - alpha) <= 1;
                        }, { node: await tile.elementHandle(), alpha: expected }, { timeout: 5000 });
                        surfaceAlphas.push((await background(tile))[3]);
                    }
                    assert.ok(surfaceAlphas.every((alpha, index) => Math.abs(alpha - (0.3 + 0.7 * opacitySettings[index]) * 255) <= 1),
                        JSON.stringify(surfaceAlphas));
                    const trigger = page.locator('.copylc-library-item [data-copylc-card-preview]').first();
                    assert.ok(geometry.cards.every(({ titleFont, font }) => Math.abs(titleFont - font * 0.8) < 0.01));
                    assert.equal(await page.locator('.copylc-card-difficulty').first().textContent(), '0');
                    await trigger.focus();
                    await trigger.press('Enter');
                    const dialog = page.locator('[data-copylc-library-preview]');
                    await dialog.waitFor({ state: 'visible' });
                    await dialog.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished.catch(() => {}))));
                    assert.equal(await dialog.locator('header, h2, button').count(), 0);
                    assert.ok(await dialog.getAttribute('aria-label'));
                    assert.ok(await dialog.locator('.copylc-card-title').evaluate((node) =>
                        Math.abs(Number.parseFloat(getComputedStyle(node).fontSize)
                            - Number.parseFloat(getComputedStyle(node.closest('.copylc-library-card')).fontSize) * 0.8) < 0.01));
                    const field = (name) => dialog.locator(`[data-copylc-preview-field="${name}"]`);
                    await dialog.locator('.copylc-preview-points:not([hidden])').waitFor();
                    await field('author').filter({ hasText: 'Hydro' }).waitFor();
                    assert.equal(await field('author').textContent(), 'Hydro');
                    assert.equal(await field('acceptance').textContent(), '18.2%');
                    assert.equal(await field('nSubmit').textContent(), '1000');
                    assert.equal(await field('nAccept').textContent(), '182');
                    assert.equal(await field('time').textContent(), '1000 ms');
                    assert.equal(await field('memory').textContent(), '64 MiB');
                    const verdicts = await dialog.locator('.copylc-preview-points > li').evaluateAll(
                        (points) => points.map((point) => point.dataset.verdict),
                    );
                    assert.deepEqual(verdicts.slice(0, 6), ['pass', 'fail', 'fail', 'fail', 'fail', 'ignored']);
                    const errorColors = await dialog.locator('.copylc-preview-points > li[data-verdict="fail"]').evaluateAll((points) =>
                        points.map((point) => getComputedStyle(point, '::before').backgroundColor));
                    assert.equal(new Set(errorColors).size, 4);
                    const visibleCases = Math.min(100, caseCount);
                    assert.equal(verdicts.length, visibleCases);
                    const grid = await dialog.locator('.copylc-preview-points').evaluate((node) => {
                        const style = getComputedStyle(node);
                        const cells = [...node.children];
                        const diameter = Number.parseFloat(getComputedStyle(cells[0], '::before').inlineSize);
                        const first = cells[0].getBoundingClientRect();
                        const nextRow = cells[style.gridTemplateColumns.split(' ').length]?.getBoundingClientRect();
                        return { columns: style.gridTemplateColumns.split(' ').length,
                            rows: style.gridTemplateRows.split(' ').length,
                            diameter, horizontalGap: cells[1].getBoundingClientRect().left - first.left - diameter,
                            verticalGap: nextRow && nextRow.top - first.top - diameter,
                            points: cells.map((point) => point.title) };
                    });
                    assert.equal(grid.columns, columns);
                    assert.equal(grid.rows, Math.ceil(visibleCases / columns));
                    assert.ok(grid.diameter > 0 && Math.abs(grid.horizontalGap - grid.diameter * 2 / 3) < 0.1, JSON.stringify(grid));
                    if (grid.rows > 1) assert.ok(Math.abs(grid.verticalGap - grid.diameter * 2 / 3) < 0.1, JSON.stringify(grid));
                    assert.deepEqual(grid.points.map((label) => Number(label.match(/^#(\d+)/)[1])),
                        Array.from({ length: visibleCases }, (_, index) => index + 1));
                    if (!reduced) await page.waitForFunction((count) => window.pointBounces.length >= count, visibleCases);
                    const pointBounces = await page.evaluate(() => window.pointBounces);
                    assert.equal(pointBounces.length, reduced ? 0 : visibleCases);
                    assert.deepEqual(pointBounces, reduced ? [] : grid.points);
                    assert.deepEqual(await page.evaluate(() => window.pointKeyframes), reduced ? [] : ['scale(0.72)', 'scale(1.45)', 'scale(1)']);
                    const pointDelays = () => dialog.locator('.copylc-preview-points > li').evaluateAll((nodes) => nodes
                        .map((node) => Number.parseFloat(getComputedStyle(node, '::before').animationDelay)));
                    const delays = await pointDelays();
                    const durationSeconds = await dialog.evaluate((node) => Number.parseFloat(getComputedStyle(node)
                        .getPropertyValue('--copylc-choice-duration')) / 1000);
                    assert.ok(delays.every((delay, pointIndex) =>
                        Math.abs(delay - (reduced ? 0 : delays[0] + pointIndex * durationSeconds / 5)) < 0.001));
                    const factCount = await dialog.locator('.copylc-preview-facts > :not([data-copylc-preview-field="acceptance"])').count();
                    const textCount = factCount + 2;
                    if (!reduced) {
                        await page.waitForFunction((count) => window.previewText.filter((entry) => entry.author || entry.fact || entry.tags)
                            .length >= count, textCount);
                    }
                    const textEntries = await page.evaluate(() => window.previewText);
                    if (reduced) assert.deepEqual(textEntries, []);
                    else {
                        const author = textEntries.find((entry) => entry.author);
                        const facts = textEntries.filter((entry) => entry.fact);
                        const tags = textEntries.find((entry) => entry.tags);
                        assert.equal(facts.length, factCount);
                        assert.ok(author.delay < facts[0].delay && facts.every(({ delay }) => delay < tags.delay));
                    }
                    const sharedMotions = await page.evaluate(() => window.sharedMotions);
                    assert.deepEqual(sharedMotions.map((motion) => motion.field),
                        reduced ? [] : ['copylc-card-id', 'copylc-card-title', 'copylc-card-difficulty', 'copylc-card-score', 'acceptance']);
                    assert.ok(sharedMotions.every(({ frames }) => frames[0].transform.includes('translate(')
                        && !('opacity' in frames[0]) && frames[1].transform === 'none'));
                    assert.equal(await dialog.locator('[data-copylc-preview-points-status]').isVisible(), false);
                    assert.equal(await dialog.locator('.copylc-preview-points').evaluate((node) => (
                        node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1
                        && !['scroll', 'auto'].includes(getComputedStyle(node).overflowY)
                    )), true);
                    assert.equal(await dialog.evaluate((node) => getComputedStyle(node.querySelector('.copylc-preview-lower')).backgroundImage
                        === getComputedStyle(node.querySelector('.copylc-card-tags')).backgroundImage), true);
                    const tag = dialog.locator('.problem__tag-link:visible').first();
                    const previewBackground = await background(dialog);
                    const previewTagBackground = await background(tag);
                    assert.equal(previewBackground[3], 255);
                    assert.equal(previewTagBackground[3], 255);
                    await setSurfaceOpacity(page, 1);
                    assert.deepEqual(await background(dialog), previewBackground);
                    assert.deepEqual(await background(tag), previewTagBackground);
                    const preview = await dialog.evaluate((node) => ({ ...node.getBoundingClientRect().toJSON(),
                        width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
                        innerScroll: node.scrollWidth, innerWidth: node.clientWidth,
                        bodyScroll: node.querySelector('.copylc-library-preview__body').scrollWidth,
                        bodyWidth: node.querySelector('.copylc-library-preview__body').clientWidth,
                        divider: node.querySelector('.copylc-preview-lower').getBoundingClientRect().top,
                        authorBottom: node.querySelector('.copylc-preview-author').getBoundingClientRect().bottom,
                        duration: Number.parseFloat(getComputedStyle(node).getPropertyValue('--copylc-choice-duration')),
                        animations: window.previewAnimations }));
                    assert.ok(Math.abs(preview.bottom - preview.top - (preview.right - preview.left) * 1.5) <= 1);
                    assert.ok(preview.left >= 0 && preview.right <= preview.width + 1 && preview.top >= 0 && preview.bottom <= preview.height + 1);
                    assert.ok(preview.authorBottom <= preview.divider);
                    if (width === 1440 && zoom === 1) {
                        assert.ok(Math.abs(preview.divider - (preview.top + preview.bottom) / 2) < 20, JSON.stringify(preview));
                    }
                    assert.ok(preview.innerScroll <= preview.innerWidth + 1 && preview.bodyScroll <= preview.bodyWidth + 1,
                        JSON.stringify({ theme, width, height, zoom, preview }));
                    assert.equal(preview.animations.length, 1);
                    assert.equal(preview.animations[0].options.duration, reduced ? 0 : preview.duration);
                    assert.ok(preview.animations[0].frames[0].transform.includes('scale('));
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                    await page.screenshot({ path: resolve(artifacts, `preview-${theme}-${width}-${height}-${zoom}.png`) });
                    if (width === 1440) await page.mouse.click(1, 1);
                    else if (width === 390) await dialog.locator('.copylc-preview-heading').dispatchEvent('click');
                    else await page.keyboard.press('Escape');
                    await dialog.waitFor({ state: 'hidden' });
                    assert.equal(await trigger.evaluate((node) => document.activeElement === node), true);
                    if ((width === 1920 && zoom === 1) || reduced) {
                        await trigger.press('Enter');
                        await dialog.locator('.copylc-preview-points:not([hidden])').waitFor();
                        assert.deepEqual(await pointDelays(), delays);
                        if (!reduced) await page.waitForFunction((count) => window.pointBounces.length >= count, visibleCases * 2);
                        assert.deepEqual(await page.evaluate(() => window.pointBounces), reduced ? [] : [...grid.points, ...grid.points]);
                        if (!reduced) {
                            await page.waitForFunction((count) => window.previewText
                                .filter((entry) => entry.author || entry.fact || entry.tags).length >= count, textCount * 2);
                        }
                        assert.equal(await page.evaluate(() => window.previewText.filter((entry) => entry.author || entry.fact || entry.tags).length),
                            reduced ? 0 : textCount * 2);
                        assert.equal(await page.evaluate(() => window.sharedMotions.length), reduced ? 0 : sharedMotions.length * 2);
                        await page.keyboard.press('Escape');
                        await dialog.waitFor({ state: 'hidden' });
                    }
                    assert.deepEqual(errors, []);
                    results.push({ theme, viewport: { width, height }, zoom, reduced, signedIn: false,
                        initial, searches, geometry, preview, grid, caseCount, pointBounces, textEntries,
                        surfaceAlphas, previewBackground, scoreDisplayFixture: true, errors });
                    await page.close();
                }
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.close();
    }
});
