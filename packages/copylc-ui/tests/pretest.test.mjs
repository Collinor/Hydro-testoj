import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { load } from 'js-yaml';
import { after, before, test } from 'node:test';
import { launchBrowser, packageRoot, root, styles } from './helpers.mjs';

let browser;
let server;
let origin;
let script;
const translations = load(readFileSync(resolve(packageRoot, 'locales/zh.yaml'), 'utf8'));
before(async () => {
    const bundle = await build({ stdin: { resolveDir: root, contents: `
        import $ from 'jquery';
        import { createStore, applyMiddleware } from 'redux';
        import promise from 'redux-promise-middleware';
        import reducer from './packages/ui-default/components/scratchpad/reducers';
        import { initializePretest, problemSamples } from './packages/copylc-ui/frontend/pretest';
        window.$ = $;
        window.problemSamples = problemSamples;
        window.startPretest = () => {
            window.store = createStore(reducer, applyMiddleware(promise));
            setInterval(() => window.store.dispatch({ type: 'SCRATCHPAD_WAITING_TICK' }), 1000);
            const adapter = initializePretest(document.querySelector('#scratchpad'), document.querySelector('.problem-content'));
            adapter.update(window.store);
            window.store.subscribe(() => adapter.update(window.store));
            window.store.subscribe(() => {
                document.querySelector('textarea').value = window.store.getState().pretest.input;
            });
            document.querySelector('textarea').addEventListener('input', (event) => window.store.dispatch({
                type: 'SCRATCHPAD_PRETEST_DATA_CHANGE', payload: { type: 'input', value: event.target.value },
            }));
            window.pretestAdapter = adapter;
            window.pretestMutations = 0;
            const observer = new MutationObserver((records) => {
                window.pretestMutations += records.length;
                if (window.pretestMutations < 100) adapter.update(window.store);
            });
            observer.observe(document.querySelector('#scratchpad'), {
                subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
            });
        };
    ` }, bundle: true, write: false, format: 'iife', plugins: [{ name: 'test-api', setup(builder) {
        builder.onResolve({ filter: /^(?:@hydrooj\/ui-default|vj\/utils|vj\/components\/notification)$/ },
            () => ({ path: 'api', namespace: 'pretest-api' }));
        builder.onLoad({ filter: /.*/, namespace: 'pretest-api' }, () => ({ contents: `
            export const $ = (...args) => window.$(...args);
            export const i18n = (key, ...values) => (window.messages[key] || key).replace(/\\{(\\d+)\\}/g, (_, index) => values[index]);
            export const request = { post: (...args) => window.pretestRequest(...args) };
            export default { success() {}, error() {} };
        ` }));
    } }] });
    script = bundle.outputFiles[0].text;
    server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end(`<!doctype html><html class="copylc-ui"><head><style>${styles}</style></head><body>
            <div class="problem-content"></div><div id="scratchpad">
            <button class="scratchpad__toolbar__pretest">Run</button>
            <div class="splitpane-fill"><div class="scratchpad__panel-title">Pretest</div>
            <div class="flex-fill"><div><textarea class="scratchpad__data-input"></textarea></div>
            <div><div class="scratchpad__data-input"><pre contenteditable></pre></div></div></div></div></div>
            </body></html>`);
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await launchBrowser();
});
after(async () => {
    await browser?.close();
    await new Promise((done) => server?.close(done));
});
async function open(markup) {
    const page = await browser.newPage();
    await page.goto(origin);
    await page.evaluate(({ html, messages }) => {
        document.querySelector('.problem-content').innerHTML = html;
        window.messages = messages;
        window.UiContext = { pdoc: { config: { type: 'default' } }, codeLang: 'py.py3', codeTemplate: 'print(0)',
            postSubmitUrl: '/p/P1000/submit', canViewRecord: false };
        window.requests = [];
        window.pretestRequest = (url, data) => {
            window.requests.push({ url, data });
            return new Promise((resolveRequest, rejectRequest) => {
                window.resolveRequest = resolveRequest;
                window.rejectRequest = rejectRequest;
            });
        };
        window.originalClicks = 0;
        document.querySelector('#scratchpad').addEventListener('click', () => window.originalClicks++);
    }, { html: markup, messages: translations });
    await page.addScriptTag({ content: script });
    await page.evaluate(() => window.startPretest());
    return page;
}

test('paired samples use exact markers or confirmed headings, skip hidden, unmatched and duplicate blocks', async () => {
    const page = await open(`<pre><code class="language-input1">1 2\n</code></pre><pre class="language-output1"><code>3</code></pre>
        <pre><code class="language-input9">duplicate input</code></pre><pre class="language-output9">duplicate output</pre>
        <h3>样例输入 2</h3><pre><code>4 5</code></pre><h3>样例输出 2</h3><pre><code>9</code></pre>
        <h2>Sample Input</h2><pre>6 7</pre><h2>Sample Output</h2><pre>13</pre>
        <h2>Input Format</h2><pre>not a sample</pre><pre><code class="language-input9">unpaired</code></pre>
        <div hidden><pre class="language-input3">hidden</pre><pre class="language-output3">hidden</pre></div>`);
    try {
        assert.deepEqual(await page.evaluate(() => window.problemSamples(document.querySelector('.problem-content')).map((item) => item.input)),
            ['1 2\n', '4 5', '6 7']);
        await page.locator('.scratchpad__toolbar__pretest').click();
        assert.deepEqual(await page.evaluate(() => window.requests[0]), { url: '/p/P1000/submit',
            data: { lang: 'py.py3', code: 'print(0)', input: ['1 2\n', '4 5', '6 7'], pretest: true } });
        assert.equal(await page.evaluate(() => window.originalClicks), 0);
        assert.equal(await page.locator('textarea').getAttribute('readonly'), '');
        await page.evaluate(() => {
            window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: {
                _id: 'pretest-result', status: 1, judgeAt: new Date().toISOString(), compilerTexts: [], judgeTexts: [],
                time: 999, memory: 999999,
                testCases: [{ id: 3, status: 1, message: 'wrong on purpose\n' },
                    { id: 1, status: 1, message: '<img src=x onerror=alert(1)>\n', time: 0, memory: 0 },
                    { id: 2, status: 6, message: 'ExitCode: 1\n', time: 12.375, memory: 4096.5 }],
            } } });
            window.resolveRequest({ rid: 'pretest-result' });
        });
        await page.waitForFunction(() => !document.querySelector('.scratchpad__toolbar__pretest').disabled);
        const output = page.locator('.scratchpad__data-input > pre');
        assert.match(await output.textContent(), /样例 1 · 运行完成（未校验答案）\n<img src=x onerror=alert\(1\)>/);
        assert.equal(await output.locator('img').count(), 0);
        assert.equal(await output.getAttribute('contenteditable'), 'false');
        assert.equal(await output.getAttribute('aria-live'), 'polite');
        assert.ok(await page.evaluate(() => window.pretestMutations) < 100, 'Rendering must settle without a mutation loop');
        assert.equal(await page.locator('[data-copylc-pretest-groups], .scratchpad__panel-title [role="status"]').count(), 0);
        assert.equal(await output.getAttribute('aria-label'), translations['copylc.pretestOutput']);
        assert.equal(await page.locator('textarea').inputValue(), '');
        assert.match(await output.textContent(), /样例 2 · Runtime Error\nExitCode: 1/);
        assert.match(await output.textContent(), /样例 3 · 运行完成（未校验答案）\nwrong on purpose/);
        const sections = (await output.textContent()).split(/(?=样例 \d ·)/);
        assert.ok(sections[0].includes('运行耗时：0 ms · 内存：0 KiB'));
        assert.ok(sections[1].includes('运行耗时：12.375 ms · 内存：4096.5 KiB'));
        assert.ok(sections[2].includes('运行耗时：未提供 · 内存：未提供'));
        assert.doesNotMatch(await output.textContent(), /999|undefined|NaN/);
        await page.evaluate(() => window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: {
            ...window.store.getState().records.items['pretest-result'],
            testCases: [{ id: 1, status: 1, message: 'finished', time: Number.NaN, memory: -1 },
                { id: 2, status: 6, message: 'ExitCode: 1', time: null, memory: '2048' }],
        } } }));
        assert.equal((await output.textContent()).match(/运行耗时：未提供 · 内存：未提供/g).length, 3);
        assert.doesNotMatch(await output.textContent(), /NaN|2048 KiB|-1 KiB|999/);
        await page.locator('textarea').fill('10 20');
        await page.locator('.scratchpad__toolbar__pretest').click();
        assert.deepEqual(await page.evaluate(() => window.requests[1].data.input), ['10 20']);
        assert.doesNotMatch(await output.textContent(), /运行耗时|4096/);
        await page.evaluate(() => window.rejectRequest(new Error('permission denied')));
        await page.waitForFunction(() => document.querySelector('.scratchpad__data-input > pre').textContent.includes('permission denied'));
        assert.equal(await page.locator('textarea').isEditable(), true);
        await page.locator('textarea').fill('');
        await page.waitForFunction(() => !document.querySelector('.scratchpad__toolbar__pretest').disabled);
        await page.locator('.scratchpad__toolbar__pretest').click();
        assert.deepEqual(await page.evaluate(() => window.requests[2].data.input), ['1 2\n', '4 5', '6 7']);
        await page.evaluate(() => window.resolveRequest({ rid: 'samples-again' }));
    } finally { await page.close(); }
});

test('no samples prompts and opens manual input; empty input runs after acknowledgement through jQuery hotkey clicks', async () => {
    const page = await open('<h2>Input Format</h2><pre>not a sample</pre>');
    try {
        await page.evaluate(() => window.$('.scratchpad__toolbar__pretest').trigger('click'));
        await page.locator('dialog').waitFor();
        assert.equal(await page.locator('dialog p').textContent(), translations['copylc.pretestNoSamples']);
        assert.equal(await page.locator('.scratchpad__data-input > pre').textContent(), '');
        assert.equal(await page.evaluate(() => window.requests.length), 0);
        assert.equal(await page.evaluate(() => window.store.getState().ui.pretest.visible), true);
        await page.locator('dialog button').click();
        await page.waitForFunction(() => document.activeElement === document.querySelector('textarea'));
        assert.equal(await page.locator('textarea').evaluate((element) => document.activeElement === element), true);
        await page.evaluate(() => window.$('.scratchpad__toolbar__pretest').trigger('click'));
        assert.deepEqual(await page.evaluate(() => window.requests[0].data.input), ['']);
        await page.evaluate(() => window.resolveRequest({ rid: 'compile-error' }));
        await page.evaluate(() => window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: {
            _id: 'compile-error', status: 7, judgeAt: new Date().toISOString(), testCases: [], compilerTexts: ['syntax error'], judgeTexts: [],
        } } }));
        assert.match(await page.locator('.scratchpad__data-input > pre').textContent(), /手动输入 · Compile Error\nsyntax error/);
        assert.match(await page.locator('.scratchpad__data-input > pre').textContent(), /运行耗时：未提供 · 内存：未提供/);
        await page.evaluate(() => window.pretestAdapter.dispose());
    } finally { await page.close(); }
});
