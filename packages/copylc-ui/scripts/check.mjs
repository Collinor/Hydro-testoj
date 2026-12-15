import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import nunjucks from 'nunjucks';
import ts from 'typescript';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(packageRoot, '../..');
const source = (filename) => readFileSync(join(root, filename), 'utf8').replace(/\r\n/g, '\n');
const baseline = JSON.parse(readFileSync(join(packageRoot, 'compatibility.json'), 'utf8'));
const changed = Object.entries(baseline.files).filter(([filename, digest]) => (
    createHash('sha256').update(source(filename)).digest('hex') !== digest
)).map(([filename]) => filename);
assert.deepEqual(changed, [], 'Upstream contracts changed; review these files before deploying CopyLC:\n'
+ `${changed.join('\n')}\nSee packages/copylc-ui/UPGRADING.md.`);

const configPath = join(root, 'tsconfig.ui.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent({
    ...config.config,
    include: [
        'packages/copylc-ui/frontend/**/*.ts',
        'packages/copylc-ui/index.ts',
        'packages/copylc-ui/rendering/**/*.ts',
        'packages/ui-default/typed.d.ts',
        'packages/ui-default/index.ts',
        'packages/hydrooj/src/settings.ts',
    ],
    compilerOptions: {
        ...config.config.compilerOptions,
        paths: { ...config.config.compilerOptions.paths, 'markdown-it': ['./node_modules/markdown-it'] },
        noEmit: true, composite: false, incremental: false,
    },
}, ts.sys, root);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (filename) => filename,
        getNewLine: () => '\n',
    }));
}

const environment = new nunjucks.Environment(new nunjucks.FileSystemLoader([
    join(packageRoot, 'templates'), join(root, 'packages/ui-default/templates'),
]));
function files(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => (
        entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]
    ));
}
const templates = files(join(packageRoot, 'templates')).filter((filename) => filename.endsWith('.html'));
const languages = readdirSync(join(root, 'packages/hydrooj/locales')).filter((filename) => filename.endsWith('.yaml'))
    .filter((filename) => load(readFileSync(join(root, 'packages/hydrooj/locales', filename), 'utf8')).__interface);
const locales = languages.map((filename) => ({ filename, messages: load(readFileSync(join(packageRoot, 'locales', filename), 'utf8')) }));
const placeholders = (text) => [...text.matchAll(/\{\d+\}/g)].map((match) => match[0]).sort();
for (const { filename, messages } of locales) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(locales[0].messages).sort(), `Locale keys differ: ${filename}`);
    for (const [key, text] of Object.entries(messages)) {
        assert.ok(typeof text === 'string' && text.trim() && text !== key, `Missing translation: ${filename}: ${key}`);
        assert.deepEqual(placeholders(text), placeholders(locales[0].messages[key]), `Placeholders differ: ${filename}: ${key}`);
    }
}
const translatedKeys = new Set();
function translationKeys(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'i18n'
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) translatedKeys.add(node.arguments[0].text);
    ts.forEachChild(node, translationKeys);
}
for (const file of program.getSourceFiles()) {
    if (file.fileName.startsWith(join(packageRoot, 'frontend'))) translationKeys(file);
}
for (const filename of templates) {
    const contents = readFileSync(filename, 'utf8');
    const name = relative(join(packageRoot, 'templates'), filename).replace(/\\/g, '/');
    nunjucks.compile(contents, environment, name, true);
    const tree = nunjucks.parser.parse(contents);
    for (const call of tree.findAll(nunjucks.nodes.FunCall)) {
        if (call.name.value === '_' && call.args.children[0] instanceof nunjucks.nodes.Literal) {
            translatedKeys.add(call.args.children[0].value);
        }
    }
    for (const nodeType of [nunjucks.nodes.Extends, nunjucks.nodes.Include, nunjucks.nodes.Import, nunjucks.nodes.FromImport]) {
        for (const node of tree.findAll(nodeType)) {
            if (node.template instanceof nunjucks.nodes.Literal) environment.getTemplate(node.template.value, true);
        }
    }
}
for (const key of translatedKeys) {
    if (key.startsWith('copylc.')) {
        for (const locale of locales) assert.equal(typeof locale.messages[key], 'string', `Missing locale key: ${locale.filename}: ${key}`);
    }
}
console.log(`CopyLC: types, ${templates.length} templates, ${locales.length} locales, `
    + `${Object.keys(baseline.files).length} upstream contracts passed.`);
