import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildSync } from 'esbuild';
import { Context, Handler } from 'hydrooj';
import { themes, themeStyles } from './frontend/theme';
import { applyTemplates } from './rendering';
import { applyProblemCategories } from './rendering/categories';
import { applyProblemCovers } from './rendering/problem-cover';
import { applyProfilePrivacy } from './rendering/profile';

const styles = themeStyles() + readFileSync(join(__dirname, 'frontend/copylc-ui.css'), 'utf8');
let script: string;

class CopyLCScriptHandler extends Handler {
    noCheckPermView = true;

    async get() {
        this.response.type = 'application/javascript';
        this.response.body = script;
        this.response.addHeader('Cache-Control', 'no-cache');
    }
}

class CopyLCStylesHandler extends Handler {
    noCheckPermView = true;

    async get() {
        this.response.type = 'text/css';
        this.response.body = styles;
        this.response.addHeader('Cache-Control', 'no-cache');
    }
}

export const name = 'copylc-ui';

export function apply(ctx: Context) {
    applyProblemCategories(ctx);
    if (process.env.HYDRO_CLI) return;
    applyProblemCovers(ctx);
    applyProfilePrivacy(ctx);
    const built = buildSync({
        entryPoints: [join(__dirname, 'frontend/copylc.ts')],
        bundle: true,
        write: false,
        format: 'iife',
        target: 'es2022',
        alias: { '@hydrooj/ui-default': join(__dirname, 'frontend/api.ts') },
        minify: !process.env.DEV,
    });
    const frontend = built.outputFiles[0].text;
    script = `window._hydroLoad = ((loadDefault) => async () => { await loadDefault(); ${frontend} })(window._hydroLoad);`;
    const uiDefaultVersion = global.Hydro.version['ui-default'];
    const hydroScript = `hydro-${uiDefaultVersion}.js`;
    const hydroScriptQuery = process.env.DEV ? 'version=dev' : `v=${createHash('sha256')
        .update(readFileSync(join(global.addons['ui-default'], 'public', hydroScript))).digest('hex')}`;
    applyTemplates(ctx, {
        hydroScript: `${hydroScript}?${hydroScriptQuery}`,
        backgroundBoot: buildSync({
            entryPoints: [join(__dirname, 'frontend/bubble-boot.ts')],
            bundle: true,
            write: false,
            format: 'iife',
            target: 'es2022',
            minify: true,
        }).outputFiles[0].text,
        boot: buildSync({
            entryPoints: [join(__dirname, 'frontend/theme-boot.ts')],
            bundle: true,
            write: false,
            format: 'iife',
            target: 'es2022',
            minify: true,
            define: {
                COPYLC_THEME_BACKGROUNDS: JSON.stringify({
                    light: themes.light.colors['--lc-background'], dark: themes.dark.colors['--lc-background'],
                }),
            },
        }).outputFiles[0].text,
        script: `/copylc-ui.js?v=${createHash('sha256').update(script).digest('hex')}`,
        styles: `/copylc-ui.css?v=${createHash('sha256').update(styles).digest('hex')}`,
    });
    ctx.Route('copylc_ui_styles', '/copylc-ui.css', CopyLCStylesHandler);
    ctx.Route('copylc_ui_script', '/copylc-ui.js', CopyLCScriptHandler);
}
