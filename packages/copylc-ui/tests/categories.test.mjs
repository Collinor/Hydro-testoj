import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { test } from 'node:test';
import { packageRoot } from './helpers.mjs';

const compiled = { exports: {} };
runInNewContext(transformSync(readFileSync(resolve(packageRoot, 'rendering/categories.ts'), 'utf8'), {
    loader: 'ts', format: 'cjs',
}).code, { module: compiled, exports: compiled.exports });
const hooks = new Map();
compiled.exports.applyProblemCategories({ on: (name, callback) => hooks.set(name, callback) });

test('untagged category matches empty and missing tags while preserving permissions and other filters', () => {
    const visibility = { $or: [{ hidden: false }, { owner: 2 }] };
    const normal = { tag: '数学' };
    const namespace = { sort: /^prefix-/ };
    const query = { ...visibility, domainId: 'system', difficulty: { $in: [5] }, $and: [normal, { tag: '其他' }, namespace] };
    hooks.get('problem/list')(query);
    assert.equal(query.$or, visibility.$or);
    assert.equal(query.$and[0], normal);
    assert.equal(query.$and[2], namespace);
    assert.equal(query.domainId, 'system');
    assert.deepEqual(query.difficulty, { $in: [5] });
    assert.equal(JSON.stringify(query.$and[1]), JSON.stringify({ $or: [{ tag: { $exists: false } }, { tag: { $size: 0 } }] }));
    const clauses = query.$and[1].$or;
    const matches = (document) => clauses.some((clause) => (
        '$exists' in clause.tag ? !Object.hasOwn(document, 'tag') : Array.isArray(document.tag) && document.tag.length === 0
    ));
    for (const document of [{}, { tag: [] }]) assert.equal(matches(document), true);
    for (const document of [{ tag: ['数学'] }, { tag: ['其他'] }, { tag: ['其他', '数学'] }]) assert.equal(matches(document), false);
});

test('ordinary categories and queries without categories remain intact', () => {
    for (const query of [{}, { tag: '其他' }, { $and: [{ tag: '数学' }, { tag: '其他标签' }] }]) {
        const before = JSON.stringify(query);
        hooks.get('problem/list')(query);
        assert.equal(JSON.stringify(query), before);
    }
});

test('problem creation and editing discard only the reserved untagged category', () => {
    const original = ['系统测试', '其他', '数学', '其他标签', '其他'];
    for (const operation of ['add', 'edit']) {
        const document = { title: 'Untouched', tag: original };
        if (operation === 'add') hooks.get('problem/before-add')('system', 'content', 1, 2, document);
        else hooks.get('problem/before-edit')(document);
        assert.deepEqual([...document.tag], ['系统测试', '数学', '其他标签']);
        assert.equal(document.title, 'Untouched');
        assert.equal(original.length, 5);
    }
    const update = { title: 'No tag update' };
    hooks.get('problem/before-edit')(update);
    assert.equal(Object.hasOwn(update, 'tag'), false);
});
