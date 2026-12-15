import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import nunjucks from 'nunjucks';

export class CopyLCLoader extends nunjucks.Loader {
    registry: Record<string, string> = Object.create(null);
    sources: Record<string, string> = Object.create(null);

    constructor(directories: string[], private development = false) {
        super();
        for (const directory of directories) this.loadDirectory(directory);
    }

    private loadDirectory(directory: string, prefix = '') {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const filename = join(directory, entry.name);
            const name = prefix + entry.name;
            if (entry.isDirectory()) this.loadDirectory(filename, `${name}/`);
            else if (entry.isFile()) {
                this.registry[name] = readFileSync(filename, 'utf8');
                this.sources[name] = filename;
            }
        }
    }

    getSource(name: string) {
        if (!Object.hasOwn(this.registry, name)) return null;
        return {
            src: this.development ? readFileSync(this.sources[name], 'utf8') : this.registry[name],
            path: name,
            noCache: this.development,
        };
    }
}
