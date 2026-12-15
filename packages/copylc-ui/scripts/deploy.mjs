import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
function run(command, args) {
    const result = spawnSync(command, args, { cwd: repositoryRoot, stdio: 'inherit' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${command} failed; inspect the retained output and Hydro logs.`);
}

assert.equal(process.platform, 'win32', 'Run this launcher from Windows with Ubuntu WSL and the existing root PM2 service.');
run('wsl.exe', ['-l', '-v']);
const buildTemporaryDirectory = resolve(repositoryRoot, '.cache/deploy-temp');
mkdirSync(buildTemporaryDirectory, { recursive: true });
process.env.TEMP = buildTemporaryDirectory;
process.env.TMP = buildTemporaryDirectory;
run('cmd.exe', ['/d', '/s', '/c', 'yarn build:ui']);
const linuxRoot = execFileSync('wsl.exe', ['-d', 'Ubuntu', '-u', 'root', '--exec', 'wslpath', '-u', repositoryRoot.replaceAll('\\', '/')],
    { encoding: 'utf8' }).trim();
assert.ok(linuxRoot.startsWith('/'), 'WSL did not return an absolute repository path.');
run('wsl.exe', ['-d', 'Ubuntu', '-u', 'root', '--exec', 'bash', `${linuxRoot}/packages/copylc-ui/scripts/deploy-wsl.sh`, linuxRoot]);

const origin = 'http://localhost:8888';
const response = await fetch(origin, { signal: AbortSignal.timeout(15000) });
assert.equal(response.status, 200);
const html = await response.text();
assert.match(html, /class="copylc-ui /);
const assetPatterns = [
    /src="(\/copylc-ui\.js\?v=[a-f0-9]{64})"/,
    /href="(\/copylc-ui\.css\?v=[a-f0-9]{64})"/,
    /src="([^"]*\/hydro-[^"/?]+\.js\?v=[a-f0-9]{64})"/,
];
await Promise.all(assetPatterns.map(async (pattern) => {
    const match = html.match(pattern);
    assert.ok(match, `Versioned UI asset URL was not found for ${pattern}.`);
    const url = new URL(match[1], origin);
    const asset = await fetch(url, { signal: AbortSignal.timeout(15000) });
    assert.equal(asset.status, 200);
    const contents = Buffer.from(await asset.arrayBuffer());
    assert.equal(createHash('sha256').update(contents).digest('hex'), url.searchParams.get('v'));
    if (url.pathname === '/copylc-ui.css') {
        assert.ok(contents.toString().endsWith(readFileSync(resolve(repositoryRoot, 'packages/copylc-ui/frontend/copylc-ui.css'), 'utf8')),
            'The deployed stylesheet differs from the current source.');
    }
}));
await Promise.all(['copylc-empty-light.png', 'copylc-empty-dark.png'].map(async (filename) => {
    const asset = await fetch(new URL(`/${filename}`, origin), { signal: AbortSignal.timeout(15000) });
    assert.equal(asset.status, 200, filename);
    assert.equal(asset.headers.get('content-type'), 'image/png', filename);
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()),
        readFileSync(resolve(repositoryRoot, 'packages/copylc-ui/public', filename)), filename);
}));
console.log('CopyLC deployed: Windows HTTP 200 and current assets verified at http://localhost:8888/. Run browser checks before delivery.');
