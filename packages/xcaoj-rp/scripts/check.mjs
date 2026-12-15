import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const parsed = ts.parseJsonConfigFileContent({
    compilerOptions: {
        target: 'es2022', lib: ['esnext', 'DOM'], module: 'preserve', moduleResolution: 'bundler',
        esModuleInterop: true, experimentalDecorators: true, skipLibCheck: true, noEmit: true, strict: false,
    },
    include: ['*.ts'],
}, ts.sys, packageRoot);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => resolve(packageRoot, '../..'),
        getCanonicalFileName: (filename) => filename,
        getNewLine: () => '\n',
    }));
}
assert.ok(parsed.fileNames.length);
console.log('XCAOJ RP type check passed.');
