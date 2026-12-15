import { existsSync, statSync } from 'fs';
import { join } from 'path';
import { runInThisContext } from 'vm';
import { convert } from 'html-to-text';
import jsesc from 'jsesc';
import nunjucks from 'nunjucks';
import * as status from '@hydrooj/common/status';
import { renderStatement } from '@hydrooj/ui-default/backendlib/contentRenderer';
import markdown from '@hydrooj/ui-default/backendlib/markdown';
import { ensureTag, xss } from '@hydrooj/ui-default/backendlib/markdown-it-xss';
import * as misc from '@hydrooj/ui-default/backendlib/misc';
import { getAlphabeticId } from '@hydrooj/utils/lib/utils';
import {
    avatar, Context, difficultyAlgorithm, PERM, PRIV, STATUS, yaml,
} from 'hydrooj';
import { contentLanguage, contentObject, selectStatement } from './content';
import { libraryBestScores } from './library-score';
import { CopyLCLoader } from './loader';
import { problemCoverVersions } from './problem-cover';

function serialize(context) {
    return (key, value) => {
        if (key.startsWith('_') && key !== '_id') return undefined;
        if (typeof value === 'bigint') return `BigInt::${value.toString()}`;
        if (value && typeof value === 'object' && typeof value.serialize === 'function') return value.serialize(context);
        return value;
    };
}

function createEnvironment(loader: CopyLCLoader) {
    Object.assign(nunjucks.runtime, {
        memberLookup(object, key) {
            if (object?._original) object = object._original;
            if (object === undefined || object === null) return undefined;
            if (typeof object[key] !== 'function') return object[key];
            const method = (...args) => object[key](...args);
            method._original = object[key];
            return method;
        },
    });
    const environment = new nunjucks.Environment(loader, { autoescape: true, trimBlocks: true });
    environment.addGlobal('eval', (expression) => runInThisContext(expression));
    environment.addFilter('await', async (promise, callback) => {
        try {
            callback(null, await promise);
        } catch (error) {
            callback(error);
        }
    }, true);
    environment.addFilter('json', (value, context) => (value ? JSON.stringify(value, serialize(context)) : ''));
    environment.addFilter('parseYaml', (value) => yaml.load(value));
    environment.addFilter('dumpYaml', (value) => yaml.dump(value));
    environment.addFilter('assign', (value, data) => Object.assign(value, data));
    environment.addFilter('markdown', (value) => ensureTag(markdown.render(value)));
    environment.addFilter('markdownInline', (value) => ensureTag(markdown.renderInline(value)));
    environment.addFilter('ansi', (value) => misc.ansiToHtml(value));
    environment.addFilter('base64_encode', (value) => Buffer.from(value).toString('base64'));
    environment.addFilter('base64_decode', (value) => Buffer.from(value, 'base64').toString());
    environment.addFilter('jsesc', (value) => jsesc(value, { isScriptContext: true }));
    environment.addFilter('bitand', (value, mask) => value & mask);
    environment.addFilter('toString', (value, context) => (typeof value === 'string' ? value : JSON.stringify(value, serialize(context))));
    environment.addFilter('content', (value, language, html) => {
        let content = contentObject(value);
        if (content && typeof content === 'object') {
            const languages = Object.keys(content);
            content = content[language] || content[languages.find((key) => key.startsWith(language))] || content[languages[0]];
        }
        return ensureTag(html ? xss.process(content) : markdown.render(content));
    });
    environment.addFilter('selectStatement', selectStatement);
    environment.addFilter('statementRender', ({ selected, language }, pdoc, tid) => {
        if (selected) return renderStatement(selected, { pdoc, tid });
        return pdoc?.content ? environment.getFilter('content')(pdoc.content, language, pdoc.html) : '';
    });
    environment.addFilter('contentLang', (value) => {
        const content = contentObject(value);
        return content && typeof content === 'object' ? Object.keys(content) : [];
    });
    environment.addFilter('contentLanguage', contentLanguage);
    environment.addFilter('problemPreview', (html) => convert(html, {
        selectors: [{ selector: 'math', format: 'skip' }],
    }).split('\n').map((line) => line.trim()).join('\n').replace(/\n+/g, '\n'));
    environment.addFilter('log', (value) => {
        console.log(value);
        return value;
    });
    for (const [globalName, globalValue] of Object.entries({
        Date, Object, String, Array, Math, process, global,
        typeof: (value) => typeof value,
        instanceof: (value, type) => value instanceof type,
        paginate: misc.paginate,
        size: misc.size,
        utils: { status, getAlphabeticId, buildQueryString: misc.buildQueryString },
        avatarUrl: avatar,
        formatSeconds: misc.formatSeconds,
        model: global.Hydro.model,
        lib: { difficulty: difficultyAlgorithm },
        ui: global.Hydro.ui,
        findSubModule: (prefix) => Object.keys(loader.registry).filter((name) => name.startsWith(prefix)),
        templateExists: (name) => Object.hasOwn(loader.registry, name),
        isIE: (agent) => {
            if (!agent) return false;
            if (['MSIE', 'rv:11.0'].some((part) => agent.includes(part))) return true;
            return agent.includes('Chrome/') && +agent.split('Chrome/')[1].split('.')[0] < 60;
        },
        set: (object, key, value) => {
            if (value !== undefined) object[key] = value;
            else Object.assign(object, key);
            return '';
        },
        platformIcon: (platform) => {
            const normalized = platform?.toLowerCase();
            const icon = normalized === 'mac os' ? 'mac' : normalized;
            return ['android', 'chromeos', 'ios', 'linux', 'mac', 'mobile', 'windows'].includes(icon) ? icon : 'unknown';
        },
    })) environment.addGlobal(globalName, globalValue);
    return environment;
}

export function applyTemplates(ctx: Context, assets: {
    script: string;
    styles: string;
    hydroScript: string;
    boot: string;
    backgroundBoot: string;
}) {
    ctx.inject(['server'], ({ server }) => {
        const directories = Object.values(global.addons).flatMap((addon: string) => {
            const directory = ['template', 'templates'].map((name) => join(addon, name))
                .find((name) => existsSync(name) && statSync(name).isDirectory());
            return directory ? [directory] : [];
        });
        const loader = new CopyLCLoader(directories, !!process.env.DEV);
        const environment = createEnvironment(loader);
        environment.addGlobal('copylcAssets', assets);
        environment.addGlobal('problemCoverVersions', problemCoverVersions);
        environment.addGlobal('libraryBestScores', libraryBestScores);
        server.registerRenderer('copylc-ui', {
            name: 'copylc-ui', output: 'html', accept: [], asFallback: true, priority: 2,
            render: (name, args, context) => {
                const state = { ...context, ...args };
                const parts = name.split('.');
                const domainName = `${parts[0]}.${state.handler.domain._id}.${parts[1]}`;
                if (Object.hasOwn(loader.registry, domainName)) name = domainName;
                return new Promise<string>((complete, reject) => environment.render(name, {
                    page_name: name.split('.')[0],
                    ...state,
                    formatJudgeTexts: (texts) => texts.map((text) => (typeof text === 'string' ? text
                        : state._(text.message).format(...text.params || [])
                            + ((process.env.DEV && text.stack) ? `\n${text.stack}` : ''))).join('\n'),
                    datetimeSpan: (date, relative, format) => misc.datetimeSpan(date, relative, format, state.handler.user?.timeZone),
                    ctx: state.handler.ctx,
                    perm: PERM, PRIV, STATUS,
                    UiContext: state.handler.UiContext || {},
                }, (error, output) => (error ? reject(error) : complete(output || ''))));
            },
        });
        ctx.logger('copylc-ui').info('Templates ready: %d files', Object.keys(loader.registry).length);
    });
}
