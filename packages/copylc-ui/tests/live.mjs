import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { configuredColor, fixture, launchBrowser, replaceNavigation, root, styles } from './helpers.mjs';

const base = process.env.COPYLC_BASE_URL;
assert.ok(base, 'Set COPYLC_BASE_URL to the deployed Hydro origin.');
const origin = new URL(base).origin;
const paths = JSON.parse(process.env.COPYLC_PATHS || '["/","/p","/login","/record"]');
const artifacts = resolve(root, '.cache/copylc-live');
mkdirSync(artifacts, { recursive: true });
const digest = (value) => createHash('sha256').update(value).digest('hex');
const viewports = ['light', 'dark'].flatMap((theme) => [1440, 768, 390, 320].map((width) => ({ theme, width })));

test('deployed CopyLC pages, runtime API, search and navigation work in fresh browser pages', async () => {
    const browser = await launchBrowser();
    const results = [];
    try {
        let assetUrls;
        const deadline = Date.now() + 180000;
        while (true) {
            let response;
            try {
                response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(5000) });
            } catch (error) {
                if (Date.now() >= deadline) throw error;
            }
            if (response?.status === 200) {
                const html = await response.text();
                assert.match(html, /class="copylc-ui /);
                const scriptUrl = html.match(/src="(\/copylc-ui\.js\?v=[a-f0-9]{64})"/);
                const stylesUrl = html.match(/href="(\/copylc-ui\.css\?v=[a-f0-9]{64})"/);
                assert.ok(scriptUrl, 'CopyLC script must use its content digest');
                assert.ok(stylesUrl, 'CopyLC styles must use their content digest');
                assetUrls = { script: scriptUrl[1], styles: stylesUrl[1] };
                results.push({ firstSuccessfulResponse: 200, independentScript: true });
                break;
            }
            if (Date.now() >= deadline) throw new Error('Hydro did not become ready');
            await new Promise((complete) => setTimeout(complete, 1000));
        }
        const deployedScript = await fetch(new URL(assetUrls.script, origin));
        assert.equal(deployedScript.status, 200);
        assert.equal(digest(Buffer.from(await deployedScript.arrayBuffer())), new URL(assetUrls.script, origin).searchParams.get('v'));
        const css = await fetch(new URL(assetUrls.styles, origin));
        assert.equal(css.status, 200);
        const stylesDigest = digest(Buffer.from(await css.arrayBuffer()));
        assert.equal(stylesDigest, new URL(assetUrls.styles, origin).searchParams.get('v'));
        assert.equal(stylesDigest, digest(styles));
        for (const { theme, width } of viewports) {
            for (const path of paths) {
                const page = await browser.newPage({ viewport: { width, height: 900 } });
                await page.addInitScript((selected) => localStorage.setItem('copylc-ui/theme', selected), theme);
                const errors = [];
                page.on('pageerror', (error) => errors.push(error.message));
                const response = await page.goto(new URL(path, origin).href, { waitUntil: 'domcontentloaded' });
                assert.equal(response.status(), 200, path);
                await page.waitForFunction(() => window.HydroExports);
                assert.equal(await page.locator(`html.copylc-ui.theme--${theme}`).count(), 1);
                assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), theme);
                const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
                assert.equal(background, await configuredColor(page, theme, '--lc-background'));
                assert.ok(await page.title());
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth
                    > document.documentElement.getBoundingClientRect().width + 1),
                false, `${path}: overflow at ${width}`);
                if (path === '/ranking' && await page.locator('.copylc-ranking-scroll').count()) {
                    const decimals = await page.locator('.copylc-ranking-scroll td.col--rp').allTextContents();
                    for (const value of decimals) assert.match(value.trim(), /^\d+\.\d{2}$/);
                    if (width === 320) {
                        await page.locator('.copylc-ranking-scroll').focus();
                        await page.keyboard.press('ArrowRight');
                        await page.waitForFunction(() => document.querySelector('.copylc-ranking-scroll').scrollLeft > 0);
                        await page.locator('.copylc-ranking-scroll td.col--rp').first().scrollIntoViewIfNeeded();
                        const readable = await page.locator('.copylc-ranking-scroll').evaluate((region) => {
                            const cell = region.querySelector('td.col--rp').getBoundingClientRect();
                            const bounds = region.getBoundingClientRect();
                            return cell.left >= bounds.left && cell.right <= bounds.right;
                        });
                        assert.equal(readable, true, 'Decimal RP remains readable in a narrow viewport');
                    }
                }
                if (await page.locator('html').getAttribute('data-layout') === 'basic') {
                    await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
                    assert.equal(await page.locator('.copylc-header').count(), 1);
                    await page.locator('.omnibar-toggle').click();
                    await page.locator('.omnibar input').waitFor({ state: 'visible' });
                    await page.waitForFunction(() => document.activeElement === document.querySelector('.omnibar input'));
                    await page.keyboard.press('Escape');
                    await page.locator('.omnibar').waitFor({ state: 'hidden' });
                    assert.equal(await page.locator('.omnibar-toggle').evaluate((node) => node === document.activeElement), true);
                } else if (path === '/login') {
                    if (theme === 'light') {
                        for (const selector of ['.immersive--content h1', '.immersive--content label.checkbox']) {
                            assert.equal(await page.locator(selector).evaluate((node) => getComputedStyle(node).color),
                                await configuredColor(page, theme, '--lc-text'));
                        }
                    }
                    assert.equal(await page.locator('.immersive--content input[name="uname"]').isVisible(), true);
                    assert.equal(await page.locator('.immersive--content input[name="password"]').isVisible(), true);
                    assert.equal(await page.locator('.header--mobile').isVisible(), false);
                    const fields = await page.locator('.immersive--content label.textbox.material').evaluateAll((labels) => labels.map((label) => {
                        const bounds = label.getBoundingClientRect();
                        const input = label.querySelector('input').getBoundingClientRect();
                        return { top: bounds.top, bottom: bounds.bottom, inputBottom: input.bottom };
                    }));
                    for (const [index, field] of fields.entries()) {
                        assert.ok(field.inputBottom <= field.bottom);
                        if (index) assert.ok(field.top >= fields[index - 1].bottom);
                    }
                }
                const toggle = page.locator('[data-copylc-theme-toggle]');
                const accountLinks = page.locator('.copylc-nav__account > a');
                for (const link of await accountLinks.all()) {
                    assert.equal(await link.evaluate((node) => getComputedStyle(node).whiteSpace), 'nowrap');
                }
                await toggle.focus();
                assert.equal(await toggle.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
                await page.keyboard.press('Enter');
                assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), theme === 'light' ? 'dark' : 'light');
                await page.keyboard.press('Space');
                assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), theme);
                assert.deepEqual(errors, [], path);
                await page.screenshot({ path: resolve(artifacts, `page-${theme}-${results.length}.png`), fullPage: true });
                results.push({ path, theme, width, status: response.status(), title: await page.title(), errors });
                await page.close();
            }
        }
        for (const { theme, width } of viewports) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            await page.addInitScript((selected) => localStorage.setItem('copylc-ui/theme', selected), theme);
            const url = `${origin}/`;
            await page.route(url, async (route) => {
                const response = await route.fetch();
                const html = await response.text();
                await route.fulfill({ response, body: replaceNavigation(html, fixture()) });
            });
            await page.goto(url, { waitUntil: 'domcontentloaded' });
            await page.locator('#copylc-search-dialog').waitFor({ state: 'attached' });
            const toggle = page.locator('[data-copylc-theme-toggle]');
            await toggle.click();
            assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), theme === 'light' ? 'dark' : 'light');
            await toggle.focus();
            await page.keyboard.press('Space');
            assert.equal(await page.locator('html').getAttribute('data-mantine-color-scheme'), theme);
            const card = page.locator('.copylc-user-card');
            const avatar = page.locator('.copylc-user-card__avatar');
            const initial = await avatar.boundingBox();
            assert.equal((await card.boundingBox()).width, 56);
            await avatar.hover();
            await page.waitForTimeout(250);
            assert.deepEqual(await avatar.boundingBox(), initial);
            const colors = await card.evaluate((node) => ({
                border: getComputedStyle(node).borderTopColor,
                header: getComputedStyle(document.querySelector('.copylc-header')).backgroundColor,
                name: getComputedStyle(node.querySelector('.copylc-user-card__name')).color,
                ring: getComputedStyle(node).boxShadow,
            }));
            assert.equal(colors.border, await configuredColor(page, theme, '--lc-header'));
            assert.equal(colors.name, await configuredColor(page, theme, '--lc-art-text'));
            assert.ok(colors.ring.includes(await configuredColor(page, theme, '--lc-accent')));
            await card.focus();
            await page.keyboard.press('Enter');
            assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), '');
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('.copylc-user-menu').getAttribute('open'), null);
            assert.equal(await card.evaluate((node) => node === document.activeElement), true);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth
                > document.documentElement.getBoundingClientRect().width + 1), false);
            await page.screenshot({ path: resolve(artifacts, `signed-in-fixture-${theme}-${width}.png`) });
            results.push({ fixture: true, theme, width, colors });
            await page.close();
        }
        writeFileSync(resolve(artifacts, 'results.json'), JSON.stringify(results, null, 2));
        console.log(JSON.stringify(results));
    } finally { await browser.close(); }
});
