import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { test } from 'node:test';
import {
    environment, fixture, launchBrowser, packageRoot, styles,
} from './helpers.mjs';
import { renderProfile } from './profile-fixture.mjs';
import { settingsLayout } from './sidebar-fixtures.mjs';

const sidebars = (await build({
    entryPoints: [resolve(packageRoot, 'frontend/sidebars.ts')],
    bundle: true, write: false, format: 'iife', globalName: 'CopyLCSidebars',
})).outputFiles[0].text;

test('profile sidebar follows its last content instead of stretching to the main column', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        for (const width of [1440, 768, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.setContent(`<html class="copylc-ui"><style>${styles}</style><body>
                ${renderProfile(true).html}</body></html>`);
            await page.locator('.copylc-profile__main').evaluate((element) => { element.style.minHeight = '1800px'; });
            const gap = async () => page.locator('.copylc-profile__sidebar').evaluate((sidebar) => {
                const style = getComputedStyle(sidebar);
                const children = [...sidebar.children].map((child) => ({
                    bottom: child.getBoundingClientRect().bottom,
                    margin: Math.max(0, Number.parseFloat(getComputedStyle(child).marginBottom)),
                }));
                return { actual: sidebar.getBoundingClientRect().bottom - Math.max(...children.map((child) => child.bottom)),
                    allowed: Number.parseFloat(style.paddingBottom) + Number.parseFloat(style.borderBottomWidth)
                        + Math.max(...children.map((child) => child.margin)) + 1 };
            });
            const original = await page.locator('.copylc-profile__sidebar').boundingBox();
            assert.ok((await gap()).actual <= (await gap()).allowed, JSON.stringify({ width, gap: await gap() }));
            await page.locator('.copylc-profile__sidebar').evaluate((sidebar) => {
                const content = document.createElement('p');
                content.dataset.copylcExtraProfileContent = 'true';
                content.textContent = 'Additional profile information. '.repeat(60);
                sidebar.appendChild(content);
            });
            assert.ok((await page.locator('.copylc-profile__sidebar').boundingBox()).height > original.height);
            assert.ok((await gap()).actual <= (await gap()).allowed);
            await page.locator('[data-copylc-extra-profile-content]').evaluate((element) => element.remove());
            assert.equal((await page.locator('.copylc-profile__sidebar').boundingBox()).height, original.height);
        }
    } finally { await browser.close(); }
});

test('problem metadata follows its menu before related content and preserves contest visibility and keyboard tags', async () => {
    const context = fixture();
    context.pdoc = { ...context.pdoc, docId: 42, nSubmit: 17, nAccept: 9, difficulty: 3,
        tag: ['math', '<script>unsafe</script>', 'x'.repeat(150)] };
    context.udoc = { _id: 12, uname: 'Uploader'.repeat(20) };
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 320, height: 900 } });
        await page.setContent(`<html class="copylc-ui"><style>${styles}</style><body>
          <div class="row copylc-problem-layout"><div class="copylc-problem-description">Problem</div>
            <div class="medium-3 columns copylc-problem-actions"><div data-sticky="large">
              <div class="section section--problem-sidebar"><a href="#menu">Menu</a></div>
              <div class="section" id="related"><a href="#related">Related</a></div>
              ${environment.render('copylc/problem-metadata.html', context)}
            </div></div></div></body></html>`);
        await page.addScriptTag({ content: sidebars });
        await page.evaluate(() => window.CopyLCSidebars.prepareSidebars());
        assert.equal(await page.locator('.section--problem-sidebar + .copylc-problem-metadata + #related').count(), 1);
        assert.deepEqual(await page.locator('[data-copylc-problem-stats] a').allTextContents(), ['Tried: 17', 'Accepted: 9']);
        assert.equal(await page.locator('[data-copylc-problem-info] a').getAttribute('href'), '/user_detail/12');
        const tags = page.locator('[data-copylc-problem-tags]');
        const summary = tags.locator('summary');
        await summary.focus();
        assert.equal(await summary.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
        await page.keyboard.press('Enter');
        assert.equal(await tags.evaluate((node) => node.open), true);
        assert.deepEqual(await tags.locator('.problem__tag-item').allTextContents(), context.pdoc.tag);
        assert.equal(await tags.locator('script').count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await page.keyboard.press('Space');
        assert.equal(await tags.evaluate((node) => node.open), false);
        context.tdoc = { docId: '000000000000000000000001' };
        await page.setContent(environment.render('copylc/problem-metadata.html', context));
        assert.equal(await page.locator('[data-copylc-problem-stats], [data-copylc-problem-info]').count(), 0);
        assert.equal(await page.locator('[data-copylc-problem-tags]').count(), 1);
        context.pdoc.tag = [];
        await page.setContent(environment.render('copylc/problem-metadata.html', context));
        assert.equal(await page.locator('.copylc-muted').textContent(), '(None)');
    } finally { await browser.close(); }
});

test('side menus keep their grid column and remain visible without covering the main content', async () => {
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        await page.setContent(`<!doctype html><html class="copylc-ui"><head><style>${styles}
            .row { width: 1000px; margin: 0 auto; }
            .columns { float: left; padding: 0 15px; }
            .medium-9 { width: 75%; } .medium-3 { width: 25%; }
            .main-content { min-height: 2600px; background: var(--lc-background); }
            .side-content { min-height: 350px; background: var(--lc-raised); }
        </style></head><body>
          <div class="row" data-sticky-parent><div class="medium-9 columns"><main class="main-content">Main</main></div>
            <div class="medium-3 columns"><div data-sticky="large"><aside class="side-content">Menu</aside></div></div></div>
          <div class="row" data-sticky-parent><div class="medium-9 columns"><main class="main-content">Main</main></div>
            <div class="medium-3 columns" data-sticky="large"><aside class="side-content">Menu</aside></div></div>
        </body></html>`);
        await page.addScriptTag({ content: sidebars });
        await page.evaluate(() => window.CopyLCSidebars.prepareSidebars());
        const initial = await page.evaluate(() => [...document.querySelectorAll('.row')].map((row) => {
            const main = row.querySelector('main').getBoundingClientRect();
            const side = row.querySelector('[data-copylc-sticky], [data-copylc-sticky] aside').getBoundingClientRect();
            const element = row.querySelector('[data-copylc-sticky]');
            return { main, side, position: getComputedStyle(element).position, original: element.hasAttribute('data-sticky') };
        }));
        assert.deepEqual(initial.map((item) => item.position), ['sticky', 'sticky']);
        assert.deepEqual(initial.map((item) => item.original), [false, false]);
        for (const { main, side } of initial) assert.ok(side.left >= main.right - 1 && side.top >= 0);
        await page.evaluate(() => window.scrollTo(0, 1400));
        await page.waitForTimeout(40);
        const after = await page.evaluate(() => [...document.querySelectorAll('.row')].map((row) => {
            const main = row.querySelector('main').getBoundingClientRect();
            const side = row.querySelector('[data-copylc-sticky]')?.getBoundingClientRect();
            return { main, side };
        }));
        for (const { main, side } of after) {
            assert.ok(side.top >= 0, JSON.stringify({ main, side }));
            assert.ok(side.left >= main.right - 1, JSON.stringify({ main, side }));
        }
        await page.evaluate(() => {
            const direct = document.querySelector('.columns[data-copylc-sticky]');
            window.scrollTo(0, direct.closest('.row').getBoundingClientRect().top + scrollY + 1000);
        });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        const direct = await page.evaluate(() => {
            const sidebar = document.querySelector('.columns[data-copylc-sticky]');
            return { bounds: sidebar.getBoundingClientRect().toJSON(), top: Number.parseFloat(getComputedStyle(sidebar).top) };
        });
        assert.ok(Math.abs(direct.bounds.top - direct.top) < 1, JSON.stringify(direct));
        await page.setContent(`<!doctype html><html class="copylc-ui"><head><style>${styles}</style></head><body>${settingsLayout()}</body></html>`);
        await page.addScriptTag({ content: sidebars });
        await page.evaluate(() => window.CopyLCSidebars.prepareSidebars());
        const settings = await page.evaluate(() => {
            const row = document.querySelector('[data-sticky-parent]');
            const main = row.querySelector('.medium-10.columns').getBoundingClientRect();
            const side = row.querySelector('[data-copylc-sticky]').getBoundingClientRect();
            return { main, side, original: row.querySelectorAll('[data-sticky]').length, scrollWidth: document.documentElement.scrollWidth };
        });
        assert.ok(settings.side.left >= settings.main.right - 1, JSON.stringify(settings));
        assert.equal(settings.original, 0);
        assert.ok(settings.scrollWidth <= 1440);
    } finally { await browser.close(); }
});
