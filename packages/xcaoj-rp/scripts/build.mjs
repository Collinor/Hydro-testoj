import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

await build({
    absWorkingDir: fileURLToPath(new URL('../..', import.meta.url)),
    entryPoints: ['xcaoj-rp/index.ts'],
    outfile: '../.cache/xcaoj-rp/index.cjs',
    bundle: true, platform: 'node', format: 'cjs', packages: 'external',
});
console.log('XCAOJ RP build passed.');
