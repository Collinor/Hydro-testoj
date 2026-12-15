import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync, transformSync } from 'esbuild';

const require = createRequire(import.meta.url);

function evaluate(code, overrides, globals) {
    const compiledModule = { exports: {} };
    runInNewContext(code, {
        module: compiledModule, exports: compiledModule.exports,
        require: (name) => Object.hasOwn(overrides, name) ? overrides[name] : require(name),
        ...globals,
    });
    return compiledModule.exports;
}

export function loadBundled(relativePath, overrides = {}, globals = {}) {
    const code = buildSync({
        entryPoints: [fileURLToPath(new URL(relativePath, import.meta.url))],
        bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false,
    }).outputFiles[0].text;
    return evaluate(code, overrides, globals);
}

export function loadSource(url, overrides = {}, globals = {}) {
    return evaluate(transformSync(readFileSync(url, 'utf8'), { loader: 'ts', format: 'cjs' }).code, overrides, globals);
}
