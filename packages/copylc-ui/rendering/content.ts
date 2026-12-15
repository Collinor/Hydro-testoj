export function contentObject(value: string) {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

export function contentLanguage(value: string, preferred: string) {
    const content = contentObject(value);
    if (!content || typeof content !== 'object') return undefined;
    const languages = Object.keys(content);
    return languages.find((language) => language === preferred) || languages[0];
}

export function selectStatement<T extends { lang?: string, name: string }>(
    statements: T[] = [], languages: string[] = [], preferred?: string, file?: string,
) {
    const language = languages.includes(preferred) ? preferred : languages[0];
    const matching = statements.filter((entry) => entry.lang === language);
    const entries = matching.length ? matching : statements;
    const selected = entries.find((entry) => entry.name === file) || entries[0];
    return { language, selected, files: entries.map((entry) => entry.name) };
}
