import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import nunjucks from 'nunjucks';
import { fixture, packageRoot, root } from './helpers.mjs';

const translations = load(readFileSync(resolve(packageRoot, 'locales/zh.yaml'), 'utf8'));

export function renderProfile(signedIn) {
    const layout = new nunjucks.Loader();
    layout.getSource = (name) => name === 'layout/basic.html'
        ? { src: '{% block content %}{% endblock %}', path: name, noCache: true } : null;
    const environment = new nunjucks.Environment([layout, new nunjucks.FileSystemLoader([
        resolve(packageRoot, 'templates'), resolve(root, 'packages/ui-default/templates'),
    ])], { autoescape: true });
    environment.addFilter('base64_encode', (value) => Buffer.from(value).toString('base64'));
    environment.addFilter('markdown', (value) => value);
    const context = fixture({ signedIn });
    Object.assign(context, {
        _: (key) => translations[key] || key,
        udoc: { _id: 2, uname: 'Profile Test', rp: 20.125, rank: 1, mail: 'secret@example.org',
            bio: 'private biography', hasPriv: () => true, hasPerm: () => false },
        set: (object, key, value) => { object[key] = value; },
        datetimeSpan: () => 'private timestamp', Date,
        tags: [], tdocs: [], pdocs: [], findSubModule: () => [],
        copylcActivity: { available: true, days: ['private activity'] },
    });
    return { html: environment.render('user_detail.html', context), context };
}
