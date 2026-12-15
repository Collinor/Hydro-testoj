import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, root } from './helpers.mjs';

const origin = process.env.COPYLC_BASE_URL;
const useGuestFixture = process.env.COPYLC_EDITOR_CONTROLS_GUEST_FIXTURE === '1';
assert.ok(origin && (useGuestFixture || (process.env.COPYLC_TEST_USERNAME && process.env.COPYLC_TEST_PASSWORD)));
const problemUrl = new URL('/p/P1000', origin).href;
const artifacts = resolve(root, '.cache/copylc-editor-controls-live');
mkdirSync(artifacts, { recursive: true });

test('deployed code controls, record feedback and verdict toast at native zoom', { timeout: 300000 }, async () => {
    const context = await chromium.launchPersistentContext(mkdtempSync(resolve(artifacts, 'profile-')), {
        channel: process.env.COPYLC_BROWSER_CHANNEL || 'msedge', headless: true, serviceWorkers: 'block',
    });
    const results = [];
    try {
        const appearance = await context.newPage();
        await appearance.goto('edge://settings/appearance');
        if (useGuestFixture) {
            await context.route(problemUrl, async (route) => {
                const response = await route.fetch();
                const html = await response.text();
                const entry = '<li class="menu__item"><button type="button" class="menu__link"'
                    + ' name="problem-sidebar__open-scratchpad" data-global-hotkey="alt+e">Open Scratchpad</button></li>';
                const body = html.replace('<ol class="menu">', `<ol class="menu">${entry}`);
                assert.notEqual(body, html);
                await route.fulfill({ response, body });
            });
        } else {
            const login = await context.newPage();
            await login.goto(new URL('/login', origin).href);
            await login.locator('input[name="uname"]:visible').fill(process.env.COPYLC_TEST_USERNAME);
            await login.locator('input[name="password"]:visible').fill(process.env.COPYLC_TEST_PASSWORD);
            await Promise.all([
                login.waitForURL((url) => url.pathname !== '/login'),
                login.locator('input[name="login_submit"]:visible').click(),
            ]);
            await login.close();
        }

        for (const zoom of [1, 2]) {
            const zoomSet = await appearance.evaluate((value) => new Promise((done) => {
                window.chrome.settingsPrivate.setDefaultZoom(value, done);
            }), zoom);
            assert.equal(zoomSet, true);
            const viewports = [[1440, 900], [768, 900], [390, 900], [320, 900], [900, 390]];
            for (const [index, [width, height]] of viewports.entries()) {
                const theme = (index % 2 === 0) === (zoom === 1) ? 'light' : 'dark';
                const page = await context.newPage();
                const errors = [];
                const switchLogs = [];
                const workerFailures = [];
                const workers = new Set();
                let switching = false;
                page.on('pageerror', (error) => errors.push(error.message));
                page.on('worker', (worker) => workers.add(worker.url()));
                page.on('response', (response) => {
                    if (response.status() >= 400) workerFailures.push(response.url());
                });
                page.on('requestfailed', (request) => workerFailures.push(request.url()));
                page.on('console', (message) => {
                    if (switching && ['error', 'warning'].includes(message.type())) switchLogs.push(message.text());
                });
                await page.setViewportSize({ width, height });
                await page.emulateMedia({ reducedMotion: zoom === 2 ? 'reduce' : 'no-preference' });
                await page.addInitScript((selected) => {
                    localStorage.setItem('copylc-ui/theme', selected);
                    localStorage.setItem('copylc-ui/navigation-edge', 'top');
                    localStorage.setItem('scratchpad/records', 'false');
                    localStorage.setItem('scratchpad/pretest', 'false');
                }, theme);
                console.log(`Checking code controls at ${width}×${height}, ${theme}, ${100 * zoom}%.`);
                assert.equal((await page.goto(problemUrl, { waitUntil: 'domcontentloaded' })).status(), 200);
                await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                const card = page.locator('#copylc-code-workspace');
                const actions = card.locator('[data-copylc-editor-actions]');
                const open = page.locator('[name="problem-sidebar__open-scratchpad"]:visible');
                const close = card.locator('[name="problem-sidebar__quit-scratchpad"]:visible');
                if (width === 1440 && zoom === 1) {
                    switching = true;
                    for (let cycle = 0; cycle < 3; cycle += 1) {
                        await open.click();
                        await card.locator('.ScratchpadMonacoEditor .monaco-editor').waitFor();
                        await close.click();
                        await card.locator('.ScratchpadMonacoEditor').waitFor({ state: 'detached' });
                    }
                    switching = false;
                    assert.deepEqual(switchLogs, []);
                }
                await open.click();
                await actions.locator('[data-global-hotkey="f10"]').waitFor().catch(async (error) => {
                    const state = await page.evaluate(() => ({ mode: document.body.className, hasStore: Boolean(window.store) }));
                    throw new Error(JSON.stringify({ state, errors }), { cause: error });
                });
                assert.deepEqual(await actions.locator('button').evaluateAll((buttons) => buttons.map((button) => button.dataset.globalHotkey)),
                    ['alt+r', 'alt+p', 'f9', 'f10']);
                assert.ok(await actions.locator('button').evaluateAll((buttons) => buttons.every((button) =>
                    button.dataset.copylcEditorHint && button.getAttribute('aria-label') && !button.textContent.trim())));
                assert.equal(await actions.locator('[data-global-hotkey="f10"] .icon-send').count(), 1);
                assert.equal(await card.locator('.scratchpad__tablist:visible, .scratchpad__toolbar:visible').count(), 0);
                const settings = card.locator('[data-copylc-editor-settings]');
                const full = card.locator('[data-copylc-editor-fullscreen]');
                await settings.focus();
                await page.keyboard.press('Enter');
                const gear = settings.locator('.icon-settings');
                await gear.waitFor();
                assert.equal(await settings.getAttribute('aria-expanded'), 'true');
                await settings.evaluate(async (element) => {
                    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
                });
                assert.ok(await settings.evaluate((element) => {
                    const color = document.createElement('span');
                    color.style.backgroundColor = 'var(--lc-selected-background)';
                    element.append(color);
                    const selected = getComputedStyle(color).backgroundColor;
                    color.remove();
                    return getComputedStyle(element).backgroundColor === selected;
                }));
                const language = card.locator('[data-copylc-editor-language] select');
                await language.waitFor();
                assert.ok(await language.locator('option').count() > 1);
                const selected = await language.locator('option').last().getAttribute('value');
                await language.selectOption(selected);
                await page.waitForFunction((lang) => window.store.getState().editor.lang === lang, selected);
                await settings.click();
                await language.waitFor({ state: 'hidden' });
                await full.click();
                await full.locator('[data-copylc-restore]').waitFor();
                await page.keyboard.press('Tab');
                const dimensions = await card.evaluate((element) => {
                    const controls = [...element.querySelectorAll('.copylc-editor-icon, [data-copylc-editor-actions] button')];
                    return {
                        width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
                        zoom: getComputedStyle(document.documentElement).zoom,
                        controls: controls.map((control) => {
                            const box = control.getBoundingClientRect();
                            return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight
                                && control.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
                        }),
                    };
                });
                assert.equal(dimensions.zoom, '1');
                assert.ok(Math.abs(dimensions.width - width / zoom) <= 1);
                assert.ok(dimensions.scrollWidth <= dimensions.width && dimensions.controls.every(Boolean), JSON.stringify(dimensions));
                if (width === 1440 || width === 320) {
                    for (const action of await actions.locator('button').all()) {
                        const hint = await action.getAttribute('data-copylc-editor-hint');
                        const bubble = page.locator('.copylc-tooltip:popover-open').filter({ hasText: hint });
                        await action.hover();
                        assert.equal(await bubble.count(), 0);
                        await bubble.waitFor();
                        const box = await bubble.evaluate((element) => element.getBoundingClientRect().toJSON());
                        assert.ok(box.x >= 0 && box.right <= dimensions.width, JSON.stringify({ hint, box, dimensions }));
                        await full.hover();
                        await bubble.waitFor({ state: 'hidden' });
                    }
                }
                await full.click();
                await full.locator('[data-copylc-maximize]').waitFor();

                if (width === 1440 && zoom === 1) {
                    const { submit, records, uid } = await page.evaluate(() => ({
                        submit: window.UiContext.postSubmitUrl, records: window.UiContext.getSubmissionsUrl,
                        uid: window.UserContext._id,
                    }));
                    const ids = ['6ac000000000000000000001', '6ac000000000000000000002'];
                    const recordsPath = new URL(records, origin).pathname;
                    let history = [];
                    await page.route((url) => url.pathname === recordsPath && url.searchParams.has('fullStatus'), (route) => {
                        const pageNumber = Number(new URL(route.request().url()).searchParams.get('page') || 1);
                        return route.fulfill({ json: { rdocs: history.slice((pageNumber - 1) * 10, pageNumber * 10) } });
                    });
                    const submitPath = new URL(submit, origin).pathname;
                    await page.route((url) => url.pathname === submitPath, async (route) => {
                        if (route.request().method() !== 'POST') await route.continue();
                        else await route.fulfill({ json: { rid: ids[0] } });
                    });
                    await actions.locator('[data-global-hotkey="f10"]').click();
                    await actions.locator('[data-global-hotkey="alt+r"][aria-pressed="true"]').waitFor();
                    assert.equal(await page.locator('.hydro-notifications').getByText('Submitted.', { exact: true }).count(), 0);
                    await page.evaluate(([first, second]) => {
                        const push = (rdoc) => window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc } });
                        push({ _id: second, status: 1 });
                        push({ _id: first, status: 20 });
                    }, ids);
                    const toast = page.locator('.hydro-notifications[data-position="bottom-left"] .copylc-submission-result[role="status"]');
                    assert.equal(await toast.count(), 0);
                    await page.evaluate(([first]) => window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: {
                        _id: first, status: 6, score: 20, time: 10, memory: 1024,
                        testCases: [1, 1, 1, 2, 3, 3].map((status) => ({ status })),
                    } } }), ids);
                    await toast.waitFor();
                    await toast.getByText('Time Exceeded', { exact: true }).waitFor();
                    assert.equal(await page.locator('[data-position="bottom-right"] .copylc-submission-result').count(), 0);
                    const score = page.locator('[data-copylc-problem-score]');
                    await score.getByRole('link', { name: '20', exact: true }).waitFor();
                    assert.equal(await score.locator('.copylc-problem-score__difference').count(), 0);
                    const rows = card.locator('.scratchpad__records__table tbody tr');
                    await rows.nth(1).waitFor();
                    const resting = await rows.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).backgroundColor));
                    const colors = [];
                    for (const row of await rows.all()) {
                        await row.hover();
                        colors.push(await row.evaluate((element) => getComputedStyle(element).backgroundColor));
                    }
                    assert.equal(colors[0], colors[1]);
                    assert.notEqual(colors[0], resting[0]);
                    assert.notEqual(colors[1], resting[1]);
                    await full.hover();
                    await rows.nth(1).locator('a').focus();
                    assert.equal(await rows.nth(1).evaluate((element) => getComputedStyle(element).backgroundColor), colors[1]);
                    await page.screenshot({ path: resolve(artifacts, 'records-and-result.png') });
                    const colorFixtures = [
                        [1, [1, 1], 'Accepted', '--lc-success'],
                        [6, [2, 2, 3], 'Wrong Answer', '--lc-error'],
                        [4, [4, 4, 2], 'Memory Exceeded', '--lc-verdict-mle'],
                        [6, [6, 6, 4], 'Runtime Error', '--lc-verdict-re'],
                        [7, [2, 2], 'Compile Error', '--lc-neutral-text'],
                    ];
                    await full.click();
                    await full.locator('[data-copylc-restore]').waitFor();
                    for (const [fixtureIndex, [status, cases, label, color]] of colorFixtures.entries()) {
                        const rid = `6ac00000000000000000001${fixtureIndex}`;
                        await actions.evaluate((controls, result) => {
                            window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: result } });
                            controls.dispatchEvent(new CustomEvent('copylc-submission-created', { detail: result._id }));
                        }, { _id: rid, status, time: 10, memory: 1024, testCases: cases.map((value) => ({ status: value })) });
                        const result = toast.filter({ has: page.getByText(label, { exact: true }) });
                        await result.waitFor();
                        assert.ok(await result.evaluate((element, token) => {
                            const icon = element.querySelector('.mantine-Notification-icon');
                            const probe = document.createElement('span');
                            probe.style.color = `var(${token})`;
                            element.append(probe);
                            const matches = getComputedStyle(icon).backgroundColor === getComputedStyle(probe).color;
                            probe.remove();
                            return matches;
                        }, color));
                        await result.getByRole('button', { name: 'Close' }).click();
                        await result.waitFor({ state: 'hidden' });
                    }
                    await full.click();
                    await full.locator('[data-copylc-maximize]').waitFor();
                    history = Array.from({ length: 11 }, (_, recordIndex) => ({
                        _id: (0x6AB000000000000000000010n - BigInt(recordIndex)).toString(16), uid, status: 2,
                        score: recordIndex === 10 ? 40 : 10,
                    }));
                    for (const [scoreIndex, [value, delta]] of [[60, '+20'], [0, '-40'], [40, '0']].entries()) {
                        const rid = `6ac00000000000000000002${scoreIndex}`;
                        await actions.evaluate((controls, result) => {
                            window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_PUSH', payload: { rdoc: result } });
                            controls.dispatchEvent(new CustomEvent('copylc-submission-created', { detail: result._id }));
                        }, { _id: rid, status: 2, score: value, time: 0, memory: 0 });
                        const difference = score.locator('.copylc-problem-score__difference');
                        const deltaPattern = new RegExp(`^${delta.replace('+', '\\+')}$`);
                        await difference.filter({ hasText: deltaPattern }).waitFor();
                        const link = score.getByRole('link', { name: String(value), exact: true });
                        assert.ok(await link.isVisible());
                        assert.ok((await link.getAttribute('href')).includes(rid));
                        assert.notEqual(await link.evaluate((element) => getComputedStyle(element).color),
                            await difference.evaluate((element) => getComputedStyle(element).color));
                    }
                }
                const recordButton = actions.locator('[data-global-hotkey="alt+r"]');
                if (await recordButton.getAttribute('aria-pressed') === 'false') await recordButton.click();
                await page.evaluate(() => {
                    const rdocs = Array.from({ length: 36 }, (_, rowIndex) => ({
                        _id: (0x6AC000000000000000000100n + BigInt(rowIndex)).toString(16), status: 1,
                    }));
                    window.store.dispatch({ type: 'SCRATCHPAD_RECORDS_LOAD_SUBMISSIONS_FULFILLED', payload: { rdocs } });
                });
                const list = card.locator('.flex-fill:has(> .scratchpad__records__table)');
                await list.locator('tr').nth(35).waitFor();
                const title = list.locator('..').locator('.scratchpad__panel-title');
                await list.hover();
                const before = await title.boundingBox();
                const scrollTop = await list.evaluate((node) => node.scrollTop);
                await page.mouse.wheel(0, 180);
                await page.waitForFunction((initial) => document.querySelector('.flex-fill:has(> .scratchpad__records__table)')
                    .scrollTop > initial, scrollTop);
                assert.deepEqual(await title.boundingBox(), before);
                assert.deepEqual(errors, []);
                assert.deepEqual(workerFailures.filter((url) => workers.has(url)), []);
                results.push({ width, height, theme, zoom, session: useGuestFixture ? 'guest with editor entry fixture' : 'signed in', dimensions });
                await page.close();
            }
        }
    } finally {
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        await context.clearCookies();
        await context.close();
    }
});
