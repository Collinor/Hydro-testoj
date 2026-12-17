import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildSync, transformSync } from 'esbuild';
import { load } from 'js-yaml';
import { test } from 'node:test';
import { configuredColor, environment, fixture, launchBrowser, packageRoot, root, styles, themeBoot, themes, themeStyles } from './helpers.mjs';

const require = createRequire(import.meta.url);
const index = transformSync(readFileSync(resolve(packageRoot, 'index.ts'), 'utf8'), { loader: 'ts', format: 'cjs' }).code;
const layout = readFileSync(resolve(packageRoot, 'templates/layout/html5.html'), 'utf8');
const digest = (value) => createHash('sha256').update(value).digest('hex');

function loadAssets(frontend, hydroBundle = 'window.hydroRevision = 1;') {
    const compiledModule = { exports: {} };
    const handlers = {};
    let urls;
    runInNewContext(index, {
        module: compiledModule, exports: compiledModule.exports, __dirname: packageRoot, process: { env: {} },
        global: { Hydro: { version: { 'ui-default': '4.58.5' } }, addons: { 'ui-default': resolve(root, 'packages/ui-default') } },
        require: (name) => {
            if (name === 'fs') {
                return { readFileSync: (path, encoding) => (
                    path === resolve(root, 'packages/ui-default/public/hydro-4.58.5.js') ? hydroBundle : readFileSync(path, encoding)
                ) };
            }
            if (name === 'hydrooj') return { Handler: class {} };
            if (name === './rendering') return { applyTemplates: (_context, assets) => { urls = assets; } };
            if (name === './rendering/profile') return { applyProfilePrivacy() {} };
            if (name === './rendering/categories') return { applyProblemCategories() {} };
            if (name === './rendering/problem-cover') return { applyProblemCovers() {} };
            if (name === './frontend/theme') return { themes, themeStyles };
            if (name === 'esbuild' && frontend) {
                return { buildSync: (options) => options.entryPoints[0].endsWith('theme-boot.ts')
                    ? buildSync(options) : { outputFiles: [{ text: frontend }] } };
            }
            return require(name);
        },
    });
    compiledModule.exports.apply({ Route: (_name, path, handler) => { handlers[path] = handler; } });
    const contents = {};
    for (const [path, Handler] of Object.entries(handlers)) {
        const handler = new Handler();
        handler.response = { addHeader() {} };
        handler.get();
        contents[path] = handler.response.body;
    }
    return { urls, contents };
}

test('CopyLC template URLs use the exact served content digest and change when its bundle changes', () => {
    const current = loadAssets('window.assetRevision = 1;');
    const updated = loadAssets('window.assetRevision = 2;');
    for (const [key, path] of [['script', '/copylc-ui.js'], ['styles', '/copylc-ui.css']]) {
        assert.equal(current.urls[key], `${path}?v=${digest(current.contents[path])}`);
        const tag = layout.split('\n').find((line) => line.includes(`{{ copylcAssets.${key} }}`));
        assert.ok(tag);
        assert.ok(environment.renderString(tag, { copylcAssets: current.urls }).includes(current.urls[key]));
    }
    assert.notEqual(current.urls.script, updated.urls.script);
    assert.equal(current.urls.styles, updated.urls.styles);
    const hydroBundle = 'window.hydroRevision = 2;';
    const rebuilt = loadAssets('window.assetRevision = 1;', hydroBundle);
    assert.equal(rebuilt.urls.hydroScript, `hydro-4.58.5.js?v=${digest(hydroBundle)}`);
    assert.notEqual(rebuilt.urls.hydroScript, current.urls.hydroScript);
    assert.equal(rebuilt.urls.script, current.urls.script);
});

test('the complete navigation paints before deferred runtime downloads without a loader covering its controls', async () => {
    const tags = layout.slice(layout.indexOf('<body>')).split('\n').filter((line) => line.includes('<script') && line.includes('src='));
    assert.equal(tags.length, 4);
    assert.ok(tags.every((tag) => /<script defer\b/.test(tag)));
    const gate = () => {
        const control = {};
        control.promise = new Promise((done) => { control.resolve = done; });
        return control;
    };
    let runtimeGate;
    let requestGate;
    const order = [];
    const server = createServer(async (request, response) => {
        if (request.url === '/copylc-ui.css') {
            response.setHeader('Content-Type', 'text/css');
            response.end(styles);
            return;
        }
        if (request.url.startsWith('/runtime/')) {
            const runtimeIndex = Number(request.url.split('/').at(-1));
            if (runtimeIndex === 3) {
                requestGate.resolve();
                await runtimeGate.promise;
            }
            response.setHeader('Content-Type', 'application/javascript');
            response.end(`window.runtimeOrder = [...(window.runtimeOrder || []), ${runtimeIndex}];
                ${runtimeIndex === 0 ? `document.body.insertAdjacentHTML('afterbegin',
                    '<div class="page-loader" style="position:fixed;inset:0;z-index:9999;display:block"></div>');` : ''}
                ${runtimeIndex === 3 ? `const upstreamStyle = document.createElement('style');
                    upstreamStyle.textContent = '.copylc-ui .copylc-nav { padding: 200px; }';
                    document.head.appendChild(upstreamStyle);` : ''}`);
            return;
        }
        const template = fixture({ signedIn: !request.url.includes('guest') });
        template.overrideNav = ['homepage', 'problem_main', 'training_main', 'contest_main', 'homework_main',
            'discussion_main', 'record_main', 'ranking'].map((name) => ({ name, args: { prefix: name }, checker: () => true }));
        const runtimeTags = tags.map((tag, runtimeIndex) => tag.replace(/src="[^"]*"/, `src="/runtime/${runtimeIndex}"`)).join('\n');
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><html class="copylc-ui hasjs"><head><script>${themeBoot}</script>
            <link rel="stylesheet" href="/copylc-ui.css"></head><body>${runtimeTags}${environment.render('partials/nav.html', template)}
            <main id="copylc-main">Body</main></body></html>`);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const browser = await launchBrowser();
    try {
        for (const signedIn of [false, true]) {
            for (const width of [1440, 320]) {
                requestGate = gate();
                runtimeGate = gate();
                const page = await browser.newPage({ viewport: { width, height: 900 } });
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                const loading = page.goto(`http://127.0.0.1:${server.address().port}/${signedIn ? 'signed' : 'guest'}`);
                loading.catch(() => {});
                await requestGate.promise;
                await page.waitForFunction(() => document.querySelector('[data-copylc-navigation]')?.hasAttribute('data-copylc-nav-ready'));
                await page.evaluate(() => document.fonts.ready);
                await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
                const inspect = () => page.locator('.copylc-nav').evaluate((nav) => [...nav.querySelectorAll(
                    '.copylc-brand, [data-copylc-nav-primary], .copylc-nav__tools > *, .copylc-nav__account > *',
                )].map((element) => {
                    const bounds = element.getBoundingClientRect();
                    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
                        painted: element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
                        hit: element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)) };
                }));
                const before = await inspect();
                assert.ok(before.length > 8 && before.every((item) => item.painted && item.hit), JSON.stringify({ width, signedIn, before }));
                assert.equal(await page.evaluate(() => window.runtimeOrder?.includes(3) || false), false);
                runtimeGate.resolve();
                await loading;
                assert.deepEqual(await inspect(), before);
                assert.equal(await page.locator('link[href="/copylc-ui.css"]').count(), 1);
                assert.equal(await page.locator('style[data-copylc-style-priority]').count(), 1);
                assert.equal(await page.evaluate(() => document.head.querySelector('style[data-copylc-style-priority]')
                    === [...document.head.querySelectorAll('style, link[rel="stylesheet"]')].at(-1)), true);
                assert.deepEqual(await page.evaluate(() => window.runtimeOrder), [0, 1, 2, 3]);
                assert.equal(await page.locator('.page-loader').evaluate((loader) => getComputedStyle(loader).display), 'none');
                assert.deepEqual(errors, []);
                order.push({ width, signedIn });
                await page.close();
            }
        }
        assert.equal(order.length, 4);
    } finally {
        runtimeGate?.resolve();
        await browser.close();
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
    }
});

test('language updates bypass a stale Hydro worker dictionary and the URL changes with UI content', async () => {
    const tag = layout.split('\n').find((line) => line.includes('/lang-'));
    const languagePath = '/resource/4.58.5/lang-zh.js';
    const renderTag = (version) => environment.renderString(tag, {
        UiContext: { cdn_prefix: '/', constantVersion: version },
        global: { Hydro: { version: { 'ui-default': '4.58.5' } } }, _: () => 'zh',
    });
    assert.notEqual(renderTag('before'), renderTag('after'));
    const messages = load(readFileSync(resolve(packageRoot, 'locales/zh.yaml'), 'utf8'));
    const worker = transformSync(readFileSync(resolve(root, 'packages/ui-default/service-worker.ts'), 'utf8'), {
        loader: 'ts', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    }).code;
    const server = createServer((request, response) => {
        const path = new URL(request.url, 'http://localhost').pathname;
        if (path === '/service-worker.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end(worker);
        } else if (path === languagePath) {
            response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            response.end(`window.LOCALES=${JSON.stringify(messages)};`);
        } else {
            response.setHeader('Content-Type', 'text/html');
            response.end(path === '/seed' ? '<!doctype html><title>Cache setup</title>'
                : `<!doctype html><html lang="zh"><body>${renderTag('after')}</body></html>`);
        }
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        await page.goto(`${origin}/seed`);
        await page.evaluate(async (path) => {
            await navigator.serviceWorker.register('/service-worker.js');
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller) {
                await new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true }));
            }
            await fetch('/service-worker-config', { method: 'POST', body: JSON.stringify({ hosts: [location.origin], assets: [], domains: [] }) });
            const cache = await caches.open('ui-resources-cache');
            const stale = new Response('window.LOCALES={};', { headers: { 'Content-Type': 'application/javascript' } });
            await cache.put(path, stale.clone());
            await cache.put(`${path}?v=after`, stale.clone());
            if (!(await (await fetch(path)).text()).includes('LOCALES={}')) throw new Error('Stale dictionary reproduction failed');
        }, languagePath);
        await page.goto(origin);
        assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
        for (const key of ['copylc.applySettings', 'copylc.pretestOutput', 'copylc.pretestNoSamples',
            'copylc.pretestSample', 'copylc.pretestManual', 'copylc.pretestCompleted']) {
            assert.equal(await page.evaluate((name) => window.LOCALES[name], key), messages[key]);
        }
        assert.equal(await page.evaluate(async (path) => (await (await caches.match(path)).text()), languagePath), 'window.LOCALES={};');
    } finally {
        await browser.close();
        await new Promise((done) => server.close(done));
    }
});

test('an existing Hydro worker with stale CopyLC assets cannot disable signed-in theme switching after an update', async () => {
    const assets = loadAssets();
    const worker = transformSync(readFileSync(resolve(root, 'packages/ui-default/service-worker.ts'), 'utf8'), {
        loader: 'ts', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    }).code;
    const cssTag = layout.split('\n').find((line) => line.includes('{{ copylcAssets.styles }}'));
    const scriptTag = layout.split('\n').find((line) => line.includes('{{ copylcAssets.script }}'));
    const hydroTag = layout.split('\n').find((line) => line.includes('{{ copylcAssets.hydroScript }}'));
    const html = `<!doctype html><html class="copylc-ui theme--dark" data-mantine-color-scheme="dark" lang="en">
        <head><meta name="theme-color"><script>${themeBoot}</script>${environment.renderString(cssTag, { copylcAssets: assets.urls })}</head>
        <body>${environment.render('partials/nav.html', fixture())}
        <script>
            window.UserContext = { _id: 501, theme: 'dark' };
            window.HydroExports = {
                AutoloadPage: class { constructor(name, initialize) { this.afterLoading = initialize; } },
                addPage: (entry) => { window.copylcPage = entry; }, i18n: (key) => key
            };
            window._hydroLoad = async () => {};
        </script>${environment.renderString(scriptTag, { copylcAssets: assets.urls })}
        ${environment.renderString(hydroTag, { copylcAssets: assets.urls, UiContext: { cdn_prefix: '/' } })}
        <script>document.addEventListener('DOMContentLoaded', () =>
            window._hydroLoad().then(() => window.copylcPage?.afterLoading()));</script></body></html>`;
    const server = createServer((request, response) => {
        const path = new URL(request.url, 'http://localhost').pathname;
        if (path === '/service-worker.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end(worker);
        } else if (path === '/hydro-4.58.5.js') {
            response.setHeader('Content-Type', 'application/javascript');
            response.end('window.hydroRevision = 1;');
        } else if (assets.contents[path]) {
            response.setHeader('Content-Type', path.endsWith('.js') ? 'application/javascript' : 'text/css');
            response.setHeader('Cache-Control', 'no-cache');
            response.end(assets.contents[path]);
        } else {
            response.setHeader('Content-Type', 'text/html');
            const legacy = html.replace(assets.urls.script, '/copylc-ui.js').replace(assets.urls.styles, '/copylc-ui.css?version=0.1.0')
                .replace(assets.urls.hydroScript, 'hydro-4.58.5.js');
            response.end(path === '/seed' ? '<!doctype html><title>Cache setup</title>' : path === '/stale' ? legacy : html);
        }
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        await page.emulateMedia({ colorScheme: 'dark' });
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(`${origin}/seed`);
        await page.evaluate(async (urls) => {
            await navigator.serviceWorker.register('/service-worker.js');
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller) {
                await new Promise((complete) => navigator.serviceWorker.addEventListener('controllerchange', complete, { once: true }));
            }
            await fetch('/service-worker-config', { method: 'POST', body: JSON.stringify({ hosts: [location.origin], assets: [], domains: [] }) });
            const cache = await caches.open('ui-resources-cache');
            await cache.put('/copylc-ui.js', new Response('window.staleCopyLC = true;', { headers: { 'Content-Type': 'application/javascript' } }));
            await cache.put('/copylc-ui.css?version=0.1.0', new Response('.copylc-ui body { background: red; }'));
            await cache.put(urls.script, new Response('window.staleCopyLC = true;', { headers: { 'Content-Type': 'application/javascript' } }));
            await cache.put(urls.styles, new Response('.copylc-ui body { background: red; }'));
            await cache.put('/hydro-4.58.5.js', new Response('window.hydroRevision = 0;', { headers: { 'Content-Type': 'application/javascript' } }));
            const old = await (await fetch('/copylc-ui.js')).text();
            if (!old.includes('window.staleCopyLC')) throw new Error('Stale cache reproduction failed');
        }, assets.urls);
        await page.goto(`${origin}/stale`);
        assert.equal(await page.evaluate(() => window.staleCopyLC), true);
        assert.equal(await page.evaluate(() => window.hydroRevision), 0);
        await page.locator('[data-copylc-theme-toggle]').click();
        assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        assert.equal(await page.locator('[data-copylc-theme-toggle]').getAttribute('aria-label'), 'copylc.switchToDark');
        for (const path of ['/', '/p']) {
            await page.goto(new URL(path, origin).href);
            const toggle = page.locator('[data-copylc-theme-toggle]');
            assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
            assert.equal(await page.evaluate(() => window.UserContext._id), 501);
            assert.equal(await page.evaluate(() => window.staleCopyLC), undefined);
            assert.equal(await page.evaluate(() => window.hydroRevision), 1);
            assert.equal(await toggle.getAttribute('aria-label'), 'copylc.switchToLight');
            assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
                await configuredColor(page, 'dark', '--lc-background'));
            await toggle.click();
            assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
            assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
                await configuredColor(page, 'light', '--lc-background'));
            assert.equal(await page.evaluate(() => localStorage.getItem('copylc-ui/theme')), 'light');
            await page.reload();
            assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'light');
            assert.equal(await toggle.getAttribute('aria-label'), 'copylc.switchToDark');
            await toggle.focus();
            await page.keyboard.press('Space');
            assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), 'dark');
        }
        assert.match(await page.evaluate(async () => (await caches.match('/copylc-ui.js')).text()), /window.staleCopyLC/);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
        await new Promise((complete) => server.close(complete));
    }
});
