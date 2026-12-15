import { NORMAL_STATUS } from '@hydrooj/common';
import {
    Handler, PRIV, ProblemDoc, RecordDoc, RecordModel,
} from 'hydrooj';

type BestRecord = Pick<RecordDoc, '_id' | 'domainId' | 'pid' | 'score' | 'status'>;

export async function libraryBestScores(handler: Handler, problems: Pick<ProblemDoc, 'domainId' | 'docId'>[]) {
    if (!handler.user._id || !handler.user.hasPriv(PRIV.PRIV_USER_PROFILE) || !problems.length) return {};
    const domains = new Map<string, number[]>();
    for (const { domainId, docId } of problems) {
        if (!domains.has(domainId)) domains.set(domainId, []);
        domains.get(domainId).push(docId);
    }
    const records = await RecordModel.coll.aggregate<BestRecord>([
        { $match: {
            uid: handler.user._id,
            contest: null,
            hackTarget: { $exists: false },
            status: { $in: NORMAL_STATUS },
            score: { $gte: 0, $lt: Infinity },
            $or: [...domains].map(([domainId, pids]) => ({ domainId, pid: { $in: pids } })),
        } },
        { $project: { domainId: 1, pid: 1, score: 1, status: 1 } },
        { $sort: { score: -1, _id: -1 } },
        { $group: { _id: { domainId: '$domainId', pid: '$pid' }, record: { $first: '$$ROOT' } } },
        { $replaceWith: '$record' },
    ]).toArray();
    return Object.fromEntries(records.map((record) => [`${record.domainId}/${record.pid}`, record]));
}
