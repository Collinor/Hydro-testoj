import moment from 'moment-timezone';
import { ObjectId } from 'mongodb';
import {
    ContestModel, Context, Handler, param, PERM, PermissionError, ProblemModel,
    RecordModel, SystemModel, Types, UserModel, UserNotFoundError, ValidationError,
} from 'hydrooj';

export function activityWindow(now: Date, timeZone: string) {
    if (!Number.isFinite(now.getTime()) || !moment.tz.zone(timeZone)) throw new Error('Invalid activity calendar configuration.');
    const end = moment.tz(now, timeZone).startOf('day').add(1, 'day');
    return { start: end.clone().subtract(1, 'year'), end };
}

async function activityQuery(handler: Handler, uid: number, start: moment.Moment, end: moment.Moment) {
    const domainId = handler.args.domainId;
    const query = {
        domainId, uid,
        _id: { $gte: ObjectId.createFromTime(start.unix()), $lt: ObjectId.createFromTime(end.unix()) },
    };
    const contestIds = (await RecordModel.coll.distinct('contest', query))
        .filter((id) => id && !RecordModel.RECORD_PRETEST.equals(id) && !RecordModel.RECORD_GENERATE.equals(id));
    const groups = contestIds.length ? await UserModel.listGroup(domainId, handler.user._id) : [];
    const contests = await Promise.all(contestIds.map((id) => ContestModel.get(domainId, id)));
    const visible = contests.filter((contest) => {
        if (!contest) return false;
        if (contest.assign?.length && !handler.user.own(contest) && !handler.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)
            && !contest.assign.some((name) => groups.some((group) => group.name === name))) return false;
        return ContestModel.canShowScoreboard.call(handler, contest, true)
            && (uid === handler.user._id
                ? ContestModel.canShowSelfRecord.call(handler, contest, true)
                : ContestModel.canShowRecord.call(handler, contest, true));
    });
    return { ...query, $or: [{ contest: null }, { contest: { $in: visible.map((contest) => contest.docId) } }] };
}

export async function readActivity(handler: Handler, uid: number, timeZone: string, now = new Date()) {
    if (handler.user._id !== uid && !handler.user.hasPerm(PERM.PERM_VIEW_RECORD)) return { available: false };
    const { start, end } = activityWindow(now, timeZone);
    const query = await activityQuery(handler, uid, start, end);
    const counts = await RecordModel.coll.aggregate<{ _id: string, count: number }>([
        { $match: query },
        { $group: { _id: { $dateToString: { date: { $toDate: '$_id' }, format: '%Y-%m-%d', timezone: timeZone } }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } },
    ]).toArray();
    const byDay = new Map(counts.map((day) => [day._id, day.count]));
    const days: { date: string, count: number }[] = [];
    for (const date = start.clone(); date.isBefore(end); date.add(1, 'day')) {
        const key = date.format('YYYY-MM-DD');
        days.push({ date: key, count: byDay.get(key) || 0 });
    }
    return { available: true, timeZone, days };
}

export async function readActivityDay(handler: Handler, uid: number, date: string, timeZone: string, page = 1, now = new Date()) {
    if (handler.user._id !== uid && !handler.user.hasPerm(PERM.PERM_VIEW_RECORD)) return { available: false };
    const window = activityWindow(now, timeZone);
    const start = moment.tz(date, 'YYYY-MM-DD', true, timeZone);
    if (!start.isValid() || start.format('YYYY-MM-DD') !== date || start.isBefore(window.start)
        || !start.isBefore(window.end)) throw new ValidationError('date');
    if (!Number.isSafeInteger(page) || page < 1) throw new ValidationError('page');
    const query = await activityQuery(handler, uid, start, start.clone().add(1, 'day'));
    const limit = SystemModel.get('pagination.problem');
    const entries = await RecordModel.coll.aggregate<{ _id: number }>([
        { $match: query }, { $group: { _id: '$pid' } }, { $sort: { _id: 1 } },
        { $skip: (page - 1) * limit }, { $limit: limit + 1 },
    ]).toArray();
    const pids = entries.slice(0, limit).map((entry) => entry._id);
    const pdict = await ProblemModel.getList(handler.args.domainId, pids, true, false, ProblemModel.PROJECTION_LIST, true);
    const problems = pids.map((pid) => pdict[pid]).filter((problem) => problem && ProblemModel.canViewBy(problem, handler.user))
        .map((problem) => ({
            pid: problem.pid || String(problem.docId), title: problem.title,
            url: handler.url('problem_detail', { pid: problem.pid || problem.docId }),
        }));
    return { available: true, date, timeZone, problems, nextPage: entries.length > limit ? page + 1 : null };
}

export function applyActivity(ctx: Context, timeZone: string) {
    class ActivityDayHandler extends Handler {
        @param('uid', Types.Int)
        @param('date', Types.String)
        @param('page', Types.PositiveInt, true)
        async get(domainId: string, uid: number, date: string, page = 1) {
            this.response.addHeader('Cache-Control', 'no-store');
            if (this.user._id !== uid) this.checkPerm(PERM.PERM_VIEW_RECORD);
            if (!await UserModel.getById(domainId, uid)) throw new UserNotFoundError(uid);
            const result = await readActivityDay(this, uid, date, timeZone, page);
            if (!result.available) throw new PermissionError(PERM.PERM_VIEW_RECORD);
            this.response.type = 'application/json';
            this.response.body = result;
        }
    }
    ctx.Route('xcaoj_rp_activity_day', '/user/:uid/activity', ActivityDayHandler);
    ctx.on('handler/after/UserDetail', async (handler: Handler) => {
        if (handler.response.template !== 'user_detail.html') return;
        handler.response.body.copylcActivity = await readActivity(handler, handler.response.body.udoc._id, timeZone);
        if (handler.response.body.copylcActivity.available) {
            handler.response.body.copylcActivity.dayUrl = handler.url('xcaoj_rp_activity_day', { uid: handler.response.body.udoc._id });
        }
    });
}
