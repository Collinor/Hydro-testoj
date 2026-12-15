import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBundled } from './load.mjs';

const { currentMonth, previousMonth } = loadBundled('../calendar.ts');

test('previous complete month follows Shanghai midnight rather than rolling 30 days', () => {
    const { start, end } = previousMonth(new Date('2026-10-18T12:00:00.000Z'), 'Asia/Shanghai');
    assert.equal(start.toISOString(), '2026-08-31T16:00:00.000Z');
    assert.equal(end.toISOString(), '2026-09-30T16:00:00.000Z');
});

test('year rollover and leap February preserve complete calendar months', () => {
    const january = previousMonth(new Date('2026-01-01T00:00:00.000Z'), 'Asia/Shanghai');
    assert.equal(january.start.toISOString(), '2025-11-30T16:00:00.000Z');
    assert.equal(january.end.toISOString(), '2025-12-31T16:00:00.000Z');
    const march = previousMonth(new Date('2024-03-15T00:00:00.000Z'), 'Asia/Shanghai');
    assert.equal(march.start.toISOString(), '2024-01-31T16:00:00.000Z');
    assert.equal(march.end.toISOString(), '2024-02-29T16:00:00.000Z');
});

test('current month follows the configured timezone and excludes the next month', () => {
    const { start, end } = currentMonth(new Date('2026-10-18T12:00:00.000Z'), 'Asia/Shanghai');
    assert.equal(start.toISOString(), '2026-09-30T16:00:00.000Z');
    assert.equal(end.toISOString(), '2026-10-31T16:00:00.000Z');
});

test('invalid calendar inputs are rejected', () => {
    assert.throws(() => previousMonth(new Date(NaN), 'Asia/Shanghai'), /Invalid RP calendar/);
    assert.throws(() => previousMonth(new Date(), 'invalid-zone'), /Invalid RP calendar/);
});
