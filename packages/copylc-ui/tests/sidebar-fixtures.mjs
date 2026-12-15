import { resolve } from 'node:path';
import nunjucks from 'nunjucks';
import { fixture, root } from './helpers.mjs';

class LayoutLoader extends nunjucks.FileSystemLoader {
    getSource(name) {
        if (name === 'layout/basic.html') {
            return {
                src: '{% import "components/form.html" as form with context %}{% block content %}{% endblock %}', path: name,
            };
        }
        return super.getSource(name);
    }
}

export function settingsLayout() {
    const environment = new nunjucks.Environment(new LayoutLoader(resolve(root, 'packages/ui-default/templates')), { autoescape: true });
    environment.addFilter('bitand', (value, mask) => value & mask);
    environment.addFilter('assign', (value, target) => Object.assign(value, target));
    const context = fixture();
    context.handler.request = { path: '/home/settings/account' };
    context.category = 'account';
    context.current = { uname: 'CopyLC Test', avatar: '', qq: '', bio: 'Profile text\n'.repeat(100), school: '' };
    context.model.setting.FLAG_HIDDEN = 1;
    context.model.setting.FLAG_SECRET = 4;
    context.settings = [
        { family: 'setting_info', key: 'avatar', type: 'text', name: 'Avatar', flag: 0 },
        { family: 'setting_info', key: 'qq', type: 'text', name: 'QQ', flag: 0 },
        { family: 'setting_info', key: 'bio', type: 'markdown', name: 'Bio', flag: 0 },
        { family: 'setting_info', key: 'school', type: 'text', name: 'School', flag: 0 },
    ];
    return environment.render('home_settings.html', context);
}
