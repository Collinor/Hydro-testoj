import {
    BuiltinModel, Context, db, difficultyAlgorithm, DocumentModel, DomainModel, Handler, PERM, PRIV,
    ProblemDoc, ProblemModel, ProblemStatusDoc, Schema, STATUS, UserModel,
} from 'hydrooj';
import { RpTypes } from 'hydrooj/src/script/rating';
import { applyActivity } from './activity';
import { currentMonth, previousMonth } from './calendar';
import { Publication, PublicationProblem, PublicationStore } from './publication';
import { nextState, rankStates, RatingLock, RatingState, withRatingLock } from './ranking';
import { calculateScores } from './scoring';

declare module 'hydrooj/src/service/db' {
    interface Collections {
        'xcaoj.rp.publication': Publication;
        'xcaoj.rp.state': RatingState;
        'xcaoj.rp.lock': RatingLock;
    }
}

export const Config = Schema.object({
    timeZone: Schema.string().default('Asia/Shanghai').description('Calendar timezone for the previous complete month.'),
});

export function apply(ctx: Context, config: { timeZone: string }) {
    previousMonth(new Date(), config.timeZone);
    applyActivity(ctx, config.timeZone);
    const collection = db.collection('xcaoj.rp.publication');
    const publications = new PublicationStore(collection);
    const states = db.collection('xcaoj.rp.state');
    const locks = db.collection('xcaoj.rp.lock');
    const users = db.collection('domain.user');
    const ready = (async () => {
        await collection.createIndex({ domainId: 1, docId: 1 });
        await collection.createIndex({ domainId: 1, publishedAt: 1 });
        await states.createIndex({ domainId: 1, uid: 1 }, { unique: true });
        await users.createIndex({ domainId: 1, rp: -1, rank: 1, _id: 1 });
        const existing = DocumentModel.coll.aggregate<PublicationProblem>([
            { $match: { docType: DocumentModel.TYPE_PROBLEM } },
            { $lookup: { from: collection.collectionName, localField: '_id', foreignField: '_id', as: 'publication' } },
            { $match: { 'publication.0': { $exists: false } } },
            { $project: { _id: 1, domainId: 1, docId: 1, hidden: 1 } },
        ]);
        for await (const problem of existing) {
            await publications.observe(problem);
        }
    })();
    ctx.on('app/started', () => ready);
    ctx.on('problem/add', async (problem, docId) => {
        const at = new Date();
        await ready;
        const stored = await ProblemModel.get(problem.domainId, docId, ['_id', 'domainId', 'docId', 'hidden']);
        if (stored) await publications.created(stored, at);
    });
    ctx.on('problem/edit', async (problem) => {
        const at = new Date();
        await ready;
        await publications.edited(problem, at);
    });
    ctx.on('problem/delete', async (domainId, docId) => {
        await ready;
        await collection.deleteMany({ domainId, docId });
    });
    ctx.on('domain/delete', async (domainId) => {
        await ready;
        await collection.deleteMany({ domainId });
        await states.deleteMany({ domainId });
        await locks.deleteOne({ _id: domainId });
    });

    const calculate = async (domainIds: string[], uid?: number) => {
        await ready;
        const { start, end } = previousMonth(new Date(), config.timeZone);
        return calculateScores({
            problems: () => ProblemModel.getMulti('', { domainId: { $in: domainIds }, hidden: { $ne: true } })
                .project<ProblemDoc>({ _id: 1, domainId: 1, docId: 1, difficulty: 1, nSubmit: 1, nAccept: 1, hidden: 1 }).toArray(),
            publications: () => collection.find({ domainId: { $in: domainIds }, publishedAt: { $gte: start, $lt: end } }).toArray(),
            accepted: () => DocumentModel.collStatus.find({
                docType: DocumentModel.TYPE_PROBLEM, domainId: { $in: domainIds }, status: STATUS.STATUS_ACCEPTED,
                ...(uid === undefined ? {} : { uid }),
            }).project<ProblemStatusDoc>({ domainId: 1, docId: 1, uid: 1 }),
            estimateDifficulty: difficultyAlgorithm,
        }, start, end);
    };

    const recalculate = async (domainId: string, updatedUid?: number) => {
        await ready;
        await withRatingLock(locks, domainId, async (order, ensureLease) => {
            const scores = await calculate([domainId], updatedUid);
            const existing = await users.find({ domainId }).toArray();
            if (updatedUid !== undefined) {
                for (const member of existing) {
                    if (member.uid !== updatedUid) {
                        scores.set(member.uid, {
                            rp: member.rp || 0, best50: member.rpInfo?.best50 || 0, new15: member.rpInfo?.new15 || 0,
                        });
                    }
                }
            }
            const previous = new Map((await states.find({ domainId }).toArray()).map((state) => [state.uid, state]));
            const members = new Map(existing.map((member) => [member.uid, member]));
            const next: RatingState[] = [];
            const at = new Date();
            await Promise.all([...scores.keys()].filter((uid) => updatedUid === undefined || uid === updatedUid).map(async (uid) => {
                if (!(await UserModel.getById(domainId, uid))?.hasPriv(PRIV.PRIV_USER_PROFILE)) scores.delete(uid);
            }));
            for (const uid of new Set([...members.keys(), ...scores.keys()])) {
                if (!members.has(uid) && !scores.has(uid)) continue;
                next.push(nextState(previous.get(uid), domainId, uid, members.get(uid)?.rp || 0, scores.get(uid)?.rp || 0, at, order));
            }
            await ensureLease();
            if (next.length) {
                await states.bulkWrite(next.map((state) => ({ updateOne: {
                    filter: { domainId, uid: state.uid },
                    update: { $set: state }, upsert: true,
                } })));
            }
            const ranked = new Map(rankStates(next, BuiltinModel.LEVELS).map((state) => [state.uid, state]));
            await ensureLease();
            if (next.length) {
                await users.bulkWrite(next.map((state) => ({ updateOne: {
                    filter: { domainId, uid: state.uid },
                    update: { $set: {
                        rp: state.rp,
                        rpInfo: { best50: scores.get(state.uid)?.best50 || 0, new15: scores.get(state.uid)?.new15 || 0 },
                        rank: ranked.get(state.uid)?.rank ?? null, level: ranked.get(state.uid)?.level || 0,
                    } },
                    upsert: true,
                } })));
            }
            ctx.broadcast('user/delcache', JSON.stringify(domainId));
        });
    };

    const pending = new Map<string, Promise<void>>();
    const refresh = async (domainId: string, uid?: number) => {
        const operation = (pending.get(domainId) || Promise.resolve()).catch(() => {}).then(() => recalculate(domainId, uid));
        pending.set(domainId, operation);
        try {
            await operation;
        } finally {
            if (pending.get(domainId) === operation) pending.delete(domainId);
        }
    };

    ctx.on('record/judge', (record) => refresh(record.domainId, record.uid));
    ctx.effect(() => {
        const scripts = global.Hydro.script;
        const descriptor = Object.getOwnPropertyDescriptor(scripts, 'rp');
        let script = scripts.rp;
        let restore = () => {};
        const run: typeof scripts.rp.run = async ({ domainId }, report) => {
            const domains: { _id: string }[] = domainId ? [{ _id: domainId }] : await DomainModel.getMulti().toArray();
            await domains.reduce(async (previous, domain) => {
                await previous;
                await refresh(domain._id);
                await report({ message: `XCAOJ RP: ${domain._id}` });
            }, Promise.resolve());
            return true;
        };
        const install = (value: typeof scripts.rp) => {
            restore();
            script = value;
            if (!script) {
                restore = () => {};
                return;
            }
            const original = script.run;
            script.run = run;
            restore = () => { script.run = original; };
        };
        install(script);
        Object.defineProperty(scripts, 'rp', {
            configurable: true, enumerable: true, get: () => script, set: install,
        });
        return () => {
            restore();
            if (descriptor) Object.defineProperty(scripts, 'rp', descriptor);
            else if (script) Object.defineProperty(scripts, 'rp', { configurable: true, enumerable: true, writable: true, value: script });
            else delete scripts.rp;
        };
    });
    ctx.on('handler/before/ranking', (handler: Handler) => {
        const paginate = handler.paginate.bind(handler);
        handler.paginate = (cursor, page, size) => paginate(cursor.sort({ rp: -1, rank: 1, _id: 1 }), page, size);
    });
    ctx.on('handler/before/homepage', (handler: Handler) => {
        const home = handler as Handler & {
            getRanking(domainId: string, limit?: number): Promise<number[]>;
            getRecentProblems(domainId: string, limit?: number): Promise<[ProblemDoc[], Record<number, ProblemStatusDoc>]>;
            collectUser(uids: number[]): void;
        };
        home.getRanking = async (domainId, limit = 50) => {
            if (!home.user.hasPerm(PERM.PERM_VIEW_RANKING)) return [];
            const members = await users.find({ domainId, uid: { $gt: 1 }, rp: { $gt: 0 } })
                .sort({ rp: -1, rank: 1, _id: 1 }).project({ uid: 1 }).limit(limit).toArray();
            const uids = members.map((member) => member.uid);
            home.collectUser(uids);
            return uids;
        };
        home.getRecentProblems = async (domainId) => {
            if (!home.user.hasPerm(PERM.PERM_VIEW_PROBLEM)) return [[], {}];
            const { start, end } = currentMonth(new Date(), config.timeZone);
            const recentPublications = await collection.find({ domainId, publishedAt: { $gte: start, $lt: end } })
                .project({ _id: 1, docId: 1, publishedAt: 1 }).toArray();
            if (!recentPublications.length) return [[], {}];
            const publicationOrder = new Map(recentPublications.map((publication) => [publication.docId, publication.publishedAt?.getTime() || 0]));
            const pdocs = await ProblemModel.getMulti(domainId, {
                docId: { $in: recentPublications.map((publication) => publication.docId) }, hidden: false,
            }).toArray();
            const difficulty = (pdoc: ProblemDoc) => pdoc.difficulty ?? (difficultyAlgorithm(pdoc.nSubmit, pdoc.nAccept) || 5);
            pdocs.sort((left, right) => difficulty(right) - difficulty(left)
                || (publicationOrder.get(right.docId) || 0) - (publicationOrder.get(left.docId) || 0));
            const selected = pdocs.slice(0, 15);
            const psdict = home.user.hasPriv(PRIV.PRIV_USER_PROFILE)
                ? await ProblemModel.getListStatus(domainId, home.user._id, selected.map((pdoc) => pdoc.docId)) : {};
            return [selected, psdict];
        };
    });

    ctx.effect(() => {
        const original = { ...RpTypes };
        for (const key of Object.keys(RpTypes)) delete RpTypes[key];
        for (const key of ['best50', 'new15'] as const) {
            RpTypes[key] = {
                base: 0,
                hidden: false,
                async run(domainIds, scores, report) {
                    for (const [uid, score] of await calculate(domainIds)) scores[uid] = score[key];
                    await report({ message: `XCAOJ ${key}: ${domainIds.join(', ')}` });
                },
            };
        }
        return () => {
            for (const key of Object.keys(RpTypes)) delete RpTypes[key];
            Object.assign(RpTypes, original);
        };
    });

    ctx.addScript('xcaoj-rp-publication', 'Set a verified historical problem publication time.', Schema.object({
        domainId: Schema.string().required(),
        docId: Schema.number().step(1).min(1).required(),
        publishedAt: Schema.string().required(),
    }), async ({ domainId, docId, publishedAt }, report) => {
        await ready;
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(publishedAt)) {
            throw new Error('publishedAt must use YYYY-MM-DDTHH:mm:ss.sssZ.');
        }
        const at = new Date(publishedAt);
        if (!Number.isFinite(at.getTime()) || at.toISOString() !== publishedAt || at > new Date()) {
            throw new Error('Invalid publication time.');
        }
        const problem = await ProblemModel.get(domainId, docId, ['_id', 'domainId', 'docId', 'hidden']);
        if (!problem) throw new Error('Problem not found.');
        await publications.backfill(problem, at);
        await report({ message: `Publication recorded: ${domainId}/${docId} ${publishedAt}` });
        return true;
    });
}
