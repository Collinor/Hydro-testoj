import type { ProblemDoc, ProblemStatusDoc } from 'hydrooj';
import { UserScore } from './calculator';
import type { Publication } from './publication';

export interface ScoreSource {
    problems(): Promise<Pick<ProblemDoc, '_id' | 'domainId' | 'docId' | 'difficulty' | 'nSubmit' | 'nAccept' | 'hidden'>[]>;
    publications(start: Date, end: Date): Promise<Publication[]>;
    accepted(): AsyncIterable<Pick<ProblemStatusDoc, 'domainId' | 'docId' | 'uid'>>;
    estimateDifficulty(submitted: number, accepted: number): number | null;
}

export async function calculateScores(source: ScoreSource, start: Date, end: Date) {
    const problems = new Map<string, Map<number, { difficulty: number, publishedAt?: Date }>>();
    const publications = new Map((await source.publications(start, end))
        .map((publication) => [publication._id.toHexString(), publication.publishedAt]));
    for (const problem of await source.problems()) {
        if (problem.hidden) continue;
        const difficulty = problem.difficulty ?? (source.estimateDifficulty(problem.nSubmit, problem.nAccept) || 5);
        const domain = problems.get(problem.domainId) || new Map();
        domain.set(problem.docId, { difficulty, publishedAt: publications.get(problem._id.toHexString()) });
        problems.set(problem.domainId, domain);
    }
    const scores = new Map<number, UserScore>();
    for await (const status of source.accepted()) {
        const problem = problems.get(status.domainId)?.get(status.docId);
        if (!problem) continue;
        const score = scores.get(status.uid) || new UserScore(start, end);
        score.add(problem);
        scores.set(status.uid, score);
    }
    return new Map([...scores].map(([uid, score]) => [uid, score.result()]));
}
