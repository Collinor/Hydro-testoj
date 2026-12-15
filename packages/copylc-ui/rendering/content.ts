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
