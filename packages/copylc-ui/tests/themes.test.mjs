import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { test } from 'node:test';
import { editorThemes, launchBrowser, monacoDefinition, packageRoot, root, styles, themes } from './helpers.mjs';

function files(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
        ? files(join(directory, entry.name)) : [join(directory, entry.name)]);
}

test('editor themes preserve original saved selections and keep editor and page preferences independent', async () => {
    const bundle = await build({
        entryPoints: [join(packageRoot, 'frontend/theme.ts')], bundle: true, write: false, format: 'cjs', platform: 'node',
    });
    const open = (entries) => {
        const saved = new Map(entries);
        const compiled = { exports: {} };
        runInNewContext(bundle.outputFiles[0].text, {
            module: compiled, exports: compiled.exports,
            document: { documentElement: { classList: { contains: () => false } } },
            localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
            window: { dispatchEvent() {} }, Event: class {},
        });
        return { api: compiled.exports, saved };
    };
    for (const name of Object.keys(editorThemes)) {
        const { api } = open([['editor.config', JSON.stringify({ theme: name })]]);
        assert.equal(api.editorTheme(), name);
        assert.equal(api.monacoTheme(), name);
    }
    const { api, saved } = open([['editor.config', '{invalid legacy config'],
        ['copylc-ui/editor-theme', 'dracula'], ['copylc-ui/theme', 'light']]);
    assert.equal(api.editorTheme(), 'dracula');
    api.selectEditorTheme('nord');
    assert.equal(api.monacoTheme(), 'nord');
    assert.equal(saved.get('copylc-ui/editor-theme'), 'nord');
    assert.equal(saved.get('copylc-ui/theme'), 'light');
    assert.equal(saved.get('editor.config'), '{invalid legacy config');
    assert.equal(api.isEditorTheme('__proto__'), false);
    assert.equal(api.editorBackgroundTransparent(), false);
    api.selectEditorBackground(true);
    assert.equal(api.editorBackgroundTransparent(), true);
    assert.equal(api.monacoTheme(), 'copylc-transparent-nord');
    assert.equal(saved.get('copylc-ui/editor-transparent-background'), 'true');
    const definition = api.monacoDefinition('light');
    const transparent = api.transparentMonacoDefinition(definition);
    for (const key of ['editor.background', 'editorGutter.background', 'minimap.background']) {
        assert.equal(transparent.colors[key], themes.light.colors['--lc-editor-transparent']);
    }
    assert.equal(transparent.rules, definition.rules);
    assert.equal(transparent.colors['editor.foreground'], definition.colors['editor.foreground']);
    assert.notEqual(definition.colors['editor.background'], transparent.colors['editor.background']);
    api.selectEditorBackground(false);
    assert.equal(api.monacoTheme(), 'nord');
    assert.equal(open([['copylc-ui/editor-transparent-background', 'true']]).api.editorBackgroundTransparent(), true);
    const fallback = open([['copylc-ui/editor-theme', 'unknown'], ['editor.config', JSON.stringify({ theme: 'dracula' })]]);
    assert.equal(fallback.api.editorTheme(), 'dracula');
});

test('component opacity scales the theme surface alpha without stacking Monaco backgrounds', async () => {
    const bundle = await build({
        entryPoints: [join(packageRoot, 'frontend/theme.ts')], bundle: true, write: false, format: 'cjs', platform: 'node',
    });
    const open = (entries) => {
        const saved = new Map(entries);
        const variables = new Map();
        let selectedTheme = 'light';
        const documentRoot = {
            classList: {
                contains: (value) => value === `theme--${selectedTheme}`,
                remove: () => {},
                add: (value) => { selectedTheme = value.slice('theme--'.length); },
            },
            style: { setProperty: (key, value) => variables.set(key, value) },
            setAttribute() {},
            toggleAttribute() {},
        };
        const compiled = { exports: {} };
        runInNewContext(bundle.outputFiles[0].text, {
            module: compiled, exports: compiled.exports,
            document: { documentElement: documentRoot, querySelector: () => null },
            localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
            window: { dispatchEvent() {} }, Event: class {},
        });
        return { api: compiled.exports, saved, variables, documentRoot };
    };
    const key = 'copylc-ui/component-background-opacity';
    const lightSurface = themes.light.colors['--lc-content-surface'].slice(0, 7);
    const tint = (color, percent) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
    const { api, saved, variables } = open([]);
    assert.equal(api.componentSurfaceOpacity(), 0.7);
    assert.equal(api.componentSurfaceCssValue('light', 0.5), tint(lightSurface, 21.4));
    assert.equal(api.componentSurfaceCssValue('dark', 0.5), tint('#262626', 21.4));
    api.selectComponentSurfaceOpacity(0.5);
    assert.equal(saved.get(key), '0.5');
    assert.equal(variables.get('--lc-content-surface'), tint(lightSurface, 21.4));
    assert.equal(variables.get('--copylc-material-input-background'), tint('#f1f5fa', 21.4));
    assert.equal(variables.get('--copylc-control-backdrop'), 'blur(16px) saturate(1.2)');
    api.applyTheme('dark', themes.dark.colors['--lc-background']);
    assert.equal(variables.get('--lc-content-surface'), tint('#262626', 21.4));
    const transparent = api.transparentMonacoDefinition(api.monacoDefinition('light'));
    for (const name of ['editor.background', 'editorGutter.background', 'minimap.background']) {
        assert.equal(transparent.colors[name], themes.dark.colors['--lc-editor-transparent']);
    }
    assert.equal(api.componentSurfaceCssValue('light', 0), tint(lightSurface, 0));
    assert.equal(api.componentSurfaceCssValue('light', 0.1), tint(lightSurface, 0));
    assert.equal(api.componentSurfaceCssValue('light', 0.3), tint(lightSurface, 8.3));
    assert.equal(api.componentSurfaceCssValue('light', 0.7), tint(lightSurface, 50));
    assert.equal(api.componentSurfaceCssValue('light', 0.8), tint(lightSurface, 66.7));
    assert.equal(api.componentSurfaceCssValue('light', 1), tint(lightSurface, 100));
    api.selectComponentSurfaceOpacity(1);
    assert.equal(variables.get('--copylc-control-backdrop'), 'none');
    api.selectComponentSurfaceOpacity(0);
    assert.equal(variables.get('--copylc-control-backdrop'), 'none');
    assert.equal(variables.get('--copylc-material-raised'), tint('#333333', 0));
    assert.equal(open([[key, 'invalid']]).api.componentSurfaceOpacity(), 0.7);
});

test('light text links keep at least 4.5 contrast on the shared content backgrounds', () => {
    const luminance = (hex) => {
        const digits = hex.slice(1);
        const expanded = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits;
        const channels = expanded.match(/../g).map((channel) => Number.parseInt(channel, 16) / 255)
            .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        return channels.reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    };
    const link = luminance(themes.light.colors['--lc-link']);
    const backgrounds = ['--lc-background', '--lc-surface', '--lc-raised', '--lc-input-background',
        '--lc-hover-background', '--lc-selected-background'];
    for (const key of backgrounds) {
        const background = luminance(themes.light.colors[key]);
        const contrast = (Math.max(link, background) + 0.05) / (Math.min(link, background) + 0.05);
        assert.ok(contrast >= 4.5, `${key}: ${contrast}`);
    }
});

test('all CopyLC color values live in the palette and references are complete and acyclic', () => {
    const sources = [...files(join(packageRoot, 'frontend')), ...files(join(packageRoot, 'templates'))]
        .filter((file) => /\.(?:ts|css|html)$/.test(file));
    const contents = sources.map((file) => {
        const source = readFileSync(file, 'utf8');
        assert.doesNotMatch(source, /(?:#|%23)[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|color)\([^)]*\)/i,
            `Move color values from ${file} to frontend/themes.json`);
        return source;
    }).join('\n');
    const keys = Object.keys(themes.light.colors).sort();
    assert.equal(themes.light.colors['--lc-tag-background'], themes.dark.colors['--lc-tag-background']);
    assert.equal(themes.light.colors['--lc-tag-background'], '#ffffff4d');
    assert.deepEqual(Object.keys(themes.dark.colors).sort(), keys);
    for (const [, key] of contents.matchAll(/var\((--lc-[\w-]+)/g)) {
        assert.ok(keys.includes(key) || ['--lc-radius', '--lc-avatar-image'].includes(key), `Missing ${key}`);
    }
    for (const [name, theme] of Object.entries(themes)) {
        assert.deepEqual(Object.keys(theme.syntax).sort(), Object.keys(themes.light.syntax).sort());
        for (const [token, value] of Object.entries(theme.syntax)) assert.match(value, /^#[\da-f]{6}$/i, `${name}: ${token}`);
        const visit = (key, path = []) => {
            assert.ok(!path.includes(key), `${name}: circular color reference ${[...path, key].join(' -> ')}`);
            assert.equal(typeof theme.colors[key], 'string', `${name}: missing ${key}`);
            assert.doesNotMatch(theme.colors[key], /[;{}<>]/, `${name}: unsafe CSS value`);
            for (const [, reference] of theme.colors[key].matchAll(/var\((--lc-[\w-]+)\)/g)) visit(reference, [...path, key]);
        };
        for (const key of keys) visit(key);
        for (const key of ['--lc-background', '--lc-neutral-background', '--lc-neutral-text']) {
            assert.match(theme.colors[key], /^#[\da-f]{3}(?:[\da-f]{3})?$/i, `${name}: ${key} must be a literal color`);
        }
        const monaco = monacoDefinition(name);
        for (const state of ['background', 'hoverBackground', 'activeBackground']) {
            const color = monaco.colors[`minimapSlider.${state}`];
            assert.equal(color, theme.colors['--lc-minimap-viewport']);
            assert.equal(color.slice(0, 7), '#ffffff');
            assert.ok(Number.parseInt(color.slice(7), 16) > 0 && Number.parseInt(color.slice(7), 16) < 255,
                `${name}: minimap viewport must leave the code overview visible`);
        }
        assert.equal(monaco.base, name === 'light' ? 'vs' : 'vs-dark');
        assert.equal(monaco.inherit, false);
        assert.ok(monaco.rules.some((rule) => rule.token === ''));
        for (const rule of monaco.rules) {
            for (const key of ['foreground', 'background']) {
                if (rule[key]) assert.match(rule[key], /^[\da-f]{6}(?:[\da-f]{2})?$/i, `${name}: ${rule.token}.${key}`);
            }
        }
        for (const [key, value] of Object.entries(monaco.colors)) assert.match(value, /^#[\da-f]{6}(?:[\da-f]{2})?$/i, `${name}: ${key}`);
    }
    const bindings = JSON.parse(readFileSync(join(packageRoot, 'frontend/monaco-colors.json'), 'utf8'));
    const identifiers = Object.values(bindings).flatMap((groups) => Object.values(groups).flat());
    assert.equal(new Set(identifiers).size, identifiers.length, 'Monaco color groups must not overlap');
    for (const category of ['colors', 'syntax']) {
        for (const role of Object.keys(bindings[category])) assert.ok(role in themes.light[category], `Missing shared role ${role}`);
    }
});

test('content cards consume theme surfaces and light outlines without stacking nested panels', async () => {
    const parse = (hex) => {
        const digits = hex.slice(1);
        return (digits.length === 3 ? [...digits].map((digit) => digit.repeat(2)).join('') : digits)
            .match(/../g).map((channel) => Number.parseInt(channel, 16));
    };
    const luminance = (channels) => channels.map((channel) => channel / 255)
        .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const browser = await launchBrowser();
    try {
        for (const [name, { colors }] of Object.entries(themes)) {
            const surface = parse(colors['--lc-content-surface']);
            assert.equal(surface.length, 4);
            if (name === 'dark') {
                assert.equal(surface[0], surface[1]);
                assert.equal(surface[1], surface[2]);
            }
            const alpha = surface[3] / 255;
            assert.ok(alpha > 0 && alpha < 1);
            for (const background of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff']) {
                const composite = parse(background).map((channel, index) => surface[index] * alpha + channel * (1 - alpha));
                for (const role of ['--lc-text', '--lc-heading', '--lc-muted', '--lc-link', '--lc-success', '--lc-error']) {
                    const first = luminance(composite);
                    const second = luminance(parse(colors[role]));
                    const contrast = (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
                    assert.ok(contrast >= 4.5, `${name}: ${role} on ${background}: ${contrast}`);
                }
            }
            const page = await browser.newPage();
            await page.setContent(`<html class="copylc-ui theme--${name}"><head><style>${styles}</style></head><body>
                <header class="copylc-header"></header><div class="copylc-dropdown__menu"></div>
                <main id="copylc-main">
                    <section class="section"><p>Card</p><button class="copylc-button">Action</button><input type="text"></section>
                    <article class="copylc-problem-description"><section class="section">Statement</section></article>
                    <aside class="copylc-home__quick"><div class="copylc-aside-note"></div></aside><aside class="copylc-profile__sidebar"></aside>
                    <a class="copylc-feature copylc-feature--0"></a><a class="copylc-feature copylc-feature--1"></a>
                    <a class="copylc-feature copylc-feature--2"></a><div class="copylc-pane"></div>
                    <section class="copylc-discussions">Discussion</section>
                </main><dialog class="copylc-activity-dialog"></dialog></body></html>`);
            const actual = await page.evaluate(() => {
                const background = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;
                const expected = (key) => {
                    const probe = document.createElement('span');
                    probe.style.color = `var(${key})`;
                    document.body.append(probe);
                    const color = getComputedStyle(probe).color;
                    probe.remove();
                    return color;
                };
                return {
                    cards: ['#copylc-main > .section', '.copylc-problem-description', '.copylc-aside-note',
                        '.copylc-profile__sidebar', '.copylc-pane', '.copylc-discussions'].map(background),
                    features: [...document.querySelectorAll('.copylc-feature')].map((node, index) => {
                        const probe = document.createElement('span');
                        const role = ['primary', 'success', 'secondary'][index];
                        probe.style.backgroundImage = `var(--copylc-material-gradient-${role})`;
                        document.body.append(probe);
                        const expectedImage = getComputedStyle(probe).backgroundImage;
                        probe.remove();
                        return { actual: getComputedStyle(node).backgroundImage, expected: expectedImage };
                    }),
                    nested: background('.copylc-problem-description .section'),
                    shadow: getComputedStyle(document.querySelector('#copylc-main > .section')).boxShadow,
                    nestedShadow: getComputedStyle(document.querySelector('.copylc-problem-description .section')).boxShadow,
                    header: background('.copylc-header'), menu: background('.copylc-dropdown__menu'),
                    button: background('.copylc-button'), input: background('input'), dialog: background('dialog'),
                    opacity: getComputedStyle(document.querySelector('.section p')).opacity,
                    expected: Object.fromEntries(['--lc-content-surface', '--lc-header', '--copylc-material-surface', '--copylc-material-raised',
                        '--copylc-material-input-background', '--lc-content-border'].map((key) => [key, expected(key)])),
                };
            });
            assert.deepEqual(actual.cards, Array.from({ length: 6 }, () => actual.expected['--lc-content-surface']));
            for (const feature of actual.features) {
                assert.match(feature.actual, /color\(srgb [^)]* \/ 0\.5\)/);
                assert.equal(feature.actual, feature.expected);
            }
            assert.equal(actual.nested, 'rgba(0, 0, 0, 0)');
            if (name === 'light') {
                assert.ok(actual.shadow.includes('inset') && actual.shadow.includes(actual.expected['--lc-content-border']), actual.shadow);
            } else assert.equal(actual.shadow, 'none');
            assert.equal(actual.nestedShadow, 'none');
            assert.equal(actual.header, actual.expected['--lc-header']);
            assert.equal(actual.menu, actual.expected['--copylc-material-surface']);
            assert.equal(actual.dialog, actual.expected['--copylc-material-surface']);
            assert.equal(actual.button, actual.expected['--copylc-material-raised']);
            assert.equal(actual.input, actual.expected['--copylc-material-input-background']);
            assert.equal(actual.opacity, '1');
            assert.equal(monacoDefinition(name).colors['editor.background'], colors['--lc-input-background'].length === 4
                ? `#${[...colors['--lc-input-background'].slice(1)].map((digit) => digit.repeat(2)).join('')}`
                : colors['--lc-input-background']);
            await page.close();
        }
    } finally { await browser.close(); }
});

test('one shared color updates titles, surfaces, text fields and status elements together', async () => {
    const bundle = await build({
        entryPoints: [join(packageRoot, 'frontend/theme.ts')], bundle: true, write: false, format: 'iife', globalName: 'CopyLCTheme',
    });
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        await page.setContent(`<html class="copylc-ui theme--light"><head><style>${styles}</style></head><body>
            <h1>Title</h1><div class="section__title">Section</div><div class="typo"><h2>Content heading</h2></div>
            <section class="section">Panel</section><div class="copylc-pane">Editor panel</div><div class="copylc-dropdown__menu">Menu</div>
            <input type="text"><textarea></textarea>
            <span class="copylc-green">Success</span><button class="copylc-button--green">Success button</button>
            </body></html>`);
        await page.addScriptTag({ content: bundle.outputFiles[0].text });
        const result = await page.evaluate(() => {
            const palette = window.CopyLCTheme.themes.light.colors;
            Object.assign(palette, {
                '--lc-heading': '#123456', '--lc-surface': '#654321',
                '--lc-input-background': '#456789', '--lc-success': '#246824',
            });
            const style = document.createElement('style');
            style.textContent = window.CopyLCTheme.themeStyles();
            document.head.appendChild(style);
            const colors = (selector, property) => [...document.querySelectorAll(selector)].map((element) => getComputedStyle(element)[property]);
            return {
                headings: colors('h1, .section__title, .typo h2', 'color'),
                surfaces: colors('.section, .copylc-pane, .copylc-dropdown__menu', 'backgroundColor'),
                inputs: colors('input, textarea', 'backgroundColor'),
                success: colors('.copylc-green, .copylc-button--green', 'color'),
            };
        });
        assert.deepEqual(result.headings, Array.from({ length: 3 }, () => 'rgb(18, 52, 86)'));
        assert.deepEqual(result.surfaces.slice(0, 2), ['rgb(101, 67, 33)', 'rgb(101, 67, 33)']);
        const channels = (color) => color.match(/[\d.]+/g).map(Number);
        for (const [color, rgb] of [[result.surfaces[2], [101, 67, 33]], ...result.inputs.map((input) => [input, [69, 103, 137]])]) {
            assert.deepEqual(channels(color).slice(0, 3).map((channel) => Math.round(channel * 255)), rgb);
            assert.equal(channels(color)[3], 0.5);
        }
        assert.deepEqual(result.success, Array.from({ length: 2 }, () => 'rgb(36, 104, 36)'));
    } finally { await browser.close(); }
});

test('real Monaco consumes configured syntax and UI colors and accepts palette edits', async () => {
    const bundle = await build({
        stdin: { resolveDir: root, contents: `
            import * as monaco from 'monaco-editor/editor';
            import { loadEditorTheme, registerMonacoThemes, selectEditorTheme, themes, watchMonacoTheme } from './packages/copylc-ui/frontend/theme';
            window.monacoPaletteTest = { monaco, loadEditorTheme, registerMonacoThemes, selectEditorTheme, themes, watchMonacoTheme };
        ` },
        bundle: true, write: false, format: 'iife', outfile: 'monaco.js', loader: { '.ttf': 'dataurl', '.svg': 'dataurl' },
    });
    const browser = await launchBrowser();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.setContent('<div id="editor" style="width:800px;height:400px"></div><div id="syntax"></div>');
        await page.addStyleTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.css')).text });
        await page.addScriptTag({ content: bundle.outputFiles.find((file) => file.path.endsWith('.js')).text });
        const result = await page.evaluate(async () => {
            const { monaco, registerMonacoThemes, themes: palettes } = window.monacoPaletteTest;
            monaco.languages.register({ id: 'copylc-palette-test' });
            monaco.languages.setMonarchTokensProvider('copylc-palette-test', { tokenizer: { root: [[/[a-z]+/, 'keyword']] } });
            registerMonacoThemes(monaco);
            const host = document.querySelector('#editor');
            const syntax = document.querySelector('#syntax');
            const editor = monaco.editor.create(host, { value: 'hello', language: 'copylc-palette-test', theme: 'copylc-light' });
            const output = [];
            const sample = async (theme) => {
                editor.updateOptions({ theme: `copylc-${theme}` });
                syntax.innerHTML = await monaco.editor.colorize('hello', 'copylc-palette-test', {});
                const span = syntax.querySelector('span[class]');
                const normalize = (value) => {
                    const probe = document.createElement('span');
                    probe.style.color = value;
                    syntax.appendChild(probe);
                    const color = getComputedStyle(probe).color;
                    probe.remove();
                    return color;
                };
                output.push({
                    theme, html: syntax.innerHTML, syntax: getComputedStyle(span).color,
                    expectedSyntax: normalize(palettes[theme].syntax.keyword),
                    background: getComputedStyle(host.querySelector('.monaco-editor')).backgroundColor,
                    expectedBackground: normalize(palettes[theme].colors['--lc-input-background']),
                });
            };
            await sample('light');
            await sample('dark');
            palettes.light.syntax.keyword = '#123456';
            palettes.light.colors['--lc-input-background'] = '#654321';
            registerMonacoThemes(monaco);
            await sample('light');
            editor.getModel().dispose();
            editor.dispose();
            return output;
        });
        for (const sample of result) {
            assert.equal(sample.syntax, sample.expectedSyntax, sample.html);
            assert.equal(sample.background, sample.expectedBackground);
        }
        assert.notEqual(result[0].syntax, result[2].syntax);
        assert.notEqual(result[0].background, result[2].background);
        await page.evaluate(() => {
            const { monaco, watchMonacoTheme } = window.monacoPaletteTest;
            document.documentElement.className = 'copylc-ui theme--dark';
            document.documentElement.dataset.mantineColorScheme = 'dark';
            watchMonacoTheme(async () => ({ monaco }));
        });
        await page.waitForFunction(() => document.querySelector('#editor .monaco-editor') === null);
        await page.evaluate(() => {
            const { monaco } = window.monacoPaletteTest;
            const editor = monaco.editor.create(document.querySelector('#editor'), { theme: 'vs', value: 'ordinary editor' });
            Promise.resolve().then(() => editor.updateOptions({ theme: 'vs' }));
            window.inheritedEditor = editor;
        });
        await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.monaco-editor')).backgroundColor === expected,
            result[1].expectedBackground);
        await page.evaluate(() => window.inheritedEditor.updateOptions({ theme: 'vs', fontSize: 18 }));
        assert.equal(await page.locator('.monaco-editor').evaluate((element) => getComputedStyle(element).backgroundColor),
            result[1].expectedBackground);
        assert.equal(await page.evaluate(() => window.inheritedEditor.getRawOptions().fontSize), 18);
        await page.evaluate(() => {
            document.documentElement.className = 'copylc-ui theme--light';
            document.documentElement.dataset.mantineColorScheme = 'light';
        });
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.monaco-editor')).backgroundColor === 'rgb(101, 67, 33)');
        await page.evaluate(() => window.inheritedEditor.updateOptions({ theme: 'vs-dark' }));
        assert.equal(await page.locator('.monaco-editor').evaluate((element) => getComputedStyle(element).backgroundColor),
            'rgb(101, 67, 33)');
        await page.evaluate(() => window.monacoPaletteTest.selectEditorTheme('dark'));
        await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.monaco-editor')).backgroundColor === expected,
            result[1].expectedBackground);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), 'light');
        await page.evaluate(() => {
            window.inheritedEditor.updateOptions({ theme: 'vs', fontSize: 20 });
            window.inheritedEditor.setValue('input must preserve the selected editor theme');
            document.documentElement.dataset.mantineColorScheme = 'dark';
            document.documentElement.dataset.mantineColorScheme = 'light';
        });
        assert.equal(await page.locator('.monaco-editor').evaluate((element) => getComputedStyle(element).backgroundColor),
            result[1].expectedBackground);
        assert.equal(await page.evaluate(() => window.inheritedEditor.getRawOptions().fontSize), 20);
        const assets = new Map(Object.entries(editorThemes).map(([name, label]) => [name,
            readFileSync(join(root, 'node_modules/monaco-themes/themes', `${label}.json`), 'utf8')]));
        let failTheme = true;
        await page.route('https://copylc-theme.test/monaco/themes/**', async (route) => {
            const label = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)).slice(0, -5);
            if (label === editorThemes.nord && failTheme) {
                failTheme = false;
                await route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
                return;
            }
            const name = Object.keys(editorThemes).find((key) => editorThemes[key] === label);
            assert.ok(name, label);
            await route.fulfill({ status: 200, contentType: 'application/json',
                headers: { 'Access-Control-Allow-Origin': '*' }, body: assets.get(name) });
        });
        await page.evaluate(() => { window.UiContext = { cdn_prefix: 'https://copylc-theme.test/' }; });
        assert.match(await page.evaluate(async () => {
            try { await window.monacoPaletteTest.loadEditorTheme('nord', window.monacoPaletteTest.monaco); } catch (error) {
                return error.message;
            }
            return '';
        }), /503/);
        for (const name of Object.keys(editorThemes)) {
            const definition = await page.evaluate(async (selected) => {
                const { loadEditorTheme, monaco } = window.monacoPaletteTest;
                return loadEditorTheme(selected, monaco);
            }, name);
            const expected = JSON.parse(assets.get(name));
            assert.deepEqual(definition.rules, expected.rules, name);
            assert.equal(definition.colors['editor.background'], expected.colors['editor.background'], name);
        }
        await page.evaluate(() => window.monacoPaletteTest.selectEditorTheme('dracula'));
        const dracula = JSON.parse(assets.get('dracula'));
        const expectedBackground = await page.evaluate((color) => {
            const node = document.createElement('span');
            node.style.color = color;
            document.body.append(node);
            const normalized = getComputedStyle(node).color;
            node.remove();
            return normalized;
        }, dracula.colors['editor.background']);
        await page.waitForFunction((expected) => getComputedStyle(document.querySelector('.monaco-editor')).backgroundColor === expected,
            expectedBackground);
        await page.evaluate(() => {
            window.inheritedEditor.updateOptions({ theme: 'vs' });
            window.inheritedEditor.setValue('preserve Dracula while typing');
        });
        assert.equal(await page.locator('.monaco-editor').evaluate((element) => getComputedStyle(element).backgroundColor), expectedBackground);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.mantineColorScheme), 'light');
        await page.evaluate(() => {
            window.inheritedEditor.getModel().dispose();
            window.inheritedEditor.dispose();
        });
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
