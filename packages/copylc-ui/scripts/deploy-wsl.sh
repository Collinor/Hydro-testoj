#!/bin/bash
set -euo pipefail
repository_root=${1:?Pass the repository path in Ubuntu}
cd "$repository_root"
export PATH="/root/.nix-profile/bin:$PATH"
test "$(id -un)" = root
command -v hydrooj
node <<'NODE'
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MongoClient } = require('mongodb');
async function check() {
    const addons = JSON.parse(fs.readFileSync('/root/.hydro/addon.json', 'utf8'));
    assert.ok(addons.includes('@hydrooj/ui-default'), 'ui-default must stay enabled');
    assert.ok(addons.includes(path.join(process.cwd(), 'packages/copylc-ui')), 'Register CopyLC before using this script');
    assert.ok(!addons.includes('@hydrooj/sixth-ui') && !addons.includes(path.join(process.cwd(), 'packages/sixth-ui')),
        'Resolve the enabled UI selection before deploying');
    const saved = JSON.parse(fs.readFileSync('/root/.pm2/dump.pm2', 'utf8')).find((entry) => entry.name === 'hydrooj');
    assert.ok(saved, 'Configure the hydrooj PM2 process before using this script');
    assert.equal(saved.username, 'root');
    assert.equal(saved.pm_exec_path, '/root/.nix-profile/bin/node');
    assert.deepEqual(saved.args, ['/root/.hydro/start-hydrooj.cjs']);
    assert.equal(saved.pm_cwd, process.cwd());
    const config = JSON.parse(fs.readFileSync('/root/.hydro/config.json', 'utf8'));
    assert.equal(typeof config.uri, 'string', 'The verified local configuration uses uri');
    const client = new MongoClient(config.uri, { serverSelectionTimeoutMS: 10000 });
    try {
        await client.connect();
        await client.db().command({ ping: 1 });
        const settings = await client.db().collection('system').find({ _id: { $in: ['server.host', 'server.port'] } },
            { projection: { _id: 1, value: 1 } }).toArray();
        assert.equal(settings.find((entry) => entry._id === 'server.host')?.value, '0.0.0.0');
        assert.equal(settings.find((entry) => entry._id === 'server.port')?.value, 8888);
        console.log('CopyLC plugin, saved PM2 configuration, MongoDB and server settings verified.');
    } finally { await client.close(); }
}
check().catch((error) => { console.error(error.message); process.exitCode = 1; });
NODE
curl --noproxy '*' --silent --show-error --max-time 5 --output /dev/null http://127.0.0.1:5050/
pm2 describe hydrooj
date -Is
cat /proc/sys/kernel/random/boot_id
uptime
ps -p 1 -o lstart=
systemctl show pm2-root -p ActiveEnterTimestamp --no-pager
log_path=/root/.pm2/logs/hydrooj-out.log
log_offset=$(wc -c < "$log_path")
wc -l "$log_path" /root/.pm2/logs/hydrooj-error.log
pm2 restart hydrooj
deadline=$((SECONDS + 300))
while [ "$SECONDS" -lt "$deadline" ]; do
    if tail -c "+$((log_offset + 1))" "$log_path" | grep -F "Template init: $repository_root/packages/copylc-ui"; then
        if [ "$(curl --noproxy '*' --silent --max-time 5 --output /dev/null --write-out '%{http_code}' http://127.0.0.1:8888/)" = 200 ]; then
            ss -ltnp | grep -F '0.0.0.0:8888'
            pm2 status
            exit 0
        fi
    fi
    sleep 2
done
echo 'Hydro did not finish this deployment within 300 seconds. Logs were preserved.' >&2
exit 1
