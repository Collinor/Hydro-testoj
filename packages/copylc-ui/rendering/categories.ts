import type { Context } from 'hydrooj';

const untaggedCategory = '其他';

export function removeUntaggedCategory(document: { tag?: string[] }) {
    if (Array.isArray(document.tag)) document.tag = document.tag.filter((tag) => tag !== untaggedCategory);
}

export function applyProblemCategories(ctx: Context) {
    ctx.on('problem/before-add', (_domainId, _content, _owner, _docId, document) => removeUntaggedCategory(document));
    ctx.on('problem/before-edit', removeUntaggedCategory);
    ctx.on('problem/list', (query) => {
        if (!Array.isArray(query.$and)) return;
        query.$and = query.$and.map((condition) => (
            condition.tag === untaggedCategory
                ? { $or: [{ tag: { $exists: false } }, { tag: { $size: 0 } }] }
                : condition
        ));
    });
}
