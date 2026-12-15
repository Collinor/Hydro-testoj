export const BEST_COUNT = 50;
export const NEW_COUNT = 15;

export interface ProblemScore {
    difficulty: number;
    publishedAt?: Date;
}

function insertDifficulty(values: number[], difficulty: number, limit: number) {
    const index = values.findIndex((value) => value < difficulty);
    if (index < 0) {
        if (values.length < limit) values.push(difficulty);
    } else {
        values.splice(index, 0, difficulty);
        if (values.length > limit) values.pop();
    }
}

export class UserScore {
    private best: number[] = [];
    private recent: number[] = [];

    constructor(private windowStart: Date, private windowEnd: Date) {
        if (!Number.isFinite(windowStart.getTime()) || !Number.isFinite(windowEnd.getTime()) || windowStart >= windowEnd) {
            throw new Error('Invalid RP calculation window.');
        }
    }

    add({ difficulty, publishedAt }: ProblemScore) {
        if (!Number.isFinite(difficulty) || difficulty < 0) throw new Error('Invalid problem difficulty.');
        insertDifficulty(this.best, difficulty, BEST_COUNT);
        if (publishedAt && publishedAt >= this.windowStart && publishedAt < this.windowEnd) {
            insertDifficulty(this.recent, difficulty, NEW_COUNT);
        }
    }

    result() {
        const best50 = this.best.reduce((sum, difficulty) => sum + difficulty, 0) / BEST_COUNT;
        const new15 = this.recent.reduce((sum, difficulty) => sum + difficulty, 0) / NEW_COUNT;
        return { best50, new15, rp: best50 + new15 };
    }
}
