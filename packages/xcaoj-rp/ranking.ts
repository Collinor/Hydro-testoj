import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Collection, ObjectId } from 'mongodb';

export interface RatingState {
    _id?: ObjectId;
    domainId: string;
    uid: number;
    rp: number;
    reachedAt?: Date;
    order?: number;
}

export interface RatingLock {
    _id: string;
    owner: string;
    expiresAt: Date;
    sequence: number;
}

export function nextState(previous: RatingState | undefined, domainId: string, uid: number,
    oldRp: number, rp: number, at: Date, order: number): RatingState {
    if (previous?.rp === rp) return previous;
    if (!previous && oldRp === rp) return { domainId, uid, rp };
    return { domainId, uid, rp, reachedAt: at, order };
}

export function rankStates(states: RatingState[], levels: number[]) {
    const ranked = states.filter((state) => state.rp > 0 && state.uid > -1000 && ![0, 1].includes(state.uid))
        .sort((left, right) => right.rp - left.rp || (left.order || 0) - (right.order || 0));
    let rank = 0;
    return ranked.map((state, index) => {
        const previous = ranked[index - 1];
        if (!previous || previous.rp !== state.rp || previous.order !== state.order) rank = index + 1;
        let level = 0;
        for (let position = 0; position < levels.length; position++) {
            if (rank <= levels[position] * ranked.length / 100
                && (position === levels.length - 1 || rank > levels[position + 1] * ranked.length / 100)) level = position;
        }
        return { ...state, rank, level };
    });
}

export async function withRatingLock<Result>(collection: Collection<RatingLock>, domainId: string,
    operation: (order: number, ensureLease: () => Promise<void>) => Promise<Result>): Promise<Result> {
    const owner = randomUUID();
    const timeout = Date.now() + 60000;
    const acquire = async (): Promise<RatingLock> => {
        const now = new Date();
        try {
            const lock = await collection.findOneAndUpdate({ _id: domainId, expiresAt: { $lte: now } }, {
                $set: { owner, expiresAt: new Date(now.getTime() + 120000) }, $inc: { sequence: 1 },
            }, { upsert: true, returnDocument: 'after' });
            if (lock) return lock;
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
        if (Date.now() >= timeout) throw new Error(`RP calculation is busy in domain ${domainId}.`);
        await delay(100);
        return acquire();
    };
    const lock = await acquire();
    const ensureLease = async () => {
        const result = await collection.updateOne({ _id: domainId, owner, expiresAt: { $gt: new Date() } }, {
            $set: { expiresAt: new Date(Date.now() + 120000) },
        });
        if (!result.matchedCount) throw new Error(`RP calculation lock expired in domain ${domainId}.`);
    };
    try {
        return await operation(lock.sequence, ensureLease);
    } finally {
        await collection.updateOne({ _id: domainId, owner }, { $set: { expiresAt: new Date(0) } });
    }
}
