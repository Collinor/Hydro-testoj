import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { test } from 'node:test';
import nunjucks from 'nunjucks';

const filename = resolve(dirname(fileURLToPath(import.meta.url)), '../rendering/loader.ts');
const compiled = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' }).code;
const compiledModule = { exports: {} };
runInNewContext(compiled, { require: createRequire(import.meta.url), module: compiledModule, exports: compiledModule.exports });
const { CopyLCLoader } = compiledModule.exports;

test('CopyLC loads a complete snapshot before its first render and keeps its own cache', () => {
    const directory = mkdtempSync(join(tmpdir(), 'copylc-loader-'));
    try {
        const upstream = join(directory, 'default');
        const copylc = join(directory, 'copylc');
        mkdirSync(upstream);
        mkdirSync(copylc);
        writeFileSync(join(upstream, 'main.html'), '{% extends "layout.html" %}{% block content %}content{% endblock %}');
        writeFileSync(join(upstream, 'layout.html'), 'default {% block content %}{% endblock %}');
        writeFileSync(join(copylc, 'layout.html'), 'copylc {% block content %}{% endblock %}');
        const loader = new CopyLCLoader([upstream, copylc]);
        const environment = new nunjucks.Environment(loader);
        assert.equal(environment.render('main.html'), 'copylc content');
        writeFileSync(join(upstream, 'layout.html'), 'later-default {% block content %}{% endblock %}');
        writeFileSync(join(copylc, 'layout.html'), 'later-copylc {% block content %}{% endblock %}');
        assert.equal(environment.render('main.html'), 'copylc content');
        assert.equal(new nunjucks.Environment(new CopyLCLoader([upstream, copylc])).render('main.html'), 'later-copylc content');
        assert.equal(loader.getSource('../layout.html'), null);
        assert.equal(loader.getSource('toString'), null);
        const development = new nunjucks.Environment(new CopyLCLoader([upstream, copylc], true));
        assert.equal(development.render('main.html'), 'later-copylc content');
        writeFileSync(join(copylc, 'layout.html'), 'edited {% block content %}{% endblock %}');
        assert.equal(development.render('main.html'), 'edited content');
    } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('missing template directories stop registration instead of serving a partial snapshot', () => {
    const directory = mkdtempSync(join(tmpdir(), 'copylc-loader-'));
    try {
        assert.throws(() => new CopyLCLoader([join(directory, 'missing')]), /ENOENT/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
