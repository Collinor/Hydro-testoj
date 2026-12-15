import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { test } from 'node:test';
import { launchBrowser, root, styles } from './helpers.mjs';

const require = createRequire(import.meta.url);
const jquery = readFileSync(require.resolve('jquery'), 'utf8');
const bundle = (await build({
    entryPoints: [resolve(root, 'packages/ui-default/utils/pjax.js')], bundle: true, write: false,
    format: 'iife', globalName: 'HydroPjaxTest', alias: { vj: resolve(root, 'packages/ui-default') },
    plugins: [{ name: 'pjax-browser-services', setup(builder) {
        builder.onResolve({ filter: /^jquery$/ }, () => ({ path: 'jquery', namespace: 'pjax-browser-services' }));
        builder.onResolve({ filter: /^vj\/components\/notification$/ }, () => ({ path: 'notification', namespace: 'pjax-browser-services' }));
        builder.onLoad({ filter: /.*/, namespace: 'pjax-browser-services' }, ({ path }) => ({
            contents: path === 'jquery' ? 'module.exports = window.$;'
                : 'module.exports = { error: message => window.pjaxErrors.push(message) };',
        }));
    } }],
})).outputFiles[0].text;

test('real PJAX updates three fragments in one transition, preserves events and history, and cancels stale searches', async () => {
    const names = ['problem_list', 'problem_stat', 'problem_lucky'];
    const requests = [];
    const server = createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        const query = url.searchParams.get('q') || '';
        if (url.searchParams.get('pjax') === '1') {
            requests.push(query);
            const send = () => {
                response.setHeader('Content-Type', 'application/json');
                const fragments = query === 'empty' ? [] : query === 'single' ? names.slice(0, 1) : names;
                response.end(JSON.stringify({ title: `Problems ${query}`, fragments: fragments.map((name) => ({
                    html: `<div data-fragment-id="${name}">${query || 'Initial'}</div>`,
                })) }));
            };
            if (query === 'slow') setTimeout(send, 200);
            else send();
        } else {
            response.setHeader('Content-Type', 'text/html');
            response.end(`<!doctype html><html class="copylc-ui page--problem_main"><head><style>${styles}</style></head>
                <body><header class="copylc-header">Navigation</header><main id="copylc-main">
                ${names.map((name) => `<div data-fragment-id="${name}">Initial</div>`).join('')}</main></body></html>`);
        }
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}/p`);
        await page.addScriptTag({ content: jquery });
        await page.evaluate(() => {
            window.pjaxErrors = [];
            window.pjaxEvents = [];
            window.pjaxTransitions = 0;
            window.$(document).on('vjContentRemove vjContentNew', (event) => {
                window.pjaxEvents.push({ type: event.type, fragment: event.target.dataset.fragmentId,
                    texts: [...document.querySelectorAll('[data-fragment-id]')].map((node) => node.textContent) });
            });
            const original = document.startViewTransition.bind(document);
            document.startViewTransition = (...args) => {
                window.pjaxTransitions++;
                return original(...args);
            };
        });
        await page.addScriptTag({ content: bundle });
        await page.evaluate(() => window.HydroPjaxTest.default.request('/p?q=first'));
        assert.deepEqual(requests, ['first']);
        assert.equal(await page.evaluate(() => window.pjaxTransitions), 1);
        assert.equal(await page.title(), 'Problems first');
        assert.equal(new URL(page.url()).searchParams.get('q'), 'first');
        const events = await page.evaluate(() => window.pjaxEvents);
        assert.deepEqual(events.map((event) => event.type), [...names.map(() => 'vjContentRemove'), ...names.map(() => 'vjContentNew')]);
        assert.deepEqual(events.map((event) => event.fragment), [...names, ...names]);
        assert.ok(events.slice(0, 3).every((event) => event.texts.every((text) => text === 'Initial')));
        assert.ok(events.slice(3).every((event) => event.texts.every((text) => text === 'first')));
        assert.equal(await page.locator('#copylc-main').evaluate((node) => getComputedStyle(node).viewTransitionName), 'none');
        await page.goBack();
        await page.waitForFunction(() => document.querySelector('[data-fragment-id]').textContent === 'Initial');
        assert.equal(new URL(page.url()).searchParams.get('q'), null);
        await page.goForward();
        await page.waitForFunction(() => document.querySelector('[data-fragment-id]').textContent === 'first');
        assert.equal(new URL(page.url()).searchParams.get('q'), 'first');
        await page.waitForFunction(() => !document.querySelector('html').classList.contains('nprogress-busy'));
        await page.evaluate(() => { window.pjaxSlowRequest = window.HydroPjaxTest.default.request('/p?q=slow'); });
        await page.waitForFunction(() => location.search === '?q=slow');
        await page.evaluate(() => window.HydroPjaxTest.default.request('/p?q=latest'));
        await page.evaluate(() => window.pjaxSlowRequest);
        assert.deepEqual(await page.locator('[data-fragment-id]').allTextContents(), ['latest', 'latest', 'latest']);
        assert.equal(await page.evaluate(() => window.pjaxTransitions), 4);
        await page.evaluate(() => window.HydroPjaxTest.default.request('/p?q=empty'));
        assert.equal(await page.evaluate(() => window.pjaxTransitions), 4);
        await page.evaluate(() => window.HydroPjaxTest.default.request('/p?q=single'));
        assert.equal(await page.evaluate(() => window.pjaxTransitions), 5);
        assert.deepEqual(await page.locator('[data-fragment-id]').allTextContents(), ['single', 'latest', 'latest']);
        await page.evaluate(() => { document.startViewTransition = undefined; });
        await page.evaluate(() => window.HydroPjaxTest.default.request('/p?q=fallback'));
        assert.deepEqual(await page.locator('[data-fragment-id]').allTextContents(), ['fallback', 'fallback', 'fallback']);
        assert.deepEqual(await page.evaluate(() => window.pjaxErrors), []);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
        await new Promise((done) => server.close(done));
    }
});
