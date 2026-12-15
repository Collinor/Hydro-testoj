import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBundled } from './load.mjs';

const { activityWindow, readActivity, readActivityDay } = loadBundled('../activity.ts', { hydrooj: {
    PERM: { PERM_VIEW_RECORD: 1 }, ValidationError: Error,
} });

test('activity covers a complete rolling year including today in the configured timezone', () => {
    for (const [now, start, end, days] of [
        ['2026-10-19T04:00:00Z', '2025-10-20', '2026-10-20', 365],
        ['2024-02-29T04:00:00Z', '2023-03-01', '2024-03-01', 366],
        ['2026-12-31T16:00:00Z', '2026-01-02', '2027-01-02', 365],
    ]) {
        const window = activityWindow(new Date(now), 'Asia/Shanghai');
        assert.equal(window.start.format('YYYY-MM-DD'), start);
        assert.equal(window.end.format('YYYY-MM-DD'), end);
        assert.equal(window.end.diff(window.start, 'days'), days);
    }
    const daylight = activityWindow(new Date('2024-03-10T12:00:00Z'), 'America/New_York');
    assert.equal(daylight.start.format('HH:mm'), '00:00');
    assert.equal(daylight.end.format('HH:mm'), '00:00');
    assert.throws(() => activityWindow(new Date(NaN), 'Asia/Shanghai'));
    assert.throws(() => activityWindow(new Date(), 'invalid-zone'));
});

test('a visitor without record permission receives no activity data and triggers no query', async () => {
    const result = await readActivity({ user: { _id: 0, hasPerm: () => false } }, 2, 'Asia/Shanghai');
    assert.equal(result.available, false);
    assert.equal(result.days, undefined);
    assert.equal((await readActivityDay({ user: { _id: 0, hasPerm: () => false } }, 2, '2026-10-19', 'Asia/Shanghai')).available, false);
});

test('daily problems reject invalid dates, dates outside the calendar and invalid pages before querying', async () => {
    const handler = { user: { _id: 2 } };
    await Promise.all(['2026-02-30', '2026-2-3', '2025-10-19', '2026-10-20', 'invalid'].map((date) =>
        assert.rejects(readActivityDay(handler, 2, date, 'Asia/Shanghai', 1, new Date('2026-10-19T12:00:00Z')))));
    await Promise.all([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map((page) =>
        assert.rejects(readActivityDay(handler, 2, '2026-10-19', 'Asia/Shanghai', page, new Date('2026-10-19T12:00:00Z')))));
});
