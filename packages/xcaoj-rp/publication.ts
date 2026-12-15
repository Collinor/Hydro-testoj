import type { Collection, ObjectId } from 'mongodb';

export interface Publication {
    _id: ObjectId;
    domainId: string;
    docId: number;
    hidden: boolean;
    publishedAt?: Date;
}

export interface PublicationProblem {
    _id: ObjectId;
    domainId: string;
    docId: number;
    hidden?: boolean;
}

export class PublicationStore {
    constructor(private collection: Collection<Publication>) { }

    async observe(problem: PublicationProblem) {
        const { _id, domainId, docId } = problem;
        await this.collection.updateOne({ _id }, {
            $setOnInsert: { domainId, docId, hidden: !!problem.hidden },
        }, { upsert: true });
    }

    async created(problem: PublicationProblem, at: Date) {
        await this.observe(problem);
        if (!problem.hidden) await this.publish(problem, at);
    }

    async edited(problem: PublicationProblem, at: Date) {
        const { _id, domainId, docId } = problem;
        const previous = await this.collection.findOneAndUpdate({ _id }, {
            $set: { hidden: !!problem.hidden },
            $setOnInsert: { domainId, docId },
        }, { upsert: true, returnDocument: 'before' });
        if (previous?.hidden && !problem.hidden) await this.publish(problem, at);
    }

    private async publish(problem: PublicationProblem, at: Date) {
        await this.collection.updateOne({ _id: problem._id, publishedAt: { $exists: false } }, {
            $set: { publishedAt: at },
        });
    }

    async backfill(problem: PublicationProblem, publishedAt: Date) {
        await this.observe(problem);
        await this.collection.updateOne({ _id: problem._id }, { $set: { publishedAt } });
    }
}
