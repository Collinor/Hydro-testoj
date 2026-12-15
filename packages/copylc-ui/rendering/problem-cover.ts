import { createHash } from 'crypto';
import {
    Context, db, Handler, param, PERM, ProblemDoc, ProblemModel, Types, ValidationError,
} from 'hydrooj';
import coverConfig from '../frontend/library-cover.json';

interface ProblemCover {
    _id: ProblemDoc['_id'];
    domainId: string;
    docId: number;
    image: string;
    version: string;
}

declare module 'hydrooj/src/service/db' {
    interface Collections {
        'copylc.problem.cover': ProblemCover;
    }
}

function isCoverJpeg(bytes: Buffer) {
    if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xFFD8 || bytes.readUInt16BE(bytes.length - 2) !== 0xFFD9) return false;
    let offset = 2;
    while (offset + 4 <= bytes.length && bytes[offset] === 0xFF) {
        const marker = bytes[offset + 1];
        const length = bytes.readUInt16BE(offset + 2);
        if (length < 2 || offset + 2 + length > bytes.length) return false;
        if (marker === 0xC0 || marker === 0xC2) {
            if (length < 8) return false;
            const height = bytes.readUInt16BE(offset + 5);
            const width = bytes.readUInt16BE(offset + 7);
            return width > 0 && height > 0 && Math.max(width, height) <= coverConfig.maxSide;
        }
        offset += 2 + length;
    }
    return false;
}

export async function problemCoverVersions(problems: Pick<ProblemDoc, '_id'>[]) {
    const ids = problems.flatMap((problem) => problem._id ? [problem._id] : []);
    if (!ids.length) return {};
    const covers = await db.collection('copylc.problem.cover')
        .find({ _id: { $in: ids } }).project<Pick<ProblemCover, '_id' | 'version'>>({ version: 1 }).toArray();
    return Object.fromEntries(covers.map(({ _id, version }) => [_id.toHexString(), version]));
}

class ProblemCoverHandler extends Handler {
    @param('pid', Types.ProblemId)
    async get(domainId: string, pid: number | string) {
        this.checkPerm(PERM.PERM_VIEW_PROBLEM);
        this.response.addHeader('Cache-Control', 'private, no-store');
        const problem = await ProblemModel.get(domainId, pid, ['_id', 'owner', 'hidden']);
        const cover = problem && ProblemModel.canViewBy(problem, this.user)
            && await db.collection('copylc.problem.cover').findOne({ _id: problem._id });
        if (!cover) {
            this.response.status = 404;
            this.response.type = 'text/plain';
            this.response.body = '';
            return;
        }
        this.response.type = 'image/jpeg';
        this.response.addHeader('X-Content-Type-Options', 'nosniff');
        this.response.body = Buffer.from(cover.image, 'base64');
    }
}

export function applyProblemCovers(ctx: Context) {
    const covers = db.collection('copylc.problem.cover');
    const uploads = new WeakMap<Handler, { image: string, version: string }>();
    const prepare = (handler: Handler) => {
        const image: unknown = handler.request.body.copylcCover;
        if (image === undefined || image === '') return;
        if (typeof image !== 'string' || image.length > Math.ceil(coverConfig.maxBytes / 3) * 4) {
            throw new ValidationError('copylcCover');
        }
        const bytes = Buffer.from(image, 'base64');
        if (bytes.length > coverConfig.maxBytes || bytes.toString('base64') !== image || !isCoverJpeg(bytes)) {
            throw new ValidationError('copylcCover');
        }
        uploads.set(handler, { image, version: createHash('sha256').update(bytes).digest('hex') });
    };
    const save = async (handler: Handler, problem: Pick<ProblemDoc, '_id' | 'domainId' | 'docId'>) => {
        const upload = uploads.get(handler);
        if (!upload || !problem) return;
        await covers.updateOne({ _id: problem._id }, {
            $set: { domainId: problem.domainId, docId: problem.docId, ...upload },
        }, { upsert: true });
    };
    ctx.Route('copylc_problem_cover', '/p/:pid/cover', ProblemCoverHandler);
    ctx.on('handler/before/ProblemCreate#post', prepare);
    ctx.on('handler/after/ProblemCreate#post', async (handler: Handler) => {
        if (!uploads.has(handler)) return;
        await save(handler, await ProblemModel.get(handler.args.domainId, handler.response.body.pid, ['_id', 'domainId', 'docId']));
    });
    ctx.on('handler/before/ProblemEdit#post', prepare);
    ctx.on('handler/after/ProblemEdit#post', async (handler: Handler & { pdoc: ProblemDoc }) => {
        if (handler.request.body.operation) return;
        await save(handler, handler.pdoc);
    });
    ctx.on('problem/delete', async (domainId, docId) => { await covers.deleteOne({ domainId, docId }); });
    ctx.on('domain/delete', async (domainId) => { await covers.deleteMany({ domainId }); });
}
