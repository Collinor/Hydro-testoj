import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { test } from 'node:test';
import { launchBrowser, packageRoot, styles } from './helpers.mjs';

const bundle = buildSync({ entryPoints: [resolve(packageRoot, 'frontend/page-motion.ts')],
    bundle: true, write: false, format: 'iife', globalName: 'PageMotion' }).outputFiles[0].text;

test('circular transitions stay covered until the next page loads and reveal from the same point', async () => {
    const html = Promise.withResolvers();
    const image = Promise.withResolvers();
    const destinationRequested = Promise.withResolvers();
    let requested = false;
    const server = createServer(async (request, response) => {
        if (request.url === '/slow-image.svg') {
            await image.promise;
            response.setHeader('Content-Type', 'image/svg+xml');
            response.end('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>');
            return;
        }
        if (request.url === '/next') {
            requested = true;
            destinationRequested.resolve();
            await html.promise;
        }
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><html class="copylc-ui" data-copylc-frosted-surfaces
            style="--copylc-surface-backdrop: blur(16px)"><head><style>${styles}</style>
            <script>${bundle}; PageMotion.preparePageMotion();
            addEventListener('pageswap', () => {
                const curtain = document.querySelector('[data-copylc-page-curtain]');
                const style = getComputedStyle(curtain);
                sessionStorage.setItem('cover-at-swap', JSON.stringify({
                    phase: document.documentElement.dataset.copylcPageCircle,
                    fill: style.backgroundImage, solid: style.backgroundColor,
                }));
            });
            addEventListener('pagehide', () => {
                const curtain = document.querySelector('[data-copylc-page-curtain]');
                sessionStorage.setItem('cover-at-hide', String(curtain.matches(':popover-open')
                    && document.documentElement.dataset.copylcPageCircle === 'covered'));
            });
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (frames, options) {
                const animation = animate.call(this, frames, options);
                if (this.matches('[data-copylc-page-curtain]')) {
                    const phase = document.documentElement.dataset.copylcPageCircle;
                    const point = this.style.getPropertyValue('--copylc-page-circle-center');
                    const style = getComputedStyle(this);
                    sessionStorage.setItem(phase + '-material', JSON.stringify({
                        backdrop: style.backdropFilter, band: style.getPropertyValue('--copylc-page-circle-band'),
                        duration: animation.effect.getTiming().duration,
                    }));
                    sessionStorage.setItem(phase, point);
                    if (phase === 'cover') {
                        animation.pause();
                        animation.currentTime = 0;
                    } else {
                        sessionStorage.setItem('reveal-ready-state', document.readyState);
                        requestAnimationFrame(() => {
                            const end = performance.now() + 350;
                            while (performance.now() < end) {}
                            requestAnimationFrame(() => { window.revealAfterStall = animation.currentTime; });
                        });
                    }
                    window.curtainAnimation = animation;
                }
                return animation;
            };</script></head>
            <body><div data-copylc-page-curtain popover="manual" aria-hidden="true" inert></div>
            <main id="copylc-main"><section class="section"><a href="/next">Next</a>
            ${request.url === '/next' ? '<img src="/slow-image.svg" alt="">' : ''}</section>
            ${request.url === '/next' ? '<section data-copylc-motion-layout="pending" id="layout">Layout</section>' : ''}
            </main></body></html>`);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
        await page.goto(origin);
        await page.evaluate(() => localStorage.setItem('copylc-ui/page-transition', 'true'));
        await page.locator('a').click({ position: { x: 4, y: 4 } });
        await page.waitForFunction(() => window.curtainAnimation?.playState === 'paused');
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(requested, false);
        await page.evaluate(() => window.curtainAnimation.finish());
        await destinationRequested.promise;
        html.resolve();
        await page.waitForURL(`${origin}/next`, { waitUntil: 'domcontentloaded' });
        const oldCover = await page.evaluate(() => JSON.parse(sessionStorage.getItem('cover-at-swap')));
        assert.equal(oldCover.phase, 'covered');
        assert.equal(oldCover.fill, 'none');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('cover-at-hide')), 'true');
        assert.notEqual(oldCover.solid, 'rgba(0, 0, 0, 0)');
        assert.equal(await page.evaluate(() => document.readyState), 'interactive');
        const nextCover = await page.locator('[data-copylc-page-curtain]').evaluate((curtain) => ({
            phase: document.documentElement.dataset.copylcPageCircle,
            fill: getComputedStyle(curtain).backgroundImage,
            solid: getComputedStyle(curtain).backgroundColor,
        }));
        assert.deepEqual(nextCover, oldCover);
        assert.equal(await page.evaluate(() => sessionStorage.getItem('reveal')), null);
        image.resolve();
        await page.waitForLoadState('load');
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await page.evaluate(() => sessionStorage.getItem('reveal')), null);
        await page.locator('#layout').evaluate((element) => { element.dataset.copylcMotionLayout = 'ready'; });
        await page.waitForFunction(() => sessionStorage.getItem('reveal'));
        const phases = await page.evaluate(() => ['cover', 'reveal', 'reveal-ready-state'].map((phase) => sessionStorage.getItem(phase)));
        assert.match(phases[0], /^\d+px \d+px$/);
        assert.notEqual(phases[0], '195px 450px');
        assert.equal(phases[1], phases[0]);
        assert.equal(phases[2], 'complete');
        const materials = await page.evaluate(() => ['cover', 'reveal'].map((phase) => JSON.parse(sessionStorage.getItem(`${phase}-material`))));
        for (const material of materials) assert.deepEqual(material, { backdrop: 'none', band: '15px', duration: 300 });
        await page.waitForFunction(() => typeof window.revealAfterStall === 'number');
        assert.ok(await page.evaluate(() => window.revealAfterStall <= 50));
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-circle'));
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(origin);
        await page.evaluate(() => sessionStorage.clear());
        await page.locator('a').focus();
        await page.keyboard.press('Enter');
        await page.waitForURL(`${origin}/next`);
        assert.equal(await page.evaluate(() => sessionStorage.getItem('reveal')), null);
        assert.equal(await page.locator('[data-copylc-page-curtain]').isVisible(), false);
    } finally {
        html.resolve();
        image.resolve();
        await browser.close();
        await new Promise((done) => server.close(done));
    }
});

test('streamed components are transparent before their first frame and never hide again after entering', async () => {
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.write(`<!doctype html><html class="copylc-ui hasjs"><head><style>
            .hasjs .section.visible { opacity: 1; } ${styles}</style>
            <script>window.paintSamples = []; const sample = () => {
                window.paintSamples.push([...document.querySelectorAll('#copylc-main [id]')].map(element => {
                    let opacity = 1;
                    for (let current = element; current; current = current.parentElement) opacity *= Number(getComputedStyle(current).opacity);
                    return { id: element.id, opacity };
                })); requestAnimationFrame(sample);
            }; requestAnimationFrame(sample); ${bundle}; PageMotion.preparePageMotion();</script></head><body>
            <main id="copylc-main"><div id="wrapper"><section class="section visible" id="first">First</section>
            <section class="section" id="waiting" data-copylc-motion-layout="pending">Waiting</section></div>`);
        setTimeout(() => response.end(`<div id="plain">Plain content</div></main><script>
            document.querySelector('#waiting').classList.add('visible');
            document.querySelector('#waiting').dataset.copylcMotionLayout = 'ready';
            PageMotion.initializePageMotion();</script></body></html>`), 200);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const browser = await launchBrowser();
    try {
        for (const reducedMotion of ['no-preference', 'reduce']) {
            const page = await browser.newPage({ reducedMotion });
            await page.goto(`http://127.0.0.1:${server.address().port}`);
            await page.waitForFunction(() => window.paintSamples.length >= 3
                && window.paintSamples.slice(-3).every((frame) => frame.some(({ id }) => id === 'plain')));
            await page.waitForFunction(() => ['first', 'waiting', 'plain'].every((id) => {
                const element = document.getElementById(id);
                return getComputedStyle(element).opacity === '1' && !element.getAnimations().length;
            }));
            const samples = await page.evaluate(() => window.paintSamples);
            for (const id of ['first', 'waiting', 'plain']) {
                const values = samples.flat().filter((sample) => sample.id === id).map((sample) => sample.opacity);
                assert.ok(values.length > 2, JSON.stringify({ id, values }));
                assert.equal(values[0], reducedMotion === 'reduce' ? 1 : 0, JSON.stringify({ id, values }));
                assert.ok(values.every((value, index) => !index || value + 0.001 >= values[index - 1]), JSON.stringify({ id, values }));
            }
            assert.equal(await page.locator('#wrapper').evaluate((element) => element.getAnimations().length), 0);
            await page.close();
        }
    } finally {
        await browser.close();
        await new Promise((done) => server.close(done));
    }
});

test('components enter independently of slow layout and fonts, while navigation exits only body components', async () => {
    const server = createServer((request, response) => {
        response.setHeader('Content-Type', 'text/html');
        const html = `<!DOCTYPE html><html class="copylc-ui"><head><style>${styles}</style>
            <script>${bundle}; PageMotion.preparePageMotion();
            Object.defineProperty(document.fonts, 'ready', { value: new Promise(() => {}) });
            window.entries = [];
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (frames, options) {
                if (frames[0].opacity === 0) window.entries.push({ id: this.id, options, frames });
                return animate.call(this, frames, options);
            };
            addEventListener('pagereveal', event => {
                if (event.viewTransition) event.viewTransition.ready.then(() => {
                    const exits = document.getAnimations().filter(animation => animation.animationName === 'copylc-page-fade-out');
                    window.exitAnimations = exits.map(animation =>
                        ({ part: animation.effect.pseudoElement, ...animation.effect.getTiming() }))
                        .sort((first, second) => first.part.localeCompare(second.part));
                    window.exitFrames = [];
                    const sample = () => {
                        const root = document.documentElement;
                        if (!root.hasAttribute('data-copylc-page-swap')) return;
                        window.exitFrames.push({ entries: window.entries.length, main: getComputedStyle(document.querySelector('main')).opacity,
                            old: getComputedStyle(root, '::view-transition-old(copylc-page-part-0)').opacity });
                        requestAnimationFrame(sample);
                    };
                    sample();
                    window.navigationSnapshot = {
                        name: getComputedStyle(document.querySelector('.copylc-nav')).viewTransitionName,
                        oldOpacity: getComputedStyle(document.documentElement, '::view-transition-old(copylc-navigation)').opacity,
                        newOpacity: getComputedStyle(document.documentElement, '::view-transition-new(copylc-navigation)').opacity,
                        duration: getComputedStyle(document.documentElement, '::view-transition-group(copylc-navigation)').animationName,
                    };
                }).catch(() => {});
            });</script></head><body><header class="copylc-header"><nav class="copylc-nav"><a href="/next">Next</a></nav></header>
            <main id="copylc-main"><section id="first" class="section" style="margin-top:80px">First
                <div class="section">Nested</div></section>
            <section id="second" class="section" data-copylc-motion-layout="pending">Second <a href="/next">Focus</a></section>
            <article id="third" class="copylc-library-item">Third</article></main>
            <script>window.initialOpacity = getComputedStyle(document.querySelector('main')).opacity;
            if (${request.url !== '/fallback'}) PageMotion.initializePageMotion();</script>
            </body></html>`;
        if (request.url === '/next') setTimeout(() => response.end(html), 300);
        else response.end(html);
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        assert.equal(await page.evaluate(() => window.initialOpacity), '1');
        await page.waitForFunction(() => window.entries.length === 2);
        const entries = await page.evaluate(() => window.entries);
        assert.deepEqual(entries.map((entry) => entry.id), ['first', 'third']);
        assert.ok(entries.every((entry) => entry.options.duration >= 500 && !entry.options.delay));
        assert.equal(entries[0].frames[0].opacity, 0);
        assert.equal(entries[0].frames[1].opacity, 1);
        assert.equal(await page.locator('#second').evaluate((node) => getComputedStyle(node).opacity), '0');
        await page.locator('#second').evaluate((node) => { node.dataset.copylcMotionLayout = 'ready'; });
        await page.waitForFunction(() => window.entries.length === 3);
        assert.equal(await page.locator('.section .section').evaluate((node) => node.getAnimations().length), 0);
        assert.equal(await page.locator('.copylc-header').evaluate((node) => node.getAnimations().length), 0);
        await page.locator('#copylc-main a').focus();
        assert.equal(await page.locator('#copylc-main > .section').nth(1).evaluate((node) => node.getAnimations().length), 0);
        await page.locator('#first').evaluate(async (element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
        await page.evaluate(() => {
            addEventListener('pageswap', () => {
                const visible = [...document.querySelectorAll('#first, #second, #third')]
                    .filter((element) => Number(getComputedStyle(element).opacity) > 0).length;
                sessionStorage.setItem('copylc-test-visible-at-swap', String(visible));
            }, { once: true });
            const sample = () => {
                const opacity = Number(getComputedStyle(document.querySelector('#first')).opacity);
                if (opacity > 0 && opacity < 1) sessionStorage.setItem('copylc-test-faded-before-response', 'true');
                else requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        });
        await page.locator('.copylc-header a').click();
        await page.waitForURL(`${origin}/next`);
        assert.equal(await page.evaluate(() => sessionStorage.getItem('copylc-test-faded-before-response')), 'true');
        await page.waitForFunction(() => window.exitAnimations !== undefined);
        const exits = await page.evaluate(() => window.exitAnimations);
        assert.equal(exits.length, Number(await page.evaluate(() => sessionStorage.getItem('copylc-test-visible-at-swap'))));
        assert.ok(exits.every((animation) => animation.duration > 0 && animation.duration <= 500));
        if (exits.length) assert.equal(exits[0].delay, 0);
        if (exits.length > 1) assert.ok(exits[0].duration < exits[1].duration, JSON.stringify(exits));
        assert.deepEqual(await page.evaluate(() => window.navigationSnapshot), {
            name: 'copylc-navigation', oldOpacity: '0', newOpacity: '1', duration: 'none',
        });
        await page.waitForFunction(() => window.entries.length >= 2);
        const exitFrames = await page.evaluate(() => window.exitFrames);
        if (exits.length) {
            assert.ok(exitFrames.some(({ main, entries: started }) => main === '0' && started === 0), JSON.stringify(exitFrames));
        }
        assert.deepEqual((await page.evaluate(() => window.entries)).slice(0, 2).map((entry) => entry.id), ['first', 'third']);
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.reload();
        assert.equal(await page.locator('#copylc-main').evaluate((node) => getComputedStyle(node).opacity), '1');
        assert.equal(await page.locator('.section').first().evaluate((node) => node.getAnimations().length), 0);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.goto(`${origin}/fallback`);
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-copylc-page-phase'));
        assert.equal(await page.locator('#second').getAttribute('data-copylc-motion-layout'), 'ready');
        assert.equal(await page.locator('#copylc-main').evaluate((node) => getComputedStyle(node).opacity), '1');
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
        await new Promise((done) => server.close(done));
    }
});

test('late component updates keep reserved space and do not replay their parent animation', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        await page.setContent(`<html class="copylc-ui"><head><style>${styles}</style><script>${bundle};
            PageMotion.preparePageMotion(); window.reveals = [];
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (frames, options) {
                window.reveals.push(this.id); return animate.call(this, frames, options);
            };</script></head><body><main id="copylc-main">
            <section class="section copylc-library-history" id="history"><h3>Latest</h3>
            <p id="slot" data-copylc-library-latest>Loading</p><h3 id="following">Unresolved</h3></section>
            <section class="section" id="other">Other</section></main></body></html>`);
        await page.waitForFunction(() => window.reveals.length === 2);
        const before = await page.locator('#following').boundingBox();
        await page.locator('#slot').evaluate((node) => {
            node.textContent = 'A long problem title '.repeat(100);
            window.PageMotion.revealPageUpdate(node);
        });
        await page.waitForFunction(() => window.reveals.length === 3);
        assert.deepEqual(await page.evaluate(() => window.reveals), ['history', 'other', 'slot']);
        assert.deepEqual(await page.locator('#following').boundingBox(), before);
        await page.locator('main').evaluate((main) => {
            const late = document.createElement('section');
            late.id = 'late'; late.className = 'section';
            late.textContent = 'Late'; main.appendChild(late);
        });
        await page.waitForFunction(() => window.reveals.length === 4);
        assert.equal(await page.evaluate(() => window.reveals.at(-1)), 'late');
    } finally { await browser.close(); }
});

test('an unloaded stylesheet cannot supply empty animation timing or permanently skip a component', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setContent(`<html class="copylc-ui"><head><script>${bundle}; PageMotion.preparePageMotion();</script></head>
            <body><main id="copylc-main"><section class="section">Ready content</section></main></body></html>`);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await page.locator('.section').evaluate((node) => node.getAnimations().length), 0);
        await page.addStyleTag({ content: styles });
        await page.evaluate(() => window.PageMotion.initializePageMotion());
        await page.waitForFunction(() => document.querySelector('.section').getAnimations().length > 0);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});

test('the complete problem card fades in with its surface while nested sections share one animation', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        await page.setContent(`<html class="copylc-ui"><head><style>${styles}</style><script>${bundle};
            PageMotion.preparePageMotion(); window.problemReveals = [];
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (frames, options) {
                window.problemReveals.push({ id: this.id, top: this.getBoundingClientRect().top });
                const animation = animate.call(this, frames, options); animation.pause(); animation.currentTime = 0; return animation;
            };</script></head><body><main id="copylc-main"><div class="copylc-problem-layout">
            <article id="description" class="copylc-problem-description"><section class="section">Header</section>
            <section class="section">Statement</section></article><aside class="copylc-problem-actions">
            <section id="menu" class="section">Menu</section><section id="metadata" class="section">Metadata</section>
            </aside></div></main></body></html>`);
        await page.waitForFunction(() => window.problemReveals.length === 3);
        assert.equal(await page.locator('#description').evaluate((node) => getComputedStyle(node).opacity), '0');
        assert.equal(await page.locator('#description .section').evaluateAll((nodes) => nodes.flatMap((node) => node.getAnimations()).length), 0);
        const reveals = await page.evaluate(() => window.problemReveals);
        assert.equal(reveals.filter((entry) => entry.id === 'description').length, 1);
        assert.ok(reveals.every((entry, index) => !index || entry.top >= reveals[index - 1].top), JSON.stringify(reveals));
        await page.evaluate(() => { for (const animation of document.getAnimations()) animation.finish(); });
        assert.equal(await page.locator('#description').evaluate((node) => getComputedStyle(node).opacity), '1');
    } finally { await browser.close(); }
});
