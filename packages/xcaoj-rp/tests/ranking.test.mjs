import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBundled } from './load.mjs';

const { nextState, rankStates } = loadBundled('../ranking.ts');
const at = new Date('2026-10-18T04:00:00.000Z');
const state = (uid, rp, order) => ({ domainId: 'test', uid, rp, ...(order === undefined ? {} : { order, reachedAt: at }) });
const rows = (states) => Array.from(rankStates(states, [100, 50, 0]), ({ uid, rank }) => [uid, rank]);

test('ranking compares full RP decimals even when two displayed values are equal', () => {
    assert.equal((19.004).toFixed(2), (19.003).toFixed(2));
    assert.deepEqual(rows([state(2, 19.003, 1), state(3, 19.004, 2)]), [[3, 1], [2, 2]]);
});

test('equal RP uses achievement order including separate events in the same millisecond', () => {
    assert.deepEqual(rows([state(2, 20, 2), state(9, 20, 1)]), [[9, 1], [2, 2]]);
});

test('legacy equal RP remains tied and predates new achievements without inventing timestamps', () => {
    const legacy = nextState(undefined, 'test', 9, 20, 20, at, 1);
    assert.equal(legacy.reachedAt, undefined);
    assert.equal(legacy.order, undefined);
    assert.deepEqual(rows([legacy, state(2, 20), state(3, 20, 2)]), [[9, 1], [2, 1], [3, 3]]);
});

test('unchanged RP retains achievement time; a decrease and subsequent return reset it', () => {
    const first = nextState(undefined, 'test', 9, 0, 20, at, 1);
    assert.equal(nextState(first, 'test', 9, 20, 20, new Date(), 2), first);
    const dropped = nextState(first, 'test', 9, 20, 19, at, 3);
    const returned = nextState(dropped, 'test', 9, 19, 20, at, 4);
    assert.equal(returned.order, 4);
    assert.deepEqual(rows([returned, state(2, 20, 2)]), [[2, 1], [9, 2]]);
});

test('zero RP and reserved accounts do not receive a rank', () => {
    assert.deepEqual(rows([state(0, 20), state(1, 20), state(-1000, 20), state(2, 0), state(3, 0.001)]), [[3, 1]]);
});
