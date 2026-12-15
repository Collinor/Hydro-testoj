import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';
import { test } from 'node:test';
import Schema from 'schemastery';
import { Counter } from '@hydrooj/utils';
import { loadBundled, loadSource } from './load.mjs';

const activityHandlerMocks = { Handler: class {}, param: () => () => {}, Types: {}, ValidationError: Error,
    PermissionError: Error, UserNotFoundError: Error };

test('profile activity aggregates real MongoDB records without writing to application collections', async () => {
    const configuration = process.env.XCAOJ_RP_TEST_CONFIG
        ? JSON.parse(readFileSync(process.env.XCAOJ_RP_TEST_CONFIG, 'utf8')) : {};
    const mongoUrl = process.env.XCAOJ_RP_TEST_MONGO_URL || configuration.url || configuration.uri;
    assert.ok(mongoUrl, 'Set XCAOJ_RP_TEST_MONGO_URL or XCAOJ_RP_TEST_CONFIG. A separate temporary database is used.');
    const client = await MongoClient.connect(mongoUrl);
    const database = client.db(`xcaoj-rp-test-${randomUUID()}`);
    const records = database.collection('record');
    const pretest = new ObjectId('000000000000000000000000');
    const generate = new ObjectId('000000000000000000000001');
    const publicContest = new ObjectId();
    const privateContest = new ObjectId();
    const assignedContest = new ObjectId();
    const selfOnlyContest = new ObjectId();
    const events = new Map();
    const routes = new Map();
    const problems = database.collection('problem');
    const PERM = { PERM_VIEW_RECORD: 1, PERM_VIEW_HIDDEN_CONTEST: 2, PERM_VIEW_PROBLEM: 3, PERM_VIEW_PROBLEM_HIDDEN: 4 };
    const { applyActivity, readActivity, readActivityDay } = loadBundled('../activity.ts', { hydrooj: {
        ...activityHandlerMocks, PERM, SystemModel: { get: () => 1 },
        ProblemModel: {
            PROJECTION_LIST: [],
            getList: async (domainId, pids) => Object.fromEntries((await problems.find({ domainId, docId: { $in: pids } }).toArray())
                .map((problem) => [problem.docId, problem])),
            canViewBy: (problem, user) => user.hasPerm(PERM.PERM_VIEW_PROBLEM)
                && (!problem.hidden || user.own(problem) || user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN)),
        },
        RecordModel: { coll: records, RECORD_PRETEST: pretest, RECORD_GENERATE: generate },
        UserModel: { listGroup: async () => [], getById: async (_domainId, uid) => uid === 2 ? { _id: uid } : null },
        ContestModel: {
            get: async (_domainId, id) => ({
                docId: id, assign: id.equals(assignedContest) ? ['restricted'] : [],
            }),
            canShowScoreboard: (contest) => !contest.docId.equals(privateContest),
            canShowRecord: (contest) => !contest.docId.equals(selfOnlyContest),
            canShowSelfRecord: () => true,
        },
    } });
    try {
        let sequence = 0;
        const record = (at, values = {}) => ({
            _id: new ObjectId(ObjectId.createFromTime(new Date(at).getTime() / 1000).toHexString().slice(0, 8)
                + (++sequence).toString(16).padStart(16, '0')),
            domainId: 'first', uid: 2, pid: 1, status: 1, ...values,
        });
        await records.insertMany([
            record('2026-10-18T15:59:59Z'), record('2026-10-18T16:00:00Z', { status: 2 }),
            record('2026-10-19T04:00:00Z'), record('2026-10-19T05:00:00Z', { status: 0, pid: 2 }),
            record('2026-10-19T06:00:00Z', { contest: publicContest, pid: 2 }),
            record('2026-10-19T06:01:00Z', { contest: privateContest, pid: 3 }),
            record('2026-10-19T06:02:00Z', { contest: assignedContest, pid: 4 }),
            record('2026-10-19T06:03:00Z', { contest: selfOnlyContest, pid: 5 }),
            record('2026-10-19T06:04:00Z', { contest: pretest }),
            record('2026-10-19T06:05:00Z', { contest: generate }),
            record('2026-10-19T06:06:00Z', { domainId: 'second' }),
            record('2026-10-19T06:07:00Z', { uid: 3 }),
            record('2025-10-19T15:59:59Z'), record('2026-10-19T16:00:00Z'),
        ]);
        await problems.insertMany([1, 2, 3, 4, 5].map((docId) => ({
            domainId: 'first', docId, pid: `P${docId}`, title: `Problem ${docId}`, hidden: docId === 5, owner: 2,
        })));
        const original = JSON.stringify(await records.find().toArray());
        const handler = {
            args: { domainId: 'first' },
            user: { _id: 5, hasPerm: (permission) => [PERM.PERM_VIEW_RECORD, PERM.PERM_VIEW_PROBLEM].includes(permission), own: () => false },
            url: (name, args) => JSON.stringify({ name, ...args }),
        };
        const daily = (date, page = 1) => readActivityDay(handler, 2, date, 'Asia/Shanghai', page, new Date('2026-10-19T12:00:00Z'));
        const firstPage = await daily('2026-10-19');
        assert.equal(firstPage.problems.length, 1, 'Repeated submissions collapse to one problem before pagination');
        assert.equal(firstPage.problems[0].pid, 'P1');
        assert.deepEqual(Object.keys(firstPage.problems[0]), ['pid', 'title', 'url'], 'No submission count or record details');
        assert.equal(firstPage.nextPage, 2);
        const secondPage = await daily('2026-10-19', 2);
        assert.equal(secondPage.problems[0].pid, 'P2');
        assert.equal(secondPage.nextPage, null);
        assert.equal((await daily('2026-10-18')).problems[0].pid, 'P1', 'Shanghai midnight boundary');
        assert.equal((await daily('2026-10-17')).problems.length, 0);
        const activity = await readActivity(handler, 2, 'Asia/Shanghai', new Date('2026-10-19T12:00:00Z'));
        assert.equal(activity.available, true);
        assert.equal(activity.days.length, 365);
        assert.equal(activity.days.at(-2).count, 1);
        assert.equal(activity.days.at(-1).count, 4, 'Include AC, WA, pending and visible contest submissions');
        assert.equal(activity.days.reduce((sum, day) => sum + day.count, 0), 5);
        handler.user._id = 2;
        assert.equal((await daily('2026-10-19', 3)).problems.length, 0, 'Inaccessible hidden titles are never returned');
        handler.user.own = (problem) => problem.owner === handler.user._id;
        assert.equal((await daily('2026-10-19', 3)).problems[0].pid, 'P5');
        const hasPerm = handler.user.hasPerm;
        handler.user.hasPerm = () => false;
        assert.equal((await daily('2026-10-19')).problems.length, 0, 'Self records do not bypass problem permissions');
        handler.user.hasPerm = hasPerm;
        await problems.deleteOne({ docId: 2 });
        assert.equal((await daily('2026-10-19', 2)).problems.length, 0, 'Deleted problems do not leak titles or URLs');
        const self = await readActivity(handler, 2, 'Asia/Shanghai', new Date('2026-10-19T12:00:00Z'));
        assert.equal(self.days.at(-1).count, 5, 'Self-visible contests are counted for their owner');
        const empty = await readActivity(handler, 99, 'Asia/Shanghai', new Date('2026-10-19T12:00:00Z'));
        assert.ok(empty.days.every((day) => day.count === 0));
        applyActivity({ on: (name, callback) => events.set(name, callback),
            Route: (name, path, handlerClass) => routes.set(name, { path, handlerClass }) }, 'Asia/Shanghai');
        const route = routes.get('xcaoj_rp_activity_day');
        assert.equal(route.path, '/user/:uid/activity');
        const Endpoint = route.handlerClass;
        const endpoint = Object.assign(new Endpoint(), handler, {
            checkPerm: () => { throw new Error('permission'); },
            response: { addHeader: (name, value) => assert.deepEqual([name, value], ['Cache-Control', 'no-store']) },
        });
        await endpoint.get('first', 2, '2026-10-19');
        assert.equal(endpoint.response.type, 'application/json');
        assert.equal(endpoint.response.body.problems[0].pid, 'P1');
        endpoint.user = { _id: 0 };
        await assert.rejects(endpoint.get('first', 2, '2026-10-19'), /permission/);
        handler.response = { template: 'user_detail.html', body: { udoc: { _id: 2 } } };
        await events.get('handler/after/UserDetail')(handler);
        assert.equal(handler.response.body.copylcActivity.available, true);
        assert.equal(JSON.parse(handler.response.body.copylcActivity.dayUrl).name, 'xcaoj_rp_activity_day');
        assert.equal(JSON.stringify(await records.find().toArray()), original);
        console.log('Profile activity MongoDB integration passed: rolling year, timezone, statuses, repeats, '
            + 'permissions, contests, domain isolation and read-only hook.');
    } finally {
        await database.dropDatabase();
        await client.close();
    }
});

test('RP plugin with MongoDB, script registration lifecycle and paginated ranking', async () => {
    const configuration = process.env.XCAOJ_RP_TEST_CONFIG
        ? JSON.parse(readFileSync(process.env.XCAOJ_RP_TEST_CONFIG, 'utf8')) : {};
    const mongoUrl = process.env.XCAOJ_RP_TEST_MONGO_URL || configuration.url || configuration.uri;
    assert.ok(mongoUrl, 'Set XCAOJ_RP_TEST_MONGO_URL or XCAOJ_RP_TEST_CONFIG. A separate temporary database is used.');
    const client = await MongoClient.connect(mongoUrl);
    const database = client.db(`xcaoj-rp-test-${randomUUID()}`);
    const documents = database.collection('document');
    const statuses = database.collection('document.status');
    const domainUsers = database.collection('domain.user');
    const domains = database.collection('domain');
    const db = { collection: (name) => database.collection(name) };
    const STATUS = loadSource(new URL('../../common/status.ts', import.meta.url)).STATUS;
    const difficultyAlgorithm = loadSource(new URL('../../hydrooj/src/lib/difficulty.ts', import.meta.url)).default;
    const rating = loadSource(new URL('../../hydrooj/src/lib/rating.ts', import.meta.url)).default;
    const ProblemModel = {
        getMulti: (domainId, query) => documents.find({ docType: 10, ...(domainId ? { domainId } : {}), ...query }),
        get: (domainId, docId) => documents.findOne({ domainId, docId, docType: 10 }),
    };
    const domain = {
        getMulti: () => domains.find(),
        getMultiUserInDomain: (domainId, query) => domainUsers.find({ domainId, ...query }),
        setMultiUserInDomain: (domainId, query, params) => domainUsers.updateMany({ domainId, ...query }, { $set: params }),
    };
    const global = { Hydro: { model: { builtin: { LEVELS: [100, 50, 0] } } } };
    const core = loadSource(new URL('../../hydrooj/src/script/rating.ts', import.meta.url), {
        '../lib/difficulty': difficultyAlgorithm,
        '../lib/rating': rating,
        '../model/builtin': { PRIV: { PRIV_USER_PROFILE: 1 }, STATUS },
        '../model/contest': {},
        '../model/domain': domain,
        '../model/problem': ProblemModel,
        '../model/user': { getById: async (_domainId, uid) => uid === 4 ? null : { hasPriv: () => true } },
        '../service/db': db,
        '@hydrooj/utils': { Counter },
    }, { global });
    global.Hydro.script = {};
    const plugin = loadBundled('../index.ts', {
        hydrooj: {
            ...activityHandlerMocks,
            db, difficultyAlgorithm, DocumentModel: { coll: documents, collStatus: statuses, TYPE_PROBLEM: 10 }, ProblemModel, Schema, STATUS,
            DomainModel: domain, BuiltinModel: global.Hydro.model.builtin,
            UserModel: { getById: async (_domainId, uid) => uid === 4 ? null : { hasPriv: () => true } },
            PRIV: { PRIV_USER_PROFILE: 1 }, PERM: { PERM_VIEW_RANKING: 1 },
        },
        'hydrooj/src/script/rating': core,
    }, { global });
    const { previousMonth } = loadBundled('../calendar.ts');
    const hooks = new Map();
    const scripts = new Map();
    const disposers = [];
    const ctx = {
        Route: () => {},
        on: (name, callback) => hooks.set(name, callback),
        effect: (effect) => disposers.push(effect()),
        addScript: (name, _description, validate, run) => scripts.set(name, { validate, run }),
        broadcast: () => {},
    };
    const emit = (name, ...args) => hooks.get(name)(...args);
    const makeProblem = (domainId, docId, difficulty, hidden = false) => ({
        _id: new ObjectId(), domainId, docId, difficulty, hidden, docType: 10, owner: 2, nSubmit: 0, nAccept: 0,
    });

    try {
        await domains.insertMany([{ _id: 'first' }, { _id: 'second' }]);
        const initial = [makeProblem('first', 1, 8), makeProblem('first', 2, 10, true),
            makeProblem('first', 3, 0), makeProblem('first', 4, 6), makeProblem('first', 5, 9),
            makeProblem('first', 7, 7, true), makeProblem('second', 1, 4)];
        initial[2].nSubmit = 1;
        initial[2].nAccept = 1;
        await documents.insertMany(initial);
        await statuses.createIndex({ domainId: 1, docType: 1, docId: 1, uid: 1 }, { unique: true });
        await statuses.insertMany(initial.map((problem) => ({
            domainId: problem.domainId, docId: problem.docId, docType: 10, uid: 2,
            status: problem.docId === 4 ? STATUS.STATUS_WRONG_ANSWER : STATUS.STATUS_ACCEPTED,
        })));
        await statuses.insertOne({ domainId: 'first', docId: 1, docType: 10, uid: 4, status: STATUS.STATUS_ACCEPTED });
        await domainUsers.insertMany([{ domainId: 'first', uid: 2, rp: 999, rpdelta: 1000 },
            { domainId: 'first', uid: 3, rp: 99 }, { domainId: 'second', uid: 2, rp: 999 }]);
        const original = { ...core.RpTypes };
        plugin.apply(ctx, { timeZone: 'Asia/Shanghai' });
        global.Hydro.script.rp = { run: core.run };
        assert.notEqual(global.Hydro.script.rp.run, core.run, 'Scripts register after addons during Hydro startup');
        await emit('app/started');
        assert.deepEqual(Object.keys(core.RpTypes), ['best50', 'new15']);
        const publications = database.collection('xcaoj.rp.publication');
        assert.equal(await publications.countDocuments({ publishedAt: { $exists: true } }), 0);
        await emit('problem/edit', initial[0]);
        assert.equal((await publications.findOne({ _id: initial[0]._id })).publishedAt, undefined);

        const recent = makeProblem('first', 6, 10);
        await documents.insertOne(recent);
        await emit('problem/add', recent, recent.docId);
        const firstPublishedAt = (await publications.findOne({ _id: recent._id })).publishedAt;
        assert.ok(firstPublishedAt instanceof Date);
        await emit('problem/edit', recent);
        await emit('problem/edit', { ...recent, hidden: true });
        await emit('problem/edit', recent);
        assert.equal((await publications.findOne({ _id: recent._id })).publishedAt.getTime(), firstPublishedAt.getTime());
        await statuses.insertOne({ domainId: 'first', docId: 6, docType: 10, uid: 2, status: STATUS.STATUS_ACCEPTED });
        const unhidden = { ...initial[5], hidden: false };
        await documents.updateOne({ _id: unhidden._id }, { $set: { hidden: false } });
        await emit('problem/edit', unhidden);
        assert.ok((await publications.findOne({ _id: unhidden._id })).publishedAt instanceof Date);

        const window = previousMonth(new Date(), 'Asia/Shanghai');
        const timestamp = new Date(window.start.getTime() + 3600000).toISOString();
        const backfill = scripts.get('xcaoj-rp-publication');
        await backfill.run({ domainId: 'first', docId: 5, publishedAt: timestamp }, () => {});
        await assert.rejects(backfill.run({ domainId: 'first', docId: 5, publishedAt: '2026-02-30T00:00:00.000Z' }, () => {}));
        await assert.rejects(backfill.run({ domainId: 'first', docId: 5, publishedAt: '2099-01-01T00:00:00.000Z' }, () => {}));
        await global.Hydro.script.rp.run({}, () => {});
        const first = await domainUsers.findOne({ domainId: 'first', uid: 2 });
        assert.equal(first.rpInfo.best50, 34 / 50);
        assert.equal(first.rpInfo.new15, 9 / 15);
        assert.equal(first.rp, 34 / 50 + 9 / 15);
        assert.equal(first.rank, 1);
        assert.deepEqual(Object.keys(first.rpInfo), ['best50', 'new15']);
        const empty = await domainUsers.findOne({ domainId: 'first', uid: 3 });
        assert.equal(empty.rp, 0);
        assert.equal(empty.rank, null);
        assert.equal(await domainUsers.findOne({ domainId: 'first', uid: 4 }), null);
        assert.equal((await domainUsers.findOne({ domainId: 'second', uid: 2 })).rp, 4 / 50);

        await documents.deleteOne({ _id: recent._id });
        await emit('problem/delete', 'first', recent.docId);
        assert.equal(await publications.countDocuments({ _id: recent._id }), 0);
        await global.Hydro.script.rp.run({ domainId: 'first' }, () => {});
        assert.equal((await domainUsers.findOne({ domainId: 'first', uid: 2 })).rp, 24 / 50 + 9 / 15);
        await emit('domain/delete', 'second');
        assert.equal(await publications.countDocuments({ domainId: 'second' }), 0);
        await domains.insertOne({ _id: 'tie' });
        await documents.insertOne(makeProblem('tie', 1, 10));
        await domainUsers.insertMany([
            { domainId: 'tie', uid: 10, rp: 0.2, join: true }, { domainId: 'tie', uid: 11, rp: 0.2, join: true },
            { domainId: 'tie', uid: 12, rp: 0, join: true }, { domainId: 'tie', uid: 13, rp: 0, join: true },
        ]);
        const accept = (uid) => statuses.insertOne({ domainId: 'tie', docType: 10, docId: 1, uid, status: STATUS.STATUS_ACCEPTED });
        await accept(10);
        await accept(11);
        await global.Hydro.script.rp.run({ domainId: 'tie' }, () => {});
        const achievement = database.collection('xcaoj.rp.state');
        assert.equal((await achievement.findOne({ domainId: 'tie', uid: 10 })).reachedAt, undefined);
        assert.equal((await domainUsers.findOne({ domainId: 'tie', uid: 10 })).rank, 1);
        assert.equal((await domainUsers.findOne({ domainId: 'tie', uid: 11 })).rank, 1);
        await accept(13);
        await accept(12);
        await Promise.all([emit('record/judge', { domainId: 'tie', uid: 13 }), emit('record/judge', { domainId: 'tie', uid: 12 })]);
        const firstArrival = await achievement.findOne({ domainId: 'tie', uid: 13 });
        const laterArrival = await achievement.findOne({ domainId: 'tie', uid: 12 });
        assert.ok(firstArrival.order < laterArrival.order);
        assert.ok(firstArrival.reachedAt instanceof Date);
        const ranked = await domainUsers.find({ domainId: 'tie' }).sort({ rp: -1, rank: 1, _id: 1 }).toArray();
        assert.deepEqual(ranked.map(({ uid, rank }) => [uid, rank]), [[10, 1], [11, 1], [13, 3], [12, 4]]);
        const handler = { paginate: async (cursor) => cursor.skip(2).limit(1).toArray() };
        await emit('handler/before/ranking', handler);
        assert.equal((await handler.paginate(domainUsers.find({ domainId: 'tie' }).sort({ rp: -1 }), 3, 1))[0].uid, 13);
        await global.Hydro.script.rp.run({ domainId: 'tie' }, () => {});
        assert.equal((await achievement.findOne({ domainId: 'tie', uid: 13 })).order, firstArrival.order);
        await statuses.updateOne({ domainId: 'tie', uid: 13 }, { $set: { status: STATUS.STATUS_WRONG_ANSWER } });
        await emit('record/judge', { domainId: 'tie', uid: 13 });
        assert.equal((await domainUsers.findOne({ domainId: 'tie', uid: 13 })).rp, 0);
        await statuses.updateOne({ domainId: 'tie', uid: 13 }, { $set: { status: STATUS.STATUS_ACCEPTED } });
        await emit('record/judge', { domainId: 'tie', uid: 13 });
        assert.equal((await domainUsers.findOne({ domainId: 'tie', uid: 13 })).rank, 4);
        assert.equal((await domainUsers.findOne({ domainId: 'tie', uid: 12 })).rank, 3);
        for (const dispose of disposers.toReversed()) dispose();
        assert.equal(global.Hydro.script.rp.run, core.run);
        for (const [key, definition] of Object.entries(original)) assert.equal(core.RpTypes[key], definition);
        assert.deepEqual(Object.keys(core.RpTypes), Object.keys(original));
        console.log('XCAOJ RP MongoDB integration passed: publication lifecycle, backfill, AC/public/owner rules, '
            + 'domain isolation, delayed script registration, decimal RP, legacy ties, concurrent achievements, '
            + 'stable timestamps, drop and regain, pagination, deletion and unload.');
    } finally {
        await database.dropDatabase();
        await client.close();
    }
});
