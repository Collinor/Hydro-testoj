import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { test } from 'node:test';

const compiled = transformSync(readFileSync(new URL('../calculator.ts', import.meta.url), 'utf8'), {
    loader: 'ts', format: 'cjs',
}).code;
const compiledModule = { exports: {} };
runInNewContext(compiled, { module: compiledModule, exports: compiledModule.exports });
const { UserScore } = compiledModule.exports;
const start = new Date('2026-09-18T12:00:00.000Z');
const now = new Date('2026-10-18T12:00:00.000Z');

test('empty score is zero and missing slots remain zero', () => {
    const score = new UserScore(start, now);
    assert.equal(score.result().rp, 0);
    for (let count = 0; count < 5; count++) score.add({ difficulty: 10, publishedAt: start });
    assert.equal(score.result().best50, 1);
    assert.equal(score.result().new15, 50 / 15);
    assert.equal(score.result().rp, 1 + 50 / 15);
});

test('highest 50 and highest recent 15 are selected independently with overlap', () => {
    const score = new UserScore(start, now);
    for (let count = 0; count < 60; count++) score.add({ difficulty: 8 });
    for (let count = 0; count < 20; count++) score.add({ difficulty: 10, publishedAt: start });
    for (let count = 0; count < 20; count++) score.add({ difficulty: 1, publishedAt: start });
    assert.equal(score.result().best50, (20 * 10 + 30 * 8) / 50);
    assert.equal(score.result().new15, 10);
    assert.equal(score.result().rp, 18.8);
});

test('previous month includes its start and excludes its end and unknown publication', () => {
    const score = new UserScore(start, now);
    score.add({ difficulty: 1, publishedAt: new Date(start.getTime() - 1) });
    score.add({ difficulty: 2, publishedAt: start });
    score.add({ difficulty: 3, publishedAt: now });
    score.add({ difficulty: 4, publishedAt: new Date(now.getTime() + 1) });
    score.add({ difficulty: 5 });
    assert.equal(score.result().best50, 15 / 50);
    assert.equal(score.result().new15, 2 / 15);
});

test('insertion order does not affect either score', () => {
    const items = Array.from({ length: 120 }, (_value, index) => ({
        difficulty: index % 10 + 1,
        publishedAt: index % 2 ? start : undefined,
    }));
    const forward = new UserScore(start, now);
    const reverse = new UserScore(start, now);
    for (const item of items) forward.add(item);
    for (const item of items.toReversed()) reverse.add(item);
    assert.deepEqual(forward.result(), reverse.result());
});

test('invalid windows and difficulty do not produce corrupt RP', () => {
    assert.throws(() => new UserScore(now, start), /Invalid RP calculation window/);
    assert.throws(() => new UserScore(new Date(NaN), now), /Invalid RP calculation window/);
    const score = new UserScore(start, now);
    for (const difficulty of [NaN, Infinity, -1]) {
        assert.throws(() => score.add({ difficulty }), /Invalid problem difficulty/);
    }
});

test('all configured levels contribute their exact value, including zero', () => {
    for (let difficulty = 0; difficulty <= 10; difficulty++) {
        const score = new UserScore(start, now);
        score.add({ difficulty, publishedAt: start });
        assert.equal(score.result().best50, difficulty / 50);
        assert.equal(score.result().new15, difficulty / 15);
    }
});
