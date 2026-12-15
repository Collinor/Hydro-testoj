import moment from 'moment-timezone';

export function previousMonth(now: Date, timeZone: string) {
    if (!Number.isFinite(now.getTime()) || !moment.tz.zone(timeZone)) throw new Error('Invalid RP calendar configuration.');
    const end = moment.tz(now, timeZone).startOf('month');
    return { start: end.clone().subtract(1, 'month').toDate(), end: end.toDate() };
}

export function currentMonth(now: Date, timeZone: string) {
    if (!Number.isFinite(now.getTime()) || !moment.tz.zone(timeZone)) throw new Error('Invalid RP calendar configuration.');
    const start = moment.tz(now, timeZone).startOf('month');
    return { start: start.toDate(), end: start.clone().add(1, 'month').toDate() };
}
